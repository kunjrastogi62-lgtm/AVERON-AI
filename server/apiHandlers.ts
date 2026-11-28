import type { IncomingMessage, ServerResponse } from "http";
import { z } from "zod";
import {
  getHealthPayload,
  isPreviewAuthAllowed,
  isSupabaseServerConfigured,
  verifyAuthenticatedUser,
} from "./chatCore.ts";
import {
  appendPreviewMessage,
  authenticatePreviewUser,
  createPreviewConversation,
  createSessionToken,
  deletePreviewConversation,
  listPreviewConversations,
  listPreviewMessages,
  registerPreviewUser,
  truncatePreviewMessagesFrom,
  updatePreviewConversation,
  updatePreviewMessageContent,
  updatePreviewUserProfile,
} from "./previewStore.ts";

const registerSchema = z.object({
  email: z.string().trim().email().max(180),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(80).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(180),
  password: z.string().min(1).max(128),
});

export function setSessionCookie(
  req: IncomingMessage,
  res: ServerResponse,
  token: string
): void {
  const forwardedProto = req.headers["x-forwarded-proto"];
  const isHttps =
    (req as { secure?: boolean }).secure === true ||
    forwardedProto === "https";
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

export function clearSessionCookie(
  req: IncomingMessage,
  res: ServerResponse
): void {
  const forwardedProto = req.headers["x-forwarded-proto"];
  const isHttps =
    (req as { secure?: boolean }).secure === true ||
    forwardedProto === "https";
  const parts = ["averon_session=", "Path=/", "HttpOnly", "Max-Age=0"];
  if (isHttps) {
    parts.push("SameSite=None", "Secure", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", parts.join("; "));
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown
): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

export function applyApiCors(
  req: IncomingMessage,
  res: ServerResponse
): boolean {
  const origin = req.headers.origin;
  const rawHost = req.headers["x-forwarded-host"] || req.headers.host;
  const host = rawHost ? String(rawHost).split(",")[0].trim() : "";
  const configuredOrigin =
    process.env.APP_ORIGIN?.trim() || process.env.APP_URL?.trim();

  if (origin) {
    let originAllowed = false;
    try {
      const parsedOrigin = new URL(origin);
      const originHost = parsedOrigin.host;
      if (host && originHost === host) {
        originAllowed = true;
      }
      if (configuredOrigin) {
        const normalizedConfigured = new URL(configuredOrigin).origin;
        if (parsedOrigin.origin === normalizedConfigured) {
          originAllowed = true;
        }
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
      res.setHeader(
        "Access-Control-Allow-Methods",
        "GET,POST,PATCH,DELETE,OPTIONS"
      );
    } else if (
      req.method &&
      ["POST", "PUT", "PATCH", "DELETE"].includes(req.method)
    ) {
      sendJson(res, 403, { error: "Origin not permitted." });
      return false;
    }
  }

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return false;
  }

  return true;
}

export async function readJsonBody(
  req: IncomingMessage,
  maxBytes = 8 * 1024 * 1024
): Promise<{ ok: true; data: unknown } | { ok: false; error: string; status: number }> {
  const preParsed = (req as { body?: unknown }).body;
  if (preParsed !== undefined) {
    return { ok: true, data: preParsed };
  }

  const method = (req.method || "GET").toUpperCase();
  if (
    (method === "GET" || method === "HEAD" || method === "DELETE") &&
    (!req.headers["content-length"] || req.headers["content-length"] === "0")
  ) {
    return { ok: true, data: {} };
  }

  const asyncIter = (req as unknown as Record<symbol, unknown>)[
    Symbol.asyncIterator
  ];
  if (typeof asyncIter !== "function") {
    return { ok: true, data: {} };
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      return { ok: false, error: "Request payload too large.", status: 413 };
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return { ok: true, data: {} };
  }

  try {
    return { ok: true, data: JSON.parse(raw) };
  } catch {
    return { ok: false, error: "Invalid JSON request body.", status: 400 };
  }
}

export async function handleAuthMe(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    sendJson(res, 405, { error: "Method not allowed." });
    return;
  }

  const caller = await verifyAuthenticatedUser(req);
  if (!caller) {
    sendJson(res, 401, {
      error: "Authentication required or session expired.",
    });
    return;
  }

  sendJson(res, 200, {
    user: {
      id: caller.userId,
      email: caller.email,
      displayName: caller.displayName,
    },
  });
}

export async function handlePreviewRouter(
  req: IncomingMessage,
  res: ServerResponse,
  rawBody?: unknown
): Promise<boolean> {
  const rawUrl =
    (req as { originalUrl?: string }).originalUrl || req.url || "/";
  const parsedUrl = new URL(rawUrl, "http://localhost");
  const pathname = parsedUrl.pathname;
  const method = (req.method || "GET").toUpperCase();

  if (pathname === "/api/auth/register" && method === "POST") {
    if (isSupabaseServerConfigured()) {
      sendJson(res, 400, {
        error:
          "Server is configured for Supabase Auth. Ensure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY are also set on the client.",
      });
      return true;
    }
    if (!isPreviewAuthAllowed()) {
      sendJson(res, 503, {
        error:
          "Authentication is not configured. Please contact the application administrator.",
      });
      return true;
    }
    const parsed = registerSchema.safeParse(rawBody);
    if (!parsed.success) {
      sendJson(res, 400, {
        error:
          "Please enter a valid email and a password of at least 8 characters.",
      });
      return true;
    }
    const { user, error } = registerPreviewUser(
      parsed.data.email,
      parsed.data.password,
      parsed.data.displayName ?? ""
    );
    if (!user) {
      sendJson(res, 409, { error: error ?? "Unable to create account." });
      return true;
    }
    const token = createSessionToken(user);
    setSessionCookie(req, res, token);
    sendJson(res, 201, {
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        createdAt: user.createdAt,
      },
    });
    return true;
  }

  if (pathname === "/api/auth/login" && method === "POST") {
    if (isSupabaseServerConfigured()) {
      sendJson(res, 400, {
        error:
          "Server is configured for Supabase Auth. Ensure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY are also set on the client.",
      });
      return true;
    }
    if (!isPreviewAuthAllowed()) {
      sendJson(res, 503, {
        error:
          "Authentication is not configured. Please contact the application administrator.",
      });
      return true;
    }
    const parsed = loginSchema.safeParse(rawBody);
    if (!parsed.success) {
      sendJson(res, 400, { error: "Please enter both email and password." });
      return true;
    }
    const user = authenticatePreviewUser(
      parsed.data.email,
      parsed.data.password
    );
    if (!user) {
      sendJson(res, 401, { error: "Incorrect email or password." });
      return true;
    }
    const token = createSessionToken(user);
    setSessionCookie(req, res, token);
    sendJson(res, 200, {
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        createdAt: user.createdAt,
      },
    });
    return true;
  }

  if (pathname === "/api/auth/logout" && method === "POST") {
    clearSessionCookie(req, res);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (pathname === "/api/auth/profile" && method === "PATCH") {
    if (isSupabaseServerConfigured()) {
      sendJson(res, 400, { error: "Profile updates are managed via Supabase." });
      return true;
    }
    const caller = await verifyAuthenticatedUser(req);
    if (!caller) {
      sendJson(res, 401, { error: "Not authenticated." });
      return true;
    }
    const parsed = z
      .object({ displayName: z.string().trim().min(1).max(80) })
      .safeParse(rawBody);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: "Display name must be between 1 and 80 characters.",
      });
      return true;
    }
    const updated = updatePreviewUserProfile(
      caller.userId,
      parsed.data.displayName
    );
    if (!updated) {
      sendJson(res, 404, { error: "Account not found." });
      return true;
    }
    sendJson(res, 200, {
      user: {
        id: updated.id,
        email: updated.email,
        displayName: updated.displayName,
        createdAt: updated.createdAt,
      },
    });
    return true;
  }

  if (pathname === "/api/conversations" && method === "GET") {
    const caller = await verifyAuthenticatedUser(req);
    if (!caller) {
      sendJson(res, 401, { error: "Not authenticated." });
      return true;
    }
    sendJson(res, 200, {
      conversations: listPreviewConversations(caller.userId),
    });
    return true;
  }

  if (pathname === "/api/conversations" && method === "POST") {
    const caller = await verifyAuthenticatedUser(req);
    if (!caller) {
      sendJson(res, 401, { error: "Not authenticated." });
      return true;
    }
    const parsed = z
      .object({
        title: z.string().trim().max(120).optional(),
        model: z.string().trim().max(64).optional(),
      })
      .safeParse(rawBody ?? {});
    if (!parsed.success) {
      sendJson(res, 400, { error: "Invalid conversation payload." });
      return true;
    }
    const health = getHealthPayload();
    const conversation = createPreviewConversation(
      caller.userId,
      parsed.data.title || "New conversation",
      parsed.data.model || health.model
    );
    sendJson(res, 201, { conversation });
    return true;
  }

  const convMatch = pathname.match(/^\/api\/conversations\/([^/]+)$/);
  if (convMatch) {
    const convId = decodeURIComponent(convMatch[1]);
    const caller = await verifyAuthenticatedUser(req);
    if (!caller) {
      sendJson(res, 401, { error: "Not authenticated." });
      return true;
    }

    if (method === "PATCH") {
      const parsed = z
        .object({ title: z.string().trim().min(1).max(120) })
        .safeParse(rawBody);
      if (!parsed.success) {
        sendJson(res, 400, { error: "Invalid conversation title." });
        return true;
      }
      const updated = updatePreviewConversation(
        caller.userId,
        convId,
        parsed.data.title
      );
      if (!updated) {
        sendJson(res, 404, { error: "Conversation not found." });
        return true;
      }
      sendJson(res, 200, { conversation: updated });
      return true;
    }

    if (method === "DELETE") {
      const deleted = deletePreviewConversation(caller.userId, convId);
      if (!deleted) {
        sendJson(res, 404, { error: "Conversation not found." });
        return true;
      }
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  const msgsMatch = pathname.match(
    /^\/api\/conversations\/([^/]+)\/messages$/
  );
  if (msgsMatch) {
    const convId = decodeURIComponent(msgsMatch[1]);
    const caller = await verifyAuthenticatedUser(req);
    if (!caller) {
      sendJson(res, 401, { error: "Not authenticated." });
      return true;
    }

    if (method === "GET") {
      const messages = listPreviewMessages(caller.userId, convId);
      if (!messages) {
        sendJson(res, 404, { error: "Conversation not found." });
        return true;
      }
      sendJson(res, 200, { messages });
      return true;
    }

    if (method === "POST") {
      const parsed = z
        .object({
          role: z.enum(["user", "assistant"]),
          content: z.string().trim().min(1).max(32000),
          status: z.enum(["completed", "stopped", "error"]).optional(),
        })
        .safeParse(rawBody);
      if (!parsed.success) {
        sendJson(res, 400, { error: "Invalid message payload." });
        return true;
      }
      const saved = appendPreviewMessage(
        caller.userId,
        convId,
        parsed.data.role,
        parsed.data.content,
        parsed.data.status ?? "completed"
      );
      if (!saved) {
        sendJson(res, 404, { error: "Conversation not found." });
        return true;
      }
      sendJson(res, 201, { message: saved });
      return true;
    }
  }

  const truncateMatch = pathname.match(
    /^\/api\/conversations\/([^/]+)\/messages\/truncate$/
  );
  if (truncateMatch && method === "POST") {
    const convId = decodeURIComponent(truncateMatch[1]);
    const caller = await verifyAuthenticatedUser(req);
    if (!caller) {
      sendJson(res, 401, { error: "Not authenticated." });
      return true;
    }
    const parsed = z
      .object({
        fromMessageId: z.string().min(1).max(120),
        inclusive: z.boolean().optional(),
      })
      .safeParse(rawBody);
    if (!parsed.success) {
      sendJson(res, 400, { error: "Invalid truncate payload." });
      return true;
    }
    const ok = truncatePreviewMessagesFrom(
      caller.userId,
      convId,
      parsed.data.fromMessageId,
      parsed.data.inclusive ?? true
    );
    if (!ok) {
      sendJson(res, 404, { error: "Conversation or message not found." });
      return true;
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  const msgEditMatch = pathname.match(
    /^\/api\/conversations\/([^/]+)\/messages\/([^/]+)$/
  );
  if (msgEditMatch && method === "PATCH") {
    const convId = decodeURIComponent(msgEditMatch[1]);
    const msgId = decodeURIComponent(msgEditMatch[2]);
    const caller = await verifyAuthenticatedUser(req);
    if (!caller) {
      sendJson(res, 401, { error: "Not authenticated." });
      return true;
    }
    const parsed = z
      .object({
        content: z.string().trim().min(1).max(32000),
        status: z.enum(["completed", "stopped", "error"]).optional(),
      })
      .safeParse(rawBody);
    if (!parsed.success) {
      sendJson(res, 400, { error: "Message content cannot be empty." });
      return true;
    }
    const updated = updatePreviewMessageContent(
      caller.userId,
      convId,
      msgId,
      parsed.data.content,
      parsed.data.status
    );
    if (!updated) {
      sendJson(res, 404, { error: "Message not found." });
      return true;
    }
    sendJson(res, 200, { message: updated });
    return true;
  }

  return false;
}
