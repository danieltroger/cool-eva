import assert from "node:assert/strict";
import { AUTO_TICK_MS } from "../src/charge/auto-curve.ts";
import {
  appendFuseSample,
  emptyFuseHistory,
  fuseContinuousAmperes,
  fuseLimitAmperes,
  nominalColdMeltingAmperes,
  seededFuseHistory,
  type FuseTemperature,
  type FuseLimitInput,
} from "../src/charge/limits/fuse.ts";

// Digitized nominal 100FE long-time curve, Eaton Technical Data 720024, page 8.
const curvePoints = [
  [30.0, 203.059],
  [36.67, 197.835],
  [41.133, 195.085],
  [51.591, 189.733],
  [57.87, 186.786],
  [72.571, 181.662],
  [81.417, 179.153],
  [99.645, 174.528],
  [116.957, 170.618],
  [131.214, 167.968],
  [164.547, 162.79],
  [184.605, 160.541],
  [231.501, 156.138],
  [259.721, 153.967],
  [272.724, 152.907],
  [326.842, 150.006],
  [366.684, 147.934],
  [453.437, 144.62],
  [461.447, 144.367],
  [517.698, 142.623],
  [651.488, 139.672],
  [730.771, 137.985],
  [756.679, 137.502],
  [923.022, 135.366],
  [1035.349, 133.965],
  [1262.72, 131.884],
  [1307.487, 131.653],
  [1466.873, 130.506],
  [1852.436, 128.479],
  [2078.251, 127.371],
  [2114.576, 127.149],
  [2624.513, 125.601],
  [2954.232, 124.955],
  [3541.11, 123.65],
  [3730.742, 123.433],
  [4200.212, 122.798],
  [5304.224, 121.516],
  [5971.698, 120.891],
  [7541.34, 120.048],
  [8488.763, 119.628],
  [10000.0, 119.221],
] as const;
assert.ok(
  curvePoints.every(([seconds, amperes]) => Math.abs(nominalColdMeltingAmperes(seconds) / amperes - 1) < 0.01),
  "Modelled cold melting current must stay within 1% of the published points."
);
const temperatures = [20, 45].map(temperatureAt);
assert.deepEqual(
  temperatures.map(temperature => Math.round(fuseContinuousAmperes(temperature))),
  [85, 74],
  "Continuous model values precede the owner's floor."
);
assert.deepEqual(
  temperatures.map(temperature => Math.round(controlFuseLimit({ history: emptyFuseHistory(), temperature }))),
  [132, 115],
  "A fresh fuse retains its calibrated decision-period peaks."
);
const fresh = { history: emptyFuseHistory(), temperature: temperatures[0] };
assert.ok(
  controlFuseLimit(fresh) > fuseLimitAmperes({ ...fresh, lookAheadSeconds: (2 * AUTO_TICK_MS) / 1000 }),
  "A longer look-ahead allows less current from a rested fuse."
);
const missing: FuseTemperature = { hottestPackCelsius: null, outsideCelsius: null };
const hot: FuseTemperature = { hottestPackCelsius: 101, outsideCelsius: 25.7 };
const spent = appendFuseSample(emptyFuseHistory(), { amperes: 150, seconds: 3600 });
assert.deepEqual(
  [
    controlFuseLimit({ history: emptyFuseHistory(), temperature: missing }),
    controlFuseLimit({ history: emptyFuseHistory(), temperature: hot }),
    controlFuseLimit({ history: spent, temperature: temperatures[0] }),
  ],
  [75, 75, 75],
  "The owner's 75 A floor includes missing temperature, derating and retained heat."
);
const unusableValues = [NaN, Infinity, -Infinity, -51, 151, 200, Number.MAX_VALUE];
const unusableAllowances = unusableValues.flatMap(value => [
  controlFuseLimit({ history: emptyFuseHistory(), temperature: { ...temperatures[0], hottestPackCelsius: value } }),
  controlFuseLimit({ history: emptyFuseHistory(), temperature: { ...temperatures[0], outsideCelsius: value } }),
]);
for (const value of [NaN, Infinity, -Infinity, -1]) {
  unusableAllowances.push(controlFuseLimit({ history: { elementHeat: [value, 0, 0] }, temperature: temperatures[0] }));
  for (const sample of [
    { amperes: value, seconds: 10 },
    { amperes: 85, seconds: value },
  ]) {
    const history = appendFuseSample(seededFuseHistory(temperatures[0]), sample);
    const resumed = appendFuseSample(history, { amperes: 85, seconds: 10 });
    unusableAllowances.push(controlFuseLimit({ history: resumed, temperature: temperatures[0] }));
  }
}
unusableAllowances.push(
  ...[NaN, Infinity, -Infinity, -1, 0].map(lookAheadSeconds => fuseLimitAmperes({ ...fresh, lookAheadSeconds }))
);
assert.deepEqual(
  unusableAllowances,
  unusableAllowances.map(() => 75),
  "Unusable numeric inputs keep the 75 A floor."
);
assert.deepEqual(
  [missing, { ...missing, hottestPackCelsius: NaN }, temperatureAt(101)].map(
    temperature =>
      Math.round(controlFuseLimit({ history: seededFuseHistory(temperature), temperature: temperatures[0] }) * 10) / 10
  ),
  [85, 85, 85],
  "Without a usable temperature, restarting retains the 20 °C continuous-load seed."
);
let pausedHistory = emptyFuseHistory();
for (let seconds = 0; seconds < 1800; seconds += 10) {
  pausedHistory = appendFuseSample(pausedHistory, { amperes: 85, seconds: 10 });
}
pausedHistory = appendFuseSample(pausedHistory, { amperes: 0, seconds: 60 });
assert.deepEqual(
  [
    { history: pausedHistory, temperature: temperatureAt(25) },
    { history: emptyFuseHistory(), temperature: temperatureAt(0) },
    { history: seededFuseHistory(temperatures[0]), temperature: temperatureAt(25) },
  ].map(input => Math.round(controlFuseLimit(input) * 10) / 10),
  [100.4, 131.8, 79.0],
  "Retained heat, pause cooling, recovery and capped cold-weather credit stay calibrated."
);
console.log("✓ 100FE curve fit, allowances, retained heat, restart seed and the 75 A floor");

function temperatureAt(celsius: number): FuseTemperature {
  return { hottestPackCelsius: celsius, outsideCelsius: celsius + 5.7 };
}

function controlFuseLimit(input: Omit<FuseLimitInput, "lookAheadSeconds">): number {
  return fuseLimitAmperes({ ...input, lookAheadSeconds: AUTO_TICK_MS / 1000 });
}
