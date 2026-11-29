export function composeLimits(limits: readonly LimitValue[]): { amps: number; bindingId: ChargeLimitId } {
  const binding = limits.reduce((lowest, limit) => (limit.amps < lowest.amps ? limit : lowest));
  return { amps: binding.amps, bindingId: binding.id };
}

export function tooHot(hottestCelsius: number): number | null {
  return hottestCelsius >= 65 ? 0 : null;
}

export type LimitValue = { id: ChargeLimitId; amps: number };
export type ChargeLimitId =
  | "plating"
  | "heat"
  | "tooHot"
  | "temperatureHold"
  | "fuse"
  | "riderCeiling"
  | "bikeCeiling"
  | "station"
  | "bikeTemperature"
  | "nearlyFull";
