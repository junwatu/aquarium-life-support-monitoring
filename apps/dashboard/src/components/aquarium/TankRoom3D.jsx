import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { RotateCcw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { METRICS, ZONES, fmtMetric, metricTone } from '@/lib/aquarium';

// A game-style 3D view of the tank room. The scene is built once; every 5 s poll only
// updates each tank's state, and the render loop animates fish, bubbles and alerts from it.

const ROW_Z = { Reef: -3.8, Freshwater: 0, Quarantine: 3.8 };
const COL_X = [-5.4, -1.8, 1.8, 5.4];
const TANK = { w: 2.6, h: 1.45, d: 1.1, stand: 0.85 };
const WATER = { w: TANK.w - 0.08, h: TANK.h - 0.16, d: TANK.d - 0.08 };
const ZONE_STYLE = {
  Reef: { water: 0x1d8fd6, fish: [0xff8a3d, 0xffd23f, 0x7ad3ff], decor: 0xff6f91 },
  Freshwater: { water: 0x23a38c, fish: [0xe4572e, 0x76b041, 0xf2c14e], decor: 0x3f9b4b },
  Quarantine: { water: 0x5b8db3, fish: [0xb8c4ce, 0xf0a868, 0x9fb7c9], decor: 0x7d8a96 },
};
const TONE_TINT = { ok: null, warn: new THREE.Color(0xf0a630), late: new THREE.Color(0xff3b30), muted: new THREE.Color(0x6b7280) };
const EQUIP_ORDER = ['PUMP', 'HEATER', 'AIR'];
const OVERVIEW = { target: new THREE.Vector3(0, 1.1, 0.4), camera: new THREE.Vector3(0, 10.5, 14.5) };

function tankTone(tank, profile) {
  if (tank.status === 'offline') return 'muted';
  if (tank.status === 'alert') return 'late';
  return METRICS.some(m => metricTone(profile, m, tank.reading?.[m]) === 'warn') ? 'warn' : 'ok';
}

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildScene(container, theme) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  // Absolute, so the canvas's pixel size never widens its grid column.
  renderer.domElement.className = 'absolute inset-0 block size-full touch-none';
  container.appendChild(renderer.domElement);

  const labels = new CSS2DRenderer();
  Object.assign(labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
  container.appendChild(labels.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
  camera.position.copy(OVERVIEW.camera);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(OVERVIEW.target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 4;
  controls.maxDistance = 26;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.screenSpacePanning = false;

  scene.add(new THREE.HemisphereLight(0xbfe3ff, 0x1a2333, 1.1));
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(6, 12, 8);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x6fb8ff, 0.8);
  rim.position.set(-8, 6, -10);
  scene.add(rim);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0.05 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  const grid = new THREE.GridHelper(40, 40);
  grid.position.y = 0.002;
  grid.material.transparent = true;
  scene.add(grid);

  const env = { renderer, labels, scene, camera, controls, floor, grid, tanks: new Map(), zoneLabels: [] };
  applyTheme(env, theme);

  // Shared geometry and materials keep 12 tanks cheap to draw.
  const shared = {
    stand: new THREE.BoxGeometry(TANK.w + 0.2, TANK.stand, TANK.d + 0.2),
    glass: new THREE.BoxGeometry(TANK.w, TANK.h, TANK.d),
    water: new THREE.BoxGeometry(WATER.w, WATER.h, WATER.d),
    sand: new THREE.BoxGeometry(WATER.w, 0.1, WATER.d),
    fishBody: new THREE.SphereGeometry(1, 12, 8),
    fishTail: new THREE.ConeGeometry(0.06, 0.12, 4),
    bubble: new THREE.SphereGeometry(0.028, 6, 6),
    heater: new THREE.CylinderGeometry(0.035, 0.035, WATER.h * 0.75, 10),
    pump: new THREE.BoxGeometry(0.22, 0.22, 0.18),
    impeller: new THREE.TorusGeometry(0.075, 0.018, 6, 12),
    lamp: new THREE.SphereGeometry(0.055, 10, 10),
    beacon: new THREE.OctahedronGeometry(0.16, 0),
    standMat: new THREE.MeshStandardMaterial({ color: 0x1c2735, roughness: 0.55, metalness: 0.35 }),
    glassMat: new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.07, roughness: 0.05, metalness: 0.1, depthWrite: false }),
    sandMat: new THREE.MeshStandardMaterial({ color: 0xd9c49a, roughness: 1 }),
    bubbleMat: new THREE.MeshStandardMaterial({ color: 0xe8f7ff, transparent: true, opacity: 0.75, emissive: 0x9fdcff, emissiveIntensity: 0.4 }),
    pumpMat: new THREE.MeshStandardMaterial({ color: 0x2b3746, roughness: 0.4, metalness: 0.6 }),
    glow: glowTexture(),
  };
  env.shared = shared;

  const selectRing = new THREE.Mesh(
    new THREE.RingGeometry(1.75, 1.9, 48),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9, side: THREE.DoubleSide }),
  );
  selectRing.rotation.x = -Math.PI / 2;
  selectRing.position.y = 0.01;
  selectRing.visible = false;
  scene.add(selectRing);
  env.selectRing = selectRing;

  return env;
}

function applyTheme(env, theme) {
  const dark = theme === 'dark';
  const bg = new THREE.Color(dark ? 0x060d18 : 0xd8e3ee);
  env.scene.background = bg;
  env.scene.fog = new THREE.Fog(bg, 22, 46);
  env.floor.material.color.set(dark ? 0x0c1626 : 0xc3d0dd);
  env.grid.material.color = new THREE.Color(dark ? 0x1f3a5a : 0x9fb3c8);
  env.grid.material.opacity = dark ? 0.55 : 0.6;
}

function buildTank(env, tank, index) {
  const { shared, scene } = env;
  const style = ZONE_STYLE[tank.zone] ?? ZONE_STYLE.Quarantine;
  const group = new THREE.Group();
  group.position.set(COL_X[index % 4], 0, ROW_Z[tank.zone] ?? 0);
  group.userData.tankId = tank.id;
  scene.add(group);

  const stand = new THREE.Mesh(shared.stand, shared.standMat);
  stand.position.y = TANK.stand / 2;
  group.add(stand);

  const base = TANK.stand + 0.02;
  const glass = new THREE.Mesh(shared.glass, shared.glassMat);
  glass.position.y = base + TANK.h / 2;
  glass.renderOrder = 3;
  group.add(glass);
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.55 });
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(shared.glass), edgeMat);
  edges.position.copy(glass.position);
  group.add(edges);

  const waterMat = new THREE.MeshStandardMaterial({
    color: style.water, emissive: style.water, emissiveIntensity: 0.22,
    transparent: true, opacity: 0.42, roughness: 0.15, metalness: 0, depthWrite: false,
  });
  const water = new THREE.Mesh(shared.water, waterMat);
  water.position.y = base + 0.06 + WATER.h / 2;
  water.renderOrder = 2;
  group.add(water);

  const sand = new THREE.Mesh(shared.sand, shared.sandMat);
  sand.position.y = base + 0.08;
  group.add(sand);

  // Decor: coral for reef, plants for freshwater, a bare pipe for quarantine.
  const decorMat = new THREE.MeshStandardMaterial({ color: style.decor, roughness: 0.7, emissive: style.decor, emissiveIntensity: 0.08 });
  const decorCount = tank.zone === 'Quarantine' ? 1 : 4;
  for (let i = 0; i < decorCount; i += 1) {
    const geo = tank.zone === 'Reef'
      ? new THREE.ConeGeometry(0.09 + (i % 2) * 0.04, 0.28 + (i % 3) * 0.12, 6)
      : tank.zone === 'Freshwater'
        ? new THREE.CylinderGeometry(0.015, 0.03, 0.45 + (i % 3) * 0.15, 5)
        : new THREE.CylinderGeometry(0.07, 0.07, WATER.w * 0.35, 12);
    const m = new THREE.Mesh(geo, decorMat);
    if (tank.zone === 'Quarantine') {
      m.rotation.z = Math.PI / 2;
      m.position.set(-0.4, base + 0.2, -0.2);
    } else {
      geo.computeBoundingBox();
      const hgt = geo.boundingBox.max.y - geo.boundingBox.min.y;
      m.position.set(-0.95 + i * 0.25 + (i > 1 ? 1.1 : 0), base + 0.12 + hgt / 2, -0.25 + (i % 2) * 0.12);
      m.rotation.z = (i % 2 ? 1 : -1) * 0.12;
    }
    group.add(m);
  }

  const fish = [];
  const fishCount = tank.zone === 'Quarantine' ? 3 : 5;
  for (let i = 0; i < fishCount; i += 1) {
    const color = style.fish[i % style.fish.length];
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.4, emissive: color, emissiveIntensity: 0.15 });
    const f = new THREE.Group();
    const body = new THREE.Mesh(shared.fishBody, mat);
    body.scale.set(0.13, 0.07, 0.045);
    const tail = new THREE.Mesh(shared.fishTail, mat);
    tail.rotation.z = Math.PI / 2;
    tail.position.x = -0.16;
    f.add(body, tail);
    const size = 0.8 + ((i * 37) % 10) / 20;
    f.scale.setScalar(size);
    group.add(f);
    fish.push({ obj: f, tail, phase: i * 1.7 + index, speed: 0.35 + ((i * 13) % 7) / 20, lane: (i / Math.max(1, fishCount - 1)) - 0.5, heading: 0 });
  }

  const bubbles = new THREE.InstancedMesh(shared.bubble, shared.bubbleMat, 18);
  const bubbleSeeds = Array.from({ length: 18 }, (_, i) => ({ x: 0.95 + (i % 3) * 0.04, z: -0.3 + (i % 4) * 0.05, offset: i / 18, speed: 0.25 + (i % 5) * 0.05 }));
  group.add(bubbles);

  const heaterMat = new THREE.MeshStandardMaterial({ color: 0x2a2f36, emissive: 0xff6a00, emissiveIntensity: 0, roughness: 0.3, metalness: 0.4 });
  const heater = new THREE.Mesh(shared.heater, heaterMat);
  heater.position.set(-WATER.w / 2 + 0.12, base + 0.06 + WATER.h * 0.5, -WATER.d / 2 + 0.1);
  group.add(heater);

  const pump = new THREE.Mesh(shared.pump, shared.pumpMat);
  pump.position.set(WATER.w / 2 - 0.16, base + WATER.h * 0.72, -WATER.d / 2 + 0.12);
  group.add(pump);
  const impellerMat = new THREE.MeshStandardMaterial({ color: 0x8ab4d8, emissive: 0x38bdf8, emissiveIntensity: 0.3, metalness: 0.5 });
  const impeller = new THREE.Mesh(shared.impeller, impellerMat);
  impeller.position.set(pump.position.x - 0.13, pump.position.y, pump.position.z);
  impeller.rotation.y = Math.PI / 2;
  group.add(impeller);

  // Equipment lamps on the stand front, in the same order as the tile dots.
  const lamps = {};
  EQUIP_ORDER.forEach((kind, i) => {
    const mat = new THREE.MeshStandardMaterial({ color: 0x334155, emissive: 0x000000, emissiveIntensity: 1 });
    const lamp = new THREE.Mesh(shared.lamp, mat);
    lamp.position.set(-0.3 + i * 0.3, TANK.stand * 0.55, TANK.d / 2 + 0.11);
    group.add(lamp);
    lamps[kind] = mat;
  });

  const beaconMat = new THREE.MeshStandardMaterial({ color: 0xff3b30, emissive: 0xff3b30, emissiveIntensity: 1.4 });
  const beacon = new THREE.Mesh(shared.beacon, beaconMat);
  beacon.position.y = base + TANK.h + 1.05;
  beacon.visible = false;
  group.add(beacon);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: shared.glow, color: 0xff3b30, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  halo.position.copy(glass.position);
  halo.scale.set(4.2, 2.6, 1);
  halo.visible = false;
  group.add(halo);

  const label = el('div', 'pointer-events-auto cursor-pointer select-none rounded-md border bg-card/85 px-2 py-1 text-card-foreground shadow-md backdrop-blur-sm transition-colors hover:border-primary');
  label.addEventListener('click', () => env.onSelect?.(tank.id));
  const labelObj = new CSS2DObject(label);
  labelObj.position.set(0, base + TANK.h + 0.25, 0);
  group.add(labelObj);

  const record = {
    id: tank.id, group, edges, edgeMat, water, waterMat, baseWater: new THREE.Color(style.water), fish, bubbles, bubbleSeeds,
    heaterMat, impeller, impellerMat, lamps, beacon, halo, label,
    state: { tone: 'ok', equip: {}, alerts: 0, unacked: 0, lowOxygen: false, ammonia: 0 },
  };
  env.tanks.set(tank.id, record);
  return record;
}

function updateTank(record, tank, profile, selected) {
  const tone = tankTone(tank, profile);
  const equip = Object.fromEntries(tank.equipment.map(e => [e.kind, e.state]));
  const unacked = tank.alerts.filter(a => !a.acknowledged).length;
  record.state = {
    tone, equip, alerts: tank.alerts.length, unacked,
    lowOxygen: tank.breaches.includes('oxygen'),
    ammonia: Math.min(1, (tank.reading?.ammonia ?? 0) / Math.max(0.05, (profile?.ammoniaMax ?? 0.1) * 2)),
  };

  // Water: zone colour, tinted toward amber or red, murkier as ammonia rises.
  const tint = TONE_TINT[tone];
  const color = record.baseWater.clone();
  if (tint) color.lerp(tint, tone === 'late' ? 0.45 : tone === 'warn' ? 0.3 : 0.6);
  color.lerp(new THREE.Color(0x6b8f3a), record.state.ammonia * 0.35);
  record.waterMat.color.copy(color);
  record.waterMat.emissive.copy(color);
  record.waterMat.opacity = 0.4 + record.state.ammonia * 0.25;

  const lampColor = { on: 0x22c55e, off: 0x334155, fault: 0xff3b30 };
  for (const kind of EQUIP_ORDER) {
    const state = equip[kind] ?? 'off';
    record.lamps[kind].color.set(lampColor[state]);
    record.lamps[kind].emissive.set(state === 'off' ? 0x000000 : lampColor[state]);
  }
  record.bubbles.visible = equip.AIR === 'on';
  record.beacon.visible = tank.alerts.length > 0;
  record.halo.visible = tank.alerts.length > 0;
  record.edgeMat.color.set(selected ? 0x38bdf8 : tone === 'late' ? 0xff6b60 : 0x9fd8ff);
  record.edgeMat.opacity = selected ? 1 : 0.55;

  // HUD label, built with textContent only.
  const tempTone = metricTone(profile, 'temperature', tank.reading?.temperature);
  const toneText = { ok: 'text-ok', warn: 'text-warn', late: 'text-late', muted: 'text-muted-foreground' };
  const label = record.label;
  label.replaceChildren();
  label.classList.toggle('border-primary', selected);
  label.classList.toggle('border-late', !selected && tone === 'late');
  const top = el('div', 'flex items-center gap-1.5');
  top.append(el('span', 'font-mono text-[11px] font-bold', tank.id));
  top.append(el('span', cn('font-mono text-[11px] font-semibold tabular-nums', toneText[tempTone]), fmtMetric('temperature', tank.reading?.temperature)));
  label.append(top);
  // Healthy tanks that are not selected get a one-line tag, so the room stays readable.
  if (!selected && !tank.alerts.length && tone === 'ok') {
    label.classList.add('opacity-80');
    return;
  }
  label.classList.remove('opacity-80');
  const status = tank.status === 'offline' ? 'No data'
    : tank.alerts.length ? `${tank.alerts.length} alert${tank.alerts.length > 1 ? 's' : ''}${unacked ? '' : ' · ack'}`
      : tone === 'warn' ? 'Near limit' : 'Stable';
  const pill = el('div', cn('mt-0.5 rounded px-1 text-center text-[10px] font-semibold',
    tank.alerts.length ? (unacked ? 'bg-late text-destructive-foreground' : 'bg-late-soft text-late')
      : tone === 'warn' ? 'bg-warn-soft text-warn' : tank.status === 'offline' ? 'bg-muted text-muted-foreground' : 'bg-ok-soft text-ok'), status);
  label.append(pill);
}

function animate(env, t, dt, reduced) {
  const pace = reduced ? 0.25 : 1;
  for (const r of env.tanks.values()) {
    const { equip, unacked, lowOxygen } = r.state;
    const pumpOn = equip.PUMP === 'on';
    const flowPace = (pumpOn ? 1 : 0.35) * pace;
    const waterY = r.water.position.y;

    r.fish.forEach(f => {
      const u = t * f.speed * flowPace + f.phase;
      const x = Math.sin(u) * (WATER.w / 2 - 0.25);
      const dx = Math.cos(u);
      const depth = lowOxygen ? WATER.h * 0.32 : f.lane * WATER.h * 0.45;
      f.obj.position.set(x, waterY + depth + Math.sin(u * 2.3) * 0.06, Math.sin(u * 1.7 + f.phase) * (WATER.d / 2 - 0.18));
      const targetHeading = dx >= 0 ? 0 : Math.PI;
      f.heading += (targetHeading - f.heading) * Math.min(1, dt * 4);
      f.obj.rotation.y = f.heading;
      f.tail.rotation.y = Math.sin(t * 12 * flowPace + f.phase) * 0.5;
    });

    if (r.bubbles.visible) {
      const m = new THREE.Matrix4();
      const bottom = waterY - WATER.h / 2 + 0.1;
      r.bubbleSeeds.forEach((b, i) => {
        const p = (b.offset + t * b.speed * pace) % 1;
        m.makeTranslation(b.x - WATER.w / 2 + Math.sin(t * 3 + i) * 0.02, bottom + p * (WATER.h - 0.15), b.z);
        r.bubbles.setMatrixAt(i, m);
      });
      r.bubbles.instanceMatrix.needsUpdate = true;
    }

    const blink = Math.sin(t * 8) > 0 ? 1 : 0.15;
    if (equip.PUMP === 'on') r.impeller.rotation.x += dt * 9 * pace;
    r.impellerMat.emissiveIntensity = equip.PUMP === 'on' ? 0.5 : equip.PUMP === 'fault' ? blink : 0;
    r.impellerMat.emissive.set(equip.PUMP === 'fault' ? 0xff3b30 : 0x38bdf8);
    r.heaterMat.emissive.set(equip.HEATER === 'fault' ? 0xff3b30 : 0xff6a00);
    r.heaterMat.emissiveIntensity = equip.HEATER === 'on' ? 0.9 + Math.sin(t * 1.5) * 0.25 : equip.HEATER === 'fault' ? blink : 0;
    for (const kind of EQUIP_ORDER) {
      if (equip[kind] === 'fault') r.lamps[kind].emissiveIntensity = blink * 2;
      else r.lamps[kind].emissiveIntensity = 1;
    }

    if (r.beacon.visible) {
      const pulse = 0.5 + 0.5 * Math.sin(t * (unacked ? 5 : 2));
      r.beacon.rotation.y += dt * 2.5;
      r.beacon.position.y = TANK.stand + TANK.h + 1.1 + Math.sin(t * 2) * 0.08;
      r.beacon.material.emissiveIntensity = 0.8 + pulse * 1.6;
      r.halo.material.opacity = (unacked ? 0.35 : 0.15) + pulse * (unacked ? 0.35 : 0.15);
    }
  }
  if (env.selectRing.visible) env.selectRing.material.opacity = 0.55 + 0.35 * Math.sin(t * 3);
}

function disposeScene(env) {
  env.scene.traverse(obj => {
    obj.geometry?.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    mats.forEach(m => { m.map?.dispose(); m.dispose(); });
  });
  env.controls.dispose();
  env.renderer.dispose();
  env.renderer.domElement.remove();
  env.labels.domElement.remove();
}

export default function TankRoom3D({ tanks, profiles, selectedId, onSelect, theme }) {
  const hostRef = useRef(null);
  const envRef = useRef(null);
  const [failed, setFailed] = useState(false);
  const [hovered, setHovered] = useState(null);

  // Build the scene once.
  useEffect(() => {
    const host = hostRef.current;
    let env;
    try {
      env = buildScene(host, theme);
    } catch {
      setFailed(true);
      return undefined;
    }
    envRef.current = env;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const clock = new THREE.Clock();
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let frame;
    let down = null;

    const resize = () => {
      const { clientWidth: w, clientHeight: h } = host;
      if (!w || !h) return;
      env.renderer.setSize(w, h, false);
      env.labels.setSize(w, h);
      env.camera.aspect = w / h;
      env.camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    resize();

    const pick = event => {
      const rect = env.renderer.domElement.getBoundingClientRect();
      pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointer, env.camera);
      const groups = [...env.tanks.values()].map(r => r.group);
      const hit = raycaster.intersectObjects(groups, true)[0];
      let obj = hit?.object;
      while (obj && !obj.userData.tankId) obj = obj.parent;
      return obj?.userData.tankId ?? null;
    };
    const canvas = env.renderer.domElement;
    const onDown = e => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = e => {
      // A click selects; a drag orbits.
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) {
        const id = pick(e);
        if (id) env.onSelect?.(id);
      }
      down = null;
    };
    const onMove = e => {
      if (e.buttons) return;
      const id = pick(e);
      canvas.style.cursor = id ? 'pointer' : 'grab';
      setHovered(id);
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointermove', onMove);

    const loop = () => {
      frame = requestAnimationFrame(loop);
      const dt = Math.min(clock.getDelta(), 0.1);
      const t = clock.elapsedTime;
      const goal = env.goal;
      if (goal) {
        const k = reduced ? 1 : Math.min(1, dt * 3.2);
        env.controls.target.lerp(goal.target, k);
        env.camera.position.lerp(goal.camera, k);
        if (env.camera.position.distanceTo(goal.camera) < 0.05) env.goal = null;
      }
      env.controls.update();
      animate(env, t, dt, reduced);
      env.renderer.render(env.scene, env.camera);
      env.labels.render(env.scene, env.camera);
    };
    loop();

    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointermove', onMove);
      disposeScene(env);
      envRef.current = null;
    };
    // The scene is built once; theme and data changes are applied by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { if (envRef.current) envRef.current.onSelect = onSelect; }, [onSelect]);
  useEffect(() => { if (envRef.current) applyTheme(envRef.current, theme); }, [theme]);

  // Apply each poll's data to the scene.
  useEffect(() => {
    const env = envRef.current;
    if (!env) return;
    for (const zone of ZONES) {
      tanks.filter(t => t.zone === zone).forEach((tank, i) => {
        const record = env.tanks.get(tank.id) ?? buildTank(env, tank, i);
        updateTank(record, tank, profiles?.[tank.profileId], tank.id === selectedId);
      });
    }
  }, [tanks, profiles, selectedId]);

  // Fly to the selected tank.
  useEffect(() => {
    const env = envRef.current;
    const record = selectedId && env?.tanks.get(selectedId);
    if (!env) return;
    env.selectRing.visible = Boolean(record);
    if (!record) return;
    const p = record.group.position;
    env.selectRing.position.set(p.x, 0.01, p.z);
    env.goal = { target: new THREE.Vector3(p.x, TANK.stand + TANK.h * 0.55, p.z), camera: new THREE.Vector3(p.x + 2, 5.4, p.z + 8) };
  }, [selectedId, tanks.length]);

  const resetView = () => {
    if (envRef.current) envRef.current.goal = { target: OVERVIEW.target.clone(), camera: OVERVIEW.camera.clone() };
  };

  const alerting = tanks.filter(t => t.alerts.length);

  return (
    <section aria-label="Tank room, 3D view" className="relative flex min-h-[420px] min-w-0 flex-col overflow-hidden rounded-lg border bg-card">
      {/* isolate: the label layer sets z-index per label, so keep it below the HUD */}
      <div ref={hostRef} className="relative isolate min-h-0 flex-1" />

      {failed && (
        <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-muted-foreground">
          3D view needs WebGL, which this browser has turned off. Switch back to the grid view.
        </div>
      )}

      {/* HUD: zone legend and equipment lamp key */}
      <div className="pointer-events-none absolute left-3 top-3 flex flex-col gap-1.5 rounded-md border bg-card/80 px-2.5 py-2 text-[11px] shadow-sm backdrop-blur-sm">
        <span className="font-semibold uppercase tracking-wide text-muted-foreground">Tank room</span>
        <span className="hidden text-muted-foreground sm:inline">Back → front: {ZONES.join(' · ')}</span>
        <span className="hidden items-center gap-2 text-muted-foreground sm:flex">
          Lamps: pump · heater · air
          <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-ok" /> on</span>
          <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-muted-foreground/50" /> off</span>
          <span className="flex items-center gap-1"><span className="size-2 animate-pulse rounded-full bg-late" /> fault</span>
        </span>
      </div>

      <button
        type="button"
        onClick={resetView}
        className="absolute right-3 top-3 inline-flex h-7 items-center gap-1.5 rounded-md border bg-card/85 px-2 text-xs font-semibold shadow-sm backdrop-blur-sm hover:border-primary"
      >
        <RotateCcw className="size-3.5" /> Overview
      </button>

      {/* Minimap: every tank as a button, so the room works by keyboard too */}
      <div className="absolute inset-x-3 bottom-3 flex flex-wrap items-center gap-1.5 rounded-md border bg-card/85 p-1.5 shadow-sm backdrop-blur-sm">
        {ZONES.map(zone => (
          <div key={zone} className="flex items-center gap-1">
            {tanks.filter(t => t.zone === zone).map(t => {
              const tone = tankTone(t, profiles?.[t.profileId]);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onSelect(t.id)}
                  aria-pressed={t.id === selectedId}
                  title={`${t.name}${t.alerts.length ? ` · ${t.alerts.length} alert${t.alerts.length > 1 ? 's' : ''}` : ''}`}
                  className={cn(
                    'h-6 rounded px-1.5 font-mono text-[10px] font-bold transition-colors',
                    tone === 'late' ? 'bg-late text-destructive-foreground' : tone === 'warn' ? 'bg-warn-soft text-warn' : tone === 'muted' ? 'bg-muted text-muted-foreground' : 'bg-ok-soft text-ok',
                    t.id === selectedId && 'ring-2 ring-primary ring-offset-1 ring-offset-card',
                    t.id === hovered && t.id !== selectedId && 'ring-1 ring-primary/60',
                  )}
                >
                  {t.id}
                </button>
              );
            })}
          </div>
        ))}
        <span className="ml-auto hidden px-1 text-[11px] text-muted-foreground sm:inline">
          {alerting.length ? `${alerting.length} tank${alerting.length > 1 ? 's need' : ' needs'} attention` : 'All tanks stable'} · drag to orbit · scroll to zoom
        </span>
      </div>
    </section>
  );
}
