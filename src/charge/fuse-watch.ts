import { ageMs, latestValue } from "../can/signals.ts";
import { monotonicNow } from "../monotonic.ts";
import { CHARGE_MANAGER_STATE_DC } from "./auto-curve.ts";
import { chargeReading, inputFault } from "./readings.ts";
import {
  appendFuseSample,
  fuseContinuousAmperes,
  fuseLimitAmperes,
  seededFuseHistory,
  type FuseHistory,
} from "./limits/fuse.ts";

export function startFuseWatch(
  commandInForce: number = chargeReading("dc_charge_limit_selected_a").value ??
    chargeReading("fast_dc_limit_max_a").value ??
    1
): FuseWatch {
  return {
    history: seededFuseHistory(fuseTemperature()),
    atMs: monotonicNow(),
    amperes: Math.max(0, chargeReading("pack_a").value ?? commandInForce),
    inDc: chargeReading("charge_manager_state").value === CHARGE_MANAGER_STATE_DC,
  };
}

export function updateFuseWatch(watch: FuseWatch, commandInForce: number): { amps: number; fault: string | null } {
  const nowMs = monotonicNow();
  const current = chargeReading("pack_a");
  const inDc = chargeReading("charge_manager_state").value === CHARGE_MANAGER_STATE_DC;
  const dcAgeMs = ageMs("charge_manager_state");
  const currentAgeMs = ageMs("pack_a");
  const dcUntilMs =
    !inDc && latestValue("charge_manager_state") === CHARGE_MANAGER_STATE_DC
      ? nowMs - (dcAgeMs ?? 5_000) + 5_000
      : nowMs;
  const measuredUntilMs =
    current.fault === null
      ? nowMs
      : currentAgeMs !== null && currentAgeMs > 5_000
        ? nowMs - currentAgeMs + 5_000
        : watch.atMs;
  const chargedUntilMs = Math.max(watch.atMs, Math.min(nowMs, dcUntilMs));
  const sampleUntilMs = Math.max(watch.atMs, Math.min(chargedUntilMs, measuredUntilMs));
  watch.history = appendFuseSample(watch.history, {
    amperes: watch.inDc ? watch.amperes : 0,
    seconds: (sampleUntilMs - watch.atMs) / 1000,
  });
  watch.history = appendFuseSample(watch.history, {
    amperes: watch.inDc ? commandInForce : 0,
    seconds: (chargedUntilMs - sampleUntilMs) / 1000,
  });
  watch.history = appendFuseSample(watch.history, { amperes: 0, seconds: (nowMs - chargedUntilMs) / 1000 });
  watch.inDc = inDc;
  watch.atMs = nowMs;
  watch.amperes = inDc ? Math.max(0, current.value ?? commandInForce) : 0;
  const hottest = chargeReading("batt_temp_hi");
  const outside = chargeReading("ambient_temp");
  const fault =
    inputFault(hottest, outside) ?? (fuseContinuousAmperes(fuseTemperature()) === 0 ? "ambient_temp" : null);
  return {
    amps: fault === null ? fuseLimitAmperes({ history: watch.history, temperature: fuseTemperature() }) : 75,
    fault,
  };
}

function fuseTemperature() {
  return {
    hottestPackCelsius: chargeReading("batt_temp_hi").value,
    outsideCelsius: chargeReading("ambient_temp").value,
  };
}

export interface FuseWatch {
  history: FuseHistory;
  atMs: number;
  amperes: number;
  inDc: boolean;
}
