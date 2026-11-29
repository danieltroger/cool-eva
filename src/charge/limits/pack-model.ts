export function temperatureDerivativeCelsiusPerMinute(
  currentAmperes: number,
  packCelsius: number,
  coolantInletCelsius: number
): number {
  return (
    HEATING_PER_MINUTE * currentAmperes ** 2 * resistanceRatio(packCelsius) -
    PACK_COOLING_PER_MINUTE * (packCelsius - coolantInletCelsius)
  );
}

export function resistanceRatio(packCelsius: number): number {
  return resistanceWithSlope(packCelsius).milliohms / resistanceWithSlope(47).milliohms;
}

export function coolantInletFromHeatSink(packCelsius: number, sinkCelsius: number, fanOn: boolean): number {
  return (
    sinkCelsius + (PACK_CONDUCTANCE / (PACK_CONDUCTANCE + radiatorConductance(fanOn))) * (packCelsius - sinkCelsius)
  );
}

export function heatSinkFromCoolantInlet(packCelsius: number, coolantInletCelsius: number, fanOn: boolean): number {
  const radiator = radiatorConductance(fanOn);
  return packCelsius - ((packCelsius - coolantInletCelsius) * (PACK_CONDUCTANCE + radiator)) / radiator;
}

// The initial departure from equilibrium includes retained loop heat. This
// empirical decay is not a measurement of the liquid's heat capacity.
export function coolantInletAtMinutes(
  start: ThermalStart,
  packCelsius: number,
  minutes: number,
  fanOn: boolean
): number {
  const initialEquilibrium = coolantInletFromHeatSink(start.hottestCelsius, start.ambientCelsius, start.fanOn);
  return (
    coolantInletFromHeatSink(packCelsius, start.ambientCelsius, fanOn) +
    (start.coolantInletCelsius - initialEquilibrium) * Math.exp(-minutes / 12)
  );
}

export function holdingCurrentAmperes(limitCelsius: number, sinkCelsius: number, fanOn: boolean): number {
  const coolant = coolantInletFromHeatSink(limitCelsius, sinkCelsius, fanOn);
  return Math.sqrt(
    Math.max(0, PACK_COOLING_PER_MINUTE * (limitCelsius - coolant)) /
      (HEATING_PER_MINUTE * resistanceRatio(limitCelsius))
  );
}

export function recoveryCurrentAmperes(
  hottestCelsius: number,
  limitCelsius: number,
  coolantInletCelsius: number
): number {
  const cooling = PACK_COOLING_PER_MINUTE * (hottestCelsius - coolantInletCelsius);
  return Math.sqrt(
    Math.max(0, cooling - (hottestCelsius - limitCelsius) / 2) / (HEATING_PER_MINUTE * resistanceRatio(hottestCelsius))
  );
}

export function heatProfileRates(
  currentAmperes: number,
  temperatureCelsius: number,
  sinkCelsius: number,
  fanOn: boolean
): {
  temperaturePerMinute: number;
  currentFractionPerMinute: number;
} {
  const radiator = radiatorConductance(fanOn);
  const cooling = (PACK_COOLING_PER_MINUTE * radiator) / (PACK_CONDUCTANCE + radiator);
  const resistance = resistanceWithSlope(temperatureCelsius);
  return {
    temperaturePerMinute: temperatureDerivativeCelsiusPerMinute(
      currentAmperes,
      temperatureCelsius,
      coolantInletFromHeatSink(temperatureCelsius, sinkCelsius, fanOn)
    ),
    currentFractionPerMinute:
      -cooling * (1 - (resistance.slopePerCelsius / resistance.milliohms) * (temperatureCelsius - sinkCelsius)),
  };
}

export function interpolateTable(axis: readonly number[], values: readonly number[], position: number): number {
  if (position <= axis[0]) {
    return values[0];
  }
  if (position >= axis[axis.length - 1]) {
    return values[values.length - 1];
  }
  let index = 0;
  while (position > axis[index + 1]) {
    index += 1;
  }
  const fraction = (position - axis[index]) / (axis[index + 1] - axis[index]);
  return values[index] + fraction * (values[index + 1] - values[index]);
}

function resistanceWithSlope(temperatureCelsius: number): { milliohms: number; slopePerCelsius: number } {
  if (temperatureCelsius <= 22 || temperatureCelsius >= 52.5) {
    const activated = 11 * Math.exp(6430 * (1 / (temperatureCelsius + 273.15) - 1 / 325.65));
    return { milliohms: 50 + activated, slopePerCelsius: (-activated * 6430) / (temperatureCelsius + 273.15) ** 2 };
  }
  let index = 0;
  while (temperatureCelsius > RESISTANCE_POINTS[index + 1][0]) {
    index += 1;
  }
  const [leftTemperature, leftResistance] = RESISTANCE_POINTS[index];
  const [rightTemperature, rightResistance] = RESISTANCE_POINTS[index + 1];
  const slopePerCelsius = (rightResistance - leftResistance) / (rightTemperature - leftTemperature);
  return { milliohms: leftResistance + slopePerCelsius * (temperatureCelsius - leftTemperature), slopePerCelsius };
}

function radiatorConductance(fanOn: boolean): number {
  return fanOn ? 26.2 : 6;
}

export type ThermalStart = {
  hottestCelsius: number;
  coolantInletCelsius: number;
  ambientCelsius: number;
  fanOn: boolean;
};
export const PACK_CAPACITY_AMPERE_HOURS = 64;
export const COLDEST_RISE_RATIO = 0.39 / 0.55;
const PACK_CONDUCTANCE = 15.1;
const PACK_COOLING_PER_MINUTE = (PACK_CONDUCTANCE * 60) / 82000;
const HEATING_PER_MINUTE = 1.14e-4;
const RESISTANCE_POINTS = [
  [22, 135],
  [27.5, 115],
  [32.5, 95],
  [37.5, 81],
  [42.5, 70],
  [47.5, 64.5],
  [52.5, 61],
] as const;
