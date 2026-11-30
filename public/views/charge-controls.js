// @ts-check
import van from "../vendor/van-1.6.1.js";
import { chargeLimits, connection, peek, valueOf } from "../lib/store.js";
import { freshValue } from "../lib/reading-status.js";
import { writesEnabled, liveCeiling, onChargeSessionEnd } from "../lib/charge-write.js";
import { settings } from "../lib/settings.js";
import { chargeEdit } from "../lib/charge-edit.js";
import { arm, armed, armDwellElapsed, refuseKeyRepeat } from "../lib/arming.js";
import { request } from "../lib/transport.js";

export function ChargeCurveCeilingControl() {
  return div(
    { class: "layout-field", hidden: () => !writesEnabled() },
    span({ class: "charge-label" }, "Charge curve ceiling"),
    div(
      { class: "charge-control-row" },
      div(
        { class: "layout-row charge-entry" },
        input({
          class: "probe-input charge-input",
          name: "charge-curve-ceiling",
          type: "number",
          inputmode: "numeric",
          min: 1,
          max: () => liveCeiling("dc"),
          "aria-label": "Charge curve ceiling in amperes",
          disabled: () => busy.val || liveCeiling("dc") === null,
          value: () => ceilingEdit().text,
          oninput: event => {
            ceilingDraft.val = /** @type {HTMLInputElement} */ (event.target).value;
            armed.val = "";
          },
        }),
        span({ class: "unit" }, "A")
      ),
      button(
        {
          class: "control-button writes",
          disabled: () => busy.val || !ceilingEdit().changed,
          onkeydown: refuseKeyRepeat,
          onclick: setCeiling,
        },
        () => (armed.val === "charge-curve-ceiling" ? "Confirm" : "Set")
      )
    )
  );
}

export function ChargeCurveSwitchControl() {
  return div(
    { class: "layout-field", hidden: () => !writesEnabled() },
    div(
      { class: "layout-compact-stack layout-tight-stack" },
      span({ class: "charge-label" }, "Optimised charge curve"),
      span({ class: "charge-sub", "data-auto-status": "", role: "status", title: () => failure.val }, () =>
        failure.val
          ? "Could not change charge control."
          : pendingOff.val
            ? "Not confirmed by the bike yet."
            : chargeControlActive()
              ? "Only disable in emergencies"
              : "Off for this charge"
      )
    ),
    button(
      {
        class: () => (chargeControlActive() ? "service-button service-danger" : "control-button"),
        "data-charge-action": "automatic",
        disabled: () => busy.val,
        onclick: () => (chargeControlActive() ? showWarning() : void postControl("mode", "automatic")),
      },
      () => (chargeControlActive() ? "Switch off" : "Switch on")
    )
  );
}

export function ChargePlanningControl() {
  if (!chargeLimits.rawVal) {
    void readPlanningTarget();
  }
  return div(
    { class: "layout-list-row" },
    div(
      { class: "layout-row charge-entry" },
      span({ class: "charge-label" }, "Fast to"),
      input({
        class: "probe-input charge-input",
        name: "planning-target",
        type: "number",
        inputmode: "numeric",
        min: 1,
        max: 100,
        "aria-label": "Planning target percentage",
        value: () => targetDraft.val ?? String(chargeLimits.val?.targetSocPercent ?? target.val),
        disabled: () => busy.val,
        oninput: event => {
          targetDraft.val = /** @type {HTMLInputElement} */ (event.target).value;
        },
        onchange: () => {
          const edit = chargeEdit(targetDraft.rawVal, target.rawVal, 1, 100);
          if (edit.value !== null) {
            void postControl("target", String(edit.value));
          }
        },
      }),
      span({ class: "unit" }, "%")
    ),
    span({ class: "planning-estimate", "data-planning-estimate": "" }, () => {
      const view = chargeLimits.val;
      if (!view) return "";
      if (
        connection.val !== "live" ||
        (targetDraft.val !== null && Number(targetDraft.rawVal) !== view.targetSocPercent)
      ) {
        return "—";
      }
      const stateOfCharge = freshValue("soc", true);
      if (stateOfCharge !== null && stateOfCharge >= view.targetSocPercent) return "Target passed";
      const minutes = view.forecast?.minutesToTarget;
      return minutes === null || minutes === undefined ? "—" : `≈ ${Math.ceil(minutes)} min`;
    })
  );
}

const { button, dialog, div, h2, input, p, span } = van.tags;
const busy = van.state(false);
const failure = van.state("");
const pendingOff = van.state(false);
const target = van.state(80);
const targetDraft = van.state(/** @type {string|null} */ (null));
const ceilingDraft = van.state(/** @type {string|null} */ (null));
let acceptedCeiling = /** @type {number|null} */ (null);
van.derive(() => {
  const view = chargeLimits.val;
  if (view) {
    pendingOff.val = view.offPending === true;
    target.val = view.targetSocPercent;
    if (Number(targetDraft.rawVal) === view.targetSocPercent) {
      targetDraft.val = null;
    }
    const ceiling = view.limits.find(limit => limit.id === "riderCeiling")?.amps ?? null;
    if (ceiling !== acceptedCeiling || Number(ceilingDraft.rawVal) === ceiling) {
      acceptedCeiling = ceiling;
      ceilingDraft.val = null;
    }
  }
});
onChargeSessionEnd(() => {
  ceilingDraft.val = null;
});

async function readPlanningTarget() {
  try {
    const response = await request("/charge-auto", { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`Charge settings returned ${response.status}`);
    }
    const payload = /** @type {import("../../src/http/charge-auto.ts").ChargeAutoResponse} */ (await response.json());
    if (!chargeLimits.rawVal && targetDraft.rawVal === null) {
      target.val = payload.state.targetSocPercent ?? 80;
    }
  } catch (error) {
    console.warn("charge-control: planning target read failed", error);
  }
}

export function chargeControlActive(sampled = false) {
  const mode = sampled ? peek("charge_auto_mode") : valueOf("charge_auto_mode");
  return mode === null ? settings.val?.active.automaticDcChargingEnabled === true : mode === 1;
}

function ceilingEdit() {
  const ceiling = chargeLimits.val?.limits.find(limit => limit.id === "riderCeiling");
  return chargeEdit(ceilingDraft.val, ceiling?.amps ?? null, 1, liveCeiling("dc"));
}

function setCeiling() {
  if (armed.rawVal !== "charge-curve-ceiling") {
    arm("charge-curve-ceiling");
    return;
  }
  if (!armDwellElapsed()) return;
  const value = ceilingEdit().value;
  if (value !== null) {
    void postControl("ceiling", String(value));
  }
  armed.val = "";
}

function showWarning() {
  const warning = dialog(
    { class: "confirmation-dialog", "aria-labelledby": "charge-warning-title" },
    div(
      { class: "layout-stack" },
      h2({ id: "charge-warning-title" }, "Switch off charge curve?"),
      p("With modified VCU and BMS configs, charging without this control may damage the battery."),
      div(
        { class: "layout-row-end" },
        button({ class: "control-button", onclick: () => warning.close() }, "Cancel"),
        button(
          {
            class: "service-button service-danger",
            onclick: () => {
              warning.close();
              void postControl("mode", "off");
            },
          },
          "Switch off"
        )
      )
    )
  );
  warning.addEventListener("close", () => warning.remove(), { once: true });
  document.querySelector(".charge-view")?.append(warning);
  warning.showModal();
}

/** @param {"mode"|"target"|"ceiling"} key @param {string} value */
async function postControl(key, value) {
  busy.val = true;
  if (key === "mode" && value === "off") {
    pendingOff.val = true;
  }
  failure.val = "";
  try {
    const response = await request(`/charge-auto?${new URLSearchParams({ [key]: value })}`, {
      method: "POST",
      cache: "no-store",
      headers: { "X-Cool-Eva": "charge-auto" },
    });
    const payload = /** @type {import("../../src/http/charge-auto.ts").ChargeAutoResponse} */ (await response.json());
    pendingOff.val = payload.state.offPending === true;
    if (!response.ok || payload.message) {
      failure.val = payload.message ?? "The request was refused.";
      return;
    }
    if (key === "target") {
      target.val = Number(value);
    }
  } catch (error) {
    failure.val = "Could not reach the Pi.";
    console.warn("charge-control: request failed", error);
  } finally {
    busy.val = false;
  }
}
