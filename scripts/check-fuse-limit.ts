import assert from "node:assert/strict";
import {
  appendFuseSample,
  emptyFuseHistory,
  fuseContinuousAmperes,
  fuseLimitAmperes,
  nominalColdMeltingAmperes,
  type FuseTemperature,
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
const temperatures: FuseTemperature[] = [20, 45].map(celsius => ({
  hottestPackCelsius: celsius,
  outsideCelsius: celsius + 5.7,
  outsideSource: "bike-stopped",
}));
assert.deepEqual(
  temperatures.map(temperature => Math.round(fuseContinuousAmperes(temperature))),
  [85, 74],
  "Continuous model values precede the owner's floor."
);
assert.deepEqual(
  temperatures.map(temperature => Math.round(fuseLimitAmperes({ history: emptyFuseHistory(), temperature }))),
  [107, 94],
  "A fresh fuse retains its calibrated five-minute peaks."
);
const missing: FuseTemperature = { hottestPackCelsius: null, outsideCelsius: null, outsideSource: "bike-stopped" };
const hot: FuseTemperature = { hottestPackCelsius: 100, outsideCelsius: 25.7, outsideSource: "bike-stopped" };
const spent = appendFuseSample(emptyFuseHistory(), { amperes: 150, seconds: 3600 });
assert.deepEqual(
  [
    fuseLimitAmperes({ history: emptyFuseHistory(), temperature: missing }),
    fuseLimitAmperes({ history: emptyFuseHistory(), temperature: hot }),
    fuseLimitAmperes({ history: spent, temperature: temperatures[0] }),
  ],
  [75, 75, 75],
  "The owner's 75 A floor includes missing temperature, derating and retained heat."
);
console.log("✓ 100FE curve fit, continuous/fresh allowances and the 75 A floor");
