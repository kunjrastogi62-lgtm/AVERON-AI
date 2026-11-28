import { EventEmitter } from "events";
import type { IncomingMessage, ServerResponse } from "http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import aiChatHandler from "../api/ai/chat";
import authMeHandler from "../api/auth/me";
import healthHandler from "../api/health";
import previewHandler from "../api/preview";
import { resetPreviewStoreForTests } from "../server/previewStore";

function createMockReq(options: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}): IncomingMessage {
  const emitter = new EventEmitter() as IncomingMessage & { body?: unknown };
  emitter.method = options.method;
  emitter.url = options.url;
  emitter.headers = options.headers ?? {};
  if (options.body !== undefined) {
    emitter.body = options.body;
  }
  return emitter;
}

function createMockRes() {
  const headers: Record<string, string> = {};
  let bodyText = "";
  let statusCode = 200;

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    writableEnded: false,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
    },
    write(chunk: string | Buffer) {
      bodyText += chunk.toString();
      return true;
    },
    end(chunk?: string | Buffer) {
      if (chunk) bodyText += chunk.toString();
      this.writableEnded = true;
    },
    getBodyJson<T>() {
      return JSON.parse(bodyText) as T;
    },
    getRawBody() {
      return bodyText;
    },
    getHeaders() {
      return headers;
    },
  };

  return res as unknown as ServerResponse & {
    getBodyJson<T>(): T;
    getRawBody(): string;
    getHeaders(): Record<string, string>;
  };
}

describe("Averon AI Serverless API & Security Verification", () => {
  const envKeys = [
    "SUPABASE_URL",
    "SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_ANON_KEY",
    "VITE_SUPABASE_URL",
    "VITE_SUPABASE_PUBLISHABLE_KEY",
    "VITE_SUPABASE_ANON_KEY",
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  ] as const;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of envKeys) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    resetPreviewStoreForTests();
  });

  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] !== undefined) process.env[k] = savedEnv[k];
      else delete process.env[k];
    }
  });

  it("GET /api/health reports readiness and configured model", () => {
    const req = createMockReq({ method: "GET", url: "/api/health" });
    const res = createMockRes();
    healthHandler(req, res);

    expect(res.statusCode).toBe(200);
    const data = res.getBodyJson<{ ok: boolean; model: string; mode: string }>();
    expect(data.ok).toBe(true);
    expect(data.model).toBe("gemini-4-hydrogen");
    expect(["preview", "supabase"]).toContain(data.mode);
  });

  it("GET /api/auth/me rejects unauthenticated requests with 401 and wrong method with 405", async () => {
    const postReq = createMockReq({ method: "POST", url: "/api/auth/me" });
    const postRes = createMockRes();
    await authMeHandler(postReq, postRes);
    expect(postRes.statusCode).toBe(405);

    const unauthReq = createMockReq({ method: "GET", url: "/api/auth/me" });
    const unauthRes = createMockRes();
    await authMeHandler(unauthReq, unauthRes);
    expect(unauthRes.statusCode).toBe(401);
  });

  it("registers, authenticates /api/auth/me, blocks duplicate email, and enforces cross-user isolation", async () => {
    // Register User A
    const regReqA = createMockReq({
      method: "POST",
      url: "/api/auth/register",
      body: {
        email: "alice@averon.test",
        password: "StrongPassword123!",
        displayName: "Alice",
      },
    });
    const regResA = createMockRes();
    await previewHandler(regReqA, regResA);
    expect(regResA.statusCode).toBe(201);
    const dataA = regResA.getBodyJson<{
      token: string;
      user: { id: string; email: string; displayName: string; passwordHash?: string };
    }>();
    expect(dataA.token).toBeTruthy();
    expect(dataA.user.passwordHash).toBeUndefined();

    // Duplicate registration rejected with 409
    const dupReq = createMockReq({
      method: "POST",
      url: "/api/auth/register",
      body: {
        email: "alice@averon.test",
        password: "StrongPassword123!",
        displayName: "Alice 2",
      },
    });
    const dupRes = createMockRes();
    await previewHandler(dupReq, dupRes);
    expect(dupRes.statusCode).toBe(409);

    // /api/auth/me succeeds with valid Bearer token and omits sensitive fields
    const meReq = createMockReq({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${dataA.token}` },
    });
    const meRes = createMockRes();
    await authMeHandler(meReq, meRes);
    expect(meRes.statusCode).toBe(200);
    const meData = meRes.getBodyJson<{
      user: { id: string; email: string; displayName: string; passwordHash?: string };
    }>();
    expect(meData.user.email).toBe("alice@averon.test");
    expect(meData.user.passwordHash).toBeUndefined();

    // User A creates a conversation & saves message
    const convReq = createMockReq({
      method: "POST",
      url: "/api/conversations",
      headers: { authorization: `Bearer ${dataA.token}` },
      body: { title: "Private Strategy", model: "gemini-4-hydrogen" },
    });
    const convRes = createMockRes();
    await previewHandler(convReq, convRes);
    expect(convRes.statusCode).toBe(201);
    const convId = convRes.getBodyJson<{ conversation: { id: string } }>().conversation.id;

    // Register User B
    const regReqB = createMockReq({
      method: "POST",
      url: "/api/auth/register",
      body: {
        email: "bob@averon.test",
        password: "StrongPassword456!",
        displayName: "Bob",
      },
    });
    const regResB = createMockRes();
    await previewHandler(regReqB, regResB);
    const tokenB = regResB.getBodyJson<{ token: string }>().token;

    // User B cannot read or delete User A's conversation
    const stealReq = createMockReq({
      method: "GET",
      url: `/api/conversations/${convId}/messages`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    const stealRes = createMockRes();
    await previewHandler(stealReq, stealRes);
    expect(stealRes.statusCode).toBe(404);

    const delReq = createMockReq({
      method: "DELETE",
      url: `/api/conversations/${convId}`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    const delRes = createMockRes();
    await previewHandler(delReq, delRes);
    expect(delRes.statusCode).toBe(404);
  });

  it("POST /api/ai/chat enforces auth (401), Zod validation (400), and conversation ownership (404)", async () => {
    const unauthReq = createMockReq({
      method: "POST",
      url: "/api/ai/chat",
      body: { messages: [{ role: "user", content: "Hello" }] },
    });
    const unauthRes = createMockRes();
    await aiChatHandler(unauthReq, unauthRes);
    expect(unauthRes.statusCode).toBe(401);

    const regReq = createMockReq({
      method: "POST",
      url: "/api/auth/register",
      body: {
        email: "carol@averon.test",
        password: "StrongPassword789!",
        displayName: "Carol",
      },
    });
    const regRes = createMockRes();
    await previewHandler(regReq, regRes);
    const token = regRes.getBodyJson<{ token: string }>().token;

    // Invalid empty messages payload returns 400
    const badReq = createMockReq({
      method: "POST",
      url: "/api/ai/chat",
      headers: { authorization: `Bearer ${token}` },
      body: { messages: [] },
    });
    const badRes = createMockRes();
    await aiChatHandler(badReq, badRes);
    expect(badRes.statusCode).toBe(400);

    // Non-owned conversationId returns 404
    const foreignReq = createMockReq({
      method: "POST",
      url: "/api/ai/chat",
      headers: { authorization: `Bearer ${token}` },
      body: {
        conversationId: "non-existent-conv-id",
        messages: [{ role: "user", content: "Hello" }],
      },
    });
    const foreignRes = createMockRes();
    await aiChatHandler(foreignReq, foreignRes);
    expect(foreignRes.statusCode).toBe(404);
  });

  it("rejects untrusted cross-origin POST requests with 403", async () => {
    const req = createMockReq({
      method: "POST",
      url: "/api/auth/login",
      headers: {
        host: "averon.app",
        origin: "https://evil.example.com",
      },
      body: { email: "a@b.com", password: "password123" },
    });
    const res = createMockRes();
    await previewHandler(req, res);
    expect(res.statusCode).toBe(403);
  });

  it("supports message edit and truncate with strict ownership enforcement", async () => {
    const regReq = createMockReq({
      method: "POST",
      url: "/api/auth/register",
      body: { email: "dave@averon.test", password: "Password1234!", displayName: "Dave" },
    });
    const regRes = createMockRes();
    await previewHandler(regReq, regRes);
    const token = regRes.getBodyJson<{ token: string }>().token;

    const convReq = createMockReq({
      method: "POST",
      url: "/api/conversations",
      headers: { authorization: `Bearer ${token}` },
      body: { title: "Edit Thread", model: "gemini-4-hydrogen" },
    });
    const convRes = createMockRes();
    await previewHandler(convReq, convRes);
    const convId = convRes.getBodyJson<{ conversation: { id: string } }>().conversation.id;

    const m1Res = createMockRes();
    await previewHandler(
      createMockReq({
        method: "POST",
        url: `/api/conversations/${convId}/messages`,
        headers: { authorization: `Bearer ${token}` },
        body: { role: "user", content: "Original prompt" },
      }),
      m1Res
    );
    const m1Id = m1Res.getBodyJson<{ message: { id: string } }>().message.id;

    const m2Res = createMockRes();
    await previewHandler(
      createMockReq({
        method: "POST",
        url: `/api/conversations/${convId}/messages`,
        headers: { authorization: `Bearer ${token}` },
        body: { role: "assistant", content: "Original answer" },
      }),
      m2Res
    );
    expect(m2Res.statusCode).toBe(201);

    const patchRes = createMockRes();
    await previewHandler(
      createMockReq({
        method: "PATCH",
        url: `/api/conversations/${convId}/messages/${m1Id}`,
        headers: { authorization: `Bearer ${token}` },
        body: { content: "Updated prompt" },
      }),
      patchRes
    );
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.getBodyJson<{ message: { content: string } }>().message.content).toBe(
      "Updated prompt"
    );

    const truncRes = createMockRes();
    await previewHandler(
      createMockReq({
        method: "POST",
        url: `/api/conversations/${convId}/messages/truncate`,
        headers: { authorization: `Bearer ${token}` },
        body: { fromMessageId: m1Id, inclusive: false },
      }),
      truncRes
    );
    expect(truncRes.statusCode).toBe(200);

    const listRes = createMockRes();
    await previewHandler(
      createMockReq({
        method: "GET",
        url: `/api/conversations/${convId}/messages`,
        headers: { authorization: `Bearer ${token}` },
      }),
      listRes
    );
    const msgs = listRes.getBodyJson<{ messages: Array<{ content: string }> }>().messages;
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe("Updated prompt");
  });

  it("never exposes service_role or sb_secret keys in /api/health and guards preview auth routes in supabase mode", async () => {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const servicePayload = Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url");
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_PUBLISHABLE_KEY = `${header}.${servicePayload}.sig`;

    const healthRes = createMockRes();
    healthHandler(createMockReq({ method: "GET", url: "/api/health" }), healthRes);
    const health = healthRes.getBodyJson<{
      mode: string;
      supabasePublicConfig?: { url: string; publishableKey: string };
    }>();
    expect(health.mode).toBe("supabase");
    expect(health.supabasePublicConfig).toBeUndefined();

    // Publishable anon key is safely exposed
    const anonPayload = Buffer.from(JSON.stringify({ role: "anon" })).toString("base64url");
    process.env.SUPABASE_PUBLISHABLE_KEY = `${header}.${anonPayload}.sig`;
    const anonHealthRes = createMockRes();
    healthHandler(createMockReq({ method: "GET", url: "/api/health" }), anonHealthRes);
    const anonHealth = anonHealthRes.getBodyJson<{
      supabasePublicConfig?: { url: string; publishableKey: string };
    }>();
    expect(anonHealth.supabasePublicConfig?.url).toBe("https://example.supabase.co");

    // Preview login endpoint rejects cleanly when server is in Supabase mode
    const loginRes = createMockRes();
    await previewHandler(
      createMockReq({
        method: "POST",
        url: "/api/auth/login",
        body: { email: "a@b.com", password: "password123" },
      }),
      loginRes
    );
    expect(loginRes.statusCode).toBe(400);
    expect(loginRes.getBodyJson<{ error: string }>().error).toContain("Supabase Auth");
  });

  it("authenticates preview login via Set-Cookie on subsequent /api/auth/me and clears on logout", async () => {
    const regRes = createMockRes();
    await previewHandler(
      createMockReq({
        method: "POST",
        url: "/api/auth/register",
        body: {
          email: "cookie@averon.test",
          password: "StrongPassword123!",
          displayName: "Cookie User",
        },
      }),
      regRes
    );
    expect(regRes.statusCode).toBe(201);

    const loginRes = createMockRes();
    await previewHandler(
      createMockReq({
        method: "POST",
        url: "/api/auth/login",
        body: {
          email: "cookie@averon.test",
          password: "StrongPassword123!",
        },
      }),
      loginRes
    );
    expect(loginRes.statusCode).toBe(200);
    const rawCookie = loginRes.getHeaders()["set-cookie"];
    const setCookieHeader = Array.isArray(rawCookie)
      ? (rawCookie[0] ?? "")
      : String(rawCookie ?? "");
    expect(setCookieHeader).toContain("averon_session=");
    const cookiePair = setCookieHeader.split(";")[0];

    const meRes = createMockRes();
    await authMeHandler(
      createMockReq({
        method: "GET",
        url: "/api/auth/me",
        headers: { cookie: cookiePair },
      }),
      meRes
    );
    expect(meRes.statusCode).toBe(200);
    expect(meRes.getBodyJson<{ user: { email: string } }>().user.email).toBe(
      "cookie@averon.test"
    );

    const logoutRes = createMockRes();
    await previewHandler(
      createMockReq({ method: "POST", url: "/api/auth/logout" }),
      logoutRes
    );
    expect(logoutRes.statusCode).toBe(200);
    expect(logoutRes.getHeaders()["set-cookie"]).toContain("Max-Age=0");
  });

  it("reports unconfigured mode on Vercel when Supabase and ALLOW_PREVIEW_AUTH are missing", async () => {
    const origVercel = process.env.VERCEL;
    const origAllowPreview = process.env.ALLOW_PREVIEW_AUTH;
    try {
      process.env.VERCEL = "1";
      delete process.env.ALLOW_PREVIEW_AUTH;

      const healthRes = createMockRes();
      healthHandler(createMockReq({ method: "GET", url: "/api/health" }), healthRes);
      expect(healthRes.getBodyJson<{ mode: string }>().mode).toBe("unconfigured");

      const loginRes = createMockRes();
      await previewHandler(
        createMockReq({
          method: "POST",
          url: "/api/auth/login",
          body: { email: "a@b.com", password: "password123" },
        }),
        loginRes
      );
      expect(loginRes.statusCode).toBe(503);
    } finally {
      if (origVercel !== undefined) process.env.VERCEL = origVercel;
      else delete process.env.VERCEL;
      if (origAllowPreview !== undefined)
        process.env.ALLOW_PREVIEW_AUTH = origAllowPreview;
      else delete process.env.ALLOW_PREVIEW_AUTH;
    }
  });

  it("resolves Supabase mode on Vercel from VITE_SUPABASE_* / SUPABASE_ANON_KEY and normalizes comma-separated x-forwarded-host", async () => {
    const origVercel = process.env.VERCEL;
    try {
      process.env.VERCEL = "1";
      process.env.VITE_SUPABASE_URL = "https://vercel-env.supabase.co";
      process.env.SUPABASE_ANON_KEY = "sb_publishable_vercel_anon_key";

      const healthRes = createMockRes();
      healthHandler(createMockReq({ method: "GET", url: "/api/health" }), healthRes);
      const health = healthRes.getBodyJson<{
        mode: string;
        supabaseConfigured: boolean;
        supabasePublicConfig?: { url: string; publishableKey: string };
      }>();
      expect(health.mode).toBe("supabase");
      expect(health.supabaseConfigured).toBe(true);
      expect(health.supabasePublicConfig?.url).toBe("https://vercel-env.supabase.co");

      const corsRes = createMockRes();
      await previewHandler(
        createMockReq({
          method: "POST",
          url: "/api/auth/logout",
          headers: {
            "x-forwarded-host": "averon.vercel.app, internal-proxy.local",
            origin: "https://averon.vercel.app",
          },
        }),
        corsRes
      );
      expect(corsRes.statusCode).toBe(200);
    } finally {
      if (origVercel !== undefined) process.env.VERCEL = origVercel;
      else delete process.env.VERCEL;
    }
  });
});
