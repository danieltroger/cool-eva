import assert from "node:assert/strict";
import { uncappedChargeCeiling } from "../public/lib/charge-curve.js";

for (const [coldestCelsius, hottestCelsius, expectedAmperes] of [
  [28, 28, 106],
  [25, 33, 82 + 2 / 3],
  [55, 55, 20],
  [25, 58, 14],
  [65, 65, 0],
] as const) {
  assert.ok(
    Math.abs((uncappedChargeCeiling(coldestCelsius, hottestCelsius) ?? NaN) - expectedAmperes) < 1e-9,
    `Uncapped allowance at ${coldestCelsius}/${hottestCelsius} °C must be ${expectedAmperes} A.`
  );
}
console.log("✓ Uncapped two-temperature allowances: 106 / 82.7 / 20 / 14 / 0 A");
