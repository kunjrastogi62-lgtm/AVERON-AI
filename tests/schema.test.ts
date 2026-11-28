import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

describe("Supabase Schema & Vercel Routing Invariants", () => {
  const schemaPath = path.resolve(process.cwd(), "supabase/schema.sql");
  const schemaSql = fs.readFileSync(schemaPath, "utf8");

  it("enables RLS on all 7 required tables", () => {
    const tables = [
      "profiles",
      "conversations",
      "messages",
      "user_settings",
      "usage_counters",
      "admin_roles",
      "feedback",
    ];
    for (const table of tables) {
      expect(schemaSql).toContain(`create table if not exists public.${table}`);
      expect(schemaSql).toContain(
        `alter table public.${table} enable row level security;`
      );
    }
  });

  it("prevents client privilege escalation on admin_roles and enforces private storage", () => {
    expect(schemaSql).not.toMatch(/create policy.*on public\.admin_roles for insert/i);
    expect(schemaSql).not.toMatch(/create policy.*on public\.admin_roles for update/i);
    expect(schemaSql).toContain("'averon-private-uploads',\n  'averon-private-uploads',\n  false");
    expect(schemaSql).toContain("set search_path = public");
  });

  it("routes all Vercel /api/* endpoints explicitly before SPA fallback", () => {
    const vercelRaw = fs.readFileSync(
      path.resolve(process.cwd(), "vercel.json"),
      "utf8"
    );
    const vercel = JSON.parse(vercelRaw) as {
      rewrites: Array<{ source: string; destination: string }>;
    };
    const sources = vercel.rewrites.map((r) => r.source);
    expect(sources).toContain("/api/auth/me");
    expect(sources).toContain("/api/health");
    expect(sources).toContain("/api/ai/chat");
    expect(sources.at(-1)).toBe("/((?!api/).*)");
  });

  it("includes an idempotent non-destructive migration in supabase/migrations/", () => {
    const migrationPath = path.resolve(
      process.cwd(),
      "supabase/migrations/20261128000001_init_averon_schema.sql"
    );
    expect(fs.existsSync(migrationPath)).toBe(true);
    const migrationSql = fs.readFileSync(migrationPath, "utf8");
    const executableSql = migrationSql.replace(/--.*$/gm, "");
    expect(executableSql).not.toMatch(/\bdrop\s+table\b/i);
    expect(executableSql).not.toMatch(/\btruncate\b/i);
    expect(migrationSql).toContain("grant execute on function public.increment_usage_counter(integer) to authenticated");
    expect(migrationSql).toContain("trg_messages_touch_conversation");
  });
});
