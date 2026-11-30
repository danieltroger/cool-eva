import { ageMs, latestValue } from "../can/signals.ts";
import { monotonicNow } from "../monotonic.ts";
import { AUTO_TICK_MS, CHARGE_MANAGER_STATE_DC } from "./auto-curve.ts";
import { chargeReading, inputFault } from "./readings.ts";
import {
  appendFuseSample,
  fuseContinuousAmperes,
  fuseLimitAmperes,
  seededFuseHistory,
  type FuseHistory,
} from "./limits/fuse.ts";

export function startFuseWatch(commandInForce: number | null = null): FuseWatch {
  return {
    history: seededFuseHistory(fuseTemperature()),
    atMs: monotonicNow(),
    amperes: Math.max(0, chargeReading("pack_a").value ?? commandInForce ?? latestValue("fast_dc_limit_max_a") ?? 127),
    inDc: chargeReading("charge_manager_state").value === CHARGE_MANAGER_STATE_DC,
  };
}

export function updateFuseWatch(
  watch: FuseWatch,
  commandInForce: number | null
): { amps: number; fallback: string | null } {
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
  appendInterval(watch, watch.inDc ? watch.amperes : 0, sampleUntilMs - watch.atMs);
  appendInterval(
    watch,
    watch.inDc ? (commandInForce ?? latestValue("fast_dc_limit_max_a") ?? 127) : 0,
    chargedUntilMs - sampleUntilMs
  );
  appendInterval(watch, 0, nowMs - chargedUntilMs);
  watch.inDc = inDc;
  watch.atMs = nowMs;
  watch.amperes = inDc ? Math.max(0, current.value ?? commandInForce ?? latestValue("fast_dc_limit_max_a") ?? 127) : 0;
  const hottest = chargeReading("batt_temp_hi");
  const outside = chargeReading("ambient_temp");
  const fallback =
    inputFault(hottest, outside, current) ??
    (!watch.history.elementHeat.every(Number.isFinite)
      ? "pack_a"
      : fuseContinuousAmperes(fuseTemperature()) === 0
        ? "ambient_temp"
        : null);
  return {
    amps: fuseLimitAmperes({
      history: watch.history,
      temperature: fuseTemperature(),
      lookAheadSeconds: AUTO_TICK_MS / 1000,
    }),
    fallback,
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

function appendInterval(watch: FuseWatch, amperes: number, milliseconds: number): void {
  if (milliseconds > 0) {
    watch.history = appendFuseSample(watch.history, { amperes, seconds: milliseconds / 1000 });
  }
}
