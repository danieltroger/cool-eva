import assert from "node:assert/strict";
import { evaluateOnPage, resetPageHistory, waitOnPage, type HeadlessPage } from "./headless-page.ts";
import { openPreview, FRAME } from "./riding-preview-page.ts";

export async function checkChargeLimitsNavigation(page: HeadlessPage, file: string, selected?: string) {
  for (const theme of ["dark", "light"]) {
    for (const testCase of ["wake", "history", "stock"]) {
      if (selected && testCase !== selected) continue;
      await openLimits(page, file, theme, testCase);
      if (testCase === "wake") {
        await checkWake(page);
      } else if (testCase === "history") {
        await checkHistory(page);
      } else {
        await checkStock(page);
      }
    }
  }
  console.log("  ✓ Limits: sleep/wake, unchanged history, in-place fallback and stock exclusion, both themes");
}

async function openLimits(page: HeadlessPage, file: string, theme: string, testCase: string) {
  await openPreview(page, file, "#hypermile", `limits-${theme}-${testCase}`, "&charge-screen=hot");
  // The full sweep can fill history; Back here must stay within this case.
  await resetPageHistory(page);
  await evaluateOnPage(
    page,
    `ridingPreview('lib/theme.js').themePreference.val=${JSON.stringify(theme)};ridingPreview('lib/store.js').chartTick.val++`
  );
  await evaluateOnPage(page, FRAME);
  await evaluateOnPage(page, "ridingPreview('lib/router.js').showView('ride')");
  await evaluateOnPage(page, FRAME);
  await evaluateOnPage(page, "ridingPreview('lib/router.js').showView('charge')");
  await evaluateOnPage(page, FRAME);
  await evaluateOnPage(page, "ridingPreview('lib/router.js').showView('chargeLimits')");
  await waitOnPage(page, "document.querySelectorAll('[data-limit-id]').length===10", "populated DC Limits");
  await evaluateOnPage(
    page,
    `(()=>{
      window.limitsMoves=[];
      for(const method of ['pushState','replaceState']){
        const original=history[method].bind(history);
        history[method]=(...parameters)=>{limitsMoves.push(parameters[2]);return original(...parameters)};
      }
      window.retainedLimits=structuredClone(chargePreviewView);
    })()`
  );
}

async function checkWake(page: HeadlessPage) {
  await evaluateOnPage(page, "for(const socket of liveSockets){socket.deliver(message('snapshot',LIVE))}");
  await evaluateOnPage(page, FRAME);
  await visibility(page, true);
  const asleep = await observed(page);
  await evaluateOnPage(page, "pausePreviewMessages(true)");
  await visibility(page, false);
  await evaluateOnPage(
    page,
    "pausePreviewMessages(false);for(const socket of liveSockets){socket.deliver(message('snapshot',LIVE))}"
  );
  await waitOnPage(page, "ridingPreview('lib/store.js').connection.rawVal==='live'", "wake snapshot");
  await evaluateOnPage(page, FRAME);
  assert.deepEqual(
    [asleep, await observed(page)],
    [limitsState(), limitsState()],
    "DC Limits and its header survive socket close/reopen without a history move"
  );
}

async function checkHistory(page: HeadlessPage) {
  await chargeData(page, false);
  const ended = await observed(page);
  await chargeData(page, true);
  const returned = await observed(page);
  await chargeData(page, false);
  await back(page);
  const charge = await observed(page);
  await back(page);
  assert.deepEqual(
    [ended, returned, charge, await observed(page)],
    [
      chargeState("#charge/limits"),
      limitsState(),
      chargeState("#charge"),
      { hash: "#ride", view: "ride", limits: false, rows: 0, moves: 0 },
    ],
    "session-end fallback keeps its address, restores Limits from fresh data and lets Back reach Charge then Ride"
  );
}

async function checkStock(page: HeadlessPage) {
  await visibility(page, true);
  await evaluateOnPage(
    page,
    "SETTINGS.active.customBmsConfigurationFlashed=false;SETTINGS.saved.customBmsConfigurationFlashed=false;ridingPreview('lib/settings.js').acceptSettings(structuredClone(SETTINGS));pausePreviewMessages(true)"
  );
  await evaluateOnPage(page, FRAME);
  const offline = await observed(page);
  await visibility(page, false);
  const connecting = await observed(page);
  await evaluateOnPage(
    page,
    "pausePreviewMessages(false);for(const socket of liveSockets){socket.deliver(message('snapshot',LIVE))}"
  );
  await waitOnPage(page, "ridingPreview('lib/store.js').connection.rawVal==='live'", "stock live snapshot");
  await evaluateOnPage(page, FRAME);
  assert.deepEqual(
    [offline, connecting, await observed(page)],
    [chargeState("#charge/limits"), chargeState("#charge/limits"), chargeState("#charge/limits")],
    "a stock bike renders Charge at the Limits address while offline, connecting and live"
  );
}

async function visibility(page: HeadlessPage, hidden: boolean) {
  await evaluateOnPage(
    page,
    `Object.defineProperty(document,'hidden',{configurable:true,value:${hidden}});document.dispatchEvent(new Event('visibilitychange'))`
  );
  await evaluateOnPage(page, FRAME);
}

async function chargeData(page: HeadlessPage, available: boolean) {
  await evaluateOnPage(
    page,
    `chargePreviewView=${available ? "structuredClone(retainedLimits)" : "null"};pushPatch({charge_manager_state:[${available ? 35 : 0},'','charge'],fast_dc_contactor:[1,'','charge']});for(const socket of liveSockets){socket.deliver(message('snapshot',LIVE))}`
  );
  await evaluateOnPage(page, FRAME);
}

async function back(page: HeadlessPage) {
  await evaluateOnPage(page, "new Promise(resolve=>{addEventListener('popstate',resolve,{once:true});history.back()})");
  await evaluateOnPage(page, FRAME);
}

async function observed(page: HeadlessPage) {
  return evaluateOnPage(
    page,
    "({hash:location.hash,view:document.querySelector('.view')?.getAttribute('data-view'),limits:!!document.querySelector('.header-switch [data-view=chargeLimits]'),rows:document.querySelectorAll('[data-limit-id]').length,moves:limitsMoves.length})"
  );
}

function limitsState() {
  return { hash: "#charge/limits", view: "chargeLimits", limits: true, rows: 10, moves: 0 };
}

function chargeState(hash: string) {
  return { hash, view: "charge", limits: false, rows: 0, moves: 0 };
}
