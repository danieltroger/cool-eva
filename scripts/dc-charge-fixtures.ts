import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

export async function loadDcChargeFixtures(): Promise<DcChargeSession[]> {
  const compressed = await readFile(new URL("./fixtures/dc-charges.json.gz", import.meta.url));
  const sessions: unknown = JSON.parse((await decompress(compressed)).toString("utf8"));
  if (
    !Array.isArray(sessions) ||
    sessions.some(
      session => session === null || typeof session !== "object" || SESSION_KEYS.some(key => !(key in session))
    )
  ) {
    throw new Error("Malformed DC charge fixture: expected an array of sessions with the documented keys");
  }
  return sessions as DcChargeSession[];
}

export interface DcChargeSession {
  id: string;
  date: string;
  durationMs: number;
  parameters: { targetMillivolts: number; overshootMillivolts: number; currentGain: number } | null;
  outsideCelsius: number;
  samples: DcChargeSample[];
  thermalBlocks: DcChargeThermalBlock[];
}

export interface DcChargeSample {
  atMs: number;
  segmentElapsedMs: number;
  segmentRemainingMs: number;
  currentGapMs: number | null;
  pack_a: number | null;
  soc: number | null;
  batt_temp_hi: number | null;
  batt_temp_lo: number | null;
  batt_temp_hi_vcu: number | null;
  batt_temp_lo_vcu: number | null;
  cell_max_mv: number | null;
  coolant_in: number | null;
  ambient_temp: number | null;
  fan_duty_pct: number | null;
  fast_dc_target_a: number | null;
  fast_dc_limit_a: number | null;
  fast_dc_limit_max_a: number | null;
  dc_charge_limit_selected_a: number | null;
  charge_manager_state: number | null;
}

export interface DcChargeThermalBlock {
  initial: Pick<DcChargeSample, "batt_temp_hi" | "batt_temp_lo" | "coolant_in">;
  samples: (Pick<DcChargeSample, "atMs" | "soc" | "batt_temp_hi" | "batt_temp_lo" | "coolant_in" | "fan_duty_pct"> & {
    rmsCurrentAmps: number | null;
  })[];
}

const SESSION_KEYS = ["id", "date", "durationMs", "parameters", "outsideCelsius", "samples", "thermalBlocks"];
const decompress = promisify(gunzip);
