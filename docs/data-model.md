# Data Model

Column reference for the GridDB containers used by the Aquarium Monitor. The schema is defined in [`apps/native-bridge/python/init_schema.py`](../apps/native-bridge/python/init_schema.py); `npm run init` creates these containers and refuses incompatible schemas without deleting data.

All container names begin with `AQUARIUM_CONTAINER_PREFIX` (default `aquarium_demo`), for example `aquarium_demo_alerts`.

References between containers (such as `equipment.tank_id`) are kept by the app; GridDB does not enforce them.

## Containers

| Suffix | Type | Purpose |
| --- | --- | --- |
| `tanks` | Collection | Tank metadata (zone, name, profile, enabled) |
| `profiles` | Collection | Safe ranges per tank type |
| `equipment` | Collection | Pump, heater, and air pump state per tank |
| `alerts` | Collection | One row per out-of-range episode, open until the metric recovers |
| `maintenance` | Collection | Water changes, dosing, filter cleaning, feeding |
| `events` | Collection | Activity feed; also the retry record for equipment commands |
| `facility` | TimeSeries | Active alerts, tanks in alert, and equipment faults over time |
| `telemetry_<tank>` | TimeSeries | One container per tank: water-quality readings |

## `tanks` Collection

| Column | Type | Description |
| --- | --- | --- |
| `tank_id` | STRING, row key | `R01`–`R04`, `F01`–`F04`, `Q01`–`Q04` |
| `zone` | STRING | `Reef`, `Freshwater`, or `Quarantine` |
| `name` | STRING | Display name, for example `Reef 1` |
| `profile_id` | STRING | `REEF`, `FRESH`, or `QUARANTINE` |
| `enabled` | BOOL | Disabled tanks reject readings and maintenance |

## `profiles` Collection

| Column | Type | REEF | FRESH | QUARANTINE |
| --- | --- | --- | --- | --- |
| `profile_id` | STRING, row key | | | |
| `name` | STRING | Reef | Freshwater | Quarantine |
| `temp_min` / `temp_max` | DOUBLE | 24.0–27.0 °C | 22.0–28.0 °C | 24.0–28.0 °C |
| `ph_min` / `ph_max` | DOUBLE | 7.9–8.4 | 6.5–7.8 | 6.8–8.2 |
| `oxygen_min` | DOUBLE | 6.0 mg/L | 6.0 mg/L | 6.5 mg/L |
| `ammonia_max` | DOUBLE | 0.05 ppm | 0.25 ppm | 0.10 ppm |
| `flow_min` | DOUBLE | 600 L/h | 400 L/h | 300 L/h |

## `equipment` Collection

| Column | Type | Description |
| --- | --- | --- |
| `equipment_id` | STRING, row key | `<tank>-PUMP`, `<tank>-HEATER`, `<tank>-AIR` |
| `tank_id` | STRING | Tank reference |
| `kind` | STRING | `PUMP`, `HEATER`, or `AIR` |
| `state` | STRING | `on`, `off`, or `fault` (only devices set `fault`; operators reset it to `on`) |
| `updated_at` | TIMESTAMP | Last change, UTC |

## `alerts` Collection

| Column | Type | Description |
| --- | --- | --- |
| `alert_id` | STRING, row key | `<tank>_<metric>_<opened epoch ms>`; derived from the reading, so a resent reading cannot open a second alert |
| `tank_id` | STRING | Tank reference |
| `metric` | STRING | `temperature`, `ph`, `oxygen`, `ammonia`, or `flow` |
| `value` | DOUBLE | Reading that opened the alert |
| `threshold` | DOUBLE | The limit it crossed |
| `opened_at` | TIMESTAMP | Reading time that opened it |
| `closed_at` | TIMESTAMP | Reading time that closed it (equal to `opened_at` while open) |
| `active` | BOOL | Open until a reading is back in range |
| `acknowledged` | BOOL | An operator has seen it |

## `maintenance` Collection

| Column | Type | Description |
| --- | --- | --- |
| `log_id` | STRING, row key | Caller-generated UUID |
| `timestamp` | TIMESTAMP | UTC |
| `tank_id` | STRING | Tank reference |
| `kind` | STRING | `water_change`, `dose_buffer`, `clean_filter`, or `feed` |
| `note` | STRING | Up to 120 characters |

## `events` Collection

| Column | Type | Description |
| --- | --- | --- |
| `event_id` | STRING, row key | Derived from the source row; for equipment commands it is the caller's `commandId` |
| `timestamp` | TIMESTAMP | UTC |
| `event_type` | STRING | `alert_open`, `alert_close`, `alert_ack`, `equipment`, `maintenance` |
| `tank_id` | STRING | Tank reference |
| `subject` | STRING | Metric, equipment ID, or maintenance kind |
| `detail` | STRING | Short description |

## `facility` TimeSeries

| Column | Type | Description |
| --- | --- | --- |
| `timestamp` | TIMESTAMP, row key | UTC, strictly increasing |
| `active_alerts` | INTEGER | Open alerts |
| `tanks_in_alert` | INTEGER | Tanks with at least one open alert |
| `equipment_faults` | INTEGER | Equipment in `fault` |

## `telemetry_<tank>` TimeSeries

| Column | Type | Description |
| --- | --- | --- |
| `timestamp` | TIMESTAMP, row key | The sensor's own reading time; a resent reading overwrites itself |
| `temperature` | DOUBLE | °C |
| `ph` | DOUBLE | pH |
| `oxygen` | DOUBLE | Dissolved oxygen, mg/L |
| `ammonia` | DOUBLE | NH₃, ppm |
| `flow` | DOUBLE | Circulation pump flow, L/h |
