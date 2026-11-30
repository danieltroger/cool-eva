import type { ChargeLimitsView, ChargeLimitView } from "../src/ws.ts";
import { forecastCharge, forecastMinutesToTarget, type ForecastInput } from "../src/charge/forecast.ts";
import { platingLimitAmperes } from "../src/charge/limits/plating.ts";
import { heatLimitAmperes } from "../src/charge/limits/heat.ts";
import { composeLimits, tooHot } from "../src/charge/limits/compose.ts";
import { emptyFuseHistory, appendFuseSample, fuseLimitAmperes } from "../src/charge/limits/fuse.ts";
import { bikeVoltageTaperAmperes } from "../src/charge/limits/bike.ts";
import { CLAMP_FLOOR_C, LIMP_MODE_TEMP_C } from "../src/can/decode-bms.ts";
import { chargeCeiling, uncappedChargeCeiling } from "../public/lib/charge-curve.js";
import { isPlausible } from "../public/lib/bounds.js";
import { fanLimits } from "../src/http/fan.ts";
import { CHARGE_AUTO_REASON_TEXT } from "../src/http/charge-auto.ts";
import { CHARGE_AUTO_REASON, MIN_COMMAND_A } from "../src/charge/auto-curve.ts";
import { FAN_REASON, FAN_TEMPERATURE_INPUT } from "../src/fan/curve.ts";
import { FAN_MODE_CODE } from "../src/fan/auto.ts";
import { FUN_GATE } from "../src/fan/fun.ts";
import { HEARTBEAT_MS } from "../src/ws.ts";
import { CHARGE_INLET_BLOCKER } from "../src/vcu/service-gate.ts";
import { CHARGE_EVIDENCE } from "../src/vcu/charge-session.ts";
import { evaluateServiceGate, type ServiceGateReadings } from "../src/vcu/service-gate.ts";
import { decodeFrame } from "../src/can/decode.ts";
import { parseHexBytes } from "./captured-vcu-records.ts";
import { serviceParameterFixtures } from "./preview-service-parameters.ts";

/** Everything the preview's fixtures take from the service rather than inventing. */
export function serverFacts() {
  return {
    serviceParameters: serviceParameterFixtures(),
    chargeScreens: chargeScreenFixtures(),
    heartbeatMs: HEARTBEAT_MS,
    fanLimits: fanLimits(),
    fanReason: FAN_REASON,
    fanTemperatureInput: FAN_TEMPERATURE_INPUT,
    fanModeCode: FAN_MODE_CODE,
    funGate: FUN_GATE,
    chargeAutoReason: CHARGE_AUTO_REASON,
    chargeAutoReasonText: CHARGE_AUTO_REASON_TEXT,
    chargeAutoFloorAmps: MIN_COMMAND_A,
    // ⚠️ The gate's own sentences. Both were hand-copied into two templates, and one of them
    // was a caption no production code could emit for a fortnight — the fixture-quotes-a-string
    // -the-Pi-cannot-say failure this module exists to stop. `chargingDcEvidence` is built by
    // the rule rather than named, so a reworded meaning() reaches both previews.
    inletBlocker: CHARGE_INLET_BLOCKER,
    chargingDcEvidence: chargeEvidenceMeaning("charge_manager_state", 0x23),
    ridingGate: gateVerdictFor(RIDING_FRAMES),
    // …and the numbers that frame decodes to, so the riding scene's speed and rpm tiles and
    // its gate verdict are one bike. Hand-set tiles beside a derived verdict is the same
    // two-opinions failure one layer down.
    ridingSpeedKmh: gateReading(RIDING_FRAMES, "speed_can_kmh"),
    ridingMotorRpm: gateReading(RIDING_FRAMES, "motor_rpm_can"),
    refusedGate: gateVerdictFor(REFUSED_FRAMES),
  };
}

// The numbers and prose the Pi owns, handed to the design preview's fixtures rather than re-typed
// beside them. Same argument as the DTC tables scripts/build-service-preview.ts already injects:
// a fixture quoting a threshold this Pi does not use is a preview arguing with the bike about what
// the bike does. CHARGE_AUTO_REASON_TEXT's own header calls itself "the ONLY copy of this prose",
// after it was once mirrored by hand into public/views/charge-auto.js.
//
// Its own module because two scripts need the identical object: the builder substitutes it into
// the template, and scripts/check-preview-fixtures.ts type-checks the fixtures against it.

/**
 * The gate's own verdict for a set of real frames, so a scene never hand-writes one.
 *
 * ⚠️ Both scenes that carry a refusal had their blockers typed out by hand, and the riding
 * one was WRONG: a bike at 74 km/h emits seven, the fixture listed four, and the missing
 * `energized` sat between two it kept — a refusal no motorcycle can produce, under a comment
 * claiming it was what evaluateServiceGate builds. Derived here instead, from the same
 * capture bytes scripts/check-service-gate-charging.ts replays.
 */
function gateVerdictFor(frames: [number, string][]) {
  const readings: ServiceGateReadings = {};
  for (const [id, hex] of frames) {
    for (const { key, value } of decodeFrame(id, Buffer.from(parseHexBytes(hex)))) {
      readings[key] = { value, ageMs: 50 };
    }
  }
  return evaluateServiceGate(readings);
}

// capture-20260809-144317-edcdcf23.log at 15:10:00 — the ride out, 74 km/h with the drive
// engaged. capture-20260809-080235-cd40b535.log at 14:37:05 — episode E0, a settled AC state
// with no inlet and no lock. capture-20260803-210802 at 2026-08-04 01:30 — six hours into an
// overnight AC charge, `energized` set and everything else clear.
const RIDING_FRAMES: [number, string][] = [
  [0x102, "00 BE 80 44 94 FF D8 FF"],
  [0x104, "75 B1 02 00 22 05 B2 42"],
];
const REFUSED_FRAMES: [number, string][] = [
  [0x102, "00 02 00 44 94 FF D8 FF"],
  [0x104, "A1 9A 02 00 00 00 00 00"],
  [0x610, "00 00 00 00 F1 05 01 02"],
];

/** One decoded value out of those same frames, so tiles and verdict cannot disagree. */
function gateReading(frames: [number, string][], key: string): number {
  const reading = gateVerdictFor(frames).checks.find(check => check.key === key)?.value;
  if (reading === null || reading === undefined) {
    throw new Error(`preview-server-facts: ${key} does not decode out of the scene's own frames`);
  }
  return reading;
}

/** One evidence rule's sentence for a given reading, or a loud placeholder if the rule moved. */
function chargeEvidenceMeaning(key: string, value: number): string {
  const rule = CHARGE_EVIDENCE.find(candidate => candidate.key === key);
  if (!rule) {
    throw new Error(
      `preview-server-facts: no charge-evidence rule named ${key} — the preview would quote a caption the Pi cannot emit`
    );
  }
  return rule.meaning(value);
}

function chargeScreenFixtures() {
  const starts = [
    ["idle", 46, 23, 20, 18.4, 4000, 80, 340],
    ["cool", 18.4, 23, 19.24, 19.3, 3900, 80, 310],
    ["warm", 20.4, 40.85, 37.73, 22.55, 4000, 80, 318],
    ["hot", 35, 51, 47, 40.2, 4000, 80, 326],
    ["near", 98.35, 56.99, 50.05, 36.7, 4208, 99, 338],
    ["past-target", 88.275, 57.99, 51.21, 41.5, 4170, 80, 338],
  ] as const;
  return Object.fromEntries(
    starts.map(
      ([
        scene,
        socPercent,
        hottestCelsius,
        coldestCelsius,
        coolantInletCelsius,
        highestCellMillivolts,
        targetSocPercent,
        voltage,
      ]) => {
        const reportedHigh =
          hottestCelsius < LIMP_MODE_TEMP_C ? Math.min(hottestCelsius, CLAMP_FLOOR_C) : hottestCelsius;
        const reportedLow =
          hottestCelsius < LIMP_MODE_TEMP_C ? Math.min(coldestCelsius, CLAMP_FLOOR_C) : coldestCelsius;
        const temperature = { hottestPackCelsius: hottestCelsius, outsideCelsius: 20 };
        const fuseHistory = appendFuseSample(emptyFuseHistory(), {
          amperes: 80,
          seconds: Math.max(0, ((socPercent - 10) * 64 * 3600) / (80 * 100)),
        });
        const input: ForecastInput = {
          socPercent,
          hottestCelsius,
          coldestCelsius,
          coolantInletCelsius,
          outsideCelsius: 20,
          reportedTemperatureClamp: { ceilingCelsius: CLAMP_FLOOR_C, releaseCelsius: LIMP_MODE_TEMP_C },
          targetSocPercent,
          bikeSocLimitPercent: 100,
          bikeCeilingAmps: 80,
          riderCeilingAmps: 80,
          fuseHistory,
        };
        const signals: Record<string, [number, string, string]> = {
          soc: [socPercent, "%", "battery"],
          batt_temp_hi: [hottestCelsius, "°C", "battery"],
          batt_temp_lo: [coldestCelsius, "°C", "battery"],
          batt_temp_hi_vcu: [reportedHigh, "°C", "battery"],
          batt_temp_lo_vcu: [reportedLow, "°C", "battery"],
          coolant_in: [coolantInletCelsius, "°C", "coolant"],
          ambient_temp: [20, "°C", "obd"],
          lmu1_cell1_mv: [highestCellMillivolts, "mV", "battery"],
          pack_v: [voltage, "V", "battery"],
          fast_dc_limit_max_a: [80, "A", "charge"],
          fast_dc_target_a: [80, "A", "charge"],
          charge_soc_limit_pct: [100, "%", "charge"],
        };
        for (const [key, [value, unit, group]] of Object.entries(signals)) {
          if (!isPlausible(key, value, unit, group)) throw new Error(`Invalid Charge fixture reading: ${key}`);
        }
        const limits: ChargeLimitView[] = [
          { id: "plating", amps: platingLimitAmperes(coldestCelsius, socPercent), fault: null },
          {
            id: "heat",
            amps: heatLimitAmperes({
              hottestCelsius,
              stateOfChargePercent: socPercent,
              targetStateOfChargePercent: targetSocPercent,
              coolantInletCelsius,
              fanOn: true,
            }),
            fault: null,
          },
          { id: "tooHot", amps: tooHot(hottestCelsius), fault: null },
          { id: "temperatureHold", amps: null, fault: null },
          { id: "fuse", amps: fuseLimitAmperes({ history: fuseHistory, temperature }), fault: null },
          { id: "bikeTemperature", amps: uncappedChargeCeiling(reportedLow, reportedHigh), fault: null },
          {
            id: "nearlyFull",
            amps: bikeVoltageTaperAmperes(
              { highestCellMillivolts, reportedColdestCelsius: reportedLow },
              { targetMillivolts: 4250, overshootMillivolts: 15, currentGain: 225 }
            ),
            fault: null,
          },
          { id: "bikeCeiling", amps: 80, fault: null },
          { id: "station", amps: null, fault: null },
          { id: "riderCeiling", amps: 80, fault: null },
        ];
        const decision = composeLimits(
          limits.flatMap(limit => (limit.amps === null ? [] : [{ id: limit.id, amps: limit.amps }]))
        );
        const requestAmps = Math.max(1, Math.floor(decision.amps));
        const forecast = [...forecastCharge(input)];
        const history = [
          ...forecastCharge({
            ...input,
            socPercent: 10,
            hottestCelsius: scene === "cool" ? 17 : 37,
            coldestCelsius: scene === "cool" ? 15 : 35,
            coolantInletCelsius: scene === "cool" ? 15 : 30,
          }),
        ]
          .filter((sample, index) => index % 2 === 0 && sample.soc < socPercent)
          .map(sample => ({ socPercent: sample.soc, amps: Math.floor(sample.amps), limitId: sample.limitId }));
        history.push({ socPercent, amps: requestAmps, limitId: decision.bindingId });
        const view: ChargeLimitsView = {
          bindingId: decision.bindingId,
          requestAmps,
          targetSocPercent,
          limits: limits.map(limit => ({ ...limit, amps: limit.amps === null ? null : Math.round(limit.amps) })),
          history,
          forecast: {
            points: forecast.map(sample => ({ socPercent: sample.soc, amps: sample.amps, limitId: sample.limitId })),
            minutesToTarget: forecastMinutesToTarget(forecast, targetSocPercent, decision.bindingId),
          },
        };
        return [
          scene,
          {
            view,
            signals,
            requestAmps,
            highestCellMillivolts,
            stockCurrent: Math.floor(chargeCeiling(coldestCelsius, hottestCelsius) ?? 0),
          },
        ] as const;
      }
    )
  );
}
