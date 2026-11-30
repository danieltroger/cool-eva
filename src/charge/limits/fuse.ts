// Engineering model fitted to Eaton's 100FE curve; assumptions: docs/charge-fuse.md.
export function fuseLimitAmperes(input: FuseLimitInput): number {
  return Math.max(MINIMUM_ALLOWANCE_AMPERES, modeledFuseLimitAmperes(input));
}

function modeledFuseLimitAmperes(input: FuseLimitInput): number {
  if (!isUsableHistory(input.history) || !isNonnegativeFinite(input.lookAheadSeconds) || input.lookAheadSeconds === 0) {
    return 0;
  }
  const continuousAmperes = fuseContinuousAmperes(input.temperature);
  if (continuousAmperes === 0) {
    return 0;
  }
  const heatBudget = TOTAL_THERMAL_GAIN * (continuousAmperes / RATED_AMPERES) ** POWER_EXPONENT;
  const presentHeat = totalHeat(input.history);
  const temperatureFactor = fuseTemperatureFactor(input.temperature);
  const meltingGuard = (0.9 * temperatureFactor) ** POWER_EXPONENT;
  if (presentHeat >= meltingGuard) {
    return 0;
  }
  // A warmer ambient can lower the budget below retained heat; recover without a one-tick cut.
  const peakHeatBudget = Math.min(meltingGuard, Math.max(heatBudget, presentHeat));
  const retainedHeat = heatAfterSeconds(input.history, 0, input.lookAheadSeconds);
  const response = coldHeatGain(input.lookAheadSeconds);
  if (retainedHeat >= heatBudget) {
    return 0;
  }
  let allowedAmperes = RATED_AMPERES * ((heatBudget - retainedHeat) / response) ** (1 / POWER_EXPONENT);
  // Unequal thermal modes can peak before the end of the proposed interval.
  if (peakElementHeat(input.history, allowedAmperes, input.lookAheadSeconds) > peakHeatBudget * (1 + 1e-12)) {
    let refusedAmperes = allowedAmperes;
    allowedAmperes = 0;
    for (let iteration = 0; iteration < 45; iteration += 1) {
      const candidateAmperes = (allowedAmperes + refusedAmperes) / 2;
      if (peakElementHeat(input.history, candidateAmperes, input.lookAheadSeconds) <= peakHeatBudget) {
        allowedAmperes = candidateAmperes;
      } else {
        refusedAmperes = candidateAmperes;
      }
    }
  }
  return allowedAmperes;
}

export function emptyFuseHistory(): FuseHistory {
  return { elementHeat: [0, 0, 0] };
}

// A restart retains a continuous-load equilibrium rather than granting fresh peaks.
export function seededFuseHistory(temperature: FuseTemperature): FuseHistory {
  const continuousAmperes = fuseContinuousAmperes(temperature) || RATED_AMPERES * (1 - MARGIN_FRACTION);
  const powerFraction = (continuousAmperes / RATED_AMPERES) ** POWER_EXPONENT;
  return {
    elementHeat: THERMAL_GAINS.map(gain => gain * powerFraction) as [number, number, number],
  };
}

export function appendFuseSample(history: FuseHistory, sample: FuseSample): FuseHistory {
  if (!isUsableHistory(history) || ![sample.amperes, sample.seconds].every(isNonnegativeFinite)) {
    // Unknown heating keeps subsequent allowances at the floor, even after valid samples resume.
    return { elementHeat: [NaN, NaN, NaN] };
  }
  const powerFraction = (sample.amperes / RATED_AMPERES) ** POWER_EXPONENT;
  const elementHeat = history.elementHeat.map((heat, index) => {
    const absorbed = -Math.expm1(-sample.seconds / TIME_CONSTANTS_SECONDS[index]);
    return heat * (1 - absorbed) + THERMAL_GAINS[index] * powerFraction * absorbed;
  }) as [number, number, number];
  return {
    elementHeat,
  };
}

function estimateFuseAmbientCelsius(temperature: FuseTemperature): number | null {
  if (![temperature.hottestPackCelsius, temperature.outsideCelsius].every(isUsableTemperature)) {
    return null;
  }
  const readings: number[] = [];
  if (temperature.hottestPackCelsius !== null) {
    readings.push(temperature.hottestPackCelsius);
  }
  if (temperature.outsideCelsius !== null) {
    readings.push(temperature.outsideCelsius - 5.7);
  }
  return readings.length === 0 ? null : Math.max(...readings);
}

export function fuseContinuousAmperes(temperature: FuseTemperature): number {
  return RATED_AMPERES * (1 - MARGIN_FRACTION) * fuseTemperatureFactor(temperature);
}

function fuseTemperatureFactor(temperature: FuseTemperature): number {
  const ambientCelsius = estimateFuseAmbientCelsius(temperature);
  if (ambientCelsius === null || ambientCelsius > 100) {
    return 0;
  }
  return Math.min(1, 1 - 0.005 * (ambientCelsius - 20));
}

export function nominalColdMeltingAmperes(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds < 30 || seconds > 10000) {
    throw new RangeError("Cold curve fit is supported from 30 to 10000 seconds");
  }
  return RATED_AMPERES / coldHeatGain(seconds) ** (1 / POWER_EXPONENT);
}

function peakElementHeat(history: FuseHistory, amperes: number, seconds: number): number {
  const powerFraction = (amperes / RATED_AMPERES) ** POWER_EXPONENT;
  const derivatives = THERMAL_GAINS.map(
    (gain, index) => (gain * powerFraction - history.elementHeat[index]) / TIME_CONSTANTS_SECONDS[index]
  );
  const fastRate = 1 / TIME_CONSTANTS_SECONDS[0] - 1 / TIME_CONSTANTS_SECONDS[2];
  const middleRate = 1 / TIME_CONSTANTS_SECONDS[1] - 1 / TIME_CONSTANTS_SECONDS[2];
  const boundaries = [0, seconds];
  // After dividing by the slowest exponential, the derivative has at most one turning point.
  const ratio = -(middleRate * derivatives[1]) / (fastRate * derivatives[0]);
  if (ratio > 0 && Number.isFinite(ratio)) {
    const turningSeconds = -Math.log(ratio) / (fastRate - middleRate);
    if (turningSeconds > 0 && turningSeconds < seconds) {
      boundaries.splice(1, 0, turningSeconds);
    }
  }
  let peak = Math.max(totalHeat(history), heatAfterSeconds(history, amperes, seconds));
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    let leftSeconds = boundaries[index];
    let rightSeconds = boundaries[index + 1];
    const leftDerivative = scaledHeatDerivative(derivatives, leftSeconds, fastRate, middleRate);
    const rightDerivative = scaledHeatDerivative(derivatives, rightSeconds, fastRate, middleRate);
    peak = Math.max(peak, heatAfterSeconds(history, amperes, leftSeconds));
    if (leftDerivative * rightDerivative >= 0) {
      continue;
    }
    for (let iteration = 0; iteration < 50; iteration += 1) {
      const middleSeconds = (leftSeconds + rightSeconds) / 2;
      const derivative = scaledHeatDerivative(derivatives, middleSeconds, fastRate, middleRate);
      if (derivative * leftDerivative > 0) {
        leftSeconds = middleSeconds;
      } else {
        rightSeconds = middleSeconds;
      }
    }
    peak = Math.max(peak, heatAfterSeconds(history, amperes, (leftSeconds + rightSeconds) / 2));
  }
  return peak;
}

function scaledHeatDerivative(
  derivatives: readonly number[],
  seconds: number,
  fastRate: number,
  middleRate: number
): number {
  return (
    derivatives[0] * Math.exp(-fastRate * seconds) + derivatives[1] * Math.exp(-middleRate * seconds) + derivatives[2]
  );
}

function heatAfterSeconds(history: FuseHistory, amperes: number, seconds: number): number {
  const powerFraction = (amperes / RATED_AMPERES) ** POWER_EXPONENT;
  return THERMAL_GAINS.reduce((total, gain, index) => {
    const absorbed = -Math.expm1(-seconds / TIME_CONSTANTS_SECONDS[index]);
    return total + history.elementHeat[index] * (1 - absorbed) + gain * powerFraction * absorbed;
  }, 0);
}

function coldHeatGain(seconds: number): number {
  return THERMAL_GAINS.reduce(
    (total, gain, index) => total + gain * -Math.expm1(-seconds / TIME_CONSTANTS_SECONDS[index]),
    0
  );
}

function totalHeat(history: FuseHistory): number {
  return history.elementHeat[0] + history.elementHeat[1] + history.elementHeat[2];
}

function isUsableHistory(history: FuseHistory): boolean {
  return history.elementHeat.length === 3 && history.elementHeat.every(isNonnegativeFinite);
}

function isNonnegativeFinite(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function isUsableTemperature(value: number | null): boolean {
  return value === null || (Number.isFinite(value) && value >= -50);
}

const MINIMUM_ALLOWANCE_AMPERES = 75;
const MARGIN_FRACTION = 0.15;
const RATED_AMPERES = 100;
const POWER_EXPONENT = 2.3;
const TIME_CONSTANTS_SECONDS = [12.982276654336903, 204.6826882694955, 1972.4782200440243] as const;
const THERMAL_GAINS = [0.1775600987403086, 0.22540545852236898, 0.2579208195641799] as const;
const TOTAL_THERMAL_GAIN = THERMAL_GAINS[0] + THERMAL_GAINS[1] + THERMAL_GAINS[2];

export type FuseHistory = {
  elementHeat: readonly [number, number, number];
};
export type FuseSample = { amperes: number; seconds: number };
export type FuseTemperature = {
  hottestPackCelsius: number | null;
  outsideCelsius: number | null;
};
export type FuseLimitInput = {
  history: FuseHistory;
  temperature: FuseTemperature;
  lookAheadSeconds: number;
};
