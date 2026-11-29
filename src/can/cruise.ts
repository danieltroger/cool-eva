import type { DecodedValue } from "./frame.ts";

export const CRUISE_REPLY_CAN_ID = 0x121;

/** Last confirmed set speed, reported only when cruise is set or adjusted. */
export function decodeCruiseFrame(data: Buffer): DecodedValue[] {
  if (data.length !== 8 || data[1] !== 0xff) return [];
  for (let byteIndex = 4; byteIndex < 8; byteIndex++) {
    if (data[byteIndex] !== 0) return [];
  }

  // The two acknowledgements put the speed in different bytes. Requests and
  // unsuccessful replies must not overwrite it. See docs/can-0x121-cruise.md.
  if (data[0] === 0x1b && data[2] === 0xaa) {
    return [{ key: "cruise_set_speed_kmh", value: data[3] }];
  }
  if (data[0] === 0x1d && data[3] === 0) {
    return [{ key: "cruise_set_speed_kmh", value: data[2] }];
  }
  return [];
}
