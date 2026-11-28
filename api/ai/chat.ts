import type { IncomingMessage, ServerResponse } from "http";
import {
  applyApiCors,
  readJsonBody,
  sendJson,
} from "../../server/apiHandlers.ts";
import { handleChatStream } from "../../server/chatCore.ts";

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  if (!applyApiCors(req, res)) {
    return;
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    sendJson(res, 405, { error: "Method not allowed." });
    return;
  }

  const parsed = await readJsonBody(req, 8 * 1024 * 1024);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { error: parsed.error });
    return;
  }

  await handleChatStream(req, res, parsed.data);
}
