import type { IncomingMessage, ServerResponse } from "http";
import { applyApiCors, handleAuthMe } from "../../server/apiHandlers.ts";

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  if (!applyApiCors(req, res)) {
    return;
  }
  await handleAuthMe(req, res);
}
