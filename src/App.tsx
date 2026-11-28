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
  getCurrentUser,
  signOutUser,
} from "./lib/averonApi";
import {
  configureRuntimeSupabase,
  getSupabaseClient,
  isSupabaseClientConfigured,
} from "./lib/supabase";
import type { AppRoute, PersistenceMode, UserProfile } from "./types/averon";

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

export default function App() {
  const [route, setRoute] = useState<AppRoute>(() =>
    normalizePath(window.location.pathname)
  );
  const [intendedRoute, setIntendedRoute] = useState<AppRoute>("/chat");
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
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
      setModel(health.model);
      setMode(clientReady ? "supabase" : health.mode);

      if (health.mode === "supabase" && !clientReady) {
        setConfigWarning(
          "Server is in Supabase mode, but VITE_SUPABASE_URL or a safe public VITE_SUPABASE_PUBLISHABLE_KEY is missing on the client."
        );
      } else if (health.mode === "preview" && clientReady) {
        setConfigWarning(
          "Client has Supabase configured, but server SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY is missing."
        );
      } else {
        setConfigWarning(null);
      }

      const sb = getSupabaseClient();
      if (sb && clientReady) {
        const { data: sub } = sb.auth.onAuthStateChange((event, session) => {
          if (event === "PASSWORD_RECOVERY") {
            navigate("/auth/reset", true);
            return;
          }
          if (event === "SIGNED_OUT") {
            setUser(null);
            return;
          }
          if (
            (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") &&
            session?.user
          ) {
            setUser(extractSupabaseProfile(session.user));
            setOauthError(null);
          }
        });
        unsubscribeAuth = () => sub.subscription.unsubscribe();
      }

      const currentUser = await getCurrentUser();
      if (!active) return;
      setUser(currentUser);
      setAuthChecked(true);
    })();

    return () => {
      active = false;
      unsubscribeAuth?.();
    };
  }, [navigate]);

  useEffect(() => {
    if (!authChecked) return;
    if (route === "/chat" && !user) {
      setIntendedRoute("/chat");
      navigate("/auth", true);
    } else if (route === "/auth" && user) {
      navigate(intendedRoute, true);
    }
  }, [authChecked, route, user, intendedRoute, navigate]);

  const handleGetStarted = () => {
    setIntendedRoute("/chat");
    if (user) {
      navigate("/chat");
    } else {
      navigate("/auth");
    }
  };

  const handleAuthSuccess = (authenticatedUser: UserProfile) => {
    setOauthError(null);
    setUser(authenticatedUser);
    navigate(intendedRoute || "/chat", true);
  };

  const handleSignOut = async () => {
    await signOutUser();
    setUser(null);
    navigate("/", true);
  };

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

      <Suspense
        fallback={
          <div
            aria-busy="true"
            className="relative z-10 flex min-h-[100dvh] items-center justify-center bg-transparent"
          >
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-600 border-t-sky-400" />
          </div>
        }
      >
        {(route === "/auth" || route === "/auth/reset") && (
          <AuthView
            initialTab={route === "/auth/reset" ? "reset" : "signin"}
            mode={mode}
            externalError={oauthError}
            configWarning={configWarning}
            onSuccess={handleAuthSuccess}
            onNavigate={(r) => navigate(r)}
          />
        )}

        {route === "/chat" && user && (
          <ChatWorkspace
            user={user}
            model={model}
            mode={mode}
            onUserUpdated={setUser}
            onSignOut={handleSignOut}
            onNavigate={(r) => navigate(r)}
          />
        )}

        {(route === "/privacy" || route === "/terms" || route === "/cookies") && (
          <LegalPages route={route} onNavigate={(r) => navigate(r)} />
        )}
      </Suspense>
    </div>
  );
}
