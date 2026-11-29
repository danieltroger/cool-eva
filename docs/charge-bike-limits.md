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

The limits are observed on the bike and checked by replaying them against the ride log. The replay check compares the taper against the bike's request on voltage-bound recorded samples from 2026-08-19, with a mean absolute error threshold of 0.5 A. This uses measured cell voltage; estimating a future cell voltage is outside this module.
