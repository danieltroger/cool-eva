# Recorded DC charging fixtures

`scripts/fixtures/dc-charges.json.gz` contains charging measurements for replaying the bike's measured-cell voltage taper, pack thermal model and automatic current control. Load it with `loadDcChargeFixtures()` from `scripts/dc-charge-fixtures.ts`; it returns `DcChargeSession[]` using asynchronous decompression and rejects invalid gzip, JSON or session envelopes.

The fixture contains 37 sessions with neutral IDs `dc-01` through `dc-37`, 8,272 voltage samples and 19,096 integration samples in 42 thermal blocks. Dates contain only the calendar day. `durationMs` and every `atMs` are milliseconds relative to the beginning of that session; fractional milliseconds preserve temperature transitions. Times never resume from zero inside a merged session.

## Measured series

Names and units follow [the signal registry](../src/can/registry.ts). `null` means the reading was unavailable; missing reported temperatures, dial events and control inputs are not inferred.

| Series                       | Unit | Meaning                                                                    |
| ---------------------------- | ---- | -------------------------------------------------------------------------- |
| `pack_a`                     | A    | Measured pack current; positive during charging, negative during discharge |
| `soc`                        | %    | Battery state of charge                                                    |
| `batt_temp_hi`               | °C   | True hottest pack temperature                                              |
| `batt_temp_lo`               | °C   | True coldest pack temperature                                              |
| `batt_temp_hi_vcu`           | °C   | Hottest temperature reported to the bike's VCU/dash                        |
| `batt_temp_lo_vcu`           | °C   | Coldest temperature reported to the bike's VCU/dash                        |
| `cell_max_mv`                | mV   | Measured highest cell voltage                                              |
| `coolant_in`                 | °C   | Coolant entering the battery                                               |
| `ambient_temp`               | °C   | Ambient temperature sensor reading                                         |
| `fan_duty_pct`               | %    | Commanded radiator fan duty; the fan has no speed sensor                   |
| `fast_dc_target_a`           | A    | Current the bike requests from the DC charger                              |
| `fast_dc_limit_a`            | A    | The limit in force this second on the charge-manager frame                 |
| `fast_dc_limit_max_a`        | A    | Configured DC current ceiling that bounds the bike's dial                  |
| `dc_charge_limit_selected_a` | A    | Last observed DC current setting selected on the bike's dial               |
| `charge_manager_state`       | byte | Charge-manager state code; `0x23` is the DC charging state                 |

`fast_dc_limit_a` is not a station maximum or proof of which constraint binds. See [charge-manager.md](charge-manager.md#b0-cm_dc_max_curr--a-limit-put-on-trial-and-kept). Dial readings are events, held only within their charge segment; an absent event remains unknown.

## Replay structure

`samples` keeps the native same-time current, cell voltage, true/reported temperature and request observations. Coolant/fan readings use the preceding observation in the same thermal block; ambient and charge state use observations from the same service run. No hold crosses a service run boundary. Other fields retain their recorded sampling and missing values.

`segmentElapsedMs` and `segmentRemainingMs` give each sample's position inside its original continuous charge segment, relative durations rather than timestamps. `currentGapMs` is the interval between the raw pack-current events bracketing the sample, or `null` when a bracket is missing. These let a voltage replay omit starts, stops and long observation gaps without retaining source identifiers.

`parameters` contains only `targetMillivolts` (`CELL_TARGET_DC`), `overshootMillivolts` (`CHG_OVERSHOOT_DC`) and `currentGain` (`FCHG_CURRENT_GAIN`) from the latest preceding parameter read. It is `null` before a read is available. A read establishes those values at that read, not proof that a later unobserved edit did not occur; inferred historical settings are not substituted.

Parameters are available for 25 sessions. Of the voltage samples, 7,377 have reported temperatures; 5,754 have request, live limit, configured ceiling and charge state; 3,492 have a dial setting. Inlet coolant is available on 8,267 samples, fan duty on 5,749, and ambient temperature on all 8,272.

`thermalBlocks` retains the native integration grid and temperature edges separately from `samples`. Each block has `initial` hottest/coldest temperatures and inlet coolant, plus `samples` carrying `atMs`, SOC, true temperatures, inlet, fan duty and `rmsCurrentAmps`. The latter is derived interval RMS current in amperes. Multiply its square by the interval duration to preserve the measured current-squared integral up to the next sample. It is separate from measured `pack_a`.

A new block begins after an observation gap or service restart. Do not integrate between blocks. Non-null initial temperatures seed or reset the model; null initial temperatures at an adjacent service restart carry the previous modeled temperatures while restarting the coolant projection. A block's initial inlet uses its first sample's reading when available; otherwise it reuses the session's starting inlet reading, which can be minutes old in later blocks. `outsideCelsius` is the thermal replay's outside-air estimate from ambient temperature minus 5.7 °C, not a replacement for the recorded `ambient_temp` series.

The data does not include a training/validation split or model predictions. Replay acceptance belongs to the checks for the voltage taper, thermal limits and automatic current control; the loader checks only the session envelope. Sensor plausibility remains the consumer's responsibility.

## Removed information

The export is an allowlist of charging measurements and relative replay metadata. It removes absolute timestamps, time of day, location/coordinates, speed, odometer readings, device and original recording identifiers, serials, addresses, network names, station names and the undecoded station-power byte. Only neutral session IDs and day-only dates appear as string values. The gzip header has no filename, comment or creation timestamp.
