import assert from "node:assert/strict";
import { boundsFor, isPlausible } from "../public/lib/bounds.js";
import { ON_DEMAND_KEYS } from "../public/lib/generated-bounds.js";
import { CRUISE_REPLY_CAN_ID, decodeCruiseFrame } from "../src/can/cruise.ts";
import { STREAM_IDS, decodeFrame } from "../src/can/decode.ts";
import { SIGNALS } from "../src/can/registry.ts";
import { CAPTURED_CRUISE_REPLIES } from "./captured-cruise-replies.ts";

export function checkCruiseDecode(): void {
  let setCount = 0;
  let stepCount = 0;
  for (const sequence of CAPTURED_CRUISE_REPLIES) {
    let previousTarget: number | undefined;
    for (const captured of sequence) {
      const [requestHex, replyHex, speedText] = captured.split(" ");
      const request = Buffer.from(requestHex, "hex");
      const reply = Buffer.from(replyHex, "hex");
      const decoded = decodeCruiseFrame(reply);
      assert.equal(decoded.length, 1, captured);
      assert.equal(decoded[0].key, "cruise_set_speed_kmh", captured);
      assert.deepEqual(decodeFrame(CRUISE_REPLY_CAN_ID, reply), decoded);
      assert.deepEqual(decodeFrame(0x120, request), []);

      const target = decoded[0].value;
      if (request[0] === 0x9b) {
        assert.ok(Math.abs(target - Number(speedText)) <= 1, `set speed versus independent speed: ${captured}`);
        setCount++;
      } else {
        assert.equal(request[0], 0x9d);
        assert.ok(previousTarget !== undefined, "a step needs an earlier captured set event");
        assert.ok(request[2] === 0xaa || request[2] === 0x55);
        const expectedStep = request[2] === 0xaa ? 1 : -1;
        assert.equal(target, previousTarget + expectedStep, `adjustment versus request: ${captured}`);
        stepCount++;
      }
      previousTarget = target;
    }
  }
  assert.equal(setCount, 43);
  assert.equal(stepCount, 205);

  assert.deepEqual(decodeFrame(CRUISE_REPLY_CAN_ID, bytes("1B FF AA 81 00 00 00 00")), [
    { key: "cruise_set_speed_kmh", value: 129 },
  ]);
  assert.deepEqual(decodeFrame(CRUISE_REPLY_CAN_ID, bytes("1D FF 82 00 00 00 00 00")), [
    { key: "cruise_set_speed_kmh", value: 130 },
  ]);
  checkRejectedFrames();
  checkSignalMetadata();
  console.log(
    `PASS: ${setCount} captured set replies and ${stepCount} captured adjustments, framing, routing and metadata`
  );
}

function checkRejectedFrames(): void {
  const good = bytes("1B FF AA 81 00 00 00 00");
  for (let length = 0; length < 8; length++) {
    assert.deepEqual(decodeCruiseFrame(good.subarray(0, length)), []);
  }
  assert.deepEqual(decodeCruiseFrame(Buffer.concat([good, Buffer.from([0])])), []);
  for (const byteIndex of [1, 4, 5, 6, 7]) {
    const changed = Buffer.from(good);
    changed[byteIndex] ^= 1;
    assert.deepEqual(decodeCruiseFrame(changed), [], `changed structural byte ${byteIndex}`);
  }
  // Constructed refusals and unobserved opcodes test rejection, not field identification.
  for (const hex of [
    "1B FF 55 81 00 00 00 00",
    "9B FF AA 81 00 00 00 00",
    "9D FF 82 00 00 00 00 00",
    "1D FF 82 01 00 00 00 00",
    "1C FF AA 81 00 00 00 00",
    "2C FF 50 00 00 00 00 00",
    "18 FF 4B 01 4B 00 00 00",
    "1A FF 07 01 0F 00 00 00",
    "16 FF 01 00 00 00 00 00",
  ]) {
    assert.deepEqual(decodeCruiseFrame(bytes(hex)), [], hex);
  }
  assert.deepEqual(decodeFrame(CRUISE_REPLY_CAN_ID, bytes("18 FF 4B 01 4B 00 00 00")), [
    { key: "dc_charge_limit_selected_a", value: 75 },
  ]);
  assert.deepEqual(decodeFrame(CRUISE_REPLY_CAN_ID, bytes("2C FF 50 00 00 00 00 00")), [
    { key: "charge_soc_limit_pct", value: 80 },
  ]);
}

function checkSignalMetadata(): void {
  assert.ok(STREAM_IDS.includes(CRUISE_REPLY_CAN_ID), "the kernel filter must admit cruise replies");
  const signal = SIGNALS.find(entry => entry.key === "cruise_set_speed_kmh");
  assert.ok(signal, "the logger must register the decoded signal");
  assert.equal(signal.source, "stream");
  assert.equal(signal.unit, "km/h");
  assert.equal(signal.group, "drive");
  assert.equal(signal.deadband ?? 0, 0, "every set-speed change must log");
  assert.equal(signal.onDemand, true, "silence between acknowledgements is expected");
  assert.ok(ON_DEMAND_KEYS.includes(signal.key), "browser event metadata must be regenerated");
  assert.deepEqual(boundsFor(signal.key, signal.unit, signal.group), [30, 160]);
  for (const target of [30, 129, 160]) {
    assert.ok(isPlausible(signal.key, target, signal.unit, signal.group));
  }
  for (const target of [0, 29, 161, 255]) {
    assert.equal(isPlausible(signal.key, target, signal.unit, signal.group), false);
  }
  const invalid = decodeCruiseFrame(bytes("1D FF FF 00 00 00 00 00"));
  assert.equal(invalid[0].value, 255, "a bad reading must reach the fault gate, never be clamped");
}

function bytes(hex: string): Buffer {
  return Buffer.from(hex.replaceAll(" ", ""), "hex");
}

checkCruiseDecode();
