import { interpolateTable, PACK_CAPACITY_AMPERE_HOURS } from "./pack-model.ts";

// The coldest reading and SOC set the anode's estimated charging margin.
// This engineering onset table and its 0.8 margin are described in docs/charge-limits.md.
export function platingLimitAmperes(coldestCelsius: number, stateOfChargePercent: number): number {
  if (coldestCelsius < -15) {
    return 0;
  }
  const onsetByCharge = ONSET_C_RATE.map(row => interpolateTable(TEMPERATURES, row, Math.max(17, coldestCelsius)));
  const onset = interpolateTable(STATE_OF_CHARGE, onsetByCharge, stateOfChargePercent);
  const coldDivisor = coldestCelsius >= 17 ? 1 : 1.25 ** ((17 - coldestCelsius) / 10);
  return ((0.8 * onset) / coldDivisor) * PACK_CAPACITY_AMPERE_HOURS;
}

const TEMPERATURES = [17, 30, 40, 47];
const STATE_OF_CHARGE = [20, 40, 60, 75, 85, 95];
const ONSET_C_RATE = [
  [1.4, 1.9, 2.3, 2.6],
  [1.2, 1.7, 2.0, 2.3],
  [1.0, 1.4, 1.7, 1.9],
  [0.8, 1.1, 1.4, 1.6],
  [0.6, 0.8, 1.0, 1.2],
  [0.4, 0.55, 0.7, 0.8],
];
