const TANK_RE = /^(R0[1-4]|F0[1-4]|Q0[1-4])$/;
const EQUIPMENT_RE = /^(R0[1-4]|F0[1-4]|Q0[1-4])-(PUMP|HEATER|AIR)$/;
const ALERT_RE = /^(R0[1-4]|F0[1-4]|Q0[1-4])_(temperature|ph|oxygen|ammonia|flow)_\d{1,15}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SENSOR_RANGES = { temperature: [0, 40], ph: [0, 14], oxygen: [0, 20], ammonia: [0, 10], flow: [0, 10000] };
export const MAINTENANCE_KINDS = ['water_change', 'dose_buffer', 'clean_filter', 'feed'];

function invalid(message) { throw Object.assign(new Error(message), { name: 'ValueError' }); }

export function telemetryPayload(body) {
  if (typeof body.tankId !== 'string' || !TANK_RE.test(body.tankId)) invalid('Invalid tank');
  const out = { tankId: body.tankId };
  for (const [metric, [low, high]] of Object.entries(SENSOR_RANGES)) {
    const value = body[metric];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) invalid(`${metric} must be a number from ${low} to ${high}`);
    out[metric] = value;
  }
  // Sensors send their own timestamp: it is the row key, so a resent reading overwrites itself.
  if (body.timestamp !== undefined) {
    if (typeof body.timestamp !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(body.timestamp) || Number.isNaN(Date.parse(body.timestamp))) {
      invalid('timestamp must be an ISO 8601 date-time with a time zone');
    }
    out.timestamp = body.timestamp;
  }
  return out;
}

export function ackPayload(body) {
  if (typeof body.alertId !== 'string' || !ALERT_RE.test(body.alertId)) invalid('Invalid alertId');
  return { alertId: body.alertId };
}

export function equipmentPayload(body) {
  if (typeof body.commandId !== 'string' || !UUID_RE.test(body.commandId)) invalid('Provide a UUID commandId so retries are idempotent');
  if (typeof body.equipmentId !== 'string' || !EQUIPMENT_RE.test(body.equipmentId)) invalid('Invalid equipment');
  if (body.state !== 'on' && body.state !== 'off') invalid('state must be on or off');
  return { commandId: body.commandId.toLowerCase(), equipmentId: body.equipmentId, state: body.state };
}

export function maintenancePayload(body) {
  if (typeof body.logId !== 'string' || !UUID_RE.test(body.logId)) invalid('Provide a UUID logId so retries are idempotent');
  if (typeof body.tankId !== 'string' || !TANK_RE.test(body.tankId)) invalid('Invalid tank');
  if (!MAINTENANCE_KINDS.includes(body.kind)) invalid(`kind must be one of ${MAINTENANCE_KINDS.join(', ')}`);
  const note = body.note ?? '';
  if (typeof note !== 'string' || note.length > 120) invalid('note must be text of at most 120 characters');
  return { logId: body.logId.toLowerCase(), tankId: body.tankId, kind: body.kind, note };
}

function hoursParam(hours) {
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) invalid('hours must be an integer from 1 to 168');
  return hours;
}

export class AquariumService {
  #timer;
  #busy = false;
  #lastError = null;
  #lastWarnings = [];
  constructor(store) { this.store = store; }
  get simulator() { return { running: Boolean(this.#timer), busy: this.#busy, lastError: this.#lastError, warnings: this.#lastWarnings }; }
  async snapshot() { return { ...await this.store.request('snapshot'), simulator: this.simulator }; }
  async telemetry(body) { return this.store.request('telemetry', telemetryPayload(body)); }
  async acknowledge(body) { return this.store.request('acknowledge', ackPayload(body)); }
  async setEquipment(body) { return this.store.request('set_equipment', equipmentPayload(body)); }
  async maintenance(body) { return this.store.request('maintenance', maintenancePayload(body)); }
  async events() { return this.store.request('events'); }
  async history(hours) { return this.store.request('history', { hours: hoursParam(hours) }); }
  async telemetryHistory(tankId, hours) {
    if (!TANK_RE.test(tankId)) invalid('Invalid tank');
    return this.store.request('telemetry_history', { tankId, hours: hoursParam(hours) });
  }
  startSimulator() {
    if (this.#timer) return this.simulator;
    this.#lastError = null;
    this.#timer = setInterval(async () => {
      if (this.#busy) return;
      this.#busy = true;
      try {
        const result = await this.store.request('simulate');
        this.#lastWarnings = result.warnings || [];
      } catch (error) {
        this.#lastError = error.message;
        this.stopSimulator();
      } finally { this.#busy = false; }
    }, 5000);
    return this.simulator;
  }
  stopSimulator() { clearInterval(this.#timer); this.#timer = null; return this.simulator; }
  async close() { this.stopSimulator(); await this.store.close(); }
}
