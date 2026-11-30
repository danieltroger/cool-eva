// The taper is observed on the bike; its inputs and replay are in docs/charge-bike-limits.md.
export function bikeVoltageTaperAmperes(input: BikeVoltageTaperInput, parameters: BikeVoltageParameters): number {
  const referenceMillivolts = interpolate(input.reportedColdestCelsius, VOLTAGE_REFERENCES);
  const targetMillivolts = (referenceMillivolts * parameters.targetMillivolts) / 4150;
  const headroomMillivolts = targetMillivolts + parameters.overshootMillivolts - input.highestCellMillivolts;
  const multiplier = interpolate(headroomMillivolts, HEADROOM_MULTIPLIERS);
  const coldFactor = interpolate(input.reportedColdestCelsius, COLD_FACTORS_PER_MILLE);
  const gain = (coldFactor * parameters.currentGain) / 1000;
  return Math.max(0, Math.min(255, (headroomMillivolts * multiplier * gain) / 10000));
}

export interface BikeVoltageTaperInput {
  highestCellMillivolts: number;
  reportedColdestCelsius: number;
}

export interface BikeVoltageParameters {
  targetMillivolts: number;
  overshootMillivolts: number;
  currentGain: number;
}

function interpolate(value: number, points: readonly (readonly [number, number])[]): number {
  if (value <= points[0][0]) {
    return points[0][1];
  }
  for (let index = 1; index < points.length; index++) {
    const [upperCoordinate, upperValue] = points[index];
    if (value <= upperCoordinate) {
      const [lowerCoordinate, lowerValue] = points[index - 1];
      return lowerValue + ((value - lowerCoordinate) * (upperValue - lowerValue)) / (upperCoordinate - lowerCoordinate);
    }
  }
  return points[points.length - 1][1];
}

const VOLTAGE_REFERENCES = [
  [-30, 3600],
  [-15, 4000],
  [10, 4150],
  [60, 4150],
] as const;
const HEADROOM_MULTIPLIERS = [
  [0, 10],
  [15, 12],
  [30, 25],
  [60, 30],
] as const;
const COLD_FACTORS_PER_MILLE = [
  [0, 100],
  [10, 300],
  [15, 550],
  [20, 800],
  [25, 1000],
] as const;
