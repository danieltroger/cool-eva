import { spawn } from "child_process";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

// `npm test` runs the self-checks without hardware, in order. Bundle shell fixtures
// also need POSIX sh, jq and tar/zstd; systemd recovery has a separate disposable CI job.
//
// A runner, not a framework: the checks predate it and are top-level
// scripts that report failure with `process.exit(1)`, so each gets its OWN PROCESS.
// Imported into one, the first failure would take the runner down and leave every later
// check unreported — the opposite of what a red build should tell you.
//
// ⚠️ Only checks that pass or fail on their own, with no bike and no local-only files,
// belong here. The rest of scripts/ is left out on purpose, and two exclusions matter
// more than the others. scripts/read-freeze-frame.ts TALKS TO THE BIKE — the only thing
// in the repo that opens a socket outside the service, so it must never appear in CHECKS.
// And scripts/check-phone-width.ts needs a BROWSER, which is a second runtime in front of
// a suite whose claim is that it runs anywhere; it is not skipped but moved, to
// `npm run check:phone-width` and its own CI job. Which others are out, and why each:
// docs/diagnostics-and-checks.md §11.2.
//
// ⚠️ Nothing below opens a CAN socket, and CHECK_TIMEOUT_MS is the guard against that
// quietly changing: a check that DID reach for hardware would mostly not fail — it
// would sit waiting on a bus that is not there — so a check that stops producing a
// verdict is counted as one that failed.
//
// Why there is no test framework here: docs/diagnostics-and-checks.md §11.1.

/**
 * Per-check wall-clock limit. The whole suite runs in about 25 s today, much of which is
 * check-fan-curve.ts sitting still: it replays a 1500 ms kick-start and two
 * signal-staleness windows in real time, on about a tenth of a second of CPU. So this is
 * not a performance budget — it is only here to turn a hang into a red build instead of
 * an Actions job that runs until the six-hour ceiling.
 */
const CHECK_TIMEOUT_MS = 120_000;

interface SelfCheck {
  /** Path from the repo root — the same thing you would type to run it by hand. */
  script: string;
  /**
   * Fixed flags this script needs to be a check at all. Not argument forwarding — see
   * runCheck() for why the runner's own argv never reaches a script — but part of the
   * entry, so what runs here is what the `covers` line claims and cannot drift with
   * however the suite happens to be invoked.
   *
   * generate-grafana-dtc.ts is why this exists: with no flag it REWRITES the dashboard
   * and exits 0, which under `npm test` would be a check that silently edits a tracked
   * file and never fails. `--check` is what makes it report instead of act.
   */
  args?: string[];
  /** What it covers. Printed as a header, so a red log names what went rather than a path. */
  covers: string;
}

/** In script-name order; they are independent, so nothing depends on which runs first. */
const CHECKS: SelfCheck[] = [
  {
    script: "scripts/check-simulator.ts",
    covers:
      "real-server recorded replay timing/filter/Mode-01, route-shaped mutation refusals, native/process/Node-state I/O isolation with positive controls, fresh child PIDs, stable scratch contents/instance, port reuse and exited lock holders",
  },
  {
    script: "scripts/check-a8-block.ts",
    covers:
      "the 25 bank-1 parameters A8's own firmware table serves that params.ecf does not describe (#219): their " +
      "widths against literals, that they stay OUT of all 29 name tables and out of the 269 write targets — which " +
      "check-vcu-params.ts cannot catch, since it derives the write-target count from the table itself — that the " +
      "lookup is keyed on the micro and the bank so A9 or bank 2 at the same index gets none of this provenance, " +
      "that a reply is checked against the claimed width while the typed value stays withheld because the sign is " +
      "unknown, that the width survives a re-table and is dropped for a micro naming a table nothing carries, that " +
      "the block never reaches vcu_backup.csv, the 2026-09-14 probes replayed out of the truncated evidence file, " +
      "and a whole sweep against the simulated micros: the poller parked for those 25 rows and none of the other " +
      "277, a refused park ending the block after one attempt with nothing on the wire, and a gate that closes " +
      "while the poller parks stopping the read",
  },
  {
    script: "scripts/check-all-view-tiles.ts",
    covers:
      "which tile each signal gets on the dashboard's ALL page: that every key public/lib/latched.js names is a real " +
      "signal, is not already in the buttons group, carries no deadband and is gated to 0…1 by bounds.js, that the " +
      "two momentary signals outside that group (`horn` and `ignition_button`) and every member of the group do get " +
      "the latched tile — a raw 1/0 readout of a 30 ms press cannot be watched at all — and that the beam lamps, the " +
      'vehicle states and the brake-pressure measurement do NOT, since that tile says "PRESSED" and "3 presses"',
  },
  {
    script: "scripts/check-arming.ts",
    covers:
      "the two-tap arm/dwell in front of every control that writes to the bike — public/lib/arming.js, which had no " +
      "coverage at all until 2026-08-30 and is the whole of what stands between a double-tap and a write to a " +
      "calibration EEPROM. On a clock the check hands in: that one tap arms and cannot also fire, that a second at " +
      "399 ms is refused and one at exactly 400 ms is not, that a refused tap is IGNORED rather than disarming — " +
      "the distinction the caption depends on — that arming a second control re-stamps rather than inheriting a " +
      "dwell that elapsed ten seconds ago, that a clock which jumped backwards hands out no dwell, and that a held " +
      "Enter is cancelled while a held ArrowDown is not. Then the parts no single module holds: that the charge " +
      "tab's two now CO-VISIBLE controls do not share a key, that a status refresh landing under an armed button " +
      "disarms it (run for real against a stubbed fetch), and that re-opening the menu sheet disarms — the only " +
      "disarm the two Pi actions have, since neither fetches a status to land under one. Then: that all eleven " +
      "firing sites still test their own key, then " +
      "the dwell, then clear, then act — in that order, with the refused branch doing nothing but return — and " +
      "that no module outside arming.js ever sets `armed` to a non-empty key, which is what makes the dwell " +
      "unskippable. Plus the production defaults nothing else exercises: the same gate on the real performance.now()",
  },
  {
    script: "scripts/check-attitude.ts",
    covers:
      "the attitude pair on 0x102 b4-7, which had no assertion anywhere in this suite until the bike fell onto " +
      "its right side on 2026-09-13: that six fixtures still decode to the degrees they were logged as — four " +
      "of them frames captured off the bike's own bus, two only counts from the ride log and labelled as such, " +
      "since a fixture the decoder itself produced is circular against a wrong scale but still guards the " +
      "LAYOUT (offsets, endianness, axis order, ÷10); that decodeFrame still ROUTES 0x102 b4-7 to that decoder " +
      "rather than only the decoder working when called directly; that the " +
      "±1800 band is inclusive at the limit and drops counts past it on BOTH signs, since a bare `>` would " +
      "let −180.1° through; that one bad axis never mutes the other; that the warning needs five " +
      "CONSECUTIVE frames, is rationed to one per axis per process, restarts after a good frame, and comes back " +
      "after resetAttitudeDecoder(); that bounds.js gates both keys to exactly attitude.ts's own MAX_DECIDEGREES " +
      "÷ 10, asked of bounds.js rather than copied, and that gps_course_deg is gated at all — 3 of " +
      "105 118 archived rows read past 360°, two of them on 2026-08-08; and lie_down_detected (0x102 b3 bit 5), " +
      "CONFIRMED against the Pi's own capture of the fall — one transition in 60 s, 0.669 s after the roll peak " +
      "and 0.551 s before the VCU cut the drive, and still clear AT that peak, so it is not a threshold on the " +
      "angle. ⚠ The guard is EXERCISED today by check-derived-signals.ts, whose byte " +
      "sweep makes both warnings print on every run — it was never ASSERTED, which is the gap this closes",
  },
  {
    script: "scripts/check-bike-limits.ts",
    covers: "the bike's uncapped two-temperature allowance and measured highest-cell voltage taper",
  },
  {
    script: "scripts/check-ble-browser.ts",
    covers:
      "real hosted restore with a stalled connect, the actual Connect action repicking the same device, authenticated telemetry and automatic same-page recovery",
  },
  {
    script: "scripts/check-ble-client.ts",
    covers:
      "the actual browser/server link: keys, HELLO replay, advisory/restart recovery, fresh chains, authenticated downloads, request inactivity without POST replay, and remembered-device restoration with a 15 s cutoff",
  },
  {
    script: "scripts/check-ble-gatt.ts",
    covers:
      "actual D-Bus watcher and advertisement exports behind a fake bus: trusted device/removal/adapter/daemon signals, registration recovery, bounded read-only owner liveness and no advertised name",
  },
  {
    script: "scripts/check-ble-hardening.ts",
    covers:
      "stateless pre-auth framing, no refusal backlog, proof-before-owner-read, per-device ownership/MTU, zero-payload storage guard, stale handshake commits, independent admission/output/seal budgets and suppression accounting",
  },
  {
    script: "scripts/check-ble-retry-policy.ts",
    covers:
      "what the service does while the Pi's Bluetooth adapter is wedged (#299), which on 2026-09-15..19 was 27 % " +
      "of the wall clock and 14.9 % of every journal line: that the backoff still climbs 5 \u2192 10 \u2192 20 " +
      "\u2192 30 s, that an 11 h 42 min episode prints at most one line a minute AND that the suppressed failures " +
      "survive as counts summing back to the total, that a changed message flushes the old count and prints at " +
      "once, that the power-cycle fires only on the busy reply and never on the three other failures that reach " +
      "the same catch, that its cooldown governs FAILED remedies only \u2014 a connect clears it, since a " +
      "bounce a connect followed did not need retrying, which is what that floor is for \u2014 " +
      "that stop() emits the final partial window, and that the journal probe never throws, since its error would " +
      "replace the busy reply the whole gate is keyed on. Plus the one thing a synthetic clock cannot see: that " +
      "client.ts passes monotonicNow() and not Date.now()",
  },
  {
    script: "scripts/check-ble-server.ts",
    covers:
      "the real BLE server with a stand-in radio and loopback: generated-key startup, immediate recovery after a wrong proof, unchanged HTTP header/body gates, whole paced downloads, replay rejection, telemetry coalescing and unsubscribe cleanup",
  },
  {
    script: "scripts/check-ble-wire.ts",
    covers:
      "the BLE wire format shared by the dashboard and the Pi (public/lib/ble-wire.js): frames round-trip at MTUs " +
      "20, 182, 244 and 512 across every boundary length, a message cut short is reported and the next survives, " +
      "an oversized message is refused, messages keep kind, header and body, the HELLO proof and session key " +
      "agree only on the same secret and nonces, a sealed envelope refuses the wrong key, direction, counter or " +
      "one flipped bit, and compression still shrinks a telemetry snapshot",
  },
  {
    script: "scripts/check-bms-freshness.ts",
    covers:
      "registry-generated LMU hold classes, real decoded arrivals through unchanged heartbeat snapshots, bounded per-class ages and carrier liveness, current 0x203 summaries and provisional colour eligibility",
  },
  {
    script: "scripts/check-brake-lane.ts",
    covers:
      "the ride-summary dashboard's Brake lane, run out of the dashboard JSON against a database built by the real " +
      "src/db.ts writer, over three windows: that the retired `brake` rows still feed it up to the day " +
      "front_brake/rear_brake started, that the eleven-day overlap where both exist is read once rather than twice, " +
      "that a release under a still-held second circuit stays yes — the carry-forward the OR needs, since both " +
      "halves are log-on-change — that the lane comes back down at all, which the obvious running-MAX spelling " +
      "never does, that a window OPENING MID-APPLICATION opens at yes rather than drawing `no` over a squeezed " +
      "lever, that a half nobody ever logged does not read as a held brake, and that every signal key the query " +
      "names still exists",
  },
  {
    script: "scripts/check-bundle-admission.ts",
    covers:
      "bundle queueing through the shared settings revision and bus restart reservation, busy/motion/Bluetooth handover refusal, duplicate admission and cleanup without a second app restart",
  },
  {
    script: "scripts/check-bundle-boundaries.ts",
    covers:
      "valid-checksum archive link/traversal refusals and configured data paths blocking release cleanup before any data deletion",
  },
  {
    script: "scripts/check-bundle-install.ts",
    covers:
      "cross-shell SSH command, hidden public-only input, charging-gated OS upgrades, network keyfile escaping and release publication guards; pinned-image installation runs separately under QEMU",
  },
  {
    script: "scripts/check-bundle-recovery.ts",
    covers:
      "shell updater interrupted trials, explicit rollback targets, restart causes, late settings compatibility, repeat recovery and locally edited releases; real systemd behavior has its own Linux CI lane",
  },
  {
    script: "scripts/check-bundle-runtime.ts",
    covers:
      "release metadata, service-owned migration health, CSRF guards, fixed updater unit, OS drift text and dashboard polling through a release restart",
  },
  {
    script: "scripts/check-bundle-stop.ts",
    covers:
      "stop-time localhost shared reservation; movement, busy bus, stale revision and Bluetooth-key refusal leave the app running; verified download reuse and reservation held through SIGTERM",
  },
  {
    script: "scripts/check-bundle-update.ts",
    covers:
      "bundle download and checksum gate, promotion, failed trial, next update, edit archive, migration gate and helper replacement without Git or npm; commands are fixture adapters and the archive is real",
  },
  {
    script: "scripts/check-button-decode.ts",
    covers:
      "the handlebar-button bits on 0x102 b0 and 0x400 b2, the day/night flag on 0x400 b5 and the fast-charge contactor monitor on 0x102 b3, against frames captured 2026-08-04, plus the RX filter, short frames, and the registry and bounds entries a button needs to reach the dashboard",
  },
  {
    script: "scripts/check-can-adapter-rebind.ts",
    covers:
      "recovering a USB2CAN the kernel gave up on at boot (usb_8dev_probe never retries a firmware-version " +
      "timeout): that a missing can0 with the dongle unbound and the driver live re-binds exactly the unbound " +
      "interfaces, that a probe still in flight inside module init waits even though can0 and the driver link " +
      "already exist, that a driver not loaded yet waits, that no dongle or a wrong CAN_IFACE gives up at once " +
      "instead of delaying the dashboard, how sysfs interface names map to their USB device, and that " +
      "bringUpCan() runs the check before it reads the link",
  },
  {
    script: "scripts/check-can-bringup.ts",
    covers:
      "when the service may leave can0 alone at startup and when it must bounce it: that a link already UP at " +
      "500000 with restart-ms 100 and the wanted listen-only mode is skipped, that a wrong bitrate, a wrong " +
      "restart-ms, either listen-only polarity, BUS-OFF, STOPPED and SLEEPING all still bounce, that a running " +
      "controller in ERROR-WARNING or ERROR-PASSIVE is skipped (a parked bike reaches those, and a bounce fixes " +
      "neither), that output this repo cannot parse is never mistaken for a healthy link, and that the ip argv " +
      "and the skip's expectations come from the same two constants",
  },
  {
    script: "scripts/check-can-capture.ts",
    covers:
      "the raw-CAN-capture unit and shell script, which ran untracked on one SD card until 2026-09 and produce " +
      "every .log this project's decode findings rest on: that candump keeps -D (without it a cool-eva restart " +
      "ends the capture and opens a new file, which is issue #160), that its stderr stays folded into the file " +
      "because -D removes the file boundary that used to mark a gap, that the output still goes to $OUTPUT under " +
      "a directory that is not tmpfs, that the name still derives from boot_id, that the wait for can0 still " +
      "precedes the exec, that the unit runs the tracked script through /bin/sh, that no StartLimit* key sits in " +
      "[Service] where systemd ignores it, and that the script parses as POSIX sh",
  },
  {
    script: "scripts/check-can-decoders.ts",
    covers:
      "the broadcast frame decoders against frames captured 2026-08-02, plus three properties of the decoder set as a whole: that every id which decodes is in the kernel RX filter, that every emitted key is declared in the registry, and that no 1/0 flag carries a deadband big enough to swallow its own transitions",
  },
  {
    script: "scripts/check-cruise-decode.ts",
    covers:
      "248 captured cruise acknowledgements: 43 set events against the independent speed channel and 205 one-km/h steps against their requests; rejected opcodes, malformed replies, RX routing, event metadata and set-speed bounds",
  },
  {
    script: "scripts/check-can-receive.ts",
    covers:
      "the shared live RX dispatch: read/write consumption order, OBD fallback, kernel arrival stamps, ELOCK replies, both hub-mirror and broadcast decoding on 0x410, GPS clock delivery through a no-I/O spy, traffic qualification and the exact live filter list",
  },
  {
    script: "scripts/check-can-transmit.ts",
    covers:
      "the main channel is nonblocking, native sends accept only 16 bytes, refused commands fail, polling stays paced with bounded logs, DTC flow-control retries remain capped, partial KWP transfers abandon and sessions release their pending state",
  },
  {
    script: "scripts/check-capture-behaviour.ts",
    covers:
      "what capture.sh DOES, by running it under stubbed ip/candump/df/split/sleep in a temp directory — the " +
      "orderings scripts/check-can-capture.ts can only approximate by reading it: that a healthy run writes one " +
      "readable .log.gz through 64 kB members with candump's stderr folded in, that the disk floor refuses below " +
      "10 GiB, passes exactly ON 10 GiB and fails CLOSED on a df that prints nothing, that candump's exit code " +
      "reaches systemd unchanged on whatever /bin/sh the runner has (CI's dash has no pipefail, which is how the " +
      "first version of this was caught exiting 0 on a dead candump), that a status file holding a non-number is " +
      "loud, and that a missing binary leaves NO empty capture behind",
  },
  {
    script: "scripts/check-capture-pruner.ts",
    covers:
      "the fixed non-interactive capture deletion helper: no arguments, capture-only basenames, " +
      "current-boot and symlink refusal, protected root-owned directories, exact sudoers rule " +
      "and the SSH client's legacy/new-layout selection",
  },
  {
    script: "scripts/check-capture-reader.ts",
    covers:
      "the one reader that opens a compressed capture: that the concatenated 64 kB gzip members capture.sh now " +
      "writes read back as one stream — asserted against fixtures produced by the REAL split|gzip pipeline on the " +
      "Pi, not hand-built with zlib — that a capture cut by a power cut yields its whole prefix with one warning " +
      "and no throw, NUL-tailed (the ext4 delalloc signature) or cleanly, that an uncompressed .log still reads, " +
      "and that a missing or unreadable file still THROWS rather than passing for an empty capture",
  },
  {
    script: "scripts/check-charge-ack.ts",
    covers:
      "whether the Pi can tell that a charge-current command took, against the 2026-09-07 session where three " +
      "commands provably moved nothing and two provably worked: that all seven adjudicate as their known outcomes, " +
      "that the real trace still supplies at least two true negatives and one true positive and that no verdict " +
      "comes from an empty window, that five constructed shapes cover what that day did not produce, that the naive " +
      "first-crossing test really would have scored two of the failures as successes (which is why the envelope " +
      "exists), that the settle grace changes no verdict, that a binding command still reads waiting halfway " +
      "through its window, that the ride-log codes are distinct, and that nothing in the adjudicator reads pack_a",
  },
  {
    script: "scripts/check-charge-archive.ts",
    covers:
      "the same controller against every archived DC-session shape, translated to the configured target for " +
      "boundary coverage: a return from that band is not permission to raise — 31 of 50 historical crossings " +
      "returned 55 -> 54 inside a minute with ~50 A still flowing, which is the hottest cell's saw-tooth " +
      "and is how a train of crossings forms — asserted as a fixture and as a pinned count over 18 sessions x 60 " +
      "tick phases; and, on a two-node plant MEASURED from the same archive and run at both ends of its fitted " +
      "constants, that the controller crosses its configured cliff on no session more often than doing nothing and forms no " +
      "train; that the cost in delivered charge is bounded on the unshifted archive model, " +
      "and the bound is what stops that cost growing unnoticed — and that every session which stayed four degrees " +
      "below the setpoint was left entirely alone",
  },
  {
    script: "scripts/check-charge-attempt.ts",
    covers:
      "real HTTP charge-current attempt metadata distinguishes zero-frame refusals from partial or failed transmission without changing command guards",
  },
  {
    script: "scripts/check-charge-auto-live.ts",
    covers:
      "whether the charge tab's automatic-current tile says what the Pi is doing WHILE it does it, driving the " +
      "real view against the real store with no browser: that the commanded current moving while the reason " +
      "stands still updates the sentence — which is issue #200, the freeze #193's rule made reachable by sitting " +
      "in one reason for many ticks — that the reason moving alone still does, that five heartbeats repeating the " +
      "same values cost zero fetches so the tile is not a 0.2 Hz poll of an HTTP endpoint, that neither an AC " +
      "session nor a phone with writes switched off fetches anything, that the amps on screen are the endpoint's " +
      "and never `charge_auto_target_a` (which outlives the session that produced it), that a move landing while " +
      "the write gate is momentarily shut is not consumed and thrown away, and that a re-plug inside one 60 s " +
      'controller tick never leaves the previous session\'s "Commanding x A" on screen',
  },
  {
    script: "scripts/check-charge-minimum.ts",
    covers:
      "modified-bike minimum over recorded charges, gated inputs, fuse seed and floor, no rise in fault, 1 A floor, manual-write cadence, immediate dial decisions and per-charge off",
  },
  {
    script: "scripts/check-charge-auto.ts",
    covers:
      "the automatic DC charge-current controller: that all nine fail-safe branches hold and NONE of them " +
      "commands a current, so an unknown always leaves the bike charging as it does today; that the rate estimator " +
      "bounds a flat pack rather than calling it unknown (the case that would ratchet a stable charge to the floor " +
      "because it is stable), reads unknown on too little history, recovers a known slope and is not driven by the " +
      "1-3 min hottest-cell saw-tooth; that across the three real stops of 2026-09-07 under four different coolings " +
      "the controller never peaks above the do-nothing baseline and never causes a crossing, at a bounded time cost; " +
      "that DC2 finishes at least five minutes sooner and under the cliff, which neither a controller stuck at the " +
      "ceiling nor one stuck at the floor can do — without which the whole check passes on a controller that does " +
      "nothing; that the floor stays above the measured break-even where capping becomes slower than not acting; " +
      "and that no branch is dead, the constants stay coupled, and the dashboard's hand-copied reason wording has " +
      "not drifted from the enum",
  },
  {
    script: "scripts/check-charge-command.ts",
    covers:
      "the charge-current transmitter against the dash's OWN frames, captured off the bus during a real DC fast " +
      "charge on 2026-09-07: that buildChargeCurrentCommand reproduces all twelve dial changes byte for byte with " +
      "the 0x120 commit twin first, that it never again produces the 0x121-only frame the bike really sent that " +
      "day and that moved no current, that both decoders read the captured commands back, that the opcode gate " +
      "emits nothing for the real non-command frames sharing the id, and that the transmit spacing sits inside the " +
      "dash's own measured 4.2-10.1 ms",
  },
  {
    script: "scripts/check-fault-records.ts",
    covers:
      "captured freeze-frame bytes through the durable store and HTTP endpoint to complete code-specific values, units and cycle age; symptom identity, bounds, missing fields, failed fetches and one home per code",
  },
  {
    script: "scripts/check-cell-map.ts",
    covers:
      "nine physical modules across eleven LMUs, exact dashed boundaries, stable series selection, missing sensors, bounded faults, old-sample ages and neutral reference-less colour",
  },
  {
    script: "scripts/check-charge-curve.ts",
    covers:
      "exact observed charge-current interpolation/cap, both reported extremes, adaptive/fallback framing, truthful command replies and shared status priority",
  },
  {
    script: "scripts/check-charge-display.ts",
    covers:
      "fresh signed Charge direction, small incoming/outgoing power, neutral zero, invalid/unavailable readings and held onDemand values",
  },
  {
    script: "scripts/check-charge-eta.ts",
    covers:
      "the Charge tab's ETA: that it prices an SOC point at the 199 Wh the pack actually ABSORBS — measured by " +
      "integrating pack_kw, not the 160 Wh that residual_energy_wh implies, because that field is discharge-side " +
      "and makes the answer 18 % optimistic — and divides by measured power, so one point at 199 W takes exactly " +
      "an hour; that it says nothing at all when there is no SOC, no target, the target is already passed, or " +
      "pack_kw is below the 0.1 kW floor, which is ONE rule for not-charging, a stalled charge and a discharging " +
      "pack and is a floor rather than a zero test because 0.02 kW returns a forty-day ETA; ⚠️ that the boundary " +
      "between a point estimate and a 'not before' lower bound sits at target 100 and NOWHERE ELSE — measured " +
      "predicted/actual is 0.95 AC at target 88 and 0.92 at 99 but 0.78 at 100, so a boundary at 88 would refuse " +
      "a real time for exactly the range the charge limit sets; and that the power median cannot be moved by one " +
      "spike and falls back to the newest reading when the window is thin, which on AC it legitimately often is",
  },
  {
    script: "scripts/check-charge-failure.ts",
    covers: "visible Charge read/refusal reasons and uncertain delivery after a lost write response",
  },
  {
    script: "scripts/check-charge-page.ts",
    covers:
      "single Charge route, legacy detail aliases, live input defaults, draft preservation, no-op suppression and bounded whole-number requests",
  },
  {
    script: "scripts/check-charge-mode.ts",
    covers:
      "the dashboard's one charge rule, driven by real frames through the real decoders: that a parked bike and a " +
      "ridden one are not a charge however the AC charger's frames are behaving, that an AC session reads AC, that " +
      "a DC session reads DC even though the BMS reports Idle for the whole of one and survives the late heartbeat " +
      "a steady boolean's freshness depends on, that the same Idle at the tail of an AC session is not mistaken " +
      "for a fast charge, and that no answer ever names DC without the contactor bit under it — plus that every " +
      "signal the rule consults is still a registered stream signal, since a renamed one would leave it answering " +
      "'not charging' for ever in silence",
  },
  {
    script: "scripts/check-charge-soc-limit-runner.ts",
    covers:
      "the SOC charge-limit ACTIONS against a stand-in bike — the round trip the pure check cannot reach. " +
      "⚠️ Its §2 is the one that matters: the read-back's monotonic mark is taken immediately before the READ " +
      "transmit, never before the write, because the bike answers a write with a 0x121 of its own a few " +
      "milliseconds later and a mark taken earlier is satisfied by that answer — a read-back that cannot " +
      "fail. The stand-in answers the write synchronously inside send(), earlier than any real bus could, so " +
      "a mark in the wrong place fails with certainty rather than under load. Also: a matching reply reads " +
      "`written`, a different one `read-back-mismatch`, and NO reply reads `unverified` rather than claiming " +
      "nothing changed — the write went out and only the read went unanswered; both actions are protected by the bike-state " +
      "gate rather than by a private liveness read this module used to carry; and the dashboard's own percentage ceiling equals " +
      "the Pi's, which no build step can enforce across a .js/.ts boundary",
  },
  {
    script: "scripts/check-charge-limits.ts",
    covers:
      "battery-model references, plating and heat monotonicity, the named minimum and recorded-current thermal replay",
  },
  {
    script: "scripts/check-charge-forecast.ts",
    covers: "charge forecast reference starts, step refinement, taper-knee and bike-SOC endpoints, and target minutes",
  },
  {
    script: "scripts/check-charge-soc-limit.ts",
    covers:
      "the SOC charge-limit command and decoder against frames the BIKE put on the bus: that the builder " +
      "reproduces all three of the dash's own menu confirms byte for byte (40 % on 2026-08-02, 0 and 80 % on " +
      "2026-09-19) and the 90 % written on-bike that evening; that it emits ONE frame on 0x120 and never the " +
      "0x121 half, which is the bike's own answer and spoofing it moves the dash display without committing " +
      "anything; that the write carries bit 7 SET and the read bit 7 CLEAR with b2 = 0, the direction bit being " +
      "the difference between a read-back and silently writing 'no limit'; that the decoder reads every captured " +
      "and live replies back, 0 included since 0 is a legal value here; that neither it nor the charge-current " +
      "decoder reads the other's opcodes on the shared id; and that the endpoint's confirmation carries the " +
      "percentage, with 0 needing a word of its own",
  },
  {
    script: "scripts/check-charge-soc-policy.ts",
    covers:
      "SOC-only drive/motion exemption through the real HTTP runner, paired unsafe parameter/reset refusals, and unchanged permission, active CAN, JSON/header, lease and value-bound confirmation gates",
  },
  {
    script: "scripts/check-charge-write-polling.ts",
    covers:
      "what wakes the charge tab, and how often (#207). The charge view's derive read charge_cmd_ack " +
      "with no value guard, and ws.ts heartbeats a FULL snapshot every 5 s, so the phone re-fetched " +
      "/vcu-write at 0.2 Hz for a whole charge — a payload that re-read the parameter sweep and the entire " +
      "append-only audit journal per request, on the event loop serving the 10 Hz WebSocket and the CAN RX " +
      "handler. Against the real store and the real view with a counted fetch and both clocks stubbed: that " +
      "five heartbeats changing nothing now cost NOTHING; that a settle whose verdict REPEATS still wakes it, " +
      "and one the page never commanded does too — the automatic controller steps 32→30→28 A settling `took` " +
      "each time, and record() logs on change, so a guard on the verdict would freeze the first command's " +
      "sentence on screen for the rest of the charge; that the counter's 255→0 wrap is an edge like any other; " +
      "and that a status fetch failing at session start is RETRIED rather than leaving the write controls " +
      "hidden for the session, once per heartbeat rather than once per message on a derive that runs at 10 Hz. " +
      "\u26a0 Plus the two invariants those rest on, which are otherwise assertions that cannot fail: that " +
      "charge_cmd_ack_seq is a REGISTERED signal (signalState() invents a state for any string, so every " +
      "page-side assertion here stays green with the registry entry deleted), and that two settles carrying " +
      "an identical verdict really do push two sequence numbers through onChange — the deadband, not the " +
      "counter, being what a later change could swallow",
  },
  {
    script: "scripts/check-charge-write-visibility.ts",
    covers:
      "why the charge tab's write controls used to flicker: that the browser's staleness window for " +
      "charge_manager_state stays above ws.ts's heartbeat, since a signal that never changes is refreshed only by " +
      "that heartbeat and any window at or below it unmounts the whole set-current tile on a late timer; that " +
      "neither charge view reaches serverTime through liveChargeType or isStale, which would replace its DOM node " +
      "on every message; that visibility does not ride on the /vcu-write payload's identity; and that both arm " +
      "paths still raise busy around the pre-arm refresh, which is the double-tap guard (#107)",
  },
  {
    script: "scripts/check-clear-dtcs.ts",
    covers:
      'OBD Mode 04 and the read-back that is the only thing separating "the bike said 44" from "the bike erased ' +
      'its fault memory": that the OBD poller is parked BEFORE any frame goes out and released on every path out ' +
      "including a refusal and a silence, that a poller which will not park sends nothing at all, that PID 01 and " +
      "PID 31 are read on both sides of the frame and the stored list and freeze frame after it, that a positive " +
      "44 with PID 31 unmoved is reported as ERASED NOTHING rather than as success (the 2026-08-08 and 2026-09-11 " +
      "shape), that a counter which could not be read becomes null rather than zero, that the fresh list reaches " +
      "the snapshot /stored-dtcs serves so the pre-clear list cannot be shown after the button, that a bike going " +
      "unsafe during the read-back no longer makes the gate watchdog announce an abort it did not perform, and " +
      "which gate states do and do not raise the cable caution",
  },
  {
    script: "scripts/check-cluster-frames.ts",
    covers:
      "the two frames the instrument cluster puts on this bus that we decode — 0x412's range estimate and 0x410's " +
      "type-3 drive triple — replayed from real captures of 2026-08-02, 2026-08-09, 2026-09-13 and 2026-09-15: the " +
      "little-endian byte order of all four fields (each has a fixture whose two bytes differ, so a big-endian mutant " +
      "cannot pass), the signed torque against a captured regen frame asserted on a literal rather than recomputed, " +
      "the TYPE byte tested against the real seed frame (whose sub-index is also 0xFF, so only byte 0 can reject it) " +
      "and the length guard against a truncated type-3 frame, that 0x412 reaches STREAM_IDS, that BOTH readers " +
      "survive on 0x410 — the GPS one included — and that the BLE and CAN decoders of the shared type-3 unpacking " +
      "still agree on one frame, which is the only place in this suite any BLE path is exercised at all; that all four " +
      "new signals are in the registry at all, which the generator's ratchet cannot see because it iterates SIGNALS " +
      "rather than decoder output; and the dashboard's plausibility gate on the two that declare bounds — " +
      "range_can_km and dash_speed_kmh — the highest value ever measured inside each, an absurd one rejected, and " +
      "dash_speed_kmh bounded no tighter than the speed_can_kmh it reads HIGHER than, by READING that sibling's " +
      "ceiling rather than restating it",
  },
  {
    script: "scripts/check-connection.ts",
    covers:
      "when the dashboard has a WebSocket open and what it does when it should not: that hiding the page closes the " +
      "socket and unhiding opens exactly one new one, that the messages queued while it was hidden are refused " +
      "rather than replayed as live telemetry, that lock/unlock/lock/unlock never costs more than one socket at a " +
      "time however the abandoned ones' events arrive afterwards, that a socket which stops carrying data is torn " +
      "down and replaced with NO close event ever delivered — but not one second before 12 s, so a parked bike " +
      "cannot churn sockets — that the 2 s backoff still gates every retry and none is queued while hidden, that " +
      "isStale() calls every reading stale while the link is not live so nothing frozen is shown at full " +
      "brightness — while the view rules hold their edges across the same gap, so a dropout during a DC charge " +
      "cannot throw the rider off the Charge tab and back — and that the Pi skips a client past the backlog cap " +
      "and hangs up on one still past it a heartbeat later, with the cap still holding several full snapshots — " +
      "and, against real servers on loopback ports, that neither an oversized frame nor a malformed one can end " +
      "the process — which is what a missing `error` listener turns a rejected frame into — while a bind that " +
      "FAILS still does end it, rather than leaving a live process with nothing listening for systemd to call healthy",
  },
  {
    script: "scripts/check-coolant-heat.ts",
    covers:
      "the watts the coolant loop is carrying away — ṁ·cp·ΔT, one multiplication, which is why nothing checked it " +
      "for a year and why nothing in scripts/ imported derive.js at all until this file. #187 put the number on " +
      "the riding screen beside the Charge tab's, so one constant decides what two screens say and every way it " +
      "can be wrong is a plausible-looking number: the multiplier is asserted against the arithmetic written out " +
      "by hand — the Bosch PAD's rated 850 L/h, glycol's 3800 J/(kg·K) and 1.05 kg/L — and against water's " +
      "figures, which are the substitution a reader would never catch on screen. Then the function driven through " +
      "the REAL store and apply(), because coolantDelta() reads through valueOf() rather than a passed-in reader: " +
      "the worked 0.07 °C → 65.95 W, the riding fixture's 4.70 °C → 4428 W so the screenshot's number is the " +
      "checked one, a reversed ΔT keeping its sign since dropping it would report a loop working hardest when it " +
      "has stopped, an unfitted probe answering null rather than 0 W, and the failed-PT100 −242 °C leaving the last " +
      "good reading standing instead of reaching a multiplier that would turn it " +
      "into −259 kW of cooling. Every comparison carries a tolerance, since the delta of a 0.07 step is " +
      "0.07000000000000028",
  },
  {
    script: "scripts/check-derived-signals.ts",
    covers:
      "that no broadcast decoder emits a flag computed from other flags on the same frame — the rule `brake` = " +
      "front_brake | rear_brake broke from June until 2026-08-30. Every stream id is decoded over every value of " +
      "every byte at every DLC, against both a 0x00 and a 0xFF background, plus 2000 seeded random frames, and each " +
      "moving 0/1 signal is tested against every identity, inverse, OR and AND of the others on its frame. The " +
      "payload count, the number of flags that moved and the number of combinations tried each have to clear a " +
      "floor, so a sweep that reaches nothing fails instead of reporting zero hits out of zero tries",
  },
  {
    script: "scripts/check-endpoint-headers.ts",
    covers:
      "the X-Cool-Eva header in front of the menu sheet's two Pi-maintenance actions, which had no guard at all " +
      "until #150: that /update and /can-restart each refuse a POST carrying no header, the wrong value, an empty " +
      "one, a DUPLICATED one (Node joins it to `update, update`, and the comparison is exact so it fails closed) " +
      "or the OTHER endpoint's value — the neighbour on the same sheet being the likeliest wrong constant — and " +
      "that one carrying the right header gets past the guard, so the door is shown to refuse some requests rather " +
      "than all of them. Both ends are pinned to the same literal and the page's half is read from INSIDE each " +
      "perform\u2026() body, because two literals in one file leave a SWAP green while every POST the dashboard " +
      "makes answers 403. Plus every exported \u2026_HEADER_VALUE in src/http/, discovered rather than listed, " +
      "asserted distinct over a found-them-at-all floor. \u26a0 A CSRF barrier and NOT authentication: it stops " +
      "the cross-origin form and cross-origin fetch, and stops nobody with a curl and the wifi password. \u26a0 " +
      "/update never gets a real server (it arms `sudo systemctl restart cool-eva` on `finish`) and /can-restart " +
      "gets one aimed at an interface no machine has, so `ip link` runs against nothing and can0 is never touched",
  },
  {
    script: "scripts/check-cooling-feedback.ts",
    covers: "inline fan feedback on Cooling, suppressed-event memory and later announcements on other screens",
  },
  {
    script: "scripts/check-fan-banner.ts",
    covers:
      "that the phone's fan banner names the duty the fan was actually ASKED for. `fan_auto_mode` and " +
      "`fan_target_pct` are published by two different files and the banner is worded from BOTH — the mode picks " +
      "the sentence, the duty fills in the number — so they are a pair, and src/can/signals.ts flushes one batch " +
      "per microtask, which makes two records separated by an `await` two WebSocket patches. A mode published " +
      "ahead of its duty therefore arrives beside the duty of the mode BEFORE it: #199, where a hold said " +
      "'Fan: manual 68 %' over a fan at 100 %, and off a cold pack said 'Fan: off' over a fan going to full and " +
      "then raised a second banner when the duty caught up. Driven through the REAL batch sequence — onChange() " +
      "subscribed the way src/ws.ts subscribes, replayed one patch at a time through public/lib/store.js's own " +
      "apply() and public/lib/announce.js's own foldFanAnnouncement(), because sampling latestValue() afterwards " +
      "is exactly what cannot see this: both signals are right a few milliseconds later and it is the ARRIVAL " +
      "ORDER that lies. Every step of the cycle must raise exactly ONE banner and it must name 100 %, 0 % or " +
      "automatic — held against a settled curve duty AND against one still inside its 1500 ms kick-start, which " +
      "are two different bugs and fail separately. Then the property under the wording: the duty reaches the wire " +
      "in the mode's batch or an earlier one, never a later one, and a duty commanded mid-kick is published " +
      "rather than held for the rest of the kick",
  },
  {
    script: "scripts/check-fan-curve.ts",
    covers:
      "the automatic cooling-fan curve, which is pure so that three things nobody can stage in a garage are one " +
      "function call: the riding curve's endpoints and midpoints, the DC rule's flat 100 % asserted at the two " +
      "temperatures the retired ramp answered 65 and 30 at, so a resurrected curve cannot pass, and asserted to " +
      "answer to neither gate nor the hysteresis, the speed gate and BOTH hysteresis pairs asserted at the same input " +
      "in both directions, and the three staleness tiers — live, held for 60 s, then the floor plus a fault, because " +
      "a dead batt_temp_hi reads exactly like a cold pack and this fan has no tacho to contradict it. And that the DC " +
      "rule does NOT swallow that fault: four ways of losing the temperature mid-session each give 100 % AND reason " +
      "2, the code the dashboard paints red, since a rule that named itself there would hide a broken sensor until " +
      "the next ride. Plus the near-misses each signal has: that charge_type's DC value 2 does not select the DC " +
      "rule, that an absent or impossible speed opens the gate rather than holding the fan off over a hot pack, that " +
      "the Pi's own bounds on batt_temp_hi are the dashboard's, that every reason code has both a bound and a " +
      "sentence, and that no slider stop lands in the dead band under the floor. Every threshold is pinned to a " +
      "LITERAL — an assertion phrased in the constant it is checking passes for every value of that constant, which " +
      "is how a stop gate at 110 km/h and a one-hour speed-staleness window were both green here. The last two " +
      "sections drive the real controller through a recording FanPwm — reaching the running-phase duty change at " +
      "the level of what the controller BELIEVES, which check-fan-ordering.ts §4 complements by asserting the " +
      "duty_cycle a simulated sysfs actually received — and then a controller that THROWS, since the loop discards " +
      "each tick's promise and an escaped rejection would end the whole service every two seconds",
  },
  {
    script: "scripts/check-fan-endpoint.ts",
    covers:
      "both ends of the /fan wire: that the X-Cool-Eva header stands in front of every POST — the only thing " +
      "between a cross-origin form on any page the rider's phone opens and a spinning blade, since a custom header " +
      "name is what makes the request non-simple — refusing a missing one, a wrong one, the service-write value, " +
      "and a duplicated one that joins to `fan, fan`, with each refusal shown to have commanded nothing, while a " +
      "GET needs no header because it touches no hardware; every branch of parseFanRequest(), including the " +
      "duty-and-mode-together 400 the endpoint refuses rather than guesses at and the 1e2 / 0x40 notations it does " +
      "accept; and the page's half, public/lib/fan-command-queue.js, driven with a recording sender: that a " +
      "five-move drag reaches the Pi as TWO POSTs with the last value intact, that the first move goes at once " +
      "from a clock of any origin including zero, that a send slower than the interval never overlaps the next " +
      "one, and that one that throws does not wedge the slider for the rest of the session — plus §4, the queue " +
      "run with NO clock and NO timer injected, since the two `??` defaults are what actually ships and " +
      "everything above replaces them",
  },
  {
    script: "scripts/check-fan-fun.ts",
    covers:
      "fun mode — the rider's throttle driving the radiator fan — and above all the gate in front of it, which is " +
      "the one place in this repo where the throttle of a 145 hp motorcycle is wired to something that is not the " +
      "motor. That the gate FAILS CLOSED: a bike in Go is refused, a bike moving at 0.1 km/h is refused, and an " +
      "absent, stale or non-finite `go` or `speed_can_kmh` is refused rather than read as the parked bike it " +
      "resembles — the exact opposite polarity to src/fan/curve.ts's speed gate, where a missing speed OPENS the " +
      "gate, and both are asserted here so the contrast cannot be flattened by someone tidying the two to match. " +
      "That the 500 ms staleness window is the SHIPPED one, waited out for real rather than injected, because two " +
      "earlier PRs added a seam and moved production's default out of coverage. That `go` going true takes the " +
      "throttle off the fan inside 50 ms — a fifth of the watchdog, so deleting the change subscription and " +
      "leaving the poll is caught — that leaving goes to AUTOMATIC rather than to manual holding a wrist's duty, " +
      "and that nothing survives a restart. Then the mapping: 0 % throttle is the 30 % floor and 100 % is the cap, " +
      "as literals; no input anywhere in 0…100 lands below the floor, which is what makes the bridge enables a " +
      "once-on-entry / once-on-exit affair and keeps `pinctrl` out of a throttle sweep; and every one of " +
      "`throttle_pct`'s 1000 raw steps reaches the bridge as a DIFFERENT duty_cycle in nanoseconds, since hearing " +
      "where the resolution runs out is the whole point of the mode and a duty rounded to whole percent would " +
      "throw away fourteen steps in fifteen",
  },
  {
    script: "scripts/check-fan-off-ceiling.ts",
    covers:
      "the fan's *off* step at a creep, and the hand-back when a creep becomes a departure. Daniel silenced the " +
      "fan in a toll queue to hear the booth and again on a hotel forecourt while manoeuvring, and at the old " +
      "3 km/h ceiling both put it straight back to full before he had finished — so *off* is enterable to " +
      "15 km/h now and handed back only once the bike has been ABOVE it continuously for 2 s. The hysteresis is " +
      "a DURATION and not a second speed threshold, because a duration is the only thing that separates a shunt " +
      "forward in a queue from riding away: a blip does not hand back, two blips that SUM past the hold do not " +
      "either (the clock restarts rather than accumulating), and a bus that goes quiet mid-excursion restarts it " +
      "as well — silence proves nothing, which is the same polarity that leaves the fan off through an AC " +
      "charge. ⚠️ The hold outlasts the speed's own freshness window on purpose; invert that and a silent bus " +
      "could complete a hand-back by itself. Then the two sentences: entering says what it will survive and the " +
      "hand-back says the BIKE did it, once, while the SLIDER's own 0 still says a plain 'off' because nothing " +
      "is watching it — and a slider drag through zero takes the fan off the gesture in the batch after the duty " +
      "that woke it — a record() made inside a change listener can never join the batch it was notified about — " +
      "which is what stops the phone promising a ceiling over a duty a thumb chose. Finally " +
      "the safety price, since this moved one: the five ENTER presses recorded at 47-118 km/h still cannot " +
      "reach *off*, and a Pi with no fan driver refuses the mode rather than claiming it",
  },
  {
    script: "scripts/check-fan-ordering.ts",
    covers:
      "the two orderings docs/fan-control.md §3 calls the whole safety property of src/fan/control.ts, driven " +
      "through startFanControl() over a SIMULATED SYSFS rather than a fake FanPwm — so the real openFanPwm() and " +
      "the production `openPwm` default are in the path: that a start from rest writes the duty and enables the " +
      "PWM output BEFORE the IBT-2's enables go HIGH, that a stop and the shutdown path both drop the enables " +
      "BEFORE the output and the duty, and that an enable-drop which FAILS leaves the PWM driving rather than " +
      "zeroing it under a live bridge — in both pin orders, since a failure on the SECOND enable leaves the " +
      "bridge half down and only a failure on the FIRST leaves both HIGH, which is the case where pressing on " +
      "builds the brake out of the error path. The braked state is evaluated after EVERY write and pin change " +
      "instead of being inferred from call indices, which compared first occurrences and passed a sequence that " +
      "entered it and left again (#119). Plus the phase machine past the kick — that the drop-out to the target " +
      "reaches the duty_cycle REGISTER and not merely controller.state(), and that a post-kick duty change is one " +
      "duty write with no enable and no pinctrl — that a stop landing inside a kick-start is queued rather than " +
      "interleaved into a bridge re-raised over a zeroed duty, and that a stop mid-kick disarms the kick timer. " +
      "Nothing here needs a Pi: the fan has no tacho, so every one of these is invisible on the bike",
  },
  {
    script: "scripts/check-fan-pwm-bringup.ts",
    covers:
      "src/fan/pwm.ts's bring-up, which nothing guarded at all until #119 — the real openFanPwm() run against a " +
      "simulated /sys/class/pwm and `pinctrl` that reject what rpi-6.6.y's __pwm_apply() rejects: that the period " +
      "is written BEFORE the duty on a freshly exported channel, where period reads 0 and every duty_cycle write " +
      "against it is EINVAL — nothing unexports, pwm-bcm2835 has no .get_state, so the other order is a fan inert " +
      "on EVERY boot behind a service that starts clean — and the duty before the period on a channel that has to " +
      "SHRINK, which is the arm nothing reached while every fixture held the shipped 50 000 ns; that both enables " +
      "go LOW as the first statement, because a SIGKILL plus Restart=on-failure begins bring-up under a live " +
      "bridge; that the chip is discovered rather than hardcoded, preferring an SoC .pwm device link and WARNING " +
      "when it had to guess; that EBUSY on re-export is the routine restart case; and that a channel udev never " +
      "chowned and a missing pinctrl both fail with the setup step named — the latter with its errno, or the arm " +
      "naming `raspi-utils` is never taken. §1 mutation-tests the braked-state predicate AND the recorder around " +
      "it, driving the bridge into the braked state through the double's own surface in the exact sequence the " +
      "old first-occurrence index assertions passed, since every other section reports against that counter",
  },
  {
    script: "scripts/check-fan-race.ts",
    covers:
      "the other half of that pair: what the phone is told when a MODE PUBLISH races a command already in " +
      "flight, which is a different mechanism from the banner's own wording and was split out of " +
      "check-fan-banner.ts when that file passed the ~400-line line with both subjects in it. A bridge that " +
      "never answers must leave the loop's mode readable rather than ending the process — the documented cost " +
      "of publishing after an awaited command. A tap back to Auto landing INSIDE a slider command must not be " +
      "overwritten with the MANUAL reason by the command it interrupted, which would put 'The slider is driving " +
      "the fan.' under Automatic until the next tick. And #206: a /fan?mode=manual tap landing inside a CURVE " +
      "command, in both directions — inside a bring-up it used to raise 'Fan: off' over a fan being given 68 % " +
      "and then a second banner when the duty caught up, and inside a stop 'Fan: manual 68 %' over a fan being " +
      "stopped. Driven against a bridge PARKED mid-command rather than merely slowed, because a timing race " +
      "that resolves the wrong way leaves the ordering accidentally correct and the section green having " +
      "exercised nothing; the parked state is asserted as a premise before each tap. And the SIGNATURE a " +
      "wedged bridge leaves on the wire, which is what docs/fan-control.md §9 rests its refutation of #282 " +
      "on: publishDecision() is synchronous and above evaluate()'s first await, so a bridge that never " +
      "answers freezes fan_duty_pct and fan_target_pct while fan_auto_reason goes on moving — the opposite " +
      "of what #282 reported, and the symptom #287 would present with. Moving that publish below the await, " +
      "which reads like a tidy-up, inverts it and takes the proof with it",
  },
  {
    script: "scripts/check-fault-summary.ts",
    covers:
      "complete active counts despite unknown or capped individual keys, offline/silent unknown, confirmed clear and rising-edge history",
  },
  {
    script: "scripts/check-flag-bounds.ts",
    covers:
      "the signals whose bound is a claim about their DECODER rather than about the bike, and WHICH bound each got " +
      "— which the generator's ratchet cannot say, since it only asks whether a signal reaches a rule: that the fifteen " +
      "BMS flags are 0…1 and accept both real readings while rejecting the masked byte a future decoder could " +
      "return, replayed through four 0x201 frames including one synthetic all-bits one because no captured frame " +
      "on this healthy pack sets an error bit, and that the three single-byte state words are gated to the WHOLE " +
      "byte so a state this bike has not reached yet renders as a state rather than as a dead sensor",
  },
  {
    script: "scripts/check-free-pi-captures.ts",
    covers:
      "the gate that deletes raw captures off the bike's SD card, against the rows that were really wrong on " +
      "2026-09-19: that a verified, complete, day-old capture is deletable and every guard refuses on its own — a " +
      "name that is not a capture (capture.sh.superseded, the ORIGINAL untracked capture script, is a manifest " +
      "row), a source_state that is not exactly complete including unknown ones, a size that moved under a live " +
      "capture, the boot that is running now, either the mtime or the filename reading under 24 h on a Pi with no " +
      "RTC, a verified copy that is missing or the wrong size, and a sha256 that disagrees under --strict",
  },
  {
    script: "scripts/check-freeze-frame-field-audit.ts",
    covers:
      "all 120 fields against an independent manufacturer dictionary snapshot; every field in 34 recorded replies, retained low and ordinary rails, signed/scaled values, existing scaling refusals, and constructed sentinels without treating all-ones status words as dead sensors",
  },
  {
    script: "scripts/check-freeze-frame-values.ts",
    covers:
      "the whole-bike freeze-frame read and what is shown from it: that a 0x18 list carrying padding, a component " +
      "outside 1…63 and a duplicate is filtered BEFORE anything is asked — one bad record must cost that record " +
      "and not the components already read — that a positive reply echoing another component is filed as a " +
      "failure rather than counted as an answer, that the deadline stops the read while a whole worst-case " +
      "component still fits inside the OBD poller's hold and that no shipping call site can inject the clock it " +
      "is measured on, that a 0x18 which fails asks nothing and stores nothing, that the store refuses to lose a " +
      "component the bike still lists while still accepting a genuinely shorter list and a genuinely empty one " +
      "(and refusing a garbled list that merely looks empty), that all 34 committed replies decode with their " +
      "cycles-since-stored byte placed, and that none of the 211 captured field slots is drawn as a fault while a " +
      "0xFFFF sentinel still is",
  },
  {
    script: "scripts/check-freeze-frame.ts",
    covers:
      "the 120 infokey fields and 155 per-fault shortlists against dtc-table.ts, the 0x17 request encoding and its read-only guard, extended-addressed ISO-TP reassembly and the freeze-frame layout against CONSTRUCTED transfers (no 0x17 payload has ever been captured), plus the refused, wrong-component, gapped, short, oversized, truncated, surplus and foreign replies they must reject — and that every rejection still carries the bytes that caused it",
  },
  {
    script: "scripts/check-fuse-limit.ts",
    covers: "100FE published curve fit, pinned continuous/fresh allowances and the owner’s 75 A floor",
  },
  {
    script: "scripts/check-gps-clock.ts",
    covers:
      "the GPS clock gate against the four corrupt frames in rides.db and two real cold boots, replayed again ten years on to prove the rule has no expiry date, plus the recoverable cooldown, the week-rollover floor, the two's-complement altitude and the blended-fix guard",
  },
  {
    script: "scripts/check-handlebar-gestures.ts",
    covers:
      "the two handlebar gestures — double-click cruise-set for the next tab, long-press indicator-cancel to save a waypoint — replayed through the recognisers the phone runs, including the deadline wakeup without which a hold could only ever fire on release. Most cases are real durations that must fire NOTHING: the 140 ms median press, the 30 ms shortest, the 920 ms longest ordinary press on any handlebar button, and the only 1794 ms cruise-set press in the corpus. Plus the threshold margins and the binding itself — registered, deadband-free, and not the cruise-arm switch, whose every recorded press armed cruise control",
  },
  {
    script: "scripts/check-headless-launch-retry.ts",
    covers:
      "one bounded startup retry, recovery and both original errors on final failure, without requiring a browser",
  },
  {
    script: "scripts/check-header-status.ts",
    covers: "independent CAN and dashboard-connection state, including unknown and older signal fallback",
  },
  {
    script: "scripts/check-hold-gestures.ts",
    covers:
      "the two handlebar HOLD gestures the Pi now recognises for itself — a 1200 ms hold of MODE ENTER stepping " +
      "the fan round manual 100 % → off → automatic, and a 500 ms hold of the indicator-cancel switch saving a " +
      "waypoint. Above all the freshness rule, planted rather than argued: a press followed by twenty minutes of " +
      "silence NEVER fires however long the bus has been quiet, because the press is abandoned the moment the " +
      "sample goes stale; a 300 ms press fires nothing; and a 1.3 s hold fires exactly once, while the thumb is " +
      "still down rather than on the release — which is what keeps a thumb clear of the hazard lights the cancel " +
      "switch turns on at or before 2.011 s. Then the thresholds against the whole 268-file archive: 1200 ms " +
      "clears the longest MODE ENTER press ever recorded (290 ms, over 160 presses, the only decoded handlebar " +
      "bit with no long press anywhere) by more than 4×, and 500 ms clears the longest ordinary indicator-cancel " +
      "press outside one afternoon's experiment (330 ms over 770 of 779) by 1.5×. Then the cycle end to end " +
      "bridge: it walks all three states in the rider's own direction — quiet is ONE hold from the manual 100 % he " +
      "rides in — SKIPS the quiet state above the 15 km/h ceiling so a false fire while riding can only " +
      "land on the thermally safe side, reverts its own *off* when the bike moves but never a manual 0 the slider " +
      "set, and leaves the fan off when the bus goes silent — because that silence is the AC charge the state " +
      "exists for. Finally the waypoint's gates, including the 2026-08-09 defect: a fix 8 000 km from the one " +
      "before it is refused with a code the phone can turn back into the red banner the move to the Pi would " +
      "otherwise have taken away",
  },
  {
    script: "scripts/check-import-ride-log.ts",
    covers:
      "the orchestration of `scripts/import-ride-log.ts` \u2014 decrypt, re-run the waypoint recovery, " +
      "materialise the track, and only then replace the live database \u2014 which is the only part of " +
      "that step that moves gigabytes and was the only part nothing tested. The two child processes " +
      "are injected, so every branch runs here in milliseconds against real but tiny SQLite files: " +
      'decrypt exit 2 CARRYING ON, because "N segments could not be decrypted, the rest is intact" is ' +
      "the normal case on a real dump and treating it as fatal would make the archive unimportable; " +
      "any other non-zero code from any stage refusing WITHOUT a swap and leaving the staging file on " +
      "disk; a staging file from an earlier run stopping the next one before it does anything; an " +
      "import that covers fewer readings or a shorter span than the database it would replace being " +
      "refused unless --allow-shrink says so; a non-empty `<out>-wal` stopping the swap because " +
      "something still has that database open; and the `-wal`/`-shm` siblings moving WITH their " +
      "database, since SQLite never checks that a WAL belongs to the file it finds it beside and a " +
      "stranded one is silent corruption of the file the import just spent twenty minutes building. " +
      "Plus the finished file being left in rollback journal mode, which is what the datasource " +
      "wants (grafana/README.md measured WAL blanking 3 of 85 panel queries), and the one assertion " +
      "that holds `commitRecovered` to refusing an empty verdict set \u2014 the precondition the " +
      'step\'s "nothing to commit" no-op depends on, which nothing held it to before',
  },
  {
    script: "scripts/check-installer-apt.ts",
    covers:
      "periodic APT guard generation and fail-open errors, pre-admitted jobs and bounded drain progress/expiry without stopping packages",
  },
  {
    script: "scripts/check-installer-bootstrap.ts",
    covers:
      "helpers and state before the first fresh/legacy start, interrupted bootstrap, older-helper repair, trial-directory rerun, real Linux lock handoff and a once-only guest verification result",
  },
  {
    script: "scripts/check-installer-service.ts",
    covers:
      "manager operations longer than 30 seconds, nonblocking activation, safe command failure evidence, verified service restoration and explicit stopped-app recovery advice",
  },
  {
    script: "scripts/check-irreversible-actions.ts",
    covers:
      "the four approved Service actions and the actual server dispatch vocabulary, complete unconfirmed request fixtures, confirmation gates split between Service and Charge, and the exact confirmation tokens the UI sends",
  },
  {
    script: "scripts/check-keep-awake.ts",
    covers: "A9/A8 standard sessions and tester-present, bus lease exclusion, bounded endings and fresh motion",
  },
  {
    script: "scripts/check-kwp-multiframe.ts",
    covers:
      "the multi-frame half of the VCU's custom-KWP channel: the five read services and the guard that keeps every write unexpressible, ISO-TP segmentation against the 0x35 request frame captured 2026-08-08 and flow control in both directions, the one multi-frame reply with real bytes behind it (A8 bank-2 0x2001, reconstructed from two independent live records), the gapped / short / oversized / foreign / flooding replies the transport must abandon rather than complete, and the whole 0x35/0x36/0x37 bulk sequence with its block cap, cancellation and bus lease",
  },
  {
    script: "scripts/check-lifetime-read.ts",
    covers:
      "the IN-SERVICE lifetime read, end to end against a simulated A8: session, request, First Frame, our flow " +
      "control, Consecutive Frames, reassembly, decode and store, through the real client and the real reassembler " +
      "with the captured 2026-09-08 payloads as what the double serves. That a micro which says nothing produces a " +
      "failure per component rather than a throw or a silently empty reading. And the arrival arithmetic the whole " +
      "measurement rests on — that an absent kernel stamp and a stepped CLOCK_REALTIME are each refused BY NAME " +
      "rather than reported as 0.0 ms, which is what success would look like",
  },
  {
    script: "scripts/check-lifetime-stats.ts",
    covers:
      "the bike's lifetime battery statistics against the only two readings that exist — components 51 and 52 " +
      "captured 2026-08-08 before the codes were cleared, and read again 2026-09-08 after them, 967.6 km apart. " +
      "That both decode field for field; that TotalExchangedAh is REFUSED rather than scaled, because Energica's " +
      "own ×0.1 has this pack moving 3.47 Ah/km where its own logged current says 0.47 and no candidate scale is " +
      "settled; that the charge counters' residue grew by one while 71 of 72 new charges classified, so the gap " +
      "is a slow small category and not a decode fault; that AvgDOD's two candidate readings of Energica's " +
      "malformed equation are discriminated by the pair of dates (59→58 against 11→100); that the trailing " +
      "cycle counter is accounted for outside the fields on all four replies; and that a sentinel is shown " +
      "as a fault rather than clamped while a half reading is labelled rather than presented as whole",
  },
  {
    script: "scripts/check-lifetime-store.ts",
    covers:
      "how the last lifetime reading is kept: that it round-trips through the stored PAYLOAD BYTES rather than " +
      "through today's rendering of them, and that the two writes which would destroy it are refused with a reason " +
      "— a run where nothing answered, and a run carrying fewer replies than the file already holds, both of which " +
      "are ordinary outcomes when the bike was asleep or can0 came up listen-only. Plus that a damaged file, or one " +
      "whose replies are not replies, reads as no reading rather than throwing inside an HTTP handler",
  },
  {
    script: "scripts/check-log-key-page.ts",
    covers:
      "the hosted browser key generator's X25519 PKCS8/SPKI PEM bytes, matching public derivation and fingerprint, fresh pairs, and a production recorder/decrypt-CLI round trip with wrong-key refusal",
  },
  {
    script: "scripts/check-module-heatmap.ts",
    covers:
      "the Charge tab's module-temperature grid, whose cells have three states and only two of them are a fault: " +
      "that the keys the dashboard expects are EXACTLY the keys registry.ts declares, matched as a set rather " +
      "than counted, so a renamed sensor fails here instead of leaving a cell that can never fill; that the set " +
      "has 31 members and the two modules withheld are 6 and 8, both written out as literals, because a set " +
      "equality is satisfied by two EMPTY sets and because since #187 those numbers are RENDERED — the caption " +
      "reads '31 of 31 · modules 6 & 8 have no battery sensor', so pinning them pins a sentence the rider reads; " +
      "and that cells.js and decode-bms.ts withhold the same two, a mirror the code had only ever asked for in a " +
      "comment. Then the three states themselves, driven through the real grid: a module whose thermistor is " +
      "disabled in the BMS config is marked absent on a pack reporting everything, a sensor that EXISTS and " +
      "stopped reporting is not — that one is the failure the whole change exists to keep legible, since " +
      "0x663/0x664 have been seen skipping modules and decode-bms.ts drops the 122 °C pad — and the two states " +
      "stay distinct in the same grid, one countable in the caption and one not. What it cannot see is whether " +
      "the DOT is visibly different from the OUTLINE, which is pixels and belongs to the screenshots the " +
      "dashboard gate requires",
  },
  {
    script: "scripts/check-mutation-guard.ts",
    covers: "the real HTTP CSRF guard, cached-dashboard reload instruction and non-mutating spoken Siri compatibility",
  },
  {
    script: "scripts/check-obd-poller-hold.ts",
    covers:
      "the OBD poller's hold, against the real poll loop with no channel so nothing reaches a bus: that it is " +
      "granted only once the loop has PARKED and no trouble-code transfer is in flight at that point, that a second " +
      "holder is refused by name rather than stealing it, that releasing twice is safe, and — the one that matters — " +
      "that a hold nobody releases is taken back BY THE LOOP at its cap and leaves the poller usable. A leaked hold " +
      "would take speed, rpm, the temperatures and the whole DTC list off the dashboard and out of the log with a " +
      "healthy-looking journal, on a bike parked where there is no reception",
  },
  {
    script: "scripts/check-pack-resistance.ts",
    covers:
      "the pack-resistance estimator that replaced the BMS's own unusable 0x206 figure, driven by real 0x200 " +
      "frames re-encoded from the 2026-09-07 ride: that a genuine load window fits the resistance those same " +
      "frames were measured to have, that an at-rest window falls back to the modelled curve instead of " +
      "reporting a stale measurement, that the hold expires on the stated interval, that only pairs from ONE " +
      "frame enter the buffer (a missing half, a stamp skew and the 5 s heartbeat's repeat are each refused), " +
      "that the modelled curve is monotone and holds its endpoints, that the answer is never null so no " +
      "consumer needs a null branch, and that store.js hands the buffer only readings which passed the same " +
      "plausibility gate the rest of the dashboard uses — the sign of the slope and the same-frame rule are " +
      "the two ways this can be silently wrong, and a wrong sign yields a plausible-looking ~1 mOhm",
  },
  {
    script: "scripts/check-power-cut-durability.ts",
    covers:
      "the four things the service writes, against the power cut this Pi takes every ride: that appendDurably " +
      "keeps fs/promises appendFile's full-write behaviour while flushing the file, and flushes the DIRECTORY " +
      "only on the call that created it; that replaceFileDurably swaps latest.json by rename rather than " +
      "rewriting it in place — proved against an in-place writeFile mutant by holding an fd open across the " +
      "write, where in-place hands the held reader the new bytes through the same inode and a rename leaves it " +
      "on the complete old file; that the readers still behave on the shapes a cut actually leaves (a NUL run " +
      "over a whole line of the audit journal and of the resume file, a truncated latest.json, one that parses " +
      "but is not a snapshot), which is the FIRST coverage those readers have had; that the real writers move the " +
      "flush counters, so a call site reverted to appendFile or writeFile turns this red — though NOT that the " +
      "syscall happened, since deleting the datasync() and leaving the counter beside it is invisible from " +
      "userspace, one of two gaps the check names in its own header; that a 1710-byte hole punched into a " +
      "real sealed .celog costs exactly the segments whose bytes it touches and nothing on either side of it, " +
      "measured through scripts/decrypt-log.ts itself as a subprocess because check-ride-log-status.ts only has " +
      "a MIRRORED copy of its segment reader; that the resume file flushes its directory entry on " +
      "creation and its rows once at close but never per row, and that clearPartialSweep flushes " +
      "the removal; and that syncFilesystems reports a missing command as a sentence " +
      "rather than throwing into the update endpoint. ⚠️ macOS fsync is not F_FULLFSYNC, so a green run here " +
      "proves the code path and the ordering — the durability claim is an ext4-on-Linux one",
  },
  {
    script: "scripts/check-preview-fixtures.ts",
    covers:
      "that the design preview still stands in for the bike the Pi describes: each NAMED fixture — five of the eleven " +
      "replies it writes, the other six being built inline from the request — is lifted out of the template into a " +
      "throwaway .ts annotated with the type its endpoint serves and handed to tsc, so a field the Pi always sends and " +
      "the fixture lacks is red, and so are a field it invents, a wrong scalar, a wrong array element and a union arm " +
      "satisfied on the wrong discriminant. Plus every scene reading's unit and group against src/can/registry.ts, " +
      "since a tuple of the right shape can still file range_km under a section the bike does not use, and every path " +
      "public/ fetches having an answer. Written after VcuWriteStatus gained runningVersion in #153 and the fixture " +
      "did not: vcu-write.js destructures it, so the binding threw, the service sheet froze on its loading ellipsis, " +
      "and twelve days of screenshots silently lacked the safety-gate line and the running commit — with the annotated " +
      "sheet throwing once per panel while reporting zero failures. It never runs the page; §11.7 says what it misses",
  },
  {
    script: "scripts/check-preview-harness.ts",
    covers:
      "the dashboard fixture's declaration order, complete page contract, no harness shadowing or silent duplicates, and no duplicate builder placeholders; extraction history is in docs/diagnostics-and-checks.md §11.10",
  },
  {
    script: "scripts/check-retired-destination.ts",
    covers: "the retired Battery & cooling bookmark resolves to Bike",
  },
  {
    script: "scripts/check-range-cells.ts",
    covers:
      "Range zero/fault reading guards and all 81 physical cell slots, module order, missing/stale/fault masking, true extrema and a balanced pack",
  },
  {
    script: "scripts/check-reading-status.ts",
    covers:
      "registry-derived onDemand freshness, shared 60 s fault memory and recovery, newest-rejection retention, and a future measured fan sensor that keeps its age gate",
  },
  {
    script: "scripts/check-recover-waypoints.ts",
    covers:
      "reconstructing, from a decoded ride log, the waypoints a handlebar hold asked for and never got — the " +
      "phone dropped eight of them on 2026-09-07 because a hidden page recognises nothing, and the beat dropped " +
      "four more on 2026-09-09 from holds that ended before the beat that would have fired them \u2014 two of the " +
      "four had not even cleared the 1000 ms threshold then in force. Above all that the recovery reproduces what the BIKE would have done rather than deciding afresh: " +
      "presses pair WITHIN one session and ordered by seq, since ts is wall clock and the Pi steps it; a press " +
      "opens only on a watched 0\u21921, so a session whose first row is already 1 contributes nothing \u2014 the " +
      "rule src/gestures/long-press.ts enforces, and the one that miscounted these holds twice; a press still " +
      "open when a session ends is discarded rather than closed by the next boot's first row; a live waypoint " +
      "vouches for ONE press and only forward in time, because matching by nearest instant lets one waypoint " +
      "excuse several holds; the position is the last gps_lat/gps_lon row at or before the fire, which is exact " +
      "to within one deadband at ANY row age because src/can/signals.ts compares against the last LOGGED value; " +
      "freshness is witnessed by gps_epoch_s and never by the position rows, since that bound cannot see a " +
      "receiver that went silent while the bike kept moving; and the jump gate is TWO rules, exclusive by Δt — " +
      "an implied speed at or above MIN_FIX_INTERVAL_MS, a distance below it, which is where most of this hub's " +
      "pairs land — so the verdict names the rule that judged rather than claiming a test that never ran. " +
      "⚠ The floor fixture INVERTED with #241: a 130.3° longitude 500 ms after a good fix used to be " +
      "recovered with nothing looking at it, which is the exact shape that issue was filed for, and is now refused; " +
      "an ordinary 19 m step at the same cadence sits beside it, or the assertion is satisfied by a rule that " +
      "refuses 93 % of this hub's pairs",
  },
  {
    script: "scripts/check-release-bundle.ts",
    covers:
      "pinned release inputs, tracked-source boundaries, private data and escaping symlinks, ARM64 ELF rejection, " +
      "the shell-readable manifest and the extracted file inventory; native builds and loads run in ARM64 release CI",
  },
  {
    script: "scripts/check-ride-log-clock.ts",
    covers:
      "the ride log against a Pi with no RTC (#188) and the seal that parking buys (#57): that splitByTrust cuts " +
      "contiguous runs, keeps their order and is BOUNDED — five alternating runs collapse to one carrying the most " +
      "pessimistic trust, so a flapping clock cannot put an X25519 keygen and an fdatasync per flap on the event " +
      "loop; that a reading sealed under an unconfirmed clock goes to rides-boot-<session>.celog and a trusted one " +
      "to rides-<date>.celog, both untrusted seals sharing ONE file; that a buffer spanning the step seals as TWO " +
      "labelled segments — the case a seal-time sample gets wrong for the median boot, whose clock steps 15.9 s in " +
      "against a 30 s timer — with no timestamp rewritten to make them agree; that the header is v3 and a v2 " +
      "segment beside it still decodes and reports no trust rather than a good one; that a seal failing on its " +
      "SECOND run re-queues both runs ahead of what was buffered while it ran, writing every reading exactly once " +
      "and in the order recorded; and that the park seal fires on an observed entry into state 60 but not on the " +
      "first sample nor an unrelated change, and still seals the new readings when a seal is already in flight; " +
      "and that an individual cell's 1 mV change produces its own sealed row, verified by decrypting it",
  },
  {
    script: "scripts/check-ride-log-status.ts",
    covers:
      "what /status reports about the ride log, and about the CAN sources: that the log count is read " +
      "off the directory rather than capped or hardcoded (13 files, sized, past the 10 that was reported as stuck), " +
      "that five real seals through src/storage/encrypted-log.ts still land in one day file — so a file is not a " +
      "segment, and a caption that comes back may not call it one — that a group nothing has ever been heard from " +
      "reads [0, n] rather than being left out of the payload, that a group is dropped from the summary only when " +
      "every signal in it is written on request, that a group which does reach the payload is one the check names " +
      "on purpose, and that a talking bus counts each key once — plus that a sealed segment opens with the matching " +
      "private key and with no other, which is the only security property anything here is allowed to claim",
  },
  {
    script: "scripts/check-ride-map.ts",
    covers:
      "the laptop-side map viewer in `map/` \u2014 its UNBOUNDED queries and its pure track builder, " +
      "run against a SYNTHETIC ride log (scripts/map-fixture.ts) because the real archive can neither " +
      "be committed nor screenshotted. The queries are IMPORTED from map/src/lib/server/queries.ts " +
      "rather than restated, so a pass is a claim about what the server will really run. " +
      "\u26a0 The viewer has no `$__to`, so `ts < 2000000000000` is the ONLY thing left excluding the " +
      "49 772 readings a corrupt GPS frame stamped in 2060 \u2014 the dashboard had that guard AND a " +
      "relative window, and dropping the window dropped the second one. A 2060-stamped waypoint is " +
      "planted and asserted absent, so the guard is proven to BITE rather than merely to be present " +
      "in the SQL text. Every assertion here was mutation-tested: deleting the gap split, the " +
      "one-vertex filter, the band split, the 2060 guard or the charge-splits-a-ride clause each " +
      "turns it red. The charge one only does so since the fixture's gaps were shortened \u2014 with " +
      "35 minutes after each stop the gap rule split those rides anyway and that assertion could " +
      "not fail",
  },
  {
    script: "scripts/check-ride-dashboard.ts",
    covers:
      "approved Ride thermal estimates: live resistance, signed coolant difference/removal, independent input quality, disabled probes and bounded comparison meter without clamping readings",
  },
  {
    script: "scripts/check-ride-power.ts",
    covers:
      "Ride's fixed horizontal power axis, sign, voltage-derived limits, genuine zero, partial unknown/fault/stale limits and charging presentation",
  },
  {
    script: "scripts/check-route-disarm.ts",
    covers: "tab taps, gesture navigation and URL/history restoration discard an armed action's old confirmation",
  },
  {
    script: "scripts/check-route-map-sql.ts",
    covers:
      "the route map's charge-stop position, by RUNNING the dashboard's own SQL — the queries are read " +
      "out of grafana/dashboards/route-map.json rather than restated, so a green check is a claim " +
      "about what Grafana will execute. Nothing covered that file before; #173 was found by reading " +
      "it. A charge stop inherits its position from the last fix before plug-in, because the hub " +
      "sleeps while charging, and that newest row is the one row a despiker can never see: a lone " +
      "excursion is only visible from its NEIGHBOURS, and the lookup's own `r.ts <= sess.start_ts` " +
      "forbids looking at the one after it. Asserted here: that a clean map is untouched; that a " +
      "leading-digit excursion last before plug-in is stepped over on EITHER axis; that it is still " +
      "stepped over when the receiver falls silent straight afterwards, which is the mechanism the " +
      "issue describes and the one a forward-only clause cannot reach; that an excursion of 0.0025° " +
      "— the size the threshold actually decides, where a 100° fixture would pass at any threshold — " +
      "is caught; that a bike genuinely carried three degrees across a six-hour gap is NOT; that two " +
      "runs whose rows interleave because the Pi stepped its clock do not contradict each other, " +
      "which is what the session predicate is for; that an excursion among the 110 654 rows carrying " +
      "no session at all is still caught, because `=` there would satisfy NOT EXISTS and switch the " +
      "gate off silently over a third of the archive; and that a row stamped 2060 reaches neither. " +
      "⚠️ Every excursion case also asserts that the query WITHOUT the clause returns the corrupt " +
      "row, so no fixture can be one the old query would have got right anyway. And the two tiles " +
      "are asserted to contain the table's body verbatim, because they select COUNT() and SUM() and " +
      "no behavioural assertion can notice the clause going missing from them",
  },
  {
    script: "scripts/check-route-track.ts",
    covers:
      "the route map's TRACK, which is no longer rebuilt on every dashboard load: " +
      "scripts/route-track.ts materialises it into `route_track` at import time and the panel reads " +
      "that table (5 152 ms \u2192 78 ms for the map, 4 474 ms \u2192 66 ms for the tile that counts " +
      "it). The rules did not change, so this check runs the SHIPPED build against fixtures for each " +
      "of them \u2014 a latitude logged alone paired with the longitude carried onto it, two fixes 1 ms " +
      "apart collapsed to the last of their second, a lone excursion between two AGREEING neighbours " +
      "rejected while the parked jitter that the 220 m floor saves is kept, a row stamped 2060 never " +
      "reaching the table, and an out-of-range speed stored as NULL rather than clamped \u2014 and then " +
      "reads the result back through the dashboard's own SQL, lifted out of route-map.json rather " +
      "than restated. \u26a0 The assertion the whole change rests on is the one a careless fixture " +
      "cannot make: a fix inserted into `reading` AFTER the build is not drawn, because every other " +
      "assertion here would pass just as well if the panel still carried the six-CTE pipeline over " +
      "the readings. Also that F contains A verbatim so the count cannot drift from the map, that " +
      "the 12 000-point render budget still binds and still derives its stride from the window, and " +
      "that `route_track_second` \u2014 a unique index on `ts / 1000`, because the INTEGER PRIMARY KEY on " +
      "a MILLISECOND column could never fire \u2014 makes the per-second collapse a thing the build " +
      "fails on rather than a thing the query is trusted to have done",
  },
  {
    script: "scripts/check-service-catalogue.ts",
    covers:
      "complete grouped parameter and signal identities before any readings; numeric policy bounds, read-only duplicate/config rows, honest engineering units and unknown stock, live table changes and a bus-free GET",
  },
  {
    script: "scripts/check-service-gate-charging.ts",
    covers:
      "whether a charging motorcycle may be serviced, on real bytes replayed through the decoders: the two " +
      "fixtures the ruling names — episode E0 (a settled AC state with an empty inlet, which must be REFUSED " +
      "with the cable named rather than the drive) and the 2026-08-09 14:42:53-14:44:52 DC handshake (which " +
      "must be ALLOWED) — then each of the three charge witnesses excusing an energized bike on its own, a " +
      "nine-row truth table crossed with reads, parameter writes, reset-vcu, charge-current and charge-stop, " +
      "that the gate's sampler asks for every signal the decision reads and every one of them is a registered " +
      "signal (the bug that left the charging escape dead on the bike for its whole life), that the gate's " +
      "charge window can never outlive the one reset-vcu refuses on, and that the per-action policy table is " +
      "total over all ten ServiceWriteRequest kinds",
  },
  {
    script: "scripts/check-service-preview.ts",
    covers:
      "the generated whole-dashboard fixture parses, has a populated module registry, replaces every placeholder and mounts app.js; historical failures are in docs/diagnostics-and-checks.md §11.6",
  },
  {
    script: "scripts/check-stored-service-stamp.ts",
    covers:
      "stored Bike service dates beyond the recent journal excerpt, failed refreshes and invalid/unconfirmed stamps without bus traffic",
  },
  {
    script: "scripts/check-service-stamp.ts",
    covers:
      "the retained Bike stamp evidence formatter against recorded zero words and a plausible synthetic stamp, every read identifier represented, no duplicate implausibility prose, and no retired unread claim returning; actual DOM placement and arm/read behavior run in service-browser.ts",
  },
  {
    script: "scripts/check-settings-cutover.ts",
    covers: "legacy instruction removal, unit cutover ordering, CSRF waypoint client and GPS command seams",
  },
  {
    script: "scripts/check-settings-data-move.ts",
    covers:
      "the single journalled move of default ride/service/wifi/capture data, interruption at " +
      "every persisted boundary, compatibility links, archive-group access, untouched explicit " +
      "paths/conflicting destinations, public-key retry and canonical migration precedence",
  },
  {
    script: "scripts/check-settings-discovery.ts",
    covers:
      "bounded read-only candidate scanning, handshake/single-flight refusal and cleanup without pairing or resets",
  },
  {
    script: "scripts/check-settings-first-boot.ts",
    covers:
      "injected Pi first-boot privileges/probe/order, partial recording pause, refusal archive modes, field-level migration and marker recovery",
  },
  {
    script: "scripts/check-settings-http.ts",
    covers:
      "settings redaction, strict HTTP mutations, pending/active state, canonical public keys and Bluetooth key handover",
  },
  {
    script: "scripts/check-settings-migration-guards.ts",
    covers:
      "archive symlink/hard-link refusal before every rename, untouched sources and journal on interrupted attempts, " +
      "named migration faults, shared logger/import parsing of newline/BOM/text-prefixed public keys, " +
      "and refusal of foreign or released locks before journal/data writes",
  },
  {
    script: "scripts/check-settings-cleanup.ts",
    covers:
      "the retained Settings destinations, removal of Motorcycle/CAN summary choices, and short Bike service dates that reject missing, empty and malformed stamps; real layout/help/download behavior runs in the phone browser gate",
  },
  {
    script: "scripts/check-settings-batch.ts",
    covers:
      "one revision-checked Settings PATCH, reversible phone previews, complete Cancel, stale/failed/missing readback retention, single-flight saves and existing key handover confirmations",
  },
  {
    script: "scripts/check-settings-phone.ts",
    covers:
      "phone drafts scoped to the confirmed Pi, stale edit CAS, active/learned revision semantics and disarm on process changes",
  },
  {
    script: "scripts/check-settings-restart.ts",
    covers:
      "revision/bus reservation, bounded BLE drain and restart expiry, generation idempotence and existing motion rules",
  },
  {
    script: "scripts/check-settings-runtime.ts",
    covers:
      "fresh and migrated service starts, durable pre-move capture, interrupted startup, degraded faults, M8 and M12",
  },
  {
    script: "scripts/check-settings-storage.ts",
    covers:
      "literal effective-environment migration, private settings modes and serial writers, " +
      "learned hub state without pending/revision churn, untouched future/corrupt settings, " +
      "additive-field preservation, concurrent atomic replacements and selective orphan cleanup",
  },
  {
    script: "scripts/check-shutdown.ts",
    covers:
      "requested SIGTERM/SIGINT exits successfully through cleanup errors or late fatal errors; later cleanup runs and unrequested crashes remain failures",
  },
  {
    script: "scripts/check-soc-rate.ts",
    covers:
      "the SOC rate's LOWER-BOUND invariant, against continuous trajectories rather than against hand-written " +
      "instances: that across four shapes a DC charge takes — a measured constant rate, a ramp-up, the taper and a " +
      "stall — the estimate never exceeds the rate the trajectory ITSELF rose at over the span the estimator " +
      "claims to have measured, which is the direction the session-ahead veto lives by, since over-stating it " +
      "shortens the horizon and suppresses more steps down; that every trajectory reaches the property rather than " +
      "answering null through it; that the crossing-instant precondition underneath the bound is real — a ring led " +
      "by a reading kept mid-plateau, or by a downward crossing, DOES over-state, and by no more than the one whole " +
      "count a whole-percent reading can hide; that a pack LOSING charge gets no rate at all rather than a negative " +
      "one, which would come back as a negative horizon and suppress a step down on a pack that is not charging; " +
      "and that the controller says so in the journal when it keeps a first SOC reading with no crossing behind it, " +
      "which is the start-up ordering in src/index.ts made audible rather than assumed",
  },
  {
    script: "scripts/check-tab-routing.ts",
    covers:
      "the dashboard's tab URLs — that each tab still lives at the address every bookmark holds, that a fragment naming no tab (empty, unknown, malformed, or a path) lands on the riding screen instead of throwing before the first render, and that the tab ring the high-beam gesture advances through closes",
  },
  {
    script: "scripts/check-persistent-navigation.ts",
    covers:
      "More section routing, legacy panel links, destination exits, modified-click URLs, no-op history and write-confirmation disarming",
  },
  {
    script: "scripts/check-theme-contrast.ts",
    covers:
      "both of style.css's palettes, parsed out of the file itself rather than restated: every ink colors.js " +
      "hands the dashboard exists in both, values clear 11:1 and text and status inks 6:1 against both the page " +
      "and the tile they land on, and no two steps of the good→watch→warn→bad ramp are closer than 15 in the a*b* " +
      "plane — the light theme buys its contrast by compressing that ramp, so the trade is pinned at both ends. " +
      "Plus the power meter's own marks, which are sized by visibility rather than readability and so were named " +
      "here and measured nowhere until 2026-09-08: the solid track against the card it is drawn on, and the " +
      "DASHED stretch that says the BMS has taken that scale away — averaged at the dash pattern's own duty " +
      "cycle, imported from the module that draws it, against both the card and the solid track beside it. And " +
      "--flow, the meter's fill, against every other ink rather than one named partner",
  },
  {
    script: "scripts/check-update-endpoint.ts",
    covers:
      "the menu's Update button against real git repos and no Pi: that it pulls AS THE CHECKOUT'S OWNER rather " +
      "than as root — the 2026-09-08 bug, where a root pull left root-owned files in .git and the next pull as pi " +
      "died silently, restarting the service on stale code — with the owner uid read from the checkout itself and " +
      "not from whoever is asking, which is the one line a test of the argv-builder alone cannot see. Plus " +
      "--ff-only against a genuinely diverged checkout, the 405 guard, git's own words reaching the phone, a " +
      "timeout named only when the kill is at the deadline (an earlier one is an OOM), and one hint per failure " +
      "shape — poisoned .git, refused key, unknown host, divergence, https login, sudo — none of them naming a " +
      "user called pi. \u26a0 The restart is asserted ARMED and never fired: a real ServerResponse would emit " +
      "'finish' and run `sudo systemctl restart cool-eva` on whatever machine ran npm test. \u26a0 The " +
      "end-to-end sections never take the sudo branch — the temp checkout belongs to whoever runs the suite — so " +
      "the user switch is proved on the argv, which is the only part testable without a second uid",
  },
  {
    script: "scripts/check-vcu-params.ts",
    covers:
      "VCU parameter table — including that it is Energica's table 16407, the one the bike itself names at " +
      "parameter 276, and that a bike naming any other one is shouted about rather than silently mislabelled — " +
      "request encoding and the read-only guard, framing against frames captured 2026-08-08, " +
      "that the multi-frame segmenter emits byte for byte the Single Frame buildRequestFrame did, so routing reads " +
      "through that transport moved nothing on the wire; the DWORD storage type and the 4-byte record it makes " +
      "readable, the generated write targets' datatype bounds against literal per-type ranges, " +
      "the live bank-1 reads, interpretation, the snapshot diff, the KWP transport against a simulated micro — " +
      "including a 4-byte bank-1 record and the captured bank-2 0x2001 reply assembling through flow control, a " +
      "stalled transfer and a reply over the payload cap coming back as two different outcomes, and no flow " +
      "control going out for a reply that already fitted one frame — and — " +
      "since the service-write PR — the write allowlist and its per-parameter ranges, the refusal of every " +
      "non-allowlisted identifier, the table-type gate that refuses a parameter write until the bike has itself " +
      "named a table this software encodes (refused when never read, refused when mismatched, permitted when " +
      "confirmed — in the codec as well as the runner, and not applied to the service actions, which address no " +
      "index), the seed→key algorithm against four seed/key pairs captured off this bike's own " +
      "bus, the 0x120 clock frame against two frames that really went out, the service-stamp decode, Mode 04 and the bus lease",
  },
  {
    script: "scripts/check-vehicle-state-labels.ts",
    covers:
      "the words the ALL page prints under the two 0x101 tiles, against the tables in docs/can-0x101.md they are " +
      "copied from: that the mapping covers the band table exactly in BOTH directions, that every phrase matches " +
      "its vocabulary row string for string and every row has a phrase, that the three bit-7 substates and the one " +
      "state with a meaning of its own agree, and that no phrase names a gear — the bike's reverse is not a 0x101 " +
      "state and docs/vcu-reverse-and-backup.md flags the 52-is-reverse attribution as its own weakest link. Plus " +
      "the function the tile actually calls, over nine frames: seven real ones, and two synthetic because a pair in " +
      'NEITHER table is by construction one the bike has never sent — which is the branch the "never captured" ' +
      "sentinel lives in. The table selector is anchored on header rows and fails on zero matches as loudly as on " +
      "two, because one that silently matches nothing makes every assertion above it pass vacuously",
  },
  {
    script: "scripts/check-vehicle-status.ts",
    covers:
      "0x101 VCU_VEHICLE_STS, replayed from fourteen real frames: the parked 60/62 the engineering menu shows, " +
      "the blocking-fault substate 83, a bit-7 substate whose state band latches, park assist at 52, and the two " +
      "frames where b2 and b3's low bits disagree — which is what stops Energica's own double assignment of " +
      "V_DRIVE_VSM (its parser loses byte 2) being reproduced here. Plus the filter entry, short-frame silence, " +
      "and the two guards a rename could quietly undo: that the CAN keys never collide with the BLE transport's " +
      "vehicle_state/vehicle_substate, and that every state and substate the archive has produced — 150 included " +
      "— still passes the dashboard's plausibility gate",
  },
  {
    script: "scripts/check-vendor-names.ts",
    covers:
      "that no tracked file names private product, executable or library names, or the " +
      "tables extracted from it — in its contents or in its own path. The gitignored obd-garage/ notes use those " +
      "names legitimately and are where they keep being copied from, so this is the check that stops a fact " +
      "arriving with a product name still attached to it",
  },
  {
    script: "scripts/check-version-startup.ts",
    covers:
      "HTTP readiness while inventory and OS diagnostics wait, unverified/edited/clean release labels, low-priority diagnostics, and one background verification after listening",
  },
  {
    script: "scripts/check-virtual-clock.ts",
    covers:
      "scripts/virtual-clock.ts itself, against real setTimeout as the oracle: that same-instant timers fire in " +
      "arm order, that a promise chain resumed by one timer runs before the next fires, and that a nested or " +
      "async callback orders the same way — the properties check-fan-endpoint.ts §3 rests on and which could all " +
      "be deleted while it stayed green. Plus the divergence that is deliberate (a callback reads its OWN " +
      "deadline, not the end of the step) and the three inputs that would silently corrupt the clock: a NaN " +
      "delay, a self-rearming zero-delay timer, and two advance() calls in flight at once",
  },
  {
    script: "scripts/check-waypoint-corroboration.ts",
    covers:
      "the gate that refuses the FIRST fix of a run until a later sample has agreed with it (#178). " +
      "implausibleJumpKmh() judges a fix against the one before it and answers null when there is " +
      "none, so a corrupt first fix used to be saved with nothing able to see it — the 2026-08-09 " +
      "decode failure arriving one sample earlier than it really did. The witness is a second " +
      "SAMPLE rather than a second FIX: record() marks every decoded sample, deadbanded or not, so a " +
      "mark newer than the fix means another sample arrived and moved the position by less than the " +
      "3 m deadband, which a parked bike never logs at all. Asserted here: that a fix no tracker ever " +
      "saw is refused rather than waved through; that the first fix of a run is refused once and " +
      "saves after one agreeing sample; that a fix which a later fix SUPERSEDED is left to the " +
      "shipped jump gate; and that the 2026-08-09 shape, replayed as a run's first fix, is refused " +
      "while it is live and saves the CORRECTED position afterwards, so the corrupt longitude never " +
      "reaches the log; and — new with #241 — that the same shape arriving as the run's SECOND fix, at the " +
      "ordinary cadence, is refused by the step rule, the case the corroboration gate cannot reach because " +
      "laterSampleAgreed() answers true on its other arm the moment a predecessor exists. Two counterweights sit " +
      "beside it, because without them the assertions are satisfied by a rule that refuses every pair under the " +
      "floor — 93 % of them: an ordinary ~22 m step at the same cadence saves, and the corrected fix after a " +
      "spike is asserted REFUSED and then saving one fix later, which is the 75-good-fixes cost measured over " +
      "the archive rather than a surprise. ⚠️ It runs with GPS_TIME_SYNC=0 on purpose, not for convenience: the clock " +
      "gate's five-reading window is what keeps this hole shut on the bike today, so with the clock " +
      "gate in the way every assertion here would pass on a build with no corroboration rule at all. " +
      "⚠️ And the agreeing-sample case carries a guard, because without it the assertion cannot fail " +
      "— if that second sample ever LOGGED a row the save would pass through the other arm of the " +
      "gate, so the check counts change events and asserts the deadband suppressed it",
  },
  {
    script: "scripts/check-waypoint-endpoint.ts",
    covers:
      "GET /waypoint, which had no check at all until it saved a position 7 000 km from the bike (#157): three " +
      "of the five refusal sentences a rider actually hears \u2014 no fix, a clock that has never synced, and, " +
      "new here, a fix that is not a position on Earth \u2014 plus that a refusal records NOTHING and does not consume a " +
      "sequence number, that a save copies the held fix rather than inferring one and stamps all three signals " +
      "with a single timestamp, and that Siri's contract survives: no Accept header (or any other) gets one line " +
      "of text/plain with 200, because Siri never speaks a non-2xx body. The clock is corroborated with real " +
      "readings rather than faked with GPS_TIME_SYNC=0, which would delete the clock refusal instead of testing " +
      "it; the verdict is in-agreement, so `date` is never spawned. \u26a0 Two sentences are NOT covered: the " +
      "30-second stale fix, whose age comes from a monotonic mark taken inside record(), so reaching it means " +
      "waiting 31 real seconds against a suite that runs in ten; and the clock's `contested` wording, which needs " +
      "a corroborated time contradicting one already trusted \u2014 check-gps-clock.ts drives that gate directly",
  },
  {
    script: "scripts/check-waypoint-list.ts",
    covers:
      "the menu sheet's waypoint list — every waypoint saved this boot and every press refused, which the " +
      "phone could not show before because the bike threw the events away and kept only a counter. ⚠️ What this " +
      "guards is that the list cannot quietly be SHORT, since every way it loses a place is silent: the cap " +
      "evicts the oldest REFUSAL and reaches a save only when there is none left to drop (fifty refusals at a " +
      "no-fix cold boot would otherwise evict the whole ride while the counters stayed correct), the rows are " +
      "the served order REVERSED and never sorted by `at` — which is wall clock on a Pi that steps its own — and " +
      "both truncations, the bike's cap and the view's six-row preview, are named in the sentence under the list " +
      "rather than left to be noticed. Then the refresh: /status is fetched again when `waypoint_seq` CHANGES, " +
      "folded on the value because src/ws.ts heartbeats a full snapshot every 5 s and store.js assigns a freshly " +
      "parsed object each time, so an unfolded derive would walk the ride-log directory every five seconds " +
      "forever; the memory advances with the sheet shut so opening it does not fetch twice; and the derive is " +
      "read off its own source for the two facts a pure function cannot see — module scope, and `sheetOpen.rawVal` " +
      "rather than `.val`. Plus a coordinate out of bounds SHOWN as a fault with its row intact rather than " +
      'dropped or clamped (both axes), a refusal the Pi could not date saying "at an unknown time" instead of ' +
      "printing one off a clock it disowns, and every WAYPOINT_REFUSAL code worded from announce.js's own map so " +
      "a row and the banner that appeared when it happened cannot say different things",
  },
  {
    script: "scripts/check-wifi-diag.ts",
    covers:
      "the wifi logging and the dump builder behind #290, where NetworkManager latched the hotspot profile out of " +
      "autoconnect on 2026-09-19 and sat disconnected for twenty minutes while the Pi — reachable only over that " +
      "very wifi — could not be asked why. The parsing traps first, both captured off the Pi rather than imagined: " +
      "`nmcli -t` escapes the separator INSIDE a value, so a BSSID prints as `CC\\:BA\\:BD\\:34\\:31\\:92` and a naive " +
      '`split(":")` reads six fields out of a three-field row — and an SSID may contain a colon too, which a ' +
      "hotspot rename can produce at any time; and `GENERAL.STATE` is a NUMBER AND A WORD (`100 (connected)`), so " +
      "`Number()` of the whole value is NaN. Then the fold itself, against libnm's own constants read out of " +
      "nm-dbus-interface.h: FAILED (120) and DEACTIVATING (110) are DISCONNECTED and not UNAVAILABLE, because the " +
      "radio worked throughout the 2026-09-19 silence and naming that 'unavailable' names the wrong fault. Then the " +
      "reading the whole feature turns on — the hotspot IS in range and we are NOT on it — which neither half says " +
      "alone. Then the dump: a fixture CARRYING a real-looking PSK must come out with that string absent while the " +
      "setting it sat on is still visible (a redaction test whose input has nothing to redact passes with the " +
      "redactor deleted), and a failed, timed-out or truncated command must say so rather than looking complete. " +
      "Then the rail that a dump is safe to take at any moment: every collected command is a READ, no `connection " +
      "up`, no forced rescan, and never `--show-secrets`. Finally two contracts that are invisible from either side " +
      "on its own — each wifi_* key's bound resolved from its REGISTRY ENTRY rather than spelled, so moving the " +
      "group back to `diag` (where a blank-unit code is silently gated to [0,1] and `wifi_link_state = 3` draws as " +
      "a dead sensor) turns it red; and the poll interval read off src/http/status.ts's own FRESH_MS, because a " +
      '`source: "poll"` signal slower than that window reads dark on a healthy Pi and `live === 0` is what a ' +
      "reader of /status filters on to find a dead source",
  },
  {
    script: "scripts/check-wifi-recover.ts",
    covers:
      "the automatic wifi recovery and the handlebar hold that overrides it (#290). The fault clock first, " +
      "because it has three states and an earlier design had two: a CONNECTED poll clears it, the fault shape " +
      "(disconnected AND the hotspot in the scan) runs it, and EVERYTHING ELSE suspends it — out of range, radio " +
      "unavailable, or an activation of our own in flight. That third arm is the one that bites twice over: a bike " +
      "parked out of range would otherwise bank fault time it never spent trying and fire a ladder on the first " +
      "poll the hotspot reappeared, racing NetworkManager's own autoconnect; and our own `connection up` reads as " +
      "CONNECTING, so without it an attempt would reset the very clock that paces attempts and the backoff could " +
      "never advance. Then the backoff, which is a SAFETY property rather than politeness — every attempt that " +
      "reaches an association failure spends one of `connection.auth-retries`, and exhausting that budget is " +
      "precisely what raises NO_SECRETS and latches the profile, so an over-eager watchdog would create the fault " +
      "it exists to escape — capped rather than growing, and forgiven only by a connection that HOLDS for two " +
      "polls, because one poll of CONNECTED is a flap and forgiving on it would pin the backoff at its floor " +
      "through exactly the flapping episode it should be pacing. Then that the rejoin cadence is NOT the dump " +
      "cadence: at #291's one-dump-per-15-minutes a 20-minute outage would have got a single attempt. Then the " +
      "guard rule — a hold ALWAYS dumps, but while the link is UP the first one leaves it alone and arms a 60 s " +
      "window, so a curious hold cannot drop the link the rider is watching the dashboard on. Then ONE HOLD IS ONE " +
      "ACTION, replayed through the shipped recogniser at the real 29 664 ms press from the ride log — the press " +
      "that nearly disqualified this button — which must fire exactly once where a broken latch fires once per " +
      "50 ms beat. Finally the binding and its evidence: 5000 ms clears the capture archive's 300 ms worst by " +
      "16x and does NOT clear that 29 664 ms one, which is asserted rather than hidden; and the margin that " +
      "governs is 0x400's own worst intra-press frame gap of 160.2 ms against SAMPLE_MAX_AGE_MS, not 0x102's 14 ms",
  },
  {
    script: "scripts/check-write-audit.ts",
    covers:
      "the audit journal's reader \u2014 the only record of what has been done to this motorcycle, and untested " +
      "until 2026-09-08. A power cut leaves the block allocated and the write lost, and U+0000 is not JS " +
      "whitespace, so those bytes reached JSON.parse and threw a STACK TRACE ON EVERY GET AND POST to " +
      "/vcu-write, which the dashboard polls. Three shapes follow and \u00a75 is the fence between them: NULs " +
      "alone are a hole with nothing to recover; NULs then bytes that will not parse are a hole whose " +
      "neighbour was torn too, skipped with one line; and NULs then bytes that DO parse are a hole that ended " +
      "on a record boundary \u2014 the record is KEPT, because skipping it would lower the count of what was " +
      "done to this bike, and the one on this Pi is an ECUReset of both micros. \u26a0 A NUL anywhere but a " +
      "contiguous LEADING run stays an ordinary damaged line, which is what stops this widening into " +
      "\u201cskip anything with a NUL in it\u201d, and salvaged bytes need an `at` and an `action` before " +
      "they count as a record. Each injury is named ONCE PER PROCESS rather than once per request, with a " +
      "second, different injury still getting its own line so the dedupe cannot degenerate into once ever. " +
      "Plus blank lines, ordinary corruption, a torn last line logged rather than warned, the precedence when " +
      "a holed line is also the last one, newest-first order, the limit, an absent journal reading as no " +
      "records rather than an unreadable one, and a round trip through appendAuditRecord carrying the stamp " +
      "read's rawHex. \u26a0 Every section gets its OWN temp directory: the reader's once-per-process key is " +
      "per file and line, so sections sharing one would claim each other's and \u00a73's warning COUNT read " +
      "zero instead of one",
  },
  {
    script: "scripts/check-service-feedback.ts",
    covers: "short visible reasons from refused parameter reads, backup imports and blocked parameter confirmations",
  },
  {
    script: "scripts/check-service-parameters.ts",
    covers:
      "approved Service parameter and CSV flows: exact identities, confirmed active table, engineering units, synchronous operation lock, shared arm/dwell, fresh compare-and-swap, own write/readback response, lost responses, differing backup rows with one write each, status ordering and metadata replacement",
  },
  {
    script: "scripts/check-write-status-split.ts",
    covers:
      "the real runner's compact list plus one named detail: complete listing, list=0 as null, unknown names and payload size; client identity/order checks moved to check-service-parameters.ts",
  },
  {
    script: "scripts/decode-dtc-response.ts",
    covers:
      "ISO-TP reassembly and the OBD-II mode-03 decoder, against a real 80-byte transfer captured 2026-08-04, plus the gapped, oversized, refused and foreign replies they must reject",
  },
  {
    script: "scripts/generate-grafana-dtc.ts",
    args: ["--check"],
    covers:
      "the copy of the DTC table embedded in grafana/dashboards/trouble-codes.json as a SQL VALUES list, its NULL-MIL arm and the queryText that claims to mirror it, plus every prose sentence that states how many codes there are",
  },
  {
    script: "scripts/generate-signal-bounds.ts",
    args: ["--check"],
    covers:
      "the plausibility bounds the dashboard gates every reading against: that public/lib/generated-bounds.js is " +
      "byte-identical to what the `bounds` declared beside each signal in src/can/registry.ts would produce — a " +
      "copy the phone must carry because it has no build step and cannot import a .ts module — and THE RATCHET " +
      "that replaced check-all-view-tiles.ts's KNOWN_UNGATED list: every one of the registry's signals either " +
      "reaches a rule in bounds.js, declares its own bounds, or says which kind of unboundable it is, so a new " +
      "signal cannot be added ungated and render whatever arrives; a stale `unbounded` on a signal that has since " +
      "gained a rule fails too, which is the rot the old list could not see",
  },
];

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectDir = join(__dirname, "..");

const failures: string[] = [];

for (const check of CHECKS) {
  console.log(`\n──── ${check.script} ${"─".repeat(Math.max(0, 74 - check.script.length))}`);
  console.log(`     ${check.covers}\n`);
  const outcome = await runCheck(check);
  if (!outcome.passed) {
    failures.push(`${check.script} — ${outcome.reason}`);
  }
}

console.log("");
if (failures.length > 0) {
  console.error(`FAILED — ${failures.length} of ${CHECKS.length} checks:`);
  for (const failure of failures) {
    console.error(`  ✗ ${failure}`);
  }
  // Not process.exit(): Node's stdio is asynchronous whenever it is a pipe, which it
  // always is under Actions, and exit() abandons whatever is still queued — here, the
  // list naming which check broke, i.e. the only part of a red run worth reading.
  process.exitCode = 1;
} else {
  console.log(`✓ all ${CHECKS.length} checks passed — no bike, no can0, no local-only files`);
}

type CheckOutcome = { passed: true } | { passed: false; reason: string };

/**
 * Runs one check to completion and reports how it went.
 *
 * Output is inherited rather than captured. These scripts print the evidence for what
 * they verified — the 39 decoded trouble codes, the parameters that differ from the
 * variant file — and that is worth having in the log of a run that passed, not only in
 * one that failed.
 */
async function runCheck(check: SelfCheck): Promise<CheckOutcome> {
  // Deliberately no forwarding of *this* process's argv. The checks take different
  // flags, and one of them takes bare arguments: check-vcu-params.ts has --dump <path>,
  // while decode-dtc-response.ts reads its arguments as CAN frames to decode *instead
  // of* the committed capture — which would skip the assertions that make it a check at
  // all. A shared argv would therefore mean something different, and wrong, to each.
  // Run a script directly when you want to pass it something. check.args is the
  // opposite of that: fixed per entry, written down next to what the entry claims to
  // cover, and the same on every run.
  const child = spawn(process.execPath, ["--experimental-strip-types", check.script, ...(check.args ?? [])], {
    cwd: projectDir,
    stdio: "inherit",
  });

  let timedOut = false;
  return await new Promise<CheckOutcome>(resolve => {
    const timer = setTimeout(() => {
      timedOut = true;
      // SIGKILL, not SIGTERM: what this catches is a check blocked on hardware that is
      // not there. It has nothing to unwind, and a process stuck in a bus read is not
      // necessarily in a state to act on a polite signal.
      child.kill("SIGKILL");
    }, CHECK_TIMEOUT_MS);

    child.on("error", error => {
      clearTimeout(timer);
      resolve({ passed: false, reason: `could not be started: ${error.message}` });
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        resolve({ passed: false, reason: `no verdict within ${CHECK_TIMEOUT_MS / 1000} s — killed` });
        return;
      }
      if (signal !== null) {
        resolve({ passed: false, reason: `killed by ${signal}` });
        return;
      }
      resolve(code === 0 ? { passed: true } : { passed: false, reason: `exited ${code}` });
    });
  });
}
