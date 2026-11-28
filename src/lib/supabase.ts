import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const buildUrl = import.meta.env.VITE_SUPABASE_URL?.trim() || "";
const buildKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() || "";

let supabaseClient: SupabaseClient | null =
  buildUrl && buildKey
    ? createClient(buildUrl, buildKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      })
    : null;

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
  const cleanUrl = url.trim();
  const cleanKey = publishableKey.trim();
  if (!cleanUrl || !cleanKey) return false;
  try {
    new URL(cleanUrl);
    supabaseClient = createClient(cleanUrl, cleanKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
    return true;
  } catch {
    return false;
  }
}
