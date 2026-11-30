import { interpolateTable, PACK_CAPACITY_AMPERE_HOURS } from "./pack-model.ts";

// The coldest reading and SOC set the anode's estimated charging margin.
// This engineering onset table and its 0.8 margin are described in docs/charge-limits.md.
export function platingLimitAmperes(coldestCelsius: number, stateOfChargePercent: number): number {
  if (![coldestCelsius, stateOfChargePercent].every(Number.isFinite)) {
    return 0;
  }
  if (coldestCelsius < MINIMUM_CHARGE_CELSIUS) {
    return 0;
  }
  const onsetByCharge = ONSET_C_RATE.map(row =>
    interpolateTable(TEMPERATURES, row, Math.max(MINIMUM_TABLE_CELSIUS, coldestCelsius))
  );
  const onset = interpolateTable(STATE_OF_CHARGE, onsetByCharge, stateOfChargePercent);
  const coldDivisor =
    coldestCelsius >= MINIMUM_TABLE_CELSIUS
      ? 1
      : COLD_ONSET_DIVISOR ** ((MINIMUM_TABLE_CELSIUS - coldestCelsius) / COLD_ONSET_STEP_KELVIN);
  return ((PLATING_MARGIN_FACTOR * onset) / coldDivisor) * PACK_CAPACITY_AMPERE_HOURS;
}

const MINIMUM_CHARGE_CELSIUS = -15;
const MINIMUM_TABLE_CELSIUS = 17;
const PLATING_MARGIN_FACTOR = 0.8;
const COLD_ONSET_DIVISOR = 1.25;
const COLD_ONSET_STEP_KELVIN = 10;
const TEMPERATURES = [MINIMUM_TABLE_CELSIUS, 30, 40, 47];
const STATE_OF_CHARGE = [20, 40, 60, 75, 85, 95];
const ONSET_C_RATE = [
  [1.4, 1.9, 2.3, 2.6],
  [1.2, 1.7, 2.0, 2.3],
  [1.0, 1.4, 1.7, 1.9],
  [0.8, 1.1, 1.4, 1.6],
  [0.6, 0.8, 1.0, 1.2],
  [0.4, 0.55, 0.7, 0.8],
];
