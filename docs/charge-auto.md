# Automatic DC charge current

On a modified bike, `src/charge/auto.ts` commands the minimum of six charge limits. A stock-configured bike has automatic charge control disabled. The temperature hold remains one pure limit: `auto-curve.ts` decides and `rate.ts` measures the heating, both pure. `scripts/check-charge-auto.ts` replays that hold; `scripts/check-charge-minimum.ts` replays the composed runner.

## Configured limits

The battery controller configuration written and read back on **2026-11-22** reports at most **28 °C** until the hottest module reaches **58 °C**, then reports the true temperatures. Automatic DC charge control follows that configuration with a **57 °C target**, **58 °C cliff** and **28/58 °C** clamp monitoring.

## Stock BMS configuration

Daniel reported on **2026-11-03** that with the stock BMS configuration the bike is already down to about **6 kW at 54 °C** and stays around that level. The previous controller only changed the maximum-current figure on the bike's dash; it did not control the actual DC charge current. This is Daniel's report about the stock configuration; the bounded-clamp measurements below concern the custom BMS configuration.

## The minimum

Bike setup's `customBmsConfigurationFlashed` selects the minimum of the rider's ceiling, too hot, heat, plating, fuse and temperature hold. Each fresh DC tick (60 s) commands `clamp(floor(minimum), 1, live ceiling)` only if it differs from the command in force. The rider's ceiling is always present; an uninitialised hold (`amps: null`, no fault) contributes nothing. Too hot precedes heat so their zero-current tie names too hot. The heat target is currently 80 % SOC; no target-setting endpoint is exposed yet.

After a restart or session start, the setting in force is unknown: the first healthy decision is written, but an applicable limit in fault blocks commands until the fault clears or the setting becomes known. A successful write or a non-echo selection event, including the rider turning the dial, makes the setting known.

`readings.ts` applies the shared plausibility bounds before the limits: BMS inputs and outside air expire after 5 s, coolant after 15 s. Except for fuse fallbacks, missing, invalid or expired required inputs name a fault, and that limit contributes no value to the minimum. Any fault forbids a rise above the command in force; healthy limits can still lower it. A dead probe or unknown fan state therefore holds the current unless a healthy limit requires less. Only a physical zero from a healthy limit (for example, too hot at 65 °C or plating below −15 °C) becomes a usable 1 A command. The journal names each faulted limit and input only when that fault state changes, including recovery. Heat credits the applied fan duty and enabled bridge, never the automatic fan target; no fitted fan means fan-off cooling, and no fitted probes means a coolant-inlet fault.

`fuse-watch.ts` retains fuse heat across charges and folds nonnegative measured `pack_a` on every change and at decisions. Outside fresh DC it folds zero; stale pack current uses the command in force. A process restart seeds the continuous-load equilibrium at the present temperature rather than granting cold-fuse peaks. The fuse always contributes its answer: it uses either usable temperature alone when the other is unavailable, and returns 75 A when neither is usable. Its fallback input is logged once per change of state and does not count as a fault for the no-rise rule. Cool-eva writes nothing at unplug. The ride log shows a selection equal to the ceiling before logged session starts; it does not establish whether a lower selection persists across key-off. A ceiling-valued selection event at session start leaves the rider's ceiling at the bike's maximum. Mode and rider ceiling are memory only; the next charge resets to automatic and the live bike ceiling, and restart loses per-charge off.

Commands still use the existing `charge-current` write path: write permission, bus lease, fresh session, live opcode and ceiling, and audit journal. With automatic reduction disabled in startup settings, or without the custom BMS setting, the runner is inert: no tick, dial event, manual write or off switch can make it command. A successful command stores amps and their monotonic instant together, because the hold's pacing must measure from the command that actually landed; refused writes advance neither the command nor the hold's own value.

`charge_fuse_allowance_a` records the allowance. `charge_request_limit` records the binding limit at every active modified-bike decision: 0 rider ceiling, 1 too hot, 2 heat, 3 plating, 4 fuse, 5 temperature hold. `charge_auto_reason` continues to describe the hold; `RIDER` remains a historical code and is no longer emitted.

### Closed-loop measurement

One model experiment used a 10 → 80 % charge, 80 A ceiling, 20 °C air, equal hot/cold module temperatures, equilibrium coolant inlet, fan on, continuous fuse seed, whole-degree readings, 60 s decisions and 1 s integration. It excludes the bike's own release and voltage taper. These are model results, not bike validation.

| Start | Without hold | With hold | Hold cost |
| ----- | -----------: | --------: | --------: |
| 17 °C |    35.28 min | 35.28 min |  0.00 min |
| 30 °C |    35.48 min | 35.48 min |  0.00 min |
| 45 °C |    36.48 min | 40.22 min |  3.73 min |

With actual ohmic heating exaggerated by 10 % at the 45 °C start, the model alone peaked at 58.36 °C (reading 58); adding the hold peaked at 55.67 °C (reading 55, below 58). Times were 38.55 and 43.17 min respectively. This measures the hold's extra margin and its time cost under a deliberately wrong heat prediction.

## The cliff, and what it costs

Under the archived config-15 limits, at a **true 55 °C** the BMS clamp released, the VCU then saw the real pack temperature, and the DC current collapsed to **~19.5 A**. Measured 2026-09-07 at two stops: **42 minutes lost**. The pack reached exactly 55.0 and never exceeded it.

The current cliff follows the battery controller's **58 °C release**. It is a monitor/control expectation, not a change to a vehicle-controller parameter.

## The rule, whole — temperature hold

```
headroomKelvin = (57 − T) − observed heating rate × REACTION_MIN

           T ≥ 58                    give up MAX_STEP_A                (the clamp has already released)
           no usable rate, T ≥ 57    give up the silence's own deficit
           no usable rate, T < 57    hold — change nothing
           T ≥ 57                    headroom is capped at 0, so it can only lower or hold
           |headroom| < 0.5 K        hold                              (below 57 only)
           otherwise                 step by AMPS_PER_KELVIN × |headroom|, bounded to [1, 15] A
```

**The setpoint is 57 °C and the controller holds it from both directions.** Below it with room, the current goes up; at it and still warming, down; at it and not warming, hold; at or past 58, down hard.

⚠️ **`headroomKelvin < 0` is algebraically the old time-to-cliff test aimed one degree lower.** `(57 − T)/rate < REACTION_MIN` is the same inequality, so the steep-heating guard needs no branch of its own — it _is_ this line — and `REACTION_MIN` inherits `HORIZON_MIN`'s sizing rather than replacing it. There is still no thermal model: the rate is the measurement of the cooling, so sun, wind, fan duty and ambient arrive already accounted for.

### Why the horizon was the primary rule, and why it is not any more

The rule this replaces had **no target temperature at all**: it commanded the ceiling while the cliff was more than a horizon away and stepped down when it was not. That was right about the thing it was designed for — it needs no thermal model and no departure time — and wrong about two things Daniel found on 2026-09-09:

- **It has no opinion about being too cold.** A pack at 51 °C with a low rate is "far from the cliff", so the rule is equally happy at 45 A and at 75 A. It never climbs back with any urgency, and the hotter the pack the larger the coolant-to-pack ΔT and the more heat the loop extracts — so charging at 51 leaves range on the table.
- **The two tiers at 53 and 54 (#181) then pinned it there.** `NO_RAISE_FROM_C` could not raise from a reading of 53 whatever the rate, which is exactly the "52-53 °C and declining to raise" he watched.

Both tiers are gone, replaced by the single setpoint. What they were _for_ — a whole-degree sensor cannot resolve the last degree, so a reading of 54 may be a true 54.99 — survives as the `min(headroom, 0)` clamp: **nothing may raise at or above the setpoint**, and the 0.5 K deadband is not applied there either.

## The taper — why a step down is sometimes suppressed

⚠️ **The reaction horizon assumes the present current keeps flowing for twelve minutes, and the pack's own taper takes it away first.** That was in the field on 2026-09-10 and 2026-09-13 (#201): the rule reached `CLOSING` at a reading of **48**, stepped 76 → 70 → 68 → 64 → 59 between 75 % and 84 % SOC, and when Daniel switched it off the pack sat at **50 °C for eight minutes and then cooled** with the ceiling back at 80 A. `docs/dc-taper.md` has that session tick by tick.

So the rule gains one branch and nothing else:

```
sessionAhead = minutes until the taper falls below what the vehicle is asking for

T < 57  AND  the rule decided to LOWER  AND  (57 − T) − rate × sessionAhead ≥ 0   →  hold
```

⚠️ **The shape is the safety argument, so read what it cannot do.** It is consulted only after the shipped rule has decided _and sized_ its step, so it never raises, never sizes anything, and leaves `AMPS_PER_KELVIN` and the sweep behind it untouched. It cannot fire at or above the setpoint, on a decision that was not a lowering command, or on a `bounded` rather than a fitted rate. **At every tick the rule therefore either decides exactly what it decided before, or holds where it would have lowered — there is no third outcome.** `check-charge-auto.ts` §15 asserts that as a property over 1 500 generated inputs rather than as a fixture.

⚠️ **It is inert at the setpoint on purpose, and 2026-09-11 is why.** That session spent 34 minutes at the 35 A floor from 74 % SOC to full — and still touched 55 at 11:02:33. The pack read 54 throughout, which was that controller's setpoint; the same guard now follows the configured target.

⚠️ **One guard inside it is redundant by construction, and is kept anyway.** Measured under the earlier limits: deleting the `packTemperatureC >= TARGET_C` check in `sessionEndsFirst` left **67 200 inputs at or above the setpoint deciding identically**. The same algebra applies at the current limits, because `CLIFF_C` takes every reading of 58 or more before it runs and a reading of exactly 57 only reaches the lowering path when `rate > 0`, which makes the test `0 − rate × minutes` and so always negative. It stays because "never at or above the setpoint" is the headline claim and resting it on two other branches makes it a three-place invariant a future edit could open silently. A mutation deleting it therefore **survives** the check, and `evidence/mutate-201.sh` marks it so: §15 asserts the property itself, and nothing can reach the guard to violate it. The same is true of `taperEnvelopeAmpsAt`'s `?? FULL_REQUEST_A` — unreachable while the table covers 88-100, and a fail-**safe** default kept for the edit that reaches it.

⚠️ **No horizon floor, and no `min(REACTION_MIN, …)` either.** Reaching the branch means the shipped headroom was negative with T below the setpoint, which forces `rate > 0`; a session-ahead longer than `REACTION_MIN` therefore makes the quantity no larger than the one that was already negative and the veto cannot fire. A cap there would be arithmetic that never changes an outcome. What bounds a _wrong_ session-ahead is the direction of the SOC estimate and the setpoint's own inertness, not a constant.

### The SOC rate is a lower bound, and the direction is the whole point

`soc` is whole percent logged on change, so a sample exists at the instant the reading became that value: between the oldest in-window sample and now the pack advanced **at least** `newest − oldest` points and at most one more. `estimateSocRate` returns the smaller end. Under-stating the rate over-states the time left, which _lengthens_ the horizon, which suppresses **fewer** steps down.

⚠️ **That rests on a precondition, and it is a property of the RING rather than of the estimator: every sample is a crossing instant.** The one reading that is not is a process's first-ever, which `record()` delivers as a change because there is nothing to compare it to; the one that sits a point high is a downward crossing. Neither reaches the ring — the CAN channel records a `soc` 530-1282 ms before the controller subscribes in all 77 lives that started it, and 304 of 304 consecutive `soc` pairs inside a DC session are `+1` — but nothing _enforces_ either, so `rememberSoc` says so in the journal when it does keep such a sample and `src/index.ts` carries the ordering at the call site. Both measurements, both failure modes and the two unguarded paths that are **not** bounded by one count: `docs/dc-taper.md` § "The first SOC sample, and why it is a crossing".

⚠️ **And the assertion behind it is a property over trajectories, not three instances.** `check-charge-auto.ts` §17 computes its `truth` from the same two endpoints the estimator reads, which catches arithmetic drift and cannot see the assumption underneath. `scripts/check-soc-rate.ts` builds the ring from a **continuous** trajectory the way the bus builds one — sample at 20 Hz, quantise to a whole percent, emit on change — so `truth` is the trajectory's own mean rate over the span the estimator claims. Two mutations that the rest of the suite passes go red there, measured by exit code: the window filter losing its `<= nowMs` clause (no existing fixture holds a sample from after its own `nowMs`), and the `advanced <= 0` guard deleted (§17's backwards probe passes it at −0.2 %/min, because both of its tests are upper bounds — and a negative rate comes back through `minutesUntilTaperBites` as a **negative horizon**, which makes the predicted headroom larger and fires the veto on a pack that is not charging).

⚠️ **And it declines entirely at or above 88 % SOC.** Above the taper knee, SOC slows as the current falls, so a trailing estimate over-states the next ten minutes — measured 2026-09-11 at 11:35, where the window supports 0.3 %/min and 99 → 100 actually took 7.0 minutes against a predicted 2.5. A least-squares fit is trailing too and does not fix it, which is why the guard is a band rather than a better estimator.

⚠️ **`minutesUntilTaperBites` is computed from what the vehicle is ASKING for, and that is not circular.** Once the controller has lowered the ceiling the vehicle asks for less — and a _lower_ current meets the envelope at a _higher_ SOC, so the horizon gets longer and the veto becomes less likely, not more. Throttling cannot talk the rule into throttling less.

### The charge target, and why it is not here yet — the temperature hold

#201 asked for a second clock as well — _"maybe have a prompt box for how far one wants to charge"_. That change to the temperature hold was built, measured and taken out again. The separate heat limit now uses an 80 % target; the hold still has none.

The arithmetic is the same `min()`: a rider stopping at 80 % has less time left than the reaction horizon, so the rule should not spend current protecting a temperature the charge never reaches. Measured on `TAPER_GRID` with the plant **actually stopping** at the target, that works — **zero added crossings of 55 °C at targets of 70, 80 and 90 %.**

⚠️ **What breaks it is the rider overrunning their own target, and #201's first report is exactly that:** _"we only wanted to charge to 80 %… But we ended up charging full anyway"_. The controller relaxes on a promise the charge then breaks, and the heat banked before the target is still there afterwards. Measured with the plant charging on to 100 % against a target of 80: **5 of 100 plants newly cross the cliff**, peaking 1.8 K above the shipped rule. Switching the term off once the target is passed (rather than letting it go to zero, which suppressed **every** step down from the target to the knee and cost 8 plants) is necessary but not sufficient — it does not unbank the heat.

The fix is not a better estimate. It is that a target should **end the charge** rather than merely inform the horizon, which makes the promise self-fulfilling and is a different feature with its own safety case — the Pi already has a stop path (`src/charge/ack-watch.ts`, `public/views/charge-stop.js`). Until that exists, the honest position is that this controller has no opinion about when the rider means to leave.

## The silence is a bound too — and ignoring it cost 45 A at 51 °C

⚠️ **This is the defect behind #186's third complaint, and it is in the estimator rather than the rule.** A least-squares slope is fitted to the _samples_, and a whole-degree sensor emits one only when the degree changes — so a pack that climbs fast and then flattens leaves the window holding a cluster of early points and **keeps reporting the steep slope for as long as it stays still.**

Measured on 2026-09-09, replayed from the ride log:

| tick     | reading | fitted rate     | minutes since the reading moved | what the silence alone bounds it at |
| -------- | ------- | --------------- | ------------------------------- | ----------------------------------- |
| 15:55:57 | 50      | 0.877 K/min     | 0.5                             | —                                   |
| 16:02:57 | 50      | **0.706 K/min** | **7.5**                         | **0.133 K/min**                     |
| 16:03:57 | 50      | 0.706 K/min     | 8.5                             | 0.118 K/min                         |

The pack actually went 50 → 51 between 15:55:27 and 16:05:08: **1 K in 9.7 min = 0.103 K/min.** The estimate was **6.8× the truth**, `(55 − 50)/0.706 = 7.1 min` put the cliff inside the horizon, and `CLOSING` fired six ticks running — 70 → 40 A while the pack read 50-51. That is the "51 °C and 45 A already" in the issue.

The fix is the same argument the section below makes about _too few_ readings, pointed at the newest one instead of the oldest: **a reading that has not moved for `t` minutes proves the pack moved less than a degree in `t`, so the rate is under `1/t` in MAGNITUDE.** `estimateHeatingRate` clamps the fitted slope to `±1/t`.

⚠️ **Both sides, and the second one is not decorative.** A stale _cooling_ slope is exactly as expired as a stale heating one, and capping only the heating side lets it through as free headroom — which raises the current. Measured on the one-sided version: a −1 K/min slope survived 7 minutes of silence, where the bound is 0.143, and jumped 50 → 65 A at a reading of 53 where the rule it replaces holds.

⚠️ **It is not free, and the PR carries both halves.** Over the frozen 150-plant grid the cap _alone_, against the old rule, takes crossings of 55 from **24 to 26** — it stops over-stating the rate, and the old rule had been buying margin by accident. The setpoint law more than pays that back (16, a strict subset). Do not read the final 16 as the cap being harmless on its own.

⚠️ **Only the `rate` branch.** `bounded` is already derived from elapsed time, and capping it as well breaks `check-charge-auto.ts` §2 — _"a bounded rate that puts the cliff inside the horizon must still close"_ — which is a shipped safety assertion.

## "Too few readings" is a bound, not an absence

`batt_temp_hi` is **whole degrees**, logged on change. A pack sitting still therefore produces _no samples at all_, and an early design read that as "cannot see" and descended anyway — ratcheting a stable 51 °C charge to the floor **because** it was stable. On the DC2 replay the rate loop never ran once; every one of the 73 ticks was that blind descent.

The estimator returns three things instead of two:

|  | when | the controller does |
| --- | --- | --- |
| `unknown` | less than 5 min of history — early in a session, or after a restart | at or above 57 °C, descend by the silence's own deficit; below, hold and change nothing |
| `bounded(R̄)` | enough time, fewer than 3 distinct whole degrees, and the reading **rose** across the window | treat `R̄` as the rate |
| `not-rising` | the same, but the reading did not rise — it never moved, or its net movement was down | spend **nothing**: the measured heating is zero. See the next section |
| `rate(R)` | a least-squares slope over the window | use it |

The span is measured **to now**, not to the newest sample: samples arrive only when the reading changes, so measuring between them would make the stillest pack look like the one we know least about.

⚠️ **And the window is anchored.** The same mistake has a second timescale: a pack holding one whole degree emits nothing at all, so after ten minutes the window simply _empties_ and the answer flips back to `unknown` — firing exactly when the controller **succeeds**, because a current low enough to hold the temperature steady is a current that stops the reading ticking. Measured on the shipped modules before the fix: 74 A → 35 A in eight minutes on a pack whose own history proves it is not heating. So the estimator keeps the newest sample from _before_ the window as an anchor, and `src/charge/auto.ts` keeps one such sample in the ring rather than trimming it away.

⚠️ **The blind descent is sized from the silence, not from a constant** — substituting the `1/t` bound into `headroomKelvin` at the setpoint leaves `REACTION_MIN / t` kelvin of deficit, so this branch and the cap above rest on one measurement rather than two guesses. With no samples at all there is no bound to read and it takes the full `MAX_STEP_A`: a pack reading ≥ 57 with no history whatsoever is the least safe thing the branch sees.

⚠️ **The frozen grid cannot arbitrate that choice and must not be quoted as if it could.** The branch only runs while the span is under `RATE_MIN_SPAN_MS`, and the silence cannot exceed the span, so on the grid the deficit always saturates and a fixed `MAX_STEP_A` is byte-identical at every feasible candidate. The evidence is the argument plus `check-charge-auto.ts` §14, which drives it in the non-saturated regime.

## A bound is not a rate (#276)

⚠️ **At the historical 54 °C setpoint, until #276 the rule could not raise the current above a reading of 52, however steady the pack was — and below 52 it could not stop.** `estimateHeatingRate`'s bounded arm returns `distinct × 60 000 / spanMs`, and with `distinct ≥ 1` and the span clamped to the window that can never be smaller than **0.1 K/min**. `predictedHeadroomKelvin` spends it over `REACTION_MIN`, so a pack that has not moved for an hour is charged **1.2 K of phantom climb**; a raise needs `(54 − T) − 1.2 ≥ 0.5`, i.e. `T ≤ 52.3`. The guard in § "At the setpoint, a bound is not evidence of heating" already refuses to spend one **at** the setpoint — _"it says only 'the reading did not move'"_ — and nothing made the same argument one degree lower.

**The fix is the direction the reading actually went.** A bound is on the MAGNITUDE, so it is evidence of heating only when the window's net movement was upward. `distinct = 2` rising still answers `bounded` at its old value, which is why `check-charge-auto.ts` §2's _"a bounded rate that puts the cliff inside the horizon must still close"_ is untouched. A window that never moved, or whose net movement was down, answers **`not-rising`** — and that arm carries **no number at all**, so `rate.perMinute` is a type error on it and no future caller can spend it by accident.

⚠️ **What it cost in the field, measured 2026-09-18.** Session A: eleven ticks at the 35 A floor with `batt_temp_hi` unmoved at 53 °C from 14:30:23 to 14:48:30 — **eighteen minutes** — until Daniel switched the controller off. Session B: the descent reached the floor at 17:20:18 and the one tick before he took over gave back **+2 A**, which on a dial that moves in 5 is indistinguishable from nothing. ⚠️ That +2 A was **not** the phantom: that tick's rate is a fitted 0.175 K/min still carrying the 47 → 52 climb at 72.6 A. The phantom is what parks a pack that has already settled, which is session A.

### And the give-back is still cautious at a reading of 53, on purpose

The calculations and measurements in this subsection use the historical **54 °C target**.

⚠️ **A reading of 53 means [53, 54), and a pack at 53.9 cannot be told from one at 53.1.** So the give-back spends only what the silence has established **beyond** that half-degree: `(54 − T) − QUANTISATION_K − REACTION_MIN / t`, where `t` is how long the reading has been still — the same `1/t` substitution `blindStepAmps` makes. At a reading of 51 that clears zero after six minutes; at 53 it takes twenty-four.

**Measured, and this is why it is not simply zero.** Without the half-degree term, DC2 takes three amps back from the floor with the pack at a true 53.9 — and then `NEAR_CEILING` holds that current for **thirty minutes** while the pack creeps 54.0 → 55.01, invisibly, because a whole-degree sensor cannot see a sub-degree climb. Peak 55.01 against 54.11 for the rule this replaces. With the term, DC2 gives back two amps, peaks at **54.70** and finishes **2 minutes sooner**. The same arithmetic on the bike rather than the plant: Daniel's hand-set 80 A at 14:47:54 took the pack from a reading of 53 to 55 in **109 seconds**, which is 0.018 K/min per amp of excess — so three amps over the equilibrium reaches the cliff in about twenty minutes.

⚠️ **Both halves are the same constant, and the give-back running away is the other one.** MEASURED by porting the probe in `check-charge-auto.ts` §20 to the rule this replaces: on a still ring the bounded arm returns 0.1 K/min **for ever**, so `(54 − 51) − 1.2` is 1.8 K of headroom every tick and it walks from the 35 A floor to the **80 A ceiling** at a reading of 50, 51 and 52 alike. That is the give-back running open-loop, and it is the upper half of the ±18 A swing #275 measured over 2026-09-18's history. One degree up the same constant tips the deadband and it freezes.

| still at, from the floor, after 30 min | the rule this replaces | here |
| -------------------------------------- | ---------------------- | ---- |
| a reading of 51 °C                     | **80 A** (the ceiling) | 59 A |
| 52 °C                                  | **80 A**               | 47 A |
| 53 °C                                  | **35 A** (frozen)      | 40 A |

⚠️ **So below the setpoint this is mostly a SLOWDOWN, and the cost at 53 is named rather than hidden: session A's eighteen-minute stall is NOT unstuck.** Eighteen minutes of stillness there does not establish the half-degree, so the rule still holds 35 A through it. What the change buys is a give-back that is paid for by how long the pack has actually held still, in both directions from where the constant put it.

## A move the estimator cannot see

⚠️ **The loop acts about ten times faster than it can measure.** A rate is fitted over `RATE_WINDOW_MS` and re-decided every `AUTO_TICK_MS`, so for the first ten ticks after a move the window still holds samples taken at the previous current. Measured 2026-09-18: **six cuts in five minutes, 80 → 35 A**, while the pack moved one whole degree and the estimate collapsed 0.766 → 0.219 K/min the whole way down. Every one was sized from the current before it.

**So a raise waits until the estimator's answer is about the current now flowing** — `RATE_MIN_SPAN_MS`, the estimator's own "enough history to say anything" threshold, and the whole window in the one case that would otherwise read as evidence and is not (a `not-rising` answer whose window is anchored below the reading, so a dip and a recovery look like stillness). It is released early by the reading **falling**, which is post-move evidence of room whichever way the last command went — 17:21:14 on 2026-09-18, where the reading came back 52 → 51 and the bike's own next tick gave current back.

⚠️ **AND ONLY RAISES WAIT, WHICH IS THE OPPOSITE OF WHAT THE DEFECT REPORT ASKED FOR.** The obvious reading of "six cuts before the first is measurable" is to pace the descent. Measured over the frozen 150-plant grid, that is much worse:

| what waits                       | plants crossing 55 °C of 150 |
| -------------------------------- | ---------------------------- |
| nothing (the rule this replaces) | 16                           |
| **raises only (shipped here)**   | **15**                       |
| both directions                  | 30                           |
| cuts only                        | 51                           |

A descent that waits for the pack to cross another whole degree before cutting again is far too slow on a pack that is climbing, and the costs are asymmetric in the same direction: an over-cut parks the charge at the floor, which the give-back above now walks back, while an over-raise crosses the cliff at a measured cost of 42 minutes. **Quick to cut, slow to raise.**

⚠️ **Nothing waits at or above the setpoint**, the boundary the taper veto keeps, and here it is trivially safe: nothing may raise there at all.

⚠️ **What it does not bound.** A fitted slope that has not caught up with the last raise still over-states the headroom five minutes later, so a raise can out-run its own measurement by one step per interval. The grid says the rule crosses no more often than the one it replaces; the setpoint guard and the cliff branch are what bound it.

### What the floor costs, so nobody re-derives it

The dump to the floor and the cliff are closer together than they look, and one of them is not a disaster:

|                        | SOC pts/min | lost against a 54.6 A hold |
| ---------------------- | ----------- | -------------------------- |
| a 54.6 A hold at 54 °C | 1.419       | —                          |
| the 35 A floor         | 0.910       | 36 %                       |
| the cliff's saw-tooth  | 0.769       | 46 %                       |

**The floor recovers only 21.6 % of the distance from the cliff to a proper hold.** Session A's eighteen minutes there cost **9.2 SOC points ≈ 6.5 minutes of charging**, against the cliff's measured 42 minutes over two stops — so roughly 3:1 per event, plus a thermal excursion on the cells. ⚠️ Do **not** compute the saw-tooth's rate from its duty-weighted 35.3 A: it is _measured_ at 1.30 min/SOC-point, 18 % worse than a steady 35.3 A would deliver, which is why `SAWTOOTH_MIN_PER_POINT` exists separately.

## Riding the setpoint: what the whole archive says (#280)

⚠️ **A reading coming back out of the 54 °C band is not evidence that the pack has cooled.** Measured over every crossing into 55 on record (56 of them, `post-55.ts`): **31 of the 50 charging crossings return 55 → 54 inside about a minute with ~50 A still flowing**, which no conductance model can call cooling — it is the hottest cell's saw-tooth, whose period is 1.6 min across all charging crossings and 1.2 min in the 54 band. Only the 19 where the bike's own derate cut the current under 30 A cool for real, at a median 2.0 min.

Read as permission, that return hands the rule a raise straight back into the band, and **the cost is the train rather than the excursion: 15 crossings in 48 minutes on 2026-09-07.** So the release condition above gains one clause — a fall releases the wait only when the reading fell **from below the setpoint**. Everything else about the wait is unchanged.

### What it costs, measured over every DC session on record

`scripts/check-charge-archive.ts` drives the rule over **18 DC sessions, 2026-09-07 to 09-18**, twice: open-loop against the logged rings (what it DECIDES, and the only honest way to score a command) and closed-loop against a two-node plant measured from the same archive (what would then HAPPEN). Pooled, at both ends of the plant's fitted constants:

|                                        | crossings of 55 | longest train | Ah over 2 196 min |
| -------------------------------------- | --------------- | ------------- | ----------------- |
| do nothing — the station's own current | 117             | 21            | 997               |
| the rule before this change (#279)     | 0               | 0             | 961               |
| **with the band clause**               | **0**           | **0**         | **961**           |

The clause changes **107 of 1 080 session/phase replays**, and the closed loop cannot separate the two rules at all — the trade it makes is invisible to a model that cannot saw-tooth.

⚠️ **Two honest things about that table.** The controller delivers **3.7 % less charge than doing nothing**, and buys 117 crossings and a 21-crossing train with it; whether that is a good trade turns on what a crossing really costs, which the field puts at 42 minutes over two stops and this model at about a minute each. And the model **cannot** show what the clause itself buys: one thermal node with τ = C/k ≈ 25–35 min cannot produce the hottest cell's saw-tooth, so it under-produces the very trains the clause exists to prevent. The crossing numbers are a floor on the benefit, never a measure of it.

⚠️ **The baseline's own numbers depend on a modelling choice**, so read them as a shape rather than a count: the clamp is held for `DERATE_HOLD_MS` (60 s, the measured saw-tooth period) and the baseline's crossings scale roughly as one per hold — 25 545 at no hold, 1 635 at 30 s, 832 at 60 s, 429 at 120 s on the earlier fixture. The controlled numbers are stable above the measured period, which is why they are the ones pinned.

⚠️ **And most of the archive's charge is not delivered in the state any of this is about.** Measured while the throttled-phase accounting was still in the harness: of 2 196 session-minutes, the rule has commanded below the station's ceiling for 1 281 — and over the rest every rule does the same thing, because the current is limited by the station or by the pack's own taper. A change that matters a great deal once the controller is throttling therefore moves the session total by under a percent and hides inside the plant model's own spread, which is why the tables here quote crossings and trains beside the charge and why a pooled Ah/min on its own would have said all of these rules were the same.

### Daniel's hunch, and the answer the archive gives

_"Don't be too scared of hitting 55 every now and then — that gives faster signal than inching from the bottom."_ Run as two policies over the same 18 sessions — CONSERVATIVE (raises stop short of the band) against BOLD (a raise may aim through it):

| policy                          | crossings | longest train | Ah/min |
| ------------------------------- | --------- | ------------- | ------ |
| wait 5 min, conservative        | 5         | 1             | 0.5599 |
| wait 3 min, bold                | 6         | 1             | 0.5712 |
| wait 3 min, bold, fall-released | 21        | 7             | 0.5794 |
| wait 2 min, bold, fall-released | 24        | 5             | 0.5834 |

⚠️ Those four were measured on an earlier build of the fixture, before the decode-gap prefix was cut out of thirteen sessions, so they are comparable **with each other** and not with the table above.

**The hunch is directionally right and it is not shipped.** A bolder rule really does deliver more charge — up to **+2.7 %** pooled — and that is _after_ the model has charged it for every derate, so the crossings do pay for themselves on this evidence. What it buys them with is the train: 5 to 7 crossings in a row, which is the one thing the archive measures as expensive in the field (42 minutes over two stops on 2026-09-07) and the one thing this model under-states. ⚠️ **No variant beat the shipped rule on both axes, and per session the seeker is a wash** — better on 2026-09-18 10:29, worse on 09-15 09:42 and 09-18 13:19. So the equilibrium seeker, the 45 A prior and both policies stay out, and the +2.7 % stays on the table with its price written down.

⚠️ **What would settle it is not a better simulator.** It is one instrumented charge that deliberately touches 58 once and measures the recovery against a neighbouring session that did not.

## The numbers, and where each comes from

|  | value | why |
| --- | --- | --- |
| `TARGET_C` | 57 °C | One degree below the configured release. A reading of 57 means a true [57, 58), so nothing may raise from here and the deadband does not apply at or above it. |
| `CLIFF_C` | 58 °C | The battery controller reports the true temperature from this reading; take the full permitted downward step. |
| `REACTION_MIN` | 12 min | `HORIZON_MIN` renamed and aimed at the setpoint, one degree below the cliff. ⚠️ Still coupled to `RATE_WINDOW_MS`: it must cover the estimator's own lag (half the window) plus the descent. Every A1-feasible point in the sweep sits at 10 or 12. |
| `AMPS_PER_KELVIN` | 2 A/K | **The gain.** ⚠️ Not a thermal model — it turns an error into a step, and its only job is to be small enough not to oscillate against the estimator's ~5 min lag. Chosen by the sweep below: the fewest crossings _and_ the least chatter of any feasible point. |
| `MAX_STEP_A` | 15 A | ⚠️ **Not a preference.** Every feasible point in the sweep sits here, and capping at 5 A crosses the cliff on 28-30 of the 150 frozen plants against 16 — a proportional law that cannot move faster than the pack is a slower ratchet, not a gentler one. |
| `MIN_STEP_A` | 1 A | The bike accepts 1 A, verified against the manual sheet. The dash's own dial moves in 5 A; the loop is finer than the dial on purpose. |
| `QUANTISATION_K` | 0.5 K | Half a least count of a whole-degree sensor. **Derived, not chosen**, and applied only _below_ the setpoint. |
| **`MIN_COMMAND_A`** | **35 A** | ⚠️ **The one knob that matters.** Capping below this is worse than not acting: the cliff's saw-tooth averages a measured **35.3 A** duty-weighted (1.30 min/SOC-point), so break-even is `0.53 × 72.6 / 1.30 = 29.6 A`, and a 25 A floor would be **18 % slower than doing nothing**. |
| `MEASURING` | — | The reason a raise is waiting. ⚠️ Its own code rather than `SETTLED`, because a rider who cannot tell a wait from a fault is #204 again. |
| `RATE_WINDOW_MS` | 10 min | ≥3 periods of the longest (1–3 min) saw-tooth, so the slope is bulk drift rather than oscillation. Fitting to the saw-tooth over-predicts the real climb by **3.5×**. |
| **`TAPER_ENVELOPE_A`** | 88 % → 70 A … 99 % → 29 A | The largest current the vehicle has ever asked for at each SOC, over every DC tick of 15 sessions with the pack under 55 °C, monotone from the top. ⚠️ A MAXIMUM, so the filter is loose: a tick where something else was binding can only pull a value down. `docs/dc-taper.md`. |
| `TAPER_KNEE_SOC` | 88 % | Where the envelope stops being flat — and the deceleration guard, which is the more important half. |
| `FULL_REQUEST_A` | 75 A | The pad below the knee. ⚠️ The data says 73 there; padding UP makes the taper look further away, which is the safe direction. And 73 is no longer a cap — see `docs/dc-taper.md`. |
| `SOC_MAX_AGE_MS` | 5 s | The same freshness `batt_temp_hi` gets, and `soc` rides the same 20 Hz `0x200`. |
| `AUTO_TICK_MS` | 60 s | The input changes every 1.5–2.5 min on a steady charge; updating faster adds bus frames and dash flicker for nothing. ⚠️ Not a guarantee: on 2026-09-09 the service stalled for six minutes and logged nothing at all, so the replays index by timestamp rather than by tick. |

### The sweep, and why these three

`AMPS_PER_KELVIN ∈ {2,3,4,5,6,8} × MAX_STEP_A ∈ {5,8,10,15} × REACTION_MIN ∈ {5,8,10,12}`, 96 points, scored over the frozen 150-plant grid and every replay. **Six are feasible** — no plant added, ≤ 24 crossings, worst time cost ≤ 6 min — and all six sit at `MAX_STEP_A = 15` with `REACTION_MIN` 10 or 12.

| candidate       | crossings | new plants | worst reversals       | worst time |
| --------------- | --------- | ---------- | --------------------- | ---------- |
| **2 / 15 / 12** | **16**    | **none**   | **3** (none over 5 A) | 4.6 min    |
| 6 / 15 / 12     | 16        | none       | 4                     | 4.6 min    |
| 8 / 15 / 12     | 16        | none       | 5                     | 5.0 min    |
| 5 / 15 / 12     | 17        | none       | 5                     | 4.1 min    |
| 6 / 15 / 10     | 17        | none       | 4                     | 3.9 min    |
| 3 / 15 / 12     | 16        | none       | 6                     | 4.5 min    |

Against the rule this replaces — **24 crossings and 14 reversals** — the chosen point is 16 and 3. Its DC1/b\*2 trace is what a proportional controller should look like, next to the 5 A ratchet's:

```
62,53,47,37,35,37,39,41,43,45,47,49,51,53,…      gain 2, 1 A resolution
67.6,62.6,57.6,52.6,47.6,42.6,47.6,52.6,…        the 5 A ratchet it replaces
```

⚠️ **Chatter is scored against the shipped rule, not against a number someone liked.** The 5 A ratchet reverses **14 times** on DC2/b\*2 and no assertion in the suite ever noticed, because the old reversal check scored `RECOVERY_PLANT` alone — the one plant where it reverses once. `check-charge-auto.ts` §6 now scores every replay and pins the worst against that 14, with the constants it was measured at.

## At the setpoint, a bound is not evidence of heating

The measurements in this section used the historical 54/55 °C limits.

⚠️ **Without this the headline behaviour does not exist.** `bounded` is strictly positive by construction — it says only _"the reading did not move"_ — so feeding it into a headroom already clamped to at most 0 makes every tick at a reading of 54 a step down. A pack sitting perfectly still at 54 for fifteen minutes was still being ratcheted, and `NEAR_CEILING` fired **0 times in 6 770 ticks** of the frozen grid.

That is #163's _"descend because it is stable"_ one level up, and this document argues against it two sections above. **Only a fitted slope can establish that a pack at the setpoint is heating.** With the fix, `NEAR_CEILING` fires **417 times in 6 770 ticks** — 417 of the 623 ticks at a reading of 54 — and the frozen grid's crossings are unchanged at 16.

A pack at or past **58 °C** is unaffected: that branch runs first and on temperature alone, needing no rate at all.

⚠️ **What no logged episode we hold can show.** There is no tick in any captured series where the reading is 54 _and_ the fitted slope is ≤ 0 — on 2026-08-08 the window still remembers the climb to 55, so the slope is positive and the rule correctly reduces. The `rate ≤ 0 at exactly 54` case is therefore asserted on a synthetic ring, and the honest statement is that the bike has not yet shown it. What the bike _has_ shown is the `bounded` case, which is the common one.

## Superseded: the two tiers at 53 and 54, and what survives them

#181 replaced a single ceiling with `NO_RAISE_FROM_C = 53` and `STEP_DOWN_FROM_C = 54`. Both constants are gone, replaced by the setpoint. **The measurements that justified them are not, because every one of them is still true** — they are what the `min(headroom, 0)` clamp now rests on, and re-deriving them would cost a session.

⚠️ **A whole-degree sensor cannot see the last degree.** A reading of 54 means the pack is anywhere in **[54, 55)**, and a rule measuring from the _reading_ over-states the time left by up to `1/R` minutes:

| observed rate | time-to-cliff says | worst true time left |
| ------------- | ------------------ | -------------------- |
| 0.050 K/min   | 20.0 min           | 0.20 min             |
| 0.100 K/min   | 10.0 min           | 0.10 min             |
| 0.125 K/min   | 8.0 min            | 0.08 min             |

**Nothing on this bus resolves that**: every pack-temperature signal is integral — `batt_temp_hi`, `batt_temp_lo`, `pack_temp_avg`, both `_vcu` variants and all twelve per-module readings. The only fractional thermal signals are the motor, the inverter and the coolant probes. That is why **nothing may raise at or above the setpoint** and why the 0.5 K deadband stops below it.

**What changed is the conclusion drawn from it, not the fact.** #181 read "a reading of 53 can be a true 53.99" as "never raise from 53"; the setpoint reads it as "53.99 is still below 54, and the cliff is a further degree away". Daniel watched the second reading hold on the bike — the pack sat at 54 for a long time without touching 55 — and the frozen grid says the trade cost no crossing.

**Also recorded, and not re-litigated here:** applying the correction _everywhere_ (targeting `reading + 1` at all temperatures) was tried under #181 and rejected — safer on every axis but a **colder** equilibrium, 52.47 °C against 53.01, which is the opposite of what both changes are for.

⚠️ **The simulated plant barely reaches the state any of this is about**, then or now. Measured on the rule this replaces, over the frozen 150-plant grid: 2 380 ticks at a reading of 53 or 54 and **not one** with a fitted slope at or below zero. Under the setpoint rule it is **2 072 and 13** — better, because the pack now sits at the setpoint instead of being ratcheted past it, but still 0.6 %: its packs are always rising or pinned at the floor. The real pack gets there by oscillating across the boundary — a limitation of the model's _shape_, not its constants. So the arbiter is logged `batt_temp_hi` (`scripts/charge-auto-episode.ts`), and `check-charge-auto.ts` §10 names the three assertions #181 shipped that the setpoint deliberately reverses.

## Fail-safe

The temperature hold's pure rule holds on unusable temperature, a missing/faded DC session or ceiling, or a disabled input. On a modified bike the composed runner omits faulted limits and applies the no-rise rule above; healthy limits may still lower the current, including to 1 A for a physical zero. No command is sent without a fresh DC session and usable live ceiling.

### Taking it back: the rider's ceiling

On a modified bike, a manual charge-current write sets the rider's ceiling for the next regular tick, at most 60 s later because its outgoing hook holds the bus lease; a non-echo CAN dial event sets the ceiling and decides immediately.

The control keeps running. Selecting the live ceiling removes the rider's extra restriction. Switching off retries the rider's ceiling on subsequent ticks until one write succeeds, then sends nothing further, including for the fuse, until the next charge; it does not leave a low automatic command behind as the meaning of off.

The echo is an exact comparison with `lastSentAmps`, recorded before transmission: on 2026-09-09, five of six automatic commands caused false rider detection about 1 ms after their own echo when recorded too late; all 21 matched sends echoed byte-identically, including 44 A off the dial's 5 A grid. The old ceiling exception is gone: the observed 75 A teardown reset now just sets the default ceiling. A failed transmission can leave an unsent value in `lastSentAmps`, and a missed session edge can let it outlive an unplug; either can swallow a rider event equal to that one value. A manual write still supplies its origin explicitly. The early echo stamp stays separate from the successful-command timestamp used for pacing.

## What wakes this tile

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

## What it is allowed to do

Commands go through the existing `/vcu-write` `charge-current` action and nothing else, so they inherit service-data availability, the bus lease, the live-session check, the opcode and ceiling chosen off the live bus, and one audit-journal line each. **One transmit path.** A consequence worth stating: the persistent permission is Settings → Charging → Allow automatic current reduction (default ON); temporary pause stays on Charge. A settings/data fault can still prevent the shared write runner from acting.

`CHARGE_AUTO_ENABLED=0` is the kill switch a phone toggle cannot reach; the dashboard toggle is in-memory only, like the fan's, because the Pi loses power with the bike.

## What the replay shows, and what it cannot

The original three-stop results below used the historical 54/55 °C limits. With 57/58 °C, the same unmodified arrival temperatures, ambients and SOC bands across four plants give a worst time cost of **3.3 min**, a best saving of **3.8 min**, and **8/150** cliff crossings on the unchanged frozen grid (previously 15/150 at the old limits). These are model results, not live measurements. The unchanged grid now has 193 taper vetoes over 2 662 untapered ticks, 49 vetoes on 12 frozen plants and 743 pace holds.

Historical result: three real stops of 2026-09-07 (arrival temperature, ambient and SOC band all measured) × four plants — as fitted, half the cooling, twice the cooling, ambient +10 °C:

- **Never peaks above the do-nothing baseline. 12/12.**
- **Never causes a crossing the baseline did not have. 12/12.**
- Worst time cost **+4.6 min**; best saving **−8.1 min**.
- DC2 finishes **8.1 minutes sooner** and stays under the cliff — and neither a controller stuck at the ceiling nor one stuck at the floor can do that, which is the assertion that keeps the rest honest.

⚠️ **The limit, and it is not small.** The plant is the two-anchor model from one day, and the controller is designed precisely not to depend on it. So this shows the rule behaves across a 4× spread of cooling — the "works for one day's `b`" failure it exists to avoid — and it shows **nothing about the real bike**. Only a live charge does that.

⚠️ **The replays alone could not see over-throttling at all.** Under the fitted constants, equilibrium at full current is `ambient + 83.7 K`, so a long enough stop in the 2026-09-07 conditions eventually reaches the cliff whatever the controller does — which makes "throttled a charge it should have left alone" _unrepresentable_. Six mutations survived the check until two **cold plants** were added, on which full current never approaches the cliff and the right answer is to do nothing: the check now asserts zero cap events and no time cost on those. A third plant arrives hot on a cold day and cools, which is the only thing that exercises giving the current back.

⚠️ **The 2026-09-09 episodes are OPEN-LOOP, and the check says so where they are used.** Replaying that day's logged `batt_temp_hi` shows what the rule would have _decided_ seeing that history — never what would have _happened_, because a different current changes the pack's trajectory and the log cannot say how. The plant grid is the closed-loop half. The two things they do settle are the two Daniel asked for: at 16:03:08, with the pack reading 50 and unmoved for 7.7 minutes, the rule gives current back rather than taking 5 A away; and seeded at the 45 A he found, three degrees below the setpoint, it climbs.

⚠️ **What the session-ahead veto costs when it is wrong.** `TAPER_GRID` in `scripts/charge-auto-plant.ts` runs 60 → 100 % SOC with **no taper at all**, so the veto suppresses steps on the strength of a taper that never arrives — the harshest arrangement there is. Over that grid it fires on **152 of 2 984 ticks**, adds **no crossing of 55 °C**, costs at worst **1.6 min**, saves at best 2.3, and reverses 4 times against the shipped rule's 5. It fires **zero** times on the replays §3, §4 and §6 pin their numbers over, which is why those numbers are unchanged — asserted rather than assumed, because otherwise they would stop meaning what their comments say and nothing would notice. ⚠️ **§11's frozen grid is the exception, and an earlier version of this sentence had it wrong by lumping the two together**: the veto fires **33 times on 15 of those 150 plants**, and §11's golden 16 crossings survive despite that rather than because the veto never arrives. Both counts are pinned (`EXPECTED_FROZEN_GRID_VETOES`), because "16 crossings" means something different if the veto stops reaching that grid.

⚠️ Buying "never crosses the cliff" **costs time on the stops that would have got away with it**. DC3 arrived at 42 °C and never reached 55; the controller still throttles it and pays a few minutes. That is the trade, it is bounded, and the check asserts the bound rather than pretending it is zero.
