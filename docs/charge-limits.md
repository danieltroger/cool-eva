# Battery charge limits

The pure functions in `src/charge/limits/` are an engineering model of this pack and coolant loop. They return pack amperes, read no clocks or telemetry, and do not command the bike. The caller supplies physically valid, fresh readings. The model is not a cell manufacturer's charge specification.

`platingLimitAmperes(coldestCelsius, stateOfChargePercent)` uses the coldest true reading and an estimated onset table, with a fixed 0.8 margin. The table interpolates over 17/30/40/47 °C and 20/40/60/75/85/95% charge; below 17 °C the onset divides by 1.25 per 10 °C. Below −15 °C it permits no charging. Its onset scale and extrapolations are engineering judgements, not measured plating thresholds for this pack.

`heatLimitAmperes(input)` replans a decreasing-current profile to arrive just below 58 °C at the target. It shoots through the temperature-dependent model with a 57.99 °C projection endpoint. At or past the target it returns the current that holds 58 °C; at or above 58 °C it instead allows recovery over two minutes. Its largest return is the 400 A search bound. That means this limit is not binding, not that the bike or wiring permits 400 A. The projected fan state stays at the supplied `fanOn` value; a fan-off input receives fan-off cooling.

`tooHot(hottestCelsius)` is absent (`null`) below 65 °C and returns zero at or above it. `composeLimits(values)` takes a nonempty list of numeric allowances and returns `{ amps, bindingId }`; the first minimum wins a tie. Omit absent limits from that list. Its named IDs cover the battery model and the external bike, fuse, temperature-hold and rider allowances, without implementing those other limits here.

## Pack and loop model

The pack is 81 groups in series, each two 32 Ah cells in parallel: 64 Ah. `pack-model.ts` exposes its thermal relations and the coldest/hottest rise ratio, 0.39/0.55, for a forward simulation.

| Quantity                                   |                      Model value |
| ------------------------------------------ | -------------------------------: |
| Pack heat capacity                         |                          82 kJ/K |
| Heating at the 47 °C reference             |               0.000114 °C/min/A² |
| Pack-to-inlet conductance                  |                         15.1 W/K |
| Radiator conductance, fan on / off         |                     26.2 / 6 W/K |
| Initial coolant departure from equilibrium | decays with 12 min time constant |

The hottest derivative is `0.000114 × I² × R(T)/R(47) − (15.1 × 60/82000) × (T − Tin)`, in °C/min. The fan affects the coolant, not that pack-to-inlet term. The resistance table covers 22–52.5 °C; outside it a fixed-plus-activated relation supplies both resistance and its slope. The coolant's equilibrium is the pack/radiator conductance split toward true outside air. `coolantInletAtMinutes` adds the initial measured coolant departure with its 12-minute decay. Its outside input is true air, not the bike's stopped air reading; a caller using that reading subtracts the observed 5.7 °C offset.

## Validation and limits of the evidence

`scripts/check-charge-limits.ts` checks twenty numerical references, cooler-never-more plating, hotter-never-more heat, and the named minimum over a grid. The recorded-charge thermal replay uses the [shared charge fixture](charge-fixtures.md); it replays measured current rather than judging the model by the current it selected itself.

The replay processes all 37 sessions in 42 thermal blocks, preserving the measured current-squared integral through interval RMS current. It starts from recorded pack/inlet temperatures and outside air, uses the fan-on coolant projection, and never integrates across a missing interval or service restart. Supplied initial temperatures reset the model; an adjacent restart without fresh initial temperatures carries the previous prediction while restarting the coolant projection. Across the 34 continuous visits, hottest end-temperature mean absolute error is **1.440 °C**, checked against a **1.5 °C** maximum. The three discontinuous visits are replayed by block but excluded from that whole-visit endpoint aggregate because their missing current cannot be reconstructed. This is regression validation on the recorded collection, not an independent holdout estimate.

The model follows extremal tab-board thermistor readings, not measured cell-core temperatures or whole-pack calorimetry. Readings are whole degrees, the coldest-rise ratio is approximate, and retained internal heat is not separately identified. No recorded charge reaches above 55 °C: the 58 °C target and 65 °C stop are extrapolations, not validated high-temperature observations. The fan-off conductance remains a judgement because the recorded off-fan charging coverage is small. A good final temperature can conceal a poor interior trajectory. These assumptions belong alongside any subsequent refit.
