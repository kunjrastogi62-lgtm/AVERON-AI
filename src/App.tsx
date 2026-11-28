import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { AnimatedBackground } from "./components/AnimatedBackground";
import { WelcomeScreen } from "./components/WelcomeScreen";

const AuthView = lazy(() =>
  import("./components/AuthView").then((m) => ({ default: m.AuthView }))
);
const ChatWorkspace = lazy(() =>
  import("./components/ChatWorkspace").then((m) => ({
    default: m.ChatWorkspace,
  }))
);
const LegalPages = lazy(() =>
  import("./components/LegalPages").then((m) => ({ default: m.LegalPages }))
);
import {
  extractSupabaseProfile,
  fetchHealthStatus,
  restoreAuthSession,
  setAuthoritativeMode,
  signOutUser,
  subscribeToAuthInvalidation,
} from "./lib/averonApi";
import {
  configureRuntimeSupabase,
  getSupabaseClient,
  isSupabaseClientConfigured,
} from "./lib/supabase";
import type {
  AppRoute,
  AuthStatus,
  PersistenceMode,
  UserProfile,
} from "./types/averon";

const VALID_ROUTES = new Set<AppRoute>([
  "/",
  "/auth",
  "/auth/reset",
  "/chat",
  "/privacy",
  "/terms",
  "/cookies",
]);

function normalizePath(pathname: string): AppRoute {
  if (VALID_ROUTES.has(pathname as AppRoute)) {
    return pathname as AppRoute;
  }
  return "/";
}

function readOAuthErrorFromUrl(): string | null {
  const searchParams = new URLSearchParams(window.location.search);
  const hashRaw = window.location.hash.startsWith("#")
    ? window.location.hash.slice(1)
    : window.location.hash;
  const hashParams = new URLSearchParams(hashRaw);

  const errorCode = searchParams.get("error") || hashParams.get("error");
  const errorDesc =
    searchParams.get("error_description") ||
    hashParams.get("error_description");

  if (!errorCode && !errorDesc) return null;

  if (errorCode === "access_denied") {
    return "Google sign-in was cancelled before completion.";
  }
  return errorDesc || "Authentication callback failed. Please try again.";
}

function cleanOAuthCallbackParams(): void {
  const searchParams = new URLSearchParams(window.location.search);
  const hasOAuthQuery =
    searchParams.has("code") ||
    searchParams.has("state") ||
    searchParams.has("error") ||
    searchParams.has("error_description");
  const hasOAuthHash =
    window.location.hash.includes("access_token=") ||
    window.location.hash.includes("error=");

  if (hasOAuthQuery || hasOAuthHash) {
    const cleanPath = normalizePath(window.location.pathname);
    window.history.replaceState({}, "", cleanPath);
  }
}

export default function App() {
  const [route, setRoute] = useState<AppRoute>(() =>
    normalizePath(window.location.pathname)
  );
  const [intendedRoute, setIntendedRoute] = useState<AppRoute>("/chat");
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus>("initializing");
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [configWarning, setConfigWarning] = useState<string | null>(null);
  const [model, setModel] = useState("gemini-4-hydrogen");
  const [mode, setMode] = useState<PersistenceMode>(
    isSupabaseClientConfigured() ? "supabase" : "preview"
  );

  const navigate = useCallback((nextRoute: AppRoute, replace = false) => {
    setRoute((prev) => {
      if (prev === nextRoute) return prev;
      if (replace) {
        window.history.replaceState({}, "", nextRoute);
      } else {
        window.history.pushState({}, "", nextRoute);
      }
      return nextRoute;
    });
  }, []);

  const handleSessionExpired = useCallback(
    (reason = "Your session has expired. Please sign in again.") => {
      setUser(null);
      setAuthStatus("unauthenticated");
      setOauthError(reason);
      setIntendedRoute("/chat");
      navigate("/auth", true);
    },
    [navigate]
  );

  useEffect(() => {
    const onPopState = () => {
      setRoute(normalizePath(window.location.pathname));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const callbackError = readOAuthErrorFromUrl();
    if (callbackError) {
      setOauthError(callbackError);
      window.history.replaceState({}, "", "/auth");
      setRoute("/auth");
    }

    let active = true;
    let unsubscribeAuth: (() => void) | undefined;
    const unsubscribeInvalidation = subscribeToAuthInvalidation((reason) => {
      if (!active) return;
      handleSessionExpired(reason);
    });

    (async () => {
      const health = await fetchHealthStatus();
      if (!active) return;

      if (health.supabasePublicConfig) {
        configureRuntimeSupabase(
          health.supabasePublicConfig.url,
          health.supabasePublicConfig.publishableKey
        );
      }

      const clientReady = isSupabaseClientConfigured();
      let resolvedMode: PersistenceMode;
      let warning: string | null = null;

      if (clientReady) {
        resolvedMode = "supabase";
        if (health.ok && !health.supabaseConfigured) {
          warning =
            "Client Supabase is configured, but server SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY is missing for backend API verification.";
        }
      } else if (health.mode === "supabase") {
        resolvedMode = "unconfigured";
        warning =
          "Server is in Supabase mode, but public Supabase client credentials are missing or invalid.";
      } else if (health.mode === "unconfigured") {
        resolvedMode = "unconfigured";
        const diag = health.diagnostics;
        if (diag && (!diag.hasSupabaseUrl || !diag.hasSupabasePublicKey)) {
          const missing = [
            !diag.hasSupabaseUrl ? "SUPABASE_URL / VITE_SUPABASE_URL" : null,
            !diag.hasSupabasePublicKey
              ? "SUPABASE_PUBLISHABLE_KEY / VITE_SUPABASE_PUBLISHABLE_KEY"
              : null,
          ]
            .filter(Boolean)
            .join(" and ");
          warning = `Authentication is not configured. Missing deployment environment variable(s): ${missing}.`;
        } else {
          warning =
            "Authentication is not configured. Please contact the application administrator.";
        }
      } else {
        resolvedMode = "preview";
      }

      setAuthoritativeMode(resolvedMode);
      setModel(health.model);
      setMode(resolvedMode);
      setConfigWarning(warning);

      const sb = getSupabaseClient();
      if (sb && clientReady) {
        const { data: sub } = sb.auth.onAuthStateChange((event, session) => {
          if (!active) return;
          if (event === "PASSWORD_RECOVERY") {
            if (session?.user) {
              setUser(extractSupabaseProfile(session.user));
              setAuthStatus("authenticated");
            }
            navigate("/auth/reset", true);
            return;
          }
          if (event === "SIGNED_OUT") {
            setUser(null);
            setAuthStatus("unauthenticated");
            return;
          }
          if (
            (event === "INITIAL_SESSION" ||
              event === "SIGNED_IN" ||
              event === "TOKEN_REFRESHED" ||
              event === "USER_UPDATED") &&
            session?.user
          ) {
            setUser(extractSupabaseProfile(session.user));
            setAuthStatus("authenticated");
            setOauthError(null);
            cleanOAuthCallbackParams();
          }
        });
        unsubscribeAuth = () => sub.subscription.unsubscribe();
      }

      const restored = await restoreAuthSession();
      if (!active) return;

      cleanOAuthCallbackParams();
      setUser(restored.user);
      setAuthStatus(restored.status);
      if (
        restored.status === "unauthenticated" &&
        restored.error &&
        normalizePath(window.location.pathname) === "/chat"
      ) {
        setOauthError(restored.error);
      }
    })();

    return () => {
      active = false;
      unsubscribeAuth?.();
      unsubscribeInvalidation();
    };
  }, [handleSessionExpired, navigate]);

  useEffect(() => {
    if (authStatus === "initializing" || authStatus === "refreshing") return;
    if (authStatus === "unauthenticated" || !user) {
      if (route === "/chat") {
        setIntendedRoute("/chat");
        navigate("/auth", true);
      }
      return;
    }

    if (route === "/auth" && user) {
      navigate(intendedRoute || "/chat", true);
    }
  }, [authStatus, route, user, intendedRoute, navigate]);

  const handleGetStarted = () => {
    setIntendedRoute("/chat");
    if (user && authStatus !== "unauthenticated") {
      navigate("/chat");
    } else {
      navigate("/auth");
    }
  };

  const handleAuthSuccess = (authenticatedUser: UserProfile) => {
    setOauthError(null);
    setUser(authenticatedUser);
    setAuthStatus("authenticated");
    navigate(intendedRoute || "/chat", true);
  };

  const handleSignOut = async () => {
    await signOutUser();
    setUser(null);
    setAuthStatus("unauthenticated");
    setOauthError(null);
    navigate("/", true);
  };

  const isAuthRoute = route === "/auth" || route === "/auth/reset";
  const isWaitingForSession =
    (authStatus === "initializing" || authStatus === "refreshing") &&
    (isAuthRoute || route === "/chat");

  const spinnerOverlay = (
    <div
      aria-busy="true"
      aria-label="Restoring session"
      className="relative z-10 flex min-h-[100dvh] flex-col items-center justify-center gap-3 bg-transparent"
    >
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-600 border-t-sky-400" />
      <p className="text-xs tracking-wide text-slate-400">Verifying session...</p>
    </div>
  );

  return (
    <div className="relative min-h-[100dvh] bg-[#06080D] text-[#F1F5F9]">
      {route !== "/chat" && <AnimatedBackground subtle={route !== "/"} />}

      {route === "/" && (
        <WelcomeScreen
          user={user}
          onGetStarted={handleGetStarted}
          onNavigate={(r) => navigate(r)}
        />
      )}

      {isWaitingForSession ? (
        spinnerOverlay
      ) : (
        <Suspense fallback={spinnerOverlay}>
          {isAuthRoute && (
            <AuthView
              initialTab={route === "/auth/reset" ? "reset" : "signin"}
              mode={mode}
              externalError={oauthError}
              configWarning={configWarning}
              onSuccess={handleAuthSuccess}
              onNavigate={(r) => navigate(r)}
            />
          )}

          {route === "/chat" &&
            user &&
            (authStatus === "authenticated" ||
              authStatus === "temporarily_unavailable") && (
              <ChatWorkspace
                user={user}
                model={model}
                mode={mode}
                authStatus={authStatus}
                onUserUpdated={setUser}
                onSessionExpired={handleSessionExpired}
                onSignOut={handleSignOut}
                onNavigate={(r) => navigate(r)}
              />
            )}

          {(route === "/privacy" ||
            route === "/terms" ||
            route === "/cookies") && (
            <LegalPages route={route} onNavigate={(r) => navigate(r)} />
          )}
        </Suspense>
      )}
    </div>
  );
}
