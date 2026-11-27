export type AppRoute =
  | "/"
  | "/auth"
  | "/auth/reset"
  | "/chat"
  | "/privacy"
  | "/terms"
  | "/cookies";

export type PersistenceMode = "supabase" | "preview";

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  createdAt?: string;
}

export interface Conversation {
  id: string;
  userId: string;
  title: string;
  model: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  status: "completed" | "streaming" | "stopped" | "error";
  createdAt: string;
}

export interface HealthStatus {
  ok: boolean;
  mode: PersistenceMode;
  model: string;
  geminiConfigured: boolean;
}
