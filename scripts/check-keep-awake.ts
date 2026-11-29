import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { acquireBus, busHeldBy } from "../src/vcu/bus-lease.ts";
import { createKeepAwake } from "../src/vcu/keep-awake.ts";
import { evaluateServiceGate, sampleServiceGate } from "../src/vcu/service-gate.ts";
import { simulateVcuMicros } from "./simulated-vcu-micro.ts";

export async function checkKeepAwake(): Promise<void> {
  for (const ending of ["stop", "expiry", "send-error", "motion", "speed"] as const) {
    await checkEnding(ending);
  }
  console.log("✓ keep awake: A9/A8 sessions, lease exclusion, bounded endings and fresh motion");
}

async function checkEnding(ending: "stop" | "expiry" | "send-error" | "motion" | "speed"): Promise<void> {
  const bus = simulateVcuMicros(
    (["A9", "A8"] as const).map(target => ({ target, records: new Map<number, Uint8Array>() }))
  );
  let throwOnSend = false;
  let sends = 0;
  let speed = 0;
  let go = 0;
  let readingAge = 0;
  let chargePathLive = false;
  const send = bus.channel.send.bind(bus.channel);
  bus.channel.send = message => {
    sends += 1;
    if (throwOnSend) {
      throw new Error("Synthetic channel send failure");
    }
    return send(message);
  };
  const durationMs = ending === "expiry" ? 180 : undefined;
  const controller = createKeepAwake({
    channel: () => bus.channel,
    gate: () =>
      evaluateServiceGate(
        sampleServiceGate(key => ({
          value: key === "go" ? go : key === "speed_can_kmh" ? speed : 0,
          ageMs: readingAge,
        }))
      ),
    chargePathLive: () => chargePathLive,
    durationMs,
    testerPeriodMs: ending === "send-error" ? 500 : 10,
  });
  bus.channel.addListener("onMessage", message => controller.handleCanFrame(message.id, message.data));
  try {
    for (const minutes of [0, 60, 181, NaN]) {
      assert(!(await controller.start(minutes)).ok && bus.sentFrames.length === 0, "invalid duration sends nothing");
    }
    const other = acquireBus("a synthetic read");
    assert(other.ok);
    try {
      const refused = await controller.start();
      assert(!refused.ok && refused.message.includes("a synthetic read"), "start respects another lease");
    } finally {
      other.lease.release();
    }
    speed = 12;
    assert(!(await controller.start()).ok && busHeldBy() === null, "moving bike refuses start");
    speed = 0;
    chargePathLive = true;
    assert(!(await controller.start()).ok && busHeldBy() === null, "live charge path refuses start");
    chargePathLive = false;
    const minutes = ending === "speed" ? 180 : ending === "motion" ? 30 : undefined;
    assert.equal((await controller.start(minutes)).ok, true, "opens both standard sessions");
    const status = controller.status();
    const expectedDurationMs = durationMs ?? (minutes ?? 90) * 60_000;
    assert(status && status.remainingMs > 0 && status.remainingMs <= expectedDurationMs, "reports remaining time");
    if (minutes !== undefined) {
      assert.equal(Math.ceil(status.remainingMs / 60_000), minutes, "selected minutes reach the hold");
    }
    const competing = acquireBus("a competing read");
    assert(!competing.ok && competing.heldBy === "keep awake", "the hold excludes other bus users by name");
    await delay(ending === "send-error" ? 575 : 75);
    if (ending === "stop") {
      controller.stop();
    } else if (ending === "expiry") {
      await delay(durationMs);
    } else if (ending === "send-error") {
      throwOnSend = true;
      await delay(3400);
    } else {
      speed = 12;
      go = 1;
      readingAge = 2000;
      await delay(75);
      assert.notEqual(controller.status(), null, "stale speed and go do not end the hold");
      speed = ending === "speed" ? 12 : 0;
      go = ending === "speed" ? 0 : 1;
      readingAge = 0;
      await delay(75);
    }
    const sendsAtEnd = sends;
    await delay(350);
    assert.deepEqual(bus.sentRequests.slice(0, 2), ["A9 10 81", "A8 10 81"], "opens A9 before A8");
    assert.deepEqual(
      bus.sentRequests.filter(request => request.includes("10 81")),
      ["A9 10 81", "A8 10 81"],
      "opens each session only once"
    );
    assert(bus.sentRequests.includes("A9 3E") && bus.sentRequests.includes("A8 3E"), "pings both micros");
    assert(
      bus.sentFrames.every(frame => /^(A9|A8) (02 10 81|01 3E) 00(?: 00)*$/.test(frame)),
      "only session and tester-present frames"
    );
    assert.equal(sends, sendsAtEnd, `${ending}: no frame after the end`);
    assert.equal(busHeldBy(), null, `${ending}: lease released`);
    assert.equal(controller.status(), null, `${ending}: status cleared`);
    console.log(`  ✓ ${ending}: no later frame, no lease, no status`);
  } finally {
    controller.stop();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await checkKeepAwake();
}
