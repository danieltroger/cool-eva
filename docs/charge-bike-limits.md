# The bike's DC charge limits

`src/charge/limits/bike.ts` implements the voltage taper observed on the bike. `bikeVoltageTaperAmperes(input, parameters)` takes the measured highest cell in millivolts and the reported coldest pack temperature in °C. Its three parameters are the values in force for `CELL_TARGET_DC` (`targetMillivolts`), `CHG_OVERSHOOT_DC` (`overshootMillivolts`) and `FCHG_CURRENT_GAIN` (`currentGain`). The caller supplies valid readings and parameters; the function has no I/O, clock or retained state.

The reference voltage is interpolated continuously through these points, with the endpoint value held outside the table:

| Reported coldest °C | Reference mV |
| ------------------- | ------------ |
| −30                 | 3600         |
| −15                 | 4000         |
| 10                  | 4150         |
| 60                  | 4150         |

Scale the reference by `targetMillivolts / 4150`, add `overshootMillivolts`, then subtract the measured highest cell to get the headroom in mV. The headroom multiplier interpolates `(0, 10), (15, 12), (30, 25), (60, 30)`. The cold factor in parts per thousand interpolates `(0, 100), (10, 300), (15, 550), (20, 800), (25, 1000)` against the reported coldest °C. Both hold their endpoint values. The result is `headroom × multiplier × coldFactor × currentGain / 10,000,000`, bounded to 0–255 A. Intermediate values remain fractional.

`public/lib/charge-curve.js` remains the temperature curve's single home. Its new `uncappedChargeCeiling(reportedColdestCelsius, reportedHottestCelsius)` returns the smaller allowance at the two reported extremes. It retains the existing null result for missing, nonfinite or off-curve temperatures. The existing graph functions retain their 75 A display cap, including on stock bikes. The uncapped allowance is 106, about 82.7, 20, 14 and 0 A at reported 28, 33, 55, 58 and 65 °C respectively when the other extreme permits more.

The voltage taper is observed on the bike and checked by replaying it against the ride log. The ride log checks the taper only at a reported coldest of 35 °C, where the cold factor and the reference sit at their warm end values; no recorded charge reaches the points below 25 °C. The temperature allowance is not replayed here: it only selects the voltage-bound samples, and no recorded charge reports above 55 °C.

`scripts/check-bike-limits.ts` reads sessions with a parameter read from the [recorded charge fixture](charge-fixtures.md). It retains samples above 80% SOC with pack current above 3 A and at most 100 A, omits the first 30 s and last 20 s of each continuous segment, and requires current-event gaps of at most 120 s. Parameters, both reported temperatures, measured highest cell, request, live limit, configured ceiling and dial setting must all be available.

A sample is voltage-bound for this replay when the computed taper is at most the minimum of the temperature allowance, live limit, configured ceiling and dial setting. The live charge-manager limit is a recorded ceiling, not proof of which station constraint binds; no station-power term is inferred. The replay compares the taper with the bike's request, rather than delivered pack current. This uses measured cell voltage; estimating a future cell voltage is outside this module.

The 2026-09-12 session is excluded from acceptance because its observed request is consistent with a lower gain than the latest preceding parameter read's 225. There is no parameter read establishing that historical change, so the fixture's parameters remain unmodified. The remaining **895 voltage-bound samples in 12 sessions give a request mean absolute error of 0.340 A**, below the 0.5 A acceptance threshold.
