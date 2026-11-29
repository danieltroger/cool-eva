# CAN 0x121 — cruise set-speed acknowledgements

From Daniel's AI agent, 29 November 2026.

`cruise_set_speed_kmh` logs the last confirmed cruise setting in whole km/h. It comes from acknowledgements on `0x121`, decoded by `src/can/cruise.ts`. The same identifier also carries charge settings, so the opcode and reply shape matter.

| Reply bytes, zero-based   | Meaning                                                        |
| ------------------------- | -------------------------------------------------------------- |
| `1B FF AA SS 00 00 00 00` | Speed captured on arming or SET; `SS` is the set speed in km/h |
| `1D FF SS 00 00 00 00 00` | Cruise adjusted; `SS` is the resulting set speed in km/h       |

These are **events, not periodic broadcasts**. While cruise stays armed, the setting holds between events. The registry declares it `onDemand`, with no deadband, so every observed change is logged and silence between acknowledgements is not treated as a failed sensor. The setting is not filled from road speed.

## Capture evidence

The comparison uses nine locally stored CAN captures spanning 4 August through 18 September 2026. Eight older captures contain 245 cruise replies; the September capture adds three. No overlapping duplicate copies were included.

- **43/43 set acknowledgements** follow a matching `0x120` request and report a setting within **1 km/h** of the last independent `0x410` type-3 speed sample. That sample is at most **63.837 ms** old: 23 are exact, 20 differ by one.
- **37/43 set replies follow ON/OFF arming**, and the other **6/43 follow a SET press**. Arming itself captures the speed; a separate SET press is not required.
- **205/205 adjustment acknowledgements** equal the preceding confirmed setting plus the requested step: **103 increases and 102 decreases**, all exactly **1 km/h**. Every adjustment occurs while the captured cruise-armed flag is set.
- **248/248 replies** have DLC 8, the separator and zero tail shown above, and a matching request **0.257–8.455 ms** earlier. Reported settings span **40–147 km/h**.

For example, the September capture has two independent set events reporting 129 km/h and a later increase reporting 130 km/h. The first older sequence captures 92 km/h on arming, then reports 93 and 94 during the SET hold; another reports 57, 56, then a new setting of 50. Those sequences distinguish a selected value from instantaneous speed or a counter.

The setting is on the **`dash_speed_kmh` scale**: **43/43** set replies agree with that channel within 1 km/h, versus only **2/43** with `speed_can_kmh`. Overlaying it on `speed_can_kmh` would make held cruise appear below its setting. The different speed scales are documented in [CAN 0x410](can-0x410.md).

## Limits and rejected interpretations

- Cancelling cruise produces no zero-setting acknowledgement in the inspected intervals. The last setting can therefore remain after cancellation. Use `cruise_active` separately; this reading never claims the bike is regulating.
- Only whole km/h is reported. Bytes 4–7 are zero in all 248 replies.
- `0x120` is the request, not confirmation, and is not decoded as a setting. Other opcodes, a changed separator and a nonzero tail are ignored. No unsuccessful reply was observed.
- Plausibility bounds remain **30–160 km/h**; they are **not derived from these captures**, which span **40–147 km/h**. A structurally valid out-of-range value remains a raw reading and reaches the dashboard fault gate; it is never clamped.

`scripts/check-cruise-decode.ts` replays all 248 captured request/reply pairs from `scripts/captured-cruise-replies.ts`.
