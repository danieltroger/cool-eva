import {
  CHARGE_AUTO_REASON,
  decideChargeCurrent,
  type ChargeAutoDecision,
  type ChargeAutoInput,
} from "../auto-curve.ts";

export function temperatureHold(input: ChargeAutoInput, lastValueAmps: number | null): TemperatureHoldLimit {
  const commandInForce = input.commandedAmps ?? input.ceilingAmps;
  const decision = decideChargeCurrent({
    ...input,
    commandedAmps:
      lastValueAmps === null ? input.commandedAmps : Math.min(lastValueAmps, commandInForce ?? lastValueAmps),
  });
  return {
    amps: decision.kind === "command" ? decision.amps : lastValueAmps,
    fault: decision.reason === CHARGE_AUTO_REASON.NO_TEMPERATURE ? "batt_temp_hi" : null,
    decision,
  };
}

export interface TemperatureHoldLimit {
  amps: number | null;
  fault: "batt_temp_hi" | null;
  decision: ChargeAutoDecision;
}
