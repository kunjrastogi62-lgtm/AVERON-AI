import { ArrowLeft } from "lucide-react";
import type { AppRoute } from "../types/averon";
import { AveronMark } from "./AveronMark";

interface LegalPagesProps {
  route: "/privacy" | "/terms" | "/cookies";
  onNavigate: (route: AppRoute) => void;
}

export function LegalPages({ route, onNavigate }: LegalPagesProps) {
  return (
    <div className="relative z-10 min-h-[100dvh] px-5 py-6 sm:px-8 sm:py-10">
      <div className="mx-auto max-w-3xl">
        <div className="mb-8 flex items-center justify-between">
          <button
            type="button"
            onClick={() => onNavigate("/")}
            className="inline-flex min-h-[44px] items-center gap-2 text-sm font-medium text-slate-300 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to Averon AI</span>
          </button>
          <div className="flex items-center gap-2">
            <AveronMark size={24} />
            <span className="font-display text-sm font-semibold text-slate-200">
              Averon Technologies
            </span>
          </div>
        </div>

        <article className="rounded-2xl border border-slate-400/15 bg-[#0B0F17]/95 p-6 sm:p-10">
          {route === "/privacy" && (
            <div className="space-y-5 text-sm leading-relaxed text-slate-300">
              <h1 className="font-display text-2xl font-semibold text-slate-50 sm:text-3xl">
                Privacy Policy
              </h1>
              <p className="text-xs text-slate-400">
                Averon AI by Averon Technologies · Transparent Data Disclosure
              </p>
              <section className="space-y-2">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  1. Information We Process
                </h2>
                <p>
                  When you register or use Averon AI, we store your account email, display
                  name, conversation titles, and chat messages so your workspace history
                  remains available across sessions.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  2. Third-Party AI Processing (Google Gemini)
                </h2>
                <p>
                  Averon AI uses the Google Gemini API on our backend server to generate
                  assistant responses. Prompts and conversation context sent in a request are
                  transmitted securely over HTTPS to Google Gemini for inference. Depending on
                  the API tier configured by the operator, Google&apos;s API terms govern how
                  prompts are handled by Google.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  3. Storage, Retention &amp; Deletion
                </h2>
                <p>
                  In production deployments, records are stored in Supabase PostgreSQL with
                  Row Level Security restricting conversation access to your authenticated
                  account. We do not claim end-to-end encryption or formal compliance
                  certifications. You may export your conversations as JSON or delete
                  individual threads at any time.
                </p>
              </section>
            </div>
          )}

          {route === "/terms" && (
            <div className="space-y-5 text-sm leading-relaxed text-slate-300">
              <h1 className="font-display text-2xl font-semibold text-slate-50 sm:text-3xl">
                Terms &amp; Conditions
              </h1>
              <p className="text-xs text-slate-400">
                Averon AI by Averon Technologies
              </p>
              <section className="space-y-2">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  1. Use of the Service
                </h2>
                <p>
                  Averon AI provides conversational assistance powered by Google Gemini. You
                  are responsible for the content you submit and for complying with applicable
                  laws and acceptable-use rules. Automated abuse, credential probing, and
                  excessive request flooding are prohibited.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  2. AI Output Accuracy
                </h2>
                <p>
                  Generated responses may be incomplete, outdated, or inaccurate. Averon AI
                  does not guarantee factual accuracy, legal advice, medical advice, or
                  financial advice. Always verify important outputs independently.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  3. Availability &amp; Usage Limits
                </h2>
                <p>
                  Service quotas and rate limits apply to maintain stability and control
                  infrastructure costs. Averon Technologies may adjust limits or suspend
                  abusive accounts without notice.
                </p>
              </section>
            </div>
          )}

          {route === "/cookies" && (
            <div className="space-y-5 text-sm leading-relaxed text-slate-300">
              <h1 className="font-display text-2xl font-semibold text-slate-50 sm:text-3xl">
                Cookie Policy
              </h1>
              <p className="text-xs text-slate-400">
                Averon AI by Averon Technologies
              </p>
              <section className="space-y-2">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  1. Strictly Necessary Session Storage
                </h2>
                <p>
                  Averon AI uses strictly necessary authentication cookies or in-memory
                  session tokens to keep you signed in and protect backend API requests. We
                  do not use third-party advertising trackers or cross-site marketing cookies.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  2. Managing Cookies
                </h2>
                <p>
                  Signing out immediately clears your session cookie. You can also clear
                  cookies through your browser settings, which will require signing in again.
                </p>
              </section>
            </div>
          )}
        </article>
      </div>
    </div>
  );
}
