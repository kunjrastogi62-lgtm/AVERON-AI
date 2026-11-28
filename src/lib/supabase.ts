import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const STORAGE_KEY = "averon-ai-auth";

const memoryFallbackStorage = new Map<string, string>();

function createSafeSupabaseStorage() {
  return {
    getItem(key: string): string | null {
      try {
        if (typeof window !== "undefined" && window.localStorage) {
          return window.localStorage.getItem(key);
        }
      } catch {
        // Restricted iframe or storage access blocked; fall back to in-memory map
      }
      return memoryFallbackStorage.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      memoryFallbackStorage.set(key, value);
      try {
        if (typeof window !== "undefined" && window.localStorage) {
          window.localStorage.setItem(key, value);
        }
      } catch {
        // Ignore storage quota or SecurityError in restricted iframes
      }
    },
    removeItem(key: string): void {
      memoryFallbackStorage.delete(key);
      try {
        if (typeof window !== "undefined" && window.localStorage) {
          window.localStorage.removeItem(key);
        }
      } catch {
        // Ignore storage access errors
      }
    },
  };
}

function isSafePublishableKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed || trimmed.startsWith("sb_secret_")) return false;
  const parts = trimmed.split(".");
  if (parts.length === 3) {
    try {
      const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      const json = atob(normalized);
      const payload = JSON.parse(json) as { role?: string };
      if (payload.role === "service_role") return false;
    } catch {
      return false;
    }
  }
  return true;
}

function createAveronSupabaseClient(
  url: string,
  publishableKey: string
): SupabaseClient | null {
  const cleanUrl = url.trim();
  const cleanKey = publishableKey.trim();
  if (!cleanUrl || !cleanKey || !isSafePublishableKey(cleanKey)) {
    return null;
  }
  try {
    const parsed = new URL(cleanUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return createClient(cleanUrl, cleanKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: STORAGE_KEY,
        storage: createSafeSupabaseStorage(),
      },
    });
  } catch {
    return null;
  }
}

const buildUrl = import.meta.env.VITE_SUPABASE_URL?.trim() || "";
const buildKey =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ||
  import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ||
  "";

let supabaseClient: SupabaseClient | null =
  buildUrl && buildKey ? createAveronSupabaseClient(buildUrl, buildKey) : null;

export function isSupabaseClientConfigured(): boolean {
  return Boolean(supabaseClient);
}

export function getSupabaseClient(): SupabaseClient | null {
  return supabaseClient;
}

export function configureRuntimeSupabase(
  url: string,
  publishableKey: string
): boolean {
  if (supabaseClient) return true;
  const created = createAveronSupabaseClient(url, publishableKey);
  if (!created) return false;
  supabaseClient = created;
  return true;
}

export function resetSupabaseClientForTests(
  client: SupabaseClient | null = null
): void {
  supabaseClient = client;
  memoryFallbackStorage.clear();
}
