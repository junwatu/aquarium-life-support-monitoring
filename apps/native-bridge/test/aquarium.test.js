import assert from 'node:assert/strict';
import test from 'node:test';
import { DemoStore } from '../src/demo-store.js';
import { ackPayload, equipmentPayload, maintenancePayload, telemetryPayload } from '../src/aquarium-service.js';
import { createAquariumServer, isAllowedOrigin } from '../src/server.js';

const NOW = () => new Date('2026-01-01T12:00:00Z');
const C1 = '5b5207cb-92ab-491e-b410-132535258ba1';
const C2 = '6b5207cb-92ab-491e-b410-132535258ba2';
const L1 = '7b5207cb-92ab-491e-b410-132535258ba1';
const GOOD_REEF = { temperature: 25.5, ph: 8.15, oxygen: 7.5, ammonia: 0.01, flow: 1000 };
const at = m => new Date(NOW().getTime() + m * 60_000).toISOString();
const tankOf = (facility, id) => facility.tanks.find(t => t.id === id);

test('payload validation', () => {
  assert.deepEqual(telemetryPayload({ tankId: 'R01', ...GOOD_REEF }), { tankId: 'R01', ...GOOD_REEF });
  assert.throws(() => telemetryPayload({ tankId: 'X01', ...GOOD_REEF }), /tank/);
  assert.throws(() => telemetryPayload({ tankId: 'R01', ...GOOD_REEF, ph: 15 }), /ph must be/);
  assert.throws(() => telemetryPayload({ tankId: 'R01', ...GOOD_REEF, timestamp: '2026-01-01T12:00:00' }), /time zone/);
  assert.deepEqual(ackPayload({ alertId: 'Q02_flow_1767268800000' }), { alertId: 'Q02_flow_1767268800000' });
  assert.throws(() => ackPayload({ alertId: 'Q02_salinity_1' }), /alertId/);
  assert.deepEqual(equipmentPayload({ commandId: C1.toUpperCase(), equipmentId: 'F01-AIR', state: 'off' }), { commandId: C1, equipmentId: 'F01-AIR', state: 'off' });
  assert.throws(() => equipmentPayload({ commandId: C1, equipmentId: 'F01-AIR', state: 'fault' }), /state/);
  assert.deepEqual(maintenancePayload({ logId: L1, tankId: 'Q01', kind: 'feed' }), { logId: L1, tankId: 'Q01', kind: 'feed', note: '' });
  assert.throws(() => maintenancePayload({ logId: L1, tankId: 'Q01', kind: 'paint' }), /kind/);
});

test('seed: 12 tanks, 36 pieces of equipment, Q02 pump fault with open alerts', async () => {
  const facility = await new DemoStore({ now: NOW }).request('snapshot');
  assert.equal(facility.tanks.length, 12);
  assert.equal(facility.tanks.flatMap(t => t.equipment).length, 36);
  assert.deepEqual(facility.stats, { tanks: 12, reporting: 12, tanksInAlert: 1, activeAlerts: 2, unacknowledged: 2, equipmentFaults: 1, equipmentOff: 0 });
  const q02 = tankOf(facility, 'Q02');
  assert.equal(q02.status, 'alert');
  assert.deepEqual(q02.breaches, ['ammonia', 'flow']);
  assert.deepEqual(q02.alerts.map(a => a.metric).sort(), ['ammonia', 'flow']);
  assert.deepEqual(Object.keys(facility.profiles).sort(), ['FRESH', 'QUARANTINE', 'REEF']);
});

test('alerts open once per metric and close when back in range', async () => {
  const store = new DemoStore({ now: NOW });
  const first = await store.request('telemetry', { tankId: 'R01', ...GOOD_REEF, temperature: 28.2, oxygen: 5.1, timestamp: at(1) });
  assert.deepEqual(first.breaches, ['oxygen', 'temperature']);
  assert.equal(first.opened.length, 2);
  const again = await store.request('telemetry', { tankId: 'R01', ...GOOD_REEF, temperature: 28.4, oxygen: 5.0, timestamp: at(2) });
  assert.deepEqual(again.opened, []);
  const partial = await store.request('telemetry', { tankId: 'R01', ...GOOD_REEF, temperature: 28.4, timestamp: at(3) });
  assert.deepEqual(partial.closed, [first.opened.find(id => id.includes('_oxygen_'))]);
  const healed = await store.request('telemetry', { tankId: 'R01', ...GOOD_REEF, timestamp: at(4) });
  assert.equal(healed.closed.length, 1);
  const types = (await store.request('events')).filter(e => e.tankId === 'R01').map(e => e.type);
  assert.deepEqual(types, ['alert_close', 'alert_close', 'alert_open', 'alert_open']);
});

test('a resent reading overwrites, and an older reading does not change alerts', async () => {
  const store = new DemoStore({ now: NOW });
  await store.request('telemetry', { tankId: 'F01', temperature: 25, ph: 7.1, oxygen: 7.5, ammonia: 0.01, flow: 1000, timestamp: at(5) });
  await store.request('telemetry', { tankId: 'F01', temperature: 25, ph: 7.1, oxygen: 7.5, ammonia: 0.01, flow: 1000, timestamp: at(5) });
  const late = await store.request('telemetry', { tankId: 'F01', temperature: 35, ph: 7.1, oxygen: 7.5, ammonia: 0.01, flow: 1000, timestamp: at(4) });
  assert.deepEqual(late.opened, []);
  const history = await store.request('telemetry_history', { tankId: 'F01', hours: 1 });
  assert.equal(history.points.length, 3, 'seed + one overwritten reading + one late reading');
  assert.equal(history.summary.temperature.max, 35);
  await assert.rejects(store.request('telemetry', { tankId: 'F01', ...GOOD_REEF, timestamp: '2025-01-01T00:00:00Z' }), /last 7 days/);
});

test('acknowledging an alert is idempotent', async () => {
  const store = new DemoStore({ now: NOW });
  const alertId = tankOf(await store.request('snapshot'), 'Q02').alerts[0].id;
  assert.equal((await store.request('acknowledge', { alertId })).replayed, false);
  assert.equal((await store.request('acknowledge', { alertId })).replayed, true);
  assert.equal((await store.request('snapshot')).stats.unacknowledged, 1);
  await assert.rejects(store.request('acknowledge', { alertId: 'R01_ph_1' }), /not found/);
});

test('equipment commands replay by commandId and a reset pump clears the alerts', async () => {
  const store = new DemoStore({ now: NOW, random: () => 0.5 });
  const reset = await store.request('set_equipment', { commandId: C1, equipmentId: 'Q02-PUMP', state: 'on' });
  assert.equal(reset.changed, true);
  assert.equal((await store.request('set_equipment', { commandId: C1, equipmentId: 'Q02-PUMP', state: 'on' })).replayed, true);
  await assert.rejects(store.request('set_equipment', { commandId: C1, equipmentId: 'Q02-PUMP', state: 'off' }), /different command/);
  await assert.rejects(store.request('set_equipment', { commandId: C2, equipmentId: 'Q09-PUMP', state: 'on' }), /not found/);
  for (let i = 0; i < 10; i++) await store.request('simulate');
  const q02 = tankOf(await store.request('snapshot'), 'Q02');
  assert.equal(q02.status, 'ok', 'with the pump running, flow returns and ammonia decays');
});

test('maintenance replays by logId; a water change lowers ammonia in the model', async () => {
  const store = new DemoStore({ now: NOW, random: () => 0.99 });
  const first = await store.request('maintenance', { logId: L1, tankId: 'Q02', kind: 'water_change', note: '30%' });
  assert.equal(first.replayed, false);
  assert.equal((await store.request('maintenance', { logId: L1, tankId: 'Q02', kind: 'water_change' })).replayed, true);
  await assert.rejects(store.request('maintenance', { logId: L1, tankId: 'Q02', kind: 'feed' }), /different task/);
  await store.request('simulate');
  const q02 = tankOf(await store.request('snapshot'), 'Q02');
  assert.ok(q02.reading.ammonia < 0.1, `ammonia ${q02.reading.ammonia} should drop below the quarantine limit`);
  assert.equal(q02.lastMaintenance.kind, 'water_change');
});

test('the simulator reads every tank and records facility history', async () => {
  const store = new DemoStore({ now: NOW });
  const result = await store.request('simulate');
  assert.equal(result.readings, 12);
  const history = await store.request('history', { hours: 24 });
  assert.equal(history.points.length, 2);
  assert.deepEqual(Object.keys(history.points[0]).sort(), ['activeAlerts', 'equipmentFaults', 'tanksInAlert', 'timestamp']);
});

test('loopback origin aliases are allowed, external origins are not', () => {
  const configured = 'http://127.0.0.1:3005';
  assert.equal(isAllowedOrigin(undefined, configured), true);
  assert.equal(isAllowedOrigin('http://localhost:5173', configured), true);
  assert.equal(isAllowedOrigin('https://evil.example.com', configured), false);
});

test('HTTP status codes', async t => {
  const { server, service } = createAquariumServer(new DemoStore({ now: NOW }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await service.close(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, payload, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload) });

  const facility = await (await fetch(`${base}/api/facility`)).json();
  const alertId = tankOf(facility, 'Q02').alerts[0].id;
  assert.equal((await post('/api/telemetry', { tankId: 'R01', ...GOOD_REEF })).status, 201);
  assert.equal((await post('/api/telemetry', { tankId: 'R01' })).status, 400);
  assert.equal((await post('/api/alerts/ack', { alertId })).status, 200);
  assert.equal((await post('/api/alerts/ack', { alertId: 'R01_ph_1' })).status, 404);
  assert.equal((await post('/api/equipment', { commandId: C1, equipmentId: 'R01-AIR', state: 'off' })).status, 201);
  assert.equal((await post('/api/equipment', { commandId: C1, equipmentId: 'R01-AIR', state: 'off' })).status, 200);
  assert.equal((await post('/api/equipment', { commandId: C1, equipmentId: 'R01-AIR', state: 'on' })).status, 409);
  assert.equal((await post('/api/maintenance', { logId: L1, tankId: 'R01', kind: 'feed' })).status, 201);
  assert.equal((await post('/api/maintenance', { logId: L1, tankId: 'R01', kind: 'feed' })).status, 200);
  assert.equal((await fetch(`${base}/api/tanks/R01/telemetry?hours=1`)).status, 200);
  assert.equal((await fetch(`${base}/api/tanks/X99/telemetry?hours=1`)).status, 400);
  assert.equal((await post('/api/equipment', {}, { Origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await fetch(`${base}/api/maintenance`, { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(`${base}/api/history?hours=0`)).status, 400);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});

test('events are sorted by timestamp, newest first, whatever order they were added in', async () => {
  const store = new DemoStore({ now: NOW });
  await store.request('telemetry', { tankId: 'R01', ...GOOD_REEF, temperature: 28.2, timestamp: at(1) });
  await store.request('maintenance', { logId: L1, tankId: 'Q01', kind: 'feed', note: '' });
  const events = await store.request('events');
  assert.equal(events[0].type, 'alert_open');
  const times = events.map(e => Date.parse(e.timestamp));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
});
