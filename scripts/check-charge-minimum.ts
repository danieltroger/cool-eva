import assert from "node:assert/strict";
import { mock } from "node:test";
import { ageMs, defineSignals, latestValue, onChange, record } from "../src/can/signals.ts";
import { SIGNALS } from "../src/can/registry.ts";
import {
  startChargeAutomatic,
  AUTO_TICK_MS,
  CHARGE_REQUEST_LIMIT_IDS,
  type ChargeAutomatic,
} from "../src/charge/auto.ts";
import { CHARGE_MANAGER_STATE_DC, type ChargeAutoInput } from "../src/charge/auto-curve.ts";
import { temperatureHold } from "../src/charge/limits/temperature-hold.ts";
import { heatLimitAmperes } from "../src/charge/limits/heat.ts";
import { platingLimitAmperes } from "../src/charge/limits/plating.ts";
import { tooHot } from "../src/charge/limits/compose.ts";
import { appendFuseSample, fuseLimitAmperes, seededFuseHistory } from "../src/charge/limits/fuse.ts";
import { chargeReading } from "../src/charge/readings.ts";
import type { TemperatureSample } from "../src/charge/rate.ts";
import type { SocSample } from "../src/charge/soc.ts";
import { loadDcChargeFixtures, type DcChargeSample } from "./dc-charge-fixtures.ts";

async function checkChargeMinimum(): Promise<void> {
  defineSignals(SIGNALS);
  Object.defineProperty(performance, "now", { configurable: true, value: () => nowMs });
  mock.timers.enable({ apis: ["setInterval"] });
  const originalWarn = console.warn;
  console.warn = (...messages: unknown[]) => warnings.push(messages.join(" "));
  try {
    await checkInputsAndModes();
    let replayCommands = 0;
    for (const session of await loadDcChargeFixtures()) {
      const first = session.samples[0];
      const hardware = { radiatorFanEnabled: session.samples.some(sample => sample.fan_duty_pct !== null) };
      const harness = await beginCase(first, hardware);
      const startedAtMs = nowMs;
      let nextTickAtMs = AUTO_TICK_MS;
      for (const sample of session.samples.slice(1)) {
        while (nextTickAtMs < sample.atMs) {
          await advance(startedAtMs + nextTickAtMs);
          nextTickAtMs += AUTO_TICK_MS;
        }
        const previousMs = nowMs;
        nowMs = startedAtMs + sample.atMs;
        await feed(sample);
        mock.timers.tick(nowMs - previousMs);
        await settle();
        if (nextTickAtMs === sample.atMs) {
          nextTickAtMs += AUTO_TICK_MS;
        }
      }
      while (nextTickAtMs <= session.durationMs) {
        await advance(startedAtMs + nextTickAtMs);
        nextTickAtMs += AUTO_TICK_MS;
      }
      assert.deepEqual(
        harness.commands.map(command => command.actual),
        harness.commands.map(command => command.expected),
        session.id
      );
      replayCommands += harness.commands.length;
      endCase(harness);
    }
    assert.ok(replayCommands > 0, "fixture must command currents");
    console.log(
      `PASS charge minimum: ${replayCommands} fixture commands, input faults, seed, hold, dial, manual write and off`
    );
  } finally {
    console.warn = originalWarn;
    mock.timers.reset();
    Reflect.deleteProperty(performance, "now");
  }
}

async function checkInputsAndModes(): Promise<void> {
  for (const [key, invalid, maximumAgeMs] of [
    ["batt_temp_hi", 91, 5_000],
    ["batt_temp_lo", -31, 5_000],
    ["soc", 101, 5_000],
    ["coolant_in", -242, 15_000],
    ["ambient_temp", 201, 5_000],
  ] as const) {
    const harness = await beginCase();
    record(key, invalid);
    assert.equal(chargeReading(key, maximumAgeMs).fault, key, `reject ${key}`);
    record(key, BASE[key]);
    nowMs += maximumAgeMs + 1;
    assert.equal(chargeReading(key, maximumAgeMs).fault, key, `stale ${key}`);
    endCase(harness);
  }
  let harness = await beginCase({ batt_temp_hi: 30, batt_temp_lo: 30, soc: 10, ambient_temp: 20 });
  await tick(harness);
  assert.equal(
    harness.commands[0]?.actual,
    Math.floor(
      fuseLimitAmperes({
        history: appendFuseSample(seededFuseHistory({ hottestPackCelsius: 30, outsideCelsius: 20 }), {
          amperes: 100,
          seconds: 60,
        }),
        temperature: { hottestPackCelsius: 30, outsideCelsius: 20 },
      })
    ),
    "mid-session restart seeds continuous heat"
  );
  assert.equal(harness.automatic.state().riderCeilingAmps, 100, "automatic echo leaves rider ceiling alone");
  endCase(harness);

  harness = await beginCase({ batt_temp_hi: 40, batt_temp_lo: 40, coolant_in: 20, ambient_temp: 80 });
  await tick(harness);
  assert.equal(harness.commands[0]?.actual, 75, "fuse allowance retains its 75 A floor");
  endCase(harness);

  harness = await beginCase({ coolant_in: -242, dc_charge_limit_selected_a: 40 });
  await tick(harness);
  assert.equal(harness.commands[0]?.actual, 1, "sentinel is a fault, not extra heat allowance");
  const faultWarnings = warnings.filter(message => message.includes("limit fallbacks heat: coolant_in")).length;
  assert.equal(faultWarnings, 1, "heat fallback names its input once");
  await tick(harness);
  assert.equal(
    warnings.filter(message => message.includes("limit fallbacks heat: coolant_in")).length,
    faultWarnings,
    "fault warning is once per state"
  );
  endCase(harness);

  for (const outsideCelsius of [201, 200]) {
    harness = await beginCase({ ambient_temp: outsideCelsius, dc_charge_limit_selected_a: 20 });
    await tick(harness);
    assert.equal(harness.commands.length, 0, "a fuse input fault cannot release a lower command");
    assert.ok(
      warnings.some(message => message.includes("fuse: ambient_temp")),
      "fuse fallback names its input"
    );
    endCase(harness);
  }

  for (const readings of [{ batt_temp_hi: 65 }, { batt_temp_lo: -16 }]) {
    harness = await beginCase(readings);
    await tick(harness);
    assert.equal(harness.commands[0]?.actual, 1, "physical zero becomes a usable 1 A command");
    if (readings.batt_temp_hi === 65) {
      assert.equal(
        CHARGE_REQUEST_LIMIT_IDS[latestValue("charge_request_limit")!],
        "tooHot",
        "tooHot wins the heat tie"
      );
    }
    endCase(harness);
  }
  harness = await beginCase({ batt_temp_hi: 45, batt_temp_lo: 45, coolant_in: 35 });
  harness.automatic.noteChargeCurrentOutgoing(90, "manual");
  record("dc_charge_limit_selected_a", 90);
  await settle();
  assert.equal(harness.automatic.state().riderCeilingAmps, 90, "manual write sets ceiling now");
  assert.equal(harness.commands.length, 0, "manual write waits for the regular tick");
  await tick(harness);
  assert.deepEqual(
    harness.commands.map(command => command.actual),
    [75],
    "next tick applies the minimum after a manual write"
  );
  await feed({ dc_charge_limit_selected_a: 100 });
  assert.equal(harness.automatic.state().riderCeilingAmps, 100, "dial sets ceiling");
  assert.equal(harness.commands.length, 2, "dial decides immediately");
  assert.equal(harness.commands[1].actual, harness.commands[1].expected, "dial commands the minimum and keeps running");
  harness.automatic.setMode("off");
  await settle();
  assert.equal(harness.commands.at(-1)?.actual, 100, "off writes rider ceiling once");
  const offCommands = harness.commands.length;
  harness.automatic.setMode("off");
  await tick(harness);
  await feed({ dc_charge_limit_selected_a: 85 });
  assert.equal(harness.commands.length, offCommands, "off sends nothing further, including the fuse");
  await feed({ charge_manager_state: 0 });
  assert.equal(harness.commands.length, offCommands, "unplug restores no higher current");
  await feed({ charge_manager_state: CHARGE_MANAGER_STATE_DC });
  assert.equal(harness.automatic.state().mode, "automatic", "off resets next charge");
  assert.equal(harness.automatic.state().riderCeilingAmps, 100, "rider ceiling resets next charge");
  await tick(harness);
  assert.equal(harness.commands.length, offCommands + 1, "next charge commands automatically");
  endCase(harness);

  harness = await beginCase({ coolant_in: -242, batt_temp_hi: 58 }, { customBmsConfigurationFlashed: false });
  await tick(harness);
  assert.equal(harness.commands[0]?.actual, 85, "stock gets only the original hold");
  endCase(harness);
  harness = await beginCase({ batt_temp_hi: 45, coolant_in: 35, fan_duty_pct: 0 });
  await tick(harness);
  assert.equal(
    harness.commands[0]?.actual,
    Math.floor(
      heatLimitAmperes({
        hottestCelsius: 45,
        stateOfChargePercent: 10,
        targetStateOfChargePercent: 80,
        coolantInletCelsius: 35,
        fanOn: false,
      })
    ),
    "heat uses the stopped fan"
  );
  endCase(harness);
}

async function beginCase(readings: Readings = {}, options = {}): Promise<Harness> {
  nowMs += 60_000;
  await feed({ charge_manager_state: 0 });
  await feed({ ...BASE, ...readings });
  let harness: Harness;
  const unsubscribe = onChange(changed => {
    if (changed.batt_temp_hi !== undefined && chargeReading("batt_temp_hi").fault === null) {
      harness.temperatures.push({ atMs: nowMs, celsius: changed.batt_temp_hi.value });
    }
    if (changed.soc !== undefined && chargeReading("soc").fault === null) {
      harness.soc.push({ atMs: nowMs, percent: changed.soc.value });
    }
    if (changed.charge_manager_state !== undefined) {
      harness.temperatures = [];
      harness.soc = [];
      harness.holdAmps = null;
      harness.lastCommandAtMs = null;
    }
    if (changed.dc_charge_limit_selected_a !== undefined) {
      harness.inForce = changed.dc_charge_limit_selected_a.value;
    }
  });
  const automatic = startChargeAutomatic(
    {
      commandChargeCurrent: async amps => {
        const expected = expectedCurrent(harness);
        harness.commands.push({ actual: amps, expected: expected.amps });
        harness.holdAmps = expected.holdAmps;
        harness.lastCommandAtMs = nowMs;
        harness.inForce = amps;
        harness.automatic.noteChargeCurrentOutgoing(amps, "automatic");
        record("dc_charge_limit_selected_a", amps);
        return { succeeded: true, message: "" };
      },
    },
    { customBmsConfigurationFlashed: true, coolantProbesEnabled: true, radiatorFanEnabled: true, ...options }
  );
  harness = {
    automatic,
    commands: [],
    temperatures: [],
    soc: [],
    holdAmps: null,
    lastCommandAtMs: null,
    inForce: chargeReading("dc_charge_limit_selected_a").value ?? latestValue("fast_dc_limit_max_a") ?? 1,
    unsubscribe,
    options: { customBmsConfigurationFlashed: true, coolantProbesEnabled: true, radiatorFanEnabled: true, ...options },
  };
  return harness;
}

function expectedCurrent(harness: Harness): { amps: number; holdAmps: number | null } {
  const state = harness.automatic.state();
  if (
    chargeReading("charge_manager_state").value !== CHARGE_MANAGER_STATE_DC ||
    chargeReading("fast_dc_limit_max_a").value === null
  ) {
    return { amps: Number.NaN, holdAmps: harness.holdAmps };
  }
  const ceiling = chargeReading("fast_dc_limit_max_a").value ?? 1;
  if (state.mode === "off") {
    return { amps: Math.min(ceiling, state.riderCeilingAmps ?? ceiling), holdAmps: harness.holdAmps };
  }
  const hottest = chargeReading("batt_temp_hi").value;
  const coldest = chargeReading("batt_temp_lo").value;
  const soc = chargeReading("soc").value;
  const coolant = chargeReading("coolant_in", 15_000).value;
  const input: ChargeAutoInput = {
    enabled: true,
    packTemperatureC: hottest,
    packTemperatureAgeMs: ageMs("batt_temp_hi"),
    packTemperaturePlausible: hottest !== null,
    chargeManagerState: latestValue("charge_manager_state"),
    chargeManagerStateAgeMs: ageMs("charge_manager_state"),
    ceilingAmps: ceiling,
    commandedAmps: harness.inForce,
    riderOverride: false,
    samples: harness.temperatures,
    socPercent: soc,
    socAgeMs: ageMs("soc"),
    socSamples: harness.soc,
    requestedAmps: chargeReading("fast_dc_target_a").value,
    lastCommandAtMs: harness.lastCommandAtMs,
    nowMs,
  };
  const hold = temperatureHold(input, harness.holdAmps);
  const heat =
    hottest === null || soc === null || coolant === null
      ? 0
      : heatLimitAmperes({
          hottestCelsius: hottest,
          stateOfChargePercent: soc,
          targetStateOfChargePercent: 80,
          coolantInletCelsius: coolant,
          fanOn:
            harness.options.radiatorFanEnabled &&
            latestValue("fan_driver_enabled") === 1 &&
            (latestValue("fan_duty_pct") ?? 0) > 0,
        });
  const plating = coldest === null || soc === null ? 0 : platingLimitAmperes(coldest, soc);
  let amps = harness.options.customBmsConfigurationFlashed
    ? Math.max(
        1,
        Math.min(
          ceiling,
          Math.floor(
            Math.min(
              state.riderCeilingAmps ?? ceiling,
              heat,
              plating,
              hottest === null ? 0 : (tooHot(hottest) ?? Infinity),
              latestValue("charge_fuse_allowance_a") ?? 75,
              hold.amps ?? Infinity
            )
          )
        )
      )
    : hold.decision.kind === "command"
      ? hold.decision.amps
      : harness.inForce;
  if ([hottest, coldest, soc, coolant, chargeReading("ambient_temp").value].some(value => value === null)) {
    amps = Math.min(amps, harness.inForce);
  }
  return { amps, holdAmps: hold.amps };
}

async function tick(harness: Harness): Promise<void> {
  const readings: Readings = {};
  for (const key of Object.keys(BASE) as (keyof typeof BASE)[]) {
    readings[key] = latestValue(key);
  }
  const previousMs = nowMs;
  nowMs += AUTO_TICK_MS;
  await feed(readings);
  mock.timers.tick(nowMs - previousMs);
  await settle();
}

async function advance(nextMs: number): Promise<void> {
  const elapsedMs = nextMs - nowMs;
  nowMs = nextMs;
  mock.timers.tick(elapsedMs);
  await settle();
}

async function feed(readings: Readings): Promise<void> {
  for (const [key, value] of Object.entries(readings)) {
    if (signalKeys.has(key) && value !== null && value !== undefined) {
      record(key, value);
    }
  }
  await settle();
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}
function endCase(harness: Harness): void {
  harness.automatic.stop();
  harness.unsubscribe();
}

type Readings = Partial<Record<keyof DcChargeSample | "fan_driver_enabled", number | null>>;
type Harness = {
  automatic: ChargeAutomatic;
  commands: { actual: number; expected: number }[];
  temperatures: TemperatureSample[];
  soc: SocSample[];
  holdAmps: number | null;
  lastCommandAtMs: number | null;
  inForce: number;
  unsubscribe: () => void;
  options: { customBmsConfigurationFlashed: boolean; coolantProbesEnabled: boolean; radiatorFanEnabled: boolean };
};
const BASE = {
  charge_manager_state: CHARGE_MANAGER_STATE_DC,
  batt_temp_hi: 40,
  batt_temp_lo: 40,
  soc: 10,
  coolant_in: 20,
  ambient_temp: 20,
  fan_duty_pct: 100,
  fan_driver_enabled: 1,
  fast_dc_limit_max_a: 100,
  fast_dc_target_a: 100,
  dc_charge_limit_selected_a: 100,
  pack_a: 100,
};
const signalKeys = new Set(SIGNALS.map(definition => definition.key));
let nowMs = 0;
const warnings: string[] = [];
await checkChargeMinimum();
