import assert from "node:assert/strict";
import { mock } from "node:test";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { setImmediate as nextTurn, setTimeout as pause } from "node:timers/promises";
import { WebSocket } from "ws";
import { SIGNALS } from "../src/can/registry.ts";
import { defineSignals, latestValue, record } from "../src/can/signals.ts";
import {
  startChargeAutomatic,
  AUTO_TICK_MS,
  CHARGE_REQUEST_LIMIT_IDS,
  type ChargeAutomatic,
} from "../src/charge/auto.ts";
import { forecastCharge, type ForecastSample } from "../src/charge/forecast.ts";
import { createChargeView, bikeVoltageParameters } from "../src/charge/view.ts";
import { handleChargeAutoEndpoint } from "../src/http/charge-auto.ts";
import { setupWs, type DashboardMessage, type ChargeLimitsView } from "../src/ws.ts";
import type { VcuParameterRow } from "../src/vcu/snapshot.ts";

async function checkChargeView(): Promise<void> {
  defineSignals(SIGNALS);
  Object.defineProperty(performance, "now", { configurable: true, value: () => nowMs });
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    let automatic = begin();
    let parameterReads = 0;
    const view = createChargeView({
      customBmsConfigurationFlashed: true,
      automatic: () => automatic,
      parameters: async () => {
        parameterReads += 1;
        return parameters;
      },
    });
    await feed({ dc_charge_limit_selected_a: 80 });
    const initial = await forecastReady(view);
    assert.equal(initial.limits.length, 10, "every limit has its own row");
    assert.equal(initial.bindingId, "heat");
    assert.equal(initial.requestAmps, automatic.state().commandedAmps, "wire request is the command actually in force");
    assert.equal(row(initial, "heat").amps, 69);
    assert.ok(
      initial.limits.every(limit =>
        limit.fault !== null ? limit.amps === null : limit.amps === null || Number.isInteger(limit.amps)
      ),
      "whole amps or absent, never a number beside a fault"
    );
    assert.equal(initial.forecast?.points.at(-1)?.socPercent, 88, "forecast ends at the knee");
    assert.ok(
      initial.forecast!.points.some(point => point.socPercent === 80),
      "forecast lands on the target"
    );
    assert.ok(
      initial.forecast!.points.every(point => point.limitId !== "bikeTemperature"),
      "custom-frame clamp avoids an invented temperature release at the target"
    );
    const reads = parameterReads;
    const historyLength = initial.history.length;
    for (let heartbeat = 0; heartbeat < 5; heartbeat += 1) {
      view();
    }
    assert.equal(parameterReads, reads, "heartbeats never start another forecast");
    assert.equal(view()!.history.length, historyLength, "heartbeats never add history");
    await feed({
      batt_temp_hi: 30,
      batt_temp_lo: 28,
      coolant_in: 25,
      pack_a: 80,
      fast_dc_target_a: 80,
      cell_max_mv: 4147,
    });
    automatic.setTarget(80);
    await nextTurn();
    const fractional = await forecastReady(view);
    assert.equal(fractional.bindingId, "nearlyFull", "a fractional bike allowance beats a larger runner request");
    assert.equal(row(fractional, "nearlyFull").amps, 79, "whole-amp allowances cannot round above the model");
    await feed(initialReadings);
    automatic.setTarget(80);
    await nextTurn();
    await feed({ charge_soc_limit_pct: 60 });
    automatic.setTarget(80);
    const stopped = await forecastReady(view);
    assert.equal(stopped.forecast?.points.at(-1)?.socPercent, 60, "the bike's lower stop ends the forecast");
    assert.equal(stopped.forecast?.minutesToTarget, null);
    await feed({ charge_soc_limit_pct: 100 });
    automatic.setTarget(80);
    await forecastReady(view);

    const server = createServer((request, response) => {
      void handleChargeAutoEndpoint(request, response, new URL(request.url!, "http://127.0.0.1"), automatic);
    });
    await listen(server);
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const wire = setupWs(server, 10, undefined, view);
      const socket = new WebSocket(base.replace("http", "ws"));
      const received: DashboardMessage[] = [];
      try {
        socket.on("message", bytes => received.push(JSON.parse(bytes.toString()) as DashboardMessage));
        await once(socket, "open");
        await pause(10);
        mock.timers.tick(10);
        await pause(10);
        const snapshots = received.filter(message => message.type === "snapshot");
        assert.ok(snapshots.length >= 2, "connection plus a heartbeat snapshot");
        assert.ok(snapshots[0].charge?.limits.length === 10, "connection snapshot carries the view");
        assert.ok(
          snapshots.slice(1).every(message => message.charge?.limits.length === 10),
          "heartbeat snapshots carry the view"
        );
        socket.close();
        await once(socket, "close");
      } finally {
        socket.terminate();
        wire.stop();
      }
      await feed({ charge_manager_state: 0 });
      const idleState = automatic.state();
      for (const query of ["ceiling=40", "mode=off"]) {
        assert.equal((await post(base, query)).status, 409, "per-charge controls are refused while idle");
      }
      assert.deepEqual(automatic.state(), idleState, "an idle edit cannot leave an unapplied ceiling");
      await feed({ charge_manager_state: 35 });
      automatic.setTarget(80);
      await nextTurn();
      const beforeTarget = automatic.lastTick()!.rows;
      assert.equal((await post(base, "target=90")).status, 200);
      const afterTarget = automatic.lastTick()!.rows;
      assert.notEqual(
        afterTarget.find(limit => limit.id === "heat")!.amps,
        beforeTarget.find(limit => limit.id === "heat")!.amps,
        "Fast to reaches the runner's heat limit"
      );
      assert.deepEqual(
        afterTarget.filter(limit => limit.id !== "heat"),
        beforeTarget.filter(limit => limit.id !== "heat"),
        "target changes only the heat row"
      );
      const targetView = await forecastReady(view);
      assert.equal(targetView.targetSocPercent, 90);
      assert.equal(targetView.forecast?.minutesToTarget, null, "a target beyond the model's horizon has no minutes");
      assert.equal((await post(base, "ceiling=40")).status, 200);
      assert.equal(automatic.state().riderCeilingAmps, 40);
      assert.ok(commands.at(-1)! <= 40, "ceiling change commands through the runner");
      assert.ok(
        (await forecastReady(view)).forecast!.points.every(point => point.amps <= 40),
        "forecast keeps the rider's ceiling"
      );
      const invalid = [
        "target=0",
        "target=101",
        "target=80.5",
        "target=1e2",
        "ceiling=0",
        "ceiling=81",
        "ceiling=40.5",
        "mode=off&ceiling=40",
      ];
      for (const query of invalid) {
        assert.equal((await post(base, query)).status, 400, query);
      }
      assert.equal((await post(base, "target=80", false)).status, 403);
      assert.equal(automatic.state().targetSocPercent, 90, "rejected requests change no setting");

      await feed({ coolant_in: -242 });
      await post(base, "ceiling=80");
      const fault = view()!;
      assert.equal(fault.requestAmps, 40, "fault holds the known current");
      assert.deepEqual(row(fault, "heat"), { id: "heat", amps: null, fault: "coolant_in" });
      assert.equal(
        CHARGE_REQUEST_LIMIT_IDS[latestValue("charge_request_limit")!],
        "heat",
        "record the fault that holds the request"
      );
      assert.equal(fault.bindingId, "heat");
      assert.equal(automatic.lastTick()!.forecastInput, null, "sentinels never reach the forecast");

      await feed({ coolant_in: 40.2, pack_a: 30, fast_dc_target_a: 60 });
      assert.equal(view()!.bindingId, "station");
      assert.equal(row(view()!, "station").amps, 30);
      await feed({ pack_a: 60, fast_dc_target_a: 60 });
      assert.equal(row(view()!, "station").amps, null, "station has no value when it does not limit");
      await feed({ cell_max_mv: 4255, pack_a: 3, fast_dc_target_a: 3 });
      automatic.setTarget(80);
      const taper = await forecastReady(view);
      assert.equal(taper.bindingId, "nearlyFull");
      assert.equal(taper.forecast?.minutesToTarget, null, "live voltage taper makes the ETA unknown");
      await feed({ cell_max_mv: 65535 });
      assert.deepEqual(row(view()!, "nearlyFull"), { id: "nearlyFull", amps: null, fault: "cell_max_mv" });
      await feed({ batt_temp_hi_vcu: 255 });
      assert.equal(row(view()!, "bikeTemperature").amps, null);
      assert.match(row(view()!, "bikeTemperature").fault!, /batt_temp_hi_vcu/);
      await feed({ cell_max_mv: 4000, batt_temp_hi_vcu: 28 });
      automatic.setTarget(90);
      await nextTurn();
      writesAccepted = false;
      const refusedOff = await post(base, "mode=off");
      assert.equal((await refusedOff.json()).state.offPending, true, "a refused restore is not settled off");
      assert.equal(view()!.offPending, true, "snapshots retain the pending restore");
      writesAccepted = true;
      mock.timers.tick(AUTO_TICK_MS);
      await nextTurn();
      assert.equal(view()!.offPending, false, "only a landed restore settles off");
      assert.equal(
        CHARGE_REQUEST_LIMIT_IDS[latestValue("charge_request_limit")!],
        "riderCeiling",
        "off records the ceiling it restores"
      );
      assert.equal(view()!.bindingId, "bikeCeiling", "off does not mark an inactive model limit as binding");
      assert.equal(view()!.requestAmps, null);
      assert.equal(view()!.forecast, null);
      await post(base, "ceiling=40");
      await feed({ charge_manager_state: 0 });
      assert.equal(view(), undefined);
      await feed({ charge_manager_state: 35 });
      assert.equal(automatic.state().targetSocPercent, 90, "planning target survives charges");
      assert.equal(automatic.state().riderCeilingAmps, 80, "rider ceiling resets for the next charge");
      view();
      await feed({ charge_manager_state: 0 });
      await feed({ charge_manager_state: 35 });
      assert.equal(view()!.history.length, 1, "a quick replug cannot reuse the last charge's history");
    } finally {
      server.closeAllConnections();
      await close(server);
    }
    automatic.stop();

    automatic = begin({ coolant_in: -242 });
    const unknown = createChargeView({
      customBmsConfigurationFlashed: true,
      automatic: () => automatic,
      parameters: async () => [],
    });
    mock.timers.tick(AUTO_TICK_MS);
    await nextTurn();
    assert.equal(unknown()!.requestAmps, null, "unknown setting never becomes the bike maximum");
    assert.equal(row(unknown()!, "nearlyFull").amps, null, "no parameter sweep means no taper value");
    await feed({ cell_max_mv: 65535 });
    assert.equal(
      row(unknown()!, "nearlyFull").fault,
      "cell_max_mv",
      "bad input stays visible without a parameter sweep"
    );
    automatic.stop();

    automatic = begin({}, false);
    const stock = createChargeView({
      customBmsConfigurationFlashed: false,
      automatic: () => automatic,
      parameters: async () => parameters,
    });
    mock.timers.tick(AUTO_TICK_MS * 2);
    await nextTurn();
    assert.equal(stock(), undefined, "stock has no wire view");
    automatic.stop();

    automatic = begin();
    let parameterRelease: (rows: VcuParameterRow[]) => void = () => {};
    let readsForCancellation = 0;
    const cancelled = createChargeView({
      customBmsConfigurationFlashed: true,
      automatic: () => automatic,
      parameters: () =>
        ++readsForCancellation === 1
          ? new Promise(resolve => {
              parameterRelease = resolve;
            })
          : Promise.resolve(parameters),
    });
    await feed({ dc_charge_limit_selected_a: 80 });
    cancelled();
    await feed({ soc: 45 });
    automatic.setTarget(80);
    await forecastReady(cancelled);
    parameterRelease(parameters);
    // A broken cancellation can leave all 481 samples queued in ten-sample slices.
    for (let turn = 0; turn < 60; turn += 1) {
      await nextTurn();
    }
    assert.equal(cancelled()!.forecast?.points[0].socPercent, 45, "old work cannot overwrite a newer tick");
    for (const finalSlice of [false, true]) {
      const previous = automatic.lastTick()!;
      const input = { ...previous.forecastInput! };
      if (finalSlice) {
        input.bikeSocLimitPercent = [...forecastCharge(input)][9].soc;
      }
      let tick = { ...previous, forecastInput: input };
      const sliced = createChargeView({
        customBmsConfigurationFlashed: true,
        automatic: () => ({ state: automatic.state, lastTick: () => tick }),
        parameters: async () => parameters,
      });
      const prototype = Object.getPrototypeOf(forecastCharge(input)) as Generator<ForecastSample>;
      const originalNext = prototype.next;
      let steps = 0;
      const next = mock.method(prototype, "next", function (this: Generator<ForecastSample>) {
        steps++;
        return originalNext.call(this);
      });
      const logged = mock.method(console, "log", () => {});
      try {
        sliced();
        await nextTurn();
        assert.equal(steps, 10, "forecast yields after ten samples");
        tick = { ...tick };
        for (let turn = 0; turn < 3; turn++) {
          await nextTurn();
        }
        assert.ok(steps <= 11, "the old forecast stops sampling at the next tick");
        assert.equal(logged.mock.callCount(), 0, "a tick arriving at the final yield cannot publish the old forecast");
      } finally {
        next.mock.restore();
        logged.mock.restore();
      }
    }
    automatic.stop();
    assert.equal(bikeVoltageParameters(parameters.slice(0, 2)), null);
    console.log(
      "PASS Charge view: live HTTP/WebSocket, ten rows, faults, actual binding, stock absence, controls, forecast bounds, cancellation and yielding"
    );
  } finally {
    mock.timers.reset();
    Reflect.deleteProperty(performance, "now");
  }
}

let nowMs = 100_000;
let commands: number[] = [];
let writesAccepted = true;
const initialReadings = {
  soc: 35,
  batt_temp_hi: 51,
  batt_temp_lo: 47,
  coolant_in: 40.2,
  ambient_temp: 20,
  fast_dc_limit_max_a: 80,
  fast_dc_target_a: 69,
  charge_soc_limit_pct: 100,
  charge_manager_state: 35,
  pack_a: 69,
  batt_temp_lo_vcu: 28,
  batt_temp_hi_vcu: 28,
  clamp_gate: 255,
  cell_max_mv: 4000,
  fan_duty_pct: 100,
  fan_driver_enabled: 1,
};
const parameters: VcuParameterRow[] = [
  [80, "CELL_TARGET_DC", 4250],
  [84, "CHG_OVERSHOOT_DC", 15],
  [259, "FCHG_CURRENT_GAIN", 225],
].map(([index, name, value]) => ({
  index: Number(index),
  identifier: 0x1000 | Number(index),
  micro: "A9",
  name: String(name),
  section: null,
  type: "WORD",
  signed: false,
  status: "read",
  rawHex: "0000",
  unsigned: Number(value),
  value: Number(value),
  widthMismatch: false,
  otherBikeValue: null,
  note: null,
}));

function begin(overrides: Record<string, number> = {}, custom = true): ChargeAutomatic {
  commands = [];
  writesAccepted = true;
  for (const [key, value] of Object.entries({ ...initialReadings, ...overrides })) {
    record(key, value);
  }
  const automatic = startChargeAutomatic(
    {
      commandChargeCurrent: async amps => {
        if (!writesAccepted) return { succeeded: false, message: "Synthetic refusal" };
        automatic.noteChargeCurrentOutgoing(amps, "automatic");
        commands.push(amps);
        record("dc_charge_limit_selected_a", amps);
        return { succeeded: true, message: "Synthetic acknowledgement" };
      },
    },
    { customBmsConfigurationFlashed: custom, coolantProbesEnabled: true, radiatorFanEnabled: true }
  );
  return automatic;
}
async function feed(readings: Record<string, number>): Promise<void> {
  for (const [key, value] of Object.entries(readings)) {
    record(key, value);
  }
  await nextTurn();
}
async function forecastReady(view: () => ChargeLimitsView | undefined): Promise<ChargeLimitsView> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const snapshot = view();
    if (snapshot?.forecast) return snapshot;
    await nextTurn();
  }
  throw new Error("forecast did not finish");
}
function row(view: ChargeLimitsView, id: string) {
  return view.limits.find(limit => limit.id === id)!;
}
async function post(base: string, query: string, header = true) {
  return fetch(`${base}/charge-auto?${query}`, {
    method: "POST",
    headers: header ? { "X-Cool-Eva": "charge-auto" } : {},
  });
}
async function listen(server: Server): Promise<void> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
}
async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close(error => (error ? reject(error) : resolve()));
  });
}
await checkChargeView();
