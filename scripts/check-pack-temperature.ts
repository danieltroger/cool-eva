import assert from "node:assert/strict";
import { CLAMP_FLOOR_C, LIMP_MODE_TEMP_C } from "../src/can/decode-bms.ts";
import type { DecodedValue } from "../src/can/frame.ts";
import { configurePackTemperature, resolvePackTemperatures } from "../src/can/pack-temperature.ts";

// Synthetic decoded frames exercise the monitor without opening a CAN socket.
assert.equal(CLAMP_FLOOR_C, 28);
assert.equal(LIMP_MODE_TEMP_C, 58);

const warnings: string[] = [];
const errors: string[] = [];
const originalWarn = console.warn;
const originalError = console.error;
console.warn = (...values: unknown[]) => warnings.push(values.map(String).join(" "));
console.error = (...values: unknown[]) => errors.push(values.map(String).join(" "));
try {
  for (const temperature of [27, 28, 29, 34, 35, 54, 55, 57, 58, 59]) {
    configurePackTemperature(true);
    warnings.length = 0;
    for (let frame = 0; frame < 3; frame += 1) {
      sendThermalFrame(temperature, 0);
    }
    const expectsWarning = temperature > 28 && temperature < 58;
    assert.equal(warnings.length, expectsWarning ? 1 : 0, `open gate at ${temperature} °C`);
    if (expectsWarning) {
      assert.match(warnings[0], /above the 28 °C clamp floor and below the 58 °C release/);
      assert.match(warnings[0], /true − 58/);
    }

    configurePackTemperature(true);
    warnings.length = 0;
    for (let frame = 0; frame < 3; frame += 1) {
      sendThermalFrame(temperature, 255);
    }
    assert.equal(warnings.length, 0, `closed gate at ${temperature} °C`);
  }

  for (const boundary of [28, 58]) {
    configurePackTemperature(true);
    warnings.length = 0;
    sendThermalFrame(57, 0);
    sendThermalFrame(57, 0);
    assert.equal(warnings.length, 0, "two frames do not meet the persistence threshold");
    sendThermalFrame(boundary, 0);
    sendThermalFrame(57, 0);
    assert.equal(warnings.length, 0, `${boundary} °C resets the consecutive-frame count`);
    sendThermalFrame(57, 0);
    sendThermalFrame(57, 0);
    assert.equal(warnings.length, 1, "three consecutive in-band frames warn once");
    sendThermalFrame(57, 0);
    assert.equal(warnings.length, 1, "the warning remains one-shot");
  }

  configurePackTemperature(true);
  warnings.length = 0;
  for (let frame = 0; frame < 3; frame += 1) {
    sendThermalFrame(57, 254);
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /check batt_temp_hi_vcu against 28/);

  configurePackTemperature(false);
  sendThermalFrame(57, 255);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /up to 29 °C under the bounded clamp, at a true 57 °C/);
} finally {
  console.warn = originalWarn;
  console.error = originalError;
  configurePackTemperature(false);
}

console.log(
  "✓ the 28/58 °C clamp monitor covers both boundaries, persistence, one-shot warnings and diagnostic values"
);

function sendThermalFrame(temperature: number, gate: number): void {
  const decoded: DecodedValue[] = [
    { key: "batt_temp_hi", value: temperature },
    { key: "clamp_gate", value: gate },
  ];
  assert.equal(resolvePackTemperatures(0x660, Buffer.alloc(8), decoded), decoded, "monitoring does not alter readings");
}
