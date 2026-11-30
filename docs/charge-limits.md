# Battery charge limits

The pure functions in `src/charge/limits/` are an engineering model of this pack and coolant loop. They return pack amperes, read no clocks or telemetry, and do not command the bike. The caller supplies physically valid, fresh readings. Non-finite numeric inputs to plating, heat or the temperature stop return 0 A; finite sentinels still require the caller's physical-range gate. The model is not a cell manufacturer's charge specification.

`platingLimitAmperes(coldestCelsius, stateOfChargePercent)` uses the coldest true reading and an estimated onset table, with a fixed 0.8 margin. The table interpolates over 17/30/40/47 °C and 20/40/60/75/85/95% charge; below 17 °C the onset divides by 1.25 per 10 °C. Below −15 °C it permits no charging. Its onset scale and extrapolations are engineering judgements, not measured plating thresholds for this pack.

`heatLimitAmperes(input)` replans a decreasing-current profile to arrive just below 58 °C at the target. It shoots through the temperature-dependent model with a 57.99 °C projection endpoint. At or past the target it returns the current that holds 58 °C; at or above 58 °C it instead allows recovery over two minutes. Its largest return is the 400 A search bound. That means this limit is not binding, not that the bike or wiring permits 400 A. The projected fan state stays at the supplied `fanOn` value; a fan-off input receives fan-off cooling.

`tooHot(hottestCelsius)` is absent (`null`) below 65 °C and returns zero at or above it, or for a non-finite reading. `composeLimits(values)` takes a nonempty list of numeric allowances and returns `{ amps, bindingId }`; each non-finite allowance is treated as 0 A with its own ID, and the first minimum wins a tie. Omit absent limits from that list. Its named IDs cover the battery model and the external bike, fuse, temperature-hold and rider allowances, without implementing those other limits here.

## Pack and loop model

The pack is 81 groups in series, each two 32 Ah cells in parallel: 64 Ah. `pack-model.ts` exposes its thermal relations. The constants have different evidence behind them:

| Quantity | Model value | Source or derivation |
| --- | --: | --- |
| Pack capacity | 64 Ah | Two parallel cells at the cell specification's nominal 32 Ah; a normalization, not measured usable capacity. |
| Pack heat capacity | 82 kJ/K | 162 cells × specified 0.505 kg × assumed 1.0 kJ/(kg·K), rounded from 81.81 kJ/K; an estimate, not calorimetry. |
| Heating coefficient | 0.000114 °C/min/A² | Fit to 74 five-minute recorded DC windows, normalized by `R(T)/R(47 °C)`. |
| Heating resistance reference | 47 °C | Reference chosen for that fit; interpolation gives 65.05 mΩ. |
| Pack-to-inlet conductance | 15.1 W/K | Recorded-current/temperature fit with measured coolant: 15.13 W/K rounded; thermistor response, not measured heat flow. |
| Radiator conductance, fan on | 26.2 W/K | Fit to recorded inlet, pack and outside temperatures: 26.19 W/K rounded. |
| Radiator conductance, fan off | 6 W/K | Engineering judgement; too little independent fan-off charging to identify it. |
| Initial coolant relaxation | 12 min | Same coolant-trace fit: 12.04 min rounded. This includes retained loop heat, not a measured liquid heat capacity. |
| Recovery time | 2 min | Engineering policy for returning an overshoot toward 58 °C, not fitted to a cooling experiment. |
| Heat target / projection margin / stop | 58 / 0.01 / 65 °C | Fixed engineering policy; 57.99 °C is the target minus numerical headroom, not a separately measured boundary. |
| Plating lower cut | −15 °C | Lower charging temperature stated in the cell specification, adopted as a cut. |
| Plating margin | 0.8 | Engineering judgement applied to estimated onset, whose scale is uncertain by about ±30%. |
| Cold onset divisor | 1.25 per 10 K below 17 °C | Engineering extrapolation below the onset table, not measured cold-pack plating thresholds. |

The three coolant/transfer values fitted above used 19 recorded continuous visits. The hottest derivative is `0.000114 × I² × R(T)/R(47) − (15.1 × 60/82000) × (T − Tin)`, in °C/min; 60 converts seconds to minutes. The fan affects the coolant, not that pack-to-inlet term. The coolant's equilibrium is the pack/radiator conductance split toward true outside air. `coolantInletAtMinutes` adds the initial measured coolant departure with its 12-minute decay. Its outside input is true air, not the bike's stopped air reading; a caller using that reading subtracts the observed 5.7 °C stopped-sensor offset.

### Resistance and onset tables

Resistance anchors are rounded pack voltage/current regression results, including interconnects and wiring; [measurement method and temperature bins](pack-resistance.md). The 22 °C anchor represents the coarser 20–24 °C observations.

| Temperature, °C |  22 | 27.5 | 32.5 | 37.5 | 42.5 | 47.5 | 52.5 |
| --------------- | --: | ---: | ---: | ---: | ---: | ---: | ---: |
| Resistance, mΩ  | 135 |  115 |   95 |   81 |   70 | 64.5 |   61 |

Between the anchors, resistance and slope are piecewise linear. At and outside the end temperatures, the engineering fit to the same measured trend is `R(T) = 50 + 11 × exp[6430 × (1/(T + 273.15) − 1/325.65)]` mΩ. The fitted fixed term is 50 mΩ, the activated term is 11 mΩ at the 325.65 K (52.5 °C) reference, and the fitted activation scale is 6430 K. These are effective fit parameters, not separately measured components. The 273.15 offset is the Celsius-to-kelvin conversion. Extrapolation outside the measured range is not independent validation.

The onset axes and C-rates below are engineering judgements for this pack's coldest reading and SOC, not a measured onset map or a manufacturer's charging table. The 85/95% rows extend the falling high-SOC margin. Both axes interpolate linearly and hold their end values; the separate cold divisor and lower cut then apply.

| SOC, % | 17 °C | 30 °C | 40 °C | ≥47 °C |
| ------ | ----: | ----: | ----: | -----: |
| 20     |   1.4 |   1.9 |   2.3 |    2.6 |
| 40     |   1.2 |   1.7 |   2.0 |    2.3 |
| 60     |   1.0 |   1.4 |   1.7 |    1.9 |
| 75     |   0.8 |   1.1 |   1.4 |    1.6 |
| 85     |   0.6 |   0.8 |   1.0 |    1.2 |
| 95     |   0.4 |  0.55 |   0.7 |    0.8 |

## Validation and limits of the evidence

`scripts/check-charge-limits.ts` checks 21 numerical references, including a point below the −15 °C cut, conservative non-finite fallbacks, cooler-never-more plating, more-remaining-charge-never-more heat, and the named minimum over a grid. Its hotter-never-more heat property holds the inlet at **pack temperature minus 6 °C**; it does not assert that property for an independently fixed inlet. The recorded-charge thermal replay uses the [shared charge fixture](charge-fixtures.md); it replays measured current rather than judging the model by the current it selected itself.

The replay processes all 37 sessions in 42 thermal blocks, preserving the measured current-squared integral through interval RMS current. It starts from recorded pack/inlet temperatures and outside air, uses the fan-on coolant projection, and never integrates across a missing interval or service restart. Supplied initial temperatures reset the model; an adjacent restart without fresh initial temperatures carries the previous prediction while restarting the coolant projection. Across the 34 continuous visits, hottest end-temperature mean absolute error is **1.440 °C**, checked against a **1.5 °C** maximum. The three discontinuous visits are replayed by block but excluded from that whole-visit endpoint aggregate because their missing current cannot be reconstructed. This is regression validation on the recorded collection, not an independent holdout estimate.

The model follows extremal tab-board thermistor readings, not measured cell-core temperatures or whole-pack calorimetry. Readings are whole degrees, and retained internal heat is not separately identified. No recorded charge reaches above 55 °C: the 58 °C target and 65 °C stop are extrapolations, not validated high-temperature observations. The fan-off conductance remains a judgement because the recorded off-fan charging coverage is small. A good final temperature can conceal a poor interior trajectory. These assumptions belong alongside any subsequent refit.

The cell datasheet specifies a fast-charge ceiling of 1.10C (70.4 A for this 64 Ah pack), only between 25 and 35 °C. The ride log measured 91% of DC charging time above 30 A outside those fast-charge conditions.

With whole-degree readings, the two-minute recovery is usually a cut: at 59 °C the heat limit is 0 A unless inlet coolant is below about 13.7 °C (at 60 °C it would need below about −30.5 °C). Cooling must exceed `(T − 58)/2` °C/min before any heating current is allowed, so ordinary warm inlet readings cannot provide the requested recovery rate.

With inlet held fixed, a hotter pack can receive **more** heat allowance because the inferred radiator sink becomes colder. Past the target, with fan on and inlet at 40 °C, pack readings 55/56/57/58 °C give 42.89/43.35/43.81/44.26 A. A whole-degree pack step while the inlet has not changed can therefore raise the allowance; the coupled-inlet monotonicity check is not a guarantee against that model behaviour.

## Forecast

`forecastCharge(input)` is a pure generator of `{ soc, amps, limitId }`, using 0.5-minute steps and a shortened final interval. It copies the supplied fuse history, folds its own current into that copy, and advances the hottest reading through the same pack/coolant model. Plating, heat, too hot, fuse, the bike and rider ceilings, and the bike's uncapped temperature allowance form its named minimum. Fan cooling stays on. Inputs are a validated snapshot; `outsideCelsius` is the stopped outside reading, corrected by 5.7 °C for the coolant model (the fuse applies its own correction).

| Quantity | Model value | Source or derivation |
| --- | --: | --- |
| Coldest/hottest rise ratio | 0.39/0.55 | Observed °C/min rates at 65–75 A; applying their ratio at all currents and during cooling is judgement. |
| Stopped outside offset | 5.7 °C | Observed stopped-sensor offset to true air; also applied by the fuse model. |

The coldest reading follows that fraction of each hottest-reading change and cannot exceed it. The caller supplies `reportedTemperatureClamp` as `{ ceilingCelsius, releaseCelsius }` from the bike's configuration, or null for no clamp. Below the supplied true-hottest release, both modelled reported extremes are capped at the supplied ceiling; at or above release both true readings pass through. A cold reading alone cannot reveal the configured clamp. Omitting a clamp that the bike uses makes the forecast read long: the cold reference takes 42.2 minutes without it versus 36.4 with the 28 °C ceiling and 58 °C release.

The line ends at the existing 88% taper knee or the bike's lower SOC limit (0 means off), or where a zero allowance prevents further charging. Past 88% the bike's voltage taper, which the forecast leaves out, sets the current. A fixed four-hour horizon bounds computation to 480 half-minute intervals (at most 481 points), even when current is too small to advance SOC. `forecastMinutesToTarget(samples, target, liveBindingId)` integrates charge/current along the samples, including a fractional interval. It returns null beyond the line, including the horizon, or when the measured voltage taper is already binding (`nearlyFull`).

The forecast omits the measured temperature hold, station limitation and voltage taper. It assumes the station delivers the requested current; a cold pack whose voltage taper binds below the knee can therefore take longer. It draws no prediction past the knee. The generator has no timers, I/O or scheduling: its consumer can advance about ten steps, yield to the event loop, then continue, once per control tick.

`scripts/check-charge-forecast.ts` checks the reference starts and binding sequences, 0.5-minute versus 0.1-minute resolution within 0.25 minute, both ceilings, an initially warm loop, cold starts with and without the clamp, release, zero-current termination, the step horizon, the knee and lower bike limit, and null minutes beyond the line or with a binding voltage taper.

The numerical references below start at 10% SOC with a target of 80%, fan on, empty fuse history, both ceilings at 100 A and a 28 °C reporting ceiling releasing at 58 °C. The starting inlet is at equilibrium with true outside air. These are model regression cases, not measured charge durations; the mild case includes the fuse throughout.

| Start hottest/coldest/true outside, °C | 0.1-minute reference, min | 0.5-minute forecast, min | Minute tolerance |
| -------------------------------------- | ------------------------: | -----------------------: | ---------------: |
| Mild: 30/28/20                         |                    32.772 |                   32.734 |               ±1 |
| Hot: 45/42/32                          |                    41.134 |                   41.186 |             ±0.2 |
| Cold: 17/15/10                         |                    36.396 |                   36.279 |               ±1 |
