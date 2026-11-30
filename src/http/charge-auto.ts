import type { IncomingMessage, ServerResponse } from "http";
import type { ChargeAutoState, ChargeAutomatic } from "../charge/auto.ts";
import { chargeSessionType } from "../../public/lib/charge-mode.js";
import { chargeReading } from "../charge/readings.ts";

// POSTs share the existing charge-current write path; the header forces a preflight.
export async function handleChargeAutoEndpoint(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  automatic: ChargeAutomatic
): Promise<void> {
  let status = 200;
  let message: string | null = null;
  if (req.method !== "GET") {
    if (req.method !== "POST") {
      status = 405;
      message = `${req.method} is not a thing this endpoint does.`;
    } else if (req.headers[CHARGE_AUTO_HEADER] !== CHARGE_AUTO_HEADER_VALUE) {
      status = 403;
      message = `A POST here wants the ${CHARGE_AUTO_HEADER} header.`;
    } else {
      const mode = url.searchParams.get("mode");
      const target = url.searchParams.get("target");
      const ceiling = url.searchParams.get("ceiling");
      const changes = [mode, target, ceiling].filter(value => value !== null);
      const maximum = chargeReading("fast_dc_limit_max_a").value;
      if (changes.length !== 1) {
        status = 400;
        message = "Choose one charge setting.";
      } else if (
        (ceiling !== null || mode === "off") &&
        chargeSessionType(chargeReading("charge_manager_state").value) !== "dc"
      ) {
        status = 409;
        message = "Only available during DC charging.";
      } else if (mode !== null) {
        if (mode !== "automatic" && mode !== "off") {
          status = 400;
          message = 'Mode must be "automatic" or "off".';
        } else {
          automatic.setMode(mode);
          if (automatic.state().mode !== mode) {
            message = "Automatic current reduction is not allowed. Enable it in Settings → Charging, then restart.";
          }
        }
      } else if (target !== null && wholeNumber(target, 100)) {
        automatic.setTarget(Number(target));
      } else if (ceiling !== null && maximum !== null && wholeNumber(ceiling, maximum)) {
        message = await automatic.setCeiling(Number(ceiling));
      } else {
        status = 400;
        message = target !== null ? "Target must be 1–100 %." : "Choose a current within the bike's ceiling.";
      }
    }
  }
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(chargeAutoReply(automatic.state(), message)));
}

export const CHARGE_AUTO_HEADER = "x-cool-eva";
export const CHARGE_AUTO_HEADER_VALUE = "charge-auto";
export interface ChargeAutoResponse {
  state: ChargeAutoState;
  message: string | null;
}
export function chargeAutoReply(state: ChargeAutoState, message: string | null): ChargeAutoResponse {
  return { state, message };
}
function wholeNumber(text: string, maximum: number): boolean {
  return /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= maximum;
}
