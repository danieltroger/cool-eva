# Charge display

Modified bikes receive a named `ChargeLimitsView` in full WebSocket snapshots during a fresh DC session. Stock bikes receive no view and keep the ETA and reported-temperature cards, with the native SOC and current controls. Their automatic row and unused Charging permission section are absent.

The curve plots this charge's sampled current and the model's forecast, with Now, Target, the bike's saved stop, and the shaded remainder. Fast to starts at 80%, survives charges in memory, and changes the heat limit. The bike's SOC setting remains the actual stop. While unplugged, the planning control reads the small state reply once on entry so a page reload retains the server's target. A draft or a disconnected link cannot display an ETA for a different target. Now samples accepted live SOC/current when the snapshot redraws; it does not pretend the previous tick is still the current reading. The rider's ceiling is memory for this charge; changing it re-decides through the existing write runner. Switching off uses a native dialog and restores the ceiling once before leaving the charge alone.

The compact Limits view retains all ten rows, including values above the vehicle ceiling. Values use whole amps, floored after the binding is chosen at full precision; an exact tie keeps the runner's binding. A faulted row has no number and names its failed input. While that fault prevents a rise, the recorded request limit identifies the fault rather than an unrelated healthy minimum. A missing bike setting stays unknown; the fuse's 75 A fallback remains an applied value. Station is shown only when measured delivery is more than 3 A below the bike's request. Off retains every value but marks only a bike or rider limit as binding. The one minimum note is omitted when off or a fault/unknown request prevents that statement being true.

The snapshot uses the runner's last decision for its control rows and current live bike readings for temperature, taper and ceiling. The taper needs all three stored sweep values; without them it has no value. History adds one point per decision. Forecast inputs pass plausibility and freshness gates, use the configured temperature clamp whenever the bus has shown its custom frame, and copy the live fuse history. Forecast work yields after ten samples, replaces an unfinished run at the next decision, and logs its measured duration once per charge.

Forecasts stop at 88%, the bike's lower SOC limit, zero current, or the four-hour horizon. They do not predict voltage taper or a station shortfall. Unknown time and a live nearly-full binding show a dash. Off draws history without a forecast. See [charge-limits.md](charge-limits.md), [charge-auto.md](charge-auto.md), and [charge-bike-limits.md](charge-bike-limits.md).

The sections below preserve the replaced display's measurements and failure findings.

## Previous single-page allocation

The approved Charge tab is one scrolling page with no top switch or Controls/Pack subviews. Its DC reading stack contains delivery/SOC, time to the saved limit, the temperature ceiling plot and Stop. Saved SOC limit, current request and automatic reduction follow on the same page. Idle keeps the saved-limit card. Current/Stop retain live-session/write permission and arm/confirm gates; automatic reduction keeps its existing permission toggle. Both retired Charge URLs canonicalise to `#charge`.

Cards use the shared page/stack/row/card primitives and approved tokens: 12 px page/card padding, 12 px stack gaps, 8 px card gaps, 32 px values, 16 px units/inputs, 14 px labels/status and 12 px chart labels. Delivery is at least 112 px and ETA at least 80 px. A chart's viewBox is 342×132; it scales inside the shared card padding. Controls stay on the page below the fold, with the bottom navigation fixed throughout.

Delivery uses fresh accepted signed power before formatting its magnitude. Negative power says Power out, measured zero says Power, and unavailable/fault readings never retain a charging number. Electrical context is pack current/voltage, explicitly labelled Battery during AC. SOC keeps its own quality gate.

Time to saved limit uses the existing smoothed-power/energy model and SOC freshness budget, rendered as a duration rather than a wall-clock arrival. A saved positive target is required; an unread/removed target, rejected or stale inputs, no incoming power, very low power or a reached target shows Unavailable. A 100% target remains a lower bound, qualified as not before. The estimator is unchanged; [charge-eta.md](charge-eta.md) retains its qualifications.

The DC curve keeps the exact seven observed points and 75 A cap intersections. The approved window uses outside-minus-10 through reported-high-plus-10, includes the nearest knee and at least 25 degrees, within −30…65°C. Missing inputs use the reference 20…65°C frame, extended left when an available valid cold marker would otherwise be cropped. Off-curve reports never become a clamped allowance. Physical battery readings do not gate the separate reported-temperature model. Both reported extremes retain circle/diamond markers and degree labels; coincident extremes use the same coordinate with a larger circle and one both label. Unknown reports draw a reference curve, with no invented ceiling. Numeric fault/stale states remain explicit. Chart bindings sample inputs with `peek()`/sampled status through the chart pulse.

## AC quantities

The approved AC card shows the committed AC setpoint (`charge_limit_a`) and observed dash ceiling (`ac_charge_ceiling_a`) in mains amperes, then the BMS charger-output grant (`charger_max_dc_a`) in pack amperes. The earlier assertion below that all AC values were charger-output values is superseded. `src/can/decode.ts` decodes CHG.PWR.REF as the AC dial setpoint; `src/can/charge-manager.ts` and [charge-manager.md](charge-manager.md#b1-cm_ac_max_curr--the-ac-ceiling) record that it is bounded by the supply-side AC limit. `src/can/charge-setpoint.ts` decodes the dash's AC command-ceiling byte. `src/can/decode-bms.ts` decodes the separate BMS charger-output current/voltage grant. These source blocks were opened for this change; no decoder or wire format changed.

An absent dash ceiling stays unavailable/stale in the reading. The write path retains its existing server-matched 15 A fallback; that fallback is not displayed as a measured ceiling. The AC input follows the sketch's 6 A minimum, and DC keeps 1 A, each bounded by the existing live command ceiling. AC has no automatic-reduction card or DC temperature allowance.

## Superseded layout and preserved findings

The text below describes the retired three-view composition. Its allocation, geometry, five-degree rounding/30-degree framing and AC output-side claim are historical. Protocol, model and negative findings remain preserved for investigation.

The Charge overview uses 648 px at the approved real safe areas. Pack & cooling and Controls are URL subviews outside the handlebar cycle. The graph uses only fresh accepted reported temperatures for allowance, physical temperatures for framing, the exact seven observed points, exact 75 A cap intersections and a fixed 0–75 A axis. The model caveat appears once. Configuration cannot invent a reported temperature.

Power direction is decided before magnitude formatting. POWER OUT requires an accepted negative reading; CHARGING requires both accepted positive power and charge evidence. Zero is neutral POWER. Missing, stale and rejected power cannot retain a charging number.

Controls retain the existing request/arming/permission machinery. The last request and actual bike verdict are distinct from the editable draft. Stop remains on the overview; complete operation results remain accessible through Controls.

The saved SOC limit is event data: its own protocol document records that it arrives only on read/change, with no periodic rebroadcast. Its registry onDemand flag now expresses that existing behavior, and generated frontend metadata applies the same presence/fault/live-link policy as other held events. The charge group still has periodic signals; no command or decoder changes. Physical SIGNAL_BOUNDS remain unchanged. Both commanded amps and the retained SOC setting use 60-second-old last-change timestamps in the complete Charge fixture.

## AC limits

An established AC session replaces the DC graph with an equally sized AC limits card. It names the committed AC setpoint (charge_limit_a), battery-granted charger current (charger_max_dc_a) and battery-granted charger voltage (charger_max_dc_v), all on the charger-output/battery side. Missing values say unavailable; stale or rejected values retain their status. These are not mains-current readings and do not promise delivery. Controls uses the same scopes and never presents the observed DC curve as an AC allowance.

## Preserved findings from the previous Charge composition

These source comments record constraints and observations from the retired layout. The thermal-knee description is superseded by the exact observed curve and reported-temperature markers above; its old clamp-boundary claim must not be reused. Historical prose is preserved verbatim here for investigation.

```text
// The charging screen.
//
// ⚠️ There IS a time-to-target estimate now (./charge-eta.js), and the objection this comment
// used to raise still stands where it applies: a straight-line extrapolation of the pack's taper
// is worthless at the top. That is why the tile gives a point estimate only up to target 99 and a
// LOWER BOUND at 100, which is the one place the taper measurably bites. docs/charge-eta.md.
//
// Verified against a real 48-minute AC session captured 2026-08-02 18:55→19:43
// (`0x201` byte 0 held `02` = Charge for 18 400 frames, with `0x305`/`0x306`
// arriving throughout).
```

```text
// Which tiles even exist depends on where the charge is coming from. On DC the
    // charger frames are silent, so the AC-sourced tiles below would sit there
    // showing the last values of a session that ended — which is what made this
    // screen useless at a fast charger. See lib/charge-mode.js.
    //
    // "charging" takes the pack-side set for the same reason DC does, and not because
    // it is thought to be DC: the AC tiles are made entirely of charger frames, so
    // when those are not arriving there is nothing honest to put in them.
```

**Historical policy before Daniel’s 2026-11-06 ruling:** the preserved block below describes the former SOC stationary gate. Controls now reads automatically on entry; SOC read/Set are allowed in drive, while Set requires an answered pre-read and retains permission, header/JSON, lease and confirmation. See [the current protocol policy](dash-command-0x2c-charge-limit.md#gating).

```text
// Render nothing unless this Pi has writes enabled — on an ordinary phone these are invisible
    // and Charge stays read-only. The first three also need a LIVE charge; the SOC limit does not
    // (a stored setting, gated on the bike-state gate) and shows its value on any phone.
    // The three write controls share the session/status machinery in ../lib/charge-write.js; the ETA
    // tile is read-only and shares none of it.
```

```text
/**
 * The one answer this whole screen is built on, held as a state so the DOM binding
 * above only fires when it actually flips.
 *
 * isStale() reads serverTime, which apply() writes on EVERY message including 20 Hz
 * pack_a patches — so binding the subgrid straight to chargeMode() would tear down
 * and rebuild four tiles at frame rate, sparklines included, defeating the chartTick
 * pacing they exist to have. Assigning an unchanged value to a VanJS state is a
 * no-op, so this derive absorbs the churn: it still re-runs per message, but that is
 * a handful of Map lookups rather than four tiles and an SVG.
 */
```

```text
/**
 * Charge is a tab, so this screen is reachable mid-ride. Without this the DC branch
 * would render "Charging at 41 kW" from pack_kw with its discharge sign stripped by
 * Math.abs() — confidently wrong, and not caught by staleness because pack_kw is
 * perfectly live while riding. The old AC-only tiles failed safe only by accident,
 * their signals being silent off the charger.
 */
```

```text
/**
 * AC: the charger tells you what it is doing, so show it.
 */
```

```text
/**
 * Nothing on the charger side is talking, but the pack is — and what the pack is
 * taking is the charge, measured closer to the thing you care about than the
 * charger's own claim would be anyway.
 *
 * Named for where the numbers come from rather than for DC, because it serves the
 * unidentified case too: a charge the BMS reports while no charger frames arrive is
 * not necessarily a fast charge, and only the caption is entitled to guess.
 */
```

```text
/** State of charge as a ring, with the power going in written through it. */
```

```text
// Direction, not just magnitude. Math.abs() alone said "0.1 kW in" on a parked
        // bike whose pack was feeding the housekeeping loads — the same wrong-way-round
        // reading as the label below it, from the same missing sign. Exactly zero gets
        // no direction rather than a made-up one.
```

```text
/**
 * Where the charge is coming from, plus whichever phase of it the BMS says it is in.
 * The state bits matter here: trickle and maintenance both look like "charging" but
 * mean the interesting part is over.
 */
```

```text
// deliveryMode itself, not a second derivation of the same question. This line used
  // to work out AC-vs-DC on its own and never asked whether anything was charging at
  // all, so a parked bike read "DC charging" — "not AC" being the only test it made —
  // directly above the card below correctly reporting the pack as DELIVERING 0.1 kW.
  // Reading the state the tiles switch on makes that disagreement unrepresentable.
```

```text
// A source is named only when the bus has shown it: "DC" needs the contactor bit,
  // "AC" needs the charger's own frames. Otherwise the word is simply left out —
  // guessing which one it must be is the whole mistake being corrected here, and it
  // is no more excusable in this direction than it was in the other.
```

```text
/**
 * Which phase of a charge the BMS is reporting, or null for an ordinary one.
 *
 * Charge-complete is not among them and has no branch anywhere on this screen: it
 * would need `0x201` byte 0 to hold 0x20, and across ~24 M frames that byte has taken
 * exactly three values — 0x01, 0x02 and 0x10. The label it used to have ("AC ·
 * complete") could therefore never render, and a dead branch that looks like it
 * distinguishes a finished charge from one that never started is worse than not
 * drawing the distinction: it reads as though the case were covered.
 * @returns {string | null}
 */
```

```text
/** What the BMS is granting the charger, against what the charger is doing. */
```

```text
/**
 * Balancing is only visible while charging, and it is the one time the pack's
 * worst problem is being actively fixed — so the spread trend belongs here more
 * than anywhere else.
 */
```

```text
// The spread is max − min, so the two voltages it is made of belong on the
      // same tile rather than in one of their own: while charging, how full the
      // cells actually are matters as much as how far apart they are.
```

```text
/**
 * How close the pack is to the temperature where DC charging is throttled — the number
 * that decides how long you stand at the charger.
 *
 * The knee is exact rather than fitted: the pack reports a flat 35 °C to the VCU and
 * only starts telling the truth at 55 °C, at which point the VCU throttles. ⚠️ Which is
 * why the tile counts down against the TRUE temperature (batt_temp_hi, off 0x660) and
 * not the clamped one, which would show no approach at all.
 * See docs/dashboard-decisions.md §"The derate knee".
 */
```

```text
/** Bottom of the bar. Below this the pack is nowhere near derating. */
```

```text
/**
 * Hand-built tiles get no staleness for free, which is the fault this PR calls out
 * in BMS grants — so these two do not get to repeat it. A tile whose inputs have all
 * gone quiet is dimmed rather than left presenting the last number at full
 * brightness, and keys that have never arrived do not count as stale.
 * @param {string[]} keys
 */
```

```text
// Degrees remaining below the knee — a temperature difference, so tempDelta.
```

```text
/**
 * Heat going into the pack against heat the loop is taking out.
 *
 * The two halves are not equally solid and the caption says so. Heat in is I²R, with
 * R measured live where the current is varying enough to fit one and modelled off pack
 * temperature otherwise — the tile says which. Heat out is ṁ·cp·ΔT with ṁ assumed from
 * the pump's rating — the ΔT is measured, the flow is not. Together they still answer the question the loop was
 * built to answer, which no single number does: is it keeping up.
 */
```

```text
// Both halves have their own inputs; the tile is only old when nothing feeding
      // either of them is current.
```

```text
/**
 * The pack, module by module.
 *
 * Temperature first: during a fast charge heat is what limits the charge, so the
 * question is which module is running hot, and the 81-cell voltage strip cannot
 * answer it. Voltage is a tap away for when balance is the question instead.
 */
```

```text
/**
 * Rows are modules, columns are that module's battery and two board sensors.
 *
 * The count is `of 31` rather than a bare tally because two of the 33 positions are not
 * sensors: modules 6 and 8 have BattTemp1Enabled=False and never report one. The
 * caption names them, and the grid marks them, so a gap by design cannot be read as a
 * probe worth going and wiggling.
 */
```

```text
// peek, not valueOf: this redraw is paced by chartTick above.
```

```text
/** Rows are modules, columns are the cells in them; colour is millivolts below the best. */
```

```text
// Indexed by cell number, not appended: a missing cell has to leave a hole rather
  // than shift every later cell in its module one column left, or the grid stops
  // meaning what the position says — which is the whole reason for drawing a grid.
  // Not hypothetical here: 0x663/0x664 have been observed never sampling modules 1
  // and 2, and a 0xFFFF rejected by bounds.js does the same thing, which is exactly
  // when you want to see the gap.
```

```text
// Absolute millivolts below the best cell, matching the strip on the
      // hypermiling screen — a relative scale paints a healthy pack red.
```

```text
/**
 * Isolation resistance. Only ever interesting while plugged in, and then very:
 * a collapsing value with the bike connected to mains is the one fault on this
 * screen worth stopping for.
 */
```

## Retired automatic-tile update path

The charge tab's sentence — _"Warming towards 57 °C too fast to catch — easing the current down. Commanding 62 A."_ — is the Pi's own phrasing, fetched from `/charge-auto`. It is **never polled**: `ws.ts` heartbeats a full snapshot every 5 s, so a derive bound naively to a signal's identity would turn into a 0.2 Hz poll of an HTTP endpoint. The tile re-reads the endpoint on three edges and nothing else.

⚠️ **The reason alone was enough for v1 and is not enough for this rule.** The rule #181 shipped changed reason almost every tick, so watching `charge_auto_reason` kept the whole sentence current for free. The setpoint rule does not: it sits in one reason — `CLOSING`, `SETTLED`, `NEAR_CEILING` — for many ticks while the commanded current moves 1-15 A on each one. Daniel found this on the road on 2026-09-10, the first DC sessions under it: the bike's current really was coming down and the tile still read "Commanding 62 A", with a page reload the only fix (issue #200). So the tile watches `charge_auto_target_a` as well, which `runTick` records after every command that lands.

⚠️ **The amps on screen come from the endpoint, never from that signal.** `charge_auto_target_a` is a wake-up and not a display value, because it **outlives the session that produced it**: `forgetSession()` nulls the controller's own `commandedAmps` and records no new target — #204 gave it the reason, not the amps, because there is no true number to record for a charge that has commanded nothing — so the signal keeps the last session's number in `liveState` and in the browser's store indefinitely. Rendered directly it would print a current the present charge has never commanded — a false claim about the motorcycle, which is the direction `public/lib/bounds.js` exists to rule out.

⚠️ **A tick that moves both is TWO patches and two fetches, and that is correct.** `runTick` records the reason, `await`s the command, then records the amps, and `src/ws.ts` turns every change batch into its own patch. The first fetch reads `automatic.state()` while the command is still in flight and gets the _old_ `commandedAmps`; the second is what makes the tile right. Two round trips 60 s apart is the true worst case.

⚠️ **The third edge is the session boundary, and it used to pass unmarked.** Until #204, `forgetSession()` cleared four fields on a `charge_manager_state` edge and recorded nothing — `context.reason` included — so for up to one 60 s tick `/charge-auto` answered with the _previous_ session's sentence over `commandedAmps: null`, reachable on any re-plug at the same charger quick enough that no tick intervenes. It now **re-decides and records the reason there**, so the endpoint's answer is true from the edge, and the record is itself a patch whenever the reason moves.

**Re-decided rather than blanked, and after the clears.** The enum has no "unknown" arm: the boundary path re-decides the reason using emptied rings and the cleared command, and records it without transmitting. Switching off separately completes its one successful ceiling write.

⚠️ **What it records is what the controller WOULD decide, not what it did.** Leaving a session is unambiguous — no DC session, so `NOT_DC`, "Waiting for a DC fast charge." Entering one answers `NO_HISTORY` only when the mode is automatic, `batt_temp_hi` is present, plausible and fresh, the ceiling has arrived, **and the pack is under 57 °C**; a pack arriving at a rapid charger at 57 after a hot run — the case this controller exists for — answers `BLIND_DESCENT` instead, which is a `kind: "command"` verdict whose _reason_ is recorded while nothing is commanded. `scripts/check-charge-auto.ts` §19 pins its fixture below the setpoint for exactly that reason — and below the cliff at 58, where `HARD_CEILING` answers before this arm is reached at all.

⚠️ **A side effect at boot, worth naming so nobody diagnoses it as a bug.** `context.lastSessionState` starts `null`, so the first `charge_manager_state` the controller ever sees is an edge. Since #204 that means a reason is recorded within a frame of subscribing instead of up to 60 s later — an improvement, and new behaviour.

**And the browser still clears its own flag.** `onChargeSessionEnd()` clears the tile's `loaded`, alongside the two sibling charge controls. That is not made redundant by the Pi's fix and the two do different jobs: the Pi's makes the _endpoint's answer_ true, while `loaded` is what stops the _tile_ painting the previous session's sentence during the round trip that fetches the new one — on the next plug-in the write gate's reply wakes the render synchronously and the re-read asynchronously. Deleting it has been proposed twice; `scripts/check-charge-auto-live.ts` §7 now parks that reply and goes red if it is deleted a third time.

⚠️ **A Pi restart mid-charge — a deploy — is the same shape, and mostly falls out.** `startChargeAutomatic` records `charge_auto_mode` at start-up (`publishMode` at `auto.ts:136`) and **not** `charge_auto_reason`, which waits for the first tick a minute later; `public/lib/store.js` never removes a key, so the browser keeps the pre-restart reason and amps and no guard moves. What saves it is the link, not the signals: the socket goes quiet, `public/lib/connection.js`'s `SILENCE_LIMIT_MS` (12 s) declares it dead, every reading staleness-gates, `sessionLive` drops and the session-end path above runs — so the reconnect arrives as a fresh session and re-reads the Pi. A restart that completed inside 12 s would slip through and leave the tile claiming a current the new controller has forgotten, for up to one tick. Not observed; a Node 24 service start on a Pi Zero is not usually that quick, and it is written down rather than guarded because the remedy would be a browser-side guess about the Pi's identity.

The two ways a guarded derive loses a change — a read behind an early `return`, and a guard consumed above its gate — are general enough that they live in `docs/dashboard-decisions.md` § "A guarded derive, and the three ways to lose the change". `scripts/check-charge-auto-live.ts` holds all of this without a browser.

⚠️ **The two reads of one tick can be answered out of order, and that reproduced #200 through #200's own fix.** 60 s is the spacing between _ticks_, not between the two reads one tick issues — those are tens of milliseconds apart, and the first carries `commandedAmps` from before the command. Replied out of order, which one retransmit or one wifi power-save wake-up is enough to cause, the stale reply lands last, and because a settled controller then records nothing further the tile holds the pre-command number **for the rest of the charge**. Measured to need about 45 ms of skew between the two round trips. This was **not** a pre-existing race: watching the reason alone, one tick fired one read. So the wake-up on the commanded current ships with a read counter — `refresh()` drops an answer that a newer read has already spoken over, and a POST takes a number rather than checking one, because its reply is the only one carrying the refusal `message`. `scripts/check-charge-auto-live.ts` §8 lands the two replies backwards and asserts the tile ends on the commanded current.

⚠️ **A read that fails must not count as a read that acted.** The guards are advanced before the round trip, so a `fetch` that throws would otherwise leave them agreeing with the signals and nothing would ever re-deliver the change — trap #2 in `docs/dashboard-decisions.md`, on the failing path rather than the gated one. Measured before the fix: one dropped read, then a settled controller, left the tile on the wrong reason _and_ the wrong current through 40 heartbeats with zero retries. `refresh()`'s `catch` now rolls both guards back, so the next heartbeat tries again; §9 asserts both that it recovers and that it does not become a poll.
