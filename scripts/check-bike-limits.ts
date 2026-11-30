import assert from "node:assert/strict";
import { uncappedChargeCeiling } from "../public/lib/charge-curve.js";
import { bikeVoltageTaperAmperes } from "../src/charge/limits/bike.ts";
import { loadDcChargeFixtures } from "./dc-charge-fixtures.ts";

for (const [coldestCelsius, hottestCelsius, expectedAmperes] of [
  [28, 28, 106],
  [25, 33, 82 + 2 / 3],
  [55, 55, 20],
  [25, 58, 14],
  [65, 65, 0],
  [5, 33, 41],
] as const) {
  assert.ok(
    Math.abs((uncappedChargeCeiling(coldestCelsius, hottestCelsius) ?? NaN) - expectedAmperes) < 1e-9,
    `Uncapped allowance at ${coldestCelsius}/${hottestCelsius} °C must be ${expectedAmperes} A.`
  );
}
console.log("✓ Uncapped two-temperature allowances: 106 / 82.7 / 20 / 14 / 0 A");

const taperParameters = { targetMillivolts: 4250, overshootMillivolts: 15, currentGain: 225 };
for (const [coldestCelsius, cellMillivolts, expectedAmperes] of [
  [28, 4270, 0],
  [28, 4255, 2.55],
  [0, 4100, 6.989909638554233],
  [12.5, 4200, 18.646875],
  [20, 4235, 13.5],
] as const) {
  const taperAmperes = bikeVoltageTaperAmperes(
    { highestCellMillivolts: cellMillivolts, reportedColdestCelsius: coldestCelsius },
    taperParameters
  );
  assert.ok(Math.abs(taperAmperes - expectedAmperes) < 1e-9, `Taper at ${coldestCelsius} °C/${cellMillivolts} mV.`);
}

const voltageErrors: number[] = [];
let replayedSessions = 0;
for (const session of await loadDcChargeFixtures()) {
  // The historical parameter discrepancy is documented in docs/charge-bike-limits.md.
  if (session.date === "2026-09-12" || session.parameters === null) continue;
  const previousCount = voltageErrors.length;
  for (const sample of session.samples) {
    if (
      sample.soc === null ||
      sample.soc <= 80 ||
      sample.pack_a === null ||
      sample.pack_a <= 3 ||
      sample.pack_a > 100 ||
      sample.segmentElapsedMs < 30_000 ||
      sample.segmentRemainingMs < 20_000 ||
      sample.currentGapMs === null ||
      sample.currentGapMs > 120_000 ||
      sample.fast_dc_target_a === null ||
      sample.fast_dc_target_a <= 1 ||
      sample.cell_max_mv === null ||
      sample.batt_temp_lo_vcu === null ||
      sample.batt_temp_hi_vcu === null ||
      sample.fast_dc_limit_a === null ||
      sample.fast_dc_limit_max_a === null ||
      sample.dc_charge_limit_selected_a === null
    ) {
      continue;
    }
    const temperatureAllowance = uncappedChargeCeiling(sample.batt_temp_lo_vcu, sample.batt_temp_hi_vcu);
    if (temperatureAllowance === null) continue;
    const otherAllowance = Math.min(
      temperatureAllowance,
      sample.fast_dc_limit_a,
      sample.fast_dc_limit_max_a,
      sample.dc_charge_limit_selected_a
    );
    const taperAmperes = bikeVoltageTaperAmperes(
      { highestCellMillivolts: sample.cell_max_mv, reportedColdestCelsius: sample.batt_temp_lo_vcu },
      session.parameters
    );
    if (taperAmperes > otherAllowance) continue;
    voltageErrors.push(Math.abs(taperAmperes - sample.fast_dc_target_a));
  }
  if (voltageErrors.length > previousCount) {
    replayedSessions++;
  }
}
const meanAbsoluteError = voltageErrors.reduce((total, error) => total + error, 0) / voltageErrors.length;
assert.ok(meanAbsoluteError <= 0.5, `Measured-cell taper request MAE ${meanAbsoluteError} A must be ≤ 0.5 A.`);
console.log(
  `✓ Measured-cell taper: ${voltageErrors.length} voltage-bound samples in ${replayedSessions} sessions, request MAE ${meanAbsoluteError.toFixed(3)} A ≤ 0.5 A`
);
