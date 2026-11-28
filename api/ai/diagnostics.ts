import type { IncomingMessage, ServerResponse } from "http";
import { applyApiCors } from "../../server/apiHandlers.ts";
import { handleAiDiagnostics } from "../../server/chatCore.ts";

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  if (!applyApiCors(req, res)) {
    return;
  }
  await handleAiDiagnostics(req, res);
}
