import { setImmediate as yieldToBus } from "node:timers/promises";
import { CLAMP_FLOOR_C, LIMP_MODE_TEMP_C } from "../can/decode-bms.ts";
import { monotonicNow, since } from "../monotonic.ts";
import type { VcuParameterRow } from "../vcu/snapshot.ts";
import type { ChargeCurvePoint, ChargeLimitsView, ChargeLimitView } from "../ws.ts";
import type { ChargeAutomatic } from "./auto.ts";
import { CHARGE_MANAGER_STATE_DC } from "./auto-curve.ts";
import { forecastCharge, forecastMinutesToTarget, type ForecastInput, type ForecastSample } from "./forecast.ts";
import { chargeReading, inputFault } from "./readings.ts";
import { uncappedChargeCeiling } from "../../public/lib/charge-curve.js";
import { bikeVoltageTaperAmperes, type BikeVoltageParameters } from "./limits/bike.ts";
import { composeLimits, type ChargeLimitId } from "./limits/compose.ts";
import type { FuseHistory } from "./limits/fuse.ts";

export function createChargeView(options: ChargeViewOptions): () => ChargeLimitsView | undefined {
  const context: ViewContext = {
    options,
    tick: null,
    history: [],
    forecast: null,
    parameters: null,
    generation: 0,
    loggedDuration: false,
  };
  return () => currentView(context);
}

export function chargeForecastInput(
  targetSocPercent: number,
  riderCeilingAmps: number,
  history: FuseHistory
): ForecastInput | null {
  const readings = {
    socPercent: chargeReading("soc"),
    hottestCelsius: chargeReading("batt_temp_hi"),
    coldestCelsius: chargeReading("batt_temp_lo"),
    coolantInletCelsius: chargeReading("coolant_in", 15_000),
    outsideCelsius: chargeReading("ambient_temp"),
    bikeSocLimitPercent: chargeReading("charge_soc_limit_pct", null),
    bikeCeilingAmps: chargeReading("fast_dc_limit_max_a"),
  };
  if (Object.values(readings).some(reading => reading.value === null)) return null;
  return {
    socPercent: readings.socPercent.value!,
    hottestCelsius: readings.hottestCelsius.value!,
    coldestCelsius: readings.coldestCelsius.value!,
    coolantInletCelsius: readings.coolantInletCelsius.value!,
    outsideCelsius: readings.outsideCelsius.value!,
    bikeSocLimitPercent: readings.bikeSocLimitPercent.value!,
    bikeCeilingAmps: readings.bikeCeilingAmps.value!,
    targetSocPercent,
    riderCeilingAmps,
    reportedTemperatureClamp:
      chargeReading("clamp_gate").value === null
        ? null
        : {
            ceilingCelsius: CLAMP_FLOOR_C,
            releaseCelsius: LIMP_MODE_TEMP_C,
          },
    fuseHistory: { elementHeat: [...history.elementHeat] },
  };
}

export function bikeVoltageParameters(rows: readonly VcuParameterRow[]): BikeVoltageParameters | null {
  const values = ["CELL_TARGET_DC", "CHG_OVERSHOOT_DC", "FCHG_CURRENT_GAIN"].map(name => {
    const row = rows.find(
      candidate => candidate.name === name && candidate.status === "read" && !candidate.widthMismatch
    );
    return row?.value ?? null;
  });
  const [targetMillivolts, overshootMillivolts, currentGain] = values;
  return targetMillivolts !== null &&
    overshootMillivolts !== null &&
    currentGain !== null &&
    values.every(value => Number.isFinite(value) && value! >= 0) &&
    targetMillivolts >= 1500 &&
    targetMillivolts <= 4500
    ? { targetMillivolts, overshootMillivolts, currentGain }
    : null;
}

export interface ChargeTick {
  session: number;
  rows: ChargeLimitView[];
  bindingId: ChargeLimitId;
  requestAmps: number | null;
  socPercent: number | null;
  deliveredAmps: number | null;
  forecastInput: ForecastInput | null;
}

interface ChargeViewOptions {
  customBmsConfigurationFlashed: boolean;
  automatic: () => Pick<ChargeAutomatic, "state" | "lastTick">;
  parameters: () => Promise<readonly VcuParameterRow[]>;
}
interface ViewContext {
  options: ChargeViewOptions;
  tick: ChargeTick | null;
  history: ChargeCurvePoint[];
  forecast: ChargeLimitsView["forecast"];
  parameters: BikeVoltageParameters | null;
  generation: number;
  loggedDuration: boolean;
}

function currentView(context: ViewContext): ChargeLimitsView | undefined {
  if (
    !context.options.customBmsConfigurationFlashed ||
    chargeReading("charge_manager_state").value !== CHARGE_MANAGER_STATE_DC
  ) {
    context.tick = null;
    context.history = [];
    context.forecast = null;
    context.generation += 1;
    context.loggedDuration = false;
    return undefined;
  }
  const automatic = context.options.automatic();
  const tick = automatic.lastTick();
  const state = automatic.state();
  if (tick !== context.tick) {
    if (tick?.session !== context.tick?.session) {
      context.history = [];
      context.loggedDuration = false;
    }
    context.tick = tick;
    context.generation += 1;
    context.forecast = null;
    if (tick) {
      if (tick.socPercent !== null && tick.deliveredAmps !== null) {
        context.history.push({
          socPercent: tick.socPercent,
          amps: tick.deliveredAmps,
          limitId: bindingLimit(tick, currentRows(context), state.mode === "automatic"),
        });
      }
      void refreshForecast(context, tick, context.generation).catch(error => {
        console.warn("charge-view: forecast failed", error);
      });
    }
  }
  const rows = currentRows(context);
  const bindingId = bindingLimit(tick, rows, state.mode === "automatic");
  return {
    bindingId,
    requestAmps: state.mode === "automatic" ? (tick?.requestAmps ?? null) : null,
    targetSocPercent: state.targetSocPercent ?? 80,
    limits: rows.map(row => ({ ...row, amps: row.amps === null ? null : Math.floor(row.amps) })),
    history: [...context.history],
    forecast: state.mode === "automatic" ? context.forecast : null,
  };
}

function currentRows(context: ViewContext): ChargeLimitView[] {
  const rows: ChargeLimitView[] = (context.tick?.rows ?? CONTROL_IDS.map(id => ({ id, amps: null, fault: null }))).map(
    row => ({ ...row })
  );
  if (!context.tick) {
    const ceiling = chargeReading("fast_dc_limit_max_a");
    const rider = rows.find(row => row.id === "riderCeiling")!;
    rider.amps =
      ceiling.value === null ? null : (context.options.automatic().state().riderCeilingAmps ?? ceiling.value);
    rider.fault = ceiling.fault;
  }
  const reportedLow = chargeReading("batt_temp_lo_vcu");
  const reportedHigh = chargeReading("batt_temp_hi_vcu");
  const temperatureFault = inputFault(reportedLow, reportedHigh);
  const allowance = temperatureFault === null ? uncappedChargeCeiling(reportedLow.value, reportedHigh.value) : null;
  rows.push({
    id: "bikeTemperature",
    amps: allowance,
    fault: temperatureFault ?? (allowance === null ? "batt_temp_lo_vcu, batt_temp_hi_vcu" : null),
  });
  const cell = chargeReading("cell_max_mv");
  rows.push({
    id: "nearlyFull",
    amps:
      context.parameters && cell.value !== null && reportedLow.value !== null
        ? bikeVoltageTaperAmperes(
            { highestCellMillivolts: cell.value, reportedColdestCelsius: reportedLow.value },
            context.parameters
          )
        : null,
    fault: inputFault(cell, reportedLow),
  });
  const ceiling = chargeReading("fast_dc_limit_max_a");
  rows.push({ id: "bikeCeiling", amps: ceiling.value, fault: ceiling.fault });
  const delivered = chargeReading("pack_a");
  const requested = chargeReading("fast_dc_target_a");
  rows.push({
    id: "station",
    amps:
      delivered.value !== null &&
      requested.value !== null &&
      delivered.value >= 0 &&
      requested.value - delivered.value > 3
        ? delivered.value
        : null,
    fault: null,
  });
  return ROW_IDS.map(id => rows.find(row => row.id === id) ?? { id, amps: null, fault: null });
}

function bindingLimit(tick: ChargeTick | null, rows: ChargeLimitView[], automatic = true): ChargeLimitId {
  rows = automatic
    ? rows
    : rows.filter(row => ["riderCeiling", "bikeTemperature", "nearlyFull", "bikeCeiling", "station"].includes(row.id));
  if (rows.find(row => row.id === "station")?.amps !== null) return "station";
  if (tick && rows.find(row => row.id === tick.bindingId)?.fault) return tick.bindingId;
  const applicable = rows.flatMap(row => (row.amps === null || row.fault ? [] : [{ id: row.id, amps: row.amps }]));
  if (!applicable.length) return tick?.bindingId ?? "riderCeiling";
  const minimum = composeLimits(applicable);
  const controlled = applicable.find(limit => limit.id === tick?.bindingId);
  if (controlled?.amps === minimum.amps) {
    // A rider ceiling equal to the bike's maximum adds no restriction of its own.
    return controlled.id === "riderCeiling" &&
      applicable.find(limit => limit.id === "bikeCeiling")?.amps === controlled.amps
      ? "bikeCeiling"
      : controlled.id;
  }
  return minimum.bindingId;
}

async function refreshForecast(context: ViewContext, tick: ChargeTick, generation: number): Promise<void> {
  const rows = await context.options.parameters();
  if (generation !== context.generation || context.options.automatic().lastTick() !== tick) return;
  context.parameters = bikeVoltageParameters(rows);
  const historyPoint = context.history.at(-1);
  const automatic = context.options.automatic().state().mode === "automatic";
  if (historyPoint) {
    historyPoint.limitId = bindingLimit(tick, currentRows(context), automatic);
  }
  if (!tick.forecastInput || !automatic) return;
  const startedAtMs = monotonicNow();
  const samples: ForecastSample[] = [];
  for (const sample of forecastCharge(tick.forecastInput)) {
    if (generation !== context.generation || context.options.automatic().lastTick() !== tick) return;
    samples.push(sample);
    if (samples.length % 10 === 0) {
      await yieldToBus();
    }
  }
  if (generation !== context.generation || context.options.automatic().lastTick() !== tick) return;
  const bindingId = bindingLimit(tick, currentRows(context));
  context.forecast = {
    points: samples.map(sample => ({ socPercent: sample.soc, amps: sample.amps, limitId: sample.limitId })),
    minutesToTarget: forecastMinutesToTarget(samples, tick.forecastInput.targetSocPercent, bindingId),
  };
  if (!context.loggedDuration) {
    console.log(`charge-view: forecast ${samples.length} points in ${Math.round(since(startedAtMs))} ms`);
    context.loggedDuration = true;
  }
}

const CONTROL_IDS = ["riderCeiling", "tooHot", "heat", "plating", "fuse", "temperatureHold"] as const;
const ROW_IDS = [
  "plating",
  "heat",
  "tooHot",
  "temperatureHold",
  "fuse",
  "bikeTemperature",
  "nearlyFull",
  "bikeCeiling",
  "station",
  "riderCeiling",
] as const;
