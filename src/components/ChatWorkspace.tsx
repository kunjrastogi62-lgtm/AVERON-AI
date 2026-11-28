import {
  ArrowUp,
  Check,
  Copy,
  Edit3,
  FileText,
  Home,
  Image as ImageIcon,
  LogOut,
  Menu,
  MessageSquare,
  Paperclip,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  clearLastApiNotice,
  createConversation,
  getLastApiNotice,
  listConversations,
  listMessages,
  removeConversation,
  renameConversation,
  saveMessage,
  streamChatCompletion,
  truncateMessagesFrom,
  updateMessageContent,
} from "../lib/averonApi";
import type {
  AppRoute,
  AuthStatus,
  ChatAttachment,
  ChatMessage,
  Conversation,
  PersistenceMode,
  StreamPhase,
  UserProfile,
} from "../types/averon";
import { AveronMark } from "./AveronMark";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { SettingsModal } from "./SettingsModal";

const SUGGESTED_PROMPTS = [
  "Explain a difficult concept.",
  "Help me write something.",
  "Review my code.",
  "Summarize a document.",
  "Help me plan a project.",
];

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_BYTES = 200 * 1024;

const IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const TEXT_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
]);

function inferTextMimeType(file: File): ChatAttachment["mimeType"] | null {
  if (TEXT_MIME_TYPES.has(file.type)) {
    return file.type as ChatAttachment["mimeType"];
  }
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".txt")) return "text/plain";
  return null;
}

interface ChatWorkspaceProps {
  user: UserProfile;
  model: string;
  mode: PersistenceMode;
  authStatus?: AuthStatus;
  onUserUpdated: (user: UserProfile) => void;
  onSessionExpired?: (reason?: string) => void;
  onSignOut: () => void;
  onNavigate: (route: AppRoute) => void;
}

export function ChatWorkspace({
  user,
  model,
  mode,
  authStatus = "authenticated",
  onUserUpdated,
  onSessionExpired,
  onSignOut,
  onNavigate,
}: ChatWorkspaceProps) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(
    null
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [composerText, setComposerText] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamPhase, setStreamPhase] = useState<StreamPhase>("idle");
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [errorInfo, setErrorInfo] = useState<{
    message: string;
    requestId?: string;
    retryable?: boolean;
    continuable?: boolean;
  } | null>(null);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [editingConvId, setEditingConvId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingMsgText, setEditingMsgText] = useState("");
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const inFlightRequestRef = useRef(false);
  const lastFailedTurnRef = useRef<{
    convId: string;
    history: Array<{ role: "user" | "assistant"; content: string }>;
    attachments?: ChatAttachment[];
    partialMessageId?: string;
    partialContent?: string;
  } | null>(null);
  const activeConversationIdRef = useRef<string | null>(activeConversationId);
  const skipNextLoadConvRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const setErrorBanner = useCallback(
    (
      message: string | null,
      details?: {
        requestId?: string;
        retryable?: boolean;
        continuable?: boolean;
      }
    ) => {
      if (!message) {
        setErrorInfo(null);
        return;
      }
      setErrorInfo({
        message,
        requestId: details?.requestId,
        retryable: details?.retryable,
        continuable: details?.continuable,
      });
    },
    []
  );

  const updateActiveConversation = useCallback((id: string | null) => {
    activeConversationIdRef.current = id;
    setActiveConversationId(id);
  }, []);

  const refreshConversations = useCallback(async () => {
    setLoadingThreads(true);
    clearLastApiNotice();
    const list = await listConversations(user.id);
    const notice = getLastApiNotice();
    if (notice) {
      setErrorBanner(notice);
    }
    setConversations(list);
    setLoadingThreads(false);
  }, [user.id]);

  useEffect(() => {
    refreshConversations();
  }, [refreshConversations]);

  useEffect(() => {
    if (authStatus === "temporarily_unavailable") {
      setErrorBanner(
        "Unable to contact the authentication service. Check your connection and try again."
      );
    }
  }, [authStatus]);

  useEffect(() => {
    if (!activeConversationId) {
      setMessages([]);
      setLoadingMessages(false);
      return;
    }
    if (skipNextLoadConvRef.current === activeConversationId) {
      skipNextLoadConvRef.current = null;
      return;
    }
    let cancelled = false;
    setLoadingMessages(true);
    listMessages(activeConversationId).then((loaded) => {
      if (!cancelled) {
        setMessages(loaded);
        setLoadingMessages(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeConversationId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isStreaming]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [composerText]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => c.title.toLowerCase().includes(q));
  }, [conversations, searchQuery]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId]
  );

  const handleNewChat = () => {
    if (isStreaming || inFlightRequestRef.current) {
      abortRef.current?.abort();
    }
    lastFailedTurnRef.current = null;
    updateActiveConversation(null);
    setMessages([]);
    setAttachments([]);
    setEditingMsgId(null);
    setErrorBanner(null);
    setMobileMenuOpen(false);
    textareaRef.current?.focus();
  };

  const handleSelectConversation = (id: string) => {
    if (isStreaming || inFlightRequestRef.current) {
      abortRef.current?.abort();
    }
    lastFailedTurnRef.current = null;
    updateActiveConversation(id);
    setAttachments([]);
    setEditingMsgId(null);
    setErrorBanner(null);
    setMobileMenuOpen(false);
  };

  const handleDeleteConversation = async (id: string) => {
    const ok = await removeConversation(id);
    if (!ok) return;
    setConversations((prev) => prev.filter((c) => c.id !== id));
    if (activeConversationId === id) {
      updateActiveConversation(null);
      setMessages([]);
    }
  };

  const handleSaveRename = async (id: string) => {
    const trimmed = editingTitle.trim();
    setEditingConvId(null);
    if (!trimmed) return;
    const updated = await renameConversation(id, trimmed);
    if (updated) {
      setConversations((prev) => prev.map((c) => (c.id === id ? updated : c)));
    }
  };

  const handleFileSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;

    setErrorBanner(null);
    const nextAttachments: ChatAttachment[] = [...attachments];

    for (const file of files) {
      if (nextAttachments.length >= 3) {
        setErrorBanner("You can attach up to 3 files per message.");
        break;
      }

      if (IMAGE_MIME_TYPES.has(file.type)) {
        if (file.size > MAX_IMAGE_BYTES) {
          setErrorBanner(`${file.name} exceeds the 4 MB image limit.`);
          continue;
        }
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const result = String(reader.result || "");
            const idx = result.indexOf(",");
            resolve(idx >= 0 ? result.slice(idx + 1) : result);
          };
          reader.onerror = () => reject(new Error("Read error"));
          reader.readAsDataURL(file);
        });
        nextAttachments.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          name: file.name,
          mimeType: file.type as ChatAttachment["mimeType"],
          kind: "image",
          data: base64,
          sizeBytes: file.size,
        });
        continue;
      }

      const textMime = inferTextMimeType(file);
      if (textMime) {
        if (file.size > MAX_TEXT_BYTES) {
          setErrorBanner(`${file.name} exceeds the 200 KB text document limit.`);
          continue;
        }
        const textData = await file.text();
        nextAttachments.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          name: file.name,
          mimeType: textMime,
          kind: "text",
          data: textData,
          sizeBytes: file.size,
        });
        continue;
      }

      setErrorBanner(
        `Unsupported file format (${file.name}). Allowed: PNG, JPEG, WEBP, TXT, MD, CSV, JSON.`
      );
    }

    setAttachments(nextAttachments);
  };

  const runAssistantTurn = async (
    convId: string,
    historyForApi: Array<{ role: "user" | "assistant"; content: string }>,
    turnAttachments?: ChatAttachment[],
    continuation?: { existingMessageId: string; existingContent: string }
  ) => {
    setErrorBanner(null);
    lastFailedTurnRef.current = null;
    setIsStreaming(true);
    setStreamPhase("thinking");

    const targetMessageId =
      continuation?.existingMessageId ?? `temp-assistant-${Date.now()}`;
    const basePrefix = continuation?.existingContent ?? "";

    if (continuation) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === targetMessageId ? { ...m, status: "streaming" } : m
        )
      );
    } else {
      const placeholder: ChatMessage = {
        id: targetMessageId,
        conversationId: convId,
        role: "assistant",
        content: "",
        status: "streaming",
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, placeholder]);
    }

    const apiMessages = continuation
      ? [
          ...historyForApi,
          { role: "assistant" as const, content: basePrefix },
          {
            role: "user" as const,
            content:
              "Continue your previous response seamlessly from exactly where it stopped. Do not repeat any text you already wrote.",
          },
        ]
      : historyForApi;

    const controller = new AbortController();
    abortRef.current = controller;

    let deltaAccumulated = "";
    let finalStatus: "completed" | "stopped" | "error" = "completed";
    let pendingFailure: {
      message: string;
      requestId?: string;
      retryable?: boolean;
      continuable?: boolean;
    } | null = null;

    try {
      const result = await streamChatCompletion({
        conversationId: convId,
        model,
        messages: apiMessages,
        attachments: continuation ? undefined : turnAttachments,
        signal: controller.signal,
        onStatus: (phase) => {
          if (activeConversationIdRef.current === convId) {
            setStreamPhase(phase);
          }
        },
        onDelta: (delta) => {
          deltaAccumulated += delta;
          const combined = `${basePrefix}${deltaAccumulated}`;
          if (activeConversationIdRef.current === convId) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === targetMessageId ? { ...m, content: combined } : m
              )
            );
          }
        },
      });

      if (result.error) {
        if (result.authExpired) {
          onSessionExpired?.(result.error);
          return;
        }
        finalStatus = "error";
        const combined = `${basePrefix}${deltaAccumulated}`.trim();
        pendingFailure = {
          message: result.error,
          requestId: result.requestId,
          retryable: result.retryable ?? true,
          continuable: (result.continuable ?? false) || combined.length > 0,
        };
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        finalStatus = "stopped";
      } else {
        finalStatus = "error";
        const combined = `${basePrefix}${deltaAccumulated}`.trim();
        pendingFailure = {
          message: "Connection interrupted. You can continue or retry.",
          retryable: true,
          continuable: combined.length > 0,
        };
      }
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
      setStreamPhase("idle");
    }

    const fullContent = `${basePrefix}${deltaAccumulated}`;
    let persistedId = targetMessageId;

    if (fullContent.trim()) {
      let persisted: ChatMessage | null = null;
      if (continuation && !targetMessageId.startsWith("temp-")) {
        persisted = await updateMessageContent(
          convId,
          targetMessageId,
          fullContent,
          finalStatus
        );
      } else {
        persisted = await saveMessage(
          user.id,
          convId,
          "assistant",
          fullContent,
          finalStatus
        );
      }

      if (persisted) {
        persistedId = persisted.id;
      }

      if (activeConversationIdRef.current === convId) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === targetMessageId
              ? persisted ?? {
                  ...m,
                  content: fullContent,
                  status: finalStatus,
                }
              : m
          )
        );
      }
    } else if (activeConversationIdRef.current === convId && !continuation) {
      setMessages((prev) => prev.filter((m) => m.id !== targetMessageId));
    }

    if (pendingFailure && activeConversationIdRef.current === convId) {
      if (pendingFailure.retryable || pendingFailure.continuable) {
        lastFailedTurnRef.current = {
          convId,
          history: historyForApi,
          attachments: turnAttachments,
          partialMessageId: fullContent.trim() ? persistedId : undefined,
          partialContent: fullContent.trim() ? fullContent : undefined,
        };
      }
      setErrorBanner(pendingFailure.message, {
        requestId: pendingFailure.requestId,
        retryable: pendingFailure.retryable,
        continuable: pendingFailure.continuable,
      });
    }
  };

  const handleSend = async (promptOverride?: string) => {
    if (inFlightRequestRef.current || isStreaming) return;
    const rawText = (promptOverride ?? composerText).trim();
    const activeAttachments = promptOverride ? [] : attachments;
    if (!rawText && activeAttachments.length === 0) return;

    inFlightRequestRef.current = true;
    setStreamPhase("sending");

    try {
      const attachmentNote =
        activeAttachments.length > 0
          ? `\n\n[Attached: ${activeAttachments.map((a) => a.name).join(", ")}]`
          : "";
      const text = rawText || `Please analyze the attached file(s).`;
      const persistedText = `${text}${attachmentNote}`;

      setComposerText("");
      setAttachments([]);
      setErrorBanner(null);

      let convId = activeConversationId;
      if (!convId) {
        const cleanTitle =
          text.replace(/\s+/g, " ").slice(0, 48) + (text.length > 48 ? "..." : "");
        clearLastApiNotice();
        const created = await createConversation(user.id, cleanTitle, model);
        if (!created) {
          setErrorBanner(
            getLastApiNotice() ?? "Unable to create a new conversation.",
            { retryable: true }
          );
          setStreamPhase("idle");
          return;
        }
        convId = created.id;
        skipNextLoadConvRef.current = created.id;
        updateActiveConversation(created.id);
        setConversations((prev) => [created, ...prev]);
      }

      const tempUserMsg: ChatMessage = {
        id: `temp-user-${Date.now()}`,
        conversationId: convId,
        role: "user",
        content: persistedText,
        status: "completed",
        createdAt: new Date().toISOString(),
      };
      const nextHistory = [...messages, tempUserMsg];
      setMessages(nextHistory);

      const savedUser = await saveMessage(
        user.id,
        convId,
        "user",
        persistedText,
        "completed"
      );
      if (savedUser) {
        setMessages((prev) =>
          prev.map((m) => (m.id === tempUserMsg.id ? savedUser : m))
        );
      }

      const updatedConvList = await listConversations(user.id);
      if (updatedConvList.length > 0) {
        setConversations(updatedConvList);
      }

      await runAssistantTurn(
        convId,
        nextHistory.map((m, idx) => ({
          role: m.role,
          content: idx === nextHistory.length - 1 ? text : m.content,
        })),
        activeAttachments
      );
    } finally {
      inFlightRequestRef.current = false;
      setStreamPhase("idle");
    }
  };

  const handleRetryLastFailed = async () => {
    if (inFlightRequestRef.current || isStreaming) return;
    const failed = lastFailedTurnRef.current;
    if (!failed || failed.convId !== activeConversationId) return;

    inFlightRequestRef.current = true;
    try {
      if (failed.partialMessageId) {
        await truncateMessagesFrom(failed.convId, failed.partialMessageId, true);
        setMessages((prev) =>
          prev.filter((m) => m.id !== failed.partialMessageId)
        );
      }
      await runAssistantTurn(failed.convId, failed.history, failed.attachments);
    } finally {
      inFlightRequestRef.current = false;
    }
  };

  const handleContinueLastFailed = async () => {
    if (inFlightRequestRef.current || isStreaming) return;
    const failed = lastFailedTurnRef.current;
    if (
      !failed ||
      failed.convId !== activeConversationId ||
      !failed.partialMessageId ||
      !failed.partialContent
    ) {
      return;
    }

    inFlightRequestRef.current = true;
    try {
      await runAssistantTurn(
        failed.convId,
        failed.history,
        undefined,
        {
          existingMessageId: failed.partialMessageId,
          existingContent: failed.partialContent,
        }
      );
    } finally {
      inFlightRequestRef.current = false;
    }
  };

  const handleContinueMessage = async (assistantMessageIndex: number) => {
    if (inFlightRequestRef.current || isStreaming || !activeConversationId) return;
    const targetMsg = messages[assistantMessageIndex];
    const prefix = messages.slice(0, assistantMessageIndex);
    const hasUser = prefix.some((m) => m.role === "user");
    if (!hasUser || !targetMsg || !targetMsg.content.trim()) return;

    inFlightRequestRef.current = true;
    try {
      await runAssistantTurn(
        activeConversationId,
        prefix.map((m) => ({ role: m.role, content: m.content })),
        undefined,
        {
          existingMessageId: targetMsg.id,
          existingContent: targetMsg.content,
        }
      );
    } finally {
      inFlightRequestRef.current = false;
    }
  };

  const handleRegenerate = async (assistantMessageIndex: number) => {
    if (inFlightRequestRef.current || isStreaming || !activeConversationId) return;
    const targetMsg = messages[assistantMessageIndex];
    const prefix = messages.slice(0, assistantMessageIndex);
    const hasUser = prefix.some((m) => m.role === "user");
    if (!hasUser || !targetMsg) return;

    inFlightRequestRef.current = true;
    try {
      await truncateMessagesFrom(activeConversationId, targetMsg.id, true);
      setMessages(prefix);
      await runAssistantTurn(
        activeConversationId,
        prefix.map((m) => ({ role: m.role, content: m.content }))
      );
    } finally {
      inFlightRequestRef.current = false;
    }
  };

  const handleSaveEditedMessage = async (msgIndex: number) => {
    const trimmed = editingMsgText.trim();
    const targetMsg = messages[msgIndex];
    if (
      !trimmed ||
      !targetMsg ||
      !activeConversationId ||
      isStreaming ||
      inFlightRequestRef.current
    ) {
      setEditingMsgId(null);
      return;
    }

    inFlightRequestRef.current = true;
    setEditingMsgId(null);
    try {
      const updated = await updateMessageContent(
        activeConversationId,
        targetMsg.id,
        trimmed
      );
      await truncateMessagesFrom(activeConversationId, targetMsg.id, false);

      const updatedPrefix = messages.slice(0, msgIndex + 1).map((m, idx) =>
        idx === msgIndex
          ? updated ?? { ...m, content: trimmed }
          : m
      );
      setMessages(updatedPrefix);
      await runAssistantTurn(
        activeConversationId,
        updatedPrefix.map((m) => ({ role: m.role, content: m.content }))
      );
    } finally {
      inFlightRequestRef.current = false;
    }
  };

  const handleStopGeneration = () => {
    abortRef.current?.abort();
  };

  const handleCopyMessage = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMessageId(id);
      window.setTimeout(() => setCopiedMessageId(null), 1600);
    } catch {
      // Clipboard blocked
    }
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    handleSend();
  };

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[#080B12] text-slate-200">
      <div className="flex items-center justify-between border-b border-slate-400/12 px-4 py-3.5">
        <button
          type="button"
          onClick={() => onNavigate("/")}
          className="inline-flex min-h-[40px] items-center gap-2.5 rounded-lg px-1.5 text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
          title="Return to Welcome screen"
        >
          <AveronMark size={24} />
          <span className="font-display text-sm font-semibold tracking-[0.08em] text-slate-100">
            AVERON AI
          </span>
        </button>

        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close sidebar"
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800/70 hover:text-white md:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="space-y-2.5 p-3">
        <button
          type="button"
          onClick={handleNewChat}
          className="flex min-h-[42px] w-full items-center gap-2.5 rounded-xl border border-slate-400/18 bg-[#111827] px-3.5 text-sm font-medium text-slate-100 transition-colors hover:border-blue-400/40 hover:bg-[#161E2E] focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
        >
          <Plus className="h-4 w-4 text-sky-400" aria-hidden="true" />
          <span>New Chat</span>
        </button>

        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search conversations"
            aria-label="Search conversations"
            className="min-h-[38px] w-full rounded-xl border border-slate-400/12 bg-[#06080D] pr-3 pl-9 text-xs text-slate-200 placeholder:text-slate-500 focus:border-[#38BDF8] focus:outline-none"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2.5 py-1">
        <div className="px-2 pb-1.5 text-[11px] font-medium tracking-wider text-slate-500 uppercase">
          Recent conversations
        </div>

        {loadingThreads ? (
          <div className="space-y-2 px-2 py-2">
            <div className="h-9 animate-pulse rounded-lg bg-slate-800/40" />
            <div className="h-9 animate-pulse rounded-lg bg-slate-800/30" />
          </div>
        ) : filteredConversations.length === 0 ? (
          <p className="px-2 py-4 text-xs text-slate-500">
            {searchQuery.trim()
              ? "No matching conversations."
              : "Your conversations will appear here."}
          </p>
        ) : (
          <ul className="space-y-1">
            {filteredConversations.map((conv) => {
              const active = conv.id === activeConversationId;
              const isEditing = editingConvId === conv.id;
              return (
                <li key={conv.id} className="group relative flex items-center">
                  {isEditing ? (
                    <input
                      type="text"
                      autoFocus
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onBlur={() => handleSaveRename(conv.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleSaveRename(conv.id);
                        if (e.key === "Escape") setEditingConvId(null);
                      }}
                      className="min-h-[38px] w-full rounded-lg border border-sky-400/50 bg-[#06080D] px-2.5 text-xs text-white focus:outline-none"
                    />
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handleSelectConversation(conv.id)}
                        className={`flex min-h-[40px] w-full items-center gap-2.5 rounded-lg pr-14 pl-2.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-[#38BDF8] ${
                          active
                            ? "bg-[#161E2E] font-medium text-white"
                            : "text-slate-300 hover:bg-slate-800/45 hover:text-white"
                        }`}
                      >
                        <MessageSquare
                          className="h-3.5 w-3.5 shrink-0 text-slate-500"
                          aria-hidden="true"
                        />
                        <span className="truncate">{conv.title}</span>
                      </button>
                      <div className="absolute right-1.5 flex items-center gap-0.5 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingConvId(conv.id);
                            setEditingTitle(conv.title);
                          }}
                          aria-label={`Rename ${conv.title}`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-700/60 hover:text-white"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteConversation(conv.id)}
                          aria-label={`Delete ${conv.title}`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-red-500/20 hover:text-red-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="space-y-1 border-t border-slate-400/12 p-3">
        <button
          type="button"
          onClick={() => onNavigate("/")}
          className="flex min-h-[38px] w-full items-center gap-2.5 rounded-lg px-2.5 text-xs text-slate-300 transition-colors hover:bg-slate-800/50 hover:text-white"
        >
          <Home className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
          <span>Welcome Home</span>
        </button>

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="flex min-h-[38px] w-full items-center gap-2.5 rounded-lg px-2.5 text-xs text-slate-300 transition-colors hover:bg-slate-800/50 hover:text-white"
        >
          <Settings className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
          <span>Settings</span>
        </button>

        <div className="mt-1 flex items-center justify-between gap-2 rounded-xl border border-slate-400/12 bg-[#0B0F17] px-3 py-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-slate-100">
              {user.displayName}
            </div>
            <div className="truncate text-[11px] text-slate-400">{user.email}</div>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            aria-label="Sign out"
            title="Sign out"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-red-300 focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="relative z-10 flex h-[100dvh] w-full overflow-hidden bg-[#06080D] text-slate-100">
      {desktopSidebarOpen && (
        <aside className="hidden h-full w-[264px] shrink-0 border-r border-slate-400/12 md:block">
          {sidebarContent}
        </aside>
      )}

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 h-full w-[280px] max-w-[85vw] border-r border-slate-400/15">
            {sidebarContent}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-400/12 bg-[#06080D]/90 px-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-300 transition-colors hover:bg-slate-800/70 hover:text-white md:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => setDesktopSidebarOpen((prev) => !prev)}
              aria-label="Toggle sidebar"
              className="hidden h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800/70 hover:text-white md:inline-flex"
            >
              <Menu className="h-4 w-4" />
            </button>
            <span className="truncate text-sm font-medium text-slate-200">
              {activeConversation?.title ?? "Averon AI"}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-3 text-xs text-slate-400">
            <span className="hidden font-mono sm:inline">{model}</span>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
          <div className="mx-auto flex min-h-full max-w-[780px] flex-col">
            {loadingMessages ? (
              <div className="space-y-4 py-8">
                <div className="h-14 w-3/4 animate-pulse rounded-xl bg-slate-800/35" />
                <div className="h-24 w-full animate-pulse rounded-xl bg-slate-800/25" />
              </div>
            ) : messages.length === 0 ? (
              <div className="my-auto flex flex-col items-center py-8 text-center">
                <AveronMark size={38} className="mb-4" />
                <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50 sm:text-3xl">
                  What would you like to work on?
                </h1>
                <p className="mt-2 max-w-md text-sm text-slate-400">
                  Ask a question, draft content, review code, or attach a file below.
                </p>

                <div className="mt-7 grid w-full max-w-2xl grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {SUGGESTED_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => handleSend(prompt)}
                      className="min-h-[48px] rounded-xl border border-slate-400/14 bg-[#0B0F17] px-4 py-3 text-left text-sm text-slate-200 transition-colors hover:border-blue-400/35 hover:bg-[#111827] hover:text-white focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-6 pb-6">
                {messages.map((msg, idx) => {
                  const isUser = msg.role === "user";
                  const isLastAssistant =
                    !isUser &&
                    idx ===
                      messages.reduce(
                        (last, item, i) => (item.role === "assistant" ? i : last),
                        -1
                      );

                  return (
                    <div
                      key={msg.id}
                      className={`group flex flex-col ${isUser ? "items-end" : "items-start"}`}
                    >
                      {isUser ? (
                        editingMsgId === msg.id ? (
                          <div className="w-full max-w-[88%] rounded-2xl border border-sky-400/40 bg-[#111827] p-3 sm:max-w-[78%]">
                            <textarea
                              rows={3}
                              value={editingMsgText}
                              onChange={(e) => setEditingMsgText(e.target.value)}
                              aria-label="Edit message"
                              className="w-full resize-y bg-transparent text-sm leading-relaxed text-slate-100 focus:outline-none"
                            />
                            <div className="mt-2 flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingMsgId(null)}
                                className="min-h-[34px] rounded-lg border border-slate-400/20 px-3 text-xs text-slate-300 hover:bg-slate-800"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSaveEditedMessage(idx)}
                                className="min-h-[34px] rounded-lg bg-[#2563EB] px-3 text-xs font-medium text-white hover:bg-[#1D4ED8]"
                              >
                                Save &amp; Resend
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex max-w-[88%] flex-col items-end gap-1 sm:max-w-[78%]">
                            <div className="rounded-2xl border border-slate-400/16 bg-[#111827] px-4 py-3 text-[15px] leading-relaxed whitespace-pre-wrap text-slate-100">
                              {msg.content}
                            </div>
                            {!isStreaming && (
                              <div className="flex items-center gap-1 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                                <button
                                  type="button"
                                  onClick={() => handleCopyMessage(msg.id, msg.content)}
                                  aria-label="Copy message"
                                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-slate-400 hover:bg-slate-800/70 hover:text-slate-200"
                                >
                                  {copiedMessageId === msg.id ? (
                                    <>
                                      <Check className="h-3 w-3 text-sky-400" />
                                      <span>Copied</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3 w-3" />
                                      <span>Copy</span>
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingMsgId(msg.id);
                                    setEditingMsgText(msg.content);
                                  }}
                                  aria-label="Edit message"
                                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-slate-400 hover:bg-slate-800/70 hover:text-slate-200"
                                >
                                  <Edit3 className="h-3 w-3" />
                                  <span>Edit</span>
                                </button>
                              </div>
                            )}
                          </div>
                        )
                      ) : (
                        <div className="flex w-full gap-3.5">
                          <div className="mt-0.5 hidden shrink-0 sm:block">
                            <AveronMark size={26} />
                          </div>
                          <div className="min-w-0 flex-1">
                            {msg.content ? (
                              <MarkdownRenderer content={msg.content} />
                            ) : (
                              <div className="flex items-center gap-2 py-1 text-sm text-slate-400">
                                <span className="h-2 w-2 animate-pulse rounded-full bg-sky-400" />
                                <span>
                                  {streamPhase === "sending"
                                    ? "Sending your message..."
                                    : "Averon AI is thinking..."}
                                </span>
                              </div>
                            )}

                            {msg.status !== "streaming" && msg.content && (
                              <div className="mt-2.5 flex items-center gap-2 text-xs text-slate-400">
                                <button
                                  type="button"
                                  onClick={() => handleCopyMessage(msg.id, msg.content)}
                                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-2 py-1 transition-colors hover:bg-slate-800/70 hover:text-slate-200 focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
                                >
                                  {copiedMessageId === msg.id ? (
                                    <>
                                      <Check className="h-3.5 w-3.5 text-sky-400" />
                                      <span>Copied</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3.5 w-3.5" />
                                      <span>Copy</span>
                                    </>
                                  )}
                                </button>

                                {isLastAssistant && !isStreaming && (
                                  <>
                                    {(msg.status === "error" || msg.status === "stopped") && (
                                      <button
                                        type="button"
                                        onClick={() => handleContinueMessage(idx)}
                                        className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-sky-400/25 bg-sky-500/10 px-2.5 py-1 text-sky-200 transition-colors hover:bg-sky-500/20 focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
                                      >
                                        <span>Continue</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => handleRegenerate(idx)}
                                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-2 py-1 transition-colors hover:bg-slate-800/70 hover:text-slate-200 focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
                                    >
                                      <RotateCcw className="h-3.5 w-3.5" />
                                      <span>Regenerate</span>
                                    </button>
                                  </>
                                )}

                                {msg.status === "stopped" && (
                                  <span className="text-slate-500">· Stopped</span>
                                )}
                                {msg.status === "error" && (
                                  <span className="text-amber-400/80">· Partial response preserved</span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>
            )}

            {errorInfo && (
              <div
                role="alert"
                className="mt-auto mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs leading-relaxed text-red-200"
              >
                <div className="space-y-0.5">
                  <div>{errorInfo.message}</div>
                  {errorInfo.requestId && (
                    <div className="font-mono text-[11px] text-red-300/75">
                      Request ID: {errorInfo.requestId}
                    </div>
                  )}
                </div>
                {lastFailedTurnRef.current && (
                  <div className="flex shrink-0 items-center gap-2">
                    {errorInfo.continuable && lastFailedTurnRef.current.partialMessageId && (
                      <button
                        type="button"
                        onClick={handleContinueLastFailed}
                        disabled={isStreaming}
                        className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/15 px-3 py-1 text-xs font-medium text-sky-100 transition-colors hover:bg-sky-500/25 disabled:opacity-50"
                      >
                        <span>Continue</span>
                      </button>
                    )}
                    {errorInfo.retryable && (
                      <button
                        type="button"
                        onClick={handleRetryLastFailed}
                        disabled={isStreaming}
                        className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-red-400/35 bg-red-500/15 px-3 py-1 text-xs font-medium text-red-100 transition-colors hover:bg-red-500/25 disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Retry</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </main>

        <div className="shrink-0 border-t border-slate-400/12 bg-[#06080D]/95 px-3 py-3 sm:px-6 sm:py-4">
          <form onSubmit={handleFormSubmit} className="mx-auto max-w-[780px]">
            {attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-400/20 bg-[#111827] px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    {att.kind === "image" ? (
                      <ImageIcon className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                    ) : (
                      <FileText className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                    )}
                    <span className="max-w-[160px] truncate">{att.name}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setAttachments((prev) => prev.filter((a) => a.id !== att.id))
                      }
                      aria-label={`Remove ${att.name}`}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-end gap-2 rounded-2xl border border-slate-400/18 bg-[#0B0F17] p-2 focus-within:border-blue-400/50">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp,.txt,.md,.csv,.json"
                onChange={handleFileSelect}
                className="hidden"
                aria-hidden="true"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isStreaming}
                aria-label="Attach image or text file"
                title="Attach PNG/JPEG/WEBP (<=4MB) or TXT/MD/CSV/JSON (<=200KB)"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-800/70 hover:text-slate-100 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
              >
                <Paperclip className="h-4 w-4" />
              </button>

              <textarea
                ref={textareaRef}
                rows={1}
                value={composerText}
                onChange={(e) => setComposerText(e.target.value)}
                onKeyDown={handleTextareaKeyDown}
                placeholder="Message Averon AI..."
                aria-label="Message Averon AI"
                className="max-h-[180px] min-h-[44px] flex-1 resize-none bg-transparent px-2 py-2.5 text-[15px] leading-relaxed text-slate-100 placeholder:text-slate-500 focus:outline-none"
              />

              {isStreaming || streamPhase === "sending" ? (
                <button
                  type="button"
                  onClick={handleStopGeneration}
                  aria-label="Stop generation"
                  className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-slate-400/25 bg-[#161E2E] px-3.5 text-xs font-medium text-slate-100 transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!composerText.trim() && attachments.length === 0}
                  aria-label="Send message"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#2563EB] text-white transition-colors hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500 focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>
            <p className="mt-2 text-center text-[11px] text-slate-500">
              Averon AI is powered by Google Gemini and may make mistakes. Verify important
              information.
            </p>
          </form>
        </div>
      </div>

      {settingsOpen && (
        <SettingsModal
          user={user}
          model={model}
          mode={mode}
          conversations={conversations}
          onClose={() => setSettingsOpen(false)}
          onUserUpdated={onUserUpdated}
          onSignOut={() => {
            setSettingsOpen(false);
            onSignOut();
          }}
          onNavigate={onNavigate}
        />
      )}
    </div>
  );
}
