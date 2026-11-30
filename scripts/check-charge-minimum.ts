import assert from "node:assert/strict";
import { mock } from "node:test";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { handleChargeAutoEndpoint, CHARGE_AUTO_HEADER, CHARGE_AUTO_HEADER_VALUE } from "../src/http/charge-auto.ts";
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
import { startFuseWatch, updateFuseWatch, type FuseWatch } from "../src/charge/fuse-watch.ts";
import { chargeReading } from "../src/charge/readings.ts";
import type { TemperatureSample } from "../src/charge/rate.ts";
import type { SocSample } from "../src/charge/soc.ts";
import { loadDcChargeFixtures, type DcChargeSample } from "./dc-charge-fixtures.ts";

async function checkChargeMinimum(): Promise<void> {
  defineSignals(SIGNALS);
  Object.defineProperty(performance, "now", { configurable: true, value: () => nowMs });
  mock.timers.enable({ apis: ["setInterval"] });
  const originalWarn = console.warn;
  const originalError = console.error;
  console.warn = (...messages: unknown[]) => warnings.push(messages.join(" "));
  console.error = (...messages: unknown[]) => errors.push(messages.join(" "));
  try {
    await checkInputsAndModes();
    await checkFuseCurrentGap();
    expectedRaises = 0;
    let replayCommands = 0;
    const scenarios = (await loadDcChargeFixtures()).flatMap(session => [
      { session, customBmsConfigurationFlashed: true, riderEvents: true },
      { session, customBmsConfigurationFlashed: false, riderEvents: false },
      { session, customBmsConfigurationFlashed: false, riderEvents: true },
    ]);
    for (const { session, customBmsConfigurationFlashed, riderEvents } of scenarios) {
      const first = session.samples[0];
      const hardware = { radiatorFanEnabled: session.samples.some(sample => sample.fan_duty_pct !== null) };
      const harness = await beginCase(first, { ...hardware, customBmsConfigurationFlashed });
      if (!customBmsConfigurationFlashed) {
        harness.automatic.setMode("off");
        harness.automatic.setMode("automatic");
        assert.deepEqual(
          [harness.automatic.state().mode, harness.automatic.state().reason],
          ["off", 0],
          "stock reports disabled"
        );
      }
      const startedAtMs = nowMs;
      let nextTickAtMs = AUTO_TICK_MS;
      for (const sample of session.samples.slice(1)) {
        while (nextTickAtMs < sample.atMs) {
          await advance(harness, startedAtMs + nextTickAtMs);
          nextTickAtMs += AUTO_TICK_MS;
        }
        const previousMs = nowMs;
        nowMs = startedAtMs + sample.atMs;
        await feed(riderEvents ? sample : { ...sample, dc_charge_limit_selected_a: null });
        if (!customBmsConfigurationFlashed && riderEvents) {
          harness.automatic.noteChargeCurrentOutgoing(25, "manual");
        }
        await verifyTick(harness, nowMs - previousMs, sample.atMs === nextTickAtMs);
        if (nextTickAtMs === sample.atMs) {
          nextTickAtMs += AUTO_TICK_MS;
        }
      }
      while (nextTickAtMs <= session.durationMs) {
        await advance(harness, startedAtMs + nextTickAtMs);
        nextTickAtMs += AUTO_TICK_MS;
      }
      assert.deepEqual(
        harness.commands.map(command => command.actual),
        harness.commands.map(command => command.expected),
        session.id
      );
      if (!customBmsConfigurationFlashed) {
        assert.equal(harness.commands.length, 0, `${session.id}: stock sends nothing`);
      }
      replayCommands += harness.commands.length;
      endCase(harness);
    }
    assert.ok(replayCommands > 0, "fixture must command currents");
    assert.ok(expectedRaises > 0, "replay must expect rises");
    console.log(
      `PASS charge minimum: ${replayCommands} fixture commands, ${expectedRaises} expected rises, stock disabled, faults, seed, hold, dial, manual write and off`
    );
  } finally {
    console.warn = originalWarn;
    console.error = originalError;
    mock.timers.reset();
    Reflect.deleteProperty(performance, "now");
  }
}

async function checkInputsAndModes(): Promise<void> {
  let harness = await beginCase({ batt_temp_hi: 30, batt_temp_lo: 30, soc: 10, ambient_temp: 20 });
  await tick(harness);
  const seededAllowance = fuseLimitAmperes({
    lookAheadSeconds: AUTO_TICK_MS / 1000,
    history: appendFuseSample(seededFuseHistory({ hottestPackCelsius: 30, outsideCelsius: 20 }), {
      amperes: 100,
      seconds: 60,
    }),
    temperature: { hottestPackCelsius: 30, outsideCelsius: 20 },
  });
  assert.equal(harness.commands[0]?.actual, Math.floor(seededAllowance), "mid-session restart seeds continuous heat");
  assert.equal(latestValue("charge_fuse_allowance_a"), seededAllowance, "fuse allowance is recorded");
  assert.equal(harness.automatic.state().riderCeilingAmps, 100, "automatic echo leaves rider ceiling alone");
  endCase(harness);

  harness = await beginCase({ batt_temp_hi: 40, batt_temp_lo: 40, coolant_in: 20, ambient_temp: 80 });
  await tick(harness);
  assert.equal(harness.commands[0]?.actual, 75, "fuse allowance retains its 75 A floor");
  endCase(harness);

  harness = await beginCase({ coolant_in: -242, dc_charge_limit_selected_a: 40 });
  await tick(harness);
  assert.equal(harness.commands.length, 0, "sentinel faults hold the current");
  const faultWarnings = warnings.filter(message => message.includes("limit inputs heat: coolant_in")).length;
  assert.equal(faultWarnings, 1, "heat fault names its input once");
  await tick(harness);
  assert.equal(
    warnings.filter(message => message.includes("limit inputs heat: coolant_in")).length,
    faultWarnings,
    "fault warning is once per state"
  );
  endCase(harness);

  for (const outsideCelsius of [201, 200]) {
    harness = await beginCase({ ambient_temp: outsideCelsius, dc_charge_limit_selected_a: 80 });
    await tick(harness);
    assert.equal(harness.commands[0]?.actual, 75, "unusable air retains the fuse allowance");
    assert.ok(
      warnings.some(message => message.includes("fuse fallback: ambient_temp")),
      "fuse fallback names its input"
    );
    endCase(harness);
  }

  harness = await beginCase({ batt_temp_hi: 30, batt_temp_lo: 30, soc: 10 });
  nowMs += AUTO_TICK_MS;
  await feed(
    Object.fromEntries(
      Object.keys(BASE)
        .filter(key => key !== "ambient_temp" && key !== "dc_charge_limit_selected_a")
        .map(key => [key, latestValue(key)])
    )
  );
  await verifyTick(harness, AUTO_TICK_MS, true);
  assert.deepEqual(
    harness.commands.map(command => command.actual),
    [Math.floor(seededAllowance)],
    "stale air keeps the fuse in the minimum using the remaining temperature"
  );
  assert.ok(
    warnings.some(message => message.includes("fuse fallback: ambient_temp")),
    "fuse fallback names its input"
  );
  endCase(harness);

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
    await feed({ batt_temp_hi: 40, batt_temp_lo: 40, coolant_in: 20 });
    await tick(harness);
    assert.ok((harness.commands.at(-1)?.actual ?? 0) > 1, "healthy limits restore current after a physical zero");
    endCase(harness);
  }
  harness = await beginCase({ batt_temp_hi: 45, batt_temp_lo: 45, coolant_in: 35 });
  harness.riderCeilingAmps = 90;
  harness.lastSentAmps = 90;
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
  await feed({ dc_charge_limit_selected_a: 90 });
  assert.equal(harness.automatic.state().riderCeilingAmps, 90, "dial sets ceiling");
  assert.equal(harness.commands.length, 2, "dial decides immediately");
  assert.equal(harness.commands[1].actual, harness.commands[1].expected, "dial commands the minimum and keeps running");
  harness.refusals = 2;
  harness.automatic.setMode("off");
  await settle();
  assert.equal(harness.commands.at(-1)?.actual, 90, "off uses the rider ceiling");
  harness.automatic.setMode("off");
  assert.equal(harness.commands.length, 3, "repeating off does not retry before the tick");
  await tick(harness);
  await tick(harness);
  assert.deepEqual(
    harness.commands.slice(2).map(command => command.actual),
    [90, 90, 90],
    "off retries refused writes until success"
  );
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

  harness = await beginCase({
    batt_temp_hi: 58,
    coolant_in: 10,
    fast_dc_limit_max_a: 75,
    dc_charge_limit_selected_a: 75,
  });
  harness.refusals = 1;
  for (let tickNumber = 0; tickNumber < 3; tickNumber++) {
    await tick(harness);
  }
  assert.deepEqual(
    harness.commands.map(command => command.actual),
    [60, 60, 45]
  );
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
  for (const [key, invalid] of [
    ["batt_temp_hi", 215],
    ["batt_temp_lo", 215],
    ["soc", 255],
  ] as const) {
    harness = await beginCase({ batt_temp_hi: 8, batt_temp_lo: 5, soc: 20, coolant_in: 8 });
    await tick(harness);
    const commandsBeforeFault = harness.commands.length;
    await feed({ [key]: invalid });
    await tick(harness);
    assert.equal(harness.commands.length, commandsBeforeFault, `${key}: runner holds on fault`);
    endCase(harness);
  }
  harness = await beginCase({ charge_manager_state: 2 });
  await tick(harness);
  assert.equal(harness.commands.length, 0, "no command outside DC");
  endCase(harness);
  harness = await beginCase({
    batt_temp_hi: 55,
    batt_temp_lo: 50,
    coolant_in: 35,
    dc_charge_limit_selected_a: 75,
    pack_a: 75,
  });
  nowMs += AUTO_TICK_MS;
  await feed(
    Object.fromEntries(
      Object.keys(BASE)
        .filter(key => key !== "coolant_in")
        .map(key => [key, latestValue(key)])
    )
  );
  await verifyTick(harness, AUTO_TICK_MS, true);
  assert.equal(harness.commands.length, 0, "expired coolant cannot lower current");
  endCase(harness);
  harness = await beginCase();
  const originalSquareRoot = Math.sqrt;
  Math.sqrt = () => {
    Math.sqrt = originalSquareRoot;
    throw new Error("synthetic heat limit");
  };
  try {
    await tick(harness, false);
    assert.equal(harness.commands.length, 0, "a throwing limit sends nothing");
    assert.ok(
      errors.some(message => message.includes("charge-auto") && message.includes("synthetic heat limit")),
      "limit exception is logged"
    );
    harness.automatic.setMode("off");
    await settle();
    const commandsBeforeResume = harness.commands.length;
    const errorsBeforeResume = errors.length;
    Math.sqrt = () => {
      Math.sqrt = originalSquareRoot;
      throw new Error("synthetic heat limit");
    };
    const request = new IncomingMessage(new Socket());
    request.method = "POST";
    request.headers[CHARGE_AUTO_HEADER] = CHARGE_AUTO_HEADER_VALUE;
    const response = new ServerResponse(request);
    await assert.doesNotReject(
      handleChargeAutoEndpoint(
        request,
        response,
        new URL("http://localhost/charge-auto?mode=automatic"),
        harness.automatic
      ),
      "resume contains a throwing limit"
    );
    assert.equal(errors.length, errorsBeforeResume + 1, "resume logs the limit exception");
    assert.equal(harness.commands.length, commandsBeforeResume, "resume preview sends nothing");
    await tick(harness);
    assert.ok(harness.commands.length > commandsBeforeResume, "a later tick still runs");
  } finally {
    Math.sqrt = originalSquareRoot;
    endCase(harness);
  }
  harness = await beginCase({ batt_temp_hi: 8, batt_temp_lo: 5, coolant_in: 8, soc: 20 });
  await tick(harness);
  const commandsBeforeStale = harness.commands.length;
  nowMs += AUTO_TICK_MS;
  await feed({
    ...Object.fromEntries(
      Object.keys(BASE)
        .filter(key => key !== "soc" && key !== "dc_charge_limit_selected_a")
        .map(key => [key, latestValue(key)])
    ),
    batt_temp_hi: 30,
    batt_temp_lo: 30,
    coolant_in: 20,
    pack_a: 54,
  });
  await verifyTick(harness, AUTO_TICK_MS, true);
  assert.equal(harness.commands.length, commandsBeforeStale, "stale BMS input holds the known current");
  endCase(harness);
  for (const previousSetting of [50, 1]) {
    harness = await beginCase({
      batt_temp_hi: 30,
      batt_temp_lo: 30,
      fast_dc_limit_max_a: 80,
      dc_charge_limit_selected_a: previousSetting,
      pack_a: previousSetting,
    });
    await tick(harness);
    assert.deepEqual(
      harness.commands.map(command => command.actual),
      [80],
      "healthy restart writes its first decision below the maximum"
    );
    await feed({ charge_manager_state: 0 });
    await feed({ charge_manager_state: CHARGE_MANAGER_STATE_DC });
    await tick(harness);
    assert.deepEqual(
      harness.commands.map(command => command.actual),
      [80, 80],
      "new session writes its first decision again"
    );
    endCase(harness);
  }
  harness = await beginCase({
    batt_temp_hi: 52,
    batt_temp_lo: 50,
    soc: 40,
    coolant_in: -242,
    ambient_temp: 30,
    fast_dc_limit_max_a: 80,
    dc_charge_limit_selected_a: 45,
    pack_a: 45,
  });
  await tick(harness);
  assert.equal(harness.commands.length, 0, "unknown setting with a fault sends nothing");
  await feed({ coolant_in: 40 });
  await tick(harness);
  assert.ok(harness.commands.length > 0, "fault recovery writes the first decision");
  endCase(harness);
  harness = await beginCase({ batt_temp_hi: 30, batt_temp_lo: 30, coolant_in: -242 });
  await tick(harness);
  await feed({ dc_charge_limit_selected_a: 90 });
  assert.deepEqual(
    harness.commands.map(command => command.actual),
    [Math.floor(seededAllowance)],
    "a rider dial makes the setting known and decides immediately despite a fault"
  );
  endCase(harness);
}

async function checkFuseCurrentGap(): Promise<void> {
  const allowances: number[][] = [];
  for (const missingCurrent of [false, true]) {
    const readings = { ...BASE, batt_temp_hi: 30, batt_temp_lo: 30, dc_charge_limit_selected_a: null };
    const harness = await beginCase({ ...readings, charge_manager_state: 0, pack_a: 0 });
    await advance(harness, nowMs + 2 * 60 * 60_000);
    await feed(readings);
    nowMs += 70_000;
    await feed({ ...readings, pack_a: missingCurrent ? null : 100 });
    await verifyTick(harness, 70_000, true);
    if (!missingCurrent) {
      const expectedAllowance = fuseLimitAmperes({
        history: harness.fuse.history,
        temperature: { hottestPackCelsius: readings.batt_temp_hi, outsideCelsius: readings.ambient_temp },
        lookAheadSeconds: AUTO_TICK_MS / 1000,
      });
      assert.ok(
        Math.abs(latestValue("charge_fuse_allowance_a")! - expectedAllowance) < 1e-6,
        "live fuse uses the control decision period"
      );
    }
    const observed = [latestValue("charge_fuse_allowance_a")!];
    await feed({ pack_a: 100 });
    for (let tickNumber = 0; tickNumber < 5; tickNumber++) {
      await tick(harness);
      observed.push(latestValue("charge_fuse_allowance_a")!);
    }
    await feed({ charge_manager_state: 0, pack_a: 0 });
    await advance(harness, nowMs + 2 * 60 * 60_000);
    await feed(readings);
    await tick(harness);
    observed.push(latestValue("charge_fuse_allowance_a")!);
    allowances.push(observed);
    endCase(harness);
  }
  assert.ok(
    allowances[1].every((allowance, index) => Math.abs(allowance - allowances[0][index]) < 1),
    `70 s current gap follows the clean charge and leaves the charge two hours later unaffected: ${JSON.stringify(allowances)}`
  );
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
      harness.inForce = null;
      harness.lastSentAmps = null;
      if (changed.charge_manager_state.value === CHARGE_MANAGER_STATE_DC) {
        harness.riderCeilingAmps = null;
        harness.offWriteSucceeded = false;
      }
    }
    if (changed.dc_charge_limit_selected_a !== undefined) {
      const observed = changed.dc_charge_limit_selected_a.value;
      const riderSetpoint = observed !== harness.lastSentAmps;
      if (riderSetpoint || harness.inForce !== null) {
        harness.inForce = observed;
      }
      if (riderSetpoint) {
        harness.riderCeilingAmps = observed;
      }
    }
    if (changed.pack_a !== undefined || changed.charge_manager_state !== undefined) {
      updateFuseWatch(harness.fuse, harness.inForce);
    }
  });
  const automatic = startChargeAutomatic(
    {
      commandChargeCurrent: async amps => {
        const expected = expectedCurrent(harness);
        harness.commands.push({ actual: amps, expected: expected.amps });
        const succeeded = harness.refusals === 0;
        harness.refusals = Math.max(0, harness.refusals - 1);
        if (succeeded) {
          harness.holdAmps = expected.holdAmps;
          harness.lastCommandAtMs = nowMs;
          harness.inForce = amps;
          harness.lastSentAmps = amps;
          harness.offWriteSucceeded = harness.automatic.state().mode === "off";
          harness.automatic.noteChargeCurrentOutgoing(amps, "automatic");
          record("dc_charge_limit_selected_a", amps);
        }
        return { succeeded, message: succeeded ? "" : "synthetic refusal" };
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
    riderCeilingAmps: null,
    lastSentAmps: null,
    refusals: 0,
    offWriteSucceeded: false,
    fuse: startFuseWatch(),
    inForce: null,
    unsubscribe,
    options: { customBmsConfigurationFlashed: true, coolantProbesEnabled: true, radiatorFanEnabled: true, ...options },
  };
  return harness;
}

function expectedCurrent(harness: Harness): { amps: number; holdAmps: number | null } {
  const state = harness.automatic.state();
  if (
    !harness.options.customBmsConfigurationFlashed ||
    chargeReading("charge_manager_state").value !== CHARGE_MANAGER_STATE_DC ||
    chargeReading("fast_dc_limit_max_a").value === null
  ) {
    return { amps: Number.NaN, holdAmps: harness.holdAmps };
  }
  const ceiling = chargeReading("fast_dc_limit_max_a").value ?? 1;
  if (state.mode === "off") {
    return {
      amps: harness.offWriteSucceeded ? Number.NaN : Math.min(ceiling, harness.riderCeilingAmps ?? ceiling),
      holdAmps: harness.holdAmps,
    };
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
  const fanKnown =
    !harness.options.radiatorFanEnabled ||
    (chargeReading("fan_duty_pct", null).fault === null && chargeReading("fan_driver_enabled", null).fault === null);
  const heat =
    hottest === null || soc === null || coolant === null || !fanKnown
      ? Infinity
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
  const plating = coldest === null || soc === null ? Infinity : platingLimitAmperes(coldest, soc);
  const fuse = updateFuseWatch(harness.fuse, harness.inForce);
  let amps = Math.max(
    1,
    Math.floor(
      Math.min(
        ceiling,
        harness.riderCeilingAmps ?? ceiling,
        heat,
        plating,
        hottest === null ? Infinity : (tooHot(hottest) ?? Infinity),
        fuse.amps,
        hold.fault === null ? (hold.amps ?? Infinity) : Infinity
      )
    )
  );
  if ([hottest, coldest, soc, coolant].some(value => value === null) || !fanKnown || hold.fault !== null) {
    amps = harness.inForce === null ? Number.NaN : Math.min(amps, harness.inForce);
  }
  return { amps, holdAmps: hold.amps };
}

async function tick(harness: Harness, checkDecision = true): Promise<void> {
  const readings: Readings = {};
  for (const key of Object.keys(BASE) as (keyof typeof BASE)[]) {
    if (key !== "dc_charge_limit_selected_a") {
      readings[key] = latestValue(key);
    }
  }
  const previousMs = nowMs;
  nowMs += AUTO_TICK_MS;
  await feed(readings);
  await verifyTick(harness, nowMs - previousMs, checkDecision);
}

async function advance(harness: Harness, nextMs: number): Promise<void> {
  const elapsedMs = nextMs - nowMs;
  nowMs = nextMs;
  await verifyTick(harness, elapsedMs, true);
}

async function verifyTick(harness: Harness, elapsedMs: number, checkDecision: boolean): Promise<void> {
  const expected = checkDecision ? expectedCurrent(harness).amps : Number.NaN;
  const commandsBeforeTick = harness.commands.length;
  const shouldSend =
    Number.isFinite(expected) && (harness.automatic.state().mode === "off" || expected !== harness.inForce);
  if (
    shouldSend &&
    harness.automatic.state().mode === "automatic" &&
    harness.inForce !== null &&
    expected > harness.inForce
  ) {
    expectedRaises += 1;
  }
  mock.timers.tick(elapsedMs);
  await settle();
  if (checkDecision) {
    assert.deepEqual(
      harness.commands.slice(commandsBeforeTick).map(command => command.actual),
      shouldSend ? [expected] : [],
      "every tick sends the expected change, including rises"
    );
  }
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
  riderCeilingAmps: number | null;
  lastSentAmps: number | null;
  refusals: number;
  offWriteSucceeded: boolean;
  fuse: FuseWatch;
  inForce: number | null;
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
let expectedRaises = 0;
const warnings: string[] = [];
const errors: string[] = [];
await checkChargeMinimum();
