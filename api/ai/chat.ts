import type { IncomingMessage, ServerResponse } from "http";
import { handleChatStream } from "../../server/chatCore.ts";

interface VercelRequest extends IncomingMessage {
  body?: unknown;
}

export default async function handler(req: VercelRequest, res: ServerResponse) {
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Method not allowed." }));
    return;
  }

  let body = req.body;
  if (body === undefined) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      body = null;
    }
  }

  await handleChatStream(req, res, body);
}
