export function composeLimits(limits: readonly LimitValue[]): { amps: number; bindingId: ChargeLimitId } {
  const binding = limits
    .map(limit => (Number.isFinite(limit.amps) ? limit : { ...limit, amps: 0 }))
    .reduce((lowest, limit) => (limit.amps < lowest.amps ? limit : lowest));
  return { amps: binding.amps, bindingId: binding.id };
}

export function tooHot(hottestCelsius: number): number | null {
  if (!Number.isFinite(hottestCelsius)) {
    return 0;
  }
  return hottestCelsius >= TOO_HOT_CELSIUS ? 0 : null;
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

const TOO_HOT_CELSIUS = 65;
