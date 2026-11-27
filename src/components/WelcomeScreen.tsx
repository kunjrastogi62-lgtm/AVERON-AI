import { ArrowRight } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useState } from "react";
import type { AppRoute, UserProfile } from "../types/averon";
import { AveronMark } from "./AveronMark";

interface WelcomeScreenProps {
  user: UserProfile | null;
  onGetStarted: () => void;
  onNavigate: (route: AppRoute) => void;
}

const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;

export function WelcomeScreen({
  user,
  onGetStarted,
  onNavigate,
}: WelcomeScreenProps) {
  const prefersReducedMotion = useReducedMotion();
  const [exiting, setExiting] = useState(false);

  const handleStart = () => {
    if (exiting) return;
    setExiting(true);
    window.setTimeout(() => {
      onGetStarted();
    }, prefersReducedMotion ? 0 : 240);
  };

  const t = (delay: number) =>
    prefersReducedMotion
      ? { duration: 0 }
      : { duration: 0.75, delay, ease: EASE_OUT_EXPO };

  return (
    <motion.div
      initial={{ opacity: 1 }}
      animate={{ opacity: exiting ? 0 : 1, scale: exiting && !prefersReducedMotion ? 0.985 : 1 }}
      transition={{ duration: prefersReducedMotion ? 0 : 0.24, ease: EASE_OUT_EXPO }}
      className="relative z-10 flex min-h-[100dvh] w-full flex-col justify-between px-5 py-6 sm:px-8 sm:py-8"
    >
      {/* Top quiet brand strip */}
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4">
        <span className="font-display text-sm font-semibold tracking-tight text-slate-300/90 whitespace-nowrap">
          Averon Technologies
        </span>
        {user ? (
          <button
            type="button"
            onClick={handleStart}
            className="min-h-[40px] px-3 py-1.5 text-sm font-medium text-slate-300 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38BDF8] whitespace-nowrap"
          >
            Open workspace
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onNavigate("/auth")}
            className="min-h-[40px] px-3 py-1.5 text-sm font-medium text-slate-300 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38BDF8] whitespace-nowrap"
          >
            Sign in
          </button>
        )}
      </header>

      {/* Centered Welcome Composition */}
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center py-10 text-center">
        {/* Step 1: Logo & Tagline */}
        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={t(0.15)}
          className="mb-7 flex flex-col items-center gap-3.5"
        >
          <div className="flex items-center gap-3">
            <AveronMark size={34} />
            <span className="font-display text-lg font-semibold tracking-[0.14em] text-slate-100 sm:text-xl">
              AVERON AI
            </span>
          </div>
          <p className="text-xs font-medium tracking-[0.22em] text-sky-300/80 uppercase sm:text-[13px]">
            Think. Create. Discover.
          </p>
        </motion.div>

        {/* Step 2: Main Heading */}
        <motion.h1
          initial={prefersReducedMotion ? false : { opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={t(0.45)}
          className="font-display text-balance text-3xl font-semibold tracking-tight text-slate-50 sm:text-5xl md:text-[3.35rem] md:leading-[1.1]"
        >
          Meet your new AI assistant.
        </motion.h1>

        {/* Step 3: Supporting Description */}
        <motion.p
          initial={prefersReducedMotion ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={t(0.75)}
          className="mt-5 max-w-xl text-base leading-relaxed text-slate-300/90 sm:text-lg"
        >
          Explore ideas, solve problems and create something extraordinary.
        </motion.p>

        {/* Step 4: Primary GET STARTED Action */}
        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={t(1.05)}
          className="mt-9"
        >
          <button
            type="button"
            onClick={handleStart}
            className="group inline-flex min-h-[48px] items-center justify-center gap-2.5 rounded-xl border border-blue-400/30 bg-[#2563EB] px-7 py-3.5 text-sm font-semibold tracking-[0.1em] text-white shadow-[0_12px_36px_-10px_rgba(37,99,235,0.65)] transition-all duration-200 hover:border-sky-300/45 hover:bg-[#1D4ED8] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#38BDF8] whitespace-nowrap"
          >
            <span>GET STARTED</span>
            <ArrowRight
              className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </button>
        </motion.div>
      </main>

      {/* Quiet Legal & Company Footer */}
      <footer className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-slate-400 sm:justify-between">
        <span>© {new Date().getFullYear()} Averon Technologies</span>
        <nav
          aria-label="Legal links"
          className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1"
        >
          <button
            type="button"
            onClick={() => onNavigate("/privacy")}
            className="py-1 transition-colors hover:text-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38BDF8]"
          >
            Privacy Policy
          </button>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <button
            type="button"
            onClick={() => onNavigate("/terms")}
            className="py-1 transition-colors hover:text-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38BDF8]"
          >
            Terms &amp; Conditions
          </button>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <button
            type="button"
            onClick={() => onNavigate("/cookies")}
            className="py-1 transition-colors hover:text-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38BDF8]"
          >
            Cookie Policy
          </button>
        </nav>
      </footer>
    </motion.div>
  );
}
