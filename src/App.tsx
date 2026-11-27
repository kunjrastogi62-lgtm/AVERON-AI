import { useCallback, useEffect, useState } from "react";
import { AnimatedBackground } from "./components/AnimatedBackground";
import { AuthView } from "./components/AuthView";
import { ChatWorkspace } from "./components/ChatWorkspace";
import { LegalPages } from "./components/LegalPages";
import { WelcomeScreen } from "./components/WelcomeScreen";
import {
  fetchHealthStatus,
  getCurrentUser,
  signOutUser,
} from "./lib/averonApi";
import { isSupabaseClientConfigured, supabase } from "./lib/supabase";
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

export default function App() {
  const [route, setRoute] = useState<AppRoute>(() =>
    normalizePath(window.location.pathname)
  );
  const [intendedRoute, setIntendedRoute] = useState<AppRoute>("/chat");
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [model, setModel] = useState("gemini-4-hydrogen");
  const [mode, setMode] = useState<PersistenceMode>(
    isSupabaseClientConfigured ? "supabase" : "preview"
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
    let active = true;
    Promise.all([fetchHealthStatus(), getCurrentUser()]).then(
      ([health, currentUser]) => {
        if (!active) return;
        setModel(health.model);
        setMode(health.mode);
        setUser(currentUser);
        setAuthChecked(true);
      }
    );

    if (supabase && isSupabaseClientConfigured) {
      const { data: sub } = supabase.auth.onAuthStateChange((event) => {
        if (event === "PASSWORD_RECOVERY") {
          navigate("/auth/reset", true);
        }
      });
      return () => {
        active = false;
        sub.subscription.unsubscribe();
      };
    }

    return () => {
      active = false;
    };
  }, [navigate]);

  // Prevent unauthorized access to /chat and prevent duplicate auth redirects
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

      {(route === "/auth" || route === "/auth/reset") && (
        <AuthView
          initialTab={route === "/auth/reset" ? "reset" : "signin"}
          mode={mode}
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
    </div>
  );
}
