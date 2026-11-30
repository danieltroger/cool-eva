# Charge fuse model

The pure module in `src/charge/limits/fuse.ts` models the Eaton Bussmann 100FE from its maker's published melting curve. It does not command the bike. Its public allowance is **`max(75 A, model allowance)`**: the 75 A floor is the owner's choice, accepting additional fuse ageing rather than letting the model reduce charging below that value.

## Model and assumptions

Three exponential thermal modes (about 13 s, 205 s and 1,972 s) retain ordered current history. The rated loss is 23 W at 100 A; heating proportional to current to the power 2.3 and applying ambient derating to the transient heat budget are modelling assumptions. Heat is relative to nominal cold melting, not a measured element temperature. `appendFuseSample` folds a held current and duration exactly; zero-current pauses cool the retained history instead of resetting it.

For stationary charging, the assumed local air is the higher of the true hottest pack reading and the bike's outside reading minus its 5.7 °C stopped offset. Local fuse air and terminal temperatures are unmeasured. The enclosed aluminium mounting and its conductors do not establish terminal cooling. The 15% reserve is an empirical operating choice, not an installation rating or a fatigue-life prediction.

The temperature factor is `Kt = 1 − 0.005 × (T − 20)`, capped at 1 below 20 °C, with the raw allowance zero above 100 °C.

The raw model takes `lookAheadSeconds` from one control decision period, `AUTO_TICK_MS / 1000`, currently 60 seconds. The live limit and forecast use the same period; the fuse module has no default. It checks both the interval endpoint and interior heat peaks. A warming air estimate can move its target below retained heat: the recovery branch withdraws the peak without a one-tick cut. A separate melting guard remains in the raw calculation. The owner's floor takes precedence over all of these reductions; the public allowance is 75 A when both temperature readings are missing, either reading is unusable, or retained heat is unusable, while one missing temperature reading leaves the model using the other usable reading.

The control recalculates the fuse allowance every decision period, including while another input's fault prevents a current increase, so a falling fuse allowance can still reduce current. The look-ahead assumes another decision after that period. With a 100 A ceiling and fixed air at 45 °C, a request held for five minutes instead can reach about 27% above the operating budget and about 73% of the melting guard. A longer held request spends more of the reserve; it does not change the owner's floor.

| Assumed fuse air | Fresh one-period allowance | Continuous model before the floor |
| ---------------- | -------------------------: | --------------------------------: |
| 20 °C            |                about 132 A |                              85 A |
| 45 °C            |                about 115 A |                        about 74 A |

In this model, sustained 75 A corresponds to relative heat about 0.34, below the melting guard of about 0.48 at 58 °C. This distinguishes the operating reserve from melting; it does not establish repeated-cycle life. No fatigue factor is added to the allowance.

`seededFuseHistory(temperature)` starts each mode at the continuous-load equilibrium for that temperature, before the floor; if no usable temperature is available or the continuous allowance is zero, it uses the 20 °C equilibrium. This prevents a service restart from treating an already loaded fuse as electrically cold and handing out fresh peaks. History stays in memory; it is not persisted. Above about 43 °C the continuous model is below the floor anyway.

## Validation and sources

`scripts/check-fuse-limit.ts` keeps 41 nominal curve points inline, from 30 to 10,000 seconds, and requires modelled cold melting current within 1% of each. It also pins the rounded fresh and continuous allowances above and checks the floor with missing temperature, derating and retained heat. This validates the numerical fit and policy, not the actual temperature or lifetime of the installed fuse.

The [100FE data sheet, Technical Data 720024](https://www.eaton.com/content/dam/eaton/products/electrical-circuit-protection/bussmann-iec-high-speed-semi-conductors-fuses/bussmann-iec-british-standard-high-speed-fuses/eaton-bussmann-series-ct-et-fe-eet-fee-fm-fmm-mt-mmt-fuses-datasheet-720024.pdf) supplies the 100 A/23 W values and page-8 time-current curve. Eaton's [high-speed fuse application guide 10507](https://www.eaton.com/content/dam/eaton/products/electrical-circuit-protection/fuses/bussmann-series-high-speed-fuses/bus-ele-an-10507-hsf.pdf) discusses temperature and conductor corrections, preloading, a 10% current tolerance on published curves, and cyclic ageing. The engineering fit is tighter than that published tolerance; the curve itself is not exact.

## Exposure without the control and rollback

With the control stopped or switched off for a charge, no fuse allowance is commanded. The bike can retain its last current selection; losing the control must not be assumed to restore 80 A. The table assumes the fan is running and 100 A is selected and offered by the station, using the hottest pack reading as fuse air until the pack reaches the 58 °C release to 14 A. The Pi drives the fan: if the control stops, the fan may stop too, so the pack and assumed fuse air can heat faster and these timings do not apply to that case.

| Start pack / true air | Model melting edge before release | Pack reaches 58 °C |
| --------------------- | --------------------------------- | -----------------: |
| 25 / 20 °C            | 21.6 min, +56 SOC points          |           29.4 min |
| 35 / 25 °C            | 18.0 min, +47 SOC points          |           22.8 min |
| 45 / 30 °C            | 13.6 min, +35 SOC points          |           14.0 min |
| 50 / 35 °C            | Not reached before release        |            8.7 min |

The fuse temperature proxy matters: using outside air instead keeps 100 A below the model's edge at air temperatures below about 30 °C. This is an uncertainty, not evidence that the pack-temperature assumption is correct.

**Rollback:** set `MAX_DC_CHG_CURRENT` back to **80 A before rolling back to a version without the integrated fuse control**. Raising it to 100 A follows a full DC charge at parameter 80 with that control operating; the parameter change is separate from adding this pure module.
