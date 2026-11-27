import dotenv from "dotenv";
dotenv.config();

import express from "express";
import fs from "fs";
import path from "path";
import { z } from "zod";
import {
  getHealthPayload,
  handleChatStream,
  isSupabaseServerConfigured,
  verifyAuthenticatedUser,
} from "./server/chatCore.ts";
import {
  appendPreviewMessage,
  authenticatePreviewUser,
  createPreviewConversation,
  createSessionToken,
  deletePreviewConversation,
  listPreviewConversations,
  listPreviewMessages,
  registerPreviewUser,
  updatePreviewConversation,
  updatePreviewUserProfile,
} from "./server/previewStore.ts";

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === "production";

app.set("trust proxy", 1);
app.use(express.json({ limit: "1mb" }));

// Strict origin verification on state-changing API requests (never wildcard CORS on authenticated routes)
app.use("/api", (req, res, next) => {
  const origin = req.headers.origin;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const configuredOrigin = process.env.APP_ORIGIN?.trim() || process.env.APP_URL?.trim();

  if (origin) {
    let originAllowed = false;
    try {
      const originHost = new URL(origin).host;
      if (host && originHost === String(host)) {
        originAllowed = true;
      }
      if (configuredOrigin && origin === configuredOrigin) {
        originAllowed = true;
      }
    } catch {
      originAllowed = false;
    }

    if (originAllowed) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, X-Requested-With"
      );
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
    } else if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      res.status(403).json({ error: "Origin not permitted." });
      return;
    }
  }

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  next();
});

function setSessionCookie(req: express.Request, res: express.Response, token: string): void {
  const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https";
  const parts = [
    `averon_session=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${7 * 24 * 60 * 60}`,
  ];
  if (isHttps) {
    parts.push("SameSite=None", "Secure", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", parts.join("; "));
}

function clearSessionCookie(req: express.Request, res: express.Response): void {
  const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https";
  const parts = [
    "averon_session=",
    "Path=/",
    "HttpOnly",
    "Max-Age=0",
  ];
  if (isHttps) {
    parts.push("SameSite=None", "Secure", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", parts.join("; "));
}

app.get("/api/health", (_req, res) => {
  res.json(getHealthPayload());
});

const registerSchema = z.object({
  email: z.string().trim().email().max(180),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(80).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(180),
  password: z.string().min(1).max(128),
});

app.post("/api/auth/register", (req, res) => {
  if (isSupabaseServerConfigured()) {
    res.status(400).json({ error: "Use Supabase authentication in production mode." });
    return;
  }
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Please enter a valid email and a password of at least 8 characters.",
    });
    return;
  }

  const { user, error } = registerPreviewUser(
    parsed.data.email,
    parsed.data.password,
    parsed.data.displayName ?? ""
  );
  if (!user) {
    res.status(409).json({ error: error ?? "Unable to create account." });
    return;
  }

  const token = createSessionToken(user);
  setSessionCookie(req, res, token);
  res.status(201).json({
    token,
    user: {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      createdAt: user.createdAt,
    },
  });
});

app.post("/api/auth/login", (req, res) => {
  if (isSupabaseServerConfigured()) {
    res.status(400).json({ error: "Use Supabase authentication in production mode." });
    return;
  }
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please enter both email and password." });
    return;
  }

  const user = authenticatePreviewUser(parsed.data.email, parsed.data.password);
  if (!user) {
    res.status(401).json({ error: "Incorrect email or password." });
    return;
  }

  const token = createSessionToken(user);
  setSessionCookie(req, res, token);
  res.json({
    token,
    user: {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      createdAt: user.createdAt,
    },
  });
});

app.post("/api/auth/logout", (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get("/api/auth/me", async (req, res) => {
  const caller = await verifyAuthenticatedUser(req);
  if (!caller) {
    res.status(401).json({ error: "Not authenticated." });
    return;
  }
  res.json({
    user: {
      id: caller.userId,
      email: caller.email,
      displayName: caller.displayName,
    },
  });
});

app.patch("/api/auth/profile", async (req, res) => {
  if (isSupabaseServerConfigured()) {
    res.status(400).json({ error: "Profile updates are managed via Supabase." });
    return;
  }
  const caller = await verifyAuthenticatedUser(req);
  if (!caller) {
    res.status(401).json({ error: "Not authenticated." });
    return;
  }
  const parsed = z
    .object({ displayName: z.string().trim().min(1).max(80) })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Display name must be between 1 and 80 characters." });
    return;
  }
  const updated = updatePreviewUserProfile(caller.userId, parsed.data.displayName);
  if (!updated) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  res.json({
    user: {
      id: updated.id,
      email: updated.email,
      displayName: updated.displayName,
      createdAt: updated.createdAt,
    },
  });
});

app.get("/api/conversations", async (req, res) => {
  const caller = await verifyAuthenticatedUser(req);
  if (!caller) {
    res.status(401).json({ error: "Not authenticated." });
    return;
  }
  res.json({ conversations: listPreviewConversations(caller.userId) });
});

app.post("/api/conversations", async (req, res) => {
  const caller = await verifyAuthenticatedUser(req);
  if (!caller) {
    res.status(401).json({ error: "Not authenticated." });
    return;
  }
  const parsed = z
    .object({
      title: z.string().trim().max(120).optional(),
      model: z.string().trim().max(64).optional(),
    })
    .safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid conversation payload." });
    return;
  }
  const health = getHealthPayload();
  const conversation = createPreviewConversation(
    caller.userId,
    parsed.data.title || "New conversation",
    parsed.data.model || health.model
  );
  res.status(201).json({ conversation });
});

app.patch("/api/conversations/:id", async (req, res) => {
  const caller = await verifyAuthenticatedUser(req);
  if (!caller) {
    res.status(401).json({ error: "Not authenticated." });
    return;
  }
  const parsed = z
    .object({ title: z.string().trim().min(1).max(120) })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid conversation title." });
    return;
  }
  const updated = updatePreviewConversation(
    caller.userId,
    req.params.id,
    parsed.data.title
  );
  if (!updated) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }
  res.json({ conversation: updated });
});

app.delete("/api/conversations/:id", async (req, res) => {
  const caller = await verifyAuthenticatedUser(req);
  if (!caller) {
    res.status(401).json({ error: "Not authenticated." });
    return;
  }
  const deleted = deletePreviewConversation(caller.userId, req.params.id);
  if (!deleted) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }
  res.json({ ok: true });
});

app.get("/api/conversations/:id/messages", async (req, res) => {
  const caller = await verifyAuthenticatedUser(req);
  if (!caller) {
    res.status(401).json({ error: "Not authenticated." });
    return;
  }
  const messages = listPreviewMessages(caller.userId, req.params.id);
  if (!messages) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }
  res.json({ messages });
});

app.post("/api/conversations/:id/messages", async (req, res) => {
  const caller = await verifyAuthenticatedUser(req);
  if (!caller) {
    res.status(401).json({ error: "Not authenticated." });
    return;
  }
  const parsed = z
    .object({
      role: z.enum(["user", "assistant"]),
      content: z.string().trim().min(1).max(32000),
      status: z.enum(["completed", "stopped", "error"]).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid message payload." });
    return;
  }
  const saved = appendPreviewMessage(
    caller.userId,
    req.params.id,
    parsed.data.role,
    parsed.data.content,
    parsed.data.status ?? "completed"
  );
  if (!saved) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }
  res.status(201).json({ message: saved });
});

app.post("/api/ai/chat", async (req, res) => {
  await handleChatStream(req, res, req.body);
});

async function startServer() {
  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      const indexHtml = path.join(distDir, "index.html");
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send("Build artifacts not found.");
      }
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Averon AI server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
