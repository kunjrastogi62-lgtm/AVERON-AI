import type {
  ChatAttachment,
  ChatMessage,
  Conversation,
  HealthStatus,
  UserProfile,
} from "../types/averon";
import {
  getSupabaseClient,
  isSupabaseClientConfigured,
} from "./supabase";

// Held strictly in JS memory (never written to localStorage or sessionStorage)
let inMemoryToken: string | null = null;

export function setMemoryAccessToken(token: string | null): void {
  inMemoryToken = token;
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
  if (status === 401) return "Authentication required or session expired.";
  if (status === 403) return "Access denied by server origin or security policy.";
  if (status === 404) return "Requested API route or resource was not found (404).";
  if (status === 429) return "Too many requests. Please wait a moment and try again.";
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
        "Unable to reach Supabase authentication. Check your connection and VITE_SUPABASE_URL.",
    };
  }
  return { message };
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
  };
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { data } = await sb.auth.getSession();
    const token = data.session?.access_token;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  } else if (inMemoryToken) {
    headers.Authorization = `Bearer ${inMemoryToken}`;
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
      mode: configured ? "supabase" : "preview",
      supabaseConfigured: configured,
      model: "gemini-4-hydrogen",
      geminiConfigured: false,
    };
  }
}

export async function getCurrentUser(): Promise<UserProfile | null> {
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { data: sessionData } = await sb.auth.getSession();
    if (!sessionData.session) {
      return null;
    }
    const { data, error } = await sb.auth.getUser();
    if (error || !data.user) {
      return null;
    }
    return extractSupabaseProfile(data.user);
  }

  try {
    const res = await fetch("/api/auth/me", {
      credentials: "include",
      headers: await getAuthHeaders(),
    });
    if (res.status === 401) return null;
    const parsed = await safeReadJson<{ user?: UserProfile }>(res);
    if (!res.ok || !parsed.ok || !parsed.data.user) return null;
    return parsed.data.user;
  } catch {
    return null;
  }
}

export async function signInUser(
  email: string,
  password: string
): Promise<{
  user?: UserProfile;
  error?: string;
  unverifiedEmail?: boolean;
}> {
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    try {
      const { data, error } = await sb.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error || !data.user) {
        const mapped = mapSupabaseAuthError(error?.message ?? "Unable to sign in.");
        return { error: mapped.message, unverifiedEmail: mapped.unverifiedEmail };
      }
      return { user: extractSupabaseProfile(data.user) };
    } catch {
      return {
        error:
          "Unable to reach Supabase authentication. Check your network and Supabase URL.",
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
      error: "Could not reach the backend authentication endpoint. Ensure the server is running.",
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
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    try {
      const { data, error } = await sb.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: { display_name: displayName.trim() || email.trim().split("@")[0] },
          emailRedirectTo: `${window.location.origin}/auth`,
        },
      });
      if (error) {
        return { error: mapSupabaseAuthError(error.message).message };
      }
      // Supabase returns empty identities array for duplicate emails when email confirmation is on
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
          "Unable to reach Supabase authentication. Check your network and Supabase URL.",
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
      error: "Could not reach the backend registration endpoint. Ensure the server is running.",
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
    await sb
      .from("profiles")
      .update({ display_name: displayName.trim() })
      .eq("id", userId);
    return { user: extractSupabaseProfile(data.user) };
  }

  try {
    const res = await fetch("/api/auth/profile", {
      method: "PATCH",
      credentials: "include",
      headers: await getAuthHeaders(),
      body: JSON.stringify({ displayName: displayName.trim() }),
    });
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
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { data, error } = await sb
      .from("conversations")
      .select("id, user_id, title, model, created_at, updated_at")
      .eq("user_id", userId)
      .order("updated_at", { ascending: false });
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
  if (!res.ok) return [];
  const parsed = await safeReadJson<{ conversations: Conversation[] }>(res);
  return parsed.ok ? parsed.data.conversations : [];
}

export async function createConversation(
  userId: string,
  title: string,
  model: string
): Promise<Conversation | null> {
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { data, error } = await sb
      .from("conversations")
      .insert({ user_id: userId, title, model })
      .select("id, user_id, title, model, created_at, updated_at")
      .single();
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
    if (error || !data) return null;

    if (role === "user") {
      const clean = content.replace(/\s+/g, " ").trim();
      const autoTitle =
        clean.length > 48 ? `${clean.slice(0, 48)}...` : clean || "New conversation";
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
  if (!res.ok) return null;
  const parsed = await safeReadJson<{ message: ChatMessage }>(res);
  return parsed.ok ? parsed.data.message : null;
}

export async function updateMessageContent(
  conversationId: string,
  messageId: string,
  content: string
): Promise<ChatMessage | null> {
  const sb = getSupabaseClient();
  if (sb && isSupabaseClientConfigured()) {
    const { data, error } = await sb
      .from("messages")
      .update({ content: content.trim() })
      .eq("id", messageId)
      .eq("conversation_id", conversationId)
      .select("id, conversation_id, role, content, status, created_at")
      .single();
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
      body: JSON.stringify({ content: content.trim() }),
    }
  );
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
    const { data: target } = await sb
      .from("messages")
      .select("created_at")
      .eq("id", fromMessageId)
      .eq("conversation_id", conversationId)
      .maybeSingle();
    if (!target) return false;

    const query = sb
      .from("messages")
      .delete()
      .eq("conversation_id", conversationId);

    const { error } = inclusive
      ? await query.gte("created_at", target.created_at)
      : await query.gt("created_at", target.created_at);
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
  return res.ok;
}

export async function streamChatCompletion(params: {
  conversationId: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  attachments?: ChatAttachment[];
  signal: AbortSignal;
  onDelta: (delta: string) => void;
}): Promise<{ model?: string; error?: string }> {
  const res = await fetch("/api/ai/chat", {
    method: "POST",
    credentials: "include",
    headers: await getAuthHeaders(),
    signal: params.signal,
    body: JSON.stringify({
      conversationId: params.conversationId,
      messages: params.messages,
      attachments: params.attachments?.map((a) => ({
        name: a.name,
        mimeType: a.mimeType,
        kind: a.kind,
        data: a.data,
      })),
    }),
  });

  if (!res.ok) {
    const parsed = await safeReadJson<{ error?: string }>(res);
    if (parsed.ok && parsed.data.error) {
      return { error: parsed.data.error };
    }
    return {
      error: formatHttpFallbackError(res.status, "Unable to generate response."),
    };
  }

  const reader = res.body?.getReader();
  if (!reader) {
    return { error: "Streaming is unavailable in this browser." };
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let resolvedModel: string | undefined;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n\n");
    buffer = lines.pop() ?? "";

    for (const block of lines) {
      const trimmed = block.trim();
      if (!trimmed.startsWith("data:")) continue;
      const jsonStr = trimmed.slice(5).trim();
      if (!jsonStr) continue;
      try {
        const evt = JSON.parse(jsonStr) as {
          type: "delta" | "done" | "error";
          text?: string;
          model?: string;
          message?: string;
        };
        if (evt.type === "delta" && evt.text) {
          params.onDelta(evt.text);
        } else if (evt.type === "done") {
          resolvedModel = evt.model;
        } else if (evt.type === "error") {
          return { error: evt.message ?? "AI generation failed." };
        }
      } catch {
        // Ignore malformed partial frame
      }
    }
  }

  return { model: resolvedModel };
}
