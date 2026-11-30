import {
  heatSinkFromCoolantInlet,
  holdingCurrentAmperes,
  recoveryCurrentAmperes,
  heatProfileRates,
  PACK_CAPACITY_AMPERE_HOURS,
} from "./pack-model.ts";

export function heatLimitAmperes(input: HeatLimitInput): number {
  if (
    ![
      input.hottestCelsius,
      input.stateOfChargePercent,
      input.targetStateOfChargePercent,
      input.coolantInletCelsius,
    ].every(Number.isFinite)
  ) {
    return 0;
  }
  if (input.hottestCelsius >= TEMPERATURE_LIMIT_CELSIUS) {
    return Math.min(
      SEARCH_BOUND_AMPERES,
      recoveryCurrentAmperes(input.hottestCelsius, TEMPERATURE_LIMIT_CELSIUS, input.coolantInletCelsius)
    );
  }
  const sink = heatSinkFromCoolantInlet(input.hottestCelsius, input.coolantInletCelsius, input.fanOn);
  const holding = holdingCurrentAmperes(TEMPERATURE_LIMIT_CELSIUS, sink, input.fanOn);
  const remainingAmpereHours =
    ((input.targetStateOfChargePercent - input.stateOfChargePercent) / 100) * PACK_CAPACITY_AMPERE_HOURS;
  if (remainingAmpereHours <= 0 || holding <= 0) {
    return Math.min(SEARCH_BOUND_AMPERES, Math.max(0, holding));
  }
  const projection = { hottestCelsius: input.hottestCelsius, remainingAmpereHours, sink, holding, fanOn: input.fanOn };
  if (projectPeak(SEARCH_BOUND_AMPERES, projection) <= PROJECTION_LIMIT_CELSIUS) {
    return SEARCH_BOUND_AMPERES;
  }
  let allowed = holding;
  let refused = SEARCH_BOUND_AMPERES;
  for (let iteration = 0; iteration < 23; iteration += 1) {
    const candidate = (allowed + refused) / 2;
    if (projectPeak(candidate, projection) <= PROJECTION_LIMIT_CELSIUS) {
      allowed = candidate;
    } else {
      refused = candidate;
    }
  }
  return allowed;
}

// Shoot a decreasing-current trajectory in charge coordinates. RK4 keeps the
// projected peak consistent with the temperature-dependent resistance.
function projectPeak(initialCurrent: number, projection: HeatProjection): number {
  const steps = Math.max(40, Math.ceil(projection.remainingAmpereHours / 0.65));
  const stepAmpereHours = projection.remainingAmpereHours / steps;
  let temperature = projection.hottestCelsius;
  let current = initialCurrent;
  let peak = temperature;
  for (let step = 0; step < steps; step += 1) {
    const first = chargeRates(current, temperature, projection);
    const second = chargeRates(
      Math.max(projection.holding, current + (first.currentPerAmpereHour * stepAmpereHours) / 2),
      temperature + (first.temperaturePerAmpereHour * stepAmpereHours) / 2,
      projection
    );
    const third = chargeRates(
      Math.max(projection.holding, current + (second.currentPerAmpereHour * stepAmpereHours) / 2),
      temperature + (second.temperaturePerAmpereHour * stepAmpereHours) / 2,
      projection
    );
    const fourth = chargeRates(
      Math.max(projection.holding, current + third.currentPerAmpereHour * stepAmpereHours),
      temperature + third.temperaturePerAmpereHour * stepAmpereHours,
      projection
    );
    temperature +=
      (stepAmpereHours / 6) *
      (first.temperaturePerAmpereHour +
        2 * second.temperaturePerAmpereHour +
        2 * third.temperaturePerAmpereHour +
        fourth.temperaturePerAmpereHour);
    current = Math.max(
      projection.holding,
      current +
        (stepAmpereHours / 6) *
          (first.currentPerAmpereHour +
            2 * second.currentPerAmpereHour +
            2 * third.currentPerAmpereHour +
            fourth.currentPerAmpereHour)
    );
    peak = Math.max(peak, temperature);
    if (peak > PROJECTION_LIMIT_CELSIUS) {
      return peak;
    }
  }
  return peak;
}

function chargeRates(
  current: number,
  temperature: number,
  projection: HeatProjection
): { temperaturePerAmpereHour: number; currentPerAmpereHour: number } {
  const rates = heatProfileRates(current, temperature, projection.sink, projection.fanOn);
  return {
    temperaturePerAmpereHour: (rates.temperaturePerMinute * 60) / current,
    currentPerAmpereHour: rates.currentFractionPerMinute * 60,
  };
}

export type HeatLimitInput = {
  hottestCelsius: number;
  stateOfChargePercent: number;
  targetStateOfChargePercent: number;
  coolantInletCelsius: number;
  fanOn: boolean;
};
type HeatProjection = {
  hottestCelsius: number;
  remainingAmpereHours: number;
  sink: number;
  holding: number;
  fanOn: boolean;
};
const SEARCH_BOUND_AMPERES = 400;
const TEMPERATURE_LIMIT_CELSIUS = 58;
const PROJECTION_MARGIN_CELSIUS = 0.01;
const PROJECTION_LIMIT_CELSIUS = TEMPERATURE_LIMIT_CELSIUS - PROJECTION_MARGIN_CELSIUS;
