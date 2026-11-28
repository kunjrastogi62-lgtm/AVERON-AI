import type {
  AiErrorCategory,
  AuthStatus,
  ChatAttachment,
  ChatMessage,
  Conversation,
  HealthStatus,
  PersistenceMode,
  ReasoningLevel,
  StreamCompletionResult,
  StreamPhase,
  UserProfile,
} from "../types/averon";
import {
  getSupabaseClient,
  isSupabaseClientConfigured,
} from "./supabase";

// Held strictly in JS memory for preview mode (never written to localStorage or sessionStorage)
let inMemoryToken: string | null = null;
let authoritativeMode: PersistenceMode | null = null;
let lastApiNotice: string | null = null;
const authInvalidationListeners = new Set<(reason: string) => void>();

export function setMemoryAccessToken(token: string | null): void {
  inMemoryToken = token;
}

export function setAuthoritativeMode(mode: PersistenceMode | null): void {
  authoritativeMode = mode;
}

export function getAuthoritativeMode(): PersistenceMode {
  if (isSupabaseClientConfigured()) return "supabase";
  if (authoritativeMode) return authoritativeMode;
  return "preview";
}

export function getLastApiNotice(): string | null {
  return lastApiNotice;
}

export function clearLastApiNotice(): void {
  lastApiNotice = null;
}

export function subscribeToAuthInvalidation(
  listener: (reason: string) => void
): () => void {
  authInvalidationListeners.add(listener);
  return () => {
    authInvalidationListeners.delete(listener);
  };
}

function notifyAuthExpired(
  reason = "Your session has expired. Please sign in again."
): void {
  setMemoryAccessToken(null);
  for (const listener of authInvalidationListeners) {
    listener(reason);
  }
}

function isTransientNetworkError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const maybe = err as { status?: number; message?: string; name?: string };
  if (typeof maybe.status === "number") {
    if (maybe.status === 401 || maybe.status === 403 || maybe.status === 400) {
      return false;
    }
    if (maybe.status >= 500 || maybe.status === 0) {
      return true;
    }
  }
  const msg = (maybe.message ?? "").toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("network") ||
    msg.includes("fetch") ||
    msg.includes("timeout") ||
    msg.includes("econnrefused") ||
    maybe.name === "AuthRetryableFetchError"
  );
}

function handleSupabaseDbError(error: {
  code?: string;
  message?: string;
  status?: number;
} | null): void {
  if (!error) return;
  const msg = error.message ?? "";
  if (
    error.code === "PGRST205" ||
    msg.includes("schema cache") ||
    msg.includes("does not exist")
  ) {
    lastApiNotice =
      "Supabase database tables have not been created yet. Run the SQL migration in supabase/migrations/20261128000001_init_averon_schema.sql in your Supabase Dashboard.";
    return;
  }
  if (
    error.status === 401 ||
    error.code === "PGRST301" ||
    error.code === "PGRST303" ||
    msg.toLowerCase().includes("jwt expired") ||
    msg.toLowerCase().includes("invalid jwt")
  ) {
    notifyAuthExpired("Your session has expired. Please sign in again.");
  }
}

async function safeReadJson<T>(
  res: Response
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    if (res.status === 404) {
      return {
        ok: false,
        error: "Authentication API endpoint was not found (HTTP 404).",
      };
    }
    return {
      ok: false,
      error: `Unexpected server response (HTTP ${res.status}).`,
    };
  }
  try {
    const data = (await res.json()) as T;
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      error: `Malformed JSON response from server (HTTP ${res.status}).`,
    };
  }
}

function formatHttpFallbackError(status: number, defaultMsg: string): string {
  if (status === 400) return defaultMsg;
  if (status === 401) return "Your session has expired. Please sign in again.";
  if (status === 403) return "You do not have permission to perform this action.";
  if (status === 404) return "Requested API route or resource was not found (404).";
  if (status === 429) return "Too many requests. Please try again later.";
  if (status >= 500) return "Server error while processing request. Please try again.";
  return defaultMsg;
}

function mapSupabaseAuthError(message: string): {
  message: string;
  unverifiedEmail?: boolean;
} {
  const lower = message.toLowerCase();
  if (lower.includes("email not confirmed")) {
    return {
      message:
        "Please verify your email address before signing in. Check your inbox or resend the verification email.",
      unverifiedEmail: true,
    };
  }
  if (lower.includes("invalid login credentials")) {
    return { message: "Incorrect email or password." };
  }
  if (lower.includes("user already registered")) {
    return {
      message: "An account with this email already exists. Please sign in instead.",
    };
  }
  if (lower.includes("failed to fetch") || lower.includes("network")) {
    return {
      message:
        "Unable to contact the authentication service. Check your connection and try again.",
    };
  }
  return { message };
}

export async function getValidAccessToken(
  forceRefresh = false
): Promise<string | null> {
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    try {
      if (forceRefresh) {
        const { data, error } = await sb.auth.refreshSession();
        if (error) return null;
        return data.session?.access_token ?? null;
      }

      const { data, error } = await sb.auth.getSession();
      if (error || !data.session) {
        return null;
      }

      const expiresAtMs = data.session.expires_at
        ? data.session.expires_at * 1000
        : null;
      const isNearExpiry =
        expiresAtMs !== null && expiresAtMs - Date.now() < 60_000;

      if (isNearExpiry) {
        const { data: refreshed, error: refreshErr } =
          await sb.auth.refreshSession();
        if (!refreshErr && refreshed.session?.access_token) {
          return refreshed.session.access_token;
        }
        if (refreshErr && !isTransientNetworkError(refreshErr)) {
          return null;
        }
      }

      return data.session.access_token ?? null;
    } catch {
      return null;
    }
  }
  return inMemoryToken;
}

async function getAuthHeaders(
  forceRefresh = false
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
  };
  const token = await getValidAccessToken(forceRefresh);
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export function extractSupabaseProfile(authUser: {
  id: string;
  email?: string | null;
  created_at?: string;
  user_metadata?: Record<string, unknown>;
}): UserProfile {
  const meta = authUser.user_metadata;
  const displayName =
    typeof meta?.display_name === "string" && meta.display_name.trim()
      ? meta.display_name.trim()
      : typeof meta?.full_name === "string" && meta.full_name.trim()
        ? meta.full_name.trim()
        : typeof meta?.name === "string" && meta.name.trim()
          ? meta.name.trim()
          : (authUser.email ?? "Averon User").split("@")[0];
  return {
    id: authUser.id,
    email: authUser.email ?? "",
    displayName,
    createdAt: authUser.created_at,
  };
}

export async function fetchHealthStatus(): Promise<HealthStatus> {
  const configured = isSupabaseClientConfigured();
  try {
    const res = await fetch("/api/health", { credentials: "include" });
    if (!res.ok) throw new Error("Health check failed");
    const parsed = await safeReadJson<HealthStatus>(res);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.data;
  } catch {
    return {
      ok: false,
      mode: configured ? "supabase" : "unconfigured",
      supabaseConfigured: configured,
      model: "gemini-4-hydrogen",
      geminiConfigured: false,
    };
  }
}

export interface RestoreSessionResult {
  status: AuthStatus;
  user: UserProfile | null;
  error?: string;
}

export async function restoreAuthSession(): Promise<RestoreSessionResult> {
  const mode = getAuthoritativeMode();
  if (mode === "unconfigured") {
    return {
      status: "unauthenticated",
      user: null,
      error:
        "Authentication is not configured. Please contact the application administrator.",
    };
  }

  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    try {
      const { data: sessionData, error: sessionErr } =
        await sb.auth.getSession();
      if (sessionErr) {
        if (isTransientNetworkError(sessionErr)) {
          return {
            status: "temporarily_unavailable",
            user: null,
            error:
              "Unable to contact the authentication service. Check your connection and try again.",
          };
        }
        return { status: "unauthenticated", user: null };
      }

      if (!sessionData.session) {
        return { status: "unauthenticated", user: null };
      }

      let activeSession = sessionData.session;
      const expiresAtMs = activeSession.expires_at
        ? activeSession.expires_at * 1000
        : null;
      let refreshedAlready = false;

      if (expiresAtMs !== null && expiresAtMs - Date.now() < 60_000) {
        refreshedAlready = true;
        const { data: refreshed, error: refreshErr } =
          await sb.auth.refreshSession();
        if (refreshErr) {
          if (isTransientNetworkError(refreshErr)) {
            return {
              status: "temporarily_unavailable",
              user: extractSupabaseProfile(activeSession.user),
              error:
                "Unable to contact the authentication service. Check your connection and try again.",
            };
          }
          return {
            status: "unauthenticated",
            user: null,
            error: "Your session has expired. Please sign in again.",
          };
        }
        if (!refreshed.session) {
          return {
            status: "unauthenticated",
            user: null,
            error: "Your session has expired. Please sign in again.",
          };
        }
        activeSession = refreshed.session;
      }

      const { data: userData, error: userErr } = await sb.auth.getUser();
      if (!userErr && userData.user) {
        return {
          status: "authenticated",
          user: extractSupabaseProfile(userData.user),
        };
      }

      if (userErr && isTransientNetworkError(userErr)) {
        return {
          status: "temporarily_unavailable",
          user: extractSupabaseProfile(activeSession.user),
          error:
            "Unable to contact the authentication service. Check your connection and try again.",
        };
      }

      if (!refreshedAlready) {
        const { data: retryRefresh, error: retryErr } =
          await sb.auth.refreshSession();
        if (!retryErr && retryRefresh.session?.user) {
          return {
            status: "authenticated",
            user: extractSupabaseProfile(retryRefresh.session.user),
          };
        }
        if (retryErr && isTransientNetworkError(retryErr)) {
          return {
            status: "temporarily_unavailable",
            user: extractSupabaseProfile(activeSession.user),
            error:
              "Unable to contact the authentication service. Check your connection and try again.",
          };
        }
      }

      return {
        status: "unauthenticated",
        user: null,
        error: "Your session has expired. Please sign in again.",
      };
    } catch (err) {
      if (isTransientNetworkError(err)) {
        return {
          status: "temporarily_unavailable",
          user: null,
          error:
            "Unable to contact the authentication service. Check your connection and try again.",
        };
      }
      return { status: "unauthenticated", user: null };
    }
  }

  try {
    const res = await fetch("/api/auth/me", {
      credentials: "include",
      headers: await getAuthHeaders(),
    });
    if (res.status === 401 || res.status === 403) {
      setMemoryAccessToken(null);
      return { status: "unauthenticated", user: null };
    }
    const parsed = await safeReadJson<{ user?: UserProfile }>(res);
    if (!res.ok || !parsed.ok || !parsed.data.user) {
      return {
        status: "temporarily_unavailable",
        user: null,
        error:
          "Unable to contact the authentication service. Check your connection and try again.",
      };
    }
    return { status: "authenticated", user: parsed.data.user };
  } catch {
    return {
      status: "temporarily_unavailable",
      user: null,
      error:
        "Unable to contact the authentication service. Check your connection and try again.",
    };
  }
}

export async function getCurrentUser(): Promise<UserProfile | null> {
  const result = await restoreAuthSession();
  return result.user;
}

export async function signInUser(
  email: string,
  password: string
): Promise<{
  user?: UserProfile;
  error?: string;
  unverifiedEmail?: boolean;
}> {
  const mode = getAuthoritativeMode();
  if (mode === "unconfigured") {
    return {
      error:
        "Authentication is not configured. Please contact the application administrator.",
    };
  }

  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    try {
      const { data, error } = await sb.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error || !data.user) {
        const mapped = mapSupabaseAuthError(
          error?.message ?? "Unable to sign in."
        );
        return {
          error: mapped.message,
          unverifiedEmail: mapped.unverifiedEmail,
        };
      }
      return { user: extractSupabaseProfile(data.user) };
    } catch {
      return {
        error:
          "Unable to contact the authentication service. Check your connection and try again.",
      };
    }
  }

  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      credentials: "include",
      headers: await getAuthHeaders(),
      body: JSON.stringify({ email: email.trim(), password }),
    });
    const parsed = await safeReadJson<{
      user?: UserProfile;
      token?: string;
      error?: string;
    }>(res);
    if (!parsed.ok) {
      return { error: parsed.error };
    }
    if (!res.ok || !parsed.data.user) {
      return {
        error:
          parsed.data.error ??
          formatHttpFallbackError(res.status, "Unable to sign in."),
      };
    }
    if (parsed.data.token) {
      setMemoryAccessToken(parsed.data.token);
    }
    return { user: parsed.data.user };
  } catch {
    return {
      error:
        "Unable to contact the authentication service. Check your connection and try again.",
    };
  }
}

export async function registerUser(
  email: string,
  password: string,
  displayName: string
): Promise<{
  user?: UserProfile;
  requiresEmailVerification?: boolean;
  error?: string;
}> {
  const mode = getAuthoritativeMode();
  if (mode === "unconfigured") {
    return {
      error:
        "Authentication is not configured. Please contact the application administrator.",
    };
  }

  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    try {
      const { data, error } = await sb.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: {
            display_name: displayName.trim() || email.trim().split("@")[0],
          },
          emailRedirectTo: `${window.location.origin}/auth`,
        },
      });
      if (error) {
        return { error: mapSupabaseAuthError(error.message).message };
      }
      if (
        data.user &&
        Array.isArray(data.user.identities) &&
        data.user.identities.length === 0
      ) {
        return {
          error:
            "An account with this email already exists. Please sign in instead.",
        };
      }
      if (!data.session) {
        return { requiresEmailVerification: true };
      }
      if (data.user) {
        return { user: extractSupabaseProfile(data.user) };
      }
      return { error: "Unable to create account." };
    } catch {
      return {
        error:
          "Unable to contact the authentication service. Check your connection and try again.",
      };
    }
  }

  try {
    const res = await fetch("/api/auth/register", {
      method: "POST",
      credentials: "include",
      headers: await getAuthHeaders(),
      body: JSON.stringify({
        email: email.trim(),
        password,
        displayName: displayName.trim(),
      }),
    });
    const parsed = await safeReadJson<{
      user?: UserProfile;
      token?: string;
      error?: string;
    }>(res);
    if (!parsed.ok) {
      return { error: parsed.error };
    }
    if (!res.ok || !parsed.data.user) {
      return {
        error:
          parsed.data.error ??
          formatHttpFallbackError(res.status, "Unable to create account."),
      };
    }
    if (parsed.data.token) {
      setMemoryAccessToken(parsed.data.token);
    }
    return { user: parsed.data.user };
  } catch {
    return {
      error:
        "Unable to contact the authentication service. Check your connection and try again.",
    };
  }
}

export async function resendVerificationEmail(
  email: string
): Promise<{ ok: boolean; message: string }> {
  const sb = getSupabaseClient();
  if (!sb || !isSupabaseClientConfigured()) {
    return {
      ok: false,
      message: "Email verification is only used when Supabase Auth is configured.",
    };
  }
  const { error } = await sb.auth.resend({
    type: "signup",
    email: email.trim(),
    options: {
      emailRedirectTo: `${window.location.origin}/auth`,
    },
  });
  if (error) {
    return { ok: false, message: mapSupabaseAuthError(error.message).message };
  }
  return {
    ok: true,
    message: "Verification email sent. Please check your inbox and spam folder.",
  };
}

export async function signInWithGoogle(): Promise<{ error?: string }> {
  if (getAuthoritativeMode() === "unconfigured") {
    return {
      error:
        "Authentication is not configured. Please contact the application administrator.",
    };
  }
  const sb = getSupabaseClient();
  if (!sb || !isSupabaseClientConfigured()) {
    return {
      error:
        "Google Sign-In requires live Supabase Auth with Google OAuth configured. Use email sign-in in preview mode, or configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.",
    };
  }
  try {
    const { error } = await sb.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: `${window.location.origin}/auth`,
        queryParams: {
          prompt: "select_account",
        },
      },
    });
    if (error) {
      return { error: mapSupabaseAuthError(error.message).message };
    }
    return {};
  } catch {
    return {
      error: "Unable to initiate Google Sign-In. Check Supabase configuration.",
    };
  }
}

export async function requestPasswordRecovery(
  email: string
): Promise<{ ok: boolean; message: string }> {
  if (getAuthoritativeMode() === "unconfigured") {
    return {
      ok: false,
      message:
        "Authentication is not configured. Please contact the application administrator.",
    };
  }
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { error } = await sb.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/auth/reset`,
    });
    if (error) {
      return { ok: false, message: mapSupabaseAuthError(error.message).message };
    }
    return {
      ok: true,
      message:
        "If an account matches that email, a recovery link has been sent.",
    };
  }

  return {
    ok: true,
    message:
      "Email password recovery requires live Supabase Auth configuration. In local preview mode, create a new account or sign in with your existing credentials.",
  };
}

export async function updatePasswordFromReset(
  newPassword: string
): Promise<{ ok: boolean; message: string }> {
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { error } = await sb.auth.updateUser({ password: newPassword });
    if (error) return { ok: false, message: error.message };
    return { ok: true, message: "Password updated. You can now continue." };
  }
  return {
    ok: false,
    message: "Password reset links require live Supabase Auth configuration.",
  };
}

export async function updateDisplayName(
  userId: string,
  displayName: string
): Promise<{ user?: UserProfile; error?: string }> {
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { data, error } = await sb.auth.updateUser({
      data: { display_name: displayName.trim() },
    });
    if (error || !data.user) {
      return { error: error?.message ?? "Unable to update profile." };
    }
    const { error: profileErr } = await sb
      .from("profiles")
      .update({ display_name: displayName.trim() })
      .eq("id", userId);
    handleSupabaseDbError(profileErr);
    return { user: extractSupabaseProfile(data.user) };
  }

  try {
    const res = await fetch("/api/auth/profile", {
      method: "PATCH",
      credentials: "include",
      headers: await getAuthHeaders(),
      body: JSON.stringify({ displayName: displayName.trim() }),
    });
    if (res.status === 401) {
      notifyAuthExpired("Your session has expired. Please sign in again.");
    }
    const parsed = await safeReadJson<{ user?: UserProfile; error?: string }>(res);
    if (!parsed.ok) return { error: parsed.error };
    if (!res.ok || !parsed.data.user) {
      return {
        error:
          parsed.data.error ??
          formatHttpFallbackError(res.status, "Unable to update profile."),
      };
    }
    return { user: parsed.data.user };
  } catch {
    return { error: "Could not reach server to update profile." };
  }
}

export async function signOutUser(): Promise<void> {
  setMemoryAccessToken(null);
  clearLastApiNotice();
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    await sb.auth.signOut();
    return;
  }
  try {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "include",
      headers: await getAuthHeaders(),
    });
  } catch {
    // Session token already cleared from memory
  }
}

export async function listConversations(userId: string): Promise<Conversation[]> {
  if (getAuthoritativeMode() === "unconfigured") return [];

  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { data, error } = await sb
      .from("conversations")
      .select("id, user_id, title, model, created_at, updated_at")
      .eq("user_id", userId)
      .order("updated_at", { ascending: false });
    handleSupabaseDbError(error);
    if (error || !data) return [];
    return data.map((row) => ({
      id: row.id,
      userId: row.user_id,
      title: row.title,
      model: row.model,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  const res = await fetch("/api/conversations", {
    credentials: "include",
    headers: await getAuthHeaders(),
  });
  if (res.status === 401) {
    notifyAuthExpired("Your session has expired. Please sign in again.");
    return [];
  }
  if (!res.ok) return [];
  const parsed = await safeReadJson<{ conversations: Conversation[] }>(res);
  return parsed.ok ? parsed.data.conversations : [];
}

export async function createConversation(
  userId: string,
  title: string,
  model: string
): Promise<Conversation | null> {
  if (getAuthoritativeMode() === "unconfigured") return null;

  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { data, error } = await sb
      .from("conversations")
      .insert({ user_id: userId, title, model })
      .select("id, user_id, title, model, created_at, updated_at")
      .single();
    handleSupabaseDbError(error);
    if (error || !data) return null;
    return {
      id: data.id,
      userId: data.user_id,
      title: data.title,
      model: data.model,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  const res = await fetch("/api/conversations", {
    method: "POST",
    credentials: "include",
    headers: await getAuthHeaders(),
    body: JSON.stringify({ title, model }),
  });
  if (res.status === 401) {
    notifyAuthExpired("Your session has expired. Please sign in again.");
    return null;
  }
  if (!res.ok) return null;
  const parsed = await safeReadJson<{ conversation: Conversation }>(res);
  return parsed.ok ? parsed.data.conversation : null;
}

export async function renameConversation(
  conversationId: string,
  title: string
): Promise<Conversation | null> {
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { data, error } = await sb
      .from("conversations")
      .update({ title: title.trim() })
      .eq("id", conversationId)
      .select("id, user_id, title, model, created_at, updated_at")
      .single();
    handleSupabaseDbError(error);
    if (error || !data) return null;
    return {
      id: data.id,
      userId: data.user_id,
      title: data.title,
      model: data.model,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  const res = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    {
      method: "PATCH",
      credentials: "include",
      headers: await getAuthHeaders(),
      body: JSON.stringify({ title: title.trim() }),
    }
  );
  if (res.status === 401) {
    notifyAuthExpired("Your session has expired. Please sign in again.");
    return null;
  }
  if (!res.ok) return null;
  const parsed = await safeReadJson<{ conversation: Conversation }>(res);
  return parsed.ok ? parsed.data.conversation : null;
}

export async function removeConversation(conversationId: string): Promise<boolean> {
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { error } = await sb
      .from("conversations")
      .delete()
      .eq("id", conversationId);
    handleSupabaseDbError(error);
    return !error;
  }

  const res = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    {
      method: "DELETE",
      credentials: "include",
      headers: await getAuthHeaders(),
    }
  );
  if (res.status === 401) {
    notifyAuthExpired("Your session has expired. Please sign in again.");
    return false;
  }
  return res.ok;
}

export async function listMessages(conversationId: string): Promise<ChatMessage[]> {
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { data, error } = await sb
      .from("messages")
      .select("id, conversation_id, role, content, status, created_at")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true });
    handleSupabaseDbError(error);
    if (error || !data) return [];
    return data
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({
        id: m.id,
        conversationId: m.conversation_id,
        role: m.role as "user" | "assistant",
        content: m.content,
        status: (m.status as ChatMessage["status"]) ?? "completed",
        createdAt: m.created_at,
      }));
  }

  const res = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      credentials: "include",
      headers: await getAuthHeaders(),
    }
  );
  if (res.status === 401) {
    notifyAuthExpired("Your session has expired. Please sign in again.");
    return [];
  }
  if (!res.ok) return [];
  const parsed = await safeReadJson<{ messages: ChatMessage[] }>(res);
  return parsed.ok ? parsed.data.messages : [];
}

export async function saveMessage(
  userId: string,
  conversationId: string,
  role: "user" | "assistant",
  content: string,
  status: "completed" | "stopped" | "error" = "completed"
): Promise<ChatMessage | null> {
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { data, error } = await sb
      .from("messages")
      .insert({
        conversation_id: conversationId,
        user_id: userId,
        role,
        content,
        status,
      })
      .select("id, conversation_id, role, content, status, created_at")
      .single();
    handleSupabaseDbError(error);
    if (error || !data) return null;

    if (role === "user") {
      const clean = content.replace(/\s+/g, " ").trim();
      const autoTitle =
        clean.length > 48
          ? `${clean.slice(0, 48)}...`
          : clean || "New conversation";
      await sb
        .from("conversations")
        .update({ title: autoTitle })
        .eq("id", conversationId)
        .eq("title", "New conversation");
    }

    return {
      id: data.id,
      conversationId: data.conversation_id,
      role: data.role as "user" | "assistant",
      content: data.content,
      status: (data.status as ChatMessage["status"]) ?? "completed",
      createdAt: data.created_at,
    };
  }

  const res = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      method: "POST",
      credentials: "include",
      headers: await getAuthHeaders(),
      body: JSON.stringify({ role, content, status }),
    }
  );
  if (res.status === 401) {
    notifyAuthExpired("Your session has expired. Please sign in again.");
    return null;
  }
  if (!res.ok) return null;
  const parsed = await safeReadJson<{ message: ChatMessage }>(res);
  return parsed.ok ? parsed.data.message : null;
}

export async function updateMessageContent(
  conversationId: string,
  messageId: string,
  content: string,
  status?: "completed" | "stopped" | "error"
): Promise<ChatMessage | null> {
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const patchPayload: { content: string; status?: "completed" | "stopped" | "error" } = {
      content: content.trim(),
    };
    if (status) {
      patchPayload.status = status;
    }
    const { data, error } = await sb
      .from("messages")
      .update(patchPayload)
      .eq("id", messageId)
      .eq("conversation_id", conversationId)
      .select("id, conversation_id, role, content, status, created_at")
      .single();
    handleSupabaseDbError(error);
    if (error || !data) return null;
    return {
      id: data.id,
      conversationId: data.conversation_id,
      role: data.role as "user" | "assistant",
      content: data.content,
      status: (data.status as ChatMessage["status"]) ?? "completed",
      createdAt: data.created_at,
    };
  }

  const res = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`,
    {
      method: "PATCH",
      credentials: "include",
      headers: await getAuthHeaders(),
      body: JSON.stringify({
        content: content.trim(),
        ...(status ? { status } : {}),
      }),
    }
  );
  if (res.status === 401) {
    notifyAuthExpired("Your session has expired. Please sign in again.");
    return null;
  }
  if (!res.ok) return null;
  const parsed = await safeReadJson<{ message: ChatMessage }>(res);
  return parsed.ok ? parsed.data.message : null;
}

export async function truncateMessagesFrom(
  conversationId: string,
  fromMessageId: string,
  inclusive = true
): Promise<boolean> {
  if (fromMessageId.startsWith("temp-")) return true;

  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { data: target, error: targetErr } = await sb
      .from("messages")
      .select("created_at")
      .eq("id", fromMessageId)
      .eq("conversation_id", conversationId)
      .maybeSingle();
    handleSupabaseDbError(targetErr);
    if (!target) return false;

    const query = sb
      .from("messages")
      .delete()
      .eq("conversation_id", conversationId);

    const { error } = inclusive
      ? await query.gte("created_at", target.created_at)
      : await query.gt("created_at", target.created_at);
    handleSupabaseDbError(error);
    return !error;
  }

  const res = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages/truncate`,
    {
      method: "POST",
      credentials: "include",
      headers: await getAuthHeaders(),
      body: JSON.stringify({ fromMessageId, inclusive }),
    }
  );
  if (res.status === 401) {
    notifyAuthExpired("Your session has expired. Please sign in again.");
    return false;
  }
  return res.ok;
}

export async function streamChatCompletion(params: {
  conversationId: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  attachments?: ChatAttachment[];
  model?: string;
  reasoningLevel?: ReasoningLevel;
  signal: AbortSignal;
  onStatus?: (
    phase: StreamPhase,
    meta?: { requestId?: string; model?: string }
  ) => void;
  onDelta: (delta: string) => void;
}): Promise<StreamCompletionResult> {
  const payload = JSON.stringify({
    conversationId: params.conversationId,
    model: params.model,
    reasoningLevel: params.reasoningLevel,
    messages: params.messages,
    attachments: params.attachments?.map((a) => ({
      name: a.name,
      mimeType: a.mimeType,
      kind: a.kind,
      data: a.data,
    })),
  });

  params.onStatus?.("thinking");

  let res: Response;
  try {
    res = await fetch("/api/ai/chat", {
      method: "POST",
      credentials: "include",
      headers: await getAuthHeaders(),
      signal: params.signal,
      body: payload,
    });

    if (res.status === 401 && isSupabaseClientConfigured()) {
      const refreshedHeaders = await getAuthHeaders(true);
      if (refreshedHeaders.Authorization) {
        res = await fetch("/api/ai/chat", {
          method: "POST",
          credentials: "include",
          headers: refreshedHeaders,
          signal: params.signal,
          body: payload,
        });
      }
    }
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      throw err;
    }
    return {
      error: "Connection interrupted. You can continue or retry.",
      category: "network",
      retryable: true,
      continuable: false,
      partialPreserved: false,
    };
  }

  if (!res.ok) {
    const parsed = await safeReadJson<{
      error?: string;
      requestId?: string;
      category?: AiErrorCategory;
      code?: string;
      httpStatus?: number;
      retryable?: boolean;
      continuable?: boolean;
      retryAfterSeconds?: number;
      model?: string;
    }>(res);
    const data = parsed.ok ? parsed.data : {};
    const headerRetry = res.headers.get("retry-after");
    const parsedRetry = headerRetry ? Number.parseInt(headerRetry, 10) : NaN;
    const retryAfterSeconds =
      data.retryAfterSeconds ??
      (Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry : undefined);

    if (res.status === 401) {
      if (data.category === "auth_config") {
        return {
          error: data.error || "The AI service is not configured correctly.",
          status: 401,
          code: data.code ?? "UNAUTHENTICATED",
          category: "auth_config",
          requestId: data.requestId,
          model: data.model,
          retryable: false,
        };
      }
      const msg = "Your session has expired. Please sign in again.";
      notifyAuthExpired(msg);
      return {
        error: msg,
        status: 401,
        category: "auth_expired",
        requestId: data.requestId,
        authExpired: true,
        retryable: false,
      };
    }

    if (res.status === 403) {
      return {
        error:
          data.error || "The AI service is not configured correctly.",
        status: 403,
        code: data.code,
        category: data.category ?? "forbidden",
        requestId: data.requestId,
        retryable: false,
      };
    }

    if (res.status === 404) {
      return {
        error: data.error || "The selected AI model is unavailable.",
        status: 404,
        code: data.code ?? "NOT_FOUND",
        category: data.category ?? "model_unavailable",
        requestId: data.requestId,
        model: data.model,
        retryable: false,
      };
    }

    if (res.status === 429) {
      const waitHint = retryAfterSeconds
        ? ` Please try again in ~${retryAfterSeconds}s.`
        : "";
      return {
        error:
          (data.error || "You have reached the current AI usage limit.") +
          (data.error?.includes("~") ? "" : waitHint),
        status: 429,
        code: data.code ?? "RESOURCE_EXHAUSTED",
        category: "rate_limit",
        requestId: data.requestId,
        retryAfterSeconds,
        retryable: false,
      };
    }

    if (res.status === 504) {
      return {
        error:
          data.error ||
          "The AI response took too long. Your partial response has been preserved.",
        status: 504,
        code: data.code ?? "DEADLINE_EXCEEDED",
        category: "timeout",
        requestId: data.requestId,
        retryable: true,
      };
    }

    if (res.status === 503) {
      return {
        error:
          data.error ||
          "The AI service is temporarily overloaded. Please retry shortly.",
        status: 503,
        code: data.code ?? "UNAVAILABLE",
        category: data.category ?? "server_error",
        requestId: data.requestId,
        retryable: data.retryable ?? true,
      };
    }

    if (data.error) {
      return {
        error: data.error,
        status: res.status,
        code: data.code,
        category: data.category,
        requestId: data.requestId,
        model: data.model,
        retryable: data.retryable ?? res.status >= 500,
      };
    }

    return {
      error: formatHttpFallbackError(res.status, "Unable to generate response."),
      status: res.status,
      retryable: res.status >= 500,
    };
  }

  const reader = res.body?.getReader();
  if (!reader) {
    return {
      error: "Streaming is unavailable in this browser.",
      category: "network",
      retryable: true,
    };
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let resolvedModel: string | undefined;
  let resolvedRequestId: string | undefined;
  let resolvedReasoningLevel: ReasoningLevel | undefined;
  let firstTokenMs: number | undefined;
  let totalMs: number | undefined;
  let finishReason: string | undefined;
  let gotAnyDelta = false;
  let receivedDone = false;

  const processBlocks = (
    blocks: string[]
  ): StreamCompletionResult | null => {
    for (const block of blocks) {
      const dataLines = block
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .filter(Boolean);
      if (dataLines.length === 0) continue;

      for (const jsonStr of dataLines) {
        try {
          const evt = JSON.parse(jsonStr) as {
            type: "meta" | "delta" | "done" | "error";
            text?: string;
            model?: string;
            requestId?: string;
            reasoningLevel?: ReasoningLevel;
            firstTokenMs?: number;
            totalMs?: number;
            finishReason?: string;
            httpStatus?: number;
            code?: string;
            category?: AiErrorCategory;
            retryable?: boolean;
            continuable?: boolean;
            retryAfterSeconds?: number;
            partialPreserved?: boolean;
            message?: string;
          };

          if (evt.type === "meta") {
            resolvedRequestId = evt.requestId ?? resolvedRequestId;
            resolvedModel = evt.model ?? resolvedModel;
            resolvedReasoningLevel = evt.reasoningLevel ?? resolvedReasoningLevel;
            params.onStatus?.("thinking", {
              requestId: resolvedRequestId,
              model: resolvedModel,
            });
          } else if (evt.type === "delta" && evt.text) {
            if (!gotAnyDelta) {
              gotAnyDelta = true;
              params.onStatus?.("streaming", {
                requestId: resolvedRequestId,
                model: resolvedModel,
              });
            }
            params.onDelta(evt.text);
          } else if (evt.type === "done") {
            receivedDone = true;
            resolvedModel = evt.model ?? resolvedModel;
            resolvedRequestId = evt.requestId ?? resolvedRequestId;
            resolvedReasoningLevel = evt.reasoningLevel ?? resolvedReasoningLevel;
            firstTokenMs = evt.firstTokenMs;
            totalMs = evt.totalMs;
            finishReason = evt.finishReason;
          } else if (evt.type === "error") {
            const preserved = evt.partialPreserved ?? gotAnyDelta;
            return {
              error: evt.message ?? "AI generation failed.",
              requestId: evt.requestId ?? resolvedRequestId,
              model: evt.model ?? resolvedModel,
              status: evt.httpStatus,
              code: evt.code,
              category: evt.category,
              retryable: evt.retryable ?? true,
              continuable: evt.continuable ?? preserved,
              retryAfterSeconds: evt.retryAfterSeconds,
              partialPreserved: preserved,
            };
          }
        } catch {
          // Ignore malformed partial frame
        }
      }
    }
    return null;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";

      const errResult = processBlocks(blocks);
      if (errResult) return errResult;
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      const errResult = processBlocks([buffer]);
      if (errResult) return errResult;
    }
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      throw err;
    }
    return {
      error: "Connection interrupted. You can continue or retry.",
      requestId: resolvedRequestId,
      model: resolvedModel,
      category: "stream_interrupted",
      retryable: true,
      continuable: gotAnyDelta,
      partialPreserved: gotAnyDelta,
    };
  }

  if (!receivedDone) {
    return {
      error: "Connection interrupted. You can continue or retry.",
      requestId: resolvedRequestId,
      model: resolvedModel,
      category: "stream_interrupted",
      retryable: true,
      continuable: gotAnyDelta,
      partialPreserved: gotAnyDelta,
    };
  }

  return {
    model: resolvedModel,
    requestId: resolvedRequestId,
    reasoningLevel: resolvedReasoningLevel,
    firstTokenMs,
    totalMs,
    finishReason,
    partialPreserved: gotAnyDelta,
  };
}
