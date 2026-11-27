import { ArrowLeft, Loader2, MailCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import {
  registerUser,
  requestPasswordRecovery,
  signInUser,
  updatePasswordFromReset,
} from "../lib/averonApi";
import type { AppRoute, PersistenceMode, UserProfile } from "../types/averon";
import { AveronMark } from "./AveronMark";

type AuthTab = "signin" | "signup" | "forgot" | "reset";

interface AuthViewProps {
  initialTab?: AuthTab;
  mode: PersistenceMode;
  onSuccess: (user: UserProfile) => void;
  onNavigate: (route: AppRoute) => void;
}

export function AuthView({
  initialTab = "signin",
  mode,
  onSuccess,
  onNavigate,
}: AuthViewProps) {
  const [tab, setTab] = useState<AuthTab>(initialTab);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [verificationSent, setVerificationSent] = useState(false);

  const switchTab = (next: AuthTab) => {
    setTab(next);
    setError(null);
    setNotice(null);
    setVerificationSent(false);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);

    try {
      if (tab === "signin") {
        const res = await signInUser(email, password);
        if (res.error || !res.user) {
          setError(res.error ?? "Unable to sign in.");
          return;
        }
        onSuccess(res.user);
      } else if (tab === "signup") {
        if (password.length < 8) {
          setError("Password must be at least 8 characters long.");
          return;
        }
        const res = await registerUser(email, password, displayName);
        if (res.error) {
          setError(res.error);
          return;
        }
        if (res.requiresEmailVerification) {
          setVerificationSent(true);
          return;
        }
        if (res.user) {
          onSuccess(res.user);
        }
      } else if (tab === "forgot") {
        const res = await requestPasswordRecovery(email);
        if (!res.ok) {
          setError(res.message);
          return;
        }
        setNotice(res.message);
      } else if (tab === "reset") {
        if (password.length < 8) {
          setError("New password must be at least 8 characters long.");
          return;
        }
        const res = await updatePasswordFromReset(password);
        if (!res.ok) {
          setError(res.message);
          return;
        }
        setNotice(res.message);
      }
    } catch {
      setError("Network error while contacting authentication service.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative z-10 flex min-h-[100dvh] flex-col justify-between px-5 py-6 sm:px-8 sm:py-8">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between">
        <button
          type="button"
          onClick={() => onNavigate("/")}
          className="inline-flex min-h-[44px] items-center gap-2 text-sm font-medium text-slate-300 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38BDF8]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Welcome</span>
        </button>
        <span className="text-xs text-slate-400">
          {mode === "supabase" ? "Supabase Auth" : "Preview Session"}
        </span>
      </div>

      <main className="mx-auto my-8 w-full max-w-[420px]">
        <div className="rounded-2xl border border-slate-400/15 bg-[#0B0F17]/95 p-6 shadow-2xl sm:p-8">
          <div className="mb-6 flex flex-col items-center text-center">
            <AveronMark size={32} className="mb-3" />
            <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50">
              {tab === "signin" && "Sign in to Averon AI"}
              {tab === "signup" && "Create your Averon account"}
              {tab === "forgot" && "Recover your password"}
              {tab === "reset" && "Set a new password"}
            </h1>
            <p className="mt-1.5 text-sm text-slate-400">
              {tab === "signin" && "Continue to your AI workspace."}
              {tab === "signup" && "Start exploring ideas with Gemini."}
              {tab === "forgot" && "Enter your email to request recovery."}
              {tab === "reset" && "Choose a strong new password."}
            </p>
          </div>

          {tab === "signin" || tab === "signup" ? (
            <div
              role="tablist"
              aria-label="Authentication mode"
              className="mb-6 grid grid-cols-2 gap-1 rounded-xl border border-slate-400/12 bg-[#06080D] p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === "signin"}
                onClick={() => switchTab("signin")}
                className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#38BDF8] ${
                  tab === "signin"
                    ? "bg-[#161E2E] text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "signup"}
                onClick={() => switchTab("signup")}
                className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#38BDF8] ${
                  tab === "signup"
                    ? "bg-[#161E2E] text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Sign up
              </button>
            </div>
          ) : null}

          {verificationSent ? (
            <div className="rounded-xl border border-sky-400/25 bg-sky-500/10 p-4 text-center">
              <MailCheck
                className="mx-auto mb-2.5 h-6 w-6 text-sky-400"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-slate-100">
                Verification email sent
              </p>
              <p className="mt-1 text-xs leading-relaxed text-slate-300">
                Please check <span className="font-medium text-white">{email}</span> and
                confirm your address before signing in.
              </p>
              <button
                type="button"
                onClick={() => switchTab("signin")}
                className="mt-4 min-h-[40px] w-full rounded-lg bg-[#2563EB] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#1D4ED8]"
              >
                Return to Sign in
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {tab === "signup" && (
                <div>
                  <label
                    htmlFor="auth-display-name"
                    className="mb-1.5 block text-xs font-medium text-slate-300"
                  >
                    Display name
                  </label>
                  <input
                    id="auth-display-name"
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Alex Rivera"
                    autoComplete="name"
                    className="min-h-[44px] w-full rounded-xl border border-slate-400/18 bg-[#06080D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-[#38BDF8] focus:outline-none"
                  />
                </div>
              )}

              {tab !== "reset" && (
                <div>
                  <label
                    htmlFor="auth-email"
                    className="mb-1.5 block text-xs font-medium text-slate-300"
                  >
                    Email address
                  </label>
                  <input
                    id="auth-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@company.com"
                    autoComplete="email"
                    className="min-h-[44px] w-full rounded-xl border border-slate-400/18 bg-[#06080D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-[#38BDF8] focus:outline-none"
                  />
                </div>
              )}

              {tab !== "forgot" && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="auth-password"
                      className="block text-xs font-medium text-slate-300"
                    >
                      {tab === "reset" ? "New password" : "Password"}
                    </label>
                    {tab === "signin" && (
                      <button
                        type="button"
                        onClick={() => switchTab("forgot")}
                        className="text-xs text-sky-400 transition-colors hover:text-sky-300 focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <input
                    id="auth-password"
                    type="password"
                    required
                    minLength={tab === "signin" ? 1 : 8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={tab === "signin" ? "Enter password" : "At least 8 characters"}
                    autoComplete={tab === "signin" ? "current-password" : "new-password"}
                    className="min-h-[44px] w-full rounded-xl border border-slate-400/18 bg-[#06080D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-[#38BDF8] focus:outline-none"
                  />
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-red-200"
                >
                  {error}
                </div>
              )}

              {notice && (
                <div
                  role="status"
                  className="rounded-xl border border-sky-400/25 bg-sky-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-sky-100"
                >
                  {notice}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#2563EB] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38BDF8]"
              >
                {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                <span>
                  {tab === "signin" && "Sign in"}
                  {tab === "signup" && "Create account"}
                  {tab === "forgot" && "Send recovery link"}
                  {tab === "reset" && "Update password"}
                </span>
              </button>

              {(tab === "forgot" || tab === "reset") && (
                <button
                  type="button"
                  onClick={() => switchTab("signin")}
                  className="min-h-[40px] w-full text-center text-xs font-medium text-slate-400 transition-colors hover:text-slate-200"
                >
                  Back to Sign in
                </button>
              )}
            </form>
          )}
        </div>
      </main>

      <footer className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-slate-500">
        <button
          type="button"
          onClick={() => onNavigate("/privacy")}
          className="hover:text-slate-300"
        >
          Privacy Policy
        </button>
        <span aria-hidden="true">·</span>
        <button
          type="button"
          onClick={() => onNavigate("/terms")}
          className="hover:text-slate-300"
        >
          Terms &amp; Conditions
        </button>
        <span aria-hidden="true">·</span>
        <button
          type="button"
          onClick={() => onNavigate("/cookies")}
          className="hover:text-slate-300"
        >
          Cookie Policy
        </button>
      </footer>
    </div>
  );
}
