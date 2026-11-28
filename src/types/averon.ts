export type AppRoute =
  | "/"
  | "/auth"
  | "/auth/reset"
  | "/chat"
  | "/privacy"
  | "/terms"
  | "/cookies";

export type PersistenceMode = "supabase" | "preview" | "unconfigured";

export type AuthStatus =
  | "initializing"
  | "unauthenticated"
  | "authenticated"
  | "refreshing"
  | "temporarily_unavailable";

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

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType:
    | "image/png"
    | "image/jpeg"
    | "image/webp"
    | "text/plain"
    | "text/markdown"
    | "text/csv"
    | "application/json";
  kind: "image" | "text";
  data: string;
  sizeBytes: number;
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
  supabaseConfigured?: boolean;
  previewAllowed?: boolean;
  previewPersistent?: boolean;
  supabasePublicConfig?: {
    url: string;
    publishableKey: string;
  };
  diagnostics?: {
    hasSupabaseUrl: boolean;
    hasSupabasePublicKey: boolean;
    hasGeminiKey: boolean;
  };
  model: string;
  geminiConfigured: boolean;
}
