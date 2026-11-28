import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";
import { AuthView } from "../src/components/AuthView";
import {
  clearLastApiNotice,
  getLastApiNotice,
  listConversations,
  restoreAuthSession,
  setAuthoritativeMode,
  signInUser,
  signInWithGoogle,
  signOutUser,
  streamChatCompletion,
  subscribeToAuthInvalidation,
} from "../src/lib/averonApi";
import {
  configureRuntimeSupabase,
  resetSupabaseClientForTests,
} from "../src/lib/supabase";

type AuthListener = (
  event: string,
  session: { access_token: string; user: Record<string, unknown> } | null
) => void;

function createMockSupabaseClient(overrides?: {
  session?: {
    access_token: string;
    expires_at?: number;
    user: Record<string, unknown>;
  } | null;
  getUserResult?: {
    data: { user: Record<string, unknown> | null };
    error: { status?: number; message: string; name?: string } | null;
  };
  refreshResult?: {
    data: {
      session: {
        access_token: string;
        expires_at?: number;
        user: Record<string, unknown>;
      } | null;
    };
    error: { status?: number; message: string; name?: string } | null;
  };
  signInResult?: {
    data: { user: Record<string, unknown> | null };
    error: { message: string } | null;
  };
  oauthResult?: { error: { message: string } | null };
  dbError?: { code?: string; message: string; status?: number } | null;
}) {
  let listener: AuthListener | null = null;
  const unsubscribe = vi.fn();
  const signOut = vi.fn(async () => ({ error: null }));
  const getSession = vi.fn(async () => ({
    data: { session: overrides?.session ?? null },
    error: null,
  }));
  const getUser = vi.fn(
    async () =>
      overrides?.getUserResult ?? {
        data: { user: overrides?.session?.user ?? null },
        error: null,
      }
  );
  const refreshSession = vi.fn(
    async () =>
      overrides?.refreshResult ?? {
        data: { session: null },
        error: { status: 401, message: "Invalid Refresh Token" },
      }
  );
  const signInWithPassword = vi.fn(
    async () =>
      overrides?.signInResult ?? {
        data: {
          user: {
            id: "supa-user-1",
            email: "founder@averon.ai",
            user_metadata: { display_name: "Founder" },
          },
        },
        error: null,
      }
  );
  const signInWithOAuth = vi.fn(
    async () => overrides?.oauthResult ?? { error: null }
  );
  const onAuthStateChange = vi.fn((cb: AuthListener) => {
    listener = cb;
    return { data: { subscription: { unsubscribe } } };
  });

  const from = vi.fn(() => ({
    select: () => ({
      eq: () => ({
        order: async () => ({
          data: overrides?.dbError ? null : [],
          error: overrides?.dbError ?? null,
        }),
      }),
    }),
  }));

  const client = {
    auth: {
      getSession,
      getUser,
      refreshSession,
      signInWithPassword,
      signInWithOAuth,
      signOut,
      onAuthStateChange,
    },
    from,
  } as unknown as SupabaseClient;

  return {
    client,
    unsubscribe,
    signOut,
    getSession,
    getUser,
    refreshSession,
    signInWithPassword,
    signInWithOAuth,
    emit(
      event: string,
      session: { access_token: string; user: Record<string, unknown> } | null
    ) {
      listener?.(event, session);
    },
  };
}

describe("Averon AI Authentication State Machine, Token Refresh & Recovery", () => {
  beforeEach(() => {
    resetSupabaseClientForTests(null);
    setAuthoritativeMode(null);
    clearLastApiNotice();
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    cleanup();
    resetSupabaseClientForTests(null);
    vi.restoreAllMocks();
  });

  it("rejects service_role keys in configureRuntimeSupabase", () => {
    const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const payload = btoa(JSON.stringify({ role: "service_role" }));
    expect(
      configureRuntimeSupabase(
        "https://example.supabase.co",
        `${header}.${payload}.sig`
      )
    ).toBe(false);
    expect(configureRuntimeSupabase("https://example.supabase.co", "sb_secret_abc")).toBe(
      false
    );
  });

  it("restores authenticated Supabase session and proactively refreshes expiring tokens", async () => {
    const expiredSoon = Math.floor(Date.now() / 1000) + 15;
    const mock = createMockSupabaseClient({
      session: {
        access_token: "old-token",
        expires_at: expiredSoon,
        user: {
          id: "u-1",
          email: "alex@averon.ai",
          user_metadata: { display_name: "Alex" },
        },
      },
      refreshResult: {
        data: {
          session: {
            access_token: "fresh-token",
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: {
              id: "u-1",
              email: "alex@averon.ai",
              user_metadata: { display_name: "Alex" },
            },
          },
        },
        error: null,
      },
      getUserResult: {
        data: {
          user: {
            id: "u-1",
            email: "alex@averon.ai",
            user_metadata: { display_name: "Alex" },
          },
        },
        error: null,
      },
    });
    resetSupabaseClientForTests(mock.client);
    setAuthoritativeMode("supabase");

    const restored = await restoreAuthSession();
    expect(mock.refreshSession).toHaveBeenCalledTimes(1);
    expect(restored.status).toBe("authenticated");
    expect(restored.user?.email).toBe("alex@averon.ai");
  });

  it("preserves session as temporarily_unavailable on transient network error without calling signOut", async () => {
    const mock = createMockSupabaseClient({
      session: {
        access_token: "valid-token",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: {
          id: "u-2",
          email: "offline@averon.ai",
          user_metadata: { display_name: "Offline User" },
        },
      },
      getUserResult: {
        data: { user: null },
        error: { message: "Failed to fetch", name: "AuthRetryableFetchError" },
      },
    });
    resetSupabaseClientForTests(mock.client);
    setAuthoritativeMode("supabase");

    const restored = await restoreAuthSession();
    expect(restored.status).toBe("temporarily_unavailable");
    expect(restored.user?.email).toBe("offline@averon.ai");
    expect(mock.signOut).not.toHaveBeenCalled();
  });

  it("transitions to unauthenticated when Supabase returns 401 and refresh fails", async () => {
    const mock = createMockSupabaseClient({
      session: {
        access_token: "revoked-token",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: "u-3", email: "revoked@averon.ai" },
      },
      getUserResult: {
        data: { user: null },
        error: { status: 401, message: "Invalid JWT" },
      },
      refreshResult: {
        data: { session: null },
        error: { status: 400, message: "Invalid Refresh Token" },
      },
    });
    resetSupabaseClientForTests(mock.client);
    setAuthoritativeMode("supabase");

    const restored = await restoreAuthSession();
    expect(restored.status).toBe("unauthenticated");
    expect(restored.user).toBeNull();
    expect(restored.error).toBe("Your session has expired. Please sign in again.");
  });

  it("retries POST /api/ai/chat once after 401 with refreshed Bearer token and expires cleanly if still 401", async () => {
    const mock = createMockSupabaseClient({
      session: {
        access_token: "stale-jwt",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: "u-4", email: "chat@averon.ai" },
      },
      refreshResult: {
        data: {
          session: {
            access_token: "refreshed-jwt",
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: { id: "u-4", email: "chat@averon.ai" },
          },
        },
        error: null,
      },
    });
    resetSupabaseClientForTests(mock.client);
    setAuthoritativeMode("supabase");

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Expired" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Still invalid" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        })
      );

    const onInvalidated = vi.fn();
    const unsub = subscribeToAuthInvalidation(onInvalidated);

    const result = await streamChatCompletion({
      conversationId: "conv-1",
      messages: [{ role: "user", content: "Hello" }],
      signal: new AbortController().signal,
      onDelta: vi.fn(),
    });

    unsub();

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const secondHeaders = fetchSpy.mock.calls[1][1]?.headers as Record<string, string>;
    expect(secondHeaders.Authorization).toBe("Bearer refreshed-jwt");
    expect(result.authExpired).toBe(true);
    expect(result.error).toBe("Your session has expired. Please sign in again.");
    expect(onInvalidated).toHaveBeenCalledTimes(1);
  });

  it("initiates Supabase email login, Google OAuth redirect, logout, and surfaces PGRST205 schema notices", async () => {
    const mock = createMockSupabaseClient({
      dbError: {
        code: "PGRST205",
        message: "Could not find the table 'public.conversations' in the schema cache",
      },
    });
    resetSupabaseClientForTests(mock.client);
    setAuthoritativeMode("supabase");

    const login = await signInUser("founder@averon.ai", "StrongPass123!");
    expect(login.user?.email).toBe("founder@averon.ai");

    const google = await signInWithGoogle();
    expect(google.error).toBeUndefined();
    expect(mock.signInWithOAuth).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "google" })
    );

    await listConversations("supa-user-1");
    expect(getLastApiNotice()).toContain("20261128000001_init_averon_schema.sql");

    await signOutUser();
    expect(mock.signOut).toHaveBeenCalledTimes(1);
  });

  it("renders App with loading state while initializing, preserves /chat after refresh, and never flashes Preview Session", async () => {
    const mock = createMockSupabaseClient({
      session: {
        access_token: "live-jwt",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: {
          id: "u-app",
          email: "persisted@averon.ai",
          user_metadata: { display_name: "Persisted User" },
        },
      },
    });
    resetSupabaseClientForTests(mock.client);

    window.history.replaceState({}, "", "/chat");

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          mode: "supabase",
          supabaseConfigured: true,
          model: "gemini-4-hydrogen",
          geminiConfigured: true,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    const { unmount } = render(<App />);

    // Initial state shows loading screen before auth check settles
    expect(screen.getByText("Verifying session...")).toBeInTheDocument();
    expect(screen.queryByText(/Preview Session/i)).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("Persisted User")).toBeInTheDocument();
    });
    expect(window.location.pathname).toBe("/chat");

    unmount();
    expect(mock.unsubscribe).toHaveBeenCalledTimes(1);
    fetchMock.mockRestore();
  });

  it("disables login actions and displays configuration error in unconfigured mode", () => {
    render(
      <AuthView
        mode="unconfigured"
        configWarning="Authentication is not configured. Please contact the application administrator."
        onSuccess={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByText("Configuration Required")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Authentication is not configured. Please contact the application administrator."
      )
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Continue with Google/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
  });

  it("cleans OAuth ?code= parameter after successful session restoration", async () => {
    const mock = createMockSupabaseClient({
      session: {
        access_token: "oauth-jwt",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: {
          id: "u-oauth",
          email: "oauth@averon.ai",
          user_metadata: { full_name: "Google User" },
        },
      },
    });
    resetSupabaseClientForTests(mock.client);
    window.history.replaceState({}, "", "/auth?code=pkce-code-123");

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          mode: "supabase",
          supabaseConfigured: true,
          model: "gemini-4-hydrogen",
          geminiConfigured: true,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Google User")).toBeInTheDocument();
    });
    expect(window.location.search).toBe("");
    expect(window.location.pathname).toBe("/chat");

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => {
      expect(mock.signOut).toHaveBeenCalledTimes(1);
    });
  });

  it("triggers session invalidation on PGRST303 expired JWT error from Supabase queries", async () => {
    const mock = createMockSupabaseClient({
      dbError: {
        code: "PGRST303",
        message: "JWT expired",
      },
    });
    resetSupabaseClientForTests(mock.client);
    setAuthoritativeMode("supabase");

    const invalidated = vi.fn();
    const unsub = subscribeToAuthInvalidation(invalidated);
    await listConversations("u-expired");
    unsub();

    expect(invalidated).toHaveBeenCalledWith(
      "Your session has expired. Please sign in again."
    );
  });
});
