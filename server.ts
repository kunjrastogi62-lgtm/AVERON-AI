import dotenv from "dotenv";
dotenv.config();

import express from "express";
import fs from "fs";
import path from "path";
import {
  applyApiCors,
  handleAuthMe,
  handlePreviewRouter,
  sendJson,
} from "./server/apiHandlers.ts";
import {
  getHealthPayload,
  handleAiDiagnostics,
  handleChatStream,
} from "./server/chatCore.ts";

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === "production";

app.set("trust proxy", 1);
app.use(express.json({ limit: "8mb" }));

// Handle malformed JSON request bodies cleanly without HTML error leakage
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (err instanceof SyntaxError && "body" in err) {
      sendJson(res, 400, { error: "Invalid JSON request body." });
      return;
    }
    next(err);
  }
);

app.use("/api", (req, res, next) => {
  if (!applyApiCors(req, res)) {
    return;
  }
  next();
});

app.get("/api/health", (_req, res) => {
  sendJson(res, 200, getHealthPayload());
});

app.all("/api/auth/me", async (req, res) => {
  await handleAuthMe(req, res);
});

app.post("/api/ai/chat", async (req, res) => {
  await handleChatStream(req, res, req.body);
});

app.get("/api/ai/diagnostics", async (req, res) => {
  await handleAiDiagnostics(req, res);
});

app.use("/api", async (req, res) => {
  const handled = await handlePreviewRouter(req, res, req.body);
  if (!handled) {
    sendJson(res, 404, { error: "API route not found." });
  }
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
