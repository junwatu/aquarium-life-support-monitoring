function fail(name, message) { throw Object.assign(new Error(message), { name }); }

// Mirrors the constants in python/aquarium.py.
const ZONES = { R: 'Reef', F: 'Freshwater', Q: 'Quarantine' };
const PROFILE_OF_ZONE = { R: 'REEF', F: 'FRESH', Q: 'QUARANTINE' };
export const PROFILES = {
  REEF: { id: 'REEF', name: 'Reef', tempMin: 24.0, tempMax: 27.0, phMin: 7.9, phMax: 8.4, oxygenMin: 6.0, ammoniaMax: 0.05, flowMin: 600 },
  FRESH: { id: 'FRESH', name: 'Freshwater', tempMin: 22.0, tempMax: 28.0, phMin: 6.5, phMax: 7.8, oxygenMin: 6.0, ammoniaMax: 0.25, flowMin: 400 },
  QUARANTINE: { id: 'QUARANTINE', name: 'Quarantine', tempMin: 24.0, tempMax: 28.0, phMin: 6.8, phMax: 8.2, oxygenMin: 6.5, ammoniaMax: 0.10, flowMin: 300 },
};
export const TANK_IDS = ['R', 'F', 'Q'].flatMap(z => [1, 2, 3, 4].map(n => `${z}0${n}`));
export const METRICS = ['temperature', 'ph', 'oxygen', 'ammonia', 'flow'];
const EQUIPMENT_KINDS = ['PUMP', 'HEATER', 'AIR'];
const ROOM_TEMP = 21.0;
const OXYGEN_TARGET = 7.5;
const AMMONIA_TARGET = 0.01;
const FLOW_TARGET = 1000;

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

export function limits(p) {
  return { temperature: [p.tempMin, p.tempMax], ph: [p.phMin, p.phMax], oxygen: [p.oxygenMin, null], ammonia: [null, p.ammoniaMax], flow: [p.flowMin, null] };
}

export function breaches(reading, bounds) {
  const out = {};
  for (const [metric, [low, high]] of Object.entries(bounds)) {
    const value = reading[metric];
    if (low !== null && value < low) out[metric] = [value, low];
    else if (high !== null && value > high) out[metric] = [value, high];
  }
  return out;
}

export function target(p) {
  return { temperature: round((p.tempMin + p.tempMax) / 2, 1), ph: round((p.phMin + p.phMax) / 2, 2), oxygen: OXYGEN_TARGET, ammonia: AMMONIA_TARGET, flow: FLOW_TARGET };
}

const fmt = v => String(Number(v.toPrecision(6)));

// Same order as the native query: ORDER BY timestamp DESC LIMIT 100.
function newestFirst(events) {
  return [...events].reverse().sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)).slice(0, 100);
}

// Explicit preview mode. Nothing in this class connects to GridDB or persists.
// Response shapes and retry rules match python/aquarium.py, so the dashboard and
// API behave the same in demo and native mode.
export class DemoStore {
  #tanks = [];
  #equipment = new Map();
  #alerts = new Map();
  #maintenance = new Map();
  #events = new Map(); // keyed by event id, insertion ordered
  #facility = [];
  #telemetry = new Map(); // tankId -> Map(timestampIso -> reading)
  #sim = new Map();

  constructor({ now = () => new Date(), random = Math.random } = {}) {
    this.now = now;
    this.random = random;
    const start = this.now();
    for (const id of TANK_IDS) {
      const zone = ZONES[id[0]];
      this.#tanks.push({ id, zone, name: `${zone} ${id[2]}`, profileId: PROFILE_OF_ZONE[id[0]], enabled: true });
      for (const kind of EQUIPMENT_KINDS) this.#equipment.set(`${id}-${kind}`, { id: `${id}-${kind}`, tankId: id, kind, state: 'on', updatedAt: start.toISOString() });
      this.#telemetry.set(id, new Map());
    }
    // Quarantine tank 2's pump has failed, so the alert workflow is visible on first load.
    this.#equipment.get('Q02-PUMP').state = 'fault';
    this.#event(`Q02-PUMP_${start.getTime()}_fault`, start.toISOString(), 'equipment', 'Q02', 'Q02-PUMP', 'fault');
    for (const tank of this.#tanks) {
      const reading = target(PROFILES[tank.profileId]);
      if (tank.id === 'Q02') Object.assign(reading, { ammonia: 0.14, flow: 0, ph: 7.3 });
      this.#sim.set(tank.id, { temperature: reading.temperature, ph: reading.ph, oxygen: reading.oxygen, ammonia: reading.ammonia });
      this.telemetry({ tankId: tank.id, ...reading, timestamp: start.toISOString() });
    }
    this.#recordFacility();
  }

  async request(operation, payload = {}) {
    switch (operation) {
      case 'health': return { status: 'ok', mode: 'demo', database: 'not-connected' };
      case 'snapshot': return this.snapshot();
      case 'events': return structuredClone(newestFirst([...this.#events.values()]));
      case 'history': return this.#window(this.#facility, payload.hours);
      case 'telemetry_history': return this.telemetryHistory(payload);
      case 'telemetry': return this.telemetry(payload);
      case 'acknowledge': return this.acknowledge(payload);
      case 'set_equipment': return this.setEquipment(payload);
      case 'maintenance': return this.maintenance(payload);
      case 'simulate': return this.simulate();
      default: fail('ValueError', 'Unsupported demo operation');
    }
  }

  #window(series, hours) {
    const cutoff = this.now().getTime() - hours * 3_600_000;
    const points = series.filter(p => new Date(p.timestamp).getTime() > cutoff).slice(-1000);
    return { points: structuredClone(points), limit: 1000, possiblyTruncated: points.length === 1000 };
  }

  #readings(tankId) {
    return [...this.#telemetry.get(tankId).values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }

  #latest(tankId) { return this.#readings(tankId).at(-1) ?? null; }

  #event(id, timestamp, type, tankId, subject, detail) {
    this.#events.set(id, { id, timestamp, type, tankId, subject, detail });
    if (this.#events.size > 5000) this.#events.delete(this.#events.keys().next().value);
  }

  #activeAlerts(tankId) {
    return [...this.#alerts.values()].filter(a => a.active && (!tankId || a.tankId === tankId));
  }

  #tankProfile(tankId) {
    const tank = this.#tanks.find(t => t.id === tankId && t.enabled);
    if (!tank) fail('LookupError', 'Tank is missing or disabled');
    return PROFILES[tank.profileId];
  }

  // ---- reads -----------------------------------------------------------

  snapshot() {
    const now = this.now();
    const stale = now.getTime() - 10 * 60_000;
    const maintenance = [...this.#maintenance.values()].reverse();
    const tanks = [...this.#tanks].sort((a, b) => a.id.localeCompare(b.id)).map(tank => {
      const reading = this.#latest(tank.id);
      const out = reading ? Object.keys(breaches(reading, limits(PROFILES[tank.profileId]))).sort() : [];
      const alerts = this.#activeAlerts(tank.id);
      const offline = !reading || new Date(reading.timestamp).getTime() < stale;
      return {
        ...tank,
        reading,
        lastSeen: reading?.timestamp ?? null,
        breaches: out,
        status: offline ? 'offline' : alerts.length || out.length ? 'alert' : 'ok',
        equipment: [...this.#equipment.values()].filter(e => e.tankId === tank.id).sort((a, b) => a.id.localeCompare(b.id)),
        alerts,
        lastMaintenance: maintenance.find(m => m.tankId === tank.id) ?? null,
      };
    });
    const equipment = [...this.#equipment.values()];
    const alerts = this.#activeAlerts();
    return structuredClone({
      mode: 'demo',
      generatedAt: now.toISOString(),
      profiles: PROFILES,
      tanks,
      stats: {
        tanks: tanks.length,
        reporting: tanks.filter(t => t.status !== 'offline').length,
        tanksInAlert: tanks.filter(t => t.status === 'alert').length,
        activeAlerts: alerts.length,
        unacknowledged: alerts.filter(a => !a.acknowledged).length,
        equipmentFaults: equipment.filter(e => e.state === 'fault').length,
        equipmentOff: equipment.filter(e => e.state === 'off').length,
      },
    });
  }

  telemetryHistory({ tankId, hours }) {
    const cutoff = this.now().getTime() - hours * 3_600_000;
    const points = this.#readings(tankId).filter(r => new Date(r.timestamp).getTime() > cutoff).slice(-1000);
    let summary = null;
    if (points.length) {
      summary = Object.fromEntries(METRICS.map(m => {
        const values = points.map(p => p[m]);
        return [m, { min: Math.min(...values), max: Math.max(...values), avg: round(values.reduce((a, b) => a + b, 0) / values.length, 3) }];
      }));
    }
    return structuredClone({ tankId, points, summary, limit: 1000, possiblyTruncated: points.length === 1000 });
  }

  // ---- writes ----------------------------------------------------------

  telemetry({ tankId, temperature, ph, oxygen, ammonia, flow, timestamp }) {
    const now = this.now();
    const at = timestamp ? new Date(timestamp) : now;
    if (at.getTime() > now.getTime() + 5 * 60_000 || at.getTime() < now.getTime() - 7 * 86_400_000) fail('ValueError', 'timestamp must be within the last 7 days');
    const profile = this.#tankProfile(tankId);
    const iso = at.toISOString();
    const values = { temperature, ph, oxygen, ammonia, flow };
    const previous = this.#latest(tankId);
    this.#telemetry.get(tankId).set(iso, { timestamp: iso, ...values });
    const out = breaches(values, limits(profile));
    const opened = [];
    const closed = [];
    if (!previous || iso >= previous.timestamp) {
      const active = Object.fromEntries(this.#activeAlerts(tankId).map(a => [a.metric, a]));
      for (const [metric, [value, threshold]] of Object.entries(out)) {
        if (active[metric]) continue;
        const id = `${tankId}_${metric}_${at.getTime()}`;
        this.#alerts.set(id, { id, tankId, metric, value, threshold, openedAt: iso, closedAt: null, active: true, acknowledged: false });
        opened.push(id);
        this.#event(`${id}_open`, iso, 'alert_open', tankId, metric, `${fmt(value)} (limit ${fmt(threshold)})`);
      }
      for (const [metric, alert] of Object.entries(active)) {
        if (out[metric]) continue;
        alert.active = false;
        alert.closedAt = iso;
        closed.push(alert.id);
        this.#event(`${alert.id}_close`, iso, 'alert_close', tankId, metric, fmt(values[metric]));
      }
    }
    return { tankId, reading: { timestamp: iso, ...values }, breaches: Object.keys(out).sort(), opened, closed, warnings: [] };
  }

  acknowledge({ alertId }) {
    const alert = this.#alerts.get(alertId);
    if (!alert) fail('LookupError', 'Alert not found');
    if (alert.acknowledged) return { alert: structuredClone(alert), replayed: true, warnings: [] };
    alert.acknowledged = true;
    this.#event(`${alertId}_ack`, this.now().toISOString(), 'alert_ack', alert.tankId, alert.metric, 'acknowledged');
    return { alert: structuredClone(alert), replayed: false, warnings: [] };
  }

  setEquipment({ commandId, equipmentId, state, simulated = false }) {
    const prior = this.#events.get(commandId);
    if (prior) {
      if (prior.subject !== equipmentId || prior.detail !== state) fail('ConflictError', 'commandId was already used for a different command');
      return { equipment: structuredClone(this.#equipment.get(equipmentId)), replayed: true, warnings: [] };
    }
    const item = this.#equipment.get(equipmentId);
    if (!item) fail('LookupError', 'Equipment not found');
    const changed = item.state !== state;
    item.state = state;
    item.updatedAt = this.now().toISOString();
    this.#event(commandId, item.updatedAt, 'equipment', item.tankId, equipmentId, state);
    if (!simulated) this.#recordFacility();
    return { equipment: structuredClone(item), changed, replayed: false, warnings: [] };
  }

  maintenance({ logId, tankId, kind, note = '' }) {
    const existing = this.#maintenance.get(logId);
    if (existing) {
      if (existing.tankId !== tankId || existing.kind !== kind) fail('ConflictError', 'Log ID was already used for a different task');
      return { log: structuredClone(existing), replayed: true, warnings: [] };
    }
    const profile = this.#tankProfile(tankId);
    const log = { id: logId, timestamp: this.now().toISOString(), tankId, kind, note: note.trim() };
    this.#maintenance.set(logId, log);
    this.#event(`${logId}_maintenance`, log.timestamp, 'maintenance', tankId, kind, log.note);
    const state = this.#sim.get(tankId);
    if (state && kind === 'water_change') state.ammonia *= 0.4;
    if (state && kind === 'dose_buffer') state.ph = target(profile).ph;
    return { log: structuredClone(log), replayed: false, warnings: [] };
  }

  #recordFacility() {
    const active = this.#activeAlerts();
    this.#facility.push({
      timestamp: this.now().toISOString(),
      activeAlerts: active.length,
      tanksInAlert: new Set(active.map(a => a.tankId)).size,
      equipmentFaults: [...this.#equipment.values()].filter(e => e.state === 'fault').length,
    });
    if (this.#facility.length > 5000) this.#facility.shift();
  }

  // ---- simulator -------------------------------------------------------

  #nextReading(tank) {
    const goal = target(PROFILES[tank.profileId]);
    const state = this.#sim.get(tank.id);
    const on = kind => this.#equipment.get(`${tank.id}-${kind}`).state === 'on';
    const noise = size => (this.random() * 2 - 1) * size;
    if (on('HEATER')) state.temperature += (goal.temperature - state.temperature) * 0.3 + noise(0.1);
    else state.temperature += (ROOM_TEMP - state.temperature) * 0.08 + noise(0.05);
    if (on('AIR')) state.oxygen += (OXYGEN_TARGET - state.oxygen) * 0.3 + noise(0.1);
    else state.oxygen = Math.max(2, state.oxygen - 0.3 + noise(0.05));
    const pumpOn = on('PUMP');
    if (pumpOn) state.ammonia += (AMMONIA_TARGET - state.ammonia) * 0.2;
    else state.ammonia += 0.012;
    state.ph += (goal.ph - state.ph) * 0.2 + noise(0.03) - (pumpOn ? 0 : 0.01);
    return {
      temperature: round(state.temperature, 1), ph: round(state.ph, 2), oxygen: round(state.oxygen, 1),
      ammonia: round(Math.max(0, state.ammonia), 3), flow: pumpOn ? Math.round(FLOW_TARGET + noise(50)) : 0,
    };
  }

  simulate() {
    const now = this.now().toISOString();
    let fault = null;
    const running = [...this.#equipment.values()].filter(e => e.state === 'on');
    if (running.length && this.random() < 0.004 * this.#tanks.length) {
      // Something breaks: a pump clogs, a heater trips, an air pump dies.
      const item = running[Math.floor(this.random() * running.length)];
      item.state = 'fault';
      item.updatedAt = now;
      this.#event(`${item.id}_${Date.parse(now)}_fault`, now, 'equipment', item.tankId, item.id, 'fault');
      fault = item.id;
    }
    let opened = 0;
    let closed = 0;
    for (const tank of this.#tanks.filter(t => t.enabled)) {
      const result = this.telemetry({ tankId: tank.id, ...this.#nextReading(tank), timestamp: now });
      opened += result.opened.length;
      closed += result.closed.length;
    }
    this.#recordFacility();
    return { readings: this.#tanks.length, fault, opened, closed, warnings: [] };
  }

  async close() {}
}
