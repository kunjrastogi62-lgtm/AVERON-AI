import type { IncomingMessage, ServerResponse } from "http";
import {
  applyApiCors,
  handlePreviewRouter,
  readJsonBody,
  sendJson,
} from "../server/apiHandlers.ts";

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  if (!applyApiCors(req, res)) {
    return;
  }

  const parsed = await readJsonBody(req, 1024 * 1024);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { error: parsed.error });
    return;
  }

  const handled = await handlePreviewRouter(req, res, parsed.data);
  if (!handled) {
    sendJson(res, 404, { error: "API route not found." });
  }
}
