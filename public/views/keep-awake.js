// @ts-check
import van from "../vendor/van-1.6.1.js";
import { arm, armDwellElapsed, armed, refuseKeyRepeat } from "../lib/arming.js";
import { systemStatus } from "../lib/store.js";
import { request } from "../lib/transport.js";

export function KeepAwakeControl() {
  return div(
    { class: "layout-compact-stack" },
    span({ class: "label" }, () => (systemStatus.val?.keepAwake ? "Keeping awake" : "Keep awake")),
    span({ class: "service-sub" }, () =>
      systemStatus.val?.keepAwake
        ? `${Math.ceil(systemStatus.val.keepAwake.remainingMs / 60_000)} min left. Uses battery power while awake.`
        : "Keep logging after key-off. Uses battery power while awake."
    ),
    div(
      { class: "layout-row fan-choices", hidden: () => !!systemStatus.val?.keepAwake },
      [30, 90, 180].map(choice =>
        button(
          {
            class: "control-button",
            "aria-pressed": () => String(minutes.val === choice),
            disabled: sending,
            onclick: () => {
              minutes.val = choice;
              armed.val = "";
            },
          },
          `${choice} min`
        )
      )
    ),
    div(
      { class: "layout-row-end" },
      button(
        {
          class: "service-button service-write",
          disabled: sending,
          onkeydown: refuseKeyRepeat,
          onclick: () => {
            if (systemStatus.rawVal?.keepAwake) return performKeepAwake("stop");
            if (armed.val !== KEEP_AWAKE_KEY) {
              arm(KEEP_AWAKE_KEY);
              return;
            }
            if (!armDwellElapsed()) {
              return;
            }
            armed.val = "";
            void performKeepAwake("start");
          },
        },
        () =>
          systemStatus.val?.keepAwake
            ? "Stop keep-awake"
            : armed.val === KEEP_AWAKE_KEY
              ? `Confirm ${minutes.val} min`
              : "Keep awake"
      )
    ),
    span({ class: "service-feedback bad", role: "status" }, () => message.val)
  );
}

const { button, div, span } = van.tags;
const KEEP_AWAKE_KEY = "keep-awake";
const minutes = van.state(90);
const sending = van.state(false);
const message = van.state("");

/** @param {"start" | "stop"} action */
async function performKeepAwake(action) {
  sending.val = true;
  message.val = "";
  try {
    const response = await request(`/keep-awake?action=${action}&minutes=${minutes.rawVal}`, {
      method: "POST",
      headers: { "X-Cool-Eva": "keep-awake" },
    });
    const reply = /** @type {import("../../src/http/keep-awake.ts").KeepAwakeReply} */ (await response.json());
    const system = systemStatus.rawVal;
    if (system) {
      systemStatus.val = { ...system, keepAwake: reply.keepAwake };
    }
    message.val = reply.ok ? "" : reply.message;
  } catch (error) {
    console.warn("keep-awake: request failed", error);
    message.val = "Could not reach the Pi.";
  } finally {
    sending.val = false;
  }
}
