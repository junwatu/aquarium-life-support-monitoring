"""Aquarium life-support operations. All mutations are serialized by one worker.

Telemetry readings are the source of truth. Alerts are derived from them: a
reading outside the tank's profile opens an alert for that metric, and the
first reading back in range closes it. Alert, event and facility writes are
best effort, because the native API does not make writes to separate
containers one transaction, and the next reading re-evaluates them anyway.
Readings are keyed by the sensor's own timestamp, so a resent reading
overwrites itself instead of creating a duplicate.
"""
import datetime as dt
import os
import random
import re
import uuid

UTC = dt.timezone.utc

ZONE_OF = {"R": "Reef", "F": "Freshwater", "Q": "Quarantine"}
PROFILE_OF_ZONE = {"R": "REEF", "F": "FRESH", "Q": "QUARANTINE"}
TANK_IDS = [f"{z}0{n}" for z in ("R", "F", "Q") for n in range(1, 5)]
TANK_PATTERN = r"(R0[1-4]|F0[1-4]|Q0[1-4])"
EQUIPMENT_KINDS = ("PUMP", "HEATER", "AIR")
EQUIPMENT_PATTERN = TANK_PATTERN + r"-(PUMP|HEATER|AIR)"
METRICS = ("temperature", "ph", "oxygen", "ammonia", "flow")
ALERT_PATTERN = TANK_PATTERN + r"_(" + "|".join(METRICS) + r")_\d{1,15}"
UUID_PATTERN = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
MAINTENANCE_KINDS = ("water_change", "dose_buffer", "clean_filter", "feed")

# profile_id -> (name, temp_min, temp_max, ph_min, ph_max, oxygen_min, ammonia_max, flow_min)
PROFILES = {
    "REEF": ("Reef", 24.0, 27.0, 7.9, 8.4, 6.0, 0.05, 600.0),
    "FRESH": ("Freshwater", 22.0, 28.0, 6.5, 7.8, 6.0, 0.25, 400.0),
    "QUARANTINE": ("Quarantine", 24.0, 28.0, 6.8, 8.2, 6.5, 0.10, 300.0),
}
# Valid sensor ranges, so a broken probe cannot write nonsense.
SENSOR_RANGES = {"temperature": (0, 40), "ph": (0, 14), "oxygen": (0, 20), "ammonia": (0, 10), "flow": (0, 10000)}
ROOM_TEMP = 21.0
OXYGEN_TARGET = 7.5
AMMONIA_TARGET = 0.01
FLOW_TARGET = 1000.0


class ConflictError(Exception):
    pass


def utc_now():
    return dt.datetime.now(UTC)


def aware(value):
    # The native client may return naive datetimes; GridDB stores UTC.
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def iso(value):
    return aware(value).astimezone(UTC).isoformat().replace("+00:00", "Z")


def identifier(value, pattern, label):
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        raise ValueError(f"Invalid {label}")
    return value


def hours_param(req):
    hours = req.get("hours", 24)
    if not isinstance(hours, int) or isinstance(hours, bool) or not 1 <= hours <= 168:
        raise ValueError("hours must be an integer from 1 to 168")
    return hours


def limits(profile_row):
    """metric -> (low, high); None means no bound on that side."""
    _, _, t_min, t_max, ph_min, ph_max, o2_min, nh3_max, flow_min = profile_row
    return {"temperature": (t_min, t_max), "ph": (ph_min, ph_max), "oxygen": (o2_min, None), "ammonia": (None, nh3_max), "flow": (flow_min, None)}


def breaches(reading, bounds):
    """metric -> (value, violated threshold) for every metric outside its range."""
    out = {}
    for metric, (low, high) in bounds.items():
        value = reading[metric]
        if low is not None and value < low:
            out[metric] = (value, low)
        elif high is not None and value > high:
            out[metric] = (value, high)
    return out


def profile_json(row):
    return dict(zip(("id", "name", "tempMin", "tempMax", "phMin", "phMax", "oxygenMin", "ammoniaMax", "flowMin"), row))


def equipment_json(row):
    return dict(zip(("id", "tankId", "kind", "state", "updatedAt"), row))


def alert_json(row):
    data = dict(zip(("id", "tankId", "metric", "value", "threshold", "openedAt", "closedAt", "active", "acknowledged"), row))
    if data["active"]:
        data["closedAt"] = None
    return data


def maintenance_json(row):
    return dict(zip(("id", "timestamp", "tankId", "kind", "note"), row))


def event_json(row):
    return dict(zip(("id", "timestamp", "type", "tankId", "subject", "detail"), row))


def reading_json(row):
    if not row:
        return None
    return {"timestamp": aware(row[0]), **dict(zip(METRICS, row[1:]))}


class Aquarium:
    def __init__(self, store):
        self.store = store
        self.prefix = identifier(os.environ.get("AQUARIUM_CONTAINER_PREFIX", "aquarium_demo"), r"[A-Za-z][A-Za-z0-9_]{0,40}", "container prefix")
        self.last_timestamp = dt.datetime.min.replace(tzinfo=UTC)
        self.handles = {}  # suffix -> open container, kept for the life of the worker
        self.sim = {}  # tank_id -> {"temperature", "ph", "oxygen", "ammonia"}

    # ---- container helpers ---------------------------------------------

    def name(self, suffix):
        return f"{self.prefix}_{suffix}"

    def container(self, suffix):
        # Opening a container costs a round trip, so open each one once and keep it.
        con = self.handles.get(suffix)
        if con is None:
            con = self.store.get_container(self.name(suffix))
            if con is None:
                raise LookupError(f"Missing {self.name(suffix)}; run npm run init and npm run seed")
            self.handles[suffix] = con
        return con

    def use(self, suffix, action):
        con = self.container(suffix)
        try:
            return action(con)
        except Exception:
            # Drop the handle so the next call opens a fresh one. Never retry here: a failed write may have landed.
            self.handles.pop(suffix, None)
            try:
                con.close()
            except Exception:
                pass
            raise

    def read(self, suffix, tql):
        def fetch(con):
            rs = con.query(tql).fetch()
            try:
                rows = []
                while rs.has_next():
                    rows.append(rs.next())
                return rows
            finally:
                rs.close()
        return self.use(suffix, fetch)

    def get(self, suffix, key):
        return self.use(suffix, lambda con: con.get(key))

    def put(self, suffix, row):
        self.use(suffix, lambda con: con.put(row))

    def next_timestamp(self, now):
        # TimeSeries row keys must be unique; keep millisecond precision and strictly increasing.
        timestamp = now.replace(microsecond=(now.microsecond // 1000) * 1000)
        timestamp = max(timestamp, self.last_timestamp + dt.timedelta(milliseconds=1))
        self.last_timestamp = timestamp
        return timestamp

    def event(self, event_id, now, kind, tank_id, subject, detail):
        try:
            self.put("events", [event_id, now, kind, tank_id, subject, detail])
            return []
        except Exception:
            return [f"{kind} saved, but the event projection failed."]

    # ---- setup ---------------------------------------------------------

    def health(self):
        self.read("tanks", "SELECT * LIMIT 1")  # a real request, even when the container is already open
        return {"status": "ok", "mode": "native", "database": "reachable"}

    def seed(self):
        created = {"profiles": 0, "tanks": 0, "equipment": 0}
        now = utc_now()
        for pid, values in PROFILES.items():
            if self.get("profiles", pid) is None:
                self.put("profiles", [pid, *values])
                created["profiles"] += 1
        for tid in TANK_IDS:
            if self.get("tanks", tid) is None:
                zone = ZONE_OF[tid[0]]
                self.put("tanks", [tid, zone, f"{zone} {tid[2]}", PROFILE_OF_ZONE[tid[0]], True])
                created["tanks"] += 1
            for kind in EQUIPMENT_KINDS:
                eid = f"{tid}-{kind}"
                if self.get("equipment", eid) is None:
                    self.put("equipment", [eid, tid, kind, "on", now])
                    created["equipment"] += 1
        warnings = []
        for tid in TANK_IDS:
            if self.latest_reading(tid) is None:
                target = self.target(PROFILES[PROFILE_OF_ZONE[tid[0]]])
                warnings += self.telemetry({"tankId": tid, **target, "timestamp": iso(now)})["warnings"]
        warnings += self.record_facility(now)
        return {"created": created, "warnings": warnings}

    @staticmethod
    def target(profile_values):
        _, t_min, t_max, ph_min, ph_max, *_ = profile_values
        return {"temperature": round((t_min + t_max) / 2, 1), "ph": round((ph_min + ph_max) / 2, 2), "oxygen": OXYGEN_TARGET, "ammonia": AMMONIA_TARGET, "flow": FLOW_TARGET}

    # ---- reads ---------------------------------------------------------

    def latest_reading(self, tank_id):
        rows = self.read(f"telemetry_{tank_id}", "SELECT * ORDER BY timestamp DESC LIMIT 1")
        return rows[0] if rows else None

    def active_alerts(self, tank_id=None):
        where = f"active AND tank_id = '{identifier(tank_id, TANK_PATTERN, 'tank ID')}'" if tank_id else "active"
        rows = self.read("alerts", f"SELECT * WHERE {where} LIMIT 1001")
        if len(rows) > 1000:
            raise RuntimeError("Active-alert limit exceeded; investigate before continuing")
        return rows

    def equipment_all(self):
        return self.read("equipment", "SELECT * ORDER BY equipment_id ASC LIMIT 1001")

    def tank_profile(self, tank_id):
        tank = self.get("tanks", tank_id)
        if tank is None or not tank[4]:
            raise LookupError("Tank is missing or disabled")
        profile = self.get("profiles", tank[3])
        if profile is None:
            raise LookupError("Tank profile is missing")
        return tank, profile

    def snapshot(self):
        now = utc_now()
        tanks = self.read("tanks", "SELECT * ORDER BY tank_id ASC LIMIT 65")
        profiles = {row[0]: row for row in self.read("profiles", "SELECT * LIMIT 65")}
        equipment, alerts, last_maintenance = {}, {}, {}
        for row in self.equipment_all():
            equipment.setdefault(row[1], []).append(equipment_json(row))
        for row in self.active_alerts():
            alerts.setdefault(row[1], []).append(alert_json(row))
        for row in self.read("maintenance", "SELECT * ORDER BY timestamp DESC LIMIT 500"):
            last_maintenance.setdefault(row[2], maintenance_json(row))
        stale = now - dt.timedelta(minutes=10)
        result = []
        for tid, zone, name, profile_id, enabled in tanks:
            reading = reading_json(self.latest_reading(tid))
            profile = profiles.get(profile_id)
            out = sorted(breaches(reading, limits(profile))) if reading and profile else []
            tank_alerts = alerts.get(tid, [])
            result.append({
                "id": tid, "zone": zone, "name": name, "profileId": profile_id, "enabled": enabled,
                "reading": reading, "lastSeen": reading["timestamp"] if reading else None,
                "breaches": out,
                "status": "offline" if not reading or reading["timestamp"] < stale else "alert" if tank_alerts or out else "ok",
                "equipment": equipment.get(tid, []),
                "alerts": tank_alerts,
                "lastMaintenance": last_maintenance.get(tid),
            })
        all_equipment = [e for items in equipment.values() for e in items]
        all_alerts = [a for items in alerts.values() for a in items]
        stats = {
            "tanks": len(result),
            "reporting": sum(1 for t in result if t["status"] != "offline"),
            "tanksInAlert": sum(1 for t in result if t["status"] == "alert"),
            "activeAlerts": len(all_alerts),
            "unacknowledged": sum(1 for a in all_alerts if not a["acknowledged"]),
            "equipmentFaults": sum(1 for e in all_equipment if e["state"] == "fault"),
            "equipmentOff": sum(1 for e in all_equipment if e["state"] == "off"),
        }
        return {"mode": "native", "generatedAt": now, "profiles": {pid: profile_json(row) for pid, row in profiles.items()}, "tanks": result, "stats": stats}

    def events(self):
        return [event_json(row) for row in self.read("events", "SELECT * ORDER BY timestamp DESC LIMIT 100")]

    def history(self, req):
        hours = hours_param(req)
        rows = self.read("facility", f"SELECT * WHERE timestamp > TIMESTAMPADD(HOUR, NOW(), -{hours}) ORDER BY timestamp DESC LIMIT 1000")
        rows.reverse()
        return {"points": [dict(zip(("timestamp", "activeAlerts", "tanksInAlert", "equipmentFaults"), row)) for row in rows], "limit": 1000, "possiblyTruncated": len(rows) == 1000}

    def telemetry_history(self, req):
        tid = identifier(req.get("tankId"), TANK_PATTERN, "tank ID")
        hours = hours_param(req)
        rows = self.read(f"telemetry_{tid}", f"SELECT * WHERE timestamp > TIMESTAMPADD(HOUR, NOW(), -{hours}) ORDER BY timestamp DESC LIMIT 1000")
        rows.reverse()
        points = [reading_json(row) for row in rows]
        summary = None
        if points:
            summary = {m: {"min": min(p[m] for p in points), "max": max(p[m] for p in points), "avg": round(sum(p[m] for p in points) / len(points), 3)} for m in METRICS}
        return {"tankId": tid, "points": points, "summary": summary, "limit": 1000, "possiblyTruncated": len(rows) == 1000}

    # ---- writes --------------------------------------------------------

    def telemetry(self, req, profile=None):
        tid = identifier(req.get("tankId"), TANK_PATTERN, "tank ID")
        values = {}
        for metric, (low, high) in SENSOR_RANGES.items():
            value = req.get(metric)
            if not isinstance(value, (int, float)) or isinstance(value, bool) or not low <= value <= high:
                raise ValueError(f"{metric} must be a number from {low} to {high}")
            values[metric] = float(value)
        now = utc_now()
        raw = req.get("timestamp")
        try:
            timestamp = dt.datetime.fromisoformat(raw.replace("Z", "+00:00")) if isinstance(raw, str) else now
        except ValueError:
            raise ValueError("timestamp must be an ISO 8601 date-time") from None
        if timestamp.tzinfo is None:
            raise ValueError("timestamp must include a time zone, for example 2026-01-01T12:00:00Z")
        timestamp = timestamp.astimezone(UTC).replace(microsecond=(timestamp.microsecond // 1000) * 1000)
        if timestamp > now + dt.timedelta(minutes=5) or timestamp < now - dt.timedelta(days=7):
            raise ValueError("timestamp must be within the last 7 days")
        if profile is None:  # the simulator passes the profile it already loaded
            _, profile = self.tank_profile(tid)
        previous = self.latest_reading(tid)
        # Same tank + same timestamp = same row, so a resent reading is a harmless overwrite.
        self.put(f"telemetry_{tid}", [timestamp, *(values[m] for m in METRICS)])
        out = breaches(values, limits(profile))
        opened, closed, warnings = [], [], []
        # Only the newest reading decides alert state; a late, older reading is stored but not evaluated.
        if previous is None or timestamp >= aware(previous[0]):
            try:
                active = {row[2]: list(row) for row in self.active_alerts(tid)}
                stamp = int(timestamp.timestamp() * 1000)
                for metric, (value, threshold) in out.items():
                    if metric not in active:
                        aid = f"{tid}_{metric}_{stamp}"
                        self.put("alerts", [aid, tid, metric, value, threshold, timestamp, timestamp, True, False])
                        opened.append(aid)
                        warnings += self.event(f"{aid}_open", timestamp, "alert_open", tid, metric, f"{value:g} (limit {threshold:g})")
                for metric, row in active.items():
                    if metric not in out:
                        row[6], row[7] = timestamp, False
                        self.put("alerts", row)
                        closed.append(row[0])
                        warnings += self.event(f"{row[0]}_close", timestamp, "alert_close", tid, metric, f"{values[metric]:g}")
            except Exception:
                warnings.append("Reading saved, but alert evaluation failed; the next reading will retry it.")
        reading = {"timestamp": timestamp, **values}
        return {"tankId": tid, "reading": reading, "breaches": sorted(out), "opened": opened, "closed": closed, "warnings": warnings}

    def acknowledge(self, req):
        aid = identifier(req.get("alertId"), ALERT_PATTERN, "alert ID")
        row = self.get("alerts", aid)
        if row is None:
            raise LookupError("Alert not found")
        if row[8]:
            return {"alert": alert_json(row), "replayed": True, "warnings": []}
        row = list(row)
        row[8] = True
        self.put("alerts", row)
        warnings = self.event(f"{aid}_ack", utc_now(), "alert_ack", row[1], row[2], "acknowledged")
        return {"alert": alert_json(row), "replayed": False, "warnings": warnings}

    def set_equipment(self, req):
        cid = identifier(req.get("commandId"), UUID_PATTERN, "command ID").lower()
        eid = identifier(req.get("equipmentId"), EQUIPMENT_PATTERN, "equipment ID")
        state = req.get("state")
        if state not in ("on", "off"):
            raise ValueError("state must be on or off")
        # The event row, keyed by the caller's commandId, doubles as the retry record.
        prior = self.get("events", cid)
        if prior is not None:
            if prior[4] != eid or prior[5] != state:
                raise ConflictError("commandId was already used for a different command")
            return {"equipment": equipment_json(self.get("equipment", eid)), "replayed": True, "warnings": []}
        row = self.get("equipment", eid)
        if row is None:
            raise LookupError("Equipment not found")
        now = utc_now()
        row = list(row)
        changed = row[3] != state
        row[3], row[4] = state, now
        self.put("equipment", row)
        try:
            self.put("events", [cid, now, "equipment", row[1], eid, state])
            warnings = []
        except Exception:
            warnings = ["Equipment updated, but the command record failed. Do not retry this commandId."]
        if not req.get("simulated"):
            warnings += self.record_facility(now)
        return {"equipment": equipment_json(row), "changed": changed, "replayed": False, "warnings": warnings}

    def maintenance(self, req):
        lid = identifier(req.get("logId"), UUID_PATTERN, "log ID").lower()
        tid = identifier(req.get("tankId"), TANK_PATTERN, "tank ID")
        kind = req.get("kind")
        if kind not in MAINTENANCE_KINDS:
            raise ValueError("kind must be one of " + ", ".join(MAINTENANCE_KINDS))
        note = req.get("note", "")
        if not isinstance(note, str) or len(note) > 120:
            raise ValueError("note must be text of at most 120 characters")
        existing = self.get("maintenance", lid)
        if existing is not None:
            if existing[2] != tid or existing[3] != kind:
                raise ConflictError("Log ID was already used for a different task")
            return {"log": maintenance_json(existing), "replayed": True, "warnings": []}
        _, profile = self.tank_profile(tid)
        now = utc_now()
        row = [lid, now, tid, kind, note.strip()]
        self.put("maintenance", row)
        warnings = self.event(f"{lid}_maintenance", now, "maintenance", tid, kind, note.strip())
        # The simulator's water model reacts to the work, so the effect shows up in the next readings.
        state = self.sim.get(tid)
        if state is not None:
            if kind == "water_change":
                state["ammonia"] *= 0.4
            elif kind == "dose_buffer":
                state["ph"] = self.target(profile[1:])["ph"]
        return {"log": maintenance_json(row), "replayed": False, "warnings": warnings}

    def record_facility(self, now):
        try:
            active = self.active_alerts()
            faults = sum(1 for row in self.equipment_all() if row[3] == "fault")
            self.put("facility", [self.next_timestamp(now), len(active), len({row[1] for row in active}), faults])
            return []
        except Exception:
            return ["Facility state is available, but facility history is incomplete."]

    # ---- simulator -----------------------------------------------------

    def next_reading(self, tid, profile, equipment):
        target = self.target(profile[1:])
        state = self.sim.get(tid)
        if state is None:
            last = reading_json(self.latest_reading(tid)) or target
            state = self.sim[tid] = {m: last[m] for m in ("temperature", "ph", "oxygen", "ammonia")}
        noise = lambda size: random.uniform(-size, size)
        if equipment.get("HEATER") == "on":
            state["temperature"] += (target["temperature"] - state["temperature"]) * 0.3 + noise(0.1)
        else:
            state["temperature"] += (ROOM_TEMP - state["temperature"]) * 0.08 + noise(0.05)
        if equipment.get("AIR") == "on":
            state["oxygen"] += (OXYGEN_TARGET - state["oxygen"]) * 0.3 + noise(0.1)
        else:
            state["oxygen"] = max(2.0, state["oxygen"] - 0.3 + noise(0.05))
        pump_on = equipment.get("PUMP") == "on"
        if pump_on:
            state["ammonia"] += (AMMONIA_TARGET - state["ammonia"]) * 0.2
        else:
            state["ammonia"] += 0.012
        state["ph"] += (target["ph"] - state["ph"]) * 0.2 + noise(0.03) - (0 if pump_on else 0.01)
        flow = FLOW_TARGET + noise(50) if pump_on else 0.0
        return {
            "temperature": round(state["temperature"], 1), "ph": round(state["ph"], 2), "oxygen": round(state["oxygen"], 1),
            "ammonia": round(max(0.0, state["ammonia"]), 3), "flow": round(flow),
        }

    def simulate(self):
        now = utc_now()
        warnings = []
        profiles = {row[0]: row for row in self.read("profiles", "SELECT * LIMIT 65")}
        tanks = [row for row in self.read("tanks", "SELECT * ORDER BY tank_id ASC LIMIT 65") if row[4]]
        equipment = {}
        for row in self.equipment_all():
            equipment.setdefault(row[1], {})[row[2]] = row[3]
        fault = None
        running = [(tid, kind) for tid, kinds in equipment.items() for kind, state in kinds.items() if state == "on"]
        if running and random.random() < 0.004 * len(tanks):
            # Something breaks: a pump clogs, a heater trips, an air pump dies.
            tid, kind = random.choice(running)
            eid = f"{tid}-{kind}"
            self.put("equipment", [eid, tid, kind, "fault", now])
            equipment[tid][kind] = "fault"
            warnings += self.event(f"{eid}_{int(now.timestamp() * 1000)}_fault", now, "equipment", tid, eid, "fault")
            fault = eid
        opened = closed = 0
        for tid, _zone, _name, profile_id, _enabled in tanks:
            reading = self.next_reading(tid, profiles[profile_id], equipment.get(tid, {}))
            result = self.telemetry({"tankId": tid, **reading, "timestamp": iso(now)}, profiles[profile_id])
            opened += len(result["opened"])
            closed += len(result["closed"])
            warnings += result["warnings"]
        warnings += self.record_facility(now)
        return {"readings": len(tanks), "fault": fault, "opened": opened, "closed": closed, "warnings": warnings}
