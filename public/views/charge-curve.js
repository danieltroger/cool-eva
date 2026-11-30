// @ts-check
import van from "../vendor/van-1.6.1.js";
import { chargeLimits, connection } from "../lib/store.js";
import { freshValue } from "../lib/reading-status.js";
import { isPlausible } from "../lib/bounds.js";
import { showView } from "../lib/router.js";
import { ChargePlanningControl } from "./charge-controls.js";
import { limitColor, limitLabels, limitSentence } from "./charge-limits.js";

export function ChargeCurveCard() {
  return div(
    { class: "tile layout-card layout-tight-stack charge-curve" },
    () => {
      const view = chargeLimits.val;
      return view
        ? div(
            { class: "layout-tight-stack" },
            a(
              {
                class: "limit-link",
                href: "#charge/limits",
                onclick: event => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  showView("chargeLimits");
                },
              },
              span(limitSentence(view)),
              span({ class: "chevron", "aria-hidden": "true" }, "›")
            ),
            connection.val === "live" ? CurveDrawing(view) : span({ class: "charge-sub" }, "stale"),
            div(
              { class: "curve-legend" },
              ...[...new Set([...view.history, ...(view.forecast?.points ?? [])].map(point => point.limitId))].map(id =>
                span(span({ class: "dot", style: `background:${limitColor(id)}` }), limitLabels[id])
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
  )
    return span({ class: "charge-sub" }, "fault");
  if (!points.length) return span({ hidden: true });
  const current = view.history.at(-1) ?? view.forecast?.points[0];
  if (!current) return span({ hidden: true });
  const maximumAmps = Math.max(100, ...points.map(point => point.amps));
  const savedLimit = freshValue("charge_soc_limit_pct", true);
  const stop = savedLimit || 100;
  const nowPosition = horizontal(current.socPercent);
  const targetPosition = horizontal(view.targetSocPercent);
  const stopPosition = horizontal(stop);
  const nearTarget = Math.abs(nowPosition - targetPosition) < 65;
  return drawing.svg(
    { class: "charge-chart", viewBox: "0 0 342 120", role: "img", "aria-label": "Charge curve in amperes" },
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
    ...[0, maximumAmps * 0.4, maximumAmps * 0.8].flatMap(amps => [
      drawing.line({
        x1: 28,
        x2: 332,
        y1: vertical(amps, maximumAmps),
        y2: vertical(amps, maximumAmps),
        stroke: "var(--track)",
      }),
      drawing.text({ class: "chart-text", x: 0, y: vertical(amps, maximumAmps) + 4 }, String(Math.round(amps))),
    ]),
    drawing.text({ class: "chart-text", x: 0, y: 10 }, "A"),
    ...curvePaths(view.history, maximumAmps, false),
    ...curvePaths(view.forecast?.points ?? [], maximumAmps, true),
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
      cy: vertical(current.amps, maximumAmps),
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
    ...[10, 40, 60].map(percent =>
      drawing.text(
        { class: "chart-text", x: horizontal(percent), y: 115, "text-anchor": percent === 10 ? "start" : "middle" },
        `${percent}%`
      )
    ),
    drawing.text(
      { class: "chart-text", x: stopPosition, y: 115, "text-anchor": "end" },
      savedLimit === null ? "100%" : savedLimit === 0 ? "Full" : "Stop"
    )
  );
}

/** @param {ChargeCurvePoint[]} points @param {number} maximumAmps @param {boolean} forecast */
function curvePaths(points, maximumAmps, forecast) {
  /** @type {{id:import("../../src/ws.ts").ChargeLimitId,points:string[]}[]} */
  const groups = [];
  for (let index = 0; index < points.length - 1; index++) {
    const point = points[index];
    const next = points[index + 1];
    let group = groups.at(-1);
    if (!group || group.id !== point.limitId) {
      group = { id: point.limitId, points: [`${horizontal(point.socPercent)},${vertical(point.amps, maximumAmps)}`] };
      groups.push(group);
    }
    group.points.push(`${horizontal(next.socPercent)},${vertical(next.amps, maximumAmps)}`);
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
/** @param {number} percent */
function horizontal(percent) {
  return 28 + ((percent - 10) / 90) * 304;
}
/** @param {number} amps @param {number} maximumAmps */
function vertical(amps, maximumAmps) {
  return 96 - (amps / maximumAmps) * 78;
}
