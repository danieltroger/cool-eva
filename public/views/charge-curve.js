// @ts-check
import van from "../vendor/van-1.6.1.js";
import { chargeLimits, connection } from "../lib/store.js";
import { freshValue, statusWord, worstStatus } from "../lib/reading-status.js";
import { isPlausible } from "../lib/bounds.js";
import { showView } from "../lib/router.js";
import { ChargePlanningControl, chargeControlActive } from "./charge-controls.js";
import { limitColor, limitLabels, limitSentence } from "./charge-limits.js";

export function ChargeCurveCard() {
  return div(
    { class: "tile layout-card layout-compact-stack layout-tight-stack charge-curve" },
    () => {
      const view = chargeLimits.val;
      return view
        ? div(
            { class: "layout-compact-stack layout-tight-stack" },
            a(
              {
                class: "layout-list-row navigation-link",
                href: "#charge/limits",
                onclick: event => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  showView("chargeLimits");
                },
              },
              span(limitSentence(view, chargeControlActive(true))),
              span({ class: "chevron", "aria-hidden": "true" }, "›")
            ),
            connection.val === "live" ? CurveDrawing(view) : span({ class: "charge-sub" }, "stale"),
            div(
              { class: "curve-legend" },
              ...[...new Set([...view.history, ...(view.forecast?.points ?? [])].map(point => point.limitId))].map(id =>
                span(
                  { class: "layout-row" },
                  span({ class: "dot", style: `background:${limitColor(id)}` }),
                  limitLabels[id]
                )
              )
            )
          )
        : span({ hidden: true });
    },
    ChargePlanningControl()
  );
}

const { a, div, span } = van.tags;
const drawing = van.tags("http://www.w3.org/2000/svg");
/** @typedef {import("../../src/ws.ts").ChargeCurvePoint} ChargeCurvePoint */

/** @param {import("../../src/ws.ts").ChargeLimitsView} view */
function CurveDrawing(view) {
  const points = [...view.history, ...(view.forecast?.points ?? [])];
  if (
    points.some(
      point =>
        !isPlausible("soc", point.socPercent, "%", "battery") || !isPlausible("pack_a", point.amps, "A", "battery")
    )
  ) {
    return span({ class: "charge-sub" }, "fault");
  }
  if (!points.length) return span({ hidden: true });
  const currentSoc = freshValue("soc", true);
  const currentAmps = freshValue("pack_a", true);
  if (currentSoc === null || currentAmps === null) {
    return span({ class: "charge-sub" }, statusWord(worstStatus(["soc", "pack_a"], true)));
  }
  const current = { socPercent: currentSoc, amps: currentAmps };
  const maximumAmps = Math.max(100, current.amps, ...points.map(point => point.amps));
  const minimumAmps = Math.min(0, current.amps, ...points.map(point => point.amps));
  const savedLimit = freshValue("charge_soc_limit_pct", true);
  const stop = savedLimit || 100;
  const minimumSoc =
    Math.min(10, current.socPercent, view.targetSocPercent, stop, ...points.map(point => point.socPercent)) < 10
      ? 0
      : 10;
  const nowPosition = horizontal(current.socPercent, minimumSoc);
  const targetPosition = horizontal(view.targetSocPercent, minimumSoc);
  const stopPosition = horizontal(stop, minimumSoc);
  const nearTarget = Math.abs(nowPosition - targetPosition) < 65;
  return drawing.svg(
    {
      class: "charge-chart",
      viewBox: "0 0 342 120",
      role: "img",
      "aria-label": `Charge curve · Now ${Math.round(current.amps)} A`,
    },
    stop > view.targetSocPercent
      ? drawing.rect({
          x: targetPosition,
          y: 16,
          width: stopPosition - targetPosition,
          height: 82,
          fill: "var(--track)",
          opacity: 0.22,
          "data-after-target": "",
        })
      : null,
    ...(minimumAmps < 0 ? [minimumAmps, 0, maximumAmps * 0.8] : [0, maximumAmps * 0.4, maximumAmps * 0.8]).flatMap(
      amps => [
        drawing.line({
          x1: 28,
          x2: 332,
          y1: vertical(amps, maximumAmps, minimumAmps),
          y2: vertical(amps, maximumAmps, minimumAmps),
          stroke: "var(--track)",
        }),
        drawing.text(
          { class: "chart-text", x: 0, y: vertical(amps, maximumAmps, minimumAmps) + 4 },
          String(Math.round(amps))
        ),
      ]
    ),
    drawing.text({ class: "chart-text", x: 0, y: 10 }, "A"),
    ...curvePaths(view.history, maximumAmps, false, minimumAmps, minimumSoc),
    ...curvePaths(view.forecast?.points ?? [], maximumAmps, true, minimumAmps, minimumSoc),
    drawing.line({
      x1: nowPosition,
      x2: nowPosition,
      y1: 16,
      y2: 98,
      stroke: "var(--sub)",
      "stroke-dasharray": "2 4",
      "data-now-marker": "",
    }),
    drawing.text(
      {
        class: "chart-text",
        x: nearTarget ? nowPosition - 7 : nowPosition,
        y: nearTarget ? 91 : 10,
        "text-anchor": nearTarget ? "end" : "middle",
      },
      "Now"
    ),
    drawing.circle({
      cx: nowPosition,
      cy: vertical(current.amps, maximumAmps, minimumAmps),
      r: 4,
      fill: "var(--fg)",
      stroke: "var(--tile)",
      "stroke-width": 2,
    }),
    drawing.line({
      x1: targetPosition,
      x2: targetPosition,
      y1: 16,
      y2: 98,
      stroke: "var(--flow)",
      "stroke-dasharray": "3 3",
      "data-target-marker": "",
    }),
    drawing.text(
      {
        x: targetPosition,
        y: 10,
        fill: "var(--flow)",
        "font-size": 11,
        "text-anchor": targetPosition > 295 ? "end" : "middle",
      },
      "Target"
    ),
    drawing.line({ x1: stopPosition, x2: stopPosition, y1: 16, y2: 98, stroke: "var(--sub)" }),
    ...[minimumSoc, 40, 60].map(percent =>
      drawing.text(
        {
          class: "chart-text",
          x: horizontal(percent, minimumSoc),
          y: 115,
          "text-anchor": percent === minimumSoc ? "start" : "middle",
        },
        `${percent}%`
      )
    ),
    drawing.text({ class: "chart-text", x: stopPosition, y: 115, "text-anchor": "end" }, "Stop")
  );
}

/** @param {ChargeCurvePoint[]} points @param {number} maximumAmps @param {boolean} forecast @param {number} minimumAmps @param {number} minimumSoc */
function curvePaths(points, maximumAmps, forecast, minimumAmps, minimumSoc) {
  /** @type {{id:import("../../src/ws.ts").ChargeLimitId,points:string[]}[]} */
  const groups = [];
  for (let index = 0; index < points.length - 1; index++) {
    const point = points[index];
    const next = points[index + 1];
    let group = groups.at(-1);
    if (!group || group.id !== point.limitId) {
      group = {
        id: point.limitId,
        points: [`${horizontal(point.socPercent, minimumSoc)},${vertical(point.amps, maximumAmps, minimumAmps)}`],
      };
      groups.push(group);
    }
    group.points.push(`${horizontal(next.socPercent, minimumSoc)},${vertical(next.amps, maximumAmps, minimumAmps)}`);
  }
  return groups.map(group =>
    drawing.polyline({
      class: "curve-line",
      points: group.points.join(" "),
      stroke: limitColor(group.id),
      ...(forecast ? { "stroke-dasharray": "5 5" } : {}),
    })
  );
}
/** @param {number} percent @param {number} minimumSoc */
function horizontal(percent, minimumSoc) {
  return 28 + ((percent - minimumSoc) / (100 - minimumSoc)) * 304;
}
/** @param {number} amps @param {number} maximumAmps @param {number} minimumAmps */
function vertical(amps, maximumAmps, minimumAmps) {
  return 96 - ((amps - minimumAmps) / (maximumAmps - minimumAmps)) * 78;
}
