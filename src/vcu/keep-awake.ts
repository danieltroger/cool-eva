import type { RawChannel } from "socketcan";
import { monotonicNow, since } from "../monotonic.ts";
import { acquireBus, type BusLease } from "./bus-lease.ts";
import { createVcuKwpClient, type VcuKwpClient } from "./kwp-client.ts";
import type { ServiceGateVerdict } from "./service-gate.ts";

export function createKeepAwake(options: KeepAwakeOptions): KeepAwake {
  const context: Context = { options, hold: null };
  return {
    start: (minutes = 90) => start(context, minutes),
    stop: () => end(context, context.hold),
    status: () => context.hold && { remainingMs: remaining(context, context.hold) },
    handleCanFrame: (id, data) => context.hold?.client.handleFrame(id, data) ?? false,
  };
}

export interface KeepAwakeStatus {
  remainingMs: number;
}

export interface KeepAwake {
  start: (minutes?: number) => Promise<{ ok: boolean; message: string }>;
  stop: () => void;
  status: () => KeepAwakeStatus | null;
  handleCanFrame: (id: number, data: Buffer) => boolean;
}

interface KeepAwakeOptions {
  channel: () => RawChannel | null;
  gate: () => ServiceGateVerdict;
  chargePathLive: () => boolean;
  durationMs?: number;
  testerPeriodMs?: number;
}

interface Hold {
  client: VcuKwpClient;
  lease: BusLease;
  startedAt: number;
  durationMs: number;
  lastA9ReplyAt: number;
  timer?: ReturnType<typeof setTimeout>;
}

interface Context {
  options: KeepAwakeOptions;
  hold: Hold | null;
}

async function start(context: Context, minutes: number): Promise<{ ok: boolean; message: string }> {
  if (![30, 90, 180].includes(minutes)) {
    return { ok: false, message: "Choose 30, 90 or 180 minutes." };
  }
  const gate = context.options.gate();
  if (!gate.safe) {
    console.log("keep-awake: start refused by safety gate:", gate.blockers.join("; "));
    return { ok: false, message: "Park with the key on first." };
  }
  if (context.options.chargePathLive()) {
    return { ok: false, message: "Unplug the bike before starting Keep awake." };
  }
  const channel = context.options.channel();
  if (!channel) {
    return { ok: false, message: "The CAN adapter is unavailable." };
  }
  const admission = acquireBus("keep awake");
  if (!admission.ok) {
    return { ok: false, message: `${admission.heldBy} is using the bus — one thing at a time.` };
  }
  const startedAt = monotonicNow();
  const hold: Hold = {
    client: createVcuKwpClient(channel),
    lease: admission.lease,
    startedAt,
    durationMs: context.options.durationMs ?? minutes * 60_000,
    lastA9ReplyAt: startedAt,
  };
  context.hold = hold;
  const opened = await tick(context, hold, true);
  return opened ? { ok: true, message: "Keeping awake." } : { ok: false, message: "Could not keep the bike awake." };
}

async function tick(context: Context, hold: Hold, opening = false): Promise<boolean> {
  for (const target of ["A9", "A8"] as const) {
    const motion = context.options
      .gate()
      .checks.some(
        check => ["speed_can_kmh", "motor_rpm_can", "moving", "go"].includes(check.key) && check.state === "unsafe"
      );
    if (context.hold !== hold || remaining(context, hold) === 0 || since(hold.lastA9ReplyAt) >= 3000 || motion) {
      end(context, hold);
      return false;
    }
    const answered = await (opening ? hold.client.openSession(target) : hold.client.ping(target));
    if (opening && !answered) {
      end(context, hold);
      return false;
    }
    if (target === "A9" && answered) {
      hold.lastA9ReplyAt = monotonicNow();
    }
  }
  if (context.hold !== hold) return false;
  hold.timer = setTimeout(
    () =>
      void tick(context, hold).catch(error => {
        console.error("keep-awake: tick failed; ending the hold", error);
        end(context, hold);
      }),
    Math.min(context.options.testerPeriodMs ?? 500, remaining(context, hold))
  );
  return true;
}

function remaining(context: Context, hold: Hold): number {
  return Math.max(0, hold.durationMs - since(hold.startedAt));
}

function end(context: Context, hold: Hold | null): void {
  if (!hold || context.hold !== hold) return;
  clearTimeout(hold.timer);
  hold.client.stop();
  hold.lease.release();
  context.hold = null;
}
