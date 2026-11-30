import { ageMs, latestValue } from "../can/signals.ts";
import { SIGNALS } from "../can/registry.ts";
import { heatLimitAmperes } from "./limits/heat.ts";
import { platingLimitAmperes } from "./limits/plating.ts";
import { tooHot, type ChargeLimitId, type LimitValue } from "./limits/compose.ts";
import { isPlausible } from "../../public/lib/bounds.js";

export function readChargeLimits(
  ceiling: number,
  riderCeilingAmps: number,
  hold: { amps: number | null; fault: string | null },
  fuse: { amps: number; fault: string | null },
  options: { coolantProbesEnabled?: boolean; radiatorFanEnabled?: boolean }
): { limits: LimitValue[]; faults: string[] } {
  const limits: LimitValue[] = [{ id: "riderCeiling", amps: Math.min(ceiling, riderCeilingAmps) }];
  const faults: string[] = [];
  const hottest = chargeReading("batt_temp_hi");
  const coldest = chargeReading("batt_temp_lo");
  const stateOfCharge = chargeReading("soc");
  const coolant =
    options.coolantProbesEnabled === true ? chargeReading("coolant_in", 15_000) : { value: null, fault: "coolant_in" };
  const fanDuty = chargeReading("fan_duty_pct", null);
  const fanDriver = chargeReading("fan_driver_enabled", null);
  const fanEnabled = options.radiatorFanEnabled === true;
  addLimit(limits, faults, "tooHot", hottest.value === null ? null : tooHot(hottest.value), hottest.fault);
  addLimit(
    limits,
    faults,
    "heat",
    hottest.value === null ||
      stateOfCharge.value === null ||
      coolant.value === null ||
      (fanEnabled && inputFault(fanDuty, fanDriver) !== null)
      ? null
      : heatLimitAmperes({
          hottestCelsius: hottest.value,
          stateOfChargePercent: stateOfCharge.value,
          targetStateOfChargePercent: 80,
          coolantInletCelsius: coolant.value,
          fanOn: fanEnabled && fanDriver.value === 1 && (fanDuty.value ?? 0) > 0,
        }),
    inputFault(hottest, stateOfCharge, coolant) ?? (fanEnabled ? inputFault(fanDuty, fanDriver) : null)
  );
  addLimit(
    limits,
    faults,
    "plating",
    coldest.value === null || stateOfCharge.value === null
      ? null
      : platingLimitAmperes(coldest.value, stateOfCharge.value),
    inputFault(coldest, stateOfCharge)
  );
  addLimit(limits, faults, "fuse", fuse.amps, fuse.fault);
  addLimit(limits, faults, "temperatureHold", hold.amps, hold.fault);
  return { limits, faults };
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
  id: ChargeLimitId,
  amps: number | null,
  fault: string | null
): void {
  if (fault !== null) {
    faults.push(`${id}: ${fault}`);
    return;
  }
  if (amps !== null) {
    limits.push({ id, amps });
  }
}
