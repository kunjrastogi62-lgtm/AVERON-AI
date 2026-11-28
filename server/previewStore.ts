import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

export interface PreviewUser {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  createdAt: string;
}

export interface PreviewConversation {
  id: string;
  userId: string;
  title: string;
  model: string;
  createdAt: string;
  updatedAt: string;
}

export interface PreviewMessage {
  id: string;
  conversationId: string;
  userId: string;
  role: "user" | "assistant";
  content: string;
  status: "completed" | "stopped" | "error";
  createdAt: string;
}

interface PreviewDatabase {
  users: PreviewUser[];
  conversations: PreviewConversation[];
  messages: PreviewMessage[];
  dailyUsage: Record<string, number>;
}

function resolveWritablePath(filename: string): string {
  const cwdPath = path.resolve(process.cwd(), filename);
  try {
    fs.accessSync(process.cwd(), fs.constants.W_OK);
    return cwdPath;
  } catch {
    return path.join(os.tmpdir(), filename);
  }
}

const DATA_FILE = resolveWritablePath(".averon-preview-data.json");
const SECRET_FILE = resolveWritablePath(".averon-preview-secret");

function resolveSessionSecret(): string {
  const envSecret =
    process.env.PREVIEW_SESSION_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  try {
    if (fs.existsSync(SECRET_FILE)) {
      const existing = fs.readFileSync(SECRET_FILE, "utf8").trim();
      if (existing.length >= 32) return existing;
    }
    const generated = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(SECRET_FILE, generated, { encoding: "utf8", mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString("hex");
  }
}

let cachedSessionSecret: string | null = null;

function getSessionSecret(): string {
  if (cachedSessionSecret) return cachedSessionSecret;
  cachedSessionSecret = resolveSessionSecret();
  return cachedSessionSecret;
}

let testIsolationMode = false;
let storeInitialized = false;
let lastLoadedMtimeMs = 0;
let memoryStore: PreviewDatabase = {
  users: [],
  conversations: [],
  messages: [],
  dailyUsage: {},
};

function loadInitialStore(): PreviewDatabase {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const stat = fs.statSync(DATA_FILE);
      lastLoadedMtimeMs = stat.mtimeMs;
      const raw = fs.readFileSync(DATA_FILE, "utf8");
      const parsed = JSON.parse(raw) as Partial<PreviewDatabase>;
      return {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        conversations: Array.isArray(parsed.conversations)
          ? parsed.conversations
          : [],
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
        dailyUsage:
          parsed.dailyUsage && typeof parsed.dailyUsage === "object"
            ? parsed.dailyUsage
            : {},
      };
    }
  } catch {
    // Fall back safely to empty in-memory store
  }
  return {
    users: [],
    conversations: [],
    messages: [],
    dailyUsage: {},
  };
}

function syncStoreFromDisk(): void {
  if (testIsolationMode) return;
  if (!storeInitialized) {
    storeInitialized = true;
    memoryStore = loadInitialStore();
    return;
  }
  try {
    if (fs.existsSync(DATA_FILE)) {
      const stat = fs.statSync(DATA_FILE);
      if (stat.mtimeMs > lastLoadedMtimeMs) {
        memoryStore = loadInitialStore();
      }
    }
  } catch {
    // Keep in-memory state
  }
}

function persistStore(): void {
  if (testIsolationMode) return;
  try {
    const tempFile = `${DATA_FILE}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(memoryStore, null, 2), "utf8");
    fs.renameSync(tempFile, DATA_FILE);
    lastLoadedMtimeMs = fs.statSync(DATA_FILE).mtimeMs;
  } catch {
    // In read-only/serverless environments, in-memory state remains active for the instance
  }
}

export function resetPreviewStoreForTests(): void {
  testIsolationMode = true;
  memoryStore = {
    users: [],
    conversations: [],
    messages: [],
    dailyUsage: {},
  };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuffer = Buffer.from(keyHex, "hex");
  const derivedBuffer = crypto.scryptSync(password, salt, 64);
  if (keyBuffer.length !== derivedBuffer.length) return false;
  return crypto.timingSafeEqual(keyBuffer, derivedBuffer);
}

interface SessionPayload {
  sub: string;
  email: string;
  displayName?: string;
  exp: number;
}

export function createSessionToken(user: PreviewUser): string {
  const payload: SessionPayload = {
    sub: user.id,
    email: user.email,
    displayName: user.displayName,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): PreviewUser | null {
  syncStoreFromDisk();
  try {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto
      .createHmac("sha256", getSessionSecret())
      .update(encoded)
      .digest("base64url");
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length) return null;
    if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

    const payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as SessionPayload;
    if (!payload.sub || !payload.exp || Date.now() > payload.exp) {
      return null;
    }
    const existing = memoryStore.users.find((u) => u.id === payload.sub);
    if (existing) return existing;
    return {
      id: payload.sub,
      email: payload.email,
      displayName: payload.displayName || payload.email.split("@")[0] || "Averon User",
      passwordHash: "",
      createdAt: "",
    };
  } catch {
    return null;
  }
}

export function registerPreviewUser(
  email: string,
  password: string,
  displayName: string
): { user?: PreviewUser; error?: string } {
  syncStoreFromDisk();
  const normalized = email.trim().toLowerCase();
  if (memoryStore.users.some((u) => u.email === normalized)) {
    return { error: "An account with this email already exists." };
  }
  const user: PreviewUser = {
    id: crypto.randomUUID(),
    email: normalized,
    displayName: displayName.trim() || normalized.split("@")[0],
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString(),
  };
  memoryStore.users.push(user);
  persistStore();
  return { user };
}

export function authenticatePreviewUser(
  email: string,
  password: string
): PreviewUser | null {
  syncStoreFromDisk();
  const normalized = email.trim().toLowerCase();
  const user = memoryStore.users.find((u) => u.email === normalized);
  if (!user) return null;
  if (!verifyPassword(password, user.passwordHash)) return null;
  return user;
}

export function updatePreviewUserProfile(
  userId: string,
  displayName: string
): PreviewUser | null {
  const user = memoryStore.users.find((u) => u.id === userId);
  if (!user) return null;
  user.displayName = displayName.trim();
  persistStore();
  return user;
}

export function listPreviewConversations(userId: string): PreviewConversation[] {
  syncStoreFromDisk();
  return memoryStore.conversations
    .filter((c) => c.userId === userId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function createPreviewConversation(
  userId: string,
  title: string,
  model: string
): PreviewConversation {
  syncStoreFromDisk();
  const now = new Date().toISOString();
  const conversation: PreviewConversation = {
    id: crypto.randomUUID(),
    userId,
    title: title.trim() || "New conversation",
    model,
    createdAt: now,
    updatedAt: now,
  };
  memoryStore.conversations.unshift(conversation);
  persistStore();
  return conversation;
}

export function getPreviewConversation(
  userId: string,
  conversationId: string
): PreviewConversation | null {
  syncStoreFromDisk();
  return (
    memoryStore.conversations.find(
      (c) => c.id === conversationId && c.userId === userId
    ) ?? null
  );
}

export function updatePreviewConversation(
  userId: string,
  conversationId: string,
  title: string
): PreviewConversation | null {
  const conv = getPreviewConversation(userId, conversationId);
  if (!conv) return null;
  conv.title = title.trim();
  conv.updatedAt = new Date().toISOString();
  persistStore();
  return conv;
}

export function deletePreviewConversation(
  userId: string,
  conversationId: string
): boolean {
  const idx = memoryStore.conversations.findIndex(
    (c) => c.id === conversationId && c.userId === userId
  );
  if (idx === -1) return false;
  memoryStore.conversations.splice(idx, 1);
  memoryStore.messages = memoryStore.messages.filter(
    (m) => !(m.conversationId === conversationId && m.userId === userId)
  );
  persistStore();
  return true;
}

export function listPreviewMessages(
  userId: string,
  conversationId: string
): PreviewMessage[] | null {
  const conv = getPreviewConversation(userId, conversationId);
  if (!conv) return null;
  return memoryStore.messages
    .filter((m) => m.conversationId === conversationId && m.userId === userId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function appendPreviewMessage(
  userId: string,
  conversationId: string,
  role: "user" | "assistant",
  content: string,
  status: "completed" | "stopped" | "error" = "completed"
): PreviewMessage | null {
  const conv = getPreviewConversation(userId, conversationId);
  if (!conv) return null;
  const now = new Date().toISOString();
  const message: PreviewMessage = {
    id: crypto.randomUUID(),
    conversationId,
    userId,
    role,
    content,
    status,
    createdAt: now,
  };
  memoryStore.messages.push(message);
  conv.updatedAt = now;
  if (conv.title === "New conversation" && role === "user") {
    const clean = content.replace(/\s+/g, " ").trim();
    conv.title =
      clean.length > 48 ? `${clean.slice(0, 48)}...` : clean || "New conversation";
  }
  persistStore();
  return message;
}

export function updatePreviewMessageContent(
  userId: string,
  conversationId: string,
  messageId: string,
  content: string,
  status?: "completed" | "stopped" | "error"
): PreviewMessage | null {
  const conv = getPreviewConversation(userId, conversationId);
  if (!conv) return null;
  const msg = memoryStore.messages.find(
    (m) =>
      m.id === messageId &&
      m.conversationId === conversationId &&
      m.userId === userId
  );
  if (!msg) return null;
  msg.content = content.trim();
  if (status) {
    msg.status = status;
  }
  conv.updatedAt = new Date().toISOString();
  persistStore();
  return msg;
}

export function truncatePreviewMessagesFrom(
  userId: string,
  conversationId: string,
  fromMessageId: string,
  inclusive = true
): boolean {
  const conv = getPreviewConversation(userId, conversationId);
  if (!conv) return false;
  const thread = listPreviewMessages(userId, conversationId);
  if (!thread) return false;
  const idx = thread.findIndex((m) => m.id === fromMessageId);
  if (idx === -1) return false;
  const deleteStart = inclusive ? idx : idx + 1;
  const idsToRemove = new Set(thread.slice(deleteStart).map((m) => m.id));
  memoryStore.messages = memoryStore.messages.filter(
    (m) => !idsToRemove.has(m.id)
  );
  conv.updatedAt = new Date().toISOString();
  persistStore();
  return true;
}

export function checkAndIncrementDailyQuota(
  userId: string,
  maxDailyRequests = 120
): { allowed: boolean; count: number; limit: number } {
  syncStoreFromDisk();
  const day = new Date().toISOString().slice(0, 10);
  const key = `${userId}_${day}`;
  const current = memoryStore.dailyUsage[key] ?? 0;
  if (current >= maxDailyRequests) {
    return { allowed: false, count: current, limit: maxDailyRequests };
  }
  memoryStore.dailyUsage[key] = current + 1;
  persistStore();
  return { allowed: true, count: current + 1, limit: maxDailyRequests };
}
