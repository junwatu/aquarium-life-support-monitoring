"""Exercise aquarium.py without GridDB: an in-memory stand-in for the native store.

Run from apps/native-bridge:  python3 -m unittest discover -s python
"""
import datetime as dt
import re
import unittest
import uuid

import aquarium
import init_schema

SCHEMAS = {
    "tanks": init_schema.TANKS, "profiles": init_schema.PROFILES, "equipment": init_schema.EQUIPMENT,
    "alerts": init_schema.ALERTS, "maintenance": init_schema.MAINTENANCE, "events": init_schema.EVENTS,
    "facility": init_schema.FACILITY,
}


class FakeAquarium(aquarium.Aquarium):
    """Overrides only the container helpers; every domain method is the real one."""

    def __init__(self):
        super().__init__(store=None)
        self.data = {}

    def table(self, suffix):
        return self.data.setdefault(suffix, {})

    def container(self, suffix):
        class Handle:
            def close(self):
                pass
        return Handle()

    def get(self, suffix, key):
        row = self.table(suffix).get(key)
        return list(row) if row is not None else None

    def put(self, suffix, row):
        self.table(suffix)[row[0]] = list(row)

    def read(self, suffix, tql):
        columns = [c for c, _ in SCHEMAS.get(suffix, init_schema.TELEMETRY)]
        rows = [list(r) for r in self.table(suffix).values()]
        if re.search(r"WHERE active\b", tql):
            rows = [r for r in rows if r[columns.index("active")]]
        tank = re.search(r"tank_id = '(\w+)'", tql)
        if tank:
            rows = [r for r in rows if r[columns.index("tank_id")] == tank.group(1)]
        order = re.search(r"ORDER BY (\w+) (ASC|DESC)", tql)
        if order:
            rows.sort(key=lambda r: r[columns.index(order.group(1))], reverse=order.group(2) == "DESC")
        limit = re.search(r"LIMIT (\d+)", tql)
        return rows[: int(limit.group(1))] if limit else rows


def new_id():
    return str(uuid.uuid4())


GOOD_REEF = {"temperature": 25.5, "ph": 8.15, "oxygen": 7.5, "ammonia": 0.01, "flow": 1000}


class AquariumTest(unittest.TestCase):
    def setUp(self):
        self.a = FakeAquarium()
        self.seeded = self.a.seed()
        self.base = aquarium.utc_now().replace(microsecond=0)

    def at(self, minutes):
        return aquarium.iso(self.base + dt.timedelta(minutes=minutes))

    def test_seed_is_idempotent_and_healthy(self):
        self.assertEqual(self.seeded["created"], {"profiles": 3, "tanks": 12, "equipment": 36})
        self.assertEqual(self.seeded["warnings"], [])
        self.assertEqual(self.a.seed()["created"], {"profiles": 0, "tanks": 0, "equipment": 0})
        snap = self.a.snapshot()
        self.assertEqual(snap["stats"]["tanks"], 12)
        self.assertEqual(snap["stats"]["reporting"], 12)
        self.assertEqual(snap["stats"]["activeAlerts"], 0)
        self.assertEqual({t["status"] for t in snap["tanks"]}, {"ok"})

    def test_alerts_open_once_and_close_when_back_in_range(self):
        bad = {**GOOD_REEF, "ammonia": 0.09, "flow": 0}
        first = self.a.telemetry({"tankId": "R01", **bad, "timestamp": self.at(1)})
        self.assertEqual(sorted(first["breaches"]), ["ammonia", "flow"])
        self.assertEqual(len(first["opened"]), 2)
        again = self.a.telemetry({"tankId": "R01", **bad, "timestamp": self.at(2)})
        self.assertEqual(again["opened"], [], "an open alert is not opened twice")
        self.assertEqual(self.a.snapshot()["stats"]["tanksInAlert"], 1)
        healed = self.a.telemetry({"tankId": "R01", **GOOD_REEF, "timestamp": self.at(3)})
        self.assertEqual(sorted(healed["closed"]), sorted(first["opened"]))
        self.assertEqual(self.a.snapshot()["stats"]["activeAlerts"], 0)

    def test_older_reading_is_stored_but_not_evaluated(self):
        self.a.telemetry({"tankId": "R01", **GOOD_REEF, "timestamp": self.at(5)})
        late = self.a.telemetry({"tankId": "R01", **GOOD_REEF, "temperature": 30.0, "timestamp": self.at(4)})
        self.assertEqual(late["opened"], [])
        self.assertEqual(len(self.a.table("telemetry_R01")), 3)

    def test_acknowledge_replays(self):
        aid = self.a.telemetry({"tankId": "R02", **GOOD_REEF, "temperature": 29.0, "timestamp": self.at(1)})["opened"][0]
        self.assertFalse(self.a.acknowledge({"alertId": aid})["replayed"])
        self.assertTrue(self.a.acknowledge({"alertId": aid})["replayed"])
        self.assertEqual(self.a.snapshot()["stats"]["unacknowledged"], 0)
        with self.assertRaises(LookupError):
            self.a.acknowledge({"alertId": "R02_ph_1"})

    def test_equipment_command_replay_and_conflict(self):
        cid = new_id()
        self.assertTrue(self.a.set_equipment({"commandId": cid, "equipmentId": "F01-HEATER", "state": "off"})["changed"])
        self.assertTrue(self.a.set_equipment({"commandId": cid, "equipmentId": "F01-HEATER", "state": "off"})["replayed"])
        with self.assertRaises(aquarium.ConflictError):
            self.a.set_equipment({"commandId": cid, "equipmentId": "F01-HEATER", "state": "on"})
        with self.assertRaises(ValueError):
            self.a.set_equipment({"commandId": new_id(), "equipmentId": "F01-HEATER", "state": "fault"})
        self.assertEqual(self.a.snapshot()["stats"]["equipmentOff"], 1)

    def test_maintenance_replay_and_water_change_effect(self):
        self.a.sim["Q01"] = {"temperature": 26.0, "ph": 7.5, "oxygen": 7.5, "ammonia": 0.5}
        lid = new_id()
        self.assertFalse(self.a.maintenance({"logId": lid, "tankId": "Q01", "kind": "water_change", "note": "25%"})["replayed"])
        self.assertAlmostEqual(self.a.sim["Q01"]["ammonia"], 0.2)
        self.assertTrue(self.a.maintenance({"logId": lid, "tankId": "Q01", "kind": "water_change"})["replayed"])
        self.assertAlmostEqual(self.a.sim["Q01"]["ammonia"], 0.2, msg="a replay does not change the water twice")
        with self.assertRaises(aquarium.ConflictError):
            self.a.maintenance({"logId": lid, "tankId": "Q01", "kind": "feed"})
        q01 = next(t for t in self.a.snapshot()["tanks"] if t["id"] == "Q01")
        self.assertEqual(q01["lastMaintenance"]["kind"], "water_change")

    def test_pump_off_drives_ammonia_and_flow_alerts_in_the_simulator(self):
        self.a.set_equipment({"commandId": new_id(), "equipmentId": "Q02-PUMP", "state": "off"})
        for _ in range(12):
            result = self.a.simulate()
            self.assertEqual(result["readings"], 12)
        tank = next(t for t in self.a.snapshot()["tanks"] if t["id"] == "Q02")
        self.assertIn("flow", tank["breaches"])
        self.assertIn("ammonia", tank["breaches"])
        self.assertEqual(tank["status"], "alert")



class HandleTest(unittest.TestCase):
    """The container helpers themselves, against a store that counts what it is asked to do."""

    def setUp(self):
        test = self
        self.opened, self.closed, self.fail = [], [], False

        class Con:
            def get(self, key):
                if test.fail:
                    raise OSError("connection lost")
                return [key]

            def close(self):
                test.closed.append(self)

        class Store:
            def get_container(self, name):
                if name.endswith("_absent"):
                    return None
                test.opened.append(name)
                return Con()

        self.app = aquarium.Aquarium(Store())

    def test_container_is_opened_once_and_reopened_after_a_failure(self):
        self.app.get("tanks", "A")
        self.app.get("tanks", "B")
        self.assertEqual(len(self.opened), 1)
        self.fail = True
        with self.assertRaises(OSError):
            self.app.get("tanks", "A")
        self.assertEqual((len(self.opened), len(self.closed)), (1, 1), "a failure is not retried")
        self.fail = False
        self.assertEqual(self.app.get("tanks", "A"), ["A"])
        self.assertEqual(len(self.opened), 2)

    def test_missing_container_is_reported_and_not_remembered(self):
        for _ in range(2):
            with self.assertRaises(LookupError):
                self.app.get("absent", "A")
        self.assertEqual(self.app.handles, {})


if __name__ == "__main__":
    unittest.main()
