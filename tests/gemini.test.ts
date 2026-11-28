import { ThinkingLevel } from "@google/genai";
import { EventEmitter } from "events";
import type { IncomingMessage, ServerResponse } from "http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import aiChatHandler from "../api/ai/chat";
import aiDiagnosticsHandler from "../api/ai/diagnostics";
import previewHandler from "../api/preview";
import {
  classifyGeminiError,
  getActiveModel,
  selectReasoningProfile,
  setGeminiClientFactoryForTests,
  setStreamTimeoutsForTests,
  trimConversationHistory,
} from "../server/chatCore";
import { resetPreviewStoreForTests } from "../server/previewStore";
import { streamChatCompletion } from "../src/lib/averonApi";

function createMockReq(options: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}): IncomingMessage {
  const emitter = new EventEmitter() as IncomingMessage & { body?: unknown };
  emitter.method = options.method;
  emitter.url = options.url;
  emitter.headers = options.headers ?? {};
  if (options.body !== undefined) {
    emitter.body = options.body;
  }
  return emitter;
}

function createMockRes() {
  const emitter = new EventEmitter();
  const headers: Record<string, string> = {};
  let bodyText = "";
  let statusCode = 200;

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    writableEnded: false,
    writableFinished: false,
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter),
    emit: emitter.emit.bind(emitter),
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
    },
    flushHeaders() {},
    write(chunk: string | Buffer) {
      bodyText += chunk.toString();
      return true;
    },
    end(chunk?: string | Buffer) {
      if (chunk) bodyText += chunk.toString();
      this.writableEnded = true;
      this.writableFinished = true;
      emitter.emit("close");
    },
    getBodyJson<T>() {
      return JSON.parse(bodyText) as T;
    },
    getRawBody() {
      return bodyText;
    },
    getHeaders() {
      return headers;
    },
  };

  return res as unknown as ServerResponse & {
    emit(event: string, ...args: unknown[]): boolean;
    getBodyJson<T>(): T;
    getRawBody(): string;
    getHeaders(): Record<string, string>;
  };
}

function parseSseEvents(raw: string): Array<Record<string, unknown>> {
  return raw
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter((block) => block.startsWith("data:"))
    .map((block) => JSON.parse(block.slice(5).trim()) as Record<string, unknown>);
}

async function registerTestUser(email: string): Promise<{
  token: string;
  convId: string;
}> {
  const regRes = createMockRes();
  await previewHandler(
    createMockReq({
      method: "POST",
      url: "/api/auth/register",
      body: {
        email,
        password: "StrongPassword123!",
        displayName: "Gemini Tester",
      },
    }),
    regRes
  );
  const token = regRes.getBodyJson<{ token: string }>().token;

  const convRes = createMockRes();
  await previewHandler(
    createMockReq({
      method: "POST",
      url: "/api/conversations",
      headers: { authorization: `Bearer ${token}` },
      body: { title: "Gemini Diagnostic Thread", model: "gemini-4-hydrogen" },
    }),
    convRes
  );
  const convId = convRes.getBodyJson<{ conversation: { id: string } }>().conversation.id;
  return { token, convId };
}

describe("Averon AI Gemini Integration, Streaming & Error Resilience", () => {
  const envKeys = [
    "GEMINI_API_KEY",
    "GEMINI_MODEL",
    "SUPABASE_URL",
    "SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_ANON_KEY",
    "VITE_SUPABASE_URL",
    "VITE_SUPABASE_PUBLISHABLE_KEY",
    "VITE_SUPABASE_ANON_KEY",
  ] as const;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of envKeys) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    process.env.GEMINI_API_KEY = "AIzaTestFakeGeminiKeyForUnitTestsOnly123456";
    resetPreviewStoreForTests();
    setStreamTimeoutsForTests({
      firstTokenMs: 25_000,
      idleChunkMs: 22_000,
      totalMs: 54_000,
      retryBaseMs: 5,
      maxRetries: 2,
    });
    setGeminiClientFactoryForTests(null);
  });

  afterEach(() => {
    setGeminiClientFactoryForTests(null);
    setStreamTimeoutsForTests();
    vi.restoreAllMocks();
    for (const k of envKeys) {
      if (savedEnv[k] !== undefined) process.env[k] = savedEnv[k];
      else delete process.env[k];
    }
  });

  it("selects adaptive thinkingLevel including XHIGH per prompt complexity and omits thinkingConfig for unknown models", () => {
    expect(getActiveModel()).toBe("gemini-4-hydrogen");
    process.env.GEMINI_MODEL = "Gemini 4 Hydrogen";
    expect(getActiveModel()).toBe("gemini-4-hydrogen");
    process.env.GEMINI_MODEL = "gemini-3.1-flash-lite";
    expect(getActiveModel()).toBe("gemini-3.1-flash-lite");

    const simple = selectReasoningProfile("gemini-4-hydrogen", [
      { role: "user", content: "What is the capital of Japan?" },
    ]);
    expect(simple.level).toBe("low");
    expect(simple.thinkingConfig).toEqual({ thinkingLevel: ThinkingLevel.LOW });

    const general = selectReasoningProfile("gemini-4-hydrogen", [
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello" },
      { role: "user", content: "Tell me more about space travel." },
      { role: "assistant", content: "Sure, here are key milestones." },
      { role: "user", content: "How do ion thrusters work in deep space missions?" },
    ]);
    expect(general.level).toBe("medium");
    expect(general.thinkingConfig).toEqual({ thinkingLevel: ThinkingLevel.MEDIUM });

    const complex = selectReasoningProfile("gemini-4-hydrogen", [
      { role: "user", content: "Please debug this TypeScript algorithm and analyze trade-offs." },
    ]);
    expect(complex.level).toBe("high");
    expect(complex.thinkingConfig).toEqual({ thinkingLevel: ThinkingLevel.HIGH });

    const deepXhigh = selectReasoningProfile("gemini-4-hydrogen", [
      {
        role: "user",
        content: `Perform a full architecture and security audit of this distributed algorithm:\n${"x".repeat(1900)}`,
      },
    ]);
    expect(deepXhigh.level).toBe("xhigh");
    expect(deepXhigh.thinkingConfig).toEqual({ thinkingLevel: ThinkingLevel.XHIGH });

    const carbonClamped = selectReasoningProfile(
      "gemini-4-carbon",
      [{ role: "user", content: "Deep audit" }],
      "xhigh"
    );
    expect(carbonClamped.level).toBe("high");
    expect(carbonClamped.thinkingConfig).toEqual({ thinkingLevel: ThinkingLevel.HIGH });

    const flashLite = selectReasoningProfile("gemini-3.1-flash-lite", [
      { role: "user", content: "Hello there" },
    ]);
    expect(flashLite.thinkingConfig).toEqual({ thinkingLevel: ThinkingLevel.MINIMAL });

    const unknown = selectReasoningProfile("custom-non-thinking-model", [
      { role: "user", content: "Hello" },
    ]);
    expect(unknown.thinkingConfig).toBeUndefined();
  });

  it("trims long conversation history while preserving recent turns and latest prompt", () => {
    const history = Array.from({ length: 24 }, (_, idx) => ({
      role: (idx % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `Message ${idx}: ${"a".repeat(2000)}`,
    }));

    const trimmed = trimConversationHistory(history, 16, 10_000);
    expect(trimmed.length).toBeLessThanOrEqual(5);
    expect(trimmed[trimmed.length - 1].content).toContain("Message 23");
  });

  it("classifies Gemini HTTP, timeout, overload, and mid-stream errors accurately while redacting secrets", () => {
    const err401 = classifyGeminiError({
      status: 401,
      message: "API_KEY_INVALID for key AIzaSecretKey98765432101234567890",
    });
    expect(err401.httpStatus).toBe(401);
    expect(err401.category).toBe("auth_config");
    expect(err401.message).toBe("The AI service is not configured correctly.");
    expect(err401.safeProviderDetail).not.toContain("AIzaSecretKey");

    const err429 = classifyGeminiError({
      status: 429,
      message: "RESOURCE_EXHAUSTED: Quota exceeded. retryDelay: 24s",
    });
    expect(err429.httpStatus).toBe(429);
    expect(err429.retryable).toBe(false);
    expect(err429.retryAfterSeconds).toBe(24);
    expect(err429.message).toBe("You have reached the current AI usage limit.");

    const err404 = classifyGeminiError({
      status: 404,
      message: "models/gemini-missing is not found for API version v1beta",
    });
    expect(err404.httpStatus).toBe(404);
    expect(err404.category).toBe("model_unavailable");
    expect(err404.message).toBe("The selected AI model is unavailable.");

    const err400 = classifyGeminiError({
      status: 400,
      message: "INVALID_ARGUMENT: Unknown thinking_budget field",
    });
    expect(err400.httpStatus).toBe(400);
    expect(err400.category).toBe("bad_request");

    const err503 = classifyGeminiError({
      status: 503,
      message: "UNAVAILABLE: Model overloaded",
    });
    expect(err503.httpStatus).toBe(503);
    expect(err503.retryable).toBe(true);
    expect(err503.message).toBe("The AI service is temporarily overloaded. Please retry shortly.");

    const errSocketTimeout = classifyGeminiError({
      message: "fetch failed",
      cause: { code: "ETIMEDOUT", message: "connect ETIMEDOUT" },
    });
    expect(errSocketTimeout.httpStatus).toBe(504);
    expect(errSocketTimeout.category).toBe("timeout");

    const errMidStream = classifyGeminiError(
      new Error("terminated unexpectedly"),
      false,
      true
    );
    expect(errMidStream.httpStatus).toBe(502);
    expect(errMidStream.category).toBe("stream_interrupted");
    expect(errMidStream.message).toBe("Connection interrupted. You can continue or retry.");
  });

  it("streams progressive SSE chunks in order and ignores req close events", async () => {
    const { token, convId } = await registerTestUser("stream@averon.test");
    const capturedConfigs: Array<Record<string, unknown>> = [];
    let abortObserved = false;

    const req = createMockReq({
      method: "POST",
      url: "/api/ai/chat",
      headers: { authorization: `Bearer ${token}` },
      body: {
        conversationId: convId,
        messages: [{ role: "user", content: "Say hello briefly." }],
      },
    });

    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: vi.fn(async (params) => {
          const signal = (params.config as { abortSignal?: AbortSignal })?.abortSignal;
          signal?.addEventListener("abort", () => {
            abortObserved = true;
          });
          capturedConfigs.push(params.config as Record<string, unknown>);
          async function* gen() {
            yield { text: "Hello " };
            // Simulate Node req closing after body was consumed — must NOT abort SSE stream
            req.emit("close");
            await new Promise((r) => setTimeout(r, 10));
            yield { text: "from " };
            yield {
              text: "Averon!",
              candidates: [{ finishReason: "STOP" }],
              usageMetadata: { totalTokenCount: 15 },
            };
          }
          return gen() as never;
        }),
      },
    }));

    const res = createMockRes();
    await aiChatHandler(req, res);

    expect(abortObserved).toBe(false);
    expect(res.statusCode).toBe(200);
    expect(res.getHeaders()["content-type"]).toContain("text/event-stream");
    expect(res.getHeaders()["x-accel-buffering"]).toBe("no");
    expect(capturedConfigs[0]?.thinkingConfig).toEqual({
      thinkingLevel: ThinkingLevel.LOW,
    });

    const events = parseSseEvents(res.getRawBody());
    expect(events[0].type).toBe("meta");
    expect(events[0].model).toBe("gemini-4-hydrogen");
    const deltas = events
      .filter((e) => e.type === "delta")
      .map((e) => e.text)
      .join("");
    expect(deltas).toBe("Hello from Averon!");
    const doneEvt = events.find((e) => e.type === "done");
    expect(doneEvt?.finishReason).toBe("STOP");
    expect(typeof doneEvt?.firstTokenMs).toBe("number");
  });

  it("aborts upstream stream ONLY when client response closes prematurely before finish", async () => {
    const { token, convId } = await registerTestUser("resclose@averon.test");
    const res = createMockRes();
    let aborted = false;

    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: vi.fn(async ({ config }) => {
          const signal = (config as { abortSignal?: AbortSignal })?.abortSignal;
          signal?.addEventListener("abort", () => {
            aborted = true;
          });
          async function* gen() {
            yield { text: "Chunk 1 " };
            res.emit("close");
            await new Promise((r) => setTimeout(r, 15));
            yield { text: "Chunk 2 " };
          }
          return gen() as never;
        }),
      },
    }));

    await aiChatHandler(
      createMockReq({
        method: "POST",
        url: "/api/ai/chat",
        headers: { authorization: `Bearer ${token}` },
        body: {
          conversationId: convId,
          messages: [{ role: "user", content: "Stream until close" }],
        },
      }),
      res
    );

    expect(aborted).toBe(true);
    const events = parseSseEvents(res.getRawBody());
    expect(events.some((e) => e.type === "done")).toBe(false);
  });

  it("retries transient 503 UNAVAILABLE errors with backoff and returns 503 if exhausted", async () => {
    const { token, convId } = await registerTestUser("retry503@averon.test");
    let attempts = 0;

    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: vi.fn(async () => {
          attempts++;
          if (attempts === 1) {
            throw { status: 503, message: "UNAVAILABLE: Temporary overload" };
          }
          async function* gen() {
            yield { text: "Recovered cleanly.", candidates: [{ finishReason: "STOP" }] };
          }
          return gen() as never;
        }),
      },
    }));

    const res = createMockRes();
    await aiChatHandler(
      createMockReq({
        method: "POST",
        url: "/api/ai/chat",
        headers: { authorization: `Bearer ${token}` },
        body: {
          conversationId: convId,
          messages: [{ role: "user", content: "Ping" }],
        },
      }),
      res
    );

    expect(attempts).toBe(2);
    expect(res.statusCode).toBe(200);
    const events = parseSseEvents(res.getRawBody());
    expect(events.some((e) => e.type === "delta" && e.text === "Recovered cleanly.")).toBe(true);

    // Exhausted 503 after maxRetries (2 -> 3 attempts total)
    let failAttempts = 0;
    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: vi.fn(async () => {
          failAttempts++;
          throw { status: 503, message: "UNAVAILABLE: Still overloaded" };
        }),
      },
    }));
    const failRes = createMockRes();
    await aiChatHandler(
      createMockReq({
        method: "POST",
        url: "/api/ai/chat",
        headers: { authorization: `Bearer ${token}` },
        body: {
          conversationId: convId,
          messages: [{ role: "user", content: "Ping again" }],
        },
      }),
      failRes
    );
    expect(failAttempts).toBe(3);
    expect(failRes.statusCode).toBe(503);
    expect(failRes.getBodyJson<{ error: string }>().error).toBe(
      "The AI service is temporarily overloaded. Please retry shortly."
    );
  });

  it("does NOT retry 429 RESOURCE_EXHAUSTED and propagates Retry-After + structured JSON", async () => {
    const { token, convId } = await registerTestUser("quota429@averon.test");
    let attempts = 0;

    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: vi.fn(async () => {
          attempts++;
          throw {
            status: 429,
            message: "RESOURCE_EXHAUSTED: Quota exceeded. retryDelay: 19s",
          };
        }),
      },
    }));

    const res = createMockRes();
    await aiChatHandler(
      createMockReq({
        method: "POST",
        url: "/api/ai/chat",
        headers: { authorization: `Bearer ${token}` },
        body: {
          conversationId: convId,
          messages: [{ role: "user", content: "Ping" }],
        },
      }),
      res
    );

    expect(attempts).toBe(1);
    expect(res.statusCode).toBe(429);
    expect(res.getHeaders()["retry-after"]).toBe("19");
    const body = res.getBodyJson<{
      code: string;
      category: string;
      retryAfterSeconds: number;
      requestId: string;
      error: string;
    }>();
    expect(body.code).toBe("RESOURCE_EXHAUSTED");
    expect(body.category).toBe("rate_limit");
    expect(body.retryAfterSeconds).toBe(19);
    expect(body.error).toBe("You have reached the current AI usage limit.");
    expect(body.requestId).toMatch(/^req_/);
  });

  it("keeps active multi-chunk streams alive past idleChunkMs when chunks keep arriving, but aborts truly stalled streams", async () => {
    const { token, convId } = await registerTestUser("idletimeout@averon.test");
    setStreamTimeoutsForTests({
      firstTokenMs: 120,
      idleChunkMs: 65,
      totalMs: 400,
      retryBaseMs: 5,
      maxRetries: 0,
    });

    // Active stream: 3 chunks spaced 35ms apart (> idleChunkMs total 105ms, each gap < 65ms)
    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: vi.fn(async () => {
          async function* gen() {
            yield { text: "A " };
            await new Promise((r) => setTimeout(r, 35));
            yield { text: "B " };
            await new Promise((r) => setTimeout(r, 35));
            yield { text: "C", candidates: [{ finishReason: "STOP" }] };
          }
          return gen() as never;
        }),
      },
    }));

    const activeRes = createMockRes();
    await aiChatHandler(
      createMockReq({
        method: "POST",
        url: "/api/ai/chat",
        headers: { authorization: `Bearer ${token}` },
        body: {
          conversationId: convId,
          messages: [{ role: "user", content: "Steady stream" }],
        },
      }),
      activeRes
    );
    const activeEvents = parseSseEvents(activeRes.getRawBody());
    expect(activeEvents.some((e) => e.type === "done")).toBe(true);

    // Stalled mid-stream: emits 1 chunk then hangs past idleChunkMs
    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: vi.fn(async ({ config }) => {
          const signal = (config as { abortSignal?: AbortSignal })?.abortSignal;
          async function* gen() {
            yield { text: "Initial part " };
            await new Promise((_, reject) => {
              signal?.addEventListener("abort", () => {
                reject(new DOMException("Aborted", "AbortError"));
              });
            });
          }
          return gen() as never;
        }),
      },
    }));

    const stalledRes = createMockRes();
    await aiChatHandler(
      createMockReq({
        method: "POST",
        url: "/api/ai/chat",
        headers: { authorization: `Bearer ${token}` },
        body: {
          conversationId: convId,
          messages: [{ role: "user", content: "Stall after chunk" }],
        },
      }),
      stalledRes
    );

    const stalledEvents = parseSseEvents(stalledRes.getRawBody());
    const errEvt = stalledEvents.find((e) => e.type === "error");
    expect(errEvt?.code).toBe("DEADLINE_EXCEEDED");
    expect(errEvt?.continuable).toBe(true);
    expect(errEvt?.partialPreserved).toBe(true);
  });

  it("returns 504 DEADLINE_EXCEEDED when first token exceeds timeout budget", async () => {
    const { token, convId } = await registerTestUser("timeout504@averon.test");
    setStreamTimeoutsForTests({
      firstTokenMs: 25,
      idleChunkMs: 25,
      totalMs: 200,
      retryBaseMs: 5,
      maxRetries: 0,
    });

    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: vi.fn(async ({ config }) => {
          const signal = (config as { abortSignal?: AbortSignal })?.abortSignal;
          await new Promise((_, reject) => {
            signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
          async function* empty() {}
          return empty() as never;
        }),
      },
    }));

    const res = createMockRes();
    await aiChatHandler(
      createMockReq({
        method: "POST",
        url: "/api/ai/chat",
        headers: { authorization: `Bearer ${token}` },
        body: {
          conversationId: convId,
          messages: [{ role: "user", content: "Hang please" }],
        },
      }),
      res
    );

    expect(res.statusCode).toBe(504);
    const body = res.getBodyJson<{ code: string; category: string; retryable: boolean }>();
    expect(body.code).toBe("DEADLINE_EXCEEDED");
    expect(body.category).toBe("timeout");
    expect(body.retryable).toBe(true);
  });

  it("preserves partial output and marks continuable on mid-stream network error", async () => {
    const { token, convId } = await registerTestUser("middrop@averon.test");

    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: vi.fn(async () => {
          async function* gen() {
            yield { text: "Partial insight " };
            throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
          }
          return gen() as never;
        }),
      },
    }));

    const res = createMockRes();
    await aiChatHandler(
      createMockReq({
        method: "POST",
        url: "/api/ai/chat",
        headers: { authorization: `Bearer ${token}` },
        body: {
          conversationId: convId,
          messages: [{ role: "user", content: "Drop mid-stream" }],
        },
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    const events = parseSseEvents(res.getRawBody());
    expect(events.some((e) => e.type === "delta" && e.text === "Partial insight ")).toBe(true);
    const errEvt = events.find((e) => e.type === "error");
    expect(errEvt?.category).toBe("stream_interrupted");
    expect(errEvt?.continuable).toBe(true);
    expect(errEvt?.partialPreserved).toBe(true);
    expect(errEvt?.message).toBe("Connection interrupted. You can continue or retry.");
  });

  it("handles SAFETY-blocked or empty stream candidates without false completion", async () => {
    const { token, convId } = await registerTestUser("safety@averon.test");

    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: vi.fn(async () => {
          async function* gen() {
            yield { text: "", candidates: [{ finishReason: "SAFETY" }] };
          }
          return gen() as never;
        }),
      },
    }));

    const res = createMockRes();
    await aiChatHandler(
      createMockReq({
        method: "POST",
        url: "/api/ai/chat",
        headers: { authorization: `Bearer ${token}` },
        body: {
          conversationId: convId,
          messages: [{ role: "user", content: "Blocked check" }],
        },
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    const events = parseSseEvents(res.getRawBody());
    const errEvt = events.find((e) => e.type === "error");
    expect(errEvt).toBeDefined();
    expect(errEvt?.code).toBe("SAFETY");
    expect(errEvt?.retryable).toBe(false);
    expect(events.some((e) => e.type === "done")).toBe(false);
  });

  it("rejects unavailable models with 404 and missing GEMINI_API_KEY with 503", async () => {
    const { token, convId } = await registerTestUser("model404@averon.test");

    const badModelRes = createMockRes();
    await aiChatHandler(
      createMockReq({
        method: "POST",
        url: "/api/ai/chat",
        headers: { authorization: `Bearer ${token}` },
        body: {
          conversationId: convId,
          model: "non-existent-model-x",
          messages: [{ role: "user", content: "Hi" }],
        },
      }),
      badModelRes
    );
    expect(badModelRes.statusCode).toBe(404);

    delete process.env.GEMINI_API_KEY;
    const missingKeyRes = createMockRes();
    await aiChatHandler(
      createMockReq({
        method: "POST",
        url: "/api/ai/chat",
        headers: { authorization: `Bearer ${token}` },
        body: {
          conversationId: convId,
          messages: [{ role: "user", content: "Hi" }],
        },
      }),
      missingKeyRes
    );
    expect(missingKeyRes.statusCode).toBe(503);
    expect(missingKeyRes.getBodyJson<{ category: string }>().category).toBe("auth_config");
  });

  it("secures GET /api/ai/diagnostics with auth and returns live model metadata without leaking keys", async () => {
    const unauthRes = createMockRes();
    await aiDiagnosticsHandler(
      createMockReq({ method: "GET", url: "/api/ai/diagnostics" }),
      unauthRes
    );
    expect(unauthRes.statusCode).toBe(401);

    const { token } = await registerTestUser("diag@averon.test");
    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: vi.fn() as never,
        get: vi.fn(async () => ({
          name: "models/gemini-4-hydrogen",
          displayName: "Gemini 4 Hydrogen",
          supportedActions: ["generateContent", "countTokens"],
        })) as never,
      },
    }));

    const okRes = createMockRes();
    await aiDiagnosticsHandler(
      createMockReq({
        method: "GET",
        url: "/api/ai/diagnostics",
        headers: { authorization: `Bearer ${token}` },
      }),
      okRes
    );
    expect(okRes.statusCode).toBe(200);
    const diag = okRes.getBodyJson<{
      ok: boolean;
      configuredModel: string;
      resolvedModelName: string;
      supportedThinkingLevels: string[];
      supportedActions: string[];
    }>();
    expect(diag.ok).toBe(true);
    expect(diag.configuredModel).toBe("gemini-4-hydrogen");
    expect(diag.resolvedModelName).toBe("models/gemini-4-hydrogen");
    expect(diag.supportedThinkingLevels).toEqual(["LOW", "MEDIUM", "HIGH", "XHIGH"]);
    expect(okRes.getRawBody()).not.toContain("AIzaTestFakeGeminiKey");
  });

  it("client streamChatCompletion handles split SSE chunks, treats EOF without done as interrupted, and preserves partial output", async () => {
    const encoder = new TextEncoder();
    // 1. Mid-stream socket hang up preserves partial
    let readCount = 0;
    const mockFetchDrop = vi.fn(async () => {
      return new Response(
        new ReadableStream({
          pull(controller) {
            readCount++;
            if (readCount === 1) {
              controller.enqueue(
                encoder.encode(
                  'data: {"type":"meta","requestId":"req_netdrop123","model":"gemini-4-hydrogen"}\n\n' +
                    'data: {"type":"delta","text":"Partial answer "}\n\n'
                )
              );
            } else {
              controller.error(new Error("socket hang up"));
            }
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } }
      );
    });
    vi.stubGlobal("fetch", mockFetchDrop);

    let collected = "";
    const phases: string[] = [];
    const controller1 = new AbortController();
    const resultDrop = await streamChatCompletion({
      conversationId: "conv-1",
      messages: [{ role: "user", content: "Hello" }],
      signal: controller1.signal,
      onStatus: (p) => phases.push(p),
      onDelta: (d) => {
        collected += d;
      },
    });

    expect(collected).toBe("Partial answer ");
    expect(phases[0]).toBe("thinking");
    expect(phases[phases.length - 1]).toBe("streaming");
    expect(resultDrop.error).toContain("Connection interrupted");
    expect(resultDrop.requestId).toBe("req_netdrop123");
    expect(resultDrop.retryable).toBe(true);
    expect(resultDrop.continuable).toBe(true);
    expect(resultDrop.partialPreserved).toBe(true);

    // 2. Clean EOF WITHOUT terminal `done` frame -> must be marked interrupted, NOT completed
    const mockFetchNoDone = vi.fn(async () => {
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'data: {"type":"meta","requestId":"req_nodone","model":"gemini-4-hydrogen"}\n\ndata: {"type":"delta","text":"Half '
              )
            );
            controller.enqueue(encoder.encode('sentence"}\n\n'));
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } }
      );
    });
    vi.stubGlobal("fetch", mockFetchNoDone);

    let splitCollected = "";
    const controller2 = new AbortController();
    const resultNoDone = await streamChatCompletion({
      conversationId: "conv-1",
      messages: [{ role: "user", content: "Hello" }],
      signal: controller2.signal,
      onDelta: (d) => {
        splitCollected += d;
      },
    });

    expect(splitCollected).toBe("Half sentence");
    expect(resultNoDone.error).toContain("Connection interrupted");
    expect(resultNoDone.continuable).toBe(true);
    expect(resultNoDone.partialPreserved).toBe(true);
  });
});
