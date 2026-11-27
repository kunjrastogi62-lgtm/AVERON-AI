import {
  ArrowUp,
  Check,
  Copy,
  Edit3,
  Home,
  LogOut,
  Menu,
  MessageSquare,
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
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  createConversation,
  listConversations,
  listMessages,
  removeConversation,
  renameConversation,
  saveMessage,
  streamChatCompletion,
} from "../lib/averonApi";
import type {
  AppRoute,
  ChatMessage,
  Conversation,
  PersistenceMode,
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

interface ChatWorkspaceProps {
  user: UserProfile;
  model: string;
  mode: PersistenceMode;
  onUserUpdated: (user: UserProfile) => void;
  onSignOut: () => void;
  onNavigate: (route: AppRoute) => void;
}

export function ChatWorkspace({
  user,
  model,
  mode,
  onUserUpdated,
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
  const [isStreaming, setIsStreaming] = useState(false);
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [editingConvId, setEditingConvId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const refreshConversations = useCallback(async () => {
    setLoadingThreads(true);
    const list = await listConversations(user.id);
    setConversations(list);
    setLoadingThreads(false);
  }, [user.id]);

  useEffect(() => {
    refreshConversations();
  }, [refreshConversations]);

  useEffect(() => {
    if (!activeConversationId) {
      setMessages([]);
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
    if (isStreaming) {
      abortRef.current?.abort();
    }
    setActiveConversationId(null);
    setMessages([]);
    setErrorBanner(null);
    setMobileMenuOpen(false);
    textareaRef.current?.focus();
  };

  const handleSelectConversation = (id: string) => {
    if (isStreaming) {
      abortRef.current?.abort();
    }
    setActiveConversationId(id);
    setErrorBanner(null);
    setMobileMenuOpen(false);
  };

  const handleDeleteConversation = async (id: string) => {
    const ok = await removeConversation(id);
    if (!ok) return;
    setConversations((prev) => prev.filter((c) => c.id !== id));
    if (activeConversationId === id) {
      setActiveConversationId(null);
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

  const runAssistantTurn = async (
    convId: string,
    historyForApi: Array<{ role: "user" | "assistant"; content: string }>
  ) => {
    setErrorBanner(null);
    setIsStreaming(true);

    const assistantTempId = `temp-assistant-${Date.now()}`;
    const placeholder: ChatMessage = {
      id: assistantTempId,
      conversationId: convId,
      role: "assistant",
      content: "",
      status: "streaming",
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, placeholder]);

    const controller = new AbortController();
    abortRef.current = controller;

    let accumulated = "";
    let finalStatus: "completed" | "stopped" | "error" = "completed";

    try {
      const result = await streamChatCompletion({
        conversationId: convId,
        messages: historyForApi,
        signal: controller.signal,
        onDelta: (delta) => {
          accumulated += delta;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantTempId ? { ...m, content: accumulated } : m
            )
          );
        },
      });

      if (result.error) {
        finalStatus = "error";
        setErrorBanner(result.error);
        if (!accumulated) {
          setMessages((prev) => prev.filter((m) => m.id !== assistantTempId));
          return;
        }
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        finalStatus = "stopped";
      } else {
        finalStatus = "error";
        setErrorBanner("Connection interrupted while streaming response.");
      }
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
    }

    if (accumulated.trim()) {
      const savedAssistant = await saveMessage(
        user.id,
        convId,
        "assistant",
        accumulated,
        finalStatus
      );
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantTempId
            ? savedAssistant ?? {
                ...m,
                status: finalStatus,
              }
            : m
        )
      );
    } else {
      setMessages((prev) => prev.filter((m) => m.id !== assistantTempId));
    }
  };

  const handleSend = async (promptOverride?: string) => {
    const text = (promptOverride ?? composerText).trim();
    if (!text || isStreaming) return;

    setComposerText("");
    setErrorBanner(null);

    let convId = activeConversationId;
    if (!convId) {
      const cleanTitle =
        text.replace(/\s+/g, " ").slice(0, 48) + (text.length > 48 ? "..." : "");
      const created = await createConversation(user.id, cleanTitle, model);
      if (!created) {
        setErrorBanner("Unable to create a new conversation.");
        return;
      }
      convId = created.id;
      setActiveConversationId(created.id);
      setConversations((prev) => [created, ...prev]);
    }

    const tempUserMsg: ChatMessage = {
      id: `temp-user-${Date.now()}`,
      conversationId: convId,
      role: "user",
      content: text,
      status: "completed",
      createdAt: new Date().toISOString(),
    };
    const nextHistory = [...messages, tempUserMsg];
    setMessages(nextHistory);

    const savedUser = await saveMessage(user.id, convId, "user", text, "completed");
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
      nextHistory.map((m) => ({ role: m.role, content: m.content }))
    );
  };

  const handleRegenerate = async (assistantMessageIndex: number) => {
    if (isStreaming || !activeConversationId) return;
    const prefix = messages.slice(0, assistantMessageIndex);
    const hasUser = prefix.some((m) => m.role === "user");
    if (!hasUser) return;

    setMessages(prefix);
    await runAssistantTurn(
      activeConversationId,
      prefix.map((m) => ({ role: m.role, content: m.content }))
    );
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
      {/* Sidebar Top Brand & New Chat */}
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

      {/* Recent Conversations */}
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

      {/* Bottom Profile, Settings & Sign Out */}
      <div className="border-t border-slate-400/12 p-3 space-y-1">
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
      {/* Desktop Collapsible Sidebar */}
      {desktopSidebarOpen && (
        <aside className="hidden h-full w-[264px] shrink-0 border-r border-slate-400/12 md:block">
          {sidebarContent}
        </aside>
      )}

      {/* Mobile Drawer Overlay */}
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

      {/* Main Workspace Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Minimal Top Navigation */}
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

        {/* Centered Conversation Area */}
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
                  Ask a question, draft content, review code, or start from a prompt below.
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
                      className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}
                    >
                      {isUser ? (
                        <div className="max-w-[88%] rounded-2xl border border-slate-400/16 bg-[#111827] px-4 py-3 text-[15px] leading-relaxed whitespace-pre-wrap text-slate-100 sm:max-w-[78%]">
                          {msg.content}
                        </div>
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
                                <span>Thinking...</span>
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
                                  <button
                                    type="button"
                                    onClick={() => handleRegenerate(idx)}
                                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-2 py-1 transition-colors hover:bg-slate-800/70 hover:text-slate-200 focus-visible:outline-2 focus-visible:outline-[#38BDF8]"
                                  >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                    <span>Regenerate</span>
                                  </button>
                                )}

                                {msg.status === "stopped" && (
                                  <span className="text-slate-500">· Stopped</span>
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

            {errorBanner && (
              <div
                role="alert"
                className="mt-auto mb-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs leading-relaxed text-red-200"
              >
                {errorBanner}
              </div>
            )}
          </div>
        </main>

        {/* Sticky Responsive Composer */}
        <div className="shrink-0 border-t border-slate-400/12 bg-[#06080D]/95 px-3 py-3 sm:px-6 sm:py-4">
          <form onSubmit={handleFormSubmit} className="mx-auto max-w-[780px]">
            <div className="flex items-end gap-2 rounded-2xl border border-slate-400/18 bg-[#0B0F17] p-2 focus-within:border-blue-400/50">
              <textarea
                ref={textareaRef}
                rows={1}
                value={composerText}
                onChange={(e) => setComposerText(e.target.value)}
                onKeyDown={handleTextareaKeyDown}
                placeholder="Message Averon AI..."
                aria-label="Message Averon AI"
                className="max-h-[180px] min-h-[44px] flex-1 resize-none bg-transparent px-3 py-2.5 text-[15px] leading-relaxed text-slate-100 placeholder:text-slate-500 focus:outline-none"
              />

              {isStreaming ? (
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
                  disabled={!composerText.trim()}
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
