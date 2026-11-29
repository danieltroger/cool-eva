# Keep awake

Keep awake holds standard diagnostic sessions open with tester-present on A9 and A8 for 30, 90 or 180 minutes (90 by default). It is expected to keep the bike and the Pi's logging on after key-off, and is untested from cool-eva ([#402](https://github.com/danieltroger/cool-eva/issues/402)). It uses standard sessions on stock bikes; no modification is required.

1. Park, turn the key on, leave drive mode and unplug the charger.
2. Open More → Service → Service actions. Choose a duration, arm Keep awake, then confirm it.
3. Turn the key off. The Pi should keep logging even if the phone disconnects.
4. Tap Stop keep-awake when finished, or leave it to expire at the chosen duration.

The hold ends on Stop, expiry, process exit, three seconds without an A9 reply, or a fresh motion reading. Non-zero wheel speed counts as motion. Pushing or rolling the bike ends the hold only if the bike still reports speed with the key off, which the first bike test will show. Stale or missing speed/drive readings do not end it. Nothing resumes after a restart. After the hold ends, the sessions lapse in about 2.5 seconds and the bike is free to power down normally with the key off.

The hold owns the bus lease. Parameter reads and writes, SOC-limit reads/writes, charge-current and stop-charge actions, CAN restart, app restart and update are refused until it ends. Ordinary OBD polling and telemetry logging continue. Plugging in during a hold does not end it; Stop remains available. If a charger is plugged in during a hold, automatic charge-current reduction is also refused.

The Pi sends `10 81` to A9 then A8, followed by `3E` to each in that order every 500 ms. It re-sends `10 81` to a controller that has not answered for 1.5 seconds. It sends no security unlock, parameter write or closing frame. `POST /keep-awake?action=start|stop` uses the dashboard's usual mutation header and JSON content type. WebSocket system status carries `keepAwake.remainingMs` only during a hold; the dashboard uses the server's five-second heartbeat.

Record the first bike test in #402: whether the Pi stays on, what else stays on, standing power draw, time to power down after Stop, faults, and whether leaving the key on still reaches the bike's ordinary inactivity timeout.
