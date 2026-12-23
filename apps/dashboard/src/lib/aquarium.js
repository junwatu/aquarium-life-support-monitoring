export async function api(path, payload) {
  const res = await fetch(path, {
    ...(payload
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
      : {}),
    signal: AbortSignal.timeout(35000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export const ZONES = ['Reef', 'Freshwater', 'Quarantine'];

export const METRICS = ['temperature', 'ph', 'oxygen', 'ammonia', 'flow'];
export const METRIC_META = {
  temperature: { label: 'Temp', long: 'Temperature', unit: '°C', digits: 1 },
  ph: { label: 'pH', long: 'pH', unit: '', digits: 2 },
  oxygen: { label: 'O₂', long: 'Dissolved oxygen', unit: 'mg/L', digits: 1 },
  ammonia: { label: 'NH₃', long: 'Ammonia', unit: 'ppm', digits: 3 },
  flow: { label: 'Flow', long: 'Pump flow', unit: 'L/h', digits: 0 },
};

export const EQUIPMENT_LABEL = { PUMP: 'Circulation pump', HEATER: 'Heater', AIR: 'Air pump' };
export const MAINTENANCE = [
  { kind: 'water_change', label: 'Water change' },
  { kind: 'dose_buffer', label: 'Dose buffer' },
  { kind: 'clean_filter', label: 'Clean filter' },
  { kind: 'feed', label: 'Feed' },
];
export const MAINTENANCE_LABEL = Object.fromEntries(MAINTENANCE.map(m => [m.kind, m.label]));

export const fmtTime = v => new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function fmtAgo(v, now) {
  const s = Math.max(0, Math.round((now - new Date(v).getTime()) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return fmtTime(v);
}

export function fmtMetric(metric, value, withUnit = true) {
  if (value === null || value === undefined) return '—';
  const { digits, unit } = METRIC_META[metric];
  return `${value.toFixed(digits)}${withUnit && unit ? ` ${unit}` : ''}`;
}

// Same bounds as the server's limits(): [low, high], null = no bound on that side.
export function range(profile, metric) {
  if (!profile) return [null, null];
  return {
    temperature: [profile.tempMin, profile.tempMax],
    ph: [profile.phMin, profile.phMax],
    oxygen: [profile.oxygenMin, null],
    ammonia: [null, profile.ammoniaMax],
    flow: [profile.flowMin, null],
  }[metric];
}

export function fmtRange(profile, metric) {
  const [low, high] = range(profile, metric);
  const f = v => fmtMetric(metric, v, false);
  if (low !== null && high !== null) return `${f(low)}–${f(high)}`;
  if (low !== null) return `≥ ${f(low)}`;
  return `≤ ${f(high)}`;
}

// late: outside the range. warn: inside, but within 10% of the band (or of the one-sided limit).
export function metricTone(profile, metric, value) {
  if (value === null || value === undefined || !profile) return 'muted';
  const [low, high] = range(profile, metric);
  if ((low !== null && value < low) || (high !== null && value > high)) return 'late';
  const margin = low !== null && high !== null ? (high - low) * 0.1 : Math.abs(low ?? high) * 0.1;
  if ((low !== null && value < low + margin) || (high !== null && value > high - margin)) return 'warn';
  return 'ok';
}

export const EVENT_LABEL = {
  alert_open: 'Alert',
  alert_close: 'Cleared',
  alert_ack: 'Ack',
  equipment: 'Equipment',
  maintenance: 'Maintenance',
};
