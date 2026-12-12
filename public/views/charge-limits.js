// @ts-check
import van from "../vendor/van-1.6.1.js";
import { chargeLimits, connection } from "../lib/store.js";
import { settings } from "../lib/settings.js";
import * as units from "../lib/units.js";
import { chargeControlActive } from "./charge-controls.js";

export function ChargeLimitsView() {
  return div({ class: "view charge-view layout-page layout-stack", "data-view": "chargeLimits" }, () => {
    const view = chargeLimits.val;
    const live = connection.val === "live";
    return div(
      { class: "layout-stack" },
      div(
        { class: "layout-compact-stack" },
        div({ class: "charge-section-title" }, "Limits now"),
        span({ class: "charge-sub" }, limitSentence(view, chargeControlActive(true)))
      ),
      div(
        { class: "tile layout-card", "data-charge-limits": "" },
        ...(view?.limits ?? []).map(limit =>
          div(
            {
              class: "signal-row",
              "data-limit-id": limit.id,
              "data-binding": String(limit.id === view?.bindingId),
              style: limit.id === view?.bindingId ? `color:${limitColor(limit.id)};font-weight:600` : "",
            },
            span(
              { class: "layout-row" },
              limit.id === view?.bindingId
                ? span({ class: "dot", style: `background:${limitColor(limit.id)}`, "aria-label": "Binding limit" })
                : null,
              detailLabel(limit.id)
            ),
            span(
              { class: "signal-reading", title: limit.fault ? faultInput(limit.fault) : "" },
              !live ? "stale" : limitValue(limit, view?.bindingId)
            )
          )
        )
      ),
      span(
        {
          class: "charge-sub",
          hidden:
            !chargeControlActive(true) ||
            view?.requestAmps == null ||
            !!view?.limits.find(limit => limit.id === view.bindingId)?.fault,
        },
        "The lowest limit sets the current."
      )
    );
  });
}

// The last wire view survives a dropped link; only a new snapshot can remove it.
export function chargeLimitsAvailable() {
  return settings.val?.active.customBmsConfigurationFlashed === true && chargeLimits.val !== null;
}

/** @param {import("../../src/ws.ts").ChargeLimitsView|null} view @param {boolean} [automatic] */
export function limitSentence(view, automatic = false) {
  if (!view) return "—";
  const row = view.limits.find(limit => limit.id === view.bindingId);
  if (row?.fault) return `${limitLabels[view.bindingId]} · fault · ${faultInput(row.fault)}`;
  if (view.requestAmps === null && automatic) return "—";
  const label = ["bikeCeiling", "nearlyFull", "riderCeiling"].includes(view.bindingId)
    ? limitLabels[view.bindingId]
    : `Limited by ${limitLabels[view.bindingId].toLowerCase()}`;
  const requestAmps = view.requestAmps ?? row?.amps;
  if (requestAmps == null) return "—";
  return `${label} · ${Math.round(Math.min(requestAmps, row?.amps ?? requestAmps))} A`;
}

/** @param {import("../../src/ws.ts").ChargeLimitView} limit @param {import("../../src/ws.ts").ChargeLimitId} [bindingId] */
export function limitValue(limit, bindingId) {
  if (limit.fault) return `fault · ${faultInput(limit.fault)}`;
  if (limit.id === "station" && bindingId !== "station") return "—";
  if (limit.amps === null) return "—";
  return Number.isFinite(limit.amps) && limit.amps >= 0 ? `${Math.round(limit.amps)} A` : "fault";
}

/** @param {import("../../src/ws.ts").ChargeLimitId} id */
export function limitColor(id) {
  return {
    plating: "var(--cold)",
    heat: "var(--warn)",
    tooHot: "var(--bad)",
    temperatureHold: "var(--watch)",
    fuse: "var(--bad)",
    riderCeiling: "var(--label)",
    bikeCeiling: "var(--good)",
    station: "var(--flow)",
    bikeTemperature: "var(--good)",
    nearlyFull: "var(--watch)",
  }[id];
}

/** @param {import("../../src/ws.ts").ChargeLimitId} id */
function detailLabel(id) {
  return id === "heat" || id === "tooHot"
    ? `${limitLabels[id]} · ${units.temp(id === "heat" ? 58 : 65)} ${units.tempUnit()}`
    : limitLabels[id];
}

const { div, span } = van.tags;
/** @type {Record<import("../../src/ws.ts").ChargeLimitId,string>} */
export const limitLabels = {
  plating: "Lithium plating",
  heat: "Heat",
  tooHot: "Overheat stop",
  temperatureHold: "Temperature hold",
  fuse: "Fuse",
  riderCeiling: "Charge curve ceiling",
  bikeCeiling: "Vehicle ceiling",
  station: "Station",
  bikeTemperature: "Bike temperature",
  nearlyFull: "Nearly full",
};

/** @param {string} keys */
function faultInput(keys) {
  return [
    ...new Set(keys.split(", ").map(key => faultInputs.find(([pattern]) => pattern.test(key))?.[1] ?? "bike reading")),
  ].join(" / ");
}
/** @type {[RegExp, string][]} */
const faultInputs = [
  [/^coolant_in$/, "coolant probe"],
  [/^batt_temp_hi(?:_vcu)?$/, "pack temperature"],
  [/^batt_temp_lo(?:_vcu)?$/, "coldest reading"],
  [/^soc$/, "state of charge"],
  [/^fan_/, "fan"],
];
