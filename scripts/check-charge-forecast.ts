import assert from "node:assert/strict";
import { forecastCharge, forecastMinutesToTarget, type ForecastInput } from "../src/charge/forecast.ts";
import { coolantInletFromHeatSink } from "../src/charge/limits/pack-model.ts";
import { emptyFuseHistory } from "../src/charge/limits/fuse.ts";
import { TAPER_KNEE_SOC } from "../src/charge/soc.ts";

function checkChargeForecast(): void {
  // These references assume delivery of the requested current; a cold pack's
  // voltage taper can bind below the knee and make the forecast optimistic.
  for (const [name, hottest, coldest, outside, expected, tolerance] of [
    ["mild", 30, 28, 20, 32.8, 1],
    ["hot", 45, 42, 32, 41.1, 0.2],
    ["cold", 17, 15, 10, 36.4, 1],
  ] as const) {
    const input = startAt(hottest, coldest, outside);
    const samples = [...forecastCharge(input)];
    const minutes = forecastMinutesToTarget(samples, 80, null);
    assert.ok(
      minutes !== null && Math.abs(minutes - expected) <= tolerance,
      `${name}: ${minutes} min, expected ${expected} ± ${tolerance}`
    );
    const fineMinutes = forecastMinutesToTarget([...forecastCharge(input, 0.1)], 80, null);
    assert.ok(
      minutes !== null && fineMinutes !== null && Math.abs(minutes - fineMinutes) <= 0.25,
      `${name}: half-minute ${minutes}, tenth-minute ${fineMinutes}`
    );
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
    console.log(`PASS ${name} forecast: ${minutes?.toFixed(3)} min; 0.1-min ${fineMinutes?.toFixed(3)} min`);
  }
}

function startAt(hottestCelsius: number, coldestCelsius: number, ambientCelsius: number): ForecastInput {
  return {
    socPercent: 10,
    hottestCelsius,
    coldestCelsius,
    coolantInletCelsius: coolantInletFromHeatSink(hottestCelsius, ambientCelsius, true),
    outsideCelsius: ambientCelsius + 5.7,
    reportedTemperatureClampCelsius: 28,
    targetSocPercent: 80,
    bikeSocLimitPercent: 0,
    bikeCeilingAmps: 100,
    riderCeilingAmps: 100,
    fuseHistory: emptyFuseHistory(),
  };
}

checkChargeForecast();
