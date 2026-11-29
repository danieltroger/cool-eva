import type { IncomingMessage, ServerResponse } from "node:http";
import type { KeepAwake, KeepAwakeStatus } from "../vcu/keep-awake.ts";

export async function handleKeepAwakeEndpoint(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  controller: KeepAwake
): Promise<void> {
  let reply: KeepAwakeReply;
  let status = 200;
  const action = url.searchParams.get("action");
  if (request.method !== "POST") {
    status = 405;
    reply = { ok: false, message: "Use POST to start or stop Keep awake." };
  } else if (action === "stop") {
    controller.stop();
    reply = { ok: true, message: "Keep awake stopped." };
  } else if (action === "start") {
    reply = await controller.start(Number(url.searchParams.get("minutes") ?? 90));
    if (!reply.ok) {
      status = 409;
    }
  } else {
    status = 400;
    reply = { ok: false, message: "Choose start or stop." };
  }
  const keepAwake = controller.status();
  if (keepAwake) {
    reply.keepAwake = keepAwake;
  }
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(reply));
}

export interface KeepAwakeReply {
  ok: boolean;
  message: string;
  keepAwake?: KeepAwakeStatus;
}
