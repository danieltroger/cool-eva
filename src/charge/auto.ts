import { ageMs, latestValue, onChange, record } from "../can/signals.ts";
import { monotonicNow } from "../monotonic.ts";
import { isPackTemperaturePlausible } from "../fan/curve.ts";
import { RATE_WINDOW_MS, type TemperatureSample } from "./rate.ts";
import { isSocPlausible, SOC_WINDOW_MS, type SocSample } from "./soc.ts";
import {
  CHARGE_AUTO_REASON,
  CHARGE_MANAGER_STATE_DC,
  type ChargeAutoDecision,
  type ChargeAutoInput,
  type ChargeAutoReason,
} from "./auto-curve.ts";
import { temperatureHold } from "./limits/temperature-hold.ts";
import { composeLimits, type ChargeLimitId } from "./limits/compose.ts";
import { chargeReading, readChargeLimits } from "./readings.ts";
import { startFuseWatch, updateFuseWatch, type FuseWatch } from "./fuse-watch.ts";
import { chargeForecastInput, type ChargeTick } from "./view.ts";

// All commands use the existing charge-current write gates and audit path.
// Applicability, per-charge memory and echo constraints: docs/charge-auto.md.

/** How often the rule is re-evaluated. */
export const AUTO_TICK_MS = 60_000;

/** Which mode the controller is in, as `charge_auto_mode` carries it. */
export const CHARGE_AUTO_MODE_CODE = { off: 0, automatic: 1 } as const;

export type ChargeAutoMode = keyof typeof CHARGE_AUTO_MODE_CODE;

export interface ChargeAutoState {
  mode: ChargeAutoMode;
  /** The last decision's reason, so the page can say what it is doing and why. */
  reason: ChargeAutoReason;
  /** What it last commanded this session, or null. */
  commandedAmps: number | null;
  riderCeilingAmps?: number | null;
  targetSocPercent?: number;
  offPending?: boolean;
}

/** What the controller needs from the write runner, narrowed to the one action it uses. */
export interface ChargeCommandSink {
  commandChargeCurrent: (amps: number) => Promise<{ succeeded: boolean; message: string }>;
}

/** Where a charge current came from. `manual` is the rider, from the phone; `automatic` is us. */
export type ChargeCommandOrigin = "manual" | "automatic";

export interface ChargeAutomaticOptions {
  /** Whether the controller may act at all — `CHARGE_AUTO_ENABLED`, read once in src/index.ts. */
  enabled?: boolean;
  customBmsConfigurationFlashed?: boolean;
  coolantProbesEnabled?: boolean;
  radiatorFanEnabled?: boolean;
}

export interface ChargeAutomatic {
  state: () => ChargeAutoState;
  lastTick: () => ChargeTick | null;
  setTarget: (percent: number) => void;
  setCeiling: (amps: number) => Promise<string | null>;
  /** Switches the controller on or off from the dashboard. In memory only. */
  setMode: (mode: ChargeAutoMode) => void;
  // Before transmit: the exact echo can arrive inside the write's awaits. A manual write sets
  // the ceiling now; its re-decision waits for the regular tick because the bus lease is held.
  noteChargeCurrentOutgoing: (amps: number, origin: ChargeCommandOrigin) => void;
  /** Stops the loop and unsubscribes. Called from index.ts's shutdown. */
  stop: () => void;
}

/**
 * Starts the automatic charge-current controller.
 *
 * `sink` is how a command reaches the bike — the write runner's own action, passed in rather than
 * imported, so the check can drive a whole replayed stop without a bus.
 */
export function startChargeAutomatic(sink: ChargeCommandSink, options: ChargeAutomaticOptions = {}): ChargeAutomatic {
  if (options.enabled === false || options.customBmsConfigurationFlashed !== true) {
    // ⚠️ Inert, not merely held: with the env switch off there is nothing to subscribe to, no ring
    // worth filling and no rule worth running every minute for the life of the bike. One mode
    // record so the ride log says why nothing happened. src/fan/auto.ts does the same when the fan
    // cannot be driven at all.
    record("charge_auto_mode", CHARGE_AUTO_MODE_CODE.off);
    record("charge_auto_reason", CHARGE_AUTO_REASON.DISABLED);
    let targetSocPercent = 80;
    let riderCeilingAmps: number | null = null;
    return {
      state: () => ({
        mode: "off",
        reason: CHARGE_AUTO_REASON.DISABLED,
        commandedAmps: null,
        riderCeilingAmps,
        targetSocPercent,
      }),
      lastTick: () => null,
      setTarget: percent => {
        targetSocPercent = percent;
      },
      setCeiling: async amps => {
        if (!options.customBmsConfigurationFlashed) return "Charge control is unavailable on this bike.";
        const outcome = await sink.commandChargeCurrent(amps);
        if (outcome.succeeded) {
          riderCeilingAmps = amps;
        }
        return outcome.succeeded ? null : outcome.message;
      },
      setMode: () =>
        console.warn(
          "charge-auto: ignoring a mode change — automatic current reduction is not allowed in Settings → Charging"
        ),
      noteChargeCurrentOutgoing: () => {},
      stop: () => {},
    };
  }
  const context: AutoContext = {
    sink,
    mode: "automatic",
    reason: CHARGE_AUTO_REASON.NO_HISTORY,
    lastCommand: null,
    temperatureHoldAmps: null,
    lastSentAmps: null,
    options,
    riderCeilingAmps: null,
    commandInForceAmps: null,
    offWritePending: false,
    fuseWatch: startFuseWatch(),
    faultState: "",
    targetSocPercent: 80,
    lastTick: null,
    session: 0,
    samples: [],
    socSamples: [],
    // Decided here because this is the instant the listener starts; `rememberSoc` says why it
    // matters. ⚠️ `isSocPlausible` rather than a null test: `soc` is the raw `data[1]` of `0x200`
    // and `record()` has no plausibility gate, so a `255` already in `liveState` would otherwise
    // answer "a SOC is known", disarm this, and the sample would be kept with nothing said.
    firstSocMayNotBeACrossing: !isSocPlausible(latestValue("soc")),
    inFlight: false,
    lastSessionState: null,
    timer: null,
    unsubscribe: null,
  };
  context.unsubscribe = onChange(changed => {
    if (changed["batt_temp_hi"] !== undefined) {
      remember(context, changed["batt_temp_hi"].value);
    }
    if (changed["soc"] !== undefined) {
      rememberSoc(context, changed["soc"].value);
    }
    // ⚠️ Reset on ENTERING a DC session as well as leaving one. Resetting only on exit leaves the
    // ring full of temperatures from the ride in — a hot pack cooling on the way to the charger
    // reads as a falling rate, and the first tick of the new charge decides on it.
    const session = changed["charge_manager_state"];
    if (session !== undefined && session.value !== context.lastSessionState) {
      context.lastSessionState = session.value;
      forgetSession(context);
    }
    const observed = changed["dc_charge_limit_selected_a"];
    if (observed !== undefined && observed.value >= 1 && chargeReading("dc_charge_limit_selected_a").fault === null) {
      const riderSetpoint = isRiderSetpoint(context, observed.value);
      if (riderSetpoint || context.commandInForceAmps !== null) {
        context.commandInForceAmps = observed.value;
      }
      if (riderSetpoint) {
        context.riderCeilingAmps = observed.value;
        void runTick(context);
      }
    }
    if (changed["pack_a"] !== undefined || session !== undefined) {
      updateFuseWatch(context.fuseWatch, commandInForce(context));
    }
  });
  context.timer = setInterval(() => void runTick(context), AUTO_TICK_MS);
  context.timer.unref?.();
  publishMode(context);
  return {
    state: () => stateOf(context),
    lastTick: () => context.lastTick,
    setTarget: percent => {
      context.targetSocPercent = percent;
      void runTick(context);
    },
    setCeiling: async amps => {
      context.riderCeilingAmps = amps;
      if (context.mode === "off") {
        context.offWritePending = true;
      }
      await runTick(context);
      return null;
    },
    setMode: mode => {
      const switchingOff = mode === "off" && context.mode !== "off";
      context.offWritePending = mode === "off" && (switchingOff || context.offWritePending);
      context.mode = mode;
      publishMode(context);
      void runTick(context, switchingOff);
      console.warn(`charge-auto: mode set to ${mode}`);
    },
    noteChargeCurrentOutgoing: (amps, origin) => {
      context.lastSentAmps = amps;
      if (origin === "manual") {
        context.riderCeilingAmps = amps;
      }
    },
    stop: () => {
      if (context.timer) {
        clearInterval(context.timer);
        context.timer = null;
      }
      context.unsubscribe?.();
      context.unsubscribe = null;
    },
  };
}

interface AutoContext {
  sink: ChargeCommandSink;
  mode: ChargeAutoMode;
  reason: ChargeAutoReason;
  // Amps and their monotonic command instant are one fact: pace.ts needs both.
  lastCommand: { amps: number; atMs: number } | null;
  temperatureHoldAmps: number | null;
  /** The last current this Pi put on the bus, automatic or hand-set. The echo test compares to it. */
  lastSentAmps: number | null;
  options: ChargeAutomaticOptions;
  riderCeilingAmps: number | null;
  commandInForceAmps: number | null;
  offWritePending: boolean;
  fuseWatch: FuseWatch;
  faultState: string;
  targetSocPercent: number;
  lastTick: ChargeTick | null;
  session: number;
  samples: TemperatureSample[];
  socSamples: SocSample[];
  /** Whether the next SOC reading kept would be this process's first, and so not a crossing. */
  firstSocMayNotBeACrossing: boolean;
  /** True while a command is in flight, so a slow POST cannot overlap the next tick. */
  inFlight: boolean;
  /** The last `charge_manager_state` seen, so entering and leaving a session are both edges. */
  lastSessionState: number | null;
  timer: ReturnType<typeof setInterval> | null;
  unsubscribe: (() => void) | null;
}

async function runTick(context: AutoContext, sendCommand = true): Promise<void> {
  if (context.inFlight) {
    // A command outlasting a tick is not a reason to send another one at the same pack.
    return;
  }
  let decision: ReturnType<typeof decide> | null = null;
  try {
    decision = decide(context);
    setReason(context, decision.reason);
    if (!sendCommand || decision.kind !== "command") {
      return;
    }
    context.inFlight = true;
    const offWrite = context.mode === "off";
    const outcome = await context.sink.commandChargeCurrent(decision.amps);
    if (outcome.succeeded) {
      if (offWrite) {
        context.offWritePending = false;
      }
      // ⚠️ Recorded where `commandedAmps` is, and only on a command that LANDED: a refused one
      // changed no current, so making the rule wait to measure it would suppress the next tick for
      // nothing. The current in force can be the bike's selection rather than one we sent,
      // so a healthy minimum can rise from it; pacing starts only when our own command lands.
      context.lastCommand = { amps: decision.amps, atMs: monotonicNow() };
      context.commandInForceAmps = decision.amps;
      if (context.lastTick) {
        context.lastTick.requestAmps = decision.amps;
      }
      if (decision.holdAmps !== undefined) {
        context.temperatureHoldAmps = decision.holdAmps;
      }
      record("charge_auto_target_a", decision.amps);
    } else {
      // Not swallowed: a refused command means the bike is not where the rule thought it was, and
      // the next tick will re-read the bus and decide again from what is actually true.
      console.warn(`charge-auto: ${decision.amps} A refused — ${outcome.message}`);
    }
  } catch (err) {
    console.error(
      `charge-auto: ${decision?.kind === "command" ? `commanding ${decision.amps} A` : "deciding current"} failed`,
      err
    );
  } finally {
    context.inFlight = false;
  }
}

/** Reads the bus and asks the pure rule. Separate so the reading is visible next to the decision. */
function decide(context: AutoContext): ChargeAutoDecision & { holdAmps?: number | null } {
  const packTemperatureC = chargeReading("batt_temp_hi").value;
  const ceiling = chargeReading("fast_dc_limit_max_a").value;
  const input: ChargeAutoInput = {
    enabled: context.mode === "automatic",
    packTemperatureC,
    packTemperatureAgeMs: ageMs("batt_temp_hi"),
    packTemperaturePlausible: true,
    chargeManagerState: latestValue("charge_manager_state"),
    chargeManagerStateAgeMs: ageMs("charge_manager_state"),
    ceilingAmps: ceiling,
    commandedAmps: commandInForce(context),
    riderOverride: false,
    samples: context.samples,
    socPercent: chargeReading("soc").value,
    socAgeMs: ageMs("soc"),
    socSamples: context.socSamples,
    // ⚠️ What the VEHICLE asks the station for, not what flows: `0x615` b2 leads the delivered
    // current by 0.03-2.40 s in all eight captured ramps (docs/charge-manager.md), and it is the
    // signal the pack's own taper moves. `pack_a` would answer the same question later and noisier.
    requestedAmps: chargeReading("fast_dc_target_a").value,
    lastCommandAtMs: context.lastCommand?.atMs ?? null,
    nowMs: monotonicNow(),
  };
  const hold = temperatureHold(input, context.temperatureHoldAmps);
  if (chargeReading("charge_manager_state").value !== CHARGE_MANAGER_STATE_DC) {
    return { kind: "hold", reason: context.mode === "off" ? CHARGE_AUTO_REASON.DISABLED : CHARGE_AUTO_REASON.NOT_DC };
  }
  if (ceiling === null || ceiling < 1) {
    return {
      kind: "hold",
      reason: context.mode === "off" ? CHARGE_AUTO_REASON.DISABLED : CHARGE_AUTO_REASON.NO_CEILING,
    };
  }
  const fuse = updateFuseWatch(context.fuseWatch, commandInForce(context));
  record("charge_fuse_allowance_a", fuse.amps);
  const { limits, faults, rows } = readChargeLimits(
    ceiling,
    context.riderCeilingAmps ?? ceiling,
    hold,
    fuse,
    context.options,
    context.targetSocPercent
  );
  const faultState = [...faults, ...(fuse.fallback === null ? [] : [`fuse fallback: ${fuse.fallback}`])].join("; ");
  if (faultState !== context.faultState) {
    console.warn(`charge-auto: limit inputs ${faultState || "cleared"}`);
    context.faultState = faultState;
  }
  const minimum = composeLimits(limits);
  const inForce = commandInForce(context);
  let amps = Math.max(1, Math.floor(minimum.amps));
  const heldByFault = faults.length > 0 && (inForce === null || inForce < amps);
  const bindingId =
    context.mode === "off"
      ? "riderCeiling"
      : heldByFault
        ? rows.find(row => row.fault !== null)!.id
        : minimum.bindingId;
  context.lastTick = {
    session: context.session,
    rows,
    bindingId,
    requestAmps: inForce,
    socPercent: chargeReading("soc").value,
    deliveredAmps: chargeReading("pack_a").value,
    forecastInput: chargeForecastInput(
      context.targetSocPercent,
      context.riderCeilingAmps ?? ceiling,
      context.fuseWatch.history
    ),
  };
  if (context.mode === "off") {
    if (context.offWritePending) {
      record("charge_request_limit", CHARGE_REQUEST_LIMIT_IDS.indexOf("riderCeiling"));
    }
    return context.offWritePending
      ? {
          kind: "command",
          amps: Math.min(ceiling, context.riderCeilingAmps ?? ceiling),
          reason: CHARGE_AUTO_REASON.DISABLED,
        }
      : { kind: "hold", reason: CHARGE_AUTO_REASON.DISABLED };
  }
  record("charge_request_limit", CHARGE_REQUEST_LIMIT_IDS.indexOf(bindingId));
  if (faults.length > 0) {
    if (inForce === null) {
      return { kind: "hold", reason: hold.decision.reason };
    }
    amps = Math.min(amps, inForce);
  }
  return amps === inForce
    ? { kind: "hold", reason: hold.decision.reason }
    : { kind: "command", amps, reason: hold.decision.reason, holdAmps: hold.amps };
}

function remember(context: AutoContext, celsius: number): void {
  // ⚠️ Gated, like everything else that reaches a decision. A single implausible frame — the pack
  // reporting 0 °C, which this bus does — would otherwise turn a gentle climb into a steep fall and
  // step the current UP. public/lib/bounds.js exists for the same reason on the display side.
  if (!isPackTemperaturePlausible(celsius)) {
    console.warn(`charge-auto: ignoring an implausible pack temperature of ${celsius} °C`);
    return;
  }
  const atMs = monotonicNow();
  context.samples.push({ atMs, celsius });
  // ⚠️ Keeps ONE sample older than the window: the estimator anchors on it, because a pack holding
  // a single whole degree emits nothing and the window would otherwise empty into `unknown`. Trim
  // to the second-oldest instead of the oldest, so exactly one survives.
  const oldest = atMs - RATE_WINDOW_MS;
  while (context.samples.length > 1 && context.samples[1].atMs < oldest) {
    context.samples.shift();
  }
}

// SOC samples must be crossings. The startup and invalid-reading holes are in
// docs/dc-taper.md, "The first SOC sample, and why it is a crossing".
function rememberSoc(context: AutoContext, percent: number): void {
  if (!isSocPlausible(percent)) {
    console.warn(`charge-auto: ignoring an implausible SOC of ${percent} %`);
    return;
  }
  if (context.firstSocMayNotBeACrossing) {
    context.firstSocMayNotBeACrossing = false;
    console.warn(
      `charge-auto: keeping a first SOC of ${percent} % with no crossing instant behind it — no usable SOC had ` +
        "been recorded when this controller subscribed, so the first rate this session reports may over-state by " +
        "up to one whole point"
    );
  }
  const atMs = monotonicNow();
  context.socSamples.push({ atMs, percent });
  // ⚠️ SOC_WINDOW_MS, not the thermal constant next to it. The same number today and deliberately a
  // separate one: src/charge/soc.ts § SOC_WINDOW_MS is the indirection, and reaching past it means a
  // thermal argument that shortens RATE_WINDOW_MS silently trims this ring inside the estimator's
  // own window.
  const oldest = atMs - SOC_WINDOW_MS;
  while (context.socSamples.length > 0 && context.socSamples[0].atMs < oldest) {
    context.socSamples.shift();
  }
}

// Rings never cross an unplug. The reason is re-decided too (#204); no boundary writes.
function forgetSession(context: AutoContext): void {
  context.session += 1;
  context.lastTick = null;
  context.lastCommand = null;
  context.temperatureHoldAmps = null;
  context.lastSentAmps = null;
  context.commandInForceAmps = null;
  if (context.lastSessionState === CHARGE_MANAGER_STATE_DC) {
    context.mode = "automatic";
    context.riderCeilingAmps = null;
    context.offWritePending = false;
    publishMode(context);
  }
  context.samples.length = 0;
  context.socSamples.length = 0;
  void runTick(context, false);
}

// Byte-identical echoes were measured in 21/21 sends; see docs/charge-auto.md, "Taking it back".
function isRiderSetpoint(context: AutoContext, observedAmps: number): boolean {
  return observedAmps !== context.lastSentAmps;
}

function publishMode(context: AutoContext): void {
  record("charge_auto_mode", CHARGE_AUTO_MODE_CODE[stateOf(context).mode]);
}

// Keep the HTTP state and ride-log reason together (#204).
function setReason(context: AutoContext, reason: ChargeAutoReason): void {
  context.reason = reason;
  record("charge_auto_reason", reason);
}

function stateOf(context: AutoContext): ChargeAutoState {
  return {
    mode: context.mode,
    reason: context.reason,
    commandedAmps: context.lastCommand?.amps ?? null,
    riderCeilingAmps: context.riderCeilingAmps ?? latestValue("fast_dc_limit_max_a"),
    targetSocPercent: context.targetSocPercent,
    offPending: context.offWritePending,
  };
}

function commandInForce(context: AutoContext): number | null {
  return context.commandInForceAmps;
}

export const CHARGE_REQUEST_LIMIT_IDS: readonly ChargeLimitId[] = [
  "riderCeiling",
  "tooHot",
  "heat",
  "plating",
  "fuse",
  "temperatureHold",
];
