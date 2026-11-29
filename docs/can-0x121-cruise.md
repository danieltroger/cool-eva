# CAN 0x121 — cruise set-speed acknowledgements

From Daniel's AI agent, 29 November 2026.

`cruise_set_speed_kmh` logs the last confirmed cruise setting in whole km/h. It comes from acknowledgements on `0x121`, decoded by `src/can/cruise.ts`. The same identifier also carries charge settings, so the opcode and reply shape matter.

| Reply bytes, zero-based   | Meaning                                                  |
| ------------------------- | -------------------------------------------------------- |
| `1B FF AA SS 00 00 00 00` | Cruise set; `SS` is the reported set speed in km/h       |
| `1D FF SS 00 00 00 00 00` | Cruise adjusted; `SS` is the resulting set speed in km/h |

These are **events, not periodic broadcasts**. A setting remains useful between events. The registry declares it `onDemand`, with no deadband, so every observed change is logged and an old acknowledgement is not treated as a failed sensor. After a logger restart the value is absent until another acknowledgement arrives. It is not filled from road speed.

## Capture evidence

The comparison uses nine locally stored CAN captures spanning 4 August through 18 September 2026. Eight older captures contain 245 cruise replies; the September capture adds three. No overlapping duplicate copies were included.

- **43/43 set acknowledgements** follow a matching `0x120` request and report a setting within **1 km/h** of the last independent `0x410` type-3 speed sample. That sample is at most **63.837 ms** old: 23 are exact, 20 differ by one.
- **205/205 adjustment acknowledgements** equal the preceding confirmed setting plus the requested step: **103 increases and 102 decreases**, all exactly **1 km/h**. Every adjustment occurs while the captured cruise-armed flag is set.
- **248/248 replies** have DLC 8, the separator and zero tail shown above, and a matching request **0.257–8.455 ms** earlier. Reported settings span **40–147 km/h**.

For example, the September capture has two independent set events reporting 129 km/h and a later increase reporting 130 km/h. The first older sequence reports 92 km/h, then 93 and 94; another reports 57, 56, then a new setting of 50. Those sequences distinguish a selected value from instantaneous speed or a counter.

The speed comparison deliberately uses the independent `dash_speed_kmh` channel, not `speed_can_kmh`: the two speed channels have different scales, documented in [CAN 0x410](can-0x410.md). Calling the selected setting a road-speed measurement would introduce the same discrepancy into a replay.

The September full capture contains two armed intervals. The four inspected November windows and the inspected August garage capture contain none. These negative windows are not counted as additional cruise validation.

## Limits and rejected interpretations

- Cancelling cruise produces no zero-setting acknowledgement in the inspected intervals. The last setting can therefore remain after cancellation. Use `cruise_active` separately; this reading never claims the bike is regulating.
- Only the whole-km/h value is available in these acknowledgements. They cannot recover a fractional internal target or the controller's integral.
- The non-speed tail is zero in all 248 replies. No separate controller-demand reading is justified by this frame. `throttle_pct` already records blended demand on `0x109`; it is not the controller's independent request.
- `0x120` is the request, not confirmation, and is not decoded as a setting. Other opcodes, a changed separator, a nonzero tail, and unsuccessful replies are ignored. An unobserved `0x1C` layout is deliberately not added by analogy.
- Plausibility bounds are **30–160 km/h**, the cruise operating range, rather than the observed extrema. A structurally valid out-of-range value remains a raw reading and reaches the dashboard fault gate; it is never clamped.

`scripts/check-cruise-decode.ts` replays all 248 captured request/reply pairs from `scripts/captured-cruise-replies.ts`. It checks the steps against the independent requests, the initial settings against the separate speed channel, exact example values, framing rejection, existing charge decoding, the receive filter, registry, event metadata and bounds. Constructed invalid frames exercise rejection only; they are not evidence of an observed message shape.
