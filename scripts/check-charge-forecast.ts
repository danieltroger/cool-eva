import assert from "node:assert/strict";
import {
  forecastCharge,
  forecastMinutesToTarget,
  type ForecastInput,
  type ForecastSample,
} from "../src/charge/forecast.ts";
import { coolantInletFromHeatSink } from "../src/charge/limits/pack-model.ts";
import { emptyFuseHistory } from "../src/charge/limits/fuse.ts";
import { TAPER_KNEE_SOC } from "../src/charge/soc.ts";
import { CLAMP_FLOOR_C, LIMP_MODE_TEMP_C } from "../src/can/decode-bms.ts";
import { AUTO_TICK_MS } from "../src/charge/auto-curve.ts";

function checkChargeForecast(): void {
  // These references assume delivery of the requested current; a cold pack's
  // voltage taper can bind below the knee and make the forecast optimistic.
  for (const [name, hottest, coldest, outside, expected, tolerance, bindingIds] of [
    ["mild", 30, 28, 20, 32.5, 1, ["plating", "bikeCeiling", "fuse", "plating", "heat"]],
    ["hot", 45, 42, 32, 41.1, 0.2, ["heat"]],
    ["cold", 17, 15, 10, 36.4, 1, ["plating"]],
  ] as const) {
    const input = startAt(hottest, coldest, outside);
    const samples = [...forecastCharge(input)];
    const minutes = forecastMinutesToTarget(samples, 80, null);
    assert.ok(
      minutes !== null && Math.abs(minutes - expected) <= tolerance,
      `${name}: ${minutes} min, expected ${expected} ± ${tolerance}`
    );
    const fineSamples = [...forecastCharge(input, 0.1)];
    const fineMinutes = forecastMinutesToTarget(fineSamples, 80, null);
    assert.ok(
      minutes !== null && fineMinutes !== null && Math.abs(minutes - fineMinutes) <= 0.25,
      `${name}: half-minute ${minutes}, tenth-minute ${fineMinutes}`
    );
    if (name === "hot") {
      assert.deepEqual(bindingSequence(samples), bindingSequence(fineSamples), "hot: binding sequence differs by step");
    }
    assert.ok(
      samples.every(sample => sample.soc <= TAPER_KNEE_SOC),
      `${name}: forecast crosses taper knee`
    );
    assert.equal(samples.at(-1)?.soc, TAPER_KNEE_SOC);
    const pastKnee = [...forecastCharge({ ...input, targetSocPercent: 90 })];
    assert.ok(
      pastKnee.every(sample => sample.soc <= TAPER_KNEE_SOC),
      `${name}: 90% target extends forecast`
    );
    assert.equal(forecastMinutesToTarget(pastKnee, 90, null), null);
    assert.equal(forecastMinutesToTarget(samples, 80, "nearlyFull"), null);
    const lowerStop = [...forecastCharge({ ...input, bikeSocLimitPercent: 70 })];
    assert.equal(lowerStop.at(-1)?.soc, 70);
    assert.equal(forecastMinutesToTarget(lowerStop, 80, null), null);
    assert.deepEqual(bindingSequence(samples), bindingIds, `${name}: binding sequence`);
    console.log(`PASS ${name} forecast: ${minutes?.toFixed(3)} min; 0.1-min ${fineMinutes?.toFixed(3)} min`);
  }
  const mild = startAt(30, 28, 20);
  for (const [input, expected, bindingId] of [
    [{ ...mild, bikeCeilingAmps: 80 }, 34.139, "bikeCeiling"],
    [{ ...mild, riderCeilingAmps: 60 }, 44.8, "riderCeiling"],
    [{ ...startAt(36, 33, 25), socPercent: 20, coolantInletCelsius: 34 }, 27.851, "bikeCeiling"],
    [startAt(17, 15, 10), 36.396, "plating"],
    [{ ...startAt(17, 15, 10), reportedTemperatureClamp: null }, 42.217, "plating"],
  ] as const) {
    const samples = [...forecastCharge(input, 0.1)];
    assert.equal(samples[0].limitId, bindingId, "scenario binding limit");
    const minutes = forecastMinutesToTarget(samples, 80, null);
    assert.ok(
      minutes !== null && Math.abs(minutes - expected) <= 0.01,
      `scenario minutes: ${minutes}, expected ${expected} ± 0.01`
    );
  }
  const stopped = [...forecastCharge({ ...startAt(59, 55, 25), coolantInletCelsius: 40 })];
  assert.ok(stopped.length === 1 && forecastMinutesToTarget(stopped, 80, null) === null, "zero-current stop");
  for (const riderCeilingAmps of [1, 1e-20]) {
    const bounded = [...forecastCharge({ ...mild, riderCeilingAmps }).take(482)];
    assert.ok(bounded.length <= 481 && forecastMinutesToTarget(bounded, 80, null) === null, "forecast step horizon");
  }
  const released = forecastCharge({
    ...startAt(55, 52, 30),
    reportedTemperatureClamp: { ceilingCelsius: CLAMP_FLOOR_C, releaseCelsius: 55 },
  }).next().value;
  assert.equal(released?.limitId, "bikeTemperature", "supplied clamp release");
}

function bindingSequence(samples: readonly ForecastSample[]): ForecastSample["limitId"][] {
  return samples
    .filter((sample, index) => index === 0 || sample.limitId !== samples[index - 1].limitId)
    .map(sample => sample.limitId);
}

function startAt(hottestCelsius: number, coldestCelsius: number, ambientCelsius: number): ForecastInput {
  return {
    lookAheadSeconds: AUTO_TICK_MS / 1000,
    socPercent: 10,
    hottestCelsius,
    coldestCelsius,
    coolantInletCelsius: coolantInletFromHeatSink(hottestCelsius, ambientCelsius, true),
    outsideCelsius: ambientCelsius + 5.7,
    reportedTemperatureClamp: { ceilingCelsius: CLAMP_FLOOR_C, releaseCelsius: LIMP_MODE_TEMP_C },
    targetSocPercent: 80,
    bikeSocLimitPercent: 0,
    bikeCeilingAmps: 100,
    riderCeilingAmps: 100,
    fuseHistory: emptyFuseHistory(),
  };
}

checkChargeForecast();
