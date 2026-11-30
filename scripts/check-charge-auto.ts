import {
  AMPS_PER_KELVIN,
  type ChargeAutoDecision,
  CHARGE_AUTO_REASON,
  CLIFF_C,
  MAX_STEP_A,
  MIN_COMMAND_A,
  MIN_STEP_A,
  QUANTISATION_K,
  REACTION_MIN,
  TARGET_C,
  decideChargeCurrent,
  type ChargeAutoInput,
} from "../src/charge/auto-curve.ts";
import {
  estimateHeatingRate,
  minutesSinceNewestSample,
  RATE_MIN_SPAN_MS,
  RATE_WINDOW_MS,
  type TemperatureSample,
} from "../src/charge/rate.ts";
import {
  estimateSocRate,
  sessionAheadMinutes,
  SOC_MAX_AGE_MS,
  TAPER_KNEE_SOC,
  type SocSample,
} from "../src/charge/soc.ts";
import {
  COLD_PLANTS,
  CROSSING_GRID,
  FULL_CURRENT_A,
  PLANTS,
  RECOVERY_PLANT,
  REPLAY_SESSIONS,
  SAWTOOTH_MIN_PER_POINT,
  TAPER_GRID,
  minutesPerPointAt,
  replayCharge,
} from "./charge-auto-plant.ts";
import { boundsFor } from "../public/lib/bounds.js";
import {
  SEPTEMBER_18_EPISODE as HISTORICAL_SEPTEMBER_18_EPISODE,
  SEPTEMBER_18_STALL as HISTORICAL_SEPTEMBER_18_STALL,
  SEPTEMBER_18_STALL_TICKS,
  SEPTEMBER_18_TICKS,
  COOLING_AT_53_MS,
  COOLING_EPISODE as HISTORICAL_COOLING_EPISODE,
  DRIFTING_AT_53_MS,
  DRIFTING_EPISODE as HISTORICAL_DRIFTING_EPISODE,
  SEPTEMBER_9_AT_45A_MS,
  SEPTEMBER_9_EPISODE as HISTORICAL_SEPTEMBER_9_EPISODE,
  SEPTEMBER_9_RATCHET_MS,
  SEPTEMBER_13_EPISODE as HISTORICAL_SEPTEMBER_13_EPISODE,
  SEPTEMBER_13_REQUEST_A,
  SEPTEMBER_13_SOC,
  SEPTEMBER_13_TICKS,
} from "./charge-auto-episode.ts";
import { REASON_RIDER, toggleAction } from "../public/views/charge-auto.js";
import { CHARGE_AUTO_REASON_TEXT } from "../src/http/charge-auto.ts";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { CHARGE_MANAGER_STATE_DC } from "../src/fan/curve.ts";
import { defineSignals, latestValue, record } from "../src/can/signals.ts";
import { SIGNALS } from "../src/can/registry.ts";
import { AUTO_TICK_MS, startChargeAutomatic } from "../src/charge/auto.ts";
import { createVcuWriteRunner } from "../src/vcu/write-runner.ts";
import { mock } from "node:test";
import assert from "node:assert/strict";
import { ARCHIVE_SESSIONS } from "./charge-archive-sessions.ts";
import { replayOpenLoop } from "./charge-auto-archive.ts";
import { temperatureHold } from "../src/charge/limits/temperature-hold.ts";

// The automatic DC charge-current controller, driven through the three real stops of 2026-09-07 and
// a spread of weather it never saw. On a laptop, with no bike.
//
//   node --experimental-strip-types scripts/check-charge-auto.ts
//
// Run by `npm test` via scripts/run-checks.ts. Takes no arguments.
//
// ⚠️ WHAT THIS CAN AND CANNOT SHOW. The plant is the two-anchor thermal model the controller is
// designed NOT to depend on, so §3 proves the rule behaves across a 4× spread of cooling — the
// "works for one day's b" failure it exists to avoid — and proves nothing about the real bike. Only
// a live charge does that. §4 is the assertion a BROKEN controller fails, because §3's guarantees
// are comparison-principle theorems that a controller stuck at the ceiling would also satisfy.

const failures: string[] = [];

// These boundary fixtures preserve the archived slopes and timing, translated from the
// historical 54 °C target. They are synthetic inputs at the current target, not new measurements.
const HISTORICAL_TARGET_C = 54;
const TARGET_SHIFT_C = TARGET_C - HISTORICAL_TARGET_C;
const SEPTEMBER_18_EPISODE = atCurrentTarget(HISTORICAL_SEPTEMBER_18_EPISODE);
const SEPTEMBER_18_STALL = atCurrentTarget(HISTORICAL_SEPTEMBER_18_STALL);
const COOLING_EPISODE = atCurrentTarget(HISTORICAL_COOLING_EPISODE);
const DRIFTING_EPISODE = atCurrentTarget(HISTORICAL_DRIFTING_EPISODE);
const SEPTEMBER_9_EPISODE = atCurrentTarget(HISTORICAL_SEPTEMBER_9_EPISODE);
const SEPTEMBER_13_EPISODE = atCurrentTarget(HISTORICAL_SEPTEMBER_13_EPISODE);

/** A live DC session with everything present, for the fail-safe cases to knock out one at a time. */
const HEALTHY: ChargeAutoInput = {
  enabled: true,
  packTemperatureC: 51,
  packTemperatureAgeMs: 100,
  packTemperaturePlausible: true,
  chargeManagerState: 0x23,
  chargeManagerStateAgeMs: 100,
  ceilingAmps: 75,
  commandedAmps: null,
  riderOverride: false,
  // ⚠️ The ring ENDS on the reading. Both come from `batt_temp_hi`, so a base fixture whose ring
  // says 54 while it claims 51 is the shape `decideOnRing` below exists to forbid, one spread away.
  samples: climbing(45, 51),
  // ⚠️ NO SOC, deliberately, and every section before §15 inherits it. src/charge/soc.ts answers
  // null without one, which leaves the shipped reaction horizon in place — so the fourteen sections
  // this fixture already served are byte-identical to what they asserted before the veto existed,
  // and that is itself the demonstration that an absent SOC changes nothing.
  socPercent: null,
  socAgeMs: null,
  socSamples: [],
  requestedAmps: null,
  // ⚠️ NOTHING COMMANDED YET, deliberately, and every section before §20 inherits it: with no last
  // command there is nothing for the pace to measure against, so those fixtures are byte-identical
  // to what they asserted before it existed — which is itself the demonstration that a first
  // command is never paced. The sections that exercise the pace set both fields explicitly.
  lastCommandAtMs: null,
  nowMs: 700_000,
};

// ── §1 every fail-safe holds, and none of them commands ────────────────────
//
// ⚠️ The whole safety posture: an unknown NEVER produces a current. The bike then charges exactly
// as it does today, so the controller can only improve on the status quo and never worsen it.
const FAIL_SAFE: { name: string; over: Partial<ChargeAutoInput>; reason: number }[] = [
  { name: "switched off", over: { enabled: false }, reason: CHARGE_AUTO_REASON.DISABLED },
  { name: "rider moved the dial", over: { riderOverride: true }, reason: CHARGE_AUTO_REASON.RIDER },
  { name: "AC session", over: { chargeManagerState: 0x02 }, reason: CHARGE_AUTO_REASON.NOT_DC },
  { name: "no session at all", over: { chargeManagerState: null }, reason: CHARGE_AUTO_REASON.NOT_DC },
  { name: "session state stale", over: { chargeManagerStateAgeMs: 9_000 }, reason: CHARGE_AUTO_REASON.NOT_DC },
  { name: "temperature stale", over: { packTemperatureAgeMs: 9_000 }, reason: CHARGE_AUTO_REASON.NO_TEMPERATURE },
  { name: "temperature missing", over: { packTemperatureC: null }, reason: CHARGE_AUTO_REASON.NO_TEMPERATURE },
  {
    name: "temperature implausible",
    over: { packTemperaturePlausible: false },
    reason: CHARGE_AUTO_REASON.NO_TEMPERATURE,
  },
  { name: "no DC ceiling", over: { ceilingAmps: null }, reason: CHARGE_AUTO_REASON.NO_CEILING },
];
for (const guard of FAIL_SAFE) {
  const decision = decideChargeCurrent({ ...HEALTHY, ...guard.over });
  if (decision.kind !== "hold" || decision.reason !== guard.reason) {
    failures.push(`§1 ${guard.name}: got ${JSON.stringify(decision)}, expected a hold with reason ${guard.reason}`);
  }
}

// ── §2 the rate estimator, and the case that nearly shipped ────────────────
//
// ⚠️ "Too few readings to fit a slope" is NOT "no information": the sensor is whole degrees, so it
// bounds the rate. An earlier design read it as an absence and descended on a pack that was stable,
// BECAUSE it was stable.
const flat = estimateHeatingRate(steady(51, RATE_WINDOW_MS), RATE_WINDOW_MS);
if (flat.kind !== "not-rising") {
  failures.push(
    `§2 a pack sitting still for the whole window reads ${flat.kind}, not "not-rising" — a bound on the MAGNITUDE ` +
      `spent as a heating rate is #276, and it is what made the setpoint unreachable from below`
  );
}
// ⚠️ The bound's VALUE, two-sided, asserted where the estimator still returns one — a window whose
// reading actually ROSE. Only checking it is not too loose misses the dangerous direction: an
// optimistic bound understates how fast the pack may be moving, and the controller then thinks it
// has more time than it does.
//
// ⚠️ AND NOT BEHIND A `kind` GUARD. Written as `if (rate.kind === "bounded") { …assert… }` it stops
// asserting the moment the classification changes — which is exactly what happened to this line
// when `not-rising` split off, and is the "assertion that cannot fail" shape this file keeps
// rediscovering. A wrong kind must make the comparison fail, so it goes through NaN.
const risingBound = estimateHeatingRate(
  [
    { atMs: 100_000, celsius: 51 },
    { atMs: 200_000, celsius: 52 },
  ],
  400_000
);
const expectedBound = (2 * 60_000) / RATE_MIN_SPAN_MS;
const measuredBound = risingBound.kind === "bounded" ? risingBound.perMinute : Number.NaN;
if (!(Math.abs(measuredBound - expectedBound) <= 1e-9)) {
  failures.push(
    `§2 two distinct readings rising over ${RATE_MIN_SPAN_MS / 60_000} min should bound the rate at ` +
      `${expectedBound.toFixed(3)} K/min, got ${JSON.stringify(risingBound)} — an optimistic bound is the unsafe direction`
  );
}
// ⚠️ THE DIRECTION SPLIT ITSELF (#276). The same two readings the other way up are not evidence of
// heating: spending that bound as a rate is what charged a cooling pack 0.2 K/min of phantom climb
// at 17:24 on 2026-09-18 and answered the give-back with 1 A a tick.
const fallingBound = estimateHeatingRate(
  [
    { atMs: 100_000, celsius: 52 },
    { atMs: 200_000, celsius: 51 },
  ],
  400_000
);
if (fallingBound.kind !== "not-rising") {
  failures.push(
    `§2 a window whose only movement was DOWNWARD reads ${JSON.stringify(fallingBound)} — a bound is evidence of ` +
      `heating only in the direction the reading actually went`
  );
}
// ⚠️ And that a bound is USED. Treating it as "no rate" downstream would quietly undo the fix it
// exists to be: this pack has a bound that says it reaches the cliff inside the horizon.
// Two distinct degrees across five minutes bounds the rate at 0.4 K/min, which puts a pack 3 K
// from the cliff 7.5 minutes away — inside the horizon.
const boundedClosing = decideOnRing(
  [
    { atMs: 100_000, celsius: TARGET_C - 3 },
    { atMs: 200_000, celsius: TARGET_C - 2 },
  ],
  400_000,
  70
);
if (boundedClosing.kind !== "command" || boundedClosing.reason !== CHARGE_AUTO_REASON.CLOSING) {
  failures.push(
    `§2 a bounded rate that puts the cliff inside the horizon must still close: got ${JSON.stringify(boundedClosing)}`
  );
}
// ⚠️ The deadband, BOTH SIDES, and expressed in headroom rather than in amps — 0.5 K is 1 A at a
// gain of 2 and 4 A at a gain of 8, so an amps-shaped assertion would silently mean something
// different for every candidate in the sweep. One-sided passes with the deadband deleted, which is
// why just-outside is asserted too: without it every tick either steps up or down and the current
// oscillates for the whole charge while "never crosses the cliff" stays true.
for (const probe of [
  { name: "inside", headroomKelvin: QUANTISATION_K * 0.5, expectHold: true },
  { name: "just outside", headroomKelvin: QUANTISATION_K * 1.5, expectHold: false },
]) {
  // Pick the rate that puts the pack exactly `headroomKelvin` below the setpoint one reaction away.
  const temperature = TARGET_C - 4;
  const perMinute = (TARGET_C - temperature - probe.headroomKelvin) / REACTION_MIN;
  const decision = decideOnRing(atRate(temperature, perMinute), RATE_WINDOW_MS, 60);
  const held = decision.kind === "hold";
  if (held !== probe.expectHold) {
    failures.push(
      `§2 ${probe.headroomKelvin.toFixed(2)} K of headroom is ${probe.name} the ${QUANTISATION_K} K deadband, so the ` +
        `rule must ${probe.expectHold ? "hold" : "act"}: got ${JSON.stringify(decision)}`
    );
  }
}

// ── §2b ⚠️ THE SILENCE CAP — the defect behind 45 A at a reading of 51 °C ──
//
// A least-squares slope is fitted to the SAMPLES, and a whole-degree sensor emits none while it
// sits still — so a pack that climbs fast and then flattens keeps reporting the steep slope. The
// silence is itself a bound: unmoved for `t` minutes means under `1/t` K/min.
const staleSlope = estimateHeatingRate(SEPTEMBER_9_EPISODE, SEPTEMBER_9_RATCHET_MS);
const silence = minutesSinceNewestSample(SEPTEMBER_9_EPISODE, SEPTEMBER_9_RATCHET_MS);
if (silence === null || Math.abs(silence - 7.683) > 0.01) {
  failures.push(`§2b the 2026-09-09 fixture should be silent for 7.68 min at the ratchet tick, got ${silence}`);
}
if (staleSlope.kind !== "rate" || silence === null || staleSlope.perMinute > 1 / silence + 1e-9) {
  failures.push(
    `§2b the fitted slope was not capped by the silence: got ${JSON.stringify(staleSlope)} with the reading ` +
      `unmoved for ${silence?.toFixed(2)} min, which alone bounds the rate at ${silence ? (1 / silence).toFixed(3) : "?"}`
  );
}
// ⚠️ BOTH SIDES OF THE BOUND. A reading that has not moved cannot have moved DOWN a degree either,
// so a stale COOLING slope is exactly as expired as a stale heating one — and capping only the
// heating side lets it through as free headroom and RAISES the current. Measured before the fix:
// a −1 K/min slope survived 7 min of silence (where the bound is 0.143) and jumped 50 → 65 A, a
// full MAX_STEP_A, at a reading of 53 where the rule it replaces holds.
const staleCooling = [
  { atMs: 0, celsius: 56 },
  { atMs: 60_000, celsius: 55 },
  { atMs: 120_000, celsius: 54 },
  { atMs: 180_000, celsius: 53 },
];
const coolingSilence = minutesSinceNewestSample(staleCooling, 600_000);
const cappedCooling = estimateHeatingRate(staleCooling, 600_000);
if (cappedCooling.kind !== "rate" || coolingSilence === null || cappedCooling.perMinute < -1 / coolingSilence - 1e-9) {
  failures.push(
    `§2b a stale COOLING slope was not capped by the silence: got ${JSON.stringify(cappedCooling)} with the reading ` +
      `unmoved for ${coolingSilence?.toFixed(2)} min, which bounds the rate at ±${coolingSilence ? (1 / coolingSilence).toFixed(3) : "?"}. ` +
      `An uncapped negative slope reads as free headroom and raises the current.`
  );
}
// And that the DECISION follows: the step must be sized by the bound, not by the expired slope.
const onStaleCooling = decideOnRing(staleCooling, 600_000, 50);
if (onStaleCooling.kind === "command" && onStaleCooling.amps - 50 >= MAX_STEP_A) {
  failures.push(
    `§2b a pack whose reading has not moved for ${coolingSilence?.toFixed(1)} min was raised by ` +
      `${onStaleCooling.amps - 50} A on the strength of a slope the silence has expired`
  );
}

// ⚠️ And that the cap only ever LOWERS: §2's `climbingRate` above recovers 0.6 K/min from a pack
// whose reading is still ticking, which is the same assertion — the bound there is large and must
// leave the fitted slope untouched, or this would flatten a genuinely climbing pack.
const early = estimateHeatingRate(climbing(48, 50).slice(0, 3), 40_000);
if (early.kind !== "unknown") {
  failures.push(`§2 ${RATE_MIN_SPAN_MS / 1000} s of history should read unknown, got ${early.kind}`);
}
const climbingRate = estimateHeatingRate(climbing(45, 51), 600_000);
if (climbingRate.kind !== "rate" || Math.abs(climbingRate.perMinute - 0.6) > 0.15) {
  failures.push(`§2 a 6 K climb over 10 min should read ≈0.6 K/min, got ${JSON.stringify(climbingRate)}`);
}
// ⚠️ The saw-tooth must not drive the controller: it is a 1-3 min transient at the hottest cell, and
// a rate fitted to it over-predicts the bulk climb by 3.5×.
const sawtooth = estimateHeatingRate(sawtoothAround(TARGET_C), 600_000);
if (sawtooth.kind === "rate" && Math.abs(sawtooth.perMinute) > 0.2) {
  failures.push(
    `§2 a saw-toothing pack with no bulk drift reads ${sawtooth.perMinute.toFixed(2)} K/min — the oscillation is ` +
      `driving the estimate, which is the trap this window exists to avoid`
  );
}

// ── §3 the replays, across four plants ─────────────────────────────────────
//
// A1: never peaks above the do-nothing baseline. A2: never causes a crossing the baseline did not
// have. Both hold for every session × plant, and the time cost is REPORTED rather than assumed away.
let worstPenalty = -Infinity;
let bestSaving = Infinity;
for (const session of REPLAY_SESSIONS) {
  for (const plant of PLANTS) {
    const setup = {
      arrivalC: session.arrivalC,
      ambientC: session.ambientC + plant.ambientOffset,
      fromSoc: session.fromSoc,
      toSoc: session.toSoc,
      cooling: plant.cooling,
    };
    const baseline = replayCharge({ ...setup, control: false });
    const controlled = replayCharge(setup);
    if (controlled.peakC > baseline.peakC + 1e-9) {
      failures.push(
        `§3 ${session.name}/${plant.name}: controller peaks ${controlled.peakC.toFixed(2)} °C against a baseline ` +
          `${baseline.peakC.toFixed(2)} °C — it must never make the pack hotter`
      );
    }
    if (controlled.peakC >= CLIFF_C && baseline.peakC < CLIFF_C) {
      failures.push(`§3 ${session.name}/${plant.name}: controller crosses ${CLIFF_C} °C where doing nothing did not`);
    }
    worstPenalty = Math.max(worstPenalty, controlled.minutes - baseline.minutes);
    bestSaving = Math.min(bestSaving, controlled.minutes - baseline.minutes);
  }
}
// Bounded, not zero: buying "never crosses the cliff" costs time on the stops that would have got
// away with it. The bound is what stops that cost growing unnoticed.
if (worstPenalty > 6) {
  failures.push(`§3 worst time cost is ${worstPenalty.toFixed(1)} min, over the 6 min bound`);
}

// ── §4 ⚠️ THE ASSERTION A BROKEN CONTROLLER FAILS ──────────────────────────
//
// §3's two properties are comparison-principle theorems: a controller stuck at the ceiling satisfies
// both, trivially, by being the baseline. This kills that one — the DC2 speedup needs the cliff
// avoided, which the baseline cannot do.
//
// ⚠️ It is NOT sufficient on its own, and the comment here used to claim it was. A controller stuck
// at a flat 38-41 A also passes; a flat 40 A even saves MORE on DC2 than the real one. What kills a
// constant is §4b (it would throttle a cold pack that needed nothing), §3's time bound and §6's
// coverage. Read the four together.
const dc2 = REPLAY_SESSIONS[1];
const dc2Setup = { arrivalC: dc2.arrivalC, ambientC: dc2.ambientC, fromSoc: dc2.fromSoc, toSoc: dc2.toSoc };
const dc2Baseline = replayCharge({ ...dc2Setup, control: false });
const dc2Real = replayCharge(dc2Setup);
const saved = dc2Baseline.minutes - dc2Real.minutes;
if (saved < 3.5) {
  failures.push(`§4 DC2 saves only ${saved.toFixed(1)} min against the baseline; the 57/58 °C replay must save ≥3.5`);
}
if (dc2Real.peakC >= CLIFF_C) {
  failures.push(`§4 DC2 still reaches ${dc2Real.peakC.toFixed(2)} °C — the controller did not hold it under the cliff`);
}
for (const stuck of [72.6, MIN_COMMAND_A]) {
  const broken = replayCharge({ ...dc2Setup, stuckAt: stuck });
  if (dc2Baseline.minutes - broken.minutes >= 3.5 && broken.peakC < CLIFF_C) {
    failures.push(
      `§4 a controller stuck at ${stuck} A also passes — §4 is not discriminating and the check proves nothing`
    );
  }
}

// ── §4b ⚠️ THE CASE WHERE DOING NOTHING IS THE RIGHT ANSWER ────────────────
//
// On a cold day full current never reaches the cliff, so a correct controller LEAVES IT ALONE.
// Without this the check cannot see over-throttling at all: under the fitted constants every stop
// in REPLAY_SESSIONS eventually reaches the cliff whatever happens, so a controller that throttles a
// charge it should not have is unrepresentable — six mutations survived until this was added, and
// the approved plan (#142 §3.7 item 7) asked for it and it was dropped.
for (const cold of COLD_PLANTS) {
  const setup = { arrivalC: cold.arrivalC, ambientC: cold.ambientC, fromSoc: 20, toSoc: 80, cooling: cold.cooling };
  const baseline = replayCharge({ ...setup, control: false });
  const controlled = replayCharge(setup);
  if (baseline.peakC >= CLIFF_C) {
    failures.push(
      `§4b "${cold.name}" is not actually a cold plant — full current peaks at ${baseline.peakC.toFixed(1)} °C`
    );
  }
  const capped = [...controlled.reasons.entries()]
    .filter(([reason]) => reason !== CHARGE_AUTO_REASON.NO_HISTORY && reason !== CHARGE_AUTO_REASON.SETTLED)
    .reduce((total, [, count]) => total + count, 0);
  if (capped > 0) {
    failures.push(
      `§4b "${cold.name}": the controller acted ${capped} time(s) on a charge that never approaches the cliff — ` +
        `it must leave a cold pack alone`
    );
  }
  if (controlled.minutes > baseline.minutes + 0.1) {
    failures.push(
      `§4b "${cold.name}": ${(controlled.minutes - baseline.minutes).toFixed(1)} min slower than doing nothing, ` +
        `on a charge where doing nothing was right`
    );
  }
}

// ── §5 the floor is above the point where acting is worse than not ─────────
//
// m11: this is the single knob. Break-even against the saw-tooth's measured duty-weighted mean.
const breakEven = minutesPerPointAt(1) / SAWTOOTH_MIN_PER_POINT;
if (minutesPerPointAt(MIN_COMMAND_A) >= SAWTOOTH_MIN_PER_POINT) {
  failures.push(
    `§5 MIN_COMMAND_A = ${MIN_COMMAND_A} A takes ${minutesPerPointAt(MIN_COMMAND_A).toFixed(3)} min/SOC-point, ` +
      `no better than the ${SAWTOOTH_MIN_PER_POINT} the cliff itself averages — capping there is worse than doing nothing`
  );
}
if (MIN_COMMAND_A < breakEven) {
  failures.push(`§5 MIN_COMMAND_A = ${MIN_COMMAND_A} A is under the ${breakEven.toFixed(1)} A break-even`);
}

// ── §6 no branch is dead, and the constants stay coupled ───────────────────
const exercised = new Set<number>();
for (const session of REPLAY_SESSIONS) {
  for (const reason of replayCharge({ ...session }).reasons.keys()) {
    exercised.add(reason);
  }
}
// ⚠️ CLEAR lives only here: the 2026-09-07 stops all stay hot once throttled, so nothing in them
// ever earns current back. A controller that only ratchets down would otherwise pass everything.
const recovery = replayCharge({ ...RECOVERY_PLANT, fromSoc: 20, toSoc: 80 });
for (const reason of recovery.reasons.keys()) {
  exercised.add(reason);
}
// ⚠️ PROPORTIONALITY, not a distinct-command count. Counting distinct currents on one plant said
// more about the plant than the rule — the recovery plant needs only two moves and gets them right.
// What separates a proportional law from a fixed ratchet is the SIZE of its steps varying with the
// error, so that is what is asserted, over every replay. A 5 A ratchet emits one or two distinct
// step sizes in a whole charge; this must do better on at least one.
// ⚠️ INTERIOR steps only — ones that neither land on the floor nor on the ceiling. A clamped step
// is any size at all: a 5 A ratchet stepping down from 38 A lands on the 35 A floor and looks like
// a 3 A step, which made an earlier version of this assertion pass under the very mutation it was
// written to catch.
const stepSizes = new Set<number>();
for (const run of everyReplay()) {
  for (let at = 1; at < run.commands.length; at += 1) {
    const landedOn = run.commands[at];
    if (landedOn <= MIN_COMMAND_A || landedOn >= Math.floor(FULL_CURRENT_A)) {
      continue;
    }
    stepSizes.add(Math.abs(Math.round(landedOn - run.commands[at - 1])));
  }
}
if (stepSizes.size < 3) {
  failures.push(
    `§6 the commanded step took only ${stepSizes.size} distinct size(s) across every replay — a proportional law ` +
      `whose step does not vary with the error is a fixed ratchet wearing a gain`
  );
}
// ⚠️ #186 defect 2, asserted as a property rather than against the constant: the bike accepts 1 A
// and the dash's own dial moves in 5 A. A controller that never commands a step finer than the dial
// has not used the resolution, whatever MIN_STEP_A happens to say.
const finestStep = Math.min(...[...stepSizes].filter(size => size > 0));
if (!(finestStep < 5)) {
  failures.push(
    `§6 the finest unclamped step across every replay was ${finestStep} A — no finer than the dash's own dial, ` +
      `so the 1 A resolution the bike accepts is going unused`
  );
}
// ⚠️ CHATTER, scored against the rule this replaces rather than against a number someone liked.
// The shipped 5 A ratchet reverses 14 times on DC2/b*2 — a fact no assertion in this file used to
// look at, because the old reversal check scored the recovery plant alone, where it reverses once.
const SHIPPED_WORST_REVERSALS = 14;
let worstReversals = 0;
let worstReversalsOn = "";
for (const run of everyReplay()) {
  const reversals = reversalCount(run.commands);
  if (reversals > worstReversals) {
    worstReversals = reversals;
    worstReversalsOn = run.name;
  }
}
if (worstReversals > SHIPPED_WORST_REVERSALS) {
  failures.push(
    `§6 the commanded current changed direction ${worstReversals} times on ${worstReversalsOn}, worse than the ` +
      `${SHIPPED_WORST_REVERSALS} the 5 A ratchet this replaces manages on DC2/b*2 — every reversal is a frame on ` +
      `the bus and a number moving on the rider's dash`
  );
}
// ⚠️ Pinned WITH the constants it was measured at, like CROSSING_GRID: change the gain and this
// number means something else. At gain 2 / max step 15 / reaction 12 the worst is 3.
const EXPECTED_WORST_REVERSALS = 3;
if (AMPS_PER_KELVIN === 2 && MAX_STEP_A === 15 && REACTION_MIN === 12 && worstReversals !== EXPECTED_WORST_REVERSALS) {
  failures.push(
    `§6 the worst reversal count is ${worstReversals}, not the ${EXPECTED_WORST_REVERSALS} pinned for these ` +
      `constants — re-derive it and say why in the commit rather than letting it drift`
  );
}
if ((recovery.reasons.get(CHARGE_AUTO_REASON.CLEAR) ?? 0) === 0) {
  failures.push(
    `§6 the recovery plant never gives current back — the CLEAR half of the rule is untested, and a ` +
      `controller that only ever steps down would pass this check`
  );
}
const atCliff = decideOnRing([{ atMs: 100_000, celsius: CLIFF_C }], 200_000, 70);
if (
  atCliff.kind !== "command" ||
  atCliff.amps !== 70 - MAX_STEP_A ||
  atCliff.reason !== CHARGE_AUTO_REASON.HARD_CEILING
) {
  failures.push(`§6 at the cliff the rule must take the full step without a rate: got ${JSON.stringify(atCliff)}`);
}
exercised.add(atCliff.reason);
for (const name of ["BLIND_DESCENT", "HARD_CEILING", "CLOSING", "CLEAR"] as const) {
  if (!exercised.has(CHARGE_AUTO_REASON[name])) {
    failures.push(
      `§6 no replay or boundary fixture reaches ${name} — either it is dead or the replays stopped covering it`
    );
  }
}
if (REACTION_MIN * 60_000 < RATE_WINDOW_MS / 2) {
  failures.push(
    `§6 REACTION_MIN (${REACTION_MIN} min) no longer covers half the rate window (${RATE_WINDOW_MS / 60_000} min), ` +
      `which is the estimator's own lag — the reaction time was sized against it`
  );
}
if (TARGET_C >= CLIFF_C) {
  failures.push(`§6 the setpoint (${TARGET_C}) must sit below the cliff (${CLIFF_C})`);
}
if (MIN_STEP_A < 1 || MIN_STEP_A > MAX_STEP_A) {
  failures.push(`§6 the step bounds must read 1 <= MIN_STEP_A (${MIN_STEP_A}) <= MAX_STEP_A (${MAX_STEP_A})`);
}
// ⚠️ Replaces the old BLIND_DESCENT_FROM_C ordering assertion rather than dropping it. That one
// existed to stop a band opening where a pack too hot to see is neither descended nor held down —
// a pack above the setpoint on which the controller never acted. The blind branch now keys on the setpoint
// itself, so the band cannot open by construction; this asserts the branch still fires there.
const blindAtTarget = decideOnRing([{ atMs: 100_000, celsius: TARGET_C }], 200_000, 70);
if (blindAtTarget.kind !== "command" || blindAtTarget.reason !== CHARGE_AUTO_REASON.BLIND_DESCENT) {
  failures.push(
    `§6 a pack at the setpoint with no usable rate must descend blind, or there is a band where it is ` +
      `neither descended nor held down: got ${JSON.stringify(blindAtTarget)}`
  );
}
const blindBelowTarget = decideOnRing([{ atMs: 100_000, celsius: TARGET_C - 1 }], 200_000, 70);
if (blindBelowTarget.kind !== "hold" || blindBelowTarget.reason !== CHARGE_AUTO_REASON.NO_HISTORY) {
  failures.push(
    `§6 below the setpoint with no rate the answer is the fail-safe one — hold and change nothing: ` +
      `got ${JSON.stringify(blindBelowTarget)}`
  );
}

// ── §7 the reason codes survive the dashboard's plausibility gate ──────────
const reasonBounds = boundsFor("charge_auto_reason", "", "charge");
for (const [name, code] of Object.entries(CHARGE_AUTO_REASON)) {
  if (!reasonBounds || code < reasonBounds[0] || code > reasonBounds[1]) {
    failures.push(
      `§7 CHARGE_AUTO_REASON.${name} = ${code} falls outside bounds.js's rule — the page would reject it as a dead ` +
        `sensor and keep showing the previous reason`
    );
  }
}

// ── §8 the dashboard's copy of the reason codes has not drifted ───────────
//
// The sentence travels on the wire, so there is one copy of it. This asserts every code has one and
// that none is left over: a code added to the enum and not to the table renders as a blank line
// while the controller is doing something.
for (const [name, code] of Object.entries(CHARGE_AUTO_REASON)) {
  if (!CHARGE_AUTO_REASON_TEXT[code]) {
    failures.push(`§8 src/http/charge-auto.ts has no wording for CHARGE_AUTO_REASON.${name} (${code})`);
  }
}
for (const code of Object.keys(CHARGE_AUTO_REASON_TEXT)) {
  if (!Object.values(CHARGE_AUTO_REASON).includes(Number(code) as never)) {
    failures.push(`§8 there is wording for reason ${code}, which CHARGE_AUTO_REASON no longer defines`);
  }
}

// ── §9 taking the controller back is ONE tap ───────────────────────────────
//
// ⚠️ While stood down the effective mode is still `automatic`, so a plain on/off toggle reads
// "Switch off for this charge" — the opposite of what the rider wants — and taking it back means
// tapping off and then on, two taps through a label that says the wrong thing. All three states are
// asserted, because the middle one is the whole point and the other two are what it must not break.
/** Any floor; the sentence is what is under test, not the number in it. */
const FLOOR_FOR_TEXT = 35;

const RETAKE_CASES = [
  { name: "stood down by the rider", mode: "automatic" as const, reason: CHARGE_AUTO_REASON.RIDER, posts: "automatic" },
  { name: "running normally", mode: "automatic" as const, reason: CHARGE_AUTO_REASON.CLOSING, posts: "off" },
  { name: "switched off", mode: "off" as const, reason: CHARGE_AUTO_REASON.DISABLED, posts: "automatic" },
];
// ⚠️ FIRST: the page cannot import the enum (no build step), so it keeps a hand-copied `4`. Feeding
// that same constant in as the input would assert it against itself — set it to 12 and every other
// assertion here stays green while the feature is silently dead on the bike.
if (REASON_RIDER !== CHARGE_AUTO_REASON.RIDER) {
  failures.push(
    `§9 public/views/charge-auto.js's REASON_RIDER is ${REASON_RIDER}, but CHARGE_AUTO_REASON.RIDER is ` +
      `${CHARGE_AUTO_REASON.RIDER} — the page would never offer to take the controller back`
  );
}
const labels = new Set<string>();
for (const retake of RETAKE_CASES) {
  const action = toggleAction(retake.mode, retake.reason, FLOOR_FOR_TEXT);
  labels.add(action.label);
  if (action.mode !== retake.posts) {
    failures.push(`§9 ${retake.name}: the button POSTs mode=${action.mode}, expected ${retake.posts}`);
  }
  if (action.note.length === 0) {
    failures.push(`§9 ${retake.name}: no sentence under the button saying what it will do`);
  }
}
if (labels.size !== RETAKE_CASES.length) {
  failures.push(
    `§9 the three states share ${RETAKE_CASES.length - labels.size + 1} label(s) — a rider stood down would be ` +
      `offered the same words as one running normally, which is the two-tap trap this replaced`
  );
}
// ⚠️ And that the stood-down case is not merely the off-state's wording reused: it must say the
// controller stopped BECAUSE the rider set a current, or the button is honest and the note is not.
const stoodDown = toggleAction("automatic", CHARGE_AUTO_REASON.RIDER, FLOOR_FOR_TEXT);
if (!/you set the current/i.test(stoodDown.note)) {
  failures.push(`§9 the stood-down note does not say why the Pi stopped: "${stoodDown.note}"`);
}

// ── §10 the setpoint, using translated thermal episodes ──────────────────
//
// The archived slopes and timings are shifted to the current target. This preserves the
// below-target give-back and at-target hold/reduce checks without claiming a new bike measurement.
// Historical coverage counts and the original episodes: docs/charge-auto.md, “Superseded”.
// Three assertions from #181 are deliberately reversed here: one degree below the target while
// falling or drifting up now RAISES; at the target while cooling now HOLDS.
const exercisedByEpisode: number[] = [];

const coolingBelowTarget = decideOnRing(COOLING_EPISODE, COOLING_AT_53_MS, 60);
exercisedByEpisode.push(coolingBelowTarget.reason);
if (coolingBelowTarget.kind !== "command" || coolingBelowTarget.amps <= 60) {
  failures.push(
    `§10 the translated pack reads ${TARGET_C - 1} °C while FALLING — a degree below the ` +
      `setpoint and cooling, so the current must go UP. The old single ceiling throttled this four ticks ` +
      `running and #181 held it; both are superseded. Got ${JSON.stringify(coolingBelowTarget)}`
  );
}

// A bound alone must not lower at the target; a fitted rising slope must still lower there.
// All three cases stay tied to TARGET_C so a limit change cannot leave this coverage behind.
const AT_TARGET = [
  // ⚠️ 8.5 minutes past the newest sample, so the estimator is in the `bounded` branch — which is
  // the whole point: a bound is what a still pack produces, and it is not evidence of heating. The
  // three entries share one ring builder; what separates them is the tick they are read at.
  {
    name: `sitting still at ${TARGET_C} (the reading has not moved — a bound, not evidence of heating)`,
    samples: rampTo(TARGET_C - 1, TARGET_C),
    atMs: 660_000,
    hold: true,
  },
  // ⚠️ The MAJORITY case, and the one a fixture was missing: 387 of the 417 grid holds are on a
  // pack that is genuinely still rising. Read early, so the bound is LARGE (0.4 K/min) — the point
  // is that no bound, however big, lowers at the setpoint, because a bound is not a measurement.
  {
    name: `still rising onto ${TARGET_C}, on a large bound`,
    samples: rampTo(TARGET_C - 1, TARGET_C),
    atMs: 300_000,
    hold: true,
  },
  { name: `falling onto ${TARGET_C}`, samples: rampTo(TARGET_C + 3, TARGET_C), atMs: 480_000, hold: true },
  { name: `rising onto ${TARGET_C}`, samples: rampTo(TARGET_C - 3, TARGET_C), atMs: 480_000, hold: false },
];
for (const state of AT_TARGET) {
  const decision = decideOnRing(state.samples, state.atMs, 60);
  exercisedByEpisode.push(decision.reason);
  const held = decision.kind === "hold";
  if (held !== state.hold) {
    failures.push(
      `§10 a pack ${state.name} must ${state.hold ? "HOLD — that is the setpoint doing its job" : "be REDUCED"}: ` +
        `got ${JSON.stringify(decision)}`
    );
  }
  if (!state.hold && decision.kind === "command" && decision.amps >= 60) {
    failures.push(`§10 a pack ${state.name} must be reduced, not raised: got ${JSON.stringify(decision)}`);
  }
}
// The translated episode still remembers a climb past the target: the fitted slope is
// positive even though the newest sample has returned to the target.
const risingAtTarget = decideOnRing(COOLING_EPISODE, 900_000, 60);
if (risingAtTarget.kind !== "command" || risingAtTarget.amps >= 60) {
  failures.push(
    `§10 at a translated reading of ${TARGET_C} with the window still holding the climb past it, the fitted slope is ` +
      `positive and the current must come down: got ${JSON.stringify(risingAtTarget)}`
  );
}
// The recorded slow drift (+0.037 K/min), translated to one degree below the target,
// must still permit a raise. Reinstating a no-raise tier here would fail this check.
const driftingBelowTarget = decideOnRing(DRIFTING_EPISODE, DRIFTING_AT_53_MS, 60);
exercisedByEpisode.push(driftingBelowTarget.reason);
if (driftingBelowTarget.kind !== "command" || driftingBelowTarget.amps <= 60) {
  failures.push(
    `§10 a translated pack reading ${TARGET_C - 1} °C and drifting slowly UP (+0.037 K/min) is a degree below the ` +
      `setpoint and must be given current, not held. Got ${JSON.stringify(driftingBelowTarget)}`
  );
}

// A pack one degree below the target but climbing fast still steps down: it is predicted
// to pass the target inside one reaction time.
const risingBelowTarget = decideOnRing(climbing(TARGET_C - 6, TARGET_C - 1), 700_000, 60);
if (risingBelowTarget.kind !== "command" || risingBelowTarget.amps >= 60) {
  failures.push(
    `§10 a pack at ${TARGET_C - 1} °C climbing fast must still be reduced, got ${JSON.stringify(risingBelowTarget)}`
  );
}

// ⚠️ NEAR_CEILING is produced by the translated-episode fixtures — the plant never reaches it — so
// it is asserted here rather than in §6, which runs before them. A reason nothing emits is a reason
// nobody will ever see on the dash.
if (!exercisedByEpisode.includes(CHARGE_AUTO_REASON.NEAR_CEILING)) {
  failures.push("§10 no fixture ever produces NEAR_CEILING — the hold at the setpoint is not being reached");
}

// ── §11 the crossing set over a frozen grid ────────────────────────────────
//
// ⚠️ THE ONE ASSERTION THAT NOTICES A RULE GETTING LESS SAFE WITHOUT GETTING WRONG. Every other
// section judges the controller against the do-nothing baseline or a fixture; none can see "still
// never crosses where the baseline does, but now crosses where the PREVIOUS rule did not".
//
// A golden count over a FROZEN grid, because the alternative is keeping the old rule alive in the
// tree forever to diff against. If the grid moves the number is meaningless — see CROSSING_GRID.
// ⚠️ The SET, not just the count: naming which plants cross says whether a change added new ones
// or merely moved the boundary, which are different findings and only one of them is a regression.
//
// Re-derived for 57/58 °C on the unchanged grid: 8 crossings, down from 15 at the earlier
// limits. The thresholds differ, so this is not a same-limit safety comparison.
// Historical 24 → 16 → 15 results and their provenance remain in docs/charge-auto.md.
const EXPECTED_CROSSINGS = [
  "48/39/0.0044",
  "51/30/0.0044",
  "51/35/0.0044",
  "51/39/0.0044",
  "54/25/0.0044",
  "54/30/0.0044",
  "54/35/0.0044",
  "54/39/0.0044",
];
const crossed: string[] = [];
for (const arrivalC of CROSSING_GRID.arrivals) {
  for (const ambientC of CROSSING_GRID.ambients) {
    for (const cooling of CROSSING_GRID.coolings) {
      const run = replayCharge({
        arrivalC,
        ambientC,
        cooling,
        fromSoc: CROSSING_GRID.fromSoc,
        toSoc: CROSSING_GRID.toSoc,
      });
      if (run.peakC >= CLIFF_C) {
        crossed.push(`${arrivalC}/${ambientC}/${cooling.toFixed(4)}`);
      }
    }
  }
}
const added = crossed.filter(plant => !EXPECTED_CROSSINGS.includes(plant));
const removed = EXPECTED_CROSSINGS.filter(plant => !crossed.includes(plant));
if (added.length > 0) {
  failures.push(
    `§11 the rule now crosses ${CLIFF_C} °C on ${added.length} plant(s) it did not before ` +
      `(arrival/ambient/cooling: ${added.join(", ")}) — LESS safe than what it replaced`
  );
}
if (removed.length > 0 && added.length === 0) {
  failures.push(
    `§11 ${removed.length} plant(s) no longer cross (${removed.join(", ")}). That may be an improvement — ` +
      `re-derive the frozen set and say why in the commit, rather than letting it drift silently`
  );
}
const crossings = crossed.length;

// ── §12 ⚠️ THE ECHO, AND THE ORDERING THAT MADE IT BITE ────────────────────
//
// The bike answers our own `0x120` commit with a `0x121` carrying the amps we just asked for. Two
// things have to hold: only a DIFFERENT setpoint is the rider, and the value we sent is recorded
// BEFORE the frames go out — `sendChargeCommand` awaits twice and the echo lands inside that
// window. docs/can-0x121-charge-command.md has the capture.
//
// ⚠️ Driven through the REAL write runner with a stub channel, not a fake sink: a fake sink
// replaces the very function whose internal ordering is the bug and passes with it unfixed.
{
  defineSignals(SIGNALS);
  record("charge_manager_state", CHARGE_MANAGER_STATE_DC);
  record("fast_dc_limit_max_a", 75);
  record("dc_charge_limit_selected_a", 70);
  // The write runner appends an audit record per command, so it needs somewhere to put them.
  // Removed at the end of the section rather than left behind once per run.
  const auditDirectory = await mkdtemp(join(tmpdir(), "charge-auto-check-"));
  const automatic = startChargeAutomatic({ commandChargeCurrent: async () => ({ succeeded: true, message: "" }) });
  const runner = createVcuWriteRunner({
    // Nothing here drives clear-dtcs, so the hold is granted and never used.
    holdPoller: () => Promise.resolve({ release: () => {} }),
    enabled: true,
    busIsActive: true,
    directory: auditDirectory,
    gate: () => ({ safe: true, blockers: [], checks: [], chargingEvidence: null }) as never,
    latestSweep: async () => null,
    onChargeCurrentOutgoing: (amps, origin) => automatic.noteChargeCurrentOutgoing(amps, origin),
    // The bus, as far as this test is concerned: a 0x121 carrying our own amps, delivered while
    // the send is still awaiting — which is what the capture measured at 3-10 ms.
    channel: () =>
      ({
        send: (frame: { id: number; data: Buffer }) => {
          if (frame.id === 0x121 && frame.data[0] === 0x18) {
            record("dc_charge_limit_selected_a", frame.data[2]);
          }
          return 16;
        },
      }) as never,
  });
  const answer = await runner.perform({ kind: "charge-current", amps: 45, origin: "automatic" });
  await settleBatches();
  if (!answer.ok) {
    failures.push(`§12 the stubbed charge-current command did not reach the bus: ${answer.reason}`);
  }
  if (automatic.state().reason === CHARGE_AUTO_REASON.RIDER) {
    failures.push(
      "§12 the controller stood itself down on the echo of its OWN command — this is #186 defect 1, and it is " +
        "what happens whenever the sent value is recorded after `sendChargeCommand` rather than before it"
    );
  }
  // ⚠️ And the half the narrowing must NOT take away: a current the rider set BY HAND, from the
  // phone, still stands the controller down unconditionally. Deleting that path left all 45 checks
  // green before this assertion existed, which made "the rider always wins" a claim with no test.
  const byHand = await runner.perform({ kind: "charge-current", amps: 52, origin: "manual" });
  await settleBatches();
  if (!byHand.ok) {
    failures.push(`§12 the stubbed hand-set command did not reach the bus: ${byHand.reason}`);
  }
  if (automatic.state().reason !== CHARGE_AUTO_REASON.RIDER) {
    failures.push(
      `§12 a charge current set BY HAND must stand the controller down whatever the echo says — that path is ` +
        `unambiguous and the narrowing is only about the bus. Got reason ${automatic.state().reason}`
    );
  }
  // Taking it back is one tap, and it must clear what the hand-set command latched.
  automatic.setMode("automatic");
  if (automatic.state().reason === CHARGE_AUTO_REASON.RIDER) {
    failures.push("§12 switching back to automatic did not clear the hand-set stand-down");
  }

  // And the other half: a setpoint that is NOT ours is still the rider, or the feature is gone.
  record("dc_charge_limit_selected_a", 62);
  await settleBatches();
  if (automatic.state().reason !== CHARGE_AUTO_REASON.RIDER) {
    failures.push(
      `§12 a setpoint of 62 A after we commanded 45 A is the rider turning the dial and must stand the ` +
        `controller down, got reason ${automatic.state().reason}`
    );
  }
  automatic.stop();
  await rm(auditDirectory, { recursive: true, force: true });
}

// ── §13 today's episode, open-loop: the two things Daniel asked for ────────
//
// ⚠️ OPEN-LOOP. These show what the rule DECIDES seeing the logged history, never what would have
// happened — a different current changes the pack's trajectory and the log cannot say how. §3 and
// §11 are the closed-loop half. The readings are `batt_temp_hi` exactly as logged on 2026-09-09.
const atTheRatchet = decideOnRing(SEPTEMBER_9_EPISODE, SEPTEMBER_9_RATCHET_MS, 70);
if (atTheRatchet.kind === "command" && atTheRatchet.amps < 70) {
  failures.push(
    `§13 the translated still-pack episode at ${TARGET_C - 4} °C had not moved for 7.7 minutes, and the ` +
      `rule reduced the current to ${atTheRatchet.amps} A — that is the ratchet #186 is about, six ticks of which ` +
      `took 70 A to 40 A while the pack sat at 50-51`
  );
}
const atFortyFive = decideOnRing(SEPTEMBER_9_EPISODE, SEPTEMBER_9_AT_45A_MS, 45);
if (atFortyFive.kind !== "command" || atFortyFive.amps <= 45) {
  failures.push(
    `§13 the translated pack reads ${TARGET_C - 3} °C with 45 A commanded. Three ` +
      `degrees below the setpoint it must give current back: got ${JSON.stringify(atFortyFive)}`
  );
}

// ── §14 the blind descent, where the frozen grid cannot see it ─────────────
//
// ⚠️ §11 CANNOT arbitrate this branch: it only runs while the span is under RATE_MIN_SPAN_MS, and
// the silence cannot exceed the span, so on the grid the deficit always saturates and a fixed
// maximum step is byte-identical. The evidence for sizing it from the silence is therefore this
// fixture and the argument, never the crossing count.
// Four minutes since the reading moved bounds the rate at 0.25 K/min, so the deficit is
// REACTION_MIN / 4 kelvin and the step is well inside MAX_STEP_A.
const blindLongSilence = decideOnRing([{ atMs: 0, celsius: TARGET_C }], 240_000, 70);
const expectedBlindStep = Math.min(MAX_STEP_A, Math.max(MIN_STEP_A, Math.round((AMPS_PER_KELVIN * REACTION_MIN) / 4)));
if (blindLongSilence.kind !== "command" || 70 - blindLongSilence.amps !== expectedBlindStep) {
  failures.push(
    `§14 with the reading unmoved for 4 min the blind descent should step ${expectedBlindStep} A — the silence ` +
      `bounds the rate at 0.25 K/min and that is ${REACTION_MIN / 4} K of deficit. Got ${JSON.stringify(blindLongSilence)}`
  );
}
if (expectedBlindStep >= MAX_STEP_A) {
  failures.push(
    `§14 the fixture is saturated (${expectedBlindStep} A = the cap), so it cannot tell the derivation from a ` +
      `fixed maximum step — which is the whole reason this section exists`
  );
}
// ⚠️ No samples at all is the one case with no bound to read. A pack at the setpoint with no history
// whatsoever is the least safe thing this branch sees, so it takes the largest step allowed.
const blindNoSamples = decideChargeCurrent({
  ...HEALTHY,
  packTemperatureC: TARGET_C,
  commandedAmps: 70,
  samples: [],
  nowMs: 240_000,
});
if (blindNoSamples.kind !== "command" || 70 - blindNoSamples.amps !== MAX_STEP_A) {
  failures.push(
    `§14 with no samples at all there is no silence to bound the rate with, so the blind descent takes the ` +
      `full ${MAX_STEP_A} A: got ${JSON.stringify(blindNoSamples)}`
  );
}

// ── §15 ⚠️ THE PROPERTY THE SESSION-AHEAD VETO LIVES OR DIES BY ───────────
//
// The veto may do exactly one thing: turn a step DOWN into a hold. Not raise, not size a step, and
// nothing at all at or above the setpoint — which is what keeps 2026-09-11's 34 minutes at the
// floor, and every 2026-09-07 stop that reached the cliff, deciding exactly as they do today.
//
// ⚠️ The reference implementation is THIS function with the SOC knocked out. `sessionAheadMinutes`
// answers null without a SOC, so `decideChargeCurrent` with `socPercent: null` IS the shipped rule,
// byte for byte — there is no second copy of the law to drift. ⚠️ And that makes §15 alone
// satisfiable by a rule that vetoes EVERYTHING, which is why §18 pins the count.
/** HEALTHY's ceiling, named so the "was it lowering" test reads the same number the rule stepped from. */
const PROPERTY_CEILING_A = 75;
const PROPERTY_TEMPERATURES = [-10, -7, -5, -4, -3, -2, -1, 0, 1, 2].map(offset => TARGET_C + offset);
const PROPERTY_SOCS = [30, 55, 70, 79, 80, 84, 87, 88, 92, 99];
let propertyCases = 0;
let propertyVetoes = 0;
for (const temperature of PROPERTY_TEMPERATURES) {
  for (const socPercent of PROPERTY_SOCS) {
    // ⚠️ TWO of these exist to reach a guard rather than to vary the input. 35 is MIN_COMMAND_A:
    // stepping down from the floor makes `stepTo` return a HOLD, and a veto firing there would
    // relabel AT_FLOOR as TAPERING. 20 is BELOW the floor, where `stepTo`'s own
    // `max(MIN_COMMAND_A, …)` turns a step down into a command to RAISE — the one way this rule can
    // produce a third outcome, and it went unnoticed until a guard was deleted as dead.
    for (const commandedAmps of [null, 20, MIN_COMMAND_A, 40, 55, 70]) {
      for (const samples of [
        climbing(44, temperature),
        rampTo(temperature + 3, temperature),
        steady(temperature, 700_000),
      ]) {
        const base: ChargeAutoInput = {
          ...HEALTHY,
          packTemperatureC: temperature,
          commandedAmps,
          samples,
          socSamples: socRamp(socPercent),
          socAgeMs: 100,
          requestedAmps: 73,
          nowMs: 700_000,
        };
        const shipped = decideChargeCurrent({ ...base, socPercent: null });
        const withVeto = decideChargeCurrent({ ...base, socPercent });
        propertyCases += 1;
        if (JSON.stringify(shipped) === JSON.stringify(withVeto)) {
          continue;
        }
        propertyVetoes += 1;
        if (temperature >= TARGET_C) {
          failures.push(
            `§15 at a reading of ${temperature} — at or above the setpoint — the veto changed the decision from ` +
              `${JSON.stringify(shipped)} to ${JSON.stringify(withVeto)}. Nothing it does may reach here.`
          );
        }
        if (withVeto.kind !== "hold") {
          failures.push(
            `§15 the veto produced ${JSON.stringify(withVeto)} where the shipped rule said ` +
              `${JSON.stringify(shipped)} — it may only ever HOLD, never command`
          );
        }
        if (shipped.kind !== "command" || shipped.amps >= Math.floor(commandedAmps ?? PROPERTY_CEILING_A)) {
          failures.push(
            `§15 the veto fired where the shipped rule was not lowering (${JSON.stringify(shipped)} at ` +
              `${temperature} °C, ${socPercent} %) — it may only suppress a step DOWN`
          );
        }
      }
    }
  }
}
if (propertyVetoes === 0) {
  failures.push(
    `§15 the veto never fired across ${propertyCases} generated inputs, so the property holds vacuously and this ` +
      `section is asserting nothing`
  );
}

// ── §16 the 2026-09-13 shape, translated to the current target ────────────
//
// ⚠️ SYNTHETIC OPEN-LOOP: translated temperatures and the original commanded currents. Replayed with null
// instead, every raise clamps at the ceiling and `stepTo` returns a hold — which makes a rule that
// RAISES look like one that holds, and is how #201's first two plans reported the wrong thing.
for (const tick of SEPTEMBER_13_TICKS) {
  const input: ChargeAutoInput = {
    ...HEALTHY,
    packTemperatureC: tick.reading + TARGET_SHIFT_C,
    ceilingAmps: 80,
    commandedAmps: tick.commandedAmps,
    samples: SEPTEMBER_13_EPISODE,
    socPercent: tick.soc,
    socAgeMs: 100,
    socSamples: SEPTEMBER_13_SOC,
    requestedAmps: requestedAmpsAt(tick.atMs),
    nowMs: tick.atMs,
  };
  const shipped = decideChargeCurrent({ ...input, socPercent: null });
  const withVeto = decideChargeCurrent(input);
  if (shipped.kind !== "command" || shipped.amps >= (tick.commandedAmps ?? 80)) {
    failures.push(
      `§16 at ${tick.clock} the shipped rule should be stepping the current DOWN — that is the over-throttle #201 ` +
        `is about. Got ${JSON.stringify(shipped)}`
    );
  }
  if (withVeto.kind !== "hold" || withVeto.reason !== CHARGE_AUTO_REASON.TAPERING) {
    failures.push(
      `§16 at ${tick.clock} (translated reading ${tick.reading + TARGET_SHIFT_C}, ${tick.soc} % SOC, asking ${requestedAmpsAt(tick.atMs)} A) the ` +
        `pack's own taper takes the current away before ${TARGET_C} °C, so the step down must be suppressed. ` +
        `Got ${JSON.stringify(withVeto)}`
    );
  }
}
// ⚠️ And the tick BEFORE the over-throttle: at 12:09:44 the rule is not lowering at all, so the
// veto must be invisible. A veto that fires here would be suppressing nothing and saying so.
const beforeTheThrottle: ChargeAutoInput = {
  ...HEALTHY,
  packTemperatureC: 47 + TARGET_SHIFT_C,
  ceilingAmps: 80,
  commandedAmps: null,
  samples: SEPTEMBER_13_EPISODE,
  socPercent: 70,
  socAgeMs: 100,
  socSamples: SEPTEMBER_13_SOC,
  requestedAmps: 73,
  nowMs: 360_203,
};
if (
  JSON.stringify(decideChargeCurrent(beforeTheThrottle)) !==
  JSON.stringify(decideChargeCurrent({ ...beforeTheThrottle, socPercent: null }))
) {
  failures.push("§16 at 12:09:44 the shipped rule is not lowering, so the veto must change nothing and does not");
}

// ── §17 the SOC rate is a LOWER bound, and the unknowns all fail safe ──────
//
// ⚠️ Direction is the whole point. Under-stating the rate over-states the time left, which
// LENGTHENS the horizon, which suppresses FEWER steps down. A rate that could over-state would
// shorten it and suppress more, which is the unsafe direction and the one #201's re-review caught.
const SOC_RATE_CASES = [
  { name: "two whole points over ten minutes", samples: socAt([60, 61, 62], 300_000), nowMs: 600_000, atMost: 0.2 },
  { name: "a pack that has not moved a point", samples: socAt([80, 80, 80], 300_000), nowMs: 600_000, atMost: 0 },
  { name: "SOC going backwards", samples: socAt([80, 79, 78], 300_000), nowMs: 600_000, atMost: 0 },
];
for (const probe of SOC_RATE_CASES) {
  const measured = estimateSocRate(probe.samples, probe.nowMs) ?? 0;
  const truth =
    (probe.samples.at(-1)!.percent - probe.samples[0].percent) / ((probe.nowMs - probe.samples[0].atMs) / 60_000);
  if (measured > Math.max(truth, 0) + 1e-9) {
    failures.push(
      `§17 ${probe.name}: the estimator returned ${measured.toFixed(3)} %/min against a true ${truth.toFixed(3)} — ` +
        `it must never over-state, because over-stating shortens the horizon and suppresses more steps down`
    );
  }
  if (measured > probe.atMost + 1e-9) {
    failures.push(`§17 ${probe.name}: expected at most ${probe.atMost} %/min, got ${measured.toFixed(3)}`);
  }
}
if (estimateSocRate(socAt([60, 61, 62], 60_000), 200_000) !== null) {
  failures.push(`§17 under ${RATE_MIN_SPAN_MS / 1000} s of span the SOC rate must be unknown, not a number`);
}
if (estimateSocRate(socAt([60, 61], 300_000), 600_000) !== null) {
  failures.push("§17 two distinct SOC readings is not enough to fit a rate on a whole-percent signal");
}
// ⚠️ The knee guard, and it is not decorative: above it the SOC rate is a trailing measurement of a
// DECELERATING quantity, so any estimate over-states the next ten minutes. src/charge/soc.ts.
for (const socPercent of [TAPER_KNEE_SOC, TAPER_KNEE_SOC + 5, 99]) {
  const ahead = sessionAheadMinutes({
    socPercent,
    socAgeMs: 100,
    socSamples: socRamp(socPercent),
    // ⚠️ 55 A, not 73: the envelope falls below 73 at the knee itself, so `bitesAt <= socPercent`
    // declines for every probe value whether or not the guard exists and the assertion passes
    // vacuously. At 55 the envelope does not fall below until 93, so the 88 probe reaches the guard
    // and nothing else stops it. Mutation-checked: removing the guard now goes red HERE.
    requestedAmps: 55,
    nowMs: 700_000,
  });
  if (ahead !== null) {
    failures.push(
      `§17 at ${socPercent} % SOC — at or above the ${TAPER_KNEE_SOC} % knee — the session-ahead estimate must ` +
        `decline, because a trailing rate over-states a decelerating one. Got ${JSON.stringify(ahead)}`
    );
  }
}
// ⚠️ A VEHICLE ALREADY ASKING FOR NO MORE THAN THE FLOOR leaves nothing to suppress: the rule
// cannot command less than MIN_COMMAND_A, so the ceiling is not what limits that charge and a veto
// there would relabel the floor's own hold. Asserted on the RULE rather than on
// `sessionAheadMinutes`, because that is where the floor is policy — src/charge/soc.ts answers how
// much charge is ahead and has no opinion about what this controller can command.
for (const requestedAmps of [MIN_COMMAND_A, MIN_COMMAND_A - 5]) {
  const atTheFloor: ChargeAutoInput = {
    ...HEALTHY,
    packTemperatureC: 50,
    commandedAmps: 70,
    samples: climbing(44, 50),
    // ⚠️ 87, one point under the knee, and not 80: with the vehicle asking at the floor the envelope
    // does not fall below it until 98, so from 80 the horizon is long enough that the headroom test
    // declines on its own and the floor guard is invisible. Here the horizon is short, the test
    // would pass, and the guard is the only thing standing between a floor-bound charge and a veto.
    socPercent: 87,
    socAgeMs: 100,
    socSamples: socRamp(87),
    requestedAmps,
    nowMs: 700_000,
  };
  const shipped = decideChargeCurrent({ ...atTheFloor, socPercent: null });
  if (JSON.stringify(decideChargeCurrent(atTheFloor)) !== JSON.stringify(shipped)) {
    failures.push(
      `§17 with the vehicle asking for ${requestedAmps} A — no more than the ${MIN_COMMAND_A} A floor — the veto ` +
        `must change nothing, because there is no step down left for it to suppress. Got ` +
        `${JSON.stringify(decideChargeCurrent(atTheFloor))} against ${JSON.stringify(shipped)}`
    );
  }
}

// A stale SOC is an unknown like any other, and an unknown leaves the shipped horizon alone.
for (const broken of [
  { name: "no SOC", socPercent: null, socAgeMs: 100 },
  { name: "a stale SOC", socPercent: 80, socAgeMs: SOC_MAX_AGE_MS + 1 },
  { name: "an impossible SOC", socPercent: 140, socAgeMs: 100 },
]) {
  const ahead = sessionAheadMinutes({
    socPercent: broken.socPercent,
    socAgeMs: broken.socAgeMs,
    socSamples: socRamp(80),
    requestedAmps: 73,
    nowMs: 700_000,
  });
  if (ahead !== null) {
    failures.push(`§17 ${broken.name} must leave the shipped horizon alone, got ${JSON.stringify(ahead)}`);
  }
}

// ── §18 ⚠️ THE COUNT, because §15 cannot tell a veto from a veto-everything ─
//
// A rule that suppressed EVERY step down below the setpoint satisfies §15 perfectly and would be a
// catastrophe. So the veto is pinned to a measured number of ticks over a fixed grid, the way
// CROSSING_GRID pins the crossings.
//
// ⚠️ TAPER_GRID is UNTAPERED on purpose and that is the point of it: it holds full current all the
// way to 100 % SOC, so the veto suppresses steps on the strength of a taper that never arrives.
// Whatever it costs there is the cost of being wrong, and the bound below is that cost.
let untaperedVetoes = 0;
let untaperedTicks = 0;
let worstVetoCostMin = 0;
let bestVetoSavingMin = 0;
let taperedPlantsSaved = 0;
let worstVetoReversals = 0;
let shippedGridReversals = 0;
const vetoAddedCrossings: string[] = [];
for (const taper of [false, true]) {
  for (const arrivalC of TAPER_GRID.arrivals) {
    for (const ambientC of TAPER_GRID.ambients) {
      for (const cooling of TAPER_GRID.coolings) {
        const options = { arrivalC, ambientC, cooling, fromSoc: TAPER_GRID.fromSoc, toSoc: TAPER_GRID.toSoc, taper };
        const shipped = replayCharge({ ...options, socBlind: true });
        const withVeto = replayCharge(options);
        if (withVeto.peakC >= CLIFF_C && shipped.peakC < CLIFF_C) {
          vetoAddedCrossings.push(`${taper ? "tapered" : "untapered"} ${arrivalC}/${ambientC}/${cooling.toFixed(4)}`);
        }
        worstVetoCostMin = Math.max(worstVetoCostMin, withVeto.minutes - shipped.minutes);
        bestVetoSavingMin = Math.min(bestVetoSavingMin, withVeto.minutes - shipped.minutes);
        if (taper && shipped.minutes - withVeto.minutes > 0.1) {
          taperedPlantsSaved += 1;
        }
        worstVetoReversals = Math.max(worstVetoReversals, reversalCount(withVeto.commands));
        shippedGridReversals = Math.max(shippedGridReversals, reversalCount(shipped.commands));
        if (taper) {
          continue;
        }
        untaperedTicks += [...withVeto.reasons.values()].reduce((total, count) => total + count, 0);
        untaperedVetoes += withVeto.reasons.get(CHARGE_AUTO_REASON.TAPERING) ?? 0;
      }
    }
  }
}

/** Measured at 57/58 °C over TAPER_GRID without taper; keeps §15 from passing vacuously. */
const EXPECTED_UNTAPERED_VETOES = 193;
/** The cost of suppressing a step for a taper that never comes: 0.8 min at 57/58 °C, bounded here. */
const VETO_TIME_COST_BOUND_MIN = 2;
/**
 * How many of the 100 tapered plants must come out FASTER, or the veto is paying its cost for
 * nothing.
 *
 * ⚠️ A population, not the best single plant, and the difference matters. The deepest saving is
 * 2.4 min and the runner-up is 1.75, so a bound on the maximum rests on ONE plant of a hundred —
 * a 16 % shift anywhere would turn it red with a message blaming the wrong thing. Counting how
 * many plants improve is the same claim made on twenty-odd measurements instead of one. Measured
 * 22 of the 100 faster at the 0.1 min threshold the loop below uses; pinned well under it, so the
 * grid can breathe. ⚠️ The split moves with that threshold — at 0.05 min it reads 25 — so quote it
 * with the threshold or not at all.
 */
const VETO_PLANTS_SAVED_MIN = 15;

if (vetoAddedCrossings.length > 0) {
  failures.push(
    `§18 the veto crosses ${CLIFF_C} °C on ${vetoAddedCrossings.length} plant(s) the shipped rule did not ` +
      `(${vetoAddedCrossings.join(", ")}) — and on the untapered grid it has no excuse at all`
  );
}
if (untaperedVetoes !== EXPECTED_UNTAPERED_VETOES) {
  failures.push(
    `§18 the veto fired on ${untaperedVetoes} of ${untaperedTicks} untapered ticks, not the pinned ` +
      `${EXPECTED_UNTAPERED_VETOES}. Zero would make §15 hold vacuously and a much larger number would make this a ` +
      `second rule rather than a veto — re-derive it and say why in the commit, as CROSSING_GRID requires`
  );
}
if (worstVetoCostMin > VETO_TIME_COST_BOUND_MIN) {
  failures.push(
    `§18 suppressing a step down cost ${worstVetoCostMin.toFixed(1)} min at worst, over the ${VETO_TIME_COST_BOUND_MIN} min ` +
      `bound. That is what being wrong about the taper costs, and it is supposed to stay small`
  );
}
if (taperedPlantsSaved < VETO_PLANTS_SAVED_MIN) {
  failures.push(
    `§18 only ${taperedPlantsSaved} of the tapered plants came out faster, under the ${VETO_PLANTS_SAVED_MIN} ` +
      `pinned — so the veto is paying its ${worstVetoCostMin.toFixed(1)} min worst case for nothing. The whole ` +
      `point is that it is faster where the taper is real (best single saving ${(-bestVetoSavingMin).toFixed(1)} min)`
  );
}
if (worstVetoReversals > shippedGridReversals) {
  failures.push(
    `§18 the veto reverses ${worstVetoReversals} times against the shipped rule's ${shippedGridReversals}. Turning a ` +
      `step down into a hold can only ever REMOVE a reversal, so this means it is doing something else`
  );
}

// ⚠️ THE REPLAYS §3, §4 AND §6 PIN THEIR NUMBERS OVER: the veto must not fire on them at all, and
// there it really is zero — those plants stop at 85-91 % SOC with the current already at the floor.
//
// ⚠️ §11'S FROZEN GRID IS A DIFFERENT STORY, and an earlier version of this comment got it wrong by
// lumping the two together. The veto DOES fire there — 33 ticks on 15 of the 150 plants — and the
// golden 16 survives DESPITE that rather than because the veto never arrives. Both counts are
// pinned, because "16 crossings" means something quite different if the veto stops reaching the
// grid: the number would then be measuring the shipped rule again and nobody would notice.
let vetoesOnPinnedReplays = 0;
for (const session of REPLAY_SESSIONS) {
  for (const plant of PLANTS) {
    const run = replayCharge({
      arrivalC: session.arrivalC,
      ambientC: session.ambientC + plant.ambientOffset,
      fromSoc: session.fromSoc,
      toSoc: session.toSoc,
      cooling: plant.cooling,
    });
    vetoesOnPinnedReplays += run.reasons.get(CHARGE_AUTO_REASON.TAPERING) ?? 0;
  }
}
if (vetoesOnPinnedReplays !== 0) {
  failures.push(
    `§18 the veto fired ${vetoesOnPinnedReplays} time(s) on the replays §3, §4 and §6 pin their numbers over. Those ` +
      `numbers were measured without it, so they must be re-derived before this is allowed`
  );
}

/** At 57/58 °C on CROSSING_GRID, the veto fires 49 times across 12 plants. */
// ⚠️ RE-DERIVED for #276: 33 on 15 → 20 on 8. The veto declines on a `not-rising` rate exactly as
// it declined on a `bounded` one, and the plants it used to fire on now reach the taper band at a
// current the pace held higher, so fewer ticks are lowering ones for it to suppress.
const EXPECTED_FROZEN_GRID_VETOES = 49;
const EXPECTED_FROZEN_GRID_PLANTS = 12;
let frozenGridVetoes = 0;
let frozenGridPlants = 0;
/** §21's count, tallied here so it is measured over the very same runs. */
let gridPaceHolds = 0;
for (const arrivalC of CROSSING_GRID.arrivals) {
  for (const ambientC of CROSSING_GRID.ambients) {
    for (const cooling of CROSSING_GRID.coolings) {
      const run = replayCharge({
        arrivalC,
        ambientC,
        cooling,
        fromSoc: CROSSING_GRID.fromSoc,
        toSoc: CROSSING_GRID.toSoc,
      });
      const count = run.reasons.get(CHARGE_AUTO_REASON.TAPERING) ?? 0;
      frozenGridVetoes += count;
      gridPaceHolds += run.reasons.get(CHARGE_AUTO_REASON.MEASURING) ?? 0;
      if (count > 0) {
        frozenGridPlants += 1;
      }
    }
  }
}
if (frozenGridVetoes !== EXPECTED_FROZEN_GRID_VETOES || frozenGridPlants !== EXPECTED_FROZEN_GRID_PLANTS) {
  failures.push(
    `§18 the veto fires ${frozenGridVetoes} time(s) on ${frozenGridPlants} of §11's frozen plants, not the pinned ` +
      `${EXPECTED_FROZEN_GRID_VETOES} on ${EXPECTED_FROZEN_GRID_PLANTS}. §11's crossing set is measured WITH the veto ` +
      `reaching the grid, so a change to this count changes what that set means`
  );
}

/**
 * One turn of the TIMER queue, which is late enough that ../src/can/signals.ts has delivered a
 * change batch — `notifyChange` hands the batch to `queueMicrotask`, and every microtask runs
 * before the next timer does. (A `setTimeout(…, 0)` is not itself a microtask.)
 */
function settleBatches(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

// ── §19 ⚠️ THE SESSION EDGE, WHERE THE SENTENCE USED TO SURVIVE THE SESSION ─
//
// #204. `forgetSession()` cleared four fields on a `charge_manager_state` edge and left
// `context.reason` alone, so between the unplug and the next 60 s tick /charge-auto answered with
// the PREVIOUS session's sentence over `commandedAmps: null` — "At the 35 A floor…" about a charge
// that had decided nothing. Both edges are covered: leaving a session and entering one.
//
// ⚠️ Driven through the real signal plumbing with a sink that RECORDS rather than commands. The
// point is a reason, not a frame — and the sink also answers the one question a re-decide at an
// edge has to answer: that it puts nothing on the bus.
{
  defineSignals(SIGNALS);
  const commanded: number[] = [];
  const automatic = startChargeAutomatic({
    commandChargeCurrent: async amps => {
      commanded.push(amps);
      return { succeeded: true, message: "" };
    },
  });
  // ⚠️ §12 left `charge_manager_state` at DC and record() notifies only when a value MOVES, so a
  // DC written here would produce no batch and no edge. Off first, then on, and each transition
  // below is a real one.
  record("charge_manager_state", 0);
  await settleBatches();
  // ⚠️ Pinned under TARGET_C on purpose — the boundary for an emptied ring is the SETPOINT, not
  // the cliff. `decideChargeCurrent` returns HARD_CEILING at or above CLIFF_C (58) before the
  // unknown-rate arm is reached at all, and that arm then answers NO_HISTORY below TARGET_C (57)
  // and BLIND_DESCENT at or above it. So a pack arriving at 57 after a hot run — exactly the case
  // this controller exists for — would make the entering-edge assertion below assert something
  // the fixture does not guarantee. 40 °C is a plain warm pack, well clear of both.
  record("batt_temp_hi", 40);
  record("fast_dc_limit_max_a", 75);
  record("charge_manager_state", CHARGE_MANAGER_STATE_DC);
  await settleBatches();

  // A stand-down, so the reason under test is one that can only have come from THIS session.
  // ⚠️ 58 and not 62: §12 leaves the setpoint at 62, and record() notifies only on a MOVE, so 62
  // here would be silent and the stand-down would never fire. The same trap as the session state
  // above, one signal over.
  record("dc_charge_limit_selected_a", 58);
  await settleBatches();
  if (automatic.state().reason !== CHARGE_AUTO_REASON.RIDER) {
    failures.push(
      `§19 (setting up) a setpoint of 58 A should stand the controller down, got ${automatic.state().reason}`
    );
  }

  // The cable out.
  record("charge_manager_state", 0);
  await settleBatches();
  if (automatic.state().reason !== CHARGE_AUTO_REASON.NOT_DC) {
    failures.push(
      `§19 the unplug must re-decide the reason, not keep the session's: wanted NOT_DC, got ` +
        `${automatic.state().reason}. That is #204 — the sentence outliving the charge it was about`
    );
  }
  // ⚠️ The WIRE as well as the state, because the bug's shape is two sources of truth disagreeing:
  // /charge-auto answers from state(), the dashboard binds to the signal.
  if (latestValue("charge_auto_reason") !== CHARGE_AUTO_REASON.NOT_DC) {
    failures.push(
      `§19 the signal must carry the same reason state() does, got ${latestValue("charge_auto_reason")} against ` +
        `${automatic.state().reason}`
    );
  }
  if (automatic.state().commandedAmps !== null) {
    failures.push(`§19 the unplug must forget what it commanded, got ${automatic.state().commandedAmps}`);
  }

  // The cable back in. The rings were emptied on the way out, so there is no history to read.
  record("charge_manager_state", CHARGE_MANAGER_STATE_DC);
  await settleBatches();
  if (automatic.state().reason !== CHARGE_AUTO_REASON.NO_HISTORY) {
    failures.push(
      `§19 entering a session with the rings just emptied should answer NO_HISTORY, got ${automatic.state().reason}`
    );
  }
  // ⚠️ Close to tautological while decide() stays pure, and kept anyway: it is the one outcome
  // nobody could walk back. A session boundary must never become a command.
  if (commanded.length > 0) {
    failures.push(`§19 a session edge put ${commanded.length} command(s) on the bus: ${commanded.join(", ")} A`);
  }
  automatic.stop();
}

// ── §20 ⚠️ #276 ON ITS OWN LOGGED SESSIONS, AND WHAT THE FIX DOES NOT DO ──
//
// Both 2026-09-18 shapes translated to the current target, with the original 80 A ceiling.
// ⚠️ SYNTHETIC OPEN-LOOP like §13 and §16: what the rule DECIDES seeing this history,
// never what would have happened — a different current changes the trajectory and the log cannot
// say how. §11 is the closed-loop half.
//
// ⚠️ THE DESCENT MUST NOT MOVE. The pace is applied to raises only, so every cut this session made
// is still made, tick for tick. That is the assertion that goes red if it is ever extended to
// lowerings — where the frozen grid measures 30 crossings against 15.
{
  let commandedAmps: number | null = null;
  let lastCommandAtMs: number | null = null;
  const commanded: number[] = [];
  for (const tick of SEPTEMBER_18_TICKS) {
    // ⚠️ Through `decideOnRing`, which takes the reading FROM the ring and throws when there is
    // none. Open-coded here it needed a `?? 48` fallback — a fabricated reading standing in for
    // the throw, in the section whose whole point is replaying what the bike really saw.
    const decision = decideOnRing(SEPTEMBER_18_EPISODE, tick.atMs, commandedAmps ?? 80, {
      ceilingAmps: 80,
      commandedAmps,
      lastCommandAtMs,
    });
    if (decision.kind === "command") {
      lastCommandAtMs = tick.atMs;
      commandedAmps = decision.amps;
    }
    commanded.push(commandedAmps ?? 80);
  }
  const bike = SEPTEMBER_18_TICKS.map(tick => tick.commanded);
  if (commanded.join(",") !== bike.join(",")) {
    failures.push(
      `§20 replayed over session B's translated rings the rule commands ${commanded.join(",")}, where the bike commanded ` +
        `${bike.join(",")}. The descent is deliberately untouched — a pace on lowerings crosses ` +
        `${CLIFF_C} °C on twice as many frozen plants — so a change here is a change to the half #276 did not ask for`
    );
  }
}
// ⚠️ SESSION A, AND THE PART OF #276 THIS DOES NOT FIX. Eleven ticks at the 35 A floor with the
// reading unmoved at 53 for 18.1 minutes. The rule still does not raise inside that window, and
// that is deliberate: at a reading of 53 the pack is anywhere in [53, 54), and the give-back
// spends only what the silence has established BEYOND that half-degree. Measured cost of the
// alternative: DC2 takes three amps back from a true 53.9 and creeps to 55.01 over the next half
// hour, invisibly, because NEAR_CEILING cannot see a sub-degree climb. docs/charge-auto.md.
for (const tick of SEPTEMBER_18_STALL_TICKS) {
  const decision = decideOnRing(SEPTEMBER_18_STALL, tick.atMs, MIN_COMMAND_A, { ceilingAmps: 80 });
  if (decision.kind !== "hold") {
    failures.push(
      `§20 at translated ${tick.clock} the pack reads ${TARGET_C - 1} at the floor with less than a reaction time of proven stillness ` +
        `beyond the sensor's own half-degree, so the rule must not raise yet: got ${JSON.stringify(decision)}`
    );
  }
}
// ⚠️ AND THE TWO HALVES IT DOES FIX, both of them the same constant. MEASURED by porting this
// probe to origin/main: on a still ring the bounded arm returns 0.1 K/min FOR EVER, so
// `(54 − 51) − 1.2` is 1.8 K of headroom every tick and the rule this replaces walks to the 80 A
// CEILING from the floor at a reading of 50, 51 and 52 alike — the give-back running open-loop,
// and the upper half of the ±18 A swing over 2026-09-18's own history. One degree up the same
// constant tips the deadband (`1 − 1.2 = −0.2`) and it FREEZES at 35 A, which is session A.
//
// ⚠️ Both bounds are the discriminating ones: the first is red on origin/main (80 A) and the
// second is red there too (35 A). An earlier pair asserted `≥ 50` and `≤ 40`, which main passes
// at both ends — an assertion that cannot fail, caught in review.
{
  const settledBelow = giveBackFromTheFloor(TARGET_C - 3, 30);
  if (settledBelow > 70) {
    failures.push(
      `§20 a pack sitting still at a reading of ${TARGET_C - 3} °C at the ${MIN_COMMAND_A} A floor reached ${settledBelow} A in ` +
        `30 minutes — the give-back is supposed to be paid for by proven stillness, not to run to the ceiling on a ` +
        `bound that never decays`
    );
  }
  const atTheLastDegree = giveBackFromTheFloor(TARGET_C - 1, 30);
  if (atTheLastDegree < 38) {
    failures.push(
      `§20 a pack sitting still at a reading of ${TARGET_C - 1} °C at the ${MIN_COMMAND_A} A floor reached only ` +
        `${atTheLastDegree} A in 30 minutes — #276 is that it cannot leave the floor there at all, and 34.7 A is ` +
        `what held the original recorded shape at the earlier target`
    );
  }
  if (atTheLastDegree > 45) {
    failures.push(
      `§20 a pack reading ${TARGET_C - 1} °C reached ${atTheLastDegree} A in 30 minutes — that is the band where a true ${TARGET_C - 0.1} ` +
        `creeps past the cliff unseen, so the give-back must stay cautious there`
    );
  }
}

// ── §21 ⚠️ THE PACE: WHAT IT MAY DO, AND HOW OFTEN IT DOES IT ─────────────
//
// The same shape as §15, and for the same reason: a rule that held EVERY raise would satisfy the
// property perfectly and park the charge wherever the first command left it. So the property is
// asserted over generated inputs AND the fire count is pinned over the frozen grid, the way §18
// pins the taper veto.
let paceCases = 0;
let paceHolds = 0;
for (const temperature of PROPERTY_TEMPERATURES) {
  for (const commandedAmps of [20, MIN_COMMAND_A, 40, 55, 70]) {
    for (const samples of [
      climbing(44, temperature),
      rampTo(temperature + 3, temperature),
      steady(temperature, 700_000),
    ]) {
      const base: ChargeAutoInput = {
        ...HEALTHY,
        packTemperatureC: temperature,
        commandedAmps,
        samples,
        nowMs: 700_000,
      };
      const unpaced = decideChargeCurrent(base);
      const paced = decideChargeCurrent({ ...base, lastCommandAtMs: 660_000 });
      paceCases += 1;
      if (JSON.stringify(unpaced) === JSON.stringify(paced)) {
        continue;
      }
      paceHolds += 1;
      if (paced.kind !== "hold" || paced.reason !== CHARGE_AUTO_REASON.MEASURING) {
        failures.push(`§21 the pace produced ${JSON.stringify(paced)} — it may only ever hold, with its own reason`);
      }
      if (unpaced.kind !== "command" || unpaced.amps <= Math.floor(commandedAmps)) {
        failures.push(
          `§21 the pace changed a decision that was not a RAISE (${JSON.stringify(unpaced)} at ${temperature} °C) — ` +
            `waiting to cut crosses the cliff on twice as many frozen plants, so it must never reach one`
        );
      }
      if (temperature >= TARGET_C) {
        failures.push(`§21 at a reading of ${temperature} the pace changed a decision; nothing it does may reach here`);
      }
    }
  }
}
if (paceHolds === 0) {
  failures.push(`§21 the pace never fired across ${paceCases} generated inputs, so the property holds vacuously`);
}

// ⚠️ THE V-SHAPE, and it is the reason the short wait has a second condition. `not-rising`
// compares the WINDOW's endpoints and the window is anchored on the newest sample from BEFORE it
// (src/charge/rate.ts), so a ring that dips and comes back reads "not rising" on a pack that has
// demonstrably risen since the raise. The pair below isolates the branch: the same ring and the
// same tick, differing only in whether the last command predates the dip.
const V_SHAPE: TemperatureSample[] = [
  { atMs: 0, celsius: 51 },
  { atMs: 100_000, celsius: 50 },
  { atMs: 200_000, celsius: 51 },
];
for (const probe of [
  { name: "the reading rose back after the last command", lastCommandAtMs: 150_000, hold: true },
  { name: "the last command predates the dip, so nothing has risen since it", lastCommandAtMs: 50_000, hold: false },
]) {
  const decision = decideChargeCurrent({
    ...HEALTHY,
    packTemperatureC: 51,
    commandedAmps: 40,
    samples: V_SHAPE,
    lastCommandAtMs: probe.lastCommandAtMs,
    nowMs: 600_000,
  });
  if ((decision.kind === "hold") !== probe.hold) {
    failures.push(
      `§21 ${probe.name}: a window still holding the dip looks like stillness, so a raise must wait the whole ` +
        `window there and only there. Wanted ${probe.hold ? "a hold" : "a command"}, got ${JSON.stringify(decision)}`
    );
  }
}

/** Measured at 57/58 °C over CROSSING_GRID; keeps "hold every raise" from passing §21. */
const EXPECTED_GRID_PACE_HOLDS = 743;
// ⚠️ Counted off §18's walk of the SAME 150 plants rather than a third sweep of its own. Three
// pinned numbers — §11's crossing set, §18's veto count and this — are only comparable while all
// three are measured over one set of runs, which §18's comment asserts and a third loop with its
// own options object would have left to luck.
if (gridPaceHolds !== EXPECTED_GRID_PACE_HOLDS) {
  failures.push(
    `§21 the pace held ${gridPaceHolds} of §11's grid ticks, not the pinned ${EXPECTED_GRID_PACE_HOLDS}. Zero would ` +
      `make §21 vacuous and a much larger number would make it a rule rather than a wait — re-derive it and say why`
  );
}

// ── §22 the real runner and the standalone rule command the same archive ──
{
  const holdInput = { ...HEALTHY };
  holdInput.packTemperatureC = CLIFF_C;
  assert.equal(temperatureHold({ ...holdInput, commandedAmps: 70 }, 60).amps, 45);
  assert.equal(temperatureHold({ ...holdInput, commandedAmps: 60 }, 70).amps, 45);
  holdInput.packTemperatureC = TARGET_C;
  holdInput.commandedAmps = 70;
  holdInput.samples = steady(TARGET_C, holdInput.nowMs);
  const held = temperatureHold(holdInput, 60);
  assert.deepEqual([held.decision.kind, held.amps], ["hold", 60]);
  holdInput.packTemperatureC = null;
  const fault = temperatureHold(holdInput, 60);
  assert.deepEqual([fault.fault, fault.amps], ["batt_temp_hi", 60]);
  let replayNowMs = 0;
  let commands: { atMs: number; amps: number }[] = [];
  let expectedCommandCount = 0;
  let refuseNextCommand = false;
  const archiveSignals = SIGNALS.map(definition =>
    definition.key === "batt_temp_hi" || definition.key === "soc" ? { ...definition, deadband: -1 } : definition
  );
  Object.defineProperty(performance, "now", { configurable: true, value: () => replayNowMs });
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    record("soc", 0);
    await Promise.resolve();
    const automatic = startChargeAutomatic({
      commandChargeCurrent: async amps => {
        commands.push({ atMs: replayNowMs, amps });
        const succeeded = !refuseNextCommand;
        refuseNextCommand = false;
        return { succeeded, message: succeeded ? "" : "synthetic refusal" };
      },
    });
    try {
      for (const session of ARCHIVE_SESSIONS) {
        const sessionStartedAtMs = replayNowMs;
        commands = [];
        defineSignals(SIGNALS);
        record("charge_manager_state", 0);
        record("soc", 0);
        record("fast_dc_target_a", 0);
        await Promise.resolve();
        record("charge_manager_state", CHARGE_MANAGER_STATE_DC);
        record("fast_dc_limit_max_a", session.ceilingAmps);
        await Promise.resolve();
        const series = [
          ["batt_temp_hi", session.temperature],
          ["soc", session.soc],
          ["fast_dc_target_a", session.requested],
        ];
        const events = series
          .flatMap(([key, packed]) =>
            (packed ? packed.split(" ") : []).map(entry => {
              const [atMs, value] = entry.split(":").map(Number);
              return { key, atMs, value };
            })
          )
          .sort((left, right) => left.atMs - right.atMs);
        let nextEvent = 0;
        for (let tickAtMs = AUTO_TICK_MS; tickAtMs <= session.spanMs; tickAtMs += AUTO_TICK_MS) {
          // These are already logged change events, including repeated values across resets.
          defineSignals(archiveSignals);
          while (nextEvent < events.length && events[nextEvent].atMs <= tickAtMs) {
            const event = events[nextEvent++];
            replayNowMs = sessionStartedAtMs + event.atMs;
            record(event.key, event.value);
            await Promise.resolve();
          }
          replayNowMs = sessionStartedAtMs + tickAtMs;
          defineSignals(SIGNALS);
          for (const key of [
            "batt_temp_hi",
            "soc",
            "fast_dc_target_a",
            "charge_manager_state",
            "fast_dc_limit_max_a",
          ]) {
            const value = latestValue(key);
            if (value !== null) {
              record(key, value);
            }
          }
          await Promise.resolve();
          mock.timers.tick(AUTO_TICK_MS);
          await Promise.resolve();
        }
        const expected = replayOpenLoop(session, AUTO_TICK_MS / 1000).commandsAt.map(({ atMs, amps }) => ({
          atMs: sessionStartedAtMs + atMs,
          amps,
        }));
        expectedCommandCount += expected.length;
        if (JSON.stringify(commands) !== JSON.stringify(expected)) {
          failures.push(
            `§22 ${session.name}: runner ${JSON.stringify(commands)} differs from rule ${JSON.stringify(expected)}`
          );
        }
      }
      assert.ok(expectedCommandCount > 0, "expected archive commands must not be empty");
      commands = [];
      refuseNextCommand = true;
      record("charge_manager_state", 0);
      await Promise.resolve();
      for (let tick = 0; tick < 3; tick += 1) {
        replayNowMs += AUTO_TICK_MS;
        record("batt_temp_hi", CLIFF_C);
        record("fast_dc_limit_max_a", 75);
        record("charge_manager_state", CHARGE_MANAGER_STATE_DC);
        await Promise.resolve();
        mock.timers.tick(AUTO_TICK_MS);
        await Promise.resolve();
      }
      const attemptedAmps = commands.map(command => command.amps);
      assert.deepEqual(attemptedAmps, [60, 60, 45]);
    } finally {
      automatic.stop();
    }
  } finally {
    mock.timers.reset();
    defineSignals(SIGNALS);
    Reflect.deleteProperty(performance, "now");
  }
}

if (failures.length > 0) {
  console.error(`✗ ${failures.length} charge-auto failure(s):`);
  for (const failure of failures) {
    console.error(`  ✗ ${failure}`);
  }
  process.exit(1);
}
console.log(
  `✓ all ${FAIL_SAFE.length} fail-safe branches hold and none commands a current; the estimator bounds a flat ` +
    `pack rather than calling it unknown, caps a fitted slope by the silence that outlived it, reads unknown on ` +
    `too little history and is not driven by the saw-tooth; across ${REPLAY_SESSIONS.length}×${PLANTS.length} ` +
    `replays the controller never peaks above the do-nothing baseline and never causes a crossing, costing at ` +
    `worst ${worstPenalty.toFixed(1)} min and saving at best ${(-bestSaving).toFixed(1)}; DC2 finishes ` +
    `${saved.toFixed(1)} min sooner and under the cliff, which neither a controller stuck at the ceiling nor one ` +
    `stuck at the floor can do; the floor stays above the ${breakEven.toFixed(1)} A break-even; the step varies ` +
    `with the error down to ${finestStep} A unclamped and reverses at worst ${worstReversals} times against the ` +
    `5 A ratchet's ${SHIPPED_WORST_REVERSALS}; every branch is exercised, every reason code is inside bounds.js ` +
    `and has wording, and taking the controller back is one tap; against translated synthetic episodes a pack at ${TARGET_C} °C ` +
    `holds when it is not heating and is reduced when it is, and one at ${TARGET_C - 1} °C is given current back; the ` +
    `controller does not stand down on the echo of its own command through the real write runner, and does on a ` +
    `setpoint that is not ours; on the translated 2026-09-09 shapes it neither over-throttles nor refuses to ` +
    `climb from 45 A; the session-ahead veto turns a step down into a hold and does nothing else across ` +
    `${propertyCases} generated inputs — never at or above ${TARGET_C} °C, never a raise, never a step — suppresses ` +
    `the over-throttle on translated 2026-09-13 rings, reads the SOC rate as a lower bound and declines above ` +
    `the ${TAPER_KNEE_SOC} % knee, fires on ${untaperedVetoes} of ${untaperedTicks} untapered grid ticks for at ` +
    `worst ${worstVetoCostMin.toFixed(1)} min, brings ${taperedPlantsSaved} of the tapered plants home faster with ` +
    `no new crossing, never once on the replays §3, §4 and §6 pin their numbers over and ${frozenGridVetoes} times on ` +
    `${frozenGridPlants} of §11's frozen plants, which its golden count is measured with; and ${crossings} of ` +
    `${CROSSING_GRID.arrivals.length * CROSSING_GRID.ambients.length * CROSSING_GRID.coolings.length} frozen-grid ` +
    `plants cross the configured cliff; and a session edge re-decides the sentence rather than carrying the last session's over it — NOT_DC on the way out, NO_HISTORY on the way back in, the signal agreeing with state() both times, and nothing commanded`
);

/** A whole-degree ramp over ten minutes, sampled when the integer changes, as the bike delivers it. */
function climbing(fromC: number, toC: number): TemperatureSample[] {
  const samples: TemperatureSample[] = [];
  for (let step = 0; step <= 10; step += 1) {
    samples.push({ atMs: 100_000 + step * 60_000, celsius: Math.floor(fromC + ((toC - fromC) * step) / 10) });
  }
  return samples;
}

/**
 * Decides on a ring, taking the reading FROM the ring's newest sample.
 *
 * ⚠️ Both come from `batt_temp_hi`, so a fixture whose `packTemperatureC` disagrees with its newest
 * sample is an input `decide()` cannot construct — and one such fixture is how "a pack reading 54
 * while cooling" was asserted for a whole release against a ring whose newest reading was 53. The
 * reading is derived here rather than passed, so that class of fixture cannot be written again.
 */
function decideOnRing(
  samples: TemperatureSample[],
  nowMs: number,
  commandedAmps: number,
  over: Partial<ChargeAutoInput> = {}
): ChargeAutoDecision {
  const newest = samples.filter(sample => sample.atMs <= nowMs).at(-1);
  if (newest === undefined) {
    throw new Error("decideOnRing needs at least one sample at or before nowMs");
  }
  return decideChargeCurrent({
    ...HEALTHY,
    packTemperatureC: newest.celsius,
    commandedAmps,
    samples,
    nowMs,
    ...over,
  });
}

/**
 * Every replay the chatter and proportionality assertions are scored over, named.
 *
 * ⚠️ The set A7 names, not a convenient subset. The old reversal check scored `RECOVERY_PLANT`
 * alone — the one plant where the shipped 5 A ratchet reverses once — and so never noticed it
 * reversing fourteen times on DC2/b*2.
 */
function everyReplay(): { name: string; commands: number[] }[] {
  const runs: { name: string; commands: number[] }[] = [];
  for (const session of REPLAY_SESSIONS) {
    for (const plant of PLANTS) {
      runs.push({
        name: `${session.name}/${plant.name}`,
        commands: replayCharge({
          arrivalC: session.arrivalC,
          ambientC: session.ambientC + plant.ambientOffset,
          fromSoc: session.fromSoc,
          toSoc: session.toSoc,
          cooling: plant.cooling,
        }).commands,
      });
    }
  }
  for (const cold of COLD_PLANTS) {
    runs.push({
      name: cold.name,
      commands: replayCharge({
        arrivalC: cold.arrivalC,
        ambientC: cold.ambientC,
        fromSoc: 20,
        toSoc: 80,
        cooling: cold.cooling,
      }).commands,
    });
  }
  runs.push({
    name: RECOVERY_PLANT.name,
    commands: replayCharge({ ...RECOVERY_PLANT, fromSoc: 20, toSoc: 80 }).commands,
  });
  return runs;
}

/**
 * Whole-degree crossings at exactly `perMinute`, the newest landing on `RATE_WINDOW_MS`.
 *
 * Three points, so the estimator fits a slope rather than bounding one, and zero silence at the
 * end, so the silence cap cannot bind and the rate under test is the rate asked for.
 */
function atRate(celsius: number, perMinute: number): TemperatureSample[] {
  const stepMs = 60_000 / Math.abs(perMinute);
  const direction = Math.sign(perMinute);
  const samples: TemperatureSample[] = [];
  for (let back = 2; back >= 0; back -= 1) {
    samples.push({ atMs: RATE_WINDOW_MS - back * stepMs, celsius: celsius - back * direction });
  }
  return samples;
}

/** A whole-degree ramp ending exactly on `toC`, so the ring's newest sample is the reading. */
function rampTo(fromC: number, toC: number): TemperatureSample[] {
  const direction = Math.sign(toC - fromC);
  const samples: TemperatureSample[] = [];
  for (let step = 0; step <= Math.abs(toC - fromC); step += 1) {
    samples.push({ atMs: step * 150_000, celsius: fromC + step * direction });
  }
  return samples;
}

/**
 * How many times a command series changes direction. The one definition, used by §6 and §18.
 *
 * ⚠️ It carries the direction ACROSS a zero step, where the pair-at-a-time version §6 used to spell
 * out inline did not. On this data the two agree and `SHIPPED_WORST_REVERSALS` did not move when
 * they were merged — `stepTo` returns a HOLD rather than a command when the step lands on the
 * current value, so two consecutive entries of `commands` can never be equal and no zero step
 * exists to disagree about. Merged anyway: one word with two laws in one file is an invitation to
 * "deduplicate" them later and move a pinned number without noticing.
 */
function reversalCount(commands: number[]): number {
  let count = 0;
  let direction = 0;
  for (let index = 1; index < commands.length; index += 1) {
    const step = Math.sign(commands[index] - commands[index - 1]);
    if (step !== 0 && direction !== 0 && step !== direction) {
      count += 1;
    }
    if (step !== 0) {
      direction = step;
    }
  }
  return count;
}

/**
 * A SOC ring ending on `percent`, climbing at the ~1.9 %/min every DC session in the log shows at
 * full current. Eleven points 32 s apart, so the span clears RATE_MIN_SPAN_MS with room.
 */
function socRamp(percent: number): SocSample[] {
  const samples: SocSample[] = [];
  for (let back = 10; back >= 0; back -= 1) {
    samples.push({ atMs: 700_000 - back * 32_000, percent: percent - back });
  }
  return samples;
}

/** Whole-percent SOC readings `stepMs` apart, for the estimator's own probes. */
function socAt(percents: number[], stepMs: number): SocSample[] {
  return percents.map((percent, index) => ({ atMs: index * stepMs, percent }));
}

/** What `fast_dc_target_a` read at a given point in the 2026-09-13 stop. */
function requestedAmpsAt(atMs: number): number {
  return SEPTEMBER_13_REQUEST_A.filter(step => step.atMs <= atMs).at(-1)?.amps ?? 0;
}

/** A pack sitting still: the reading never moves, which is what bounds rather than blinds the rate. */
function steady(celsius: number, spanMs: number): TemperatureSample[] {
  return [
    { atMs: 0, celsius },
    { atMs: spanMs / 2, celsius },
    { atMs: spanMs, celsius },
  ];
}

/** The hottest cell oscillating on a ~2 min period with no bulk drift under it. */
function sawtoothAround(celsius: number): TemperatureSample[] {
  // Three distinct values, so this reaches the SLOPE path rather than being bounded away — the
  // assertion is about the slope not tracking the oscillation, so it has to get there.
  const swing = [0, 1, 2, 1];
  const samples: TemperatureSample[] = [];
  for (let step = 0; step <= 12; step += 1) {
    samples.push({ atMs: step * 50_000, celsius: celsius + swing[step % swing.length] });
  }
  return samples;
}

/**
 * A pack sitting perfectly still at `reading`, commanded at the floor: what the rule has given it
 * back after `minutes` of 60 s ticks.
 *
 * ⚠️ The ring holds ONE unmoved sample, which is what a settled pack produces — the estimator
 * anchors on it, so the answer is `not-rising` rather than `unknown`, and the silence grows tick by
 * tick exactly as it does on the bike.
 */
function giveBackFromTheFloor(reading: number, minutes: number): number {
  const samples: TemperatureSample[] = [{ atMs: 0, celsius: reading }];
  const startMs = 1_200_000;
  let commandedAmps = MIN_COMMAND_A;
  let lastCommandAtMs: number | null = null;
  for (let tick = 0; tick < minutes; tick += 1) {
    const nowMs = startMs + tick * 60_000;
    const decision = decideOnRing(samples, nowMs, commandedAmps, { ceilingAmps: 80, lastCommandAtMs });
    if (decision.kind === "command") {
      lastCommandAtMs = nowMs;
      commandedAmps = decision.amps;
    }
  }
  return commandedAmps;
}

/** Preserve a recorded slope at the current boundary without changing the archived fixture. */
function atCurrentTarget(samples: TemperatureSample[]): TemperatureSample[] {
  return samples.map(sample => ({ ...sample, celsius: sample.celsius + TARGET_SHIFT_C }));
}
