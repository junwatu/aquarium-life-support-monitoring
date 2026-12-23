"""Create aquarium containers; refuse incompatible schemas without changing data."""
import os
import re

TANKS = (("tank_id", "STRING"), ("zone", "STRING"), ("name", "STRING"), ("profile_id", "STRING"), ("enabled", "BOOL"))
PROFILES = (
    ("profile_id", "STRING"), ("name", "STRING"),
    ("temp_min", "DOUBLE"), ("temp_max", "DOUBLE"), ("ph_min", "DOUBLE"), ("ph_max", "DOUBLE"),
    ("oxygen_min", "DOUBLE"), ("ammonia_max", "DOUBLE"), ("flow_min", "DOUBLE"),
)
EQUIPMENT = (("equipment_id", "STRING"), ("tank_id", "STRING"), ("kind", "STRING"), ("state", "STRING"), ("updated_at", "TIMESTAMP"))
ALERTS = (
    ("alert_id", "STRING"), ("tank_id", "STRING"), ("metric", "STRING"), ("value", "DOUBLE"), ("threshold", "DOUBLE"),
    ("opened_at", "TIMESTAMP"), ("closed_at", "TIMESTAMP"), ("active", "BOOL"), ("acknowledged", "BOOL"),
)
MAINTENANCE = (("log_id", "STRING"), ("timestamp", "TIMESTAMP"), ("tank_id", "STRING"), ("kind", "STRING"), ("note", "STRING"))
EVENTS = (("event_id", "STRING"), ("timestamp", "TIMESTAMP"), ("event_type", "STRING"), ("tank_id", "STRING"), ("subject", "STRING"), ("detail", "STRING"))
FACILITY = (("timestamp", "TIMESTAMP"), ("active_alerts", "INTEGER"), ("tanks_in_alert", "INTEGER"), ("equipment_faults", "INTEGER"))
TELEMETRY = (("timestamp", "TIMESTAMP"), ("temperature", "DOUBLE"), ("ph", "DOUBLE"), ("oxygen", "DOUBLE"), ("ammonia", "DOUBLE"), ("flow", "DOUBLE"))


def tank_ids():
    return [f"{zone}0{number}" for zone in ("R", "F", "Q") for number in range(1, 5)]


def initialize(store):
    import griddb_python as griddb
    prefix = os.environ.get("AQUARIUM_CONTAINER_PREFIX", "aquarium_demo")
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,40}", prefix):
        raise ValueError("Invalid AQUARIUM_CONTAINER_PREFIX")
    schemas = [
        ("tanks", "COLLECTION", TANKS),
        ("profiles", "COLLECTION", PROFILES),
        ("equipment", "COLLECTION", EQUIPMENT),
        ("alerts", "COLLECTION", ALERTS),
        ("maintenance", "COLLECTION", MAINTENANCE),
        ("events", "COLLECTION", EVENTS),
        ("facility", "TIME_SERIES", FACILITY),
    ]
    schemas += [(f"telemetry_{tid}", "TIME_SERIES", TELEMETRY) for tid in tank_ids()]
    results = []
    for suffix, kind, columns in schemas:
        name = f"{prefix}_{suffix}"
        info = griddb.ContainerInfo(name, [[c, getattr(griddb.Type, t)] for c, t in columns], type=getattr(griddb.ContainerType, kind), row_key=True)
        container = store.get_container(name)
        if container is not None:
            container.close()
            existing = store.get_container_info(name)
            actual = (existing.type.name, bool(existing.row_key), tuple((c[0], c[1].name) for c in existing.column_info_list))
            if actual != (kind, True, columns):
                raise RuntimeError(f"Incompatible schema: {name}; no existing data was deleted")
            results.append({"name": name, "status": "unchanged"})
        else:
            container = store.put_container(info, modifiable=False)
            container.close()
            results.append({"name": name, "status": "created"})
    return results
