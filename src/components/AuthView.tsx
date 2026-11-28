import { ArrowLeft, Loader2, MailCheck } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import {
  registerUser,
  requestPasswordRecovery,
  resendVerificationEmail,
  signInUser,
  signInWithGoogle,
  updatePasswordFromReset,
} from "../lib/averonApi";
import type { AppRoute, PersistenceMode, UserProfile } from "../types/averon";
import { AveronMark } from "./AveronMark";

type AuthTab = "signin" | "signup" | "forgot" | "reset";

interface AuthViewProps {
  initialTab?: AuthTab;
  mode: PersistenceMode;
  externalError?: string | null;
  configWarning?: string | null;
  onSuccess: (user: UserProfile) => void;
  onNavigate: (route: AppRoute) => void;
}

function GoogleIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.8-5.5 3.8-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.4 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.8 9.1-9.2 0-.6-.1-1.1-.2-1.6H12z"
      />
    </svg>
  );
}

export function AuthView({
  initialTab = "signin",
  mode,
  externalError = null,
  configWarning = null,
  onSuccess,
  onNavigate,
}: AuthViewProps) {
  const [tab, setTab] = useState<AuthTab>(initialTab);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [error, setError] = useState<string | null>(externalError);
  const [notice, setNotice] = useState<string | null>(null);
  const [verificationSent, setVerificationSent] = useState(false);
  const [showResend, setShowResend] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (externalError) {
      setError(externalError);
    }
  }, [externalError]);

  const switchTab = (next: AuthTab) => {
    setTab(next);
    setError(null);
    setNotice(null);
    setVerificationSent(false);
    setShowResend(false);
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setNotice(null);
    setGoogleLoading(true);
    try {
      const res = await signInWithGoogle();
      if (res.error) {
        setError(res.error);
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleResendVerification = async () => {
    if (!email.trim()) {
      setError("Enter your email address above to resend verification.");
      return;
    }
    setResendLoading(true);
    setError(null);
    const res = await resendVerificationEmail(email);
    setResendLoading(false);
    if (res.ok) {
      setNotice(res.message);
    } else {
      setError(res.message);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setShowResend(false);
    setLoading(true);

    try {
      if (tab === "signin") {
        const res = await signInUser(email, password);
        if (res.error || !res.user) {
          setError(res.error ?? "Unable to sign in.");
          if (res.unverifiedEmail) {
            setShowResend(true);
          }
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
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to complete authentication request."
      );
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
          {mode === "supabase"
            ? "Supabase Auth"
            : mode === "preview"
              ? "Preview Session (Local Dev)"
              : "Configuration Required"}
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

          {configWarning && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-amber-200"
            >
              {configWarning}
            </div>
          )}

          {tab === "signin" || tab === "signup" ? (
            <>
              <div
                role="tablist"
                aria-label="Authentication mode"
                className="mb-5 grid grid-cols-2 gap-1 rounded-xl border border-slate-400/12 bg-[#06080D] p-1"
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

              {!verificationSent && (
                <>
                  <button
                    type="button"
                    onClick={handleGoogleSignIn}
                    disabled={googleLoading || loading || mode === "unconfigured"}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-xl border border-slate-400/20 bg-[#111827] px-4 py-2.5 text-sm font-medium text-slate-100 transition-colors hover:border-slate-400/35 hover:bg-[#161E2E] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38BDF8]"
                  >
                    {googleLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <GoogleIcon />
                    )}
                    <span>Continue with Google</span>
                  </button>

                  <div className="my-5 flex items-center gap-3 text-xs text-slate-500">
                    <span className="h-px flex-1 bg-slate-400/12" />
                    <span>or continue with email</span>
                    <span className="h-px flex-1 bg-slate-400/12" />
                  </div>
                </>
              )}
            </>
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
              <div className="mt-4 space-y-2">
                <button
                  type="button"
                  onClick={() => switchTab("signin")}
                  className="min-h-[40px] w-full rounded-lg bg-[#2563EB] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#1D4ED8]"
                >
                  Return to Sign in
                </button>
                <button
                  type="button"
                  onClick={handleResendVerification}
                  disabled={resendLoading}
                  className="min-h-[38px] w-full rounded-lg border border-slate-400/20 px-4 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800/60"
                >
                  {resendLoading ? "Sending..." : "Resend verification email"}
                </button>
              </div>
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
                  className="space-y-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-red-200"
                >
                  <p>{error}</p>
                  {showResend && mode === "supabase" && (
                    <button
                      type="button"
                      onClick={handleResendVerification}
                      disabled={resendLoading}
                      className="font-medium text-sky-300 underline underline-offset-2 hover:text-sky-200"
                    >
                      {resendLoading ? "Sending..." : "Resend verification email"}
                    </button>
                  )}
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
                disabled={loading || googleLoading || mode === "unconfigured"}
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
