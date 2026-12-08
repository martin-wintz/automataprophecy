// THE RAISING (working title)
//
// From one of the first images of Automata Prophecy: people who spend all their
// time building strange elaborate structures out of wood and cloth, climbing
// them as they build, for no end purpose. Here the people are away. The thing
// they are raising stands on a spur in high mountains, and you climb it.
//
// THIS FILE IS THE GREY RIG. No mountains yet, no weather, no cloth worth the
// name. It exists so the hands can be felt in a headset before anything is
// dressed: grip, haul, let go, fly, catch, fall, be caught.
//
// The rule of the rig, which the real structure keeps:
//   thin things can be gripped   poles, rungs, cord, hanging straps
//   thick things cannot          the masts that carry it all
//   the builders spanned gaps they could jump. You cannot reach across them.
//   below every gap something is slung to catch you.
//
// The course, bottom to top:
//   a ladder, a rail to traverse, a drop onto the first deck            (hands)
//   a short ladder that stops, a bar 1.9 m above its last rung          (a dyno, straight up)
//   a rail off its end, a strap hanging 2.3 m out to the side           (a dyno, sideways)
//   a last ladder that stops 2.3 m short of the bar under the top deck  (a long dyno, over a long drop)
//
// While both hands are off, time runs slow and the light changes. That is the
// one piece of the finished vignette already here: the flight is where the
// shepherds touch you.

import * as THREE from 'three';
import { createWorld, HARNESS } from '../../lib/world.js';
import { createClimb } from '../../lib/climb.js';

const world = createWorld({
  title: 'The Raising',
  epigraph: '',
  eyeHeight: 1.65,
  near: 0.04,
  far: 600,
  walkSpeed: 2.2,
  runSpeed: 4,
  start: { position: [0, 0, 0.1], yaw: 0 },
  hint: 'Headset: squeeze to grip, pull to climb, let go while moving to fly, squeeze to catch · Mouse: each button is a hand; look at a pole and press; release mid-pull to throw',
});
const { scene } = world;
world.renderer.outputColorSpace = THREE.SRGBColorSpace; // the rig uses three's stock materials, which expect this
const climb = createClimb(world);

// ---- the rig, as plain numbers ----
const Z = -0.5;            // the face you climb
const WOOD = 0xcfc7b8, RAIL = 0xb9b0a0, MAST = 0x6f6a63, SAFFRON = 0xe0a63a, MADDER = 0xb5432f, INDIGO = 0x3d4f86, DECK = 0x9a948a, NET = 0xd8cfbd;
const draw = []; // { a, b, r, color }
const v = (x, y, z = Z) => new THREE.Vector3(x, y, z);

function pole(a, b, r, color, kind = 'pole') { climb.addHold(a, b, r, kind); draw.push({ a, b, r, color }); }
function mast(a, b, r = 0.09) { draw.push({ a, b, r, color: MAST }); } // too thick to grip
function ladder(x, y0, y1, tail = 0.5, color = WOOD, half = 0.36) {
  const ys = [];
  for (let y = y0; y <= y1 + 1e-6; y += 0.4) { pole(v(x - half, y), v(x + half, y), 0.022, color, 'rung'); ys.push(y); }
  pole(v(x - half, y0 - tail), v(x - half, y1 + 0.15), 0.028, RAIL);
  pole(v(x + half, y0 - tail), v(x + half, y1 + 0.15), 0.028, RAIL);
  return ys;
}
const decks = [];
function deck(x0, x1, y, soft = false, z0 = -0.35, z1 = 1.7) { climb.addFloor({ x0, x1, z0, z1, y, soft }); decks.push({ x0, x1, z0, z1, y, soft }); }
const cloths = []; // { top: Vector3, width, length, color }

// 1. hands: ladder, rail, first deck
const L1 = ladder(0, 0.6, 6.6);
pole(v(-0.5, 7.1), v(3.3, 7.1), 0.026, RAIL, 'rail');
pole(v(-0.36, 6.7), v(-0.36, 7.1), 0.028, RAIL); pole(v(0.36, 6.7), v(0.36, 7.1), 0.028, RAIL);
deck(1.2, 3.3, 5.0);

// 2. first dyno, straight up: the ladder stops at 7.5, the bar is at 9.4
const L2 = ladder(2.25, 5.5, 7.5);
pole(v(1.6, 9.4), v(2.9, 9.4), 0.03, SAFFRON, 'bar');
cloths.push({ top: v(2.75, 9.4), width: 0.22, length: 1.1, color: SAFFRON });
const L3 = ladder(2.25, 9.8, 11.8, 0.35);
pole(v(2.7, 12.2), v(-1.3, 12.2), 0.026, RAIL, 'rail');
pole(v(1.89, 11.9), v(1.89, 12.2), 0.028, RAIL); pole(v(2.61, 11.9), v(2.61, 12.2), 0.028, RAIL);
deck(-2.4, -0.3, 10.0);

// 3. second dyno, sideways: a rail off the deck ends in air; a strap hangs 2.3 m beyond
const L4 = ladder(-1.6, 10.5, 12.1);
pole(v(-1.3, 12.5), v(-3.0, 12.5), 0.026, RAIL, 'rail');
pole(v(-1.24, 12.2), v(-1.24, 12.5), 0.028, RAIL); pole(v(-1.96, 12.2), v(-1.96, 12.5), 0.028, RAIL);
pole(v(-5.3, 13.7), v(-5.3, 10.9), 0.07, MADDER, 'strap'); // cloth: wide, forgiving
pole(v(-5.9, 13.75), v(-4.7, 13.75), 0.03, MADDER, 'bar');
deck(-6.3, -2.55, 8.4, true);                               // the sling under it
const L4b = ladder(-2.95, 9.0, 12.2);                       // and the way back up from the sling

// 4. the long one: the last ladder stops at 16.4; the bar is at 18.7; the sling is ten metres down
const L5 = ladder(-5.3, 14.2, 16.4);
pole(v(-6.0, 18.7), v(-4.6, 18.7), 0.03, INDIGO, 'bar');
cloths.push({ top: v(-4.75, 18.7), width: 0.26, length: 1.6, color: INDIGO });
const L6 = ladder(-5.3, 19.1, 20.3, 0.35);
pole(v(-5.8, 20.75), v(-2.4, 20.75), 0.026, RAIL, 'rail');
pole(v(-5.66, 20.4), v(-5.66, 20.75), 0.028, RAIL); pole(v(-4.94, 20.4), v(-4.94, 20.75), 0.028, RAIL);
deck(-4.5, -2.4, 18.65);

// what carries it: masts behind the face, out of reach, and stubs out to the bars
for (const [x, top] of [[-0.9, 8], [3.2, 13], [0.6, 13.4], [-3.6, 13.2], [-6.4, 21.6], [-2.2, 21.4], [-4.2, 15]]) mast(v(x, 0, -1.25), v(x + (x > 0 ? -0.3 : 0.25), top, -1.15));
for (const [x, y] of [[1.6, 9.4], [2.9, 9.4], [-5.9, 13.75], [-4.7, 13.75], [-6.0, 18.7], [-4.6, 18.7], [-0.5, 7.1], [3.3, 7.1], [2.7, 12.2], [-3.0, 12.5], [-5.8, 20.75], [-2.4, 20.75]]) mast(v(x, y), v(x, y + 0.15, -1.2), 0.035);

// ---- draw it ----
{
  const geo = new THREE.CylinderGeometry(1, 1, 1, 7);
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff }), draw.length);
  mesh.name = 'poles';
  const m = new THREE.Matrix4(), qt = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), d = new THREE.Vector3(), mid = new THREE.Vector3(), s = new THREE.Vector3(), col = new THREE.Color();
  draw.forEach((p, i) => {
    d.subVectors(p.b, p.a); const len = d.length(); d.multiplyScalar(1 / len);
    qt.setFromUnitVectors(up, d); mid.addVectors(p.a, p.b).multiplyScalar(0.5); s.set(p.r, len, p.r);
    mesh.setMatrixAt(i, m.compose(mid, qt, s)); mesh.setColorAt(i, col.setHex(p.color));
  });
  mesh.frustumCulled = false;
  scene.add(mesh);

  const box = new THREE.BoxGeometry(1, 1, 1);
  const dm = new THREE.InstancedMesh(box, new THREE.MeshLambertMaterial({ color: 0xffffff }), decks.length);
  dm.name = 'decks';
  decks.forEach((f, i) => {
    const t = f.soft ? 0.03 : 0.08;
    dm.setMatrixAt(i, m.compose(mid.set((f.x0 + f.x1) / 2, f.y - t / 2, (f.z0 + f.z1) / 2), qt.identity(), s.set(f.x1 - f.x0, t, f.z1 - f.z0)));
    dm.setColorAt(i, col.setHex(f.soft ? NET : DECK));
  });
  dm.frustumCulled = false;
  scene.add(dm);

  // a little cloth, so the dyno targets can be found from below, and so something moves
  const cg = new THREE.PlaneGeometry(1, 1, 1, 10); cg.translate(0, -0.5, 0);
  for (const [i, c] of cloths.entries()) {
    const mat = new THREE.MeshLambertMaterial({ color: c.color, side: THREE.DoubleSide });
    const k = new THREE.Mesh(cg.clone(), mat);
    k.name = 'cloth-' + i; k.position.copy(c.top); k.scale.set(c.width, c.length, 1);
    const base = k.geometry.attributes.position.array.slice();
    world.onUpdate((t) => {
      const p = k.geometry.attributes.position;
      for (let j = 0; j < p.count; j++) { const y = -base[j * 3 + 1]; p.setZ(j, Math.sin(t * 2.3 + y * 5 + i) * 0.1 * y * y + Math.sin(t * 0.7 + i * 2) * 0.1 * y); }
      p.needsUpdate = true;
    });
    k.frustumCulled = false;
    scene.add(k);
  }

  const groundMesh = new THREE.Mesh(new THREE.CircleGeometry(60, 48).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x8d9189 }));
  groundMesh.name = 'ground';
  scene.add(groundMesh);
}

// ---- light, and what the flight does to it ----
const SKY = new THREE.Color(0xb9c2c8), SKY_AIR = new THREE.Color(0xf3ead6);
scene.background = SKY.clone();
scene.fog = new THREE.Fog(SKY.clone(), 30, 140);
const hemi = new THREE.HemisphereLight(0xffffff, 0xa39e94, 2.3);
const sun = new THREE.DirectionalLight(0xfff4e0, 1.7);
sun.position.set(-3, 8, 5);
scene.add(hemi, sun);
world.onUpdate(() => {
  const a = climb.air;
  scene.background.lerpColors(SKY, SKY_AIR, a);
  scene.fog.color.copy(scene.background);
  scene.fog.near = 30 - 24 * a; scene.fog.far = 140 - 95 * a;
  hemi.intensity = 2.3 + 1.2 * a;
});

// ---- for the harness ----
world.shots = {
  foot: { position: [0.3, 1.65, 3.2], lookAt: [0.4, 5.5, Z] },
  whole: { position: [-1.5, 9, 24], lookAt: [-1.5, 10.5, Z], fov: 55 },
  firstDyno: { position: [2.25, 6.65, 0.15], lookAt: [2.25, 9.4, Z] },
  sideways: { position: [-2.2, 12.1, 0.3], lookAt: [-5.3, 12.4, Z] },
  theLongOne: { position: [-5.3, 16.6, 0.2], lookAt: [-5.3, 18.9, Z] },
  down: { position: [-5.3, 17.2, 0.2], lookAt: [-4.6, 8.4, 0.5] },
};

const r2 = (n) => Math.round(n * 100) / 100;
const S = climb.sim, rig = world.rig, H = climb.hands;
// throw: one hand on a rung at full stretch, haul it to the hip and open it while it is still moving
function throwFrom(i, point, to, seconds) {
  S.place(i, point); if (!S.close(i)) return false;
  S.open(1 - i);
  S.move(i, to, seconds, true);
  return true;
}
world.tests = {
  // hand over hand up the first ladder, then let go and come down
  ladder() {
    climb.reset([0, 0, 0.1]);
    const ok = S.ladder(0, Z, L1.slice(2));
    const top = rig.position.y;
    S.open(0); S.open(1);
    S.wait(4, () => climb.state === 'standing');
    return { ok: ok && top > 4.5 && climb.state === 'standing' && Math.abs(rig.position.y) < 1e-6, detail: `feet reached ${r2(top)} m, let go, landed at ${r2(rig.position.y)} (${climb.state})` };
  },
  // along the rail and drop onto the first deck
  traverse() {
    climb.reset([0, 5.2, 0.1]);
    S.place(0, [0, 7.1, Z]); S.close(0);
    for (let x = 0.3, i = 1; x <= 2.11; x += 0.3, i = 1 - i) {
      S.place(i, [x, 7.1, Z]); if (!S.close(i)) return { ok: false, detail: 'missed the rail at x ' + r2(x) };
      S.open(1 - i); S.move(i, [0, 1.95, -0.6], 0.3);
    }
    S.open(0); S.open(1);
    S.wait(3, () => climb.state === 'standing');
    return { ok: climb.state === 'standing' && Math.abs(rig.position.y - 5) < 1e-6, detail: `dropped from the rail onto ${r2(rig.position.y)} m at x ${r2(rig.position.x)}` };
  },
  // the first dyno: a 4 m/s pull off the last rung, both hands up, catch the bar
  dynoUp() {
    climb.reset([2.25, 5, 0.1]);
    if (!S.ladder(2.25, Z, L2.slice(1, -1))) return { ok: false, detail: 'could not climb the short ladder' };
    if (!throwFrom(1, [2.3, 7.5, Z], [0.2, 0.95, -0.6], 0.25)) return { ok: false, detail: 'could not take the last rung' };
    const v0 = climb.velocity.clone();
    const caught = S.wait(3, () => climb.state !== 'flying', () => { H[0].local.set(-0.15, 2.1, -0.6); H[1].local.set(0.15, 2.1, -0.6); H[0].grip = H[1].grip = true; });
    const c = climb.lastCatch;
    return { ok: caught && climb.state === 'hanging' && !!c && c.hold.kind === 'bar' && Math.abs(c.point.y - 9.4) < 1e-6,
      detail: `left at ${r2(v0.length())} m/s, ${c ? `caught the ${c.hold.kind} at ${r2(c.point.y)} m after ${r2(c.airTime)} s` : 'caught nothing, ended ' + climb.state + ' at ' + r2(rig.position.y)}` };
  },
  // the same throw with the hands kept shut at the sides: fall back to the deck you left
  miss() {
    climb.reset([2.25, 5, 0.1]);
    S.ladder(2.25, Z, L2.slice(1, -1));
    throwFrom(1, [2.3, 7.5, Z], [0.2, 0.95, -0.6], 0.25);
    let peak = 0;
    S.wait(6, () => climb.state !== 'flying', () => { peak = Math.max(peak, rig.position.y); H[0].local.set(-0.25, 1.0, -0.1); H[1].local.set(0.25, 1.0, -0.1); });
    return { ok: climb.state === 'standing' && Math.abs(rig.position.y - 5) < 1e-6, detail: `rose to ${r2(peak)} m, came down on ${r2(rig.position.y)} m (${climb.state})` };
  },
  // sideways off the end of the rail to the strap
  dynoSide() {
    climb.reset([-2.9, 10.55, 0.1]);
    S.place(0, [-2.95, 12.5, Z]); if (!S.close(0)) return { ok: false, detail: 'could not take the rail end' };
    S.move(0, [-0.75, 1.9, -0.6], 0.3);            // swing away first
    S.move(0, [0.45, 1.5, -0.6], 0.3, true);       // then drive across and let go
    const v0 = climb.velocity.clone();
    const caught = S.wait(3, () => climb.state !== 'flying', () => { H[0].local.set(-0.75, 1.7, -0.6); H[0].grip = true; });
    const c = climb.lastCatch;
    const ok = caught && climb.state === 'hanging' && c?.hold.kind === 'strap';
    if (ok) return { ok, detail: `left at ${r2(v0.length())} m/s, caught the strap at ${r2(c.point.y)} m after ${r2(c.airTime)} s` };
    S.wait(6, () => climb.state === 'standing');
    return { ok: false, detail: `left at ${r2(v0.length())} m/s, missed, ended ${climb.state} at ${r2(rig.position.y)} m` };
  },
  // miss the long one on purpose: the sling ten metres down catches you
  theSling() {
    climb.reset([-5.3, 14.4, 0.1]);
    S.place(0, [-5.3, 16.4, Z]); S.close(0); S.open(0);
    const landed = S.wait(8, () => climb.state === 'standing');
    return { ok: landed && Math.abs(rig.position.y - 8.4) < 1e-6, detail: `let go at 14.4 m, caught by the sling at ${r2(rig.position.y)} m after ${r2(climb.airTime)} s` };
  },
};

if (HARNESS) climb.reset([0, 0, 0.1]);
world.start();
