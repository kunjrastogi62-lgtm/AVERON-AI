import type {
  ChatMessage,
  Conversation,
  HealthStatus,
  UserProfile,
} from "../types/averon";
import { isSupabaseClientConfigured, supabase } from "./supabase";

// Held strictly in JS memory (never written to localStorage or sessionStorage)
let inMemoryToken: string | null = null;

export function setMemoryAccessToken(token: string | null): void {
  inMemoryToken = token;
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
  };
  if (supabase && isSupabaseClientConfigured) {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  } else if (inMemoryToken) {
    headers.Authorization = `Bearer ${inMemoryToken}`;
  }
  return headers;
}

export async function fetchHealthStatus(): Promise<HealthStatus> {
  try {
    const res = await fetch("/api/health", { credentials: "include" });
    if (!res.ok) throw new Error("Health check failed");
    return (await res.json()) as HealthStatus;
  } catch {
    return {
      ok: false,
      mode: isSupabaseClientConfigured ? "supabase" : "preview",
      model: "gemini-4-hydrogen",
      geminiConfigured: false,
    };
  }
}

export async function getCurrentUser(): Promise<UserProfile | null> {
  if (supabase && isSupabaseClientConfigured) {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;
    const meta = data.user.user_metadata as Record<string, unknown> | undefined;
    const displayName =
      typeof meta?.display_name === "string" && meta.display_name.trim()
        ? meta.display_name.trim()
        : (data.user.email ?? "Averon User").split("@")[0];
    return {
      id: data.user.id,
      email: data.user.email ?? "",
      displayName,
      createdAt: data.user.created_at,
    };
  }

  const res = await fetch("/api/auth/me", {
    credentials: "include",
    headers: await getAuthHeaders(),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { user: UserProfile };
  return data.user;
}

export async function signInUser(
  email: string,
  password: string
): Promise<{ user?: UserProfile; error?: string }> {
  if (supabase && isSupabaseClientConfigured) {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error || !data.user) {
      return { error: error?.message ?? "Unable to sign in." };
    }
    const meta = data.user.user_metadata as Record<string, unknown> | undefined;
    return {
      user: {
        id: data.user.id,
        email: data.user.email ?? email.trim(),
        displayName:
          typeof meta?.display_name === "string" && meta.display_name.trim()
            ? meta.display_name.trim()
            : email.trim().split("@")[0],
        createdAt: data.user.created_at,
      },
    };
  }

  const res = await fetch("/api/auth/login", {
    method: "POST",
    credentials: "include",
    headers: await getAuthHeaders(),
    body: JSON.stringify({ email: email.trim(), password }),
  });
  const payload = (await res.json()) as {
    user?: UserProfile;
    token?: string;
    error?: string;
  };
  if (!res.ok || !payload.user) {
    return { error: payload.error ?? "Unable to sign in." };
  }
  if (payload.token) {
    setMemoryAccessToken(payload.token);
  }
  return { user: payload.user };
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
  if (supabase && isSupabaseClientConfigured) {
    const { data, error } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        data: { display_name: displayName.trim() || email.trim().split("@")[0] },
        emailRedirectTo: `${window.location.origin}/auth`,
      },
    });
    if (error) {
      return { error: error.message };
    }
    if (!data.session) {
      return { requiresEmailVerification: true };
    }
    if (data.user) {
      return {
        user: {
          id: data.user.id,
          email: data.user.email ?? email.trim(),
          displayName: displayName.trim() || email.trim().split("@")[0],
          createdAt: data.user.created_at,
        },
      };
    }
  }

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
  const payload = (await res.json()) as {
    user?: UserProfile;
    token?: string;
    error?: string;
  };
  if (!res.ok || !payload.user) {
    return { error: payload.error ?? "Unable to create account." };
  }
  if (payload.token) {
    setMemoryAccessToken(payload.token);
  }
  return { user: payload.user };
}

export async function requestPasswordRecovery(
  email: string
): Promise<{ ok: boolean; message: string }> {
  if (supabase && isSupabaseClientConfigured) {
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/auth/reset`,
    });
    if (error) {
      return { ok: false, message: error.message };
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
  if (supabase && isSupabaseClientConfigured) {
    const { error } = await supabase.auth.updateUser({ password: newPassword });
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
  if (supabase && isSupabaseClientConfigured) {
    const { data, error } = await supabase.auth.updateUser({
      data: { display_name: displayName.trim() },
    });
    if (error || !data.user) {
      return { error: error?.message ?? "Unable to update profile." };
    }
    await supabase
      .from("profiles")
      .update({ display_name: displayName.trim() })
      .eq("id", userId);
    return {
      user: {
        id: data.user.id,
        email: data.user.email ?? "",
        displayName: displayName.trim(),
      },
    };
  }

  const res = await fetch("/api/auth/profile", {
    method: "PATCH",
    credentials: "include",
    headers: await getAuthHeaders(),
    body: JSON.stringify({ displayName: displayName.trim() }),
  });
  const payload = (await res.json()) as { user?: UserProfile; error?: string };
  if (!res.ok || !payload.user) {
    return { error: payload.error ?? "Unable to update profile." };
  }
  return { user: payload.user };
}

export async function signOutUser(): Promise<void> {
  setMemoryAccessToken(null);
  if (supabase && isSupabaseClientConfigured) {
    await supabase.auth.signOut();
    return;
  }
  await fetch("/api/auth/logout", {
    method: "POST",
    credentials: "include",
    headers: await getAuthHeaders(),
  });
}

export async function listConversations(userId: string): Promise<Conversation[]> {
  if (supabase && isSupabaseClientConfigured) {
    const { data, error } = await supabase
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
  const data = (await res.json()) as { conversations: Conversation[] };
  return data.conversations;
}

export async function createConversation(
  userId: string,
  title: string,
  model: string
): Promise<Conversation | null> {
  if (supabase && isSupabaseClientConfigured) {
    const { data, error } = await supabase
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
  const data = (await res.json()) as { conversation: Conversation };
  return data.conversation;
}

export async function renameConversation(
  conversationId: string,
  title: string
): Promise<Conversation | null> {
  if (supabase && isSupabaseClientConfigured) {
    const { data, error } = await supabase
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

  const res = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
    method: "PATCH",
    credentials: "include",
    headers: await getAuthHeaders(),
    body: JSON.stringify({ title: title.trim() }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { conversation: Conversation };
  return data.conversation;
}

export async function removeConversation(conversationId: string): Promise<boolean> {
  if (supabase && isSupabaseClientConfigured) {
    const { error } = await supabase
      .from("conversations")
      .delete()
      .eq("id", conversationId);
    return !error;
  }

  const res = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
    method: "DELETE",
    credentials: "include",
    headers: await getAuthHeaders(),
  });
  return res.ok;
}

export async function listMessages(conversationId: string): Promise<ChatMessage[]> {
  if (supabase && isSupabaseClientConfigured) {
    const { data, error } = await supabase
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
  const data = (await res.json()) as { messages: ChatMessage[] };
  return data.messages;
}

export async function saveMessage(
  userId: string,
  conversationId: string,
  role: "user" | "assistant",
  content: string,
  status: "completed" | "stopped" | "error" = "completed"
): Promise<ChatMessage | null> {
  if (supabase && isSupabaseClientConfigured) {
    const { data, error } = await supabase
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
      await supabase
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
  const data = (await res.json()) as { message: ChatMessage };
  return data.message;
}

export async function streamChatCompletion(params: {
  conversationId: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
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
    }),
  });

  if (!res.ok) {
    try {
      const errData = (await res.json()) as { error?: string };
      return { error: errData.error ?? "Unable to generate response." };
    } catch {
      return { error: `Request failed (${res.status}).` };
    }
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
