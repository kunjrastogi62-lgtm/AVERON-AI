import type { IncomingMessage, ServerResponse } from "http";
import { applyApiCors, sendJson } from "../server/apiHandlers.ts";
import { getHealthPayload } from "../server/chatCore.ts";

export default function handler(req: IncomingMessage, res: ServerResponse) {
  if (!applyApiCors(req, res)) {
    return;
  }
  sendJson(res, 200, getHealthPayload());
}
