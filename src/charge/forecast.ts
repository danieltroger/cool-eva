import { uncappedChargeCeiling } from "../../public/lib/charge-curve.js";
import { TAPER_KNEE_SOC } from "./soc.ts";
import { composeLimits, tooHot, type ChargeLimitId, type LimitValue } from "./limits/compose.ts";
import { appendFuseSample, fuseLimitAmperes, type FuseHistory } from "./limits/fuse.ts";
import { heatLimitAmperes } from "./limits/heat.ts";
import { platingLimitAmperes } from "./limits/plating.ts";
import {
  coolantInletAtMinutes,
  PACK_CAPACITY_AMPERE_HOURS,
  temperatureDerivativeCelsiusPerMinute,
} from "./limits/pack-model.ts";

export function* forecastCharge(
  input: ForecastInput,
  stepMinutes: 0.1 | 0.5 = 0.5
): Generator<ForecastSample, void, undefined> {
  const settings = { ...input };
  const clamp = settings.reportedTemperatureClamp && { ...settings.reportedTemperatureClamp };
  const endSoc = Math.min(TAPER_KNEE_SOC, settings.bikeSocLimitPercent || TAPER_KNEE_SOC);
  const maximumSteps = FORECAST_HORIZON_MINUTES / stepMinutes;
  const start = {
    hottestCelsius: settings.hottestCelsius,
    coolantInletCelsius: settings.coolantInletCelsius,
    ambientCelsius: settings.outsideCelsius - STOPPED_OUTSIDE_OFFSET_CELSIUS,
    fanOn: true,
  };
  let history: FuseHistory = { elementHeat: [...settings.fuseHistory.elementHeat] };
  let soc = settings.socPercent;
  let hottest = settings.hottestCelsius;
  let coldest = Math.min(settings.coldestCelsius, hottest);
  let minutes = 0;
  for (let step = 0; step <= maximumSteps && soc <= endSoc; step += 1) {
    const coolant = coolantInletAtMinutes(start, hottest, minutes, true);
    const clampCelsius = clamp && hottest < clamp.releaseCelsius ? clamp.ceilingCelsius : Infinity;
    const limits: LimitValue[] = [
      { id: "plating", amps: platingLimitAmperes(coldest, soc) },
      {
        id: "heat",
        amps: heatLimitAmperes({
          hottestCelsius: hottest,
          stateOfChargePercent: soc,
          targetStateOfChargePercent: settings.targetSocPercent,
          coolantInletCelsius: coolant,
          fanOn: true,
        }),
      },
      {
        id: "fuse",
        amps: fuseLimitAmperes({
          history,
          temperature: { hottestPackCelsius: hottest, outsideCelsius: settings.outsideCelsius },
          lookAheadSeconds: settings.lookAheadSeconds,
        }),
      },
      { id: "bikeCeiling", amps: settings.bikeCeilingAmps },
      { id: "riderCeiling", amps: settings.riderCeilingAmps },
      {
        id: "bikeTemperature",
        amps: uncappedChargeCeiling(Math.min(coldest, clampCelsius), Math.min(hottest, clampCelsius)) ?? 0,
      },
    ];
    const stop = tooHot(hottest);
    if (stop !== null) {
      limits.unshift({ id: "tooHot", amps: stop });
    }
    const { amps, bindingId } = composeLimits(limits);
    yield { soc, amps, limitId: bindingId };
    if (soc === endSoc || amps <= 0 || step === maximumSteps) {
      return;
    }
    // The heat policy changes at the target; holding the approach current past
    // that point can spuriously release the temperature clamp.
    const nextSoc = Math.min(
      endSoc,
      soc < settings.targetSocPercent ? settings.targetSocPercent : endSoc,
      soc + (amps * stepMinutes * 100) / (60 * PACK_CAPACITY_AMPERE_HOURS)
    );
    const durationMinutes = ((nextSoc - soc) * 60 * PACK_CAPACITY_AMPERE_HOURS) / (100 * amps);
    const rise = temperatureDerivativeCelsiusPerMinute(amps, hottest, coolant) * durationMinutes;
    hottest += rise;
    coldest = Math.min(hottest, coldest + COLDEST_RISE_RATIO * rise);
    history = appendFuseSample(history, { amperes: amps, seconds: durationMinutes * 60 });
    soc = nextSoc;
    minutes += durationMinutes;
  }
}

export function forecastMinutesToTarget(
  samples: readonly ForecastSample[],
  targetSocPercent: number,
  liveBindingId: ChargeLimitId | null
): number | null {
  if (liveBindingId === "nearlyFull") {
    return null;
  }
  let minutes = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    if (sample.soc >= targetSocPercent) {
      return minutes;
    }
    const next = samples[index + 1];
    if (!next) {
      return null;
    }
    minutes +=
      ((Math.min(targetSocPercent, next.soc) - sample.soc) * 60 * PACK_CAPACITY_AMPERE_HOURS) / (100 * sample.amps);
  }
  return null;
}

export type ForecastInput = {
  lookAheadSeconds: number;
  socPercent: number;
  hottestCelsius: number;
  coldestCelsius: number;
  coolantInletCelsius: number;
  outsideCelsius: number;
  reportedTemperatureClamp: { ceilingCelsius: number; releaseCelsius: number } | null;
  targetSocPercent: number;
  bikeSocLimitPercent: number;
  bikeCeilingAmps: number;
  riderCeilingAmps: number;
  fuseHistory: FuseHistory;
};
export type ForecastSample = { soc: number; amps: number; limitId: ChargeLimitId };

const COLDEST_RISE_RATIO = 0.39 / 0.55;
const STOPPED_OUTSIDE_OFFSET_CELSIUS = 5.7;
const FORECAST_HORIZON_MINUTES = 240;
