import assert from "node:assert/strict";
import { loadDcChargeFixtures, type DcChargeThermalBlock } from "./dc-charge-fixtures.ts";
import { platingLimitAmperes } from "../src/charge/limits/plating.ts";
import { heatLimitAmperes } from "../src/charge/limits/heat.ts";
import { composeLimits, tooHot, type LimitValue } from "../src/charge/limits/compose.ts";
import {
  resistanceRatio,
  temperatureDerivativeCelsiusPerMinute,
  coolantInletFromHeatSink,
  coolantInletAtMinutes,
} from "../src/charge/limits/pack-model.ts";

async function checkChargeLimits(): Promise<void> {
  checkFiniteInputs();
  await checkThermalReplay();
  for (const [temperature, charge, expected] of [
    [17, 20, 71.68],
    [30, 40, 87.04],
    [47, 20, 133.12],
    [0, 60, 35.03667937251125],
    [-15, 95, 10.028082788198379],
    [-16, 50, 0],
    [40, 85, 51.2],
  ]) {
    near(platingLimitAmperes(temperature, charge), expected, `plating ${temperature} °C / ${charge}%`);
  }
  for (const [temperature, charge, target, coolant, fanOn, expected] of [
    [17, 10, 80, 10, true, 139.66007405489572],
    [45, 10, 80, 35, true, 79.87532800592086],
    [55, 40, 80, 35, true, 65.29150457991105],
    [25, 79.9, 80, 20, true, 400],
    [55, 80, 80, 35, true, 48.825950985027234],
    [55, 85, 80, 35, true, 48.825950985027234],
    [58.2, 40, 80, 10, true, 65.32891659520618],
    [45, 10, 80, 35, false, 70.47894649327782],
  ] as const) {
    near(
      heatLimitAmperes({
        hottestCelsius: temperature,
        stateOfChargePercent: charge,
        targetStateOfChargePercent: target,
        coolantInletCelsius: coolant,
        fanOn,
      }),
      expected,
      `heat ${temperature} °C / ${charge}%`
    );
  }
  near(resistanceRatio(17), 2.662401202654942, "cold resistance");
  near(temperatureDerivativeCelsiusPerMinute(70, 45, 34.6), 0.46258461221199465, "recorded-current heating");
  near(coolantInletFromHeatSink(45, 22.3, true), 30.59951573849879, "coolant equilibrium");
  near(
    coolantInletAtMinutes(
      { hottestCelsius: 40, coolantInletCelsius: 34.6, ambientCelsius: 22.3, fanOn: true },
      45,
      12,
      true
    ),
    32.74372733846948,
    "coolant relaxation"
  );
  assert.equal(tooHot(64.99), null);
  assert.equal(tooHot(65), 0);
  checkMonotonicity();
  checkMinimum();
  console.log("PASS battery limits: 21 reference values, finite-input fallbacks, monotonicity and named minimum");
}

function checkFiniteInputs(): void {
  const input = {
    hottestCelsius: 45,
    stateOfChargePercent: 40,
    targetStateOfChargePercent: 80,
    coolantInletCelsius: 35,
    fanOn: true,
  };
  for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    for (const key of [
      "stateOfChargePercent",
      "targetStateOfChargePercent",
      "hottestCelsius",
      "coolantInletCelsius",
    ] as const) {
      assert.equal(heatLimitAmperes({ ...input, [key]: invalid }), 0, `non-finite heat input ${key}`);
    }
    assert.equal(platingLimitAmperes(invalid, 40), 0, "non-finite plating temperature");
    assert.equal(platingLimitAmperes(30, invalid), 0, "non-finite plating SOC");
    assert.equal(tooHot(invalid), 0, "non-finite stop temperature");
    for (const position of [0, 1, 2]) {
      const limits: LimitValue[] = [
        { id: "fuse", amps: 75 },
        { id: "riderCeiling", amps: 100 },
      ];
      limits.splice(position, 0, { id: "heat", amps: invalid });
      assert.deepEqual(composeLimits(limits), { amps: 0, bindingId: "heat" }, `non-finite allowance at ${position}`);
    }
  }
}

async function checkThermalReplay(): Promise<void> {
  const sessions = await loadDcChargeFixtures();
  const errors: number[] = [];
  let blocks = 0;
  for (const session of sessions) {
    let hottest = Number.NaN;
    for (const block of session.thermalBlocks) {
      hottest = replayThermalBlock(block, hottest, session.outsideCelsius);
      blocks += 1;
    }
    // A gap has no observed current to integrate: only continuous visits give
    // a whole-visit endpoint error. Every available block is still replayed.
    if (session.thermalBlocks.length === 1) {
      const observed = session.thermalBlocks[0].samples.at(-1)?.batt_temp_hi ?? Number.NaN;
      errors.push(Math.abs(hottest - observed));
    }
  }
  const meanAbsoluteError = errors.reduce((sum, error) => sum + error, 0) / errors.length;
  assert.ok(meanAbsoluteError <= 1.5, `thermal hottest end MAE ${meanAbsoluteError} exceeds 1.5 °C`);
  console.log(
    `PASS thermal replay: ${sessions.length} sessions, ${blocks} blocks; ${errors.length} continuous visits, hottest end MAE ${meanAbsoluteError.toFixed(3)} °C`
  );
}

function replayThermalBlock(block: DcChargeThermalBlock, previousHottest: number, outsideCelsius: number): number {
  let hottest = block.initial.batt_temp_hi ?? previousHottest;
  const start = {
    hottestCelsius: hottest,
    coolantInletCelsius: block.initial.coolant_in ?? Number.NaN,
    ambientCelsius: outsideCelsius,
    fanOn: true,
  };
  const beginningMs = block.samples[0].atMs;
  for (let index = 0; index < block.samples.length - 1; index += 1) {
    const sample = block.samples[index];
    const elapsedMinutes = (sample.atMs - beginningMs) / 60000;
    const durationMinutes = (block.samples[index + 1].atMs - sample.atMs) / 60000;
    const coolant = coolantInletAtMinutes(start, hottest, elapsedMinutes, true);
    hottest +=
      temperatureDerivativeCelsiusPerMinute(sample.rmsCurrentAmps ?? Number.NaN, hottest, coolant) * durationMinutes;
  }
  return hottest;
}

function checkMonotonicity(): void {
  for (let charge = 0; charge <= 100; charge += 2.5) {
    let previous = -1;
    for (let temperature = -25; temperature <= 70; temperature += 0.5) {
      const allowed = platingLimitAmperes(temperature, charge);
      assert.ok(allowed >= previous - 1e-10, `cooler permits more plating current at ${temperature} °C / ${charge}%`);
      previous = allowed;
    }
  }
  for (const fanOn of [true, false]) {
    for (const charge of [10, 40, 50, 55, 60, 65, 70]) {
      let previous = 400;
      for (let temperature = 20; temperature <= 62; temperature += 1) {
        const input = {
          hottestCelsius: temperature,
          stateOfChargePercent: charge,
          targetStateOfChargePercent: 80,
          coolantInletCelsius: temperature - 6,
          fanOn,
        };
        const allowed = heatLimitAmperes(input);
        const moreRemaining = heatLimitAmperes({ ...input, stateOfChargePercent: charge - 2 });
        assert.ok(
          moreRemaining <= allowed + 1e-6,
          `more remaining charge permits more heat current at ${temperature} °C / ${charge}%`
        );
        assert.ok(
          allowed >= 0 && allowed <= previous + 1e-6,
          `hotter permits more heat current with inlet tracking pack minus 6 °C at ${temperature} °C / ${charge}%`
        );
        previous = allowed;
      }
    }
  }
}

function checkMinimum(): void {
  for (const temperature of [17, 30, 47, 58, 65, 70]) {
    for (const charge of [0, 40, 70, 95, 100]) {
      for (const fuse of [30, 75, 110]) {
        const limits: LimitValue[] = [
          { id: "plating", amps: platingLimitAmperes(temperature - 2, charge) },
          {
            id: "heat",
            amps: heatLimitAmperes({
              hottestCelsius: temperature,
              stateOfChargePercent: charge,
              targetStateOfChargePercent: 80,
              coolantInletCelsius: temperature - 10,
              fanOn: true,
            }),
          },
          { id: "fuse", amps: fuse },
          { id: "riderCeiling", amps: 100 },
        ];
        const stop = tooHot(temperature);
        if (stop !== null) {
          limits.push({ id: "tooHot", amps: stop });
        }
        const result = composeLimits(limits);
        assert.equal(result.amps, Math.min(...limits.map(limit => limit.amps)));
        assert.equal(result.bindingId, limits.find(limit => limit.amps === result.amps)!.id);
      }
    }
  }
}

function near(actual: number, expected: number, description: string): void {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${description}: ${actual} instead of ${expected}`);
}

await checkChargeLimits();
