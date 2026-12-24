# Felicity IVEM6048-II — Modbus register map

Inverter: Felicity Solar IVEM6048-II (48 V, 6 kW, off-grid), RS232 on the RJ45 port,
Modbus RTU 9600 8N1, slave 1, holding registers (FC3). Generator on the GEN port, no utility
grid. Batteries: 2× Felicity FLA48100 (LiFePO4) in parallel. PV: one string.

How this map is built: `tools/modbus_scan.py discover` finds every address that answers;
`snapshot` + `diff` under controlled changes (generator, load, day/night, an LCD setting)
gives the meaning. Nothing is ever written to the inverter from these tools. Raw scan files
stay on the HA host (`/config/felicity_scans`) and are not committed; this file records only
conclusions and the reasoning behind them.

Status: **confirmed** (checked against a known physical value, or in use in HA and plausible),
**probable** (fits the evidence, one more test would settle it), **unknown**.
Type `u16`/`s16`/`u32` (u32 = two registers, high word first); value = raw × scale.

Values in the discover map are single reads taken while HA was polling, so a few are
replies to HA's own requests (4388 was one). Trust snapshots (block reads) for values.

## Address space (discover 2026-12-21)

2926 registers answer; 151 single hits were rejected as collisions (exception 2 when read
again). Everything else returns exception 2.

| Region (hex) | Decimal | Regs | Content | Notes |
|---|---|---|---|---|
| 0x0BB7–0x0CBA | 2999–3258 | 260 | mostly unused | Almost all 0xFFFE (−2, "not supported" filler); 3 registers with data (3127, 3136, 3205) |
| 0x1100–0x1195 | 4352–4501 | 150 | **realtime status** | Mode, battery, output, AC input, PV, temperatures, BMS, energy counters. 4502+ do not exist |
| 0x11FE–0x1224 | 4606–4644 | 39 | **battery system / BMS** | Limits, BMS V/I/SoC/SoH, pack count, cell min/max voltage and temperature |
| 0x12D0 | 4816 | 1 | frequency? | Same reading as 4371 |
| 0x2100–0x2167 | 8448–8551 | 104 | **settings (R/W)** + clock | 8505–8507 is the inverter clock |
| 0x3100–0x3183 | 12544–12675 | 132 | mostly unused | 0xFFFE filler with a few small values |
| 0x4200–0x4233 | 16896–16947 | 52 | version info? | A repeated pair of values looks like firmware ids; compare with the LCD version screen |
| 0x5100–0x5116 | 20736–20758 | 23 | identity | 20740–20750 hold the serial number as ASCII (2 chars per register) |
| 0x6000–0x6016 | 24576–24598 | 23 | BMS request mirror | Same charge/discharge limits as 4403–4407 and 4608–4611 |
| 0xC078 | 49272 | 1 | — | Isolated, reads 0; ignore unless it changes |
| 0xD000–0xD7CF | 53248–55247 | 2000 | mostly empty | ~98 % zeros. Log/history buffer? Watch in diffs |
| 0xF800–0xF841 | 63488–63553 | 66 | settings / limits mirror | Repeats values from 8453–8465 and 4640–4644 |
| 0xFD00–0xFD17 | 64768–64791 | 24 | echo | Each register returns its own address. Ignore |
| 0xFFCD–0xFFFF | 65485–65535 | 51 | zeros | Ignore |

4501 also returns its own address (echo), like 0xFD00.

## Realtime block 0x1100–0x1195

| Dec | Hex | Name | Type | Scale | Unit | R/W | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| 4352 | 0x1100 | ? (device type?) | u16 | | | R | unknown | Small constant |
| 4353 | 0x1101 | operating_mode | u16 | enum | | R | confirmed | In HA |
| 4354 | 0x1102 | charge_stage | u16 | enum | | R | probable | Felicity-Inverter-Monitor: battery charging stage |
| 4355 | 0x1103 | inverter_fault_code | u16 | | | R | confirmed | In HA |
| 4356 | 0x1104 | ? (warning bits?) | u16 | bits | | R | unknown | Large value with many bits set; watch in diffs |
| 4360 | 0x1108 | battery_voltage | u16 | 0.01 | V | R | confirmed | In HA |
| 4361 | 0x1109 | battery_current | s16 | 1 | A | R | confirmed | In HA; × battery V ≈ 4362 |
| 4362 | 0x110A | battery_power | s16 | 1 | W | R | confirmed | In HA; positive while charging |
| 4363 | 0x110B | battery_soc | u16 | 1 | % | R | confirmed | In HA; can differ from the BMS SoC in 4624 |
| 4364 | 0x110C | output_voltage | u16 | 0.1 | V | R | confirmed | In HA |
| 4365 | 0x110D | output_current | u16 | 0.1 | A | R | confirmed | In HA |
| 4366 | 0x110E | output_frequency | u16 | 0.01 | Hz | R | confirmed | In HA |
| 4367 | 0x110F | load_power | u16 | 1 | W | R | confirmed | In HA |
| 4368 | 0x1110 | load_apparent_power | u16 | 1 | VA | R | confirmed | In HA; equals 4364 × 4365 |
| 4369 | 0x1111 | ac_output_voltage | u16 | 0.1 | V | R | probable | fsolar + Felicity-Inverter-Monitor; equals 4364 |
| 4370 | 0x1112 | ? | u16 | | | R | unknown | Small value that steps slowly (7 → 8 within a minute); moves with 4398 |
| 4371 | 0x1113 | ? frequency | u16 | 0.01 | Hz | R | probable | Reads ≈ 60.00 with the generator off |
| 4372 | 0x1114 | ? | | | | R | unknown | 0 so far |
| 4373 | 0x1115 | ? active power (copy of 4382) | u16 | 1 | W | R | probable | Equal to 4382 in every snapshot |
| 4374 | 0x1116 | ? apparent power (copy of 4383) | u16 | 1 | VA | R | probable | Equal to 4383 in every snapshot |
| 4375 | 0x1117 | ac_input_voltage | u16 | 0.1 | V | R | confirmed | In HA |
| 4376 | 0x1118 | ac_input_current? | u16 | 0.1? | A? | R | unknown | 0 with generator off; between AC-in V and Hz. **Test with generator on** |
| 4377 | 0x1119 | ac_input_frequency | u16 | 0.01 | Hz | R | confirmed | In HA |
| 4378 | 0x111A | ac_input_power? | | | | R | unknown | 0 with generator off; candidate |
| 4379 | 0x111B | ? | u16 | 0.1? | V? | R | unknown | Read 230.4 once and 0 later, both with generator off |
| 4380 | 0x111C | ? | | | | R | unknown | 0 with generator off; candidate for AC input |
| 4381 | 0x111D | ? | | | | R | unknown | 0 with generator off; candidate for AC input |
| 4382 | 0x111E | ? active power | s16 | 1 | W | R | probable | fsolar "load power", Felicity-Inverter-Monitor "AC output active power"; not equal to 4367 |
| 4383 | 0x111F | ? apparent power | u16 | 1 | VA | R | probable | fsolar "AC output apparent power"; not equal to 4368 |
| 4384 | 0x1120 | load_percentage | u16 | 1 | % | R | confirmed | In HA |
| 4385 | 0x1121 | transformer_temperature | s16 | 1 | °C | R | confirmed | In HA |
| 4386 | 0x1122 | inverter_temperature | s16 | 1 | °C | R | confirmed | In HA |
| 4387 | 0x1123 | battery_temperature | s16 | 1 | °C | R | confirmed | In HA |
| 4388 | 0x1124 | bus_voltage | u16 | 0.1 | V | R | probable | fsolar; ≈ 420 V in snapshots (plausible DC bus). The small value in the discover map was a reply to an HA poll of 4387 |
| 4390 | 0x1126 | pv_voltage | u16 | 0.1 | V | R | confirmed | In HA |
| 4391 | 0x1127 | ? | | | | R | unknown | |
| 4392 | 0x1128 | charger_battery_voltage | u16 | 0.01 | V | R | probable | Equals 4360 |
| 4393 | 0x1129 | pv_current | s16 | 0.1 | A | R | confirmed | In HA |
| 4394 | 0x112A | pv_power | s16 | 1 | W | R | confirmed | In HA; equals 4390 × 4393 |
| 4395 | 0x112B | scc_temperature | s16 | 1 | °C | R | confirmed | In HA |
| 4396 | 0x112C | scc_charge_mode | u16 | enum | | R | probable | fsolar |
| 4398–4399 | 0x112E–0x112F | ? | u16 | | | R | unknown | **Not** a 32-bit counter: 4398 steps 6 → 7 → 8 while 4399 drifts ± a few units around 3830 |
| 4400 | 0x1130 | bms_flags | u16 | bits | | R | confirmed | In HA; bit0 comm, bit1 version, bit2 forced charge, bit3 charge stopped, bit4 discharge stopped |
| 4401 | 0x1131 | bms_connect_count | u16 | | | R | probable | fsolar |
| 4402 | 0x1132 | bms_soc | u16 | 1 | % | R | probable | fsolar; equals 4363 |
| 4403 | 0x1133 | bms_cv_voltage | u16 | 0.1 | V | R | probable | fsolar; equals 8482 |
| 4404 | 0x1134 | bms_float_voltage | u16 | 0.1 | V | R | probable | fsolar; equals 8483 |
| 4405 | 0x1135 | bms_cutoff_voltage | u16 | 0.1 | V | R | probable | fsolar |
| 4406 | 0x1136 | bms_max_charge_current | u16 | 0.1 | A | R | confirmed | In HA; drops near full charge (BMS tapering) |
| 4407 | 0x1137 | bms_max_discharge_current | u16 | 0.1 | A | R | confirmed | In HA |
| 4408 | 0x1138 | bms_fault_code | u16 | | | R | confirmed | In HA |
| 4411–4412 | 0x113B–0x113C | pv_energy_total | u32 | 1 | Wh | R | probable | Rises with PV: +4 Wh in 60 s at ≈ 250 W PV. Same value in 4413–4414 |
| 4413–4414 | 0x113D–0x113E | pv_energy_total (copy) | u32 | 1 | Wh | R | probable | Equal to 4411–4412 |
| 4415–4416 | 0x113F–0x1140 | pv_energy_month? | u32 | 1 | Wh | R | probable | Rises at the same rate as the PV total; size fits ~21 days of PV. Confirm at the month rollover |
| 4417–4418 | 0x1141–0x1142 | pv_energy_today | u32 | 1 | Wh | R | probable | Rises at the PV rate; +346 Wh in ~47 min matches the PV readings. Confirm it resets at midnight |
| 4427–4428 | 0x114B–0x114C | load_energy_total? | u32 | 1 | Wh | R | probable | +2 Wh in 60 s at ≈ 100 W load, and kept rising while the battery was charging (so not battery discharge). Same value in 4429–4430 |
| 4429–4430 | 0x114D–0x114E | load_energy_total (copy) | u32 | 1 | Wh | R | probable | Equal to 4427–4428 |
| 4431–4432 | 0x114F–0x1150 | load_energy_month? | u32 | 1 | Wh | R | probable | Same rate as 4427–4428; month-sized value |
| 4433–4434 | 0x1151–0x1152 | load_energy_today? | u32 | 1 | Wh | R | probable | Same rate as 4427–4428; confirm it resets at midnight. The AC test separates load from AC-input energy |
| 4441–4443 | 0x1159–0x115B | pv2 V/A/W | | 0.1/0.1/1 | | R | probable | fsolar; 0 (one string only) |
| 4444 | 0x115C | ? | | | | R | unknown | |
| 4453–4456 | 0x1165–0x1168 | generator port V/A/Hz/W | | 0.1/0.1/0.01/1 | | R | unknown | In HA. Names from fsolar; 0 with the generator off. The generator is on the GEN port since December 2026: confirm with it running |
| 4457–4460 | 0x1169–0x116C | smart load V/A/Hz/W | | 0.1/0.1/0.01/1 | | R | unknown | fsolar; 0 |
| 4461 | 0x116D | smart_port_mode | u16 | enum | | R | unknown | fsolar: 0 generator input, 1 smart load; reads a value outside that list |
| 4462–4500 | 0x116E–0x1194 | | | | | R | unknown | All zero |
| 4501 | 0x1195 | echo | | | | R | ignore | Returns its own address |

## Battery system 0x11FE–0x1224

| Dec | Hex | Name | Type | Scale | Unit | R/W | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| 4606–4607 | 0x11FE–0x11FF | ? (BMS protocol/type?) | u16 | | | R | unknown | Small constants |
| 4608 | 0x1200 | battery_charge_voltage_limit | u16 | 0.1 | V | R | confirmed | In HA |
| 4609 | 0x1201 | battery_discharge_voltage_limit | u16 | 0.1 | V | R | confirmed | In HA |
| 4610 | 0x1202 | battery_max_charge_current_limit | u16 | 0.1 | A | R | probable | fsolar; equals 4406 |
| 4611 | 0x1203 | battery_max_discharge_current_limit | u16 | 0.1 | A | R | probable | fsolar; equals 4407 |
| 4612 | 0x1204 | battery_system_fault_code | u16 | | | R | confirmed | In HA |
| 4613 | 0x1205 | battery_system_status | u16 | bits? | | R | probable | fsolar |
| 4620 | 0x120C | bms_battery_current | s16 | 0.1 | A | R | confirmed | In HA |
| 4621 | 0x120D | bms_battery_voltage | u16 | 0.01 | V | R | confirmed | In HA |
| 4622 | 0x120E | ? battery voltage | u16 | 0.01 | V | R | unknown | Equals 4621 |
| 4624 | 0x1210 | bms_soc | u16 | 0.1 | % | R | probable | fsolar; a few points off the inverter's own SoC (4363) |
| 4625 | 0x1211 | battery_soh | u16 | 0.1 | % | R | confirmed | In HA |
| 4626–4627 | 0x1212–0x1213 | battery capacity? | u32 | 0.001? | Ah? | R | unknown | Reads exactly 100000 = 100.000 Ah, one FLA48100 |
| 4628 | 0x1214 | ? | u16 | | | R | unknown | |
| 4629 | 0x1215 | battery_pack_count? | u16 | 1 | | R | probable | Reads 2: two packs in parallel |
| 4633 | 0x1219 | cell_voltage_max | u16 | 0.001 | V | R | probable | LiFePO4 cell range; 16 × value ≈ pack voltage; falls with 4621 while discharging |
| 4634 | 0x121A | cell_voltage_max_index? | u16 | | | R | unknown | |
| 4635 | 0x121B | cell_voltage_min | u16 | 0.001 | V | R | probable | Slightly below 4633; falls with 4621 |
| 4636 | 0x121C | cell_voltage_min_index? | u16 | | | R | unknown | |
| 4637 | 0x121D | cell_temperature_max | u16 | 0.1 | °C | R | probable | Close to battery temperature (4387) |
| 4638 | 0x121E | cell_temperature_max_index? | u16 | | | R | unknown | |
| 4639 | 0x121F | cell_temperature_min | u16 | 0.1 | °C | R | probable | Slightly below 4637 |
| 4640–4644 | 0x1220–0x1224 | ? | u16 | | | R | unknown | Same five values appear at 63542–63546 |

## Settings 0x2100–0x2167 (R/W — written only from the settings form, never from the scan tools)

| Dec | Hex | Name | Type | Scale | Unit | R/W | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| 8448–8452 | 0x2100–0x2104 | ? calibration | u16 | | | ? | unknown | Values around 2048 (ADC offsets?) |
| 8453–8465 | 0x2105–0x2111 | ? | | | | ? | unknown | Several repeat in 0xF800 |
| 8473 | 0x2119 | ? | u16 | | | ? | unknown | |
| 8479 | 0x211F | battery_cutoff_voltage | u16 | 0.1 | V | R/W | confirmed | In HA. Reads 0: probably unused in lithium/BMS mode (8493 = LiFePO4) |
| 8482 | 0x2122 | battery_bulk_voltage | u16 | 0.1 | V | R/W | confirmed | In HA |
| 8483 | 0x2123 | battery_float_voltage | u16 | 0.1 | V | R/W | confirmed | In HA |
| 8488 | 0x2128 | output_voltage_setting | u16 | 0.1 | V | R/W | probable | Reads 230.0 V nominal |
| 8489 | 0x2129 | output_frequency | u16 | enum | | R/W | probable | fsolar: 0 = 50 Hz, 1 = 60 Hz; matches the 60 Hz output |
| 8490 | 0x212A | output_source_priority | u16 | enum | | R/W | confirmed | 0 Utility, 1 Solar, 2 SBU |
| 8491 | 0x212B | application_mode | u16 | enum | | R/W | probable | fsolar: 0 APL, 1 UPS |
| 8492 | 0x212C | charge_source_priority | u16 | enum | | R/W | confirmed | 1 Solar, 2 Solar+Utility, 3 Only solar |
| 8493 | 0x212D | battery_type | u16 | enum | | R/W | probable | fsolar: 3 = LiFePO4, which is what it reads |
| 8494 | 0x212E | max_charge_current | u16 | 1 | A | R/W | confirmed | In HA |
| 8495 | 0x212F | ? | u16 | 1 | A? | ? | unknown | Equals 8494 |
| 8496 | 0x2130 | max_ac_charge_current | u16 | 1 | A | R/W | confirmed | In HA |
| 8497 | 0x2131 | buzzer | u16 | enum | | R/W | probable | fsolar |
| 8498 | 0x2132 | ? | u16 | | | ? | unknown | |
| 8499 | 0x2133 | overload_restart | u16 | enum | | R/W | probable | fsolar |
| 8500 | 0x2134 | over_temperature_restart | u16 | enum | | R/W | probable | fsolar |
| 8501 | 0x2135 | lcd_backlight | u16 | enum | | R/W | probable | fsolar |
| 8503 | 0x2137 | overload_to_bypass | u16 | enum | | R/W | probable | fsolar |
| 8504 | 0x2138 | battery_cutoff_soc | u16 | 1 | % | R/W | probable | In the HA settings form; fsolar 0–90 step 5. Check against the LCD |
| 8505 | 0x2139 | clock year/month | u16 | hi = YY, lo = MM | | R | confirmed | Decoded to the scan's date and time |
| 8506 | 0x213A | clock day/hour | u16 | hi = DD, lo = hh | | R | confirmed | |
| 8507 | 0x213B | clock minute/second | u16 | hi = mm, lo = ss | | R | confirmed | Two snapshots 84 s apart decode 84 s apart |
| 8508 | 0x213C | ? | u16 | | | ? | unknown | |
| 8511 | 0x213F | back_to_utility_soc | u16 | 1 | % | R/W | probable | In the HA settings form |
| 8512 | 0x2140 | back_to_battery_soc | u16 | 1 | % | R/W | probable | In the HA settings form |
| 8513 | 0x2141 | ? | u16 | | | ? | unknown | |
| 8518 | 0x2146 | smart_load_cutoff_voltage? | u16 | 0.1 | V | ? | probable | 540 = LCD program 35 default (54 V) |
| 8519 | 0x2147 | smart_load_min_soc? | u16 | 0.1 | % | ? | probable | 600 while the app shows "Intelligent Load Minimum Output SOC" 60 % |
| 8523–8526 | 0x214B–0x214E | battery equalization: voltage, time, timeout, interval | u16 | 0.1/1/1/1 | V/min/min/days | ? | probable | 584/60/120/30 = LCD programs 41–44 defaults |
| 8534 | 0x2156 | back_to_charge_voltage | u16 | 0.1 | V | R/W | probable | fsolar + Felicity-Inverter-Monitor |
| 8536 | 0x2158 | ? | u16 | | | ? | unknown | |
| 8537 | 0x2159 | back_to_discharge_voltage | u16 | 0.1 | V | R/W | probable | fsolar + Felicity-Inverter-Monitor |
| 8540 | 0x215C | ? | u16 | | | ? | unknown | |
| 8544–8545 | 0x2160–0x2161 | ? | u16 | | | ? | unknown | |
| 8547 | 0x2163 | generator_max_power | u16 | 0.1 | kW | R/W | confirmed | App "Maximum Power of Generator" 2 → 4 kW moved it 20 → 40 (2026-12-24). GEN port; LCD generator page item 03 |
| 8548 | 0x2164 | generator_charging | u16 | enum | | R/W | confirmed | App "Generator Charging Enable" Enable → Disable moved it 1 → 0 (2026-12-24). GEN port; LCD generator page item 02 |
| 8549 | 0x2165 | ? | u16 | | | ? | unknown | Reads 1 |

## Other blocks

| Dec | Hex | Name | Status | Evidence |
|---|---|---|---|---|
| 3205 | 0x0C85 | ? battery voltage ×0.01 | unknown | Only non-filler value in its area; close to 4360 |
| 4816 | 0x12D0 | ? frequency ×0.01 | unknown | Equals 4371 |
| 16896–16907 | 0x4200–0x420B | version info? | unknown | Compare with the LCD version screen |
| 20740–20750 | 0x5104–0x510E | serial_number (ASCII, 2 chars/reg) | probable | Decodes as ASCII; compare with the label (value not recorded here) |
| 24576–24585 | 0x6000–0x6009 | BMS request mirror | probable | Same limits as 4403–4407 |
| 63488–63553 | 0xF800–0xF841 | settings / limits mirror | unknown | |

## References

- fsolar_esphome (IVEM6048-II map): github.com/luizcorreia/fsolar_esphome
- Felicity-Inverter-Monitor (C#, RS232): github.com/dj-nitehawk/Felicity-Inverter-Monitor —
  reads only 0x1101–0x112A and 0x211F–0x2159
