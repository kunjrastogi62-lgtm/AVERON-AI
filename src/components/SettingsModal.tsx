import { Download, LogOut, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { listMessages, updateDisplayName } from "../lib/averonApi";
import type {
  AppRoute,
  Conversation,
  PersistenceMode,
  UserProfile,
} from "../types/averon";

interface SettingsModalProps {
  user: UserProfile;
  model: string;
  mode: PersistenceMode;
  conversations: Conversation[];
  onClose: () => void;
  onUserUpdated: (user: UserProfile) => void;
  onSignOut: () => void;
  onNavigate: (route: AppRoute) => void;
}

export function SettingsModal({
  user,
  model,
  mode,
  conversations,
  onClose,
  onUserUpdated,
  onSignOut,
  onNavigate,
}: SettingsModalProps) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMessage(null);
    setErrorMessage(null);
    const res = await updateDisplayName(user.id, displayName);
    setSaving(false);
    if (res.error || !res.user) {
      setErrorMessage(res.error ?? "Unable to update profile.");
      return;
    }
    onUserUpdated(res.user);
    setStatusMessage("Profile updated.");
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const fullConversations = await Promise.all(
        conversations.map(async (conv) => ({
          ...conv,
          messages: await listMessages(conv.id),
        }))
      );
      const payload = {
        exportedAt: new Date().toISOString(),
        product: "Averon AI",
        user: { email: user.email, displayName: user.displayName },
        conversations: fullConversations,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `averon-ai-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4 py-6 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-400/18 bg-[#0B0F17] p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-400/12 pb-4">
          <div>
            <h2
              id="settings-modal-title"
              className="font-display text-lg font-semibold text-slate-50"
            >
              Account &amp; Preferences
            </h2>
            <p className="text-xs text-slate-400">{user.email}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSave} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="settings-display-name"
              className="mb-1.5 block text-xs font-medium text-slate-300"
            >
              Display name
            </label>
            <div className="flex gap-2.5">
              <input
                id="settings-display-name"
                type="text"
                required
                maxLength={80}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="min-h-[42px] flex-1 rounded-xl border border-slate-400/18 bg-[#06080D] px-3.5 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
              />
              <button
                type="submit"
                disabled={saving}
                className="min-h-[42px] rounded-xl bg-[#2563EB] px-4 text-sm font-medium text-white transition-colors hover:bg-[#1D4ED8] disabled:opacity-60"
              >
                {saving ? "Saving..." : "Save"}
              </button>
            </div>
          </div>

          {statusMessage && (
            <p className="text-xs text-sky-300">{statusMessage}</p>
          )}
          {errorMessage && (
            <p className="text-xs text-red-300">{errorMessage}</p>
          )}
        </form>

        <div className="mt-6 space-y-3 border-t border-slate-400/12 pt-5 text-xs text-slate-300">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Active AI Model</span>
            <span className="font-mono text-slate-200">{model}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Storage Mode</span>
            <span className="text-slate-200">
              {mode === "supabase"
                ? "Supabase PostgreSQL"
                : mode === "preview"
                  ? "Local Preview Store"
                  : "Unconfigured"}
            </span>
          </div>
          <p className="pt-1 leading-relaxed text-slate-400">
            AI responses are generated server-side via the Google Gemini API. Review our{" "}
            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigate("/privacy");
              }}
              className="text-sky-400 underline underline-offset-2 hover:text-sky-300"
            >
              Privacy Policy
            </button>{" "}
            for details on third-party AI processing and retention.
          </p>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-400/12 pt-5">
          <button
            type="button"
            onClick={handleExport}
            disabled={exporting}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-400/18 bg-[#111827] px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-slate-400/35 hover:text-white disabled:opacity-60"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{exporting ? "Exporting..." : "Export Conversations (JSON)"}</span>
          </button>

          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2 text-xs font-medium text-red-200 transition-colors hover:bg-red-500/20"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      </div>
    </div>
  );
}
