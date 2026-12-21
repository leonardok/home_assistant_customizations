# Felicity IVEM6048-II — Modbus register map

Inverter: Felicity Solar IVEM6048-II (48 V, 6 kW, off-grid), RS232 on the RJ45 port,
Modbus RTU 9600 8N1, slave 1, holding registers (FC3). Generator (9 kW) on the AC input,
no utility grid. Batteries: 2× Felicity FLA48100 in parallel. PV: 4 × 610 W, one string.

How this map is built: `tools/modbus_scan.py discover` finds every address that answers;
`snapshot` + `diff` under controlled changes (generator, load, day/night, an LCD setting)
gives the meaning. Nothing is ever written to the inverter from these tools.

Status: **confirmed** (checked against a known physical value or in use in HA and plausible),
**probable** (fits the evidence, one more test would settle it), **unknown**.
Type `u16`/`s16`; value = raw × scale.

## Address space (discover 2026-12-21 09:43)

`map_20261221_0943.csv`: 2926 registers answer; 151 single hits were rejected as collisions
(they returned exception 2 when read again). Everything else returns exception 2.

| Region (hex) | Decimal | Regs | First reading | Notes |
|---|---|---|---|---|
| 0x0BB7–0x0CBA | 2999–3258 | 260 | unknown | Starts one below 3000. Candidates: product info, statistics or a second view of realtime data |
| 0x1100–0x1195 | 4352–4501 | 150 | **realtime status** | Main block (mode, battery, output, AC input, PV, temperatures, BMS). Ends at 4501: 4502/4509 (AC input current/power in fsolar_esphome) do not exist here |
| 0x11FE–0x1224 | 4606–4644 | 39 | **battery system / BMS** | 4608/4609 voltage limits, 4612 fault, 4620/4621 BMS I/V, 4625 SoH |
| 0x12D0 | 4816 | 1 | unknown | Isolated register; re-check |
| 0x2100–0x2167 | 8448–8551 | 104 | **settings (R/W)** | 8479–8512 known from fsolar_esphome; 8534/8537 back-to-charge/discharge V |
| 0x3100–0x3183 | 12544–12675 | 132 | unknown | Candidates: energy counters (daily/total kWh), extended settings |
| 0x4200–0x4233 | 16896–16947 | 52 | unknown | |
| 0x5100–0x5116 | 20736–20758 | 23 | unknown | |
| 0x6000–0x6016 | 24576–24598 | 23 | unknown | |
| 0xC078 | 49272 | 1 | unknown | Isolated register; re-check |
| 0xD000–0xD7CF | 53248–55247 | 2000 | unknown | Large uniform block; likely a history/event log or memory window. Check whether values change between snapshots before diffing it |
| 0xF800–0xF841 | 63488–63553 | 66 | unknown | Candidates: firmware version, serial number (ASCII) |
| 0xFD00–0xFD17 | 64768–64791 | 24 | unknown | |
| 0xFFCD–0xFFFF | 65485–65535 | 51 | unknown | Runs to the end of the address space |

## Realtime block 0x1100–0x1195

| Dec | Hex | Name | Type | Scale | Unit | R/W | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| 4353 | 0x1101 | operating_mode | u16 | 1 | | R | confirmed | In HA (`felicity_modo`) |
| 4354 | 0x1102 | charge_stage | u16 | 1 | | R | probable | Felicity-Inverter-Monitor: battery charging stage |
| 4355 | 0x1103 | inverter_fault_code | u16 | 1 | | R | confirmed | In HA |
| 4360 | 0x1108 | battery_voltage | u16 | 0.01 | V | R | confirmed | In HA |
| 4361 | 0x1109 | battery_current | s16 | 1 | A | R | confirmed | In HA |
| 4362 | 0x110A | battery_power | s16 | 1 | W | R | confirmed | In HA |
| 4363 | 0x110B | battery_soc | u16 | 1 | % | R | confirmed | In HA |
| 4364 | 0x110C | output_voltage | u16 | 0.1 | V | R | confirmed | In HA (fsolar: "inverter voltage") |
| 4365 | 0x110D | output_current | u16 | 0.1 | A | R | confirmed | In HA |
| 4366 | 0x110E | output_frequency | u16 | 0.01 | Hz | R | confirmed | In HA |
| 4367 | 0x110F | load_power | u16 | 1 | W | R | confirmed | In HA |
| 4368 | 0x1110 | load_apparent_power | u16 | 1 | VA | R | confirmed | In HA |
| 4369 | 0x1111 | ac_output_voltage | u16 | 0.1 | V | R | probable | fsolar_esphome + Felicity-Inverter-Monitor |
| 4370 | 0x1112 | ? | | | | R | unknown | Generator off: 7 |
| 4371 | 0x1113 | ? (frequency?) | u16 | 0.01? | Hz? | R | unknown | Generator off: 6001 |
| 4372 | 0x1114 | ? | | | | R | unknown | Generator off: 0 |
| 4373 | 0x1115 | ? | | | | R | unknown | Generator off: 101 |
| 4374 | 0x1116 | ? | | | | R | unknown | Generator off: 161 |
| 4375 | 0x1117 | ac_input_voltage | u16 | 0.1 | V | R | confirmed | In HA |
| 4376 | 0x1118 | ac_input_current? | u16 | 0.1? | A? | R | unknown | Generator off: 0. Between AC-in V and Hz; fsolar reads 4375 as a 3-register block. Test with generator on |
| 4377 | 0x1119 | ac_input_frequency | u16 | 0.01 | Hz | R | confirmed | In HA |
| 4378 | 0x111A | ac_input_power? | | | | R | unknown | Generator off: 0. Candidate |
| 4379 | 0x111B | ? (nominal V?) | u16 | 0.1? | V? | R | unknown | Generator off: 2304 |
| 4380 | 0x111C | ? | | | | R | unknown | Generator off: 0. Candidate for AC input |
| 4381 | 0x111D | ? | | | | R | unknown | Generator off: 0. Candidate for AC input |
| 4382 | 0x111E | load_power (2)? | s16 | 1 | W | R | probable | 98 with ~load; fsolar "load power", Felicity-Inverter-Monitor "AC output active power" |
| 4383 | 0x111F | load_apparent_power (2)? | u16 | 1 | VA | R | probable | 161; fsolar "AC output apparent power" |
| 4384 | 0x1120 | load_percentage | u16 | 1 | % | R | confirmed | In HA |
| 4385 | 0x1121 | transformer_temperature | s16 | 1 | °C | R | confirmed | In HA |
| 4386 | 0x1122 | inverter_temperature | s16 | 1 | °C | R | confirmed | In HA |
| 4387 | 0x1123 | battery_temperature | s16 | 1 | °C | R | confirmed | In HA |
| 4388 | 0x1124 | bus_voltage | u16 | 0.1 | V | R | probable | fsolar_esphome |
| 4390 | 0x1126 | pv_voltage | u16 | 0.1 | V | R | confirmed | In HA |
| 4393 | 0x1129 | pv_current | s16 | 0.1 | A | R | confirmed | In HA |
| 4394 | 0x112A | pv_power | s16 | 1 | W | R | confirmed | In HA |
| 4395 | 0x112B | scc_temperature | s16 | 1 | °C | R | confirmed | In HA |
| 4396 | 0x112C | scc_charge_mode | u16 | 1 | | R | probable | fsolar_esphome |
| 4400 | 0x1130 | bms_flags | u16 | bits | | R | confirmed | In HA; bit0 comm, bit1 version, bit2 forced charge, bit3 charge stopped, bit4 discharge stopped |
| 4401 | 0x1131 | bms_connect_count | u16 | 1 | | R | probable | fsolar_esphome |
| 4402 | 0x1132 | bms_soc | u16 | 1 | % | R | probable | fsolar_esphome |
| 4403 | 0x1133 | bms_cv_voltage | u16 | 0.1 | V | R | probable | fsolar_esphome |
| 4404 | 0x1134 | bms_float_voltage | u16 | 0.1 | V | R | probable | fsolar_esphome |
| 4405 | 0x1135 | bms_cutoff_voltage | u16 | 0.1 | V | R | probable | fsolar_esphome |
| 4406 | 0x1136 | bms_max_charge_current | u16 | 0.1 | A | R | confirmed | In HA |
| 4407 | 0x1137 | bms_max_discharge_current | u16 | 0.1 | A | R | confirmed | In HA |
| 4408 | 0x1138 | bms_fault_code | u16 | 1 | | R | confirmed | In HA |
| 4441–4443 | 0x1159–0x115B | pv2 V/A/W | | 0.1/0.1/1 | | R | probable | fsolar_esphome; expected 0 (one string) |
| 4453–4456 | 0x1165–0x1168 | generator port V/A/Hz/W | | 0.1/0.1/0.01/1 | | R | unknown | fsolar_esphome; the generator here is on the AC input, so expect 0 |
| 4457–4460 | 0x1169–0x116C | smart load V/A/Hz/W | | 0.1/0.1/0.01/1 | | R | unknown | fsolar_esphome |
| 4461 | 0x116D | smart_port_mode | u16 | enum | | R | unknown | fsolar_esphome: 0 generator input, 1 smart load |
| 4496–4501 | 0x1190–0x1195 | ? | | | | R | unknown | 4501 = 4501, 4500 = EQ stage (fsolar). 4502+ do not exist |

## Battery system 0x11FE–0x1224

| Dec | Hex | Name | Type | Scale | Unit | R/W | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| 4608 | 0x1200 | battery_charge_voltage_limit | u16 | 0.1 | V | R | confirmed | In HA |
| 4609 | 0x1201 | battery_discharge_voltage_limit | u16 | 0.1 | V | R | confirmed | In HA |
| 4610 | 0x1202 | battery_max_charge_current_limit | u16 | 0.1 | A | R | probable | fsolar_esphome |
| 4611 | 0x1203 | battery_max_discharge_current_limit | u16 | 0.1 | A | R | probable | fsolar_esphome |
| 4612 | 0x1204 | battery_system_fault_code | u16 | 1 | | R | confirmed | In HA |
| 4613 | 0x1205 | battery_system_status | u16 | 1 | | R | probable | fsolar_esphome |
| 4620 | 0x120C | bms_battery_current | s16 | 0.1 | A | R | confirmed | In HA |
| 4621 | 0x120D | bms_battery_voltage | u16 | 0.01 | V | R | confirmed | In HA |
| 4624 | 0x1210 | bms_soc | u16 | 0.1 | % | R | probable | fsolar_esphome |
| 4625 | 0x1211 | battery_soh | u16 | 0.1 | % | R | confirmed | In HA |

## Settings 0x2100–0x2167 (R/W — written only from the settings form, never from the scan tools)

| Dec | Hex | Name | Type | Scale | Unit | R/W | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| 8479 | 0x211F | battery_cutoff_voltage | u16 | 0.1 | V | R/W | confirmed | In HA |
| 8482 | 0x2122 | battery_bulk_voltage | u16 | 0.1 | V | R/W | confirmed | In HA |
| 8483 | 0x2123 | battery_float_voltage | u16 | 0.1 | V | R/W | confirmed | In HA |
| 8489 | 0x2129 | output_frequency | u16 | enum | | R/W | probable | fsolar: 0 = 50 Hz, 1 = 60 Hz |
| 8490 | 0x212A | output_source_priority | u16 | enum | | R/W | confirmed | 0 Utility, 1 Solar, 2 SBU |
| 8491 | 0x212B | application_mode | u16 | enum | | R/W | probable | fsolar: 0 APL, 1 UPS |
| 8492 | 0x212C | charge_source_priority | u16 | enum | | R/W | confirmed | 1 Solar, 2 Solar+Utility, 3 Only solar |
| 8493 | 0x212D | battery_type | u16 | enum | | R/W | probable | fsolar: 0 AGM, 1 Flood, 2 User, 3 LiFePO4 |
| 8494 | 0x212E | max_charge_current | u16 | 1 | A | R/W | confirmed | In HA |
| 8496 | 0x2130 | max_ac_charge_current | u16 | 1 | A | R/W | confirmed | In HA |
| 8497 | 0x2131 | buzzer | u16 | enum | | R/W | probable | fsolar |
| 8499 | 0x2133 | overload_restart | u16 | enum | | R/W | probable | fsolar |
| 8500 | 0x2134 | over_temperature_restart | u16 | enum | | R/W | probable | fsolar |
| 8501 | 0x2135 | lcd_backlight | u16 | enum | | R/W | probable | fsolar |
| 8503 | 0x2137 | overload_to_bypass | u16 | enum | | R/W | probable | fsolar |
| 8504 | 0x2138 | battery_cutoff_soc | u16 | 1 | % | R/W | probable | In the HA settings form; fsolar 0–90 step 5 |
| 8511 | 0x213F | back_to_utility_soc | u16 | 1 | % | R/W | probable | In the HA settings form; fsolar 5–95 step 5 |
| 8512 | 0x2140 | back_to_battery_soc | u16 | 1 | % | R/W | probable | In the HA settings form; fsolar 10–100 step 5 |
| 8534 | 0x2156 | back_to_charge_voltage | u16 | 0.1 | V | R/W | probable | fsolar + Felicity-Inverter-Monitor |
| 8537 | 0x2159 | back_to_discharge_voltage | u16 | 0.1 | V | R/W | probable | fsolar + Felicity-Inverter-Monitor |

## References

- fsolar_esphome (IVEM6048-II map): github.com/luizcorreia/fsolar_esphome
- Felicity-Inverter-Monitor (C#, RS232): github.com/dj-nitehawk/Felicity-Inverter-Monitor —
  reads only 0x1101–0x112A and 0x211F–0x2159
