import { ageMs, latestValue } from "../can/signals.ts";
import { SIGNALS } from "../can/registry.ts";
import { heatLimitAmperes } from "./limits/heat.ts";
import { platingLimitAmperes } from "./limits/plating.ts";
import { tooHot, type ChargeLimitId, type LimitValue } from "./limits/compose.ts";
import { isPlausible } from "../../public/lib/bounds.js";
import type { ChargeLimitView } from "../ws.ts";

export function readChargeLimits(
  ceiling: number,
  riderCeilingAmps: number,
  hold: { amps: number | null; fault: string | null },
  fuse: { amps: number },
  options: { coolantProbesEnabled?: boolean; radiatorFanEnabled?: boolean },
  targetSocPercent = 80
): { limits: LimitValue[]; faults: string[]; rows: ChargeLimitView[] } {
  const limits: LimitValue[] = [{ id: "riderCeiling", amps: Math.min(ceiling, riderCeilingAmps) }];
  const rows: ChargeLimitView[] = [{ ...limits[0], fault: null }];
  const faults: string[] = [];
  const hottest = chargeReading("batt_temp_hi");
  const coldest = chargeReading("batt_temp_lo");
  const stateOfCharge = chargeReading("soc");
  const coolant =
    options.coolantProbesEnabled === true ? chargeReading("coolant_in", 15_000) : { value: null, fault: "coolant_in" };
  const fanDuty = chargeReading("fan_duty_pct", null);
  const fanDriver = chargeReading("fan_driver_enabled", null);
  const fanEnabled = options.radiatorFanEnabled === true;
  addLimit(limits, faults, rows, "tooHot", hottest.value === null ? null : tooHot(hottest.value), hottest.fault);
  addLimit(
    limits,
    faults,
    rows,
    "heat",
    hottest.value === null ||
      stateOfCharge.value === null ||
      coolant.value === null ||
      (fanEnabled && inputFault(fanDuty, fanDriver) !== null)
      ? null
      : heatLimitAmperes({
          hottestCelsius: hottest.value,
          stateOfChargePercent: stateOfCharge.value,
          targetStateOfChargePercent: targetSocPercent,
          coolantInletCelsius: coolant.value,
          fanOn: fanEnabled && fanDriver.value === 1 && (fanDuty.value ?? 0) > 0,
        }),
    inputFault(hottest, stateOfCharge, coolant) ?? (fanEnabled ? inputFault(fanDuty, fanDriver) : null)
  );
  addLimit(
    limits,
    faults,
    rows,
    "plating",
    coldest.value === null || stateOfCharge.value === null
      ? null
      : platingLimitAmperes(coldest.value, stateOfCharge.value),
    inputFault(coldest, stateOfCharge)
  );
  addLimit(limits, faults, rows, "fuse", fuse.amps, null);
  addLimit(limits, faults, rows, "temperatureHold", hold.amps, hold.fault);
  return { limits, faults, rows };
}

export function chargeReading(key: string, maximumAgeMs: number | null = 5_000): ChargeReading {
  const value = latestValue(key);
  const age = ageMs(key);
  const definition = definitions.get(key);
  if (
    value === null ||
    !isPlausible(key, value, definition?.unit ?? "", definition?.group ?? "") ||
    (maximumAgeMs !== null && (age === null || age > maximumAgeMs))
  ) {
    return { value: null, fault: key };
  }
  return { value, fault: null };
}

export function inputFault(...readings: ChargeReading[]): string | null {
  return readings.flatMap(reading => (reading.fault === null ? [] : [reading.fault])).join(", ") || null;
}

export type ChargeReading = { value: number; fault: null } | { value: null; fault: string };
const definitions = new Map(SIGNALS.map(definition => [definition.key, definition]));

function addLimit(
  limits: LimitValue[],
  faults: string[],
  rows: ChargeLimitView[],
  id: ChargeLimitId,
  amps: number | null,
  fault: string | null
): void {
  rows.push({ id, amps: fault === null ? amps : null, fault });
  if (fault !== null) {
    faults.push(`${id}: ${fault}`);
    return;
  }
  if (amps !== null) {
    limits.push({ id, amps });
  }
}
