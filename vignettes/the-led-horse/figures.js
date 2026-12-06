// The drawn beings, posed by plain numbers.
//
// Every figure is a factory returning { group, pose(params) }. The group is in metres, its origin on the
// ground at the figure's centre, facing local -Z. pose() takes plain numbers only (no clocks), so the
// ride's timeline and the harness stay deterministic.
//
// How they are made: each figure is ONE mesh (one draw call). Rigid parts are built once in a bind pose
// with lib/build.js and tagged with a bone; pose() moves the bones and the vertices are placed on the CPU
// (no skinning shader needed, so lineMaterial can be anything). Soft parts (the horse's neck, mane and
// tail, the robot's cloak, the rope, the banners) are re-swept on the CPU each pose with a fixed triangle
// count. Normals stay flat and outward, like everything else from Builder.
//
// Exports: makeHorse, makeRobot, makeRope, makeRider, makeParty, makeMount, makeHands, makeRunner,
// makeWatcher, makeTall, makeCloth, lineup (harness only), and the gait constants below.

import * as THREE from 'three';
import { Builder, rng } from '../../lib/build.js';
import { lineMaterial } from './style.js';

export const HORSE_STRIDE = 1.45;  // metres travelled per horse walk cycle (phase 0..1)
export const ROBOT_STRIDE = 1.45;  // the robot keeps step with the horse: one cycle, two steps
export const RUNNER_STRIDE = 3.6;  // metres per running cycle (two strides)
export const TALL_STEP = 4.0;      // metres the tall one advances per cycle (one step of each limb)

const TAU = Math.PI * 2;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const AX = V(1, 0, 0), AY = V(0, 1, 0), AZ = V(0, 0, 1);
const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
const frac = (x) => x - Math.floor(x);

// ------------------------------------------------------------------ materials (one per tone, shared)
// The look: a flat dark-grey fill, one hard shadow step, and an ink contour where the (smoothed) surface
// turns away from the eye. LOOK is shared by every figure; a figure may override any of it.
const LOOK = { tone: 0.1, edge: 0.02, rim: 0.62, lift: 0.12, fog: 0.2 };
const MATS = new Map();
function ink(tone = LOOK.tone, opts = {}) {
  const o = { ...LOOK, ...opts, tone }, key = JSON.stringify(o);
  if (!MATS.has(key)) MATS.set(key, lineMaterial(o));
  return MATS.get(key);
}

// ------------------------------------------------------------------ smooth normals for unindexed triangles
// The ink line is a rim term on the normal, so faceted normals turn whole faces to ink. Corners that share a
// position (and a bone) and whose faces meet at less than CREASE are welded into one cluster; every pose, each
// cluster's normal is the area-weighted sum of its faces. Hard edges (boxes, caps) stay hard.
// A part can say more with Geo.sg, the smoothing group its triangles are tagged with as they are built: corners
// in different groups never weld (a deliberate crease between two plates, however shallow), and corners in a
// negative group always weld (a rounded edge, however sharp). Group 0 is the plain rule above.
const CREASE = Math.cos((72 * Math.PI) / 180);
function weldClusters(pos, nor, bone, grp) {
  const n = pos.length / 3, id = new Int32Array(n), reps = [], buckets = new Map(), Q = 2e4;
  let k = 0;
  for (let v = 0; v < n; v++) {
    const i = v * 3, key = `${Math.round(pos[i] * Q)},${Math.round(pos[i + 1] * Q)},${Math.round(pos[i + 2] * Q)},${bone ? bone[v] : 0},${grp ? grp[v] : 0}`;
    let list = buckets.get(key);
    if (!list) buckets.set(key, (list = []));
    const nx = nor[i], ny = nor[i + 1], nz = nor[i + 2];
    let c = -1;
    if (grp && grp[v] < 0) { if (list.length) c = list[0]; } else for (const q of list) if (reps[q * 3] * nx + reps[q * 3 + 1] * ny + reps[q * 3 + 2] * nz > CREASE) { c = q; break; }
    if (c < 0) { c = k++; list.push(c); reps.push(nx, ny, nz); }
    id[v] = c;
  }
  return { id, count: k, acc: new Float32Array(k * 3) };
}
// ranges: optional [[firstVertex, vertexCount], ...] to smooth only those (clusters never cross a range edge).
function smoothNormals(P, N, W, ranges = [[0, W.id.length]]) {
  const { id, acc } = W;
  for (const [v0, n] of ranges) for (let v = v0; v < v0 + n; v++) { const c = id[v] * 3; acc[c] = acc[c + 1] = acc[c + 2] = 0; }
  for (const [v0, n] of ranges) for (let v = v0, i = v0 * 3; v < v0 + n; i += 9, v += 3) {
    const ax = P[i + 3] - P[i], ay = P[i + 4] - P[i + 1], az = P[i + 5] - P[i + 2];
    const bx = P[i + 6] - P[i], by = P[i + 7] - P[i + 1], bz = P[i + 8] - P[i + 2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    for (let k = 0; k < 3; k++) { const c = id[v + k] * 3; acc[c] += nx; acc[c + 1] += ny; acc[c + 2] += nz; }
  }
  for (const [v0, n] of ranges) for (let v = v0, i = v0 * 3; v < v0 + n; v++, i += 3) {
    const c = id[v] * 3, x = acc[c], y = acc[c + 1], z = acc[c + 2], l = Math.sqrt(x * x + y * y + z * z);
    if (l > 1e-20) { N[i] = x / l; N[i + 1] = y / l; N[i + 2] = z / l; } else { N[i] = 0; N[i + 1] = 1; N[i + 2] = 0; }
  }
}
/** Smooth a static Builder geometry in place (for the hands). */
function smoothGeometry(geo) {
  const P = geo.attributes.position.array, N = geo.attributes.normal.array;
  smoothNormals(P, N, weldClusters(P, N, null));
  geo.attributes.normal.needsUpdate = true;
  return geo;
}

// ------------------------------------------------------------------ geometry that can be re-written in place
// A Builder that (a) tags every triangle with the current bone and never drops degenerate ones while
// collecting (dynamic parts must keep a fixed count), and (b) in write mode, writes straight into the
// mesh's typed arrays instead of growing JS arrays.
const _e1 = V(), _e2 = V(), _n = V();
class Geo extends Builder {
  constructor() { super(); this.bone = []; this.cur = -1; this.grp = []; this.sg = 0; this.w = null; this.k = 0; }
  tri(a, b, c, tint = 0.5, glow = 0) {
    _e1.subVectors(b, a); _e2.subVectors(c, a); _n.crossVectors(_e1, _e2);
    const l = _n.length();
    if (l > 1e-14) _n.multiplyScalar(1 / l); else _n.set(0, 1, 0);
    if (this.w) {
      const P = this.w.pos, N = this.w.nor; let i = this.k * 3;
      P[i] = a.x; P[i + 1] = a.y; P[i + 2] = a.z; P[i + 3] = b.x; P[i + 4] = b.y; P[i + 5] = b.z; P[i + 6] = c.x; P[i + 7] = c.y; P[i + 8] = c.z;
      for (let j = 0; j < 3; j++, i += 3) { N[i] = _n.x; N[i + 1] = _n.y; N[i + 2] = _n.z; }
      this.k += 3;
      return;
    }
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < 3; i++) { this.nor.push(_n.x, _n.y, _n.z); this.tint.push(tint); this.glow.push(glow); this.bone.push(this.cur); this.grp.push(this.sg); }
  }
}

// A pool of scratch vectors for sweeps, so re-sweeping each frame allocates nothing.
const POOL = [];
function scratch(n) { while (POOL.length < n) POOL.push(V()); return POOL; }

// Sweep a closed tube through rings. ring = { c, u, v, rx, rt, rb }: centre, side axis, 'top' axis, the
// half-width along u, and the half-depths toward +v and -v. ex < 1 squares the section off.
function loft(B, rings, sides, tint = 0.5, { capA = true, capB = true, ex = 1, phase = 0, glow = 0 } = {}) {
  const n = rings.length, P = scratch(n * sides);
  for (let i = 0; i < n; i++) {
    const r = rings[i];
    for (let j = 0; j < sides; j++) {
      const th = (j / sides) * TAU + phase, s = Math.sin(th), c = Math.cos(th);
      const sx = Math.sign(s) * Math.pow(Math.abs(s), ex), cy = Math.sign(c) * Math.pow(Math.abs(c), ex);
      P[i * sides + j].copy(r.c).addScaledVector(r.u, r.rx * sx).addScaledVector(r.v, (c >= 0 ? r.rt : r.rb) * cy);
    }
  }
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < sides; j++) {
    const j1 = (j + 1) % sides;
    B.quad(P[i * sides + j], P[i * sides + j1], P[(i + 1) * sides + j1], P[(i + 1) * sides + j], tint, glow);
  }
  if (capA) for (let j = 0; j < sides; j++) B.tri(rings[0].c, P[(j + 1) % sides], P[j], tint, glow);
  if (capB) { const o = (n - 1) * sides; for (let j = 0; j < sides; j++) B.tri(rings[n - 1].c, P[o + j], P[o + (j + 1) % sides], tint, glow); }
}

// Rings along a polyline, framed so u stays as close to `hint` as possible and v = u x T ('top').
function ringsAlong(pts, size, hint = AX, out = []) {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const r = out[i] || (out[i] = { c: V(), u: V(), v: V(), T: V(), rx: 0, rt: 0, rb: 0 });
    r.c.copy(pts[i]);
    r.T.subVectors(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)]).normalize();
    r.u.copy(hint).addScaledVector(r.T, -hint.dot(r.T)).normalize();
    r.v.crossVectors(r.u, r.T);
    const s = size(i / (n - 1), i);
    r.rx = s[0]; r.rt = s[1]; r.rb = s[2] ?? s[1];
  }
  out.length = n;
  return out;
}

// A limb segment as a tapered elliptical prism from a to b. w = half-width (side), d = half-depth.
function limb(B, a, b, w0, d0, w1, d1, sides = 7, tint = 0.5, opts) {
  const pts = [a, b];
  loft(B, ringsAlong(pts, (t) => [lerp(w0, w1, t), lerp(d0, d1, t)]), sides, tint, opts);
}
// A limb through several points with a radius profile [w, dTop, dBottom] = f(t).
function limbPath(B, pts, f, sides = 7, tint = 0.5, opts, hint = AX) {
  loft(B, ringsAlong(pts, f, hint), sides, tint, opts);
}
// A small faceted lump: an octahedron stretched by three half-axes.
function lump(B, c, rx, ry, rz, tint = 0.5) {
  const p = [V(c.x + rx, c.y, c.z), V(c.x - rx, c.y, c.z), V(c.x, c.y + ry, c.z), V(c.x, c.y - ry, c.z), V(c.x, c.y, c.z + rz), V(c.x, c.y, c.z - rz)];
  const f = [[0, 2, 4], [0, 4, 3], [0, 3, 5], [0, 5, 2], [1, 4, 2], [1, 3, 4], [1, 5, 3], [1, 2, 5]];
  for (const [a, b, d] of f) B.tri(p[a], p[b], p[d], tint);
}
// A faceted ball with lat/long bands.
function ball(B, c, r, lat = 5, lon = 8, tint = 0.5, sy = 1) {
  const pt = (i, j) => { const th = (i / lat) * Math.PI, ph = (j / lon) * TAU; return V(c.x + r * Math.sin(th) * Math.cos(ph), c.y + r * sy * Math.cos(th), c.z + r * Math.sin(th) * Math.sin(ph)); };
  for (let i = 0; i < lat; i++) for (let j = 0; j < lon; j++) {
    const a = pt(i, j), b = pt(i, j + 1), cc = pt(i + 1, j + 1), d = pt(i + 1, j);
    if (i === 0) B.tri(a, cc, d, tint); else if (i === lat - 1) B.tri(a, b, cc, tint); else B.quad(a, b, cc, d, tint);
  }
}
// A flat strip (ribbon) through points, its width along `across` (per point, or one vector), double-sided in the material.
function ribbon(B, pts, across, widths, tint = 0.5) {
  for (let i = 0; i < pts.length - 1; i++) {
    const A0 = Array.isArray(across) ? across[i] : across, A1 = Array.isArray(across) ? across[i + 1] : across;
    const w0 = widths[i] / 2, w1 = widths[i + 1] / 2;
    const S = scratch(4);
    S[0].copy(pts[i]).addScaledVector(A0, -w0); S[1].copy(pts[i]).addScaledVector(A0, w0);
    S[2].copy(pts[i + 1]).addScaledVector(A1, w1); S[3].copy(pts[i + 1]).addScaledVector(A1, -w1);
    B.quad(S[0], S[1], S[2], S[3], tint);
  }
}

// ------------------------------------------------------------------ the puppet: bones placed on the CPU
const _m = new THREE.Matrix4(), ONE = V(1, 1, 1);
class Puppet {
  constructor(name, { tone = LOOK.tone, look = {}, center = V(0, 1, 0), radius = 3 } = {}) {
    this.name = name; this.tone = tone; this.look = look; this.center = center; this.radius = radius;
    this.g = new Geo(); this.bones = []; this.dyns = [];
    this.group = new THREE.Group(); this.group.name = name;
  }
  bone(pivot, dirTo) {
    const b = { i: this.bones.length, pivot: pivot.clone(), p: pivot.clone(), q: new THREE.Quaternion(), dir: dirTo ? dirTo.clone().sub(pivot).normalize() : null };
    this.bones.push(b);
    return b;
  }
  part(bone, fn) { this.g.cur = bone ? bone.i : -2; fn(this.g, bone); this.g.cur = -1; }
  // fn(B) re-sweeps a soft part; it must emit the same number of triangles every call.
  dyn(fn) {
    const start = this.g.pos.length / 3; this.g.cur = -1; fn(this.g);
    this.dyns.push({ fn, start, count: this.g.pos.length / 3 - start });
  }
  finish() {
    const g = this.g, n = g.pos.length / 3;
    this.boneOf = Int16Array.from(g.bone);
    this.weld = weldClusters(g.pos, g.nor, g.bone, g.grp);
    this.dynRanges = this.dyns.map((d) => [d.start, d.count]);
    const bindN = new Float32Array(g.nor);
    smoothNormals(g.pos, bindN, this.weld);
    this.local = new Float32Array(g.pos); this.localN = bindN;
    for (let v = 0; v < n; v++) {
      const b = this.boneOf[v];
      if (b >= 0) { const p = this.bones[b].pivot; this.local[v * 3] -= p.x; this.local[v * 3 + 1] -= p.y; this.local[v * 3 + 2] -= p.z; }
    }
    const geo = new THREE.BufferGeometry();
    this.pos = new THREE.Float32BufferAttribute(new Float32Array(g.pos), 3).setUsage(THREE.DynamicDrawUsage);
    this.nor = new THREE.Float32BufferAttribute(new Float32Array(bindN), 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.pos); geo.setAttribute('normal', this.nor);
    geo.setAttribute('aTint', new THREE.Float32BufferAttribute(g.tint, 1));
    geo.setAttribute('aGlow', new THREE.Float32BufferAttribute(g.glow, 1));
    geo.boundingSphere = new THREE.Sphere(this.center.clone(), this.radius);
    this.mesh = new THREE.Mesh(geo, ink(this.tone, this.look));
    this.mesh.name = this.name + ' (drawn)';
    this.group.add(this.mesh);
    this.bm = new Float32Array(this.bones.length * 16);
    this.writer = Object.assign(new Geo(), { w: { pos: this.pos.array, nor: this.nor.array } });
    this.triangles = n / 3;
    this.update();
    return this;
  }
  // Aim bone b from point `from` toward `to` (its bind direction rotates onto the new one).
  aim(b, from, to, roll = null) {
    b.p.copy(from);
    _t1.subVectors(to, from).normalize();
    b.q.setFromUnitVectors(b.dir, _t1);
    if (roll) b.q.premultiply(roll);
    return b;
  }
  update() {
    if (!this.mesh) return;
    const B = this.bones, bm = this.bm;
    for (let i = 0; i < B.length; i++) { _m.compose(B[i].p, B[i].q, ONE); bm.set(_m.elements, i * 16); }
    const L = this.local, LN = this.localN, P = this.pos.array, N = this.nor.array, bo = this.boneOf;
    for (let v = 0, n = bo.length; v < n; v++) {
      const b = bo[v]; if (b < 0) continue;
      const o = b * 16, i = v * 3, x = L[i], y = L[i + 1], z = L[i + 2], nx = LN[i], ny = LN[i + 1], nz = LN[i + 2];
      P[i] = bm[o] * x + bm[o + 4] * y + bm[o + 8] * z + bm[o + 12];
      P[i + 1] = bm[o + 1] * x + bm[o + 5] * y + bm[o + 9] * z + bm[o + 13];
      P[i + 2] = bm[o + 2] * x + bm[o + 6] * y + bm[o + 10] * z + bm[o + 14];
      N[i] = bm[o] * nx + bm[o + 4] * ny + bm[o + 8] * nz;
      N[i + 1] = bm[o + 1] * nx + bm[o + 5] * ny + bm[o + 9] * nz;
      N[i + 2] = bm[o + 2] * nx + bm[o + 6] * ny + bm[o + 10] * nz;
    }
    const W = this.writer;
    for (const d of this.dyns) {
      W.k = d.start; d.fn(W);
      if (W.k !== d.start + d.count) throw new Error(`${this.name}: soft part changed size (${W.k - d.start} != ${d.count})`);
    }
    if (this.dynRanges.length) smoothNormals(P, N, this.weld, this.dynRanges);
    this.pos.needsUpdate = true; this.nor.needsUpdate = true;
  }
}
const _t1 = V(), _t2 = V(), _t3 = V(), _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _eu = new THREE.Euler();

// Place a point given in a bone's bind space (figure coordinates at bind) where the bone now is.
function follow(b, bindPoint, out) { return out.copy(bindPoint).sub(b.pivot).applyQuaternion(b.q).add(b.p); }
// Set an attachment Object3D to follow a bone at a bind-space point.
function attach(obj, b, bindPoint) { follow(b, bindPoint, obj.position); obj.quaternion.copy(b.q); }

// Two-bone IK in the plane through `a` containing `target`, bending toward `bendDir` (a unit vector).
// Returns the middle joint in `mid`; if the target is out of reach, `end` is pulled in.
function ik2(a, target, l1, l2, bendDir, mid, end) {
  const d = _t2.subVectors(target, a); let len = d.length();
  d.multiplyScalar(1 / Math.max(len, 1e-6));
  const maxL = (l1 + l2) * 0.9995, minL = Math.abs(l1 - l2) + 1e-3;
  const L = clamp(len, minL, maxL);
  const x = (l1 * l1 - l2 * l2 + L * L) / (2 * L), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  const perp = _t3.copy(bendDir).addScaledVector(d, -bendDir.dot(d)).normalize();
  mid.copy(a).addScaledVector(d, x).addScaledVector(perp, h);
  end.copy(a).addScaledVector(d, L);
  return len - L; // how far the target was out of reach (>0)
}

// ================================================================== THE HORSE
// Standing joint positions (right side; x is mirrored for the left). z forward is negative.
const H = {
  bodyPivot: V(0, 1.12, 0),
  fore: { Sp: V(0.15, 1.30, -0.44), E: V(0.19, 0.86, -0.48), K: V(0.16, 0.47, -0.50), F: V(0.14, 0.17, -0.50), C: V(0.135, 0.075, -0.56), G: V(0.135, 0, -0.57) },
  hind: { Hp: V(0.17, 1.20, 0.45), St: V(0.20, 0.88, 0.28), Hk: V(0.15, 0.52, 0.58), F: V(0.14, 0.17, 0.56), C: V(0.135, 0.075, 0.505), G: V(0.135, 0, 0.495) },
  duty: 0.6,
  seat: V(0, 1.53, -0.17),
  neckPivot: V(0, 1.30, -0.56),
};
const PHI0 = Math.atan2(0.06, 0.095); // pastern slope from vertical, standing

/**
 * makeHorse({ ridden }) -> { group, pose({ phase, headDip, breath }), seat, leadPoint, rigFloor, triangles }
 * A horse at a walk, withers 1.5 m, nose to tail about 2.6 m. phase 0..1 is the stride (four-beat walk:
 * left hind strikes at 0, left fore .25, right hind .5, right fore .75; HORSE_STRIDE metres per cycle).
 * headDip 0..1 lowers head and neck (1 = the sketch: long and low, unhurried). breath 0..1 swells the barrel.
 */
export function makeHorse({ ridden = false, seed = 7 } = {}) {
  const P = new Puppet(ridden ? 'horse (ridden)' : 'horse', { tone: 0.085, center: V(0, 1, -0.2), radius: 2.2 });
  const rand = rng(seed);
  const body = P.bone(H.bodyPivot);

  // ---- body: a loft from chest to buttock. [z, centre y, half-width, top, bottom]
  const sec = [
    [-0.826, 1.06, 0.06, 0.07, 0.09],
    [-0.774, 1.08, 0.12, 0.18, 0.22],
    [-0.688, 1.11, 0.185, 0.26, 0.31],
    [-0.533, 1.13, 0.24, 0.36, 0.36],
    [-0.344, 1.12, 0.27, 0.31, 0.37],
    [-0.103, 1.11, 0.30, 0.31, 0.38],
    [0.155, 1.12, 0.30, 0.31, 0.33],
    [0.361, 1.17, 0.28, 0.31, 0.27],
    [0.533, 1.19, 0.26, 0.28, 0.27],
    [0.671, 1.19, 0.22, 0.25, 0.27],
    [0.757, 1.19, 0.15, 0.20, 0.22],
    [0.808, 1.20, 0.06, 0.09, 0.11],
  ];
  P.part(body, (B) => {
    const rings = sec.map(([z, y, w, t, b]) => ({ c: V(0, y, z), u: AX, v: AY, rx: w, rt: t, rb: b }));
    // loft wants rings ordered along -Z? v = u x T must be up: T must be +Z... X x Z = -Y, so go front to back with v flipped.
    for (const r of rings) r.v = V(0, -1, 0), [r.rt, r.rb] = [r.rb, r.rt];
    loft(B, rings, 14, 0.5, { ex: 0.85 });
    // saddle pad and pommel (the visitor's own horse wears it too)
    const pad = [];
    for (let i = 0; i <= 4; i++) {
      const z = lerp(-0.4, 0.05, i / 4), row = [];
      for (let j = 0; j <= 6; j++) {
        const a = lerp(-1.15, 1.15, j / 6), y = 1.13 + (i === 0 || i === 4 ? 0.0 : 0.01);
        row.push(V(Math.sin(a) * 0.31, y + Math.cos(a) * 0.335 + 0.008, z));
      }
      pad.push(row);
    }
    for (let i = 0; i < 4; i++) for (let j = 0; j < 6; j++) B.quad(pad[i][j], pad[i + 1][j], pad[i + 1][j + 1], pad[i][j + 1], 0.35);
    // pommel and cantle: low rolls across the back
    for (const [z, h, w] of [[-0.37, 0.075, 0.13], [0.03, 0.06, 0.15]]) {
      const pts = []; for (let j = 0; j <= 6; j++) { const a = lerp(-1, 1, j / 6); pts.push(V(Math.sin(a) * w * 1.4, 1.44 + h * Math.cos(a * 1.3) , z)); }
      limbPath(B, pts, () => [0.03, 0.03], 8, 0.3, undefined, AZ);
    }
    // girth
    for (let j = 0; j < 12; j++) {
      const a0 = (j / 12) * TAU, a1 = ((j + 1) / 12) * TAU, w = 0.045;
      const p = (a, dz) => V(Math.sin(a) * 0.275, 1.12 + Math.cos(a) * (Math.cos(a) > 0 ? 0.36 : 0.37), -0.36 + dz);
      B.quad(p(a0, -w), p(a1, -w), p(a1, w), p(a0, w), 0.3);
    }
  });

  // ---- legs: rigid segments, posed by the walk below
  const legs = [];
  for (const side of [1, -1]) for (const kind of ['fore', 'hind']) {
    const J = {}; for (const [k, v] of Object.entries(H[kind])) J[k] = V(v.x * side, v.y, v.z);
    const leg = { kind, side, J, cur: {} };
    for (const k of Object.keys(J)) leg.cur[k] = J[k].clone();
    if (kind === 'fore') {
      leg.off = side < 0 ? 0.25 : 0.75;
      leg.arm = P.bone(J.E, J.Sp); leg.fa = P.bone(J.E, J.K); leg.can = P.bone(J.K, J.F);
      leg.L1 = J.E.distanceTo(J.K); leg.L2 = J.K.distanceTo(J.F); leg.r0 = J.Sp.distanceTo(J.E);
      P.part(leg.arm, (B) => { // the upper arm and shoulder mass, rising from the elbow into the chest
        const top = J.E.clone().lerp(J.Sp, 0.9);
        limbPath(B, [J.E.clone().add(V(0, -0.04, 0.03)), J.E.clone().lerp(J.Sp, 0.45), top], (t) => [lerp(0.08, 0.1, t), lerp(0.1, 0.16, t), lerp(0.12, 0.12, t)], 8);
      });
      P.part(leg.fa, (B) => {
        limbPath(B, [J.E.clone().add(V(0, 0.05, 0)), J.E.clone().lerp(J.K, 0.35), J.K.clone().add(V(0, 0.03, 0))],
          (t) => [lerp(0.085, 0.042, t * t), lerp(0.1, 0.05, t), lerp(0.09, 0.045, t)], 7);
        lump(B, J.E.clone().add(V(0, 0.02, 0.07)), 0.05, 0.06, 0.05); // point of elbow
      });
      P.part(leg.can, (B) => {
        lump(B, J.K.clone().add(V(0, -0.01, -0.005)), 0.05, 0.06, 0.055); // knee
        limbPath(B, [J.K, J.F], (t) => [0.034, lerp(0.04, 0.042, t), lerp(0.045, 0.05, t)], 6);
      });
    } else {
      leg.off = side < 0 ? 0 : 0.5;
      leg.fem = P.bone(J.Hp, J.St); leg.tib = P.bone(J.St, J.Hk); leg.can = P.bone(J.Hk, J.F);
      leg.L1 = J.Hp.distanceTo(J.St); leg.L2 = J.St.distanceTo(J.Hk); leg.L3 = J.Hk.distanceTo(J.F);
      P.part(leg.fem, (B) => { // thigh and haunch: the big moving mass of the hind quarter
        const d = J.St.clone().sub(J.Hp).normalize();
        limbPath(B, [J.Hp.clone().addScaledVector(d, 0.02), J.Hp.clone().lerp(J.St, 0.5), J.St.clone().addScaledVector(d, 0.05)],
          (t) => [lerp(0.13, 0.1, t), lerp(0.1, 0.1, t), lerp(0.18, 0.15, t)], 8);
      });
      P.part(leg.tib, (B) => { // gaskin
        lump(B, J.St.clone().add(V(0, 0, -0.03)), 0.08, 0.07, 0.07);
        limbPath(B, [J.St, J.St.clone().lerp(J.Hk, 0.4), J.Hk], (t) => [lerp(0.09, 0.045, t), lerp(0.08, 0.05, t), lerp(0.15, 0.06, t)], 7);
      });
      P.part(leg.can, (B) => {
        lump(B, J.Hk, 0.05, 0.06, 0.06); // hock
        limb(B, J.Hk.clone().add(V(0, -0.02, 0.0)), J.Hk.clone().add(V(0, 0.09, 0.08)), 0.03, 0.03, 0.022, 0.03, 5); // point of hock
        limbPath(B, [J.Hk, J.F], (t) => [0.036, lerp(0.045, 0.042, t), lerp(0.05, 0.05, t)], 6);
      });
    }
    leg.pas = P.bone(J.F, J.C); leg.hoof = P.bone(J.C, J.G);
    P.part(leg.pas, (B) => {
      lump(B, J.F.clone().add(V(0, -0.005, 0.012)), 0.048, 0.05, 0.055); // fetlock
      limbPath(B, [J.F, J.C], () => [0.032, 0.035, 0.035], 6);
    });
    P.part(leg.hoof, (B) => {
      const fr = J.G.clone().add(V(0, 0, -0.06));
      limbPath(B, [J.C.clone().add(V(0, 0.012, 0.005)), J.G.clone().add(V(0, 0.0, 0.0))], (t) => [lerp(0.045, 0.065, t), lerp(0.045, 0.08, t), lerp(0.045, 0.055, t)], 7, 0.25, undefined, AX);
      void fr;
    });
    leg.Lp = J.F.distanceTo(J.C);
    leg.hoofVec = J.G.clone().sub(J.C); // from coronet to the ground point
    leg.zc = J.G.z;
    legs.push(leg);
  }

  // ---- head: built at a bind pose (poll at Pb, face angle BETA_B below horizontal)
  const BETA_B = 1.0;
  const Pb = V(0, 1.4, -1.38);
  const head = P.bone(Pb);
  const ha = V(0, -Math.sin(BETA_B), -Math.cos(BETA_B)), ht = V(0, Math.cos(BETA_B), -Math.sin(BETA_B));
  const HS = 1.1, hp = (s, t, x = 0) => Pb.clone().addScaledVector(ha, s * HS).addScaledVector(ht, t * HS).addScaledVector(AX, x * HS);
  // [distance from poll, forehead line, jaw line, half-width]
  const hs = [[-0.04, -0.03, -0.16, 0.06], [0.03, 0.0, -0.24, 0.085], [0.1, 0.01, -0.28, 0.1], [0.19, 0.0, -0.25, 0.1], [0.28, -0.01, -0.18, 0.08], [0.38, -0.015, -0.14, 0.068], [0.47, -0.02, -0.135, 0.068], [0.53, -0.03, -0.13, 0.064], [0.575, -0.05, -0.115, 0.05], [0.6, -0.075, -0.1, 0.025]];
  const leadBind = hp(0.38, -0.165);
  P.part(head, (B) => {
    loft(B, hs.map(([s, t, b, w]) => ({ c: hp(s, (t + b) / 2), u: AX, v: ht, rx: w * HS, rt: ((t - b) / 2) * HS, rb: ((t - b) / 2) * HS })), 10, 0.5, { ex: 0.9 });
    for (const sx of [1, -1]) {
      // ears: leaves standing up and a little back and out
      const base = hp(0.02, -0.01, sx * 0.05), dir = ht.clone().multiplyScalar(0.8).addScaledVector(ha, -0.45).addScaledVector(AX, sx * 0.3).normalize();
      // a leaf, a little cupped (deeper behind than in front), widest a third of the way up
      const pts = [0, 0.3, 0.6, 0.85, 1].map((k) => base.clone().addScaledVector(dir, k * 0.135).addScaledVector(AX, sx * 0.012 * Math.sin(Math.PI * k)));
      limbPath(B, pts, (t) => { const w = 0.03 * Math.sin(Math.PI * Math.min(1, 0.35 + t * 0.72)) + 0.003; return [w, w * 0.4, w * 0.75]; }, 6, 0.45, undefined, AX);
      // eye
      lump(B, hp(0.16, -0.05, sx * 0.1), 0.012, 0.022, 0.022, 0.1);
      // halter: cheek piece from crown to noseband
      limb(B, hp(0.05, -0.05, sx * 0.095), hp(0.37, -0.1, sx * 0.075), 0.006, 0.012, 0.006, 0.012, 4, 0.15);
    }
    // halter bands: crown behind the ears and the noseband
    const band = (s, t0, t1, w, grow) => {
      const c = hp(s, (t0 + t1) / 2), rt = ((t0 - t1) / 2) * HS + grow, rx = w * HS + grow;
      loft(B, [{ c: c.clone().addScaledVector(ha, -0.012), u: AX, v: ht, rx, rt, rb: rt }, { c: c.clone().addScaledVector(ha, 0.012), u: AX, v: ht, rx, rt, rb: rt }], 10, 0.15, { capA: false, capB: false });
    };
    band(0.045, 0.0, -0.25, 0.09, 0.012);
    band(0.37, -0.015, -0.142, 0.07, 0.01);
    B.torus(leadBind, ha, 0.022, 0.005, 8, 3, 0.15); // ring under the jaw
    // forelock
    for (let i = 0; i < 3; i++) {
      const x = (i - 1) * 0.025, root = hp(0.01, 0.01, x), tip = hp(0.14 + rand() * 0.05, 0.02, x * 1.6);
      ribbon(B, [root, root.clone().lerp(tip, 0.5).addScaledVector(ht, 0.012), tip], AX, [0.035, 0.03, 0.004], 0.2);
    }
  });

  // ---- neck, mane and tail: soft, re-swept every pose
  const S = { neckPts: [], rings: [], crest: [], P: V(), beta: BETA_B, sway: 0, swish: 0, phase: 0, bodyQ: new THREE.Quaternion(), bodyP: V() };
  const NR = 12;
  for (let i = 0; i < NR; i++) S.neckPts.push(V());
  // the mane: locks along the crest, most falling to the off (right) side, a few to the near side
  const mane = Array.from({ length: 44 }, (_, i) => ({ s: 0.015 + (i / 43) * 0.94 + (rand() - 0.5) * 0.01, L: 0.16 + rand() * 0.15 - 0.05 * (i / 43), x: rand() * 0.025, w: 0.055 + rand() * 0.035, side: rand() < 0.08 ? -1 : 1, ph: rand() * TAU, lean: (rand() - 0.5) * 0.5 }));
  const tailStrands = Array.from({ length: 7 }, () => ({ a: rand() * TAU, r: 0.03 + rand() * 0.05, L: 0.06 + rand() * 0.16 }));
  const TR = 11, tailPts = Array.from({ length: TR }, () => V()), tailRings = [];
  const toFig = (p) => p.sub(H.bodyPivot).applyQuaternion(S.bodyQ).add(S.bodyP); // body frame -> figure
  const sDown = V(), sAcr = V(), m0 = V(), m1 = V(), m2 = V(), m3 = V();
  // re-swept every frame, so nothing below allocates: shared section, lock and width arrays
  const sect = [0, 0, 0], lock = [m0, m1, m2, m3], lockW = [0, 0, 0, 0.008], strand = [m0, m1], strandW = [0.035, 0.004];
  const neckSize = (t) => { sect[0] = lerp(0.205, 0.088, Math.pow(t, 0.7)); sect[1] = lerp(0.2, 0.1, t) + 0.05 * Math.sin(Math.PI * t); sect[2] = lerp(0.3, 0.13, Math.pow(t, 0.6)); return sect; };
  const tailSize = (t) => { sect[0] = 0.04 + 0.07 * Math.sin(Math.PI * Math.min(1, 0.1 + t * 0.75)); sect[1] = 0.035 + 0.03 * Math.sin(Math.PI * t); sect[2] = 0.035 + 0.035 * Math.sin(Math.PI * t); return sect; };
  const neckOpts = { capA: true, capB: false, ex: 0.9 }, tailOpts = { capA: true, capB: false };
  const crestAt = (s, out) => { const f = s * (NR - 1), i = Math.min(NR - 2, Math.floor(f)); return out.copy(S.crest[i]).lerp(S.crest[i + 1], f - i); };
  const rAt = (s) => S.rings[Math.round(s * (NR - 1))];

  function neckGeometry(B) {
    const rings = ringsAlong(S.neckPts, neckSize, AX, S.rings);
    loft(B, rings, 10, 0.5, neckOpts);
    // the crest line where the mane grows
    for (let i = 0; i < NR; i++) (S.crest[i] || (S.crest[i] = V())).copy(rings[i].c).addScaledVector(rings[i].v, rings[i].rt * 0.96);
    // mane strands, falling to the off (right) side and hanging with gravity
    for (const st of mane) {
      const r = rAt(st.s), sd = st.side;
      crestAt(st.s, m0).addScaledVector(r.u, -sd * 0.012);
      // each lock rises off the crest, turns over it and falls; the walk swings it, the tip a beat behind the root
      const w1 = Math.sin(TAU * 2 * (S.phase - 0.38 - 0.12 * st.s) + st.ph * 0.3), w2 = Math.sin(TAU * 2 * (S.phase - 0.5 - 0.12 * st.s) + st.ph * 0.3);
      sDown.set(0, -1, 0).addScaledVector(r.u, sd * 0.35).normalize();
      m1.copy(m0).addScaledVector(r.v, 0.03).addScaledVector(r.u, sd * (0.03 + st.x)).addScaledVector(r.T, -0.01);
      m2.copy(m1).addScaledVector(r.u, sd * (0.025 + 0.012 * w1)).addScaledVector(sDown, st.L * 0.4).addScaledVector(r.T, -0.025 + st.lean * 0.03);
      m3.copy(m2).addScaledVector(r.u, sd * (0.012 + 0.03 * w2)).addScaledVector(sDown, st.L * 0.6).addScaledVector(r.T, -0.04 + st.lean * 0.06 + 0.02 * w2);
      sAcr.copy(r.T);
      lockW[0] = st.w; lockW[1] = st.w * 0.95; lockW[2] = st.w * 0.6;
      ribbon(B, lock, sAcr, lockW, 0.12);
    }
  }
  function tailGeometry(B) {
    const rings = ringsAlong(tailPts, tailSize, AX, tailRings);
    loft(B, rings, 7, 0.22, tailOpts);
    const end = rings[TR - 1];
    for (const st of tailStrands) {
      m0.copy(end.c).addScaledVector(end.u, Math.cos(st.a) * st.r).addScaledVector(end.v, Math.sin(st.a) * st.r * 0.6);
      m1.copy(m0).addScaledVector(end.T, st.L); m1.x += S.swish * 0.03;
      ribbon(B, strand, end.u, strandW, 0.2);
    }
  }

  const seat = new THREE.Object3D(); seat.name = 'horse seat'; P.group.add(seat);
  const leadPoint = new THREE.Object3D(); leadPoint.name = 'horse lead point'; P.group.add(leadPoint);
  const rigFloor = new THREE.Object3D(); rigFloor.name = 'horse rig floor'; P.group.add(rigFloor);

  const tmpA = V(), tmpB = V(), tmpC = V(), bend = V(), Gw = V(), Cw = V(), Fw = V(), Mw = V(), Ew = V(), anchor = V();
  const rot2 = (v, a, out) => { const c = Math.cos(a), s = Math.sin(a); return out.set(v.x, v.y * c - v.z * s, v.y * s + v.z * c); }; // about +X

  function poseLeg(leg, phase) {
    const D = H.duty, A = (HORSE_STRIDE * D) / 2, fore = leg.kind === 'fore', zc = leg.zc + (fore ? -0.05 : -0.04);
    const u = frac(phase - leg.off);
    let gz, gy, phi;
    if (u < D) {
      const s = u / D;
      gz = zc - A + 2 * A * s; gy = 0; phi = PHI0;
      if (s > 0.8) phi = PHI0 - smooth((s - 0.8) / 0.2) * (fore ? 0.55 : 0.4); // heel lifts over the toe
    } else {
      const s = (u - D) / (1 - D);
      gz = zc + A - 2 * A * (0.5 - 0.5 * Math.cos(Math.PI * Math.pow(s, 1.1)));
      gy = (fore ? 0.12 : 0.09) * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.75)), 1.2);
      const flex = fore ? -1.0 : -0.45, start = PHI0 - (fore ? 0.55 : 0.4);
      phi = s < 0.35 ? lerp(start, flex, smooth(s / 0.35)) : s < 0.85 ? lerp(flex, PHI0 + 0.15, smooth((s - 0.35) / 0.5)) : lerp(PHI0 + 0.15, PHI0, smooth((s - 0.85) / 0.15));
    }
    // ground point -> coronet -> fetlock
    Gw.set(leg.J.G.x, gy, gz);
    rot2(leg.hoofVec, phi - PHI0, tmpA); Cw.copy(Gw).sub(tmpA);
    tmpB.set(0, -Math.cos(phi), -Math.sin(phi)); // fetlock -> coronet
    Fw.copy(Cw).addScaledVector(tmpB, -leg.Lp); Fw.x = leg.J.F.x;
    const c = leg.cur;
    if (fore) {
      toFig(anchor.copy(leg.J.Sp));
      const dist = anchor.distanceTo(Fw), r = Math.max(leg.r0, dist - (leg.L1 + leg.L2) * 0.999);
      Ew.copy(Fw).sub(anchor).multiplyScalar(r / dist).add(anchor);
      bend.set(0, 0, -1);
      const miss = ik2(Ew, Fw, leg.L1, leg.L2, bend, Mw, tmpC);
      if (miss > 0) { tmpA.subVectors(tmpC, Fw); Fw.add(tmpA); Cw.add(tmpA); Gw.add(tmpA); }
      c.Sp.copy(anchor); c.E.copy(Ew); c.K.copy(Mw); c.F.copy(Fw); c.C.copy(Cw); c.G.copy(Gw);
      P.aim(leg.arm, c.E, c.Sp); P.aim(leg.fa, c.E, c.K); P.aim(leg.can, c.K, c.F);
    } else {
      // cannon tilt: hock behind the fetlock when the hoof is forward, the leg opening out behind at push-off
      const dz = gz - zc;
      let psi;
      if (u < D) psi = dz < 0 ? -0.35 * dz : -0.75 * dz;
      else { const s = (u - D) / (1 - D); psi = s < 0.4 ? lerp(-0.75 * A, -0.55, smooth(s / 0.4)) : lerp(-0.55, 0.35 * A, smooth((s - 0.4) / 0.6)); }
      const hk = tmpA.set(leg.J.Hk.x, Fw.y + Math.cos(psi) * leg.L3, Fw.z + Math.sin(psi) * leg.L3);
      toFig(anchor.copy(leg.J.Hp));
      bend.set(0, 0.2, -1).normalize();
      const miss = ik2(anchor, hk, leg.L1, leg.L2, bend, Mw, tmpC);
      if (miss > 0) { tmpB.subVectors(tmpC, hk); Fw.add(tmpB); Cw.add(tmpB); Gw.add(tmpB); hk.add(tmpB); }
      c.Hp.copy(anchor); c.St.copy(Mw); c.Hk.copy(hk); c.F.copy(Fw); c.C.copy(Cw); c.G.copy(Gw);
      P.aim(leg.fem, c.Hp, c.St); P.aim(leg.tib, c.St, c.Hk); P.aim(leg.can, c.Hk, c.F);
    }
    P.aim(leg.pas, c.F, c.C);
    leg.hoof.p.copy(c.C); leg.hoof.q.setFromAxisAngle(AX, phi - PHI0);
  }

  const nb0 = V(), nb1 = V(), nb2 = V(), nb3 = V(), dirA = V();
  function pose({ phase = 0, headDip = 1, breath = 0 } = {}) {
    phase = frac(phase); S.phase = phase;
    // the back: a low double bob (two vaults per stride), a little roll toward the stance side
    const bob = 0.012 * Math.cos(TAU * 2 * (phase - 0.12)) - 0.004;
    const roll = 0.012 * Math.sin(TAU * (phase - 0.1)), pitch = 0.006 * Math.sin(TAU * 2 * (phase + 0.05));
    S.bodyP.copy(H.bodyPivot).y += bob;
    S.bodyQ.setFromEuler(_eu.set(pitch, 0, roll));
    body.p.copy(S.bodyP); body.q.copy(S.bodyQ);
    S.bodyP.y += 0.004 * breath; body.p.copy(S.bodyP);
    for (const leg of legs) poseLeg(leg, phase);

    // neck and head: nod twice a stride, lowest just after each forefoot lands
    const nod = Math.cos(TAU * 2 * (phase - 0.33));
    const alpha = lerp(0.42, -0.2, headDip) - 0.05 * nod + 0.015 * breath;
    const beta = lerp(0.82, 1.2, headDip) + 0.04 * nod;
    const Lp = 0.82;
    S.P.set(0, H.neckPivot.y + Lp * Math.sin(alpha), H.neckPivot.z - Lp * Math.cos(alpha));
    const a = tmpA.set(0, -Math.sin(beta), -Math.cos(beta)), t = tmpB.set(0, Math.cos(beta), -Math.sin(beta));
    // neck centreline: a cubic from inside the chest to the jowl
    nb0.set(0, 1.2, -0.5);
    nb3.copy(S.P).addScaledVector(t, -0.145).addScaledVector(a, 0.06);
    const chord = nb0.distanceTo(nb3);
    dirA.set(0, Math.sin(alpha + 0.4), -Math.cos(alpha + 0.4));
    nb1.copy(nb0).addScaledVector(dirA, chord * 0.4);
    tmpC.set(0, Math.sin(alpha - 0.3), -Math.cos(alpha - 0.3)).lerp(a, 0.2).normalize();
    nb2.copy(nb3).addScaledVector(tmpC, -chord * 0.35);
    for (let i = 0; i < NR; i++) {
      const s = i / (NR - 1), r = 1 - s;
      S.neckPts[i].set(0, 0, 0).addScaledVector(nb0, r * r * r).addScaledVector(nb1, 3 * r * r * s).addScaledVector(nb2, 3 * r * s * s).addScaledVector(nb3, s * s * s);
      toFig(S.neckPts[i]);
    }
    toFig(head.p.copy(S.P));
    head.q.setFromAxisAngle(AX, -(beta - BETA_B)).premultiply(S.bodyQ);

    // tail: dock arches out, the hair falls; swings once a stride with the hind legs
    S.sway = Math.sin(TAU * (phase - 0.15)); S.swish = Math.sin(TAU * 2 * (phase + 0.1));
    for (let i = 0; i < TR; i++) {
      const s = i / (TR - 1);
      const y = 1.34 - 0.86 * Math.pow(s, 1.1) + 0.03 * Math.sin(Math.PI * Math.min(1, s * 3));
      const z = 0.77 + 0.13 * Math.sin(Math.PI * 0.5 * Math.min(1, s * 3)) - 0.03 * s;
      tailPts[i].set(0.07 * S.sway * Math.pow(s, 1.3) + 0.02 * S.swish * s * s, y, z);
      toFig(tailPts[i]);
    }
    attach(seat, body, H.seat);
    rigFloor.position.set(seat.position.x, 1.2, seat.position.z); rigFloor.quaternion.copy(body.q);
    attach(leadPoint, head, leadBind);
    P.update();
  }
  pose({});
  P.dyn(neckGeometry);
  P.dyn(tailGeometry);
  P.finish();
  pose({});
  return { group: P.group, pose, seat, leadPoint, rigFloor, puppet: P, get triangles() { return P.triangles; }, legs };
}


// ================================================================== THE ROBOT
// A humanoid under a long robe to the ground and a short mantle over the shoulders, the hood thrown back.
// It is met from above and behind (the saddle, at the horse's shoulder), so the head carries the drawing, in a
// simplified version of Martin's android sketches (/mnt/project-files/sketches/android-heads.jpg): a long gabled
// helmet of seven plates (forehead, two roof, two temple, two rear) climbing back to a blunt point that overhangs
// the neck; a heavy brow band over a dark recessed face with one small slanted eye each side and a plain receding
// mask; a round hub at each ear with one blade raking back from it like an ear laid back; a ribbed neck. From the
// saddle the brow and hub hide the eyes. The plates are flat and creased on purpose (see Geo.sg): each one is
// wholly lit or wholly in shadow, and a plate seen edge-on becomes the line. The right forearm comes out from under the mantle, the fist
// palm-down on the lead at the waist. The legs are inside; the hem is pushed by them.
const RB = { hip: 0.93, thighL: 0.455, shinL: 0.44, ankle: 0.075, S: V(0.21, 1.42, 0.01), E: V(0.275, 1.15, 0.085), handBind: V(0.325, 1.02, -0.215), headC: V(0, 1.72, 0) };

// A fine raised line on a surface: two steep slopes meeting at a ridge, so the rim term inks it from most angles.
function ridgeLine(B, pts, nrm, h, w, tint) {
  const n = pts.length, L = [], R = [], T = [];
  for (let i = 0; i < n; i++) {
    const t = pts[Math.min(n - 1, i + 1)].clone().sub(pts[Math.max(0, i - 1)]).normalize(), s = t.cross(nrm[i]).normalize();
    const k = i === 0 || i === n - 1 ? 0.2 : 1; // the ends run out into the surface
    L.push(pts[i].clone().addScaledVector(s, -w)); R.push(pts[i].clone().addScaledVector(s, w)); T.push(pts[i].clone().addScaledVector(nrm[i], h * k));
  }
  for (let i = 0; i < n - 1; i++) { B.quad(L[i], T[i], T[i + 1], L[i + 1], tint); B.quad(T[i], R[i], R[i + 1], T[i + 1], tint); }
}

/**
 * makeRobot() -> { group, pose({ phase, headTurn, slow }), hand, triangles }
 * About 1.85 m tall. phase 0..1: one walking cycle (right heel strikes at 0, left at .5), ROBOT_STRIDE m per cycle.
 * headTurn in radians (+ = to its left); left at 0 the head faces straight down the path whatever the body does.
 * slow 0..1 shortens the stride and lowers the bob.
 * robot.hand: an Object3D where the rope is held (the right fist, at the waist, a little out to its right).
 */
export function makeRobot({ seed = 11 } = {}) {
  const P = new Puppet('robot', { tone: 0.13, center: V(0, 1, 0), radius: 1.4 });
  const rand = rng(seed);
  const pelvis = P.bone(V(0, RB.hip, 0));
  const torso = P.bone(V(0, 1.05, 0));
  const head = P.bone(V(0, 1.56, 0.0));

  // ---- the head: a long helmet of a few plates over a dark face, on a ribbed neck.
  // hp(s, u, f): metres to its right (+X), up from the head's centre, and forward (-Z).
  const HC = RB.headC, hp = (s, u, f) => V(HC.x + s, HC.y + u, HC.z - f);
  P.part(head, (B) => {
    const SKULL = 2.1, BROWT = 1.0, BLADE = 2.3, HUB = 1.1, BOSS = 2.4, MASK = 1.25, DARK = -0.2, PIT = -0.42, EYE = 3.1, NECK = 0.5;
    const core = hp(0, 0.02, -0.03), UP = hp(0, 9, 0), DOWN = hp(0, -9, 0), nq = V(), cq = V();
    // a quad (or, without d, a triangle) wound to face away from the point o
    const Q = (a, b, c, d, tint, o = core) => {
      nq.subVectors(b, a).cross(cq.subVectors(d || c, a));
      cq.copy(a).add(b).add(c).multiplyScalar(1 / 3).sub(o);
      const flip = nq.dot(cq) < 0;
      if (!d) { if (flip) B.tri(a, c, b, tint); else B.tri(a, b, c, tint); return; }
      if (flip) B.quad(a, d, c, b, tint); else B.quad(a, b, c, d, tint);
    };

    // the cranium: a domed helmet, as tall above the brow as the face is below it. Ribs from brow to rear point, each
    // half of a cross-section: the ridge [u, f], the shoulder, the side (the widest line) and the lower rim [s, u, f].
    // Six flat facets around (top, upper side, lower side, each side) and a centre ridge; in plan an almond, widest
    // above the hubs, sweeping back and down to a blunt point that overhangs the neck. One seam across the crown
    // divides the forehead plates from the rear ones; along the head each strip is one smooth plate.
    const RIB = [
      [[0.030, 0.126], [0.040, 0.026, 0.118], [0.066, 0.016, 0.104], [0.074, 0.000, 0.100]],
      [[0.112, 0.090], [0.046, 0.098, 0.084], [0.086, 0.050, 0.070], [0.089, 0.010, 0.066]],
      [[0.152, 0.005], [0.056, 0.130, 0.004], [0.103, 0.062, 0.004], [0.097, 0.000, 0.012]],
      [[0.143, -0.085], [0.052, 0.120, -0.086], [0.093, 0.058, -0.086], [0.088, -0.010, -0.074]],
      [[0.108, -0.168], [0.034, 0.092, -0.166], [0.058, 0.054, -0.162], [0.050, 0.014, -0.140]],
      [[0.064, -0.226], [0.007, 0.060, -0.224], [0.012, 0.050, -0.220], [0.010, 0.036, -0.206]],
    ].map(([r, ...q]) => [1, -1].map((sx) => [hp(0, r[0], r[1]), ...q.map((e) => hp(sx * e[0], e[1], e[2]))]));
    const CROWN = 2;
    for (let i = 0; i < RIB.length - 1; i++) {
      for (const k of [0, 1]) {
        const a = RIB[i][k], b = RIB[i + 1][k];
        for (let j = 0; j < 3; j++) { B.sg = 1 + (i < CROWN ? 0 : 6) + j * 2 + k; Q(a[j], b[j], b[j + 1], a[j + 1], SKULL); }
      }
      B.sg = 15; Q(RIB[i][0][3], RIB[i + 1][0][3], RIB[i + 1][1][3], RIB[i][1][3], DARK, UP);   // closed underneath, in shadow
    }
    B.sg = 16;
    for (const r of [RIB[RIB.length - 1], RIB[0]]) { const loop = [r[0][1], r[0][2], r[0][3], r[1][3], r[1][2], r[1][1]]; for (let i = 0; i < loop.length - 1; i++) Q(r[0][0], loop[i], loop[i + 1], null, SKULL); }
    // the seam along the ridge, brow to crest
    {
      const pts = RIB.map((r) => r[0][0].clone()), nrm = pts.map((p, i) => { const t = pts[Math.min(pts.length - 1, i + 1)].clone().sub(pts[Math.max(0, i - 1)]).normalize(); return V(0, -t.z, t.y).multiplyScalar(t.z < 0 ? -1 : 1).normalize(); });
      for (const n of nrm) if (n.y < 0) n.negate();
      pts.forEach((p, i) => p.addScaledVector(nrm[i], -0.0005));
      B.sg = 0; ridgeLine(B, pts, nrm, 0.003, 0.0016, 0.3);
    }

    // the brow: a heavy band round the front from temple to temple, proud of the forehead, overhanging the face
    const BROW = [[0, 0.140, 0.032, -0.010], [0.060, 0.120, 0.034, -0.006], [0.088, 0.084, 0.034, 0.004], [0.096, 0.052, 0.030, 0.012]]; // s, f, top, bottom
    for (const sx of [1, -1]) {
      const sec = BROW.map(([s, f, t, b]) => { const l = Math.hypot(s, f); const at = (g, u) => hp(sx * s * (1 + g / l), u, f * (1 + g / l)); return [at(-0.006, t), at(0, t), at(0.003, b), at(-0.034, b + 0.004)]; });
      for (let i = 0; i < sec.length - 1; i++) {
        const a = sec[i], b = sec[i + 1];
        B.sg = 20 + i; Q(a[0], b[0], b[1], a[1], BROWT, DOWN); Q(a[1], b[1], b[2], a[2], BROWT);
        B.sg = 26; Q(a[2], b[2], b[3], a[3], DARK, UP);
      }
      { const z = sec[sec.length - 1]; B.sg = 27; Q(z[0], z[1], z[2], z[3], BROWT, hp(0, 0.01, 0.2)); }
    }

    // the face under it. Rings in plan (half of each: [s, f], first and last on the centre line): the recess,
    // its wall leaning back as it goes down so the light never gets in, then the mask standing proud below it, receding to the chin.
    const grow = (s, f, g) => { const l = Math.hypot(s, f - 0.01) || 1; return [s + (s / l) * g, f + ((f - 0.01) / l) * g]; };
    const ring = (half, u, g = 0, rise = 0) => { // rise: how much it climbs toward the back, per metre
      const out = [], f0 = half[0][1];
      for (let i = 0; i < half.length; i++) { const [s, f] = grow(half[i][0], half[i][1], g); out.push(hp(s, u + rise * (f0 - f), f)); }
      for (let i = half.length - 2; i > 0; i--) { const [s, f] = grow(half[i][0], half[i][1], g); out.push(hp(-s, u + rise * (f0 - f), f)); }
      return out;
    };
    const band = (a, b, tint, g) => { for (let i = 0; i < a.length; i++) { const j = (i + 1) % a.length; B.sg = g + i; Q(a[i], a[j], b[j], b[i], tint, hp(0, (a[0].y + b[0].y) / 2 - HC.y, 0)); } };
    const PITR = [[0, 0.090], [0.040, 0.082], [0.068, 0.058], [0.078, 0.010], [0.068, -0.05], [0, -0.07]];
    const PIT_TOP = 0.002, PIT_BOT = -0.060, G_TOP = 0.010, G_BOT = -0.008;
    const r0 = ring(PITR, PIT_TOP, G_TOP), r1 = ring(PITR, PIT_BOT, G_BOT);
    const r2 = ring([[0, 0.116], [0.034, 0.096], [0.068, 0.066], [0.085, 0.012], [0.074, -0.05], [0, -0.07]], -0.064);
    const r3 = ring([[0, 0.136], [0.024, 0.100], [0.054, 0.062], [0.072, 0.010], [0.062, -0.045], [0, -0.06]], -0.098);
    const r4 = ring([[0, 0.084], [0.016, 0.066], [0.034, 0.042], [0.044, 0.008], [0.040, -0.03], [0, -0.04]], -0.134, 0, 0.42);
    band(r0, r1, PIT, 30);
    band(r1, r2, MASK, 45); band(r2, r3, MASK, 60); band(r3, r4, MASK, 75);
    B.sg = 24; { const c = hp(0, -0.123, 0.02); for (let i = 0; i < r4.length; i++) Q(c, r4[i], r4[(i + 1) % r4.length], null, 0.1, UP); }
    // the eyes: one short slanted sliver each side, on the corner of the recess, low at the nose and rising outward
    const wallAt = (sx, t, u) => {
      const i = Math.min(PITR.length - 2, Math.floor(t)), fr = t - i, s = lerp(PITR[i][0], PITR[i + 1][0], fr), f = lerp(PITR[i][1], PITR[i + 1][1], fr);
      const [gs, gf] = grow(s, f, lerp(G_TOP, G_BOT, (PIT_TOP - u) / (PIT_TOP - PIT_BOT)) + 0.003 + Math.max(0, t - 1.6) * 0.008);
      return hp(sx * gs, u, gf);
    };
    B.sg = 25;
    for (const sx of [1, -1]) {
      // a thin plate standing a little proud of the recess wall, its tail out at the temple just ahead of the hub
      const e = (q) => hp(sx * q[0], q[1], q[2]), o = hp(0, -0.03, 0.03);
      const tip = e([0.038, -0.052, 0.094]), a0 = e([0.074, -0.044, 0.066]), a1 = e([0.072, -0.026, 0.068]), b0 = e([0.094, -0.040, 0.036]), b1 = e([0.094, -0.014, 0.036]), tail = e([0.099, -0.016, 0.010]);
      Q(tip, a0, a1, null, EYE, o); Q(a0, b0, b1, a1, EYE, o); Q(b0, tail, b1, null, EYE, o);
      Q(a1, b1, e([0.078, -0.012, 0.034]), e([0.064, -0.026, 0.064]), EYE, DOWN); Q(b1, tail, e([0.078, -0.012, 0.034]), null, EYE, DOWN);
    }

    // the temples: a round hub at each ear, and from it one blade raking back and a little up past the skull, like an ear laid back;
    // a short strut from the hub down to the corner of the jaw
    for (const sx of [1, -1]) {
      const ax = V(sx, 0, 0);
      B.sg = 0;
      const top = B.frustum(hp(sx * 0.082, -0.024, -0.028), ax, 0.026, 0.035, 0.031, 10, HUB);
      B.frustum(top, ax, 0.005, 0.019, 0.016, 8, BOSS);
      // the blade: a flat fin with bevelled edges (so the line finds them), turning its face more to the sky as it goes back
      const root = hp(sx * 0.116, -0.020, -0.030), tip = hp(sx * 0.150, 0.040, -0.250), L = root.distanceTo(tip);
      const d = tip.clone().sub(root).normalize(), n0 = ax.clone().addScaledVector(d, -ax.dot(d)).normalize(), w0 = V().crossVectors(d, n0);
      if (w0.y < 0) w0.negate();
      const st = [[0, 0.023, 0.85, 0, 0], [0.5, 0.018, 1.0, 0, 0], [1, 0.008, 1.15, 0.012, -0.008]].map(([k, hw, th, s1, s2]) => {
        const c = root.clone().addScaledVector(d, L * k), ht = 0.0045, bv = 0.004;
        const n = n0.clone().multiplyScalar(Math.cos(th)).addScaledVector(w0, Math.sin(th)), w = w0.clone().multiplyScalar(Math.cos(th)).addScaledVector(n0, -Math.sin(th));
        const at = (a, b, sh) => c.clone().addScaledVector(w, a).addScaledVector(n, b).addScaledVector(d, sh);
        return [at(hw, 0, s1), at(hw - bv, ht, s1), at(-hw + bv, ht, s2), at(-hw, 0, s2), at(-hw + bv, -ht, s2), at(hw - bv, -ht, s1)];
      });
      B.sg = -1;
      for (let i = 0; i < st.length - 1; i++) { const mid = st[i][0].clone().add(st[i][3]).add(st[i + 1][0]).add(st[i + 1][3]).multiplyScalar(0.25); for (let j = 0; j < 6; j++) { const j1 = (j + 1) % 6; Q(st[i][j], st[i][j1], st[i + 1][j1], st[i + 1][j], BLADE, mid); } }
      { const e = st[st.length - 1]; Q(e[0], e[1], e[2], e[3], BLADE, root); Q(e[0], e[3], e[4], e[5], BLADE, root); }
      B.sg = 0;
      limb(B, hp(sx * 0.100, -0.05, -0.012), hp(sx * 0.078, -0.108, 0.03), 0.004, 0.008, 0.004, 0.007, 4, 0.5);
    }

    // the neck: a ribbed column, two rods behind it going up into the back of the skull, and the collar ring where it goes down into the cowl
    const neck = [];
    for (let i = 0; i < 8; i++) { const r = i % 2 ? 0.038 : 0.046; neck.push({ c: V(0, 1.555 + i * 0.019, 0.014 - i * 0.0015), u: AX, v: AZ, rx: r, rt: r, rb: r }); }
    loft(B, neck, 7, NECK, { capA: false, capB: false });
    for (const sx of [1, -1]) limb(B, V(sx * 0.038, 1.565, 0.066), hp(sx * 0.032, -0.006, -0.078), 0.006, 0.006, 0.006, 0.006, 5, 0.3);
    loft(B, [{ c: V(0, 1.55, 0.008), u: AX, v: AZ, rx: 0.084, rt: 0.084, rb: 0.084 }, { c: V(0, 1.572, 0.006), u: AX, v: AZ, rx: 0.066, rt: 0.066, rb: 0.066 }], 10, 0.22, { capA: false, capB: true });
    B.sg = 0;
  });
  P.part(torso, (B) => {
    // the hood, thrown back: its rolled edge lies round the neck, low at the throat and high behind the head,
    // and the empty hood hangs down between the shoulders
    const CW = 12, CT = 6, ring = [];
    for (let i = 0; i < CW; i++) {
      const th = (i / CW) * TAU, s = Math.sin(th), c = Math.cos(th);
      const cen = V(0.152 * s, 1.545 - 0.04 * c, 0.05 - 0.135 * c), r = 0.047 - 0.014 * c;
      const out = V(s, 0, -c), tan = V(0.152 * c, 0.04 * s, 0.135 * s).normalize(), up = V().crossVectors(tan, out).normalize(), row = [];
      for (let k = 0; k < CT; k++) { const ph = (k / CT) * TAU + 0.3; row.push(cen.clone().addScaledVector(out, Math.cos(ph) * r).addScaledVector(up, Math.sin(ph) * r * 0.85)); }
      ring.push(row);
    }
    for (let i = 0; i < CW; i++) for (let k = 0; k < CT; k++) { const i1 = (i + 1) % CW, k1 = (k + 1) % CT; B.quad(ring[i][k], ring[i1][k], ring[i1][k1], ring[i][k1], 0.44); }
    const hood = [V(0, 1.57, 0.2), V(0, 1.52, 0.228), V(0, 1.45, 0.24), V(0, 1.385, 0.245), V(0, 1.36, 0.24)];
    limbPath(B, hood, (t, i) => [[0.14, 0.135, 0.11, 0.06, 0.012][i], [0.035, 0.04, 0.04, 0.03, 0.008][i], [0.06, 0.04, 0.03, 0.02, 0.006][i]], 8, 0.46);
  });
  // legs
  const legs = [], open = { capA: false, capB: false };
  for (const sx of [1, -1]) {
    const Hh = V(0.1 * sx, RB.hip, 0), K = V(0.1 * sx, RB.hip - RB.thighL, -0.02), A = V(0.1 * sx, RB.ankle, 0), T = V(0.1 * sx, 0.03, -0.17);
    const leg = { sx, off: sx > 0 ? 0 : 0.5, Hh, K, A, cur: { H: Hh.clone(), K: K.clone(), A: A.clone() } };
    leg.th = P.bone(Hh, K); leg.sh = P.bone(K, A); leg.ft = P.bone(A, T);
    P.part(leg.sh, (B) => limb(B, K, A, 0.05, 0.05, 0.04, 0.04, 6, 0.4, open));
    P.part(leg.ft, (B) => { lump(B, A, 0.045, 0.045, 0.045, 0.3); B.box(V(0.1 * sx, 0.04, -0.07), V(0.05, 0, 0), V(0, 0.04, 0), V(0, 0, 0.11), 0.3); });
    legs.push(leg);
  }
  // the lead arm: the upper arm under the mantle (not drawn; nor are the thighs, under the robe), the forearm forward in a wide sleeve, the fist palm-down on the rope
  const S0 = RB.S, E0 = RB.E, Hd = RB.handBind, fdir = Hd.clone().sub(E0).normalize();
  const up = P.bone(S0, E0), fa = P.bone(E0, Hd), hd = P.bone(Hd, Hd.clone().add(fdir));
  P.part(fa, (B) => {
    limbPath(B, [E0.clone().lerp(Hd, -0.12), E0.clone().lerp(Hd, 0.35), E0.clone().lerp(Hd, 0.68)], (t) => [lerp(0.062, 0.074, t), lerp(0.062, 0.07, t), lerp(0.062, 0.086, t * t)], 8, 0.45, open);
    // the dark inside the cuff, and the wrist coming out of it
    const c = E0.clone().lerp(Hd, 0.55), u = V().crossVectors(AY, fdir).normalize(), v = V().crossVectors(fdir, u);
    for (let k = 0; k < 8; k++) { const t0 = (k / 8) * TAU, t1 = ((k + 1) / 8) * TAU; B.tri(c, c.clone().addScaledVector(u, 0.066 * Math.cos(t0)).addScaledVector(v, 0.066 * Math.sin(t0)), c.clone().addScaledVector(u, 0.066 * Math.cos(t1)).addScaledVector(v, 0.066 * Math.sin(t1)), 0.02); }
    limb(B, c, Hd, 0.027, 0.023, 0.028, 0.022, 6, 0.22, open);
  });
  P.part(hd, (B) => { // a closed fist, palm down, the rope through it from side to side; the fingers scored on its back
    const fu = V().crossVectors(AX, fdir).normalize();
    const rings = [[-0.052, 0.026, 0.02], [-0.034, 0.043, 0.032], [0.034, 0.043, 0.032], [0.052, 0.026, 0.02]].map(([x, ru, rv]) => ({ c: V(Hd.x + x, Hd.y, Hd.z), u: fdir, v: fu, rx: ru, rt: rv, rb: rv }));
    loft(B, rings, 6, 0.3, { ex: 0.8, phase: Math.PI / 6 });
    for (const x of [-0.018, 0, 0.018]) {
      const at = (k, lift) => V(Hd.x + x, Hd.y, Hd.z).addScaledVector(fdir, k).addScaledVector(fu, lift);
      ridgeLine(B, [at(-0.012, 0.0315), at(0.022, 0.0305), at(0.04, 0.013)], [fu, fu, fu.clone().lerp(fdir, 0.6).normalize()], 0.003, 0.0014, -0.5);
    }
  });
  const hand = new THREE.Object3D(); hand.name = 'robot hand'; P.group.add(hand);

  const st = { sway: 0, twist: 0, phase: 0, shoulder: 0 };
  const cc = V(), tv = V();
  // An ink stroke laid on a re-swept grid g (n points to a ring), down column j from ring i0 to ring i1: a drawn
  // fold, widest in the middle and running out to nothing, like the long strokes on the cloak in the sketch.
  const sT = V(), sO = V(), sP = [V(), V(), V(), V()];
  const strokeEdge = (g, n, j, i, k, w, a, b) => {
    const p = g[i * n + j];
    sT.subVectors(g[i * n + (j + 1) % n], g[i * n + (j + n - 1) % n]).normalize();
    sO.crossVectors(AY, sT).normalize(); // outward, level
    const hw = w * (0.12 + 0.88 * Math.sin(Math.PI * k));
    a.copy(p).addScaledVector(sO, 0.003).addScaledVector(sT, -hw); a.y += 0.0025;
    b.copy(p).addScaledVector(sO, 0.003).addScaledVector(sT, hw); b.y += 0.0025;
  };
  function stroke(B, g, n, j, i0, i1, w) {
    for (let i = i0; i < i1; i++) {
      strokeEdge(g, n, j, i, (i - i0) / (i1 - i0), w, sP[0], sP[1]); strokeEdge(g, n, j, i + 1, (i + 1 - i0) / (i1 - i0), w, sP[3], sP[2]);
      B.quad(sP[0], sP[1], sP[2], sP[3], -0.5);
    }
  }

  // ---- the mantle: a short cape from the cowl over the shoulders to the elbows, re-swept so it rides the
  // shoulders as they alternate, swings at its hem, and lifts where the lead arm comes out from under it.
  // [height, half-width, front, back, squareness (< 1 = boxier: the frame under the cloth), fold]
  const MS = 20, MR = [
    [1.535, 0.1, 0.085, 0.1, 1, 0], [1.505, 0.185, 0.12, 0.145, 0.9, 0.006], [1.455, 0.264, 0.155, 0.175, 0.76, 0.012],
    [1.36, 0.324, 0.195, 0.215, 0.8, 0.04], [1.207, 0.353, 0.222, 0.252, 0.9, 0.075], [1.175, 0.357, 0.226, 0.256, 0.9, 0.08], [1.2, 0.315, 0.19, 0.22, 0.9, 0.08]];
  const MTINT = [0.54, 0.54, 0.52, 0.5, 0.12, 0.06]; // the hem is drawn; under it is dark
  const mgrid = Array.from({ length: MR.length * MS }, () => V()), mPh = Array.from({ length: 7 }, () => rand() * TAU);
  const MSTROKE = [[3, 3], [6, 2], [8, 3], [11, 2], [14, 2], [17, 3]]; // [column, from ring]: the folds that are drawn
  const ARM_TH = 1.2; // where round the body the forearm comes out (0 = front, toward its right)
  function mantleGeometry(B) {
    const step = Math.sin(TAU * 2 * st.phase - 0.9);
    for (let i = 0; i < MR.length; i++) {
      const [y, rx, rf, rb, ex, fo] = MR[i], low = i >= 4 ? 1 : i === 3 ? 0.4 : 0;
      for (let j = 0; j < MS; j++) {
        const th = (j / MS) * TAU, s = Math.sin(th), c = Math.cos(th);
        const sx = Math.sign(s) * Math.pow(Math.abs(s), ex), cz = Math.sign(c) * Math.pow(Math.abs(c), ex);
        let dth = th - ARM_TH; if (dth > Math.PI) dth -= TAU;
        const arm = Math.exp(-(dth * dth) / 0.22);
        const fold = 1 + fo * Math.cos(7 * th + mPh[j % 7] * 0.5 + st.twist * 3) + 0.4 * fo * Math.sin(3 * th + mPh[0]) + 0.07 * arm * low;
        const g = mgrid[i * MS + j];
        g.set(sx * rx * fold, y, 0.03 - cz * (c >= 0 ? rf : rb) * fold);
        if (i === 2) g.y += 0.016 * st.shoulder * s + 0.012 * s * s; // the shoulder joints hold the cloth up, and alternate
        if (i === 3) g.y += 0.011 * st.shoulder * s;
        if (low === 1) g.y += 0.015 * Math.sin(5 * th + mPh[1]) + 0.045 * arm;
        follow(torso, g, g);
        if (low > 0) { g.x += st.sway * 0.016 * low; g.z += 0.02 * low * step * (c < 0 ? 1 : 0.35); }
      }
    }
    for (let i = 0; i < MR.length - 1; i++) for (let j = 0; j < MS; j++) {
      const j1 = (j + 1) % MS;
      B.quad(mgrid[i * MS + j], mgrid[(i + 1) * MS + j], mgrid[(i + 1) * MS + j1], mgrid[i * MS + j1], MTINT[i]);
    }
    follow(torso, tv.set(0, 1.5, 0.02), tv);
    for (let j = 0; j < MS; j++) B.tri(tv, mgrid[j], mgrid[(j + 1) % MS], 0.15); // in shadow inside the cowl
    for (const [j, i0] of MSTROKE) stroke(B, mgrid, MS, j, i0, 5, 0.007);
  }

  // ---- the robe: rings from under the mantle to the hem, pushed by the legs, folded
  const CR = 7, CS = 16, grid = Array.from({ length: CR * CS }, () => V());
  const ringY = [1.3, 1.08, 0.86, 0.64, 0.42, 0.2, 0.045];
  const legZ = (leg, y) => { const c = leg.cur; if (y >= c.K.y) return lerp(c.K.z, c.H.z, (y - c.K.y) / Math.max(1e-3, c.H.y - c.K.y)); if (y >= c.A.y) return lerp(c.A.z, c.K.z, (y - c.A.y) / Math.max(1e-3, c.K.y - c.A.y)); return c.A.z - 0.04; };
  const foldPh = Array.from({ length: 9 }, () => rand() * TAU);
  function robeGeometry(B) {
    for (let i = 0; i < CR; i++) {
      const y = ringY[i], k = i / (CR - 1); // 0 under the mantle .. 1 hem
      follow(torso, cc.set(0, y, 0.03), cc); cc.y = y;
      const kk = clamp((y - 0.045) / (1.08 - 0.045));
      let rx = i === 0 ? 0.235 : lerp(0.35, 0.25, Math.pow(kk, 1.2));
      let rf = i === 0 ? 0.15 : lerp(0.24, 0.155, kk), rb = i === 0 ? 0.17 : lerp(0.26, 0.175, kk);
      if (y < RB.hip + 0.05) { // below the hips the legs shape it
        let zmin = Infinity, zmax = -Infinity;
        for (const leg of legs) { const z = legZ(leg, y); zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); }
        const m = 0.1, zc = lerp(cc.z, (zmin + zmax) / 2, 0.5);
        rf = Math.max(rf, (zc - zmin) + m + 0.02); rb = Math.max(rb, (zmax - zc) * 0.7 + m) + 0.04 * k;
        cc.z = zc;
        // the back of the hem trails a little behind the walk and swings with each step
        rb += k * k * (0.05 + 0.035 * Math.sin(TAU * 2 * st.phase - 0.6));
        cc.x += st.sway * 0.05 * k;
      }
      for (let j = 0; j < CS; j++) {
        const th = (j / CS) * TAU, s = Math.sin(th), c = Math.cos(th); // th=0 faces front (-z), s>0 is +x
        const fold = 1 + (0.02 + 0.1 * k) * Math.cos(8 * th + foldPh[j % 9] * 0.3 + st.twist * 2 * k) + 0.04 * k * Math.sin(3 * th + foldPh[0]);
        const g = grid[i * CS + j];
        g.set(cc.x + s * rx * fold, y, cc.z - c * (c >= 0 ? rf : rb) * fold);
        if (i === CR - 1) g.y = 0.045 + 0.03 * (1 + Math.sin(5 * th + foldPh[1] + st.phase * TAU)) * 0.5 + (c > 0.3 ? 0.05 * c : 0); // the hem lifts in front where the knee pushes
      }
    }
    for (let i = 0; i < CR - 1; i++) for (let j = 0; j < CS; j++) {
      const j1 = (j + 1) % CS;
      B.quad(grid[i * CS + j], grid[(i + 1) * CS + j], grid[(i + 1) * CS + j1], grid[i * CS + j1], i === 0 ? 0.3 : 0.46); // in the mantle's shadow at the top
    }
    for (const j of [3, 5, 7, 10, 13]) stroke(B, grid, CS, j, 1, CR - 1, 0.006);
  }

  const tA = V(), tB = V(), tC = V(), bendK = V(0, 0, -1), bendE = V(0.4, -0.15, 0.9).normalize(), hT = V();
  const l1 = S0.distanceTo(E0), l2 = E0.distanceTo(Hd);
  function pose({ phase = 0, headTurn = 0, slow = 0 } = {}) {
    phase = frac(phase); st.phase = phase;
    const D = 0.62, A = (ROBOT_STRIDE * D) / 2 * (1 - 0.45 * slow);
    pelvis.p.set(0, RB.hip - 0.012 + (0.016 - 0.008 * slow) * Math.cos(TAU * 2 * (phase - 0.18)), 0);
    st.sway = Math.sin(TAU * (phase - 0.1));
    st.twist = 0.06 * Math.sin(TAU * phase);
    st.shoulder = Math.sin(TAU * (phase - 0.05)) * (1 - 0.4 * slow);
    pelvis.q.setFromEuler(_eu.set(0, st.twist, 0.025 * st.sway));
    follow(pelvis, torso.pivot, torso.p);
    torso.q.setFromEuler(_eu.set(-0.08 + 0.015 * Math.cos(TAU * 2 * (phase - 0.25)), -st.twist * 1.6, -0.03 * st.sway)).premultiply(pelvis.q);
    for (const leg of legs) {
      const u = frac(phase - leg.off);
      let z, y, footA = 0;
      if (u < D) { const s = u / D; z = -A + 2 * A * s; y = RB.ankle; if (s > 0.78) { footA = smooth((s - 0.78) / 0.22) * 0.55; y += 0.06 * smooth((s - 0.78) / 0.22); } }
      else { const s = (u - D) / (1 - D); z = A - 2 * A * (0.5 - 0.5 * Math.cos(Math.PI * s)); y = RB.ankle + 0.06 + 0.07 * Math.sin(Math.PI * s); footA = lerp(0.55, -0.25, smooth(s * 1.3)); }
      follow(pelvis, leg.Hh, leg.cur.H);
      tA.set(leg.Hh.x, y, z);
      ik2(leg.cur.H, tA, RB.thighL, RB.shinL, bendK, leg.cur.K, leg.cur.A);
      P.aim(leg.th, leg.cur.H, leg.cur.K); P.aim(leg.sh, leg.cur.K, leg.cur.A);
      leg.ft.p.copy(leg.cur.A); leg.ft.q.setFromAxisAngle(AX, footA);
    }
    // the arm: the fist rides at the waist, carried with the body, giving a little to the horse's nod
    follow(torso, S0, tA);
    follow(torso, hT.set(Hd.x, Hd.y + 0.01 * Math.sin(TAU * 2 * phase), Hd.z), tC);
    ik2(tA, tC, l1, l2, bendE, tB, tC);
    P.aim(up, tA, tB); P.aim(fa, tB, tC);
    hd.p.copy(tC); hd.q.copy(fa.q);
    // the head: carried level and straight down the path. The yaw undoes the body's twist; what is left is the
    // small bob of a walk. It never looks up or round unless headTurn is given.
    follow(torso, head.pivot, head.p);
    head.q.setFromEuler(_eu.set(0.035 + 0.01 * Math.cos(TAU * 2 * phase - 0.5), headTurn + st.twist * 0.55, 0.004 * st.sway)).premultiply(torso.q);
    attach(hand, hd, Hd);
    P.update();
  }
  pose({});
  P.dyn(mantleGeometry);
  P.dyn(robeGeometry);
  P.finish();
  pose({});
  return { group: P.group, pose, hand, puppet: P, get triangles() { return P.triangles; } };
}

// ================================================================== THE ROPE
/**
 * makeRope() -> { group, set(fromWorld, toWorld, slack, swing), triangles }
 * A thin lead rope from `from` (the hand) to `to` (the halter), sagging `slack` metres at the middle, with the
 * spare length hanging from the hand in a loop `tail` metres deep. swing (metres, optional) carries the bottom
 * of the loop fore or aft. Put the group anywhere; set() takes world positions.
 */
export function makeRope({ tail = 0.3, radius = 0.009 } = {}) {
  const P = new Puppet('lead rope', { tone: 0.1, center: V(), radius: 1 });
  const N = 14, NT = 12, pts = Array.from({ length: N + 1 }, () => V()), tpts = Array.from({ length: NT + 1 }, () => V());
  const rings = [], trings = [];
  const a = V(), b = V(), h = V(), side = V(), sec = [radius, radius], ropeOpts = { capA: false, capB: false };
  const ropeSize = () => { sec[0] = sec[1] = radius; return sec; };
  function geometry(B) {
    loft(B, ringsAlong(pts, ropeSize, AY, rings), 4, 0.3, ropeOpts);
    loft(B, ringsAlong(tpts, ropeSize, h, trings), 4, 0.3, ropeOpts);
  }
  function layout() {
    const sag = st.slack;
    for (let i = 0; i <= N; i++) { const s = i / N; pts[i].copy(a).lerp(b, s); pts[i].y -= sag * 4 * s * (1 - s); }
    // the spare length: down from under the fist in a loop and back up to it
    h.set(b.x - a.x, 0, b.z - a.z); if (h.lengthSq() < 1e-8) h.set(1, 0, 0); h.normalize();
    side.set(-h.z, 0, h.x);
    for (let i = 0; i <= NT; i++) {
      const s = i / NT, drop = 0.5 - 0.5 * Math.cos(TAU * s), w = Math.sin(TAU * s);
      tpts[i].copy(a).addScaledVector(h, 0.015 + 0.03 * drop).addScaledVector(side, 0.045 * w + st.swing * drop);
      tpts[i].y -= tail * drop + 0.012;
    }
  }
  const st = { slack: 0.2, swing: 0 };
  a.set(0, 1, 0); b.set(0, 1, 1); layout();
  P.dyn(geometry); P.finish();
  const set = (from, to, slack = 0.2, swing = 0) => {
    P.group.updateMatrixWorld();
    a.copy(from); b.copy(to); P.group.worldToLocal(a); P.group.worldToLocal(b);
    st.slack = slack; st.swing = swing; layout();
    P.mesh.geometry.boundingSphere.center.copy(a).lerp(b, 0.5); P.mesh.geometry.boundingSphere.radius = a.distanceTo(b) / 2 + slack + tail + 0.1;
    P.update();
  };
  return { group: P.group, set, puppet: P, get triangles() { return P.triangles; } };
}

// ================================================================== THE RIDER
/**
 * makeRider() -> { group, pose({ headYaw, headPitch, sway }), eye, triangles }
 * A slight young figure, seated, hooded, a long staff slung across her back. Origin at the hips: add it to
 * horse.seat. headYaw up to about +-1.4 rad (+ = to her left), headPitch + = up; sway -1..1 is the rock of
 * the walk (drive it with sin(2*TAU*phase)). rider.eye is an Object3D between her eyes.
 */
export function makeRider({ seed = 5 } = {}) {
  const P = new Puppet('rider', { tone: 0.09, center: V(0, 0.2, 0), radius: 1.1 });
  const rand = rng(seed); void rand;
  const pelvis = P.bone(V(0, 0, 0));
  const torso = P.bone(V(0, 0.05, 0.02));
  const head = P.bone(V(0, 0.55, 0.03));
  P.part(pelvis, (B) => {
    lump(B, V(0, 0.02, 0.02), 0.15, 0.08, 0.12, 0.45);
    for (const sx of [1, -1]) { // legs astride the barrel, hanging long
      const hip = V(0.09 * sx, 0.0, 0.0), knee = V(0.29 * sx, -0.3, -0.2), ank = V(0.3 * sx, -0.7, -0.06), toe = V(0.29 * sx, -0.75, -0.2);
      limbPath(B, [hip, hip.clone().lerp(knee, 0.5).add(V(0.03 * sx, 0, 0)), knee], (t) => [lerp(0.08, 0.055, t), lerp(0.08, 0.055, t)], 7, 0.45);
      lump(B, knee, 0.055, 0.055, 0.055, 0.4);
      limbPath(B, [knee, ank], (t) => [lerp(0.05, 0.04, t), lerp(0.055, 0.04, t)], 6, 0.4);
      limb(B, ank.clone().add(V(0, 0.02, 0.03)), toe, 0.04, 0.035, 0.035, 0.025, 5, 0.3);
    }
  });
  P.part(torso, (B) => {
    const rs = [[0.02, 0.135, 0.1, 0.11], [0.18, 0.115, 0.08, 0.09], [0.36, 0.14, 0.09, 0.1], [0.47, 0.165, 0.07, 0.08], [0.52, 0.08, 0.05, 0.05]];
    loft(B, rs.map(([y, w, f, b]) => ({ c: V(0, y, 0.02), u: AX, v: V(0, 0, 1), rx: w, rt: b, rb: f })).reverse().map((r) => r), 9, 0.5, { ex: 0.85 });
    // a tunic flaring over the hips and the tops of the thighs
    loft(B, [{ c: V(0, 0.16, 0.0), u: AX, v: V(0, 0, 1), rx: 0.13, rt: 0.1, rb: 0.1 }, { c: V(0, 0.03, -0.03), u: AX, v: V(0, 0, 1), rx: 0.2, rt: 0.14, rb: 0.16 }, { c: V(0, -0.12, -0.06), u: AX, v: V(0, 0, 1), rx: 0.27, rt: 0.17, rb: 0.2 }].reverse(), 10, 0.45, { capA: false, capB: false });
    // the cloak: wrapped round her from the hood down, over the arms, spreading over the horse's back behind
    const ck = [[0.6, 0.075, 0.07, 0.06], [0.5, 0.17, 0.12, 0.1], [0.3, 0.2, 0.14, 0.115], [0.12, 0.23, 0.19, 0.14], [-0.04, 0.28, 0.27, 0.16], [-0.16, 0.33, 0.34, 0.17]];
    loft(B, ck.map(([y, w, b, f], i) => ({ c: V(0, y, 0.03 + 0.012 * i), u: AX, v: V(0, 0, 1), rx: w, rt: b, rb: f })), 14, 0.42, { capA: false, capB: false, ex: 0.92 });
    // the long thing across her back: a staff, wrapped near the top, standing well above her head
    const s0 = V(0.25, -0.02, 0.27), s1 = V(-0.33, 1.2, 0.17);
    limb(B, s0, s1, 0.02, 0.02, 0.016, 0.016, 6, 0.25);
    limb(B, s0.clone().lerp(s1, 0.8), s0.clone().lerp(s1, 0.9), 0.03, 0.03, 0.03, 0.03, 6, 0.2);
    limb(B, V(0.17, 0.47, -0.08), V(-0.15, 0.1, -0.14), 0.012, 0.006, 0.012, 0.006, 4, 0.25); // its strap, across the front
  });
  P.part(head, (B) => {
    limb(B, V(0, 0.5, 0.03), V(0, 0.62, 0.02), 0.035, 0.035, 0.035, 0.035, 6, 0.45);
    ball(B, V(0, 0.69, 0.0), 0.088, 5, 9, 0.55, 1.12);
    // the face: a pale oval in the hood's shadow, so a turned head reads from far off
    loft(B, [0, 0.4, 0.75, 1].map((k) => { const r = Math.sqrt(1 - k * k * 0.85); return { c: V(0, 0.675 - 0.01 * k, -0.06 - 0.045 * k), u: AX, v: AY, rx: 0.058 * r, rt: 0.072 * r, rb: 0.072 * r }; }), 10, 0.9, { capA: false, capB: true, glow: 0.42 });
    // hood: up, over the head, with a soft peak at the back and a tail down between the shoulders
    ball(B, V(0, 0.715, 0.055), 0.128, 6, 12, 0.4, 1.1);
    limbPath(B, [V(0, 0.8, 0.07), V(0, 0.83, 0.14), V(0, 0.78, 0.21)], (t) => [lerp(0.07, 0.01, t), lerp(0.05, 0.01, t)], 6, 0.4);
    limbPath(B, [V(0, 0.72, 0.15), V(0, 0.62, 0.18), V(0, 0.5, 0.17)], (t) => [lerp(0.1, 0.05, t), lerp(0.05, 0.02, t)], 6, 0.4);
    // the hood's opening, a dark rim round the face
    B.torus(V(0, 0.695, -0.06), V(0, 0.15, -1).normalize(), 0.1, 0.022, 14, 4, 0.15);
  });
  const arms = [];
  for (const sx of [1, -1]) {
    const S = V(0.16 * sx, 0.46, 0.03), E = V(0.2 * sx, 0.22, -0.06), Hn = V(0.08 * sx, 0.1, -0.26);
    const arm = { S, E, Hn, l1: S.distanceTo(E), l2: E.distanceTo(Hn), bend: V(0.6 * sx, -0.3, 0.7).normalize() };
    arm.up = P.bone(S, E); arm.fa = P.bone(E, Hn);
    P.part(arm.up, (B) => limb(B, S, E, 0.065, 0.065, 0.06, 0.06, 8, 0.42)); // in the cloak's wide sleeve
    P.part(arm.fa, (B) => { lump(B, E, 0.06, 0.06, 0.06, 0.42); limb(B, E, E.clone().lerp(Hn, 0.8), 0.058, 0.058, 0.05, 0.05, 8, 0.42, { capB: false }); ball(B, Hn, 0.032, 4, 6, 0.6, 1.2); });
    arms.push(arm);
  }
  const eye = new THREE.Object3D(); eye.name = 'rider eye'; P.group.add(eye);
  const tA = V(), tB = V(), tC = V(), eyeBind = V(0, 0.7, -0.07);
  function pose({ headYaw = 0, headPitch = 0, sway = 0 } = {}) {
    const ty = 0.22 * headYaw;
    torso.q.setFromEuler(_eu.set(-0.12 + 0.03 * sway - 0.03 * headPitch, ty, 0.035 * sway, 'YXZ'));
    head.p.copy(head.pivot).sub(torso.pivot).applyQuaternion(torso.q).add(torso.pivot);
    head.q.setFromEuler(_eu.set(0.12 - headPitch * 0.85, headYaw - ty, -0.08 * headYaw * Math.abs(headYaw) * 0.3, 'YXZ')).premultiply(torso.q);
    for (const arm of arms) {
      follow(torso, arm.S, tA);
      ik2(tA, arm.Hn, arm.l1, arm.l2, arm.bend, tB, tC);
      P.aim(arm.up, tA, tB); P.aim(arm.fa, tB, tC);
    }
    attach(eye, head, eyeBind);
    P.update();
  }
  pose({});
  P.finish();
  pose({});
  return { group: P.group, pose, eye, puppet: P, get triangles() { return P.triangles; } };
}

// ================================================================== THE PARTY
// Where the robot walks relative to the horse's origin: on the near (left) side at the horse's neck, close in,
// its head about a metre ahead of the saddle, so the rider finds it by looking down and to the left.
export const ROBOT_OFFSET = V(-0.95, 0, -1.02);
export const ROPE_SLACK = 0.1;

function party(ridden) {
  const group = new THREE.Group(); group.name = ridden ? 'party' : 'mount party';
  const horse = makeHorse({ ridden, seed: ridden ? 9 : 7 });
  const robot = makeRobot({ seed: ridden ? 13 : 11 });
  const rope = makeRope();
  group.add(horse.group, robot.group, rope.group);
  robot.group.position.copy(ROBOT_OFFSET);
  let rider = null;
  if (ridden) { rider = makeRider(); horse.seat.add(rider.group); }
  const pa = V(), pb = V();
  function pose({ phase = 0, headDip = 1, riderYaw = 0, riderPitch = 0, robotSlow = 0, breath = 0 } = {}) {
    horse.pose({ phase, headDip, breath });
    robot.pose({ phase: phase + 0.12, headTurn: 0, slow: robotSlow });
    if (rider) rider.pose({ headYaw: riderYaw, headPitch: riderPitch, sway: Math.sin(TAU * 2 * (phase - 0.1)) });
    group.updateMatrixWorld(true);
    robot.hand.getWorldPosition(pa); horse.leadPoint.getWorldPosition(pb);
    rope.set(pa, pb, ROPE_SLACK * (1 - 0.4 * robotSlow), 0.03 * Math.sin(TAU * 2 * phase - 1.2) * (1 - 0.5 * robotSlow));
  }
  pose({});
  return { group, pose, horse, robot, rope, rider, seat: horse.seat, rigFloor: horse.rigFloor, leadPoint: horse.leadPoint,
    get triangles() { return horse.triangles + robot.triangles + rope.triangles + (rider ? rider.triangles : 0); } };
}
/**
 * makeParty() -> { group, pose({ phase, headDip, riderYaw, riderPitch, robotSlow, breath }), horse, robot, rope, rider, seat }
 * A robot leading a ridden horse. Origin = the horse's origin (on the ground under its middle), facing -Z;
 * the robot walks beside its neck at ROBOT_OFFSET, the lead short in its right hand. phase is the horse's stride phase; the robot keeps step.
 */
export function makeParty() { return party(true); }
/**
 * makeMount() -> the visitor's own party: the same without the rider. Exposes seat (top of the saddle,
 * about 1.53 m up) and rigFloor (an Object3D 1.2 m above the ground under the seat: put the XR rig's floor
 * there and the seated eye lands about 1.15 m above it, 0.8 m above the saddle).
 */
export function makeMount() { return party(false); }

// ================================================================== THE VISITOR'S HANDS
/**
 * makeHands() -> { left, right }: two Groups to put at the WebXR grip-space origins. Each hand loosely
 * curls round the grip axis (Z, -Z toward the thumb), the back of the right hand toward +X and the left toward
 * -X, the wrist toward +Y with a stub of sleeve. Static meshes, under 600 triangles each.
 */
export function makeHands() {
  const B = new Builder();
  const T = 0.45;
  // The hand is one mitten-like form: from the wrist over the palm, round the grip in a single curl of the four
  // fingers together (width along the grip axis), and a thumb laid over the top. Drawn, not modelled.
  limb(B, V(0.022, 0.16, 0.05), V(0.026, 0.07, 0.006), 0.03, 0.026, 0.027, 0.023, 8, 0.4, { capA: false }); // wrist
  limbPath(B, [V(0.02, 0.24, 0.09), V(0.021, 0.17, 0.055), V(0.022, 0.15, 0.044)], (t) => [lerp(0.044, 0.041, t), lerp(0.044, 0.04, t)], 10, 0.25, { capA: false, capB: false }); // cuff
  // the palm, wrist to knuckles, broad and flat across the grip axis
  limbPath(B, [V(0.026, 0.075, 0.004), V(0.03, 0.03, 0.002), V(0.033, -0.008, 0.0)], (t) => [lerp(0.03, 0.041, Math.sqrt(t)), lerp(0.016, 0.018, t)], 10, T, { capA: false }, AZ);
  // four fingers, together, curling round the grip; the little one shorter
  for (const [z, L] of [[-0.029, 1], [-0.0095, 1.06], [0.0095, 1.0], [0.028, 0.84]]) {
    const pts = [V(0.031, -0.004, z), V(0.027, -0.045 * L, z), V(0.008, -0.068 * L, z * 1.03), V(-0.014 * L, -0.074 * L, z * 1.06), V(-0.03 * L, -0.06 * L, z * 1.08)];
    limbPath(B, pts, (t) => { const r = (z > 0.02 ? 0.0088 : 0.0102) * lerp(1, 0.82, t); return [r, r]; }, 7, T, undefined, AZ);
  }
  // the thumb: from the heel of the palm, along -z and over the grip
  limbPath(B, [V(0.027, 0.035, -0.02), V(0.018, 0.018, -0.048), V(0.006, -0.002, -0.062), V(-0.006, -0.018, -0.066)], (t) => [lerp(0.016, 0.009, t), lerp(0.014, 0.008, t)], 8, T);
  const right = smoothGeometry(B.geometry());
  // the left hand is the mirror image: flip x and the winding
  const left = right.clone();
  const p = left.attributes.position.array, n = left.attributes.normal.array;
  for (let i = 0; i < p.length; i += 3) { p[i] = -p[i]; n[i] = -n[i]; }
  for (let i = 0; i < p.length; i += 9) for (let k = 0; k < 3; k++) { const a = i + 3 + k, b = i + 6 + k; [p[a], p[b]] = [p[b], p[a]]; [n[a], n[b]] = [n[b], n[a]]; }
  left.computeBoundingSphere();
  const mk = (g, name) => { const grp = new THREE.Group(); grp.name = name; const m = new THREE.Mesh(g, ink(0.22)); m.name = name + ' (drawn)'; grp.add(m); return grp; };
  return { left: mk(left, 'left hand'), right: mk(right, 'right hand'), triangles: B.triangles };
}

// ================================================================== THE RUNNER
/**
 * makeRunner() -> { group, pose({ phase }), triangles }
 * Lean, 1.85 m, running hard and light: right foot lands at 0, left at .5, a flight phase after each push.
 * RUNNER_STRIDE metres per cycle. On its back a pack wired into plugs in its skin, with a mast and vanes.
 */
export function makeRunner({ seed = 23 } = {}) {
  const P = new Puppet('runner', { tone: 0.07, center: V(0, 1.1, 0), radius: 1.6 });
  const pelvis = P.bone(V(0, 0.98, 0));
  const torso = P.bone(V(0, 1.02, 0));
  const head = P.bone(V(0, 1.58, -0.01));
  const L1 = 0.48, L2 = 0.45;
  P.part(pelvis, (B) => lump(B, V(0, 0.98, 0), 0.13, 0.08, 0.09, 0.45));
  P.part(torso, (B) => {
    const rs = [[1.0, 0.11, 0.075, 0.07], [1.2, 0.12, 0.085, 0.08], [1.35, 0.15, 0.1, 0.09], [1.47, 0.17, 0.07, 0.07], [1.52, 0.06, 0.04, 0.04]];
    loft(B, rs.map(([y, w, f, b]) => ({ c: V(0, y, 0), u: AX, v: AZ, rx: w, rt: b, rb: f })), 8, 0.5, { ex: 0.85 });
    // the pack, high on the back
    B.box(V(0, 1.3, 0.165), V(0.12, 0, 0), V(0, 0.17, 0), V(0, 0, 0.065), 0.3);
    B.box(V(0, 1.11, 0.15), V(0.08, 0, 0), V(0, 0.04, 0), V(0, 0, 0.05), 0.25);
    // plugs standing out of the skin: shoulders, nape, spine
    const plugs = [[V(0.13, 1.5, 0.0), V(0, 1, 0.3)], [V(-0.13, 1.5, 0.0), V(0, 1, 0.3)], [V(0, 1.53, 0.06), V(0, 0.4, 1)], [V(0.05, 1.07, 0.09), V(0, 0, 1)], [V(-0.05, 1.07, 0.09), V(0, 0, 1)]];
    for (const [p, d] of plugs) { d.normalize(); B.frustum(p, d, 0.05, 0.018, 0.014, 6, 0.2); }
    // tubes arcing from the pack into the plugs
    const tube = (pts, r = 0.013) => limbPath(B, curvePts(pts, 8), () => [r, r], 5, 0.25, undefined, AY);
    tube([V(0.09, 1.46, 0.21), V(0.17, 1.66, 0.14), V(0.14, 1.56, 0.02)]);
    tube([V(-0.09, 1.46, 0.21), V(-0.17, 1.66, 0.14), V(-0.14, 1.56, 0.02)]);
    tube([V(0.0, 1.47, 0.2), V(0.0, 1.62, 0.17), V(0, 1.56, 0.08)], 0.011);
    tube([V(0.05, 1.13, 0.2), V(0.12, 1.0, 0.22), V(0.05, 1.08, 0.13)], 0.012);
    tube([V(-0.05, 1.13, 0.2), V(-0.12, 1.0, 0.22), V(-0.05, 1.08, 0.13)], 0.012);
    // the mast, raked back, and its vanes
    const m0 = V(0.04, 1.46, 0.2), m1 = V(0.07, 2.3, 0.38);
    limb(B, m0, m1, 0.014, 0.014, 0.008, 0.008, 5, 0.2);
    for (const [k, w, a] of [[0.45, 0.22, 0.3], [0.62, 0.17, -0.2], [0.78, 0.12, 0.4], [0.9, 0.07, 0]]) {
      const c = m0.clone().lerp(m1, k), dx = V(Math.cos(a), 0.15, Math.sin(a)).normalize();
      ribbon(B, [c.clone().addScaledVector(dx, -w), c, c.clone().addScaledVector(dx, w)], V(0, 1, 0.2).normalize(), [0.02, 0.07, 0.02], 0.25);
    }
    limb(B, V(-0.06, 1.46, 0.2), V(-0.16, 1.88, 0.3), 0.008, 0.008, 0.004, 0.004, 4, 0.2); // a second, thinner whip
  });
  P.part(head, (B) => {
    limb(B, V(0, 1.5, 0.0), V(0, 1.64, -0.02), 0.04, 0.04, 0.036, 0.036, 6, 0.45);
    ball(B, V(0, 1.72, -0.03), 0.09, 5, 9, 0.5, 1.18);
    B.box(V(0, 1.735, -0.1), V(0.07, 0, 0), V(0, 0.018, 0), V(0, 0, 0.025), 0.15); // a visor slit
  });
  const legs = [], arms = [];
  for (const sx of [1, -1]) {
    const Hh = V(0.09 * sx, 0.97, 0), K = V(0.09 * sx, 0.97 - L1, 0), A = V(0.09 * sx, 0.97 - L1 - L2, 0), Tt = A.clone().add(V(0, -0.03, -0.17));
    const leg = { sx, off: sx > 0 ? 0 : 0.5, Hh, K, A, th: P.bone(Hh, K), sh: P.bone(K, A), ft: P.bone(A, Tt), cur: { H: V(), K: V(), A: V() } };
    P.part(leg.th, (B) => limbPath(B, [Hh, Hh.clone().lerp(K, 0.4), K], (t) => [lerp(0.07, 0.045, t), lerp(0.075, 0.045, t)], 6, 0.45));
    P.part(leg.sh, (B) => { lump(B, K, 0.045, 0.045, 0.045, 0.4); limbPath(B, [K, K.clone().lerp(A, 0.3), A], (t) => [lerp(0.045, 0.03, t), lerp(0.03, 0.025, t), lerp(0.055, 0.028, t)], 6, 0.45); });
    P.part(leg.ft, (B) => limb(B, A.clone().add(V(0, 0.01, 0.04)), Tt, 0.035, 0.03, 0.03, 0.012, 5, 0.3));
    legs.push(leg);
    const S = V(0.19 * sx, 1.45, 0), E = V(0.2 * sx, 1.17, 0), Hn = V(0.2 * sx, 0.92, 0);
    const arm = { sx, S, E, Hn, up: P.bone(S, E), fa: P.bone(E, Hn) };
    P.part(arm.up, (B) => limb(B, S, E, 0.042, 0.042, 0.033, 0.033, 6, 0.45));
    P.part(arm.fa, (B) => { limb(B, E, Hn, 0.032, 0.032, 0.024, 0.024, 6, 0.45); lump(B, Hn, 0.028, 0.045, 0.03, 0.4); });
    arms.push(arm);
  }
  // hip lines: a tube from the pack round to a plug on the outside of each thigh, re-swept as it runs
  const lines = legs.map(() => ({ pts: Array.from({ length: 7 }, () => V()), rings: [] }));
  const plugBind = (leg) => V(leg.sx * 0.15, 0.82, -0.01);
  for (const leg of legs) P.part(leg.th, (B) => B.frustum(plugBind(leg), V(leg.sx, 0, 0), 0.04, 0.016, 0.012, 6, 0.2));
  const qa = V(), qb = V(), qc = V();
  function linesGeometry(B) {
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i], L = lines[i];
      follow(torso, qa.set(leg.sx * 0.1, 1.15, 0.21), qa);
      follow(leg.th, plugBind(leg).add(V(leg.sx * 0.04, 0, 0)), qc);
      qb.copy(qa).lerp(qc, 0.5).add(_t1.set(leg.sx * 0.1, -0.06, 0.1));
      for (let k = 0; k < 7; k++) { const s = k / 6, r = 1 - s; L.pts[k].set(0, 0, 0).addScaledVector(qa, r * r).addScaledVector(qb, 2 * r * s).addScaledVector(qc, s * s); }
      loft(B, ringsAlong(L.pts, () => [0.011, 0.011], AY, L.rings), 4, 0.25, { capA: false, capB: false });
    }
  }
  // The feet are planted: in stance (u < ST) the ankle moves back under the hips at exactly the running speed
  // (RUNNER_STRIDE per cycle), so with the figure carried forward at that speed it stays put on the ground.
  // In swing it is lifted and kicked up behind, then reaches forward to land. The knee is solved (two-bone IK).
  const ST = 0.2, ANK = 0.075, Z_TD = -0.33, Z_TO = Z_TD + RUNNER_STRIDE * ST, HIP_C = 0.9, tmp = V(), armE = V(), armH = V(), bendK = V(0, 0, -1);
  const ankleRel = (u, out) => {
    if (u < ST) return out.set(0, ANK, Z_TD + RUNNER_STRIDE * u);
    const s = (u - ST) / (1 - ST), e = 0.5 - 0.5 * Math.cos(Math.PI * s);
    return out.set(0, ANK + 0.4 * Math.pow(Math.sin(Math.PI * Math.min(1, s * 1.15)), 1.3), lerp(Z_TO, Z_TD, e) + 0.16 * Math.sin(Math.PI * Math.pow(s, 0.8)));
  };
  const hipY = (ph) => { // pelvis height: dipping a little over the stance leg, a flight arc between
    const uu = frac(ph) % 0.5;
    if (uu < ST) return HIP_C - 0.035 * Math.sin(Math.PI * uu / ST);
    const s = (uu - ST) / (0.5 - ST);
    return HIP_C + 0.08 * 4 * s * (1 - s);
  };
  function pose({ phase = 0 } = {}) {
    phase = frac(phase);
    const lean = 0.22, tw = Math.sin(TAU * phase);
    pelvis.p.set(0, hipY(phase), 0);
    pelvis.q.setFromEuler(_eu.set(0, 0.12 * tw, 0.03 * Math.sin(TAU * phase + 0.4)));
    follow(pelvis, torso.pivot, torso.p);
    torso.q.setFromEuler(_eu.set(-lean + 0.02 * Math.cos(TAU * 2 * phase), -0.28 * tw, 0)).premultiply(pelvis.q);
    for (const leg of legs) {
      const u = frac(phase - leg.off);
      follow(pelvis, leg.Hh, leg.cur.H);
      ankleRel(u, tmp); tmp.x = leg.Hh.x;
      ik2(leg.cur.H, tmp, L1, L2, bendK, leg.cur.K, leg.cur.A);
      P.aim(leg.th, leg.cur.H, leg.cur.K); P.aim(leg.sh, leg.cur.K, leg.cur.A);
      const foot = u < ST ? smooth((u - ST * 0.55) / (ST * 0.45)) * 0.7 : u < 0.55 ? lerp(0.7, 1.2, smooth((u - ST) / (0.55 - ST))) : lerp(1.2, -0.15, smooth((u - 0.55) / 0.4));
      leg.ft.p.copy(leg.cur.A); leg.ft.q.setFromAxisAngle(AX, foot);
    }
    for (const arm of arms) {
      const sw = -1.0 * Math.sin(TAU * (phase - (arm.sx > 0 ? 0 : 0.5))) + 0.2; // opposite the same-side leg
      const el = 1.55 + 0.25 * Math.sin(TAU * (phase - (arm.sx > 0 ? 0 : 0.5)));
      follow(torso, arm.S, tmp);
      const a = tmp, e = armE.copy(a).add(_t1.set(0.01 * arm.sx, -Math.cos(sw) * 0.28, -Math.sin(sw) * 0.28).applyQuaternion(_q1.copy(torso.q)));
      const hnd = armH.copy(e).add(_t1.set(-0.03 * arm.sx, -Math.cos(sw + el) * 0.25, -Math.sin(sw + el) * 0.25).applyQuaternion(_q1));
      P.aim(arm.up, a, e); P.aim(arm.fa, e, hnd);
    }
    follow(torso, head.pivot, head.p);
    head.q.setFromEuler(_eu.set(lean * 0.8, 0.25 * tw, 0)).premultiply(torso.q);
    P.update();
  }
  pose({});
  P.dyn(linesGeometry);
  P.finish();
  pose({});
  return { group: P.group, pose, puppet: P, get triangles() { return P.triangles; } };
}
// Points along a quadratic through three controls (start, pull, end).
function curvePts([a, b, c], n) {
  const out = [];
  for (let i = 0; i <= n; i++) { const s = i / n, r = 1 - s; out.push(V().addScaledVector(a, r * r).addScaledVector(b, 2 * r * s).addScaledVector(c, s * s)); }
  return out;
}

// ================================================================== THE WATCHER
/**
 * makeWatcher() -> { group, pose({ breath }), triangles }
 * Someone standing still, facing -Z, wrapped in cloth. A little too tall (2.15 m), shoulders too narrow, the
 * neck too long, the head too small and tipped, the arms hanging past the knees. breath 0..1 barely moves it.
 */
export function makeWatcher({ seed = 31 } = {}) {
  const P = new Puppet('watcher', { tone: 0.09, center: V(0, 1.1, 0), radius: 1.4 });
  const rand = rng(seed);
  const base = P.bone(V(0, 0, 0)), chest = P.bone(V(0, 1.05, 0)), head = P.bone(V(0, 1.82, -0.01));
  P.part(base, (B) => {
    for (const sx of [1, -1]) { // wrapped legs: bands of cloth, ankles bound tight
      const pts = []; for (let i = 0; i <= 10; i++) pts.push(V(0.085 * sx + 0.01 * sx * Math.sin(i), 0.02 + i * 0.1, 0.0));
      limbPath(B, pts, (t, i) => { const w = lerp(0.045, 0.095, Math.pow(t, 0.8)) * (i % 2 ? 1.08 : 0.97); return [w, w]; }, 7, 0.45);
      B.box(V(0.085 * sx, 0.03, -0.05), V(0.04, 0, 0), V(0, 0.03, 0), V(0, 0, 0.09), 0.3);
    }
  });
  P.part(chest, (B) => {
    const pts = [], ws = [];
    for (let i = 0; i <= 9; i++) { const t = i / 9; pts.push(V(0, lerp(0.98, 1.8, t), 0.01 * Math.sin(t * 3))); }
    limbPath(B, pts, (t, i) => { const w = (t < 0.5 ? lerp(0.17, 0.15, t * 2) : lerp(0.15, 0.13, (t - 0.5) * 2)) * (i % 2 ? 1.06 : 0.97); return [w, w * 0.8]; }, 9, 0.5);
    void ws;
    // diagonal wrap bands across the chest
    for (let i = 0; i < 4; i++) limb(B, V(-0.15, 1.15 + i * 0.14, -0.08), V(0.15, 1.27 + i * 0.14, -0.08), 0.01, 0.022, 0.01, 0.022, 4, 0.3);
    // long arms hanging past the knees
    for (const sx of [1, -1]) {
      const S = V(0.135 * sx, 1.74, 0.0), E = V(0.17 * sx, 1.28, 0.03), W = V(0.175 * sx, 0.78, -0.01), F = V(0.17 * sx, 0.54, -0.03);
      limbPath(B, [S, E], (t) => [lerp(0.05, 0.042, t), lerp(0.05, 0.042, t)], 6, 0.45);
      limbPath(B, [E, W], (t) => [lerp(0.042, 0.03, t), lerp(0.042, 0.03, t)], 6, 0.45);
      limbPath(B, [W, W.clone().lerp(F, 0.5).add(V(0, 0, -0.01)), F], (t) => [lerp(0.04, 0.012, t), lerp(0.018, 0.008, t)], 5, 0.4); // long fingers, together
    }
    // a loose end of wrapping hanging from one shoulder
    ribbon(B, [V(-0.12, 1.75, 0.06), V(-0.16, 1.4, 0.1), V(-0.15, 1.05, 0.11), V(-0.13, 0.82, 0.12)], AX, [0.1, 0.09, 0.08, 0.03], 0.45);
    // the neck, too long, wrapped
    const neck = [V(0, 1.78, 0), V(0, 1.86, -0.01), V(0, 1.94, -0.025)];
    limbPath(B, neck, (t, i) => [0.045 * (i % 2 ? 1.1 : 1), 0.045], 6, 0.45);
  });
  P.part(head, (B) => {
    // too small, tipped to one side and a little forward: wrapped over, no face
    ball(B, V(0.0, 2.04, -0.04), 0.078, 5, 9, 0.45, 1.25);
    limb(B, V(0, 1.98, -0.05), V(0.0, 2.08, -0.12), 0.05, 0.03, 0.03, 0.02, 5, 0.35);
    for (let i = 0; i < 3; i++) B.torus(V(0, 1.98 + i * 0.05, -0.04), AY, 0.072 - i * 0.004, 0.008, 9, 3, 0.3);
  });
  void rand;
  function pose({ breath = 0 } = {}) {
    chest.q.setFromEuler(_eu.set(-0.01 * breath, 0, 0));
    chest.p.set(0, 1.05 + 0.006 * breath, 0);
    follow(chest, head.pivot, head.p);
    head.q.setFromEuler(_eu.set(0.12 + 0.015 * breath, 0.05, 0.21)).premultiply(chest.q);
    P.update();
  }
  P.finish();
  pose({});
  return { group: P.group, pose, puppet: P, get triangles() { return P.triangles; } };
}

// ================================================================== THE TALL
/**
 * makeTall() -> { group, pose({ phase }), triangles }
 * Four limbs, 33 m to the hips, as thick and nearly as straight as trunks, the body a dark mass above.
 * phase is CUMULATIVE: each whole cycle every limb in turn lifts about 3 m, swings forward and sets down,
 * and the creature advances TALL_STEP metres along -Z from its origin. Pass a wrapped phase to keep it in place
 * (then it slides back at the wrap; do that out of sight). At rest it reads as four trunks.
 */
export function makeTall({ seed = 41 } = {}) {
  const P = new Puppet('tall', { tone: 0.12, center: V(0, 17, 0), radius: 26 });
  const rand = rng(seed);
  const HIP = 33.5;
  const feet = [V(-2.4, 0, 1.3), V(2.1, 0, 1.9), V(-1.5, 0, -2.2), V(2.6, 0, -1.4)];
  const order = [0, 3, 1, 2];
  const limbs = feet.map((f, i) => {
    const hip = V(f.x * 0.62, HIP, f.z * 0.62), knee = V(lerp(f.x, hip.x, 0.55), 18.5, lerp(f.z, hip.z, 0.55) - 0.35);
    const L1 = hip.distanceTo(knee), L2 = knee.distanceTo(f);
    const r0 = 0.27 + rand() * 0.09; // 0.55 to 0.7 m across, like the trunks
    const lm = { f, hip, knee, L1, L2, step: order.indexOf(i), up: P.bone(hip, knee), lo: P.bone(knee, f), cur: { H: V(), K: V(), F: V() } };
    const jit = Array.from({ length: 12 }, () => 0.92 + rand() * 0.16);
    P.part(lm.lo, (B) => {
      const pts = []; for (let k = 0; k <= 8; k++) { const s = k / 8; pts.push(f.clone().lerp(knee, s).add(V(0.1 * Math.sin(s * 5 + i), 0, 0.08 * Math.sin(s * 3 + i)))); }
      pts.unshift(f.clone().add(V(0, -0.3, 0)));
      limbPath(B, pts, (t, k) => { const r = r0 * (1 + 0.9 * Math.exp(-k * 1.4)) * jit[k % 12] * lerp(1, 0.85, t); return [r, r]; }, 8, 0.5);
    });
    P.part(lm.up, (B) => {
      const pts = []; for (let k = 0; k <= 7; k++) { const s = k / 7; pts.push(knee.clone().lerp(hip, s).add(V(0.08 * Math.sin(s * 4 + i * 2), 0, 0))); }
      limbPath(B, pts, (t, k) => { const r = r0 * lerp(0.85, 0.62, t) * jit[(k + 5) % 12] * (k === 0 ? 1.12 : 1); return [r, r]; }, 8, 0.5);
    });
    return lm;
  });
  const body = P.bone(V(0, HIP + 1, 0));
  P.part(body, (B) => {
    limbPath(B, [V(0, HIP - 0.5, 2.4), V(0, HIP + 1.2, 0.3), V(0, HIP + 1.6, -2.0), V(0, HIP + 0.8, -3.6)], (t) => { const r = 1.6 * Math.sin(Math.PI * (0.15 + 0.7 * t)); return [r * 1.2, r * 0.8, r]; }, 8, 0.3);
  });
  const tmp = V(), bend = V(0, 0, -1);
  function pose({ phase = 0 } = {}) {
    const cyc = Math.floor(phase), f = phase - cyc, bz = -TALL_STEP * phase;
    let lift = 0;
    for (const lm of limbs) {
      const w0 = lm.step / 4 + 0.025, w1 = (lm.step + 1) / 4 - 0.025, s = clamp((f - w0) / (w1 - w0));
      const e = 0.5 - 0.5 * Math.cos(Math.PI * s), h = Math.sin(Math.PI * s);
      lift = Math.max(lift, h);
      lm.cur.F.set(lm.f.x, 3.2 * Math.pow(h, 0.8), lm.f.z - TALL_STEP * (cyc + e));
      lm.cur.H.copy(lm.hip); lm.cur.H.z += bz;
    }
    for (const lm of limbs) {
      lm.cur.H.y -= 0.5 * lift;
      ik2(lm.cur.H, lm.cur.F, lm.L1, lm.L2, bend, lm.cur.K, tmp);
      P.aim(lm.up, lm.cur.H, lm.cur.K); P.aim(lm.lo, lm.cur.K, tmp);
    }
    body.p.set(0, HIP + 1 - 0.5 * lift, bz);
    body.q.setFromEuler(_eu.set(0.03 * lift, 0, 0));
    P.mesh && (P.mesh.geometry.boundingSphere.center.set(0, 17, bz));
    P.update();
  }
  pose({});
  P.finish();
  pose({});
  return { group: P.group, pose, puppet: P, get triangles() { return P.triangles; } };
}

// ================================================================== THE CLOTH
/**
 * makeCloth() -> { group, pose({ t, wind }), triangles }
 * The edge of a huge hand-built structure: lashed timber 24 to 40 m above the origin, with long banners hanging
 * from it (the lowest hem near 20 m). t in seconds drives a slow billow; wind 0..1 scales it.
 */
export function makeCloth({ seed = 53 } = {}) {
  const P = new Puppet('cloth', { tone: 0.12, center: V(0, 31, 0), radius: 22 });
  const rand = rng(seed);
  const poles = [
    [V(-17, 39, 0.4), V(15, 38.2, -0.3), 0.24], [V(-12, 31.5, 0.8), V(13, 32.2, 0.6), 0.2],
    [V(-12.5, 22, 0.6), V(-12, 42, 0.5), 0.22], [V(5.5, 25, 0.6), V(6.2, 41.5, 0.2), 0.2],
    [V(-12, 28, 0.7), V(0.5, 39.5, 0.4), 0.15], [V(13, 30, 0.8), V(4.5, 39.2, 0.3), 0.14],
    [V(-3, 31.5, 0.9), V(-4.5, 44, -0.6), 0.13], [V(11, 32, 0.6), V(14.5, 26, 1.5), 0.12],
  ];
  P.part(null, (B) => {
    for (const [a, b, r] of poles) {
      const pts = [a, a.clone().lerp(b, 0.5).add(V(0, -0.15, 0)), b];
      limbPath(B, pts, (t) => [r * lerp(1.1, 0.85, t), r * lerp(1.1, 0.85, t)], 6, 0.4, undefined, AZ);
    }
    for (const p of [V(-12.2, 38.85, 0.45), V(-12.3, 31.6, 0.75), V(6, 38.4, 0.25), V(5.8, 32, 0.6), V(0.5, 39.1, 0.4), V(-4.2, 38.9, 0.2), V(-3.1, 31.7, 0.8)]) {
      lump(B, p, 0.4, 0.45, 0.4, 0.25); // lashings
    }
  });
  // banners: [left x, width, top y, length, z]
  const defs = [[-10.5, 2.6, 38.6, 16, 0.75], [-6.2, 3.4, 38.8, 11, 0.7], [-1.0, 2.2, 31.3, 9, 1.05], [2.0, 1.4, 31.4, 5, 1.0], [7.6, 3.6, 38.3, 17, 0.6], [11.6, 1.8, 32.0, 7, 0.95]];
  const COLS = 4, ROWS = 14;
  const banners = defs.map(([x, w, y, L, z]) => ({ x, w, y, L, z, ph: rand() * TAU, g: Array.from({ length: (COLS + 1) * (ROWS + 1) }, () => V()), tat: Array.from({ length: 3 }, () => ({ c: rand(), L: 0.6 + rand() * 1.5 })) }));
  const st = { t: 0, wind: 0.5 };
  const m0 = V(), m1 = V(), tatter = [m0, m1], tatterW = [0, 0.05];
  function clothGeometry(B) {
    const { t, wind } = st;
    for (const bn of banners) {
      for (let r = 0; r <= ROWS; r++) for (let c = 0; c <= COLS; c++) {
        const s = r / ROWS, u = c / COLS;
        const bil = wind * (1.4 * Math.pow(s, 1.2) * Math.sin(0.55 * t + bn.ph - 2.2 * s) + 0.35 * s * Math.sin(1.3 * t + bn.ph * 2 + 5 * s + 2 * u));
        const side = wind * 0.6 * s * s * Math.sin(0.3 * t + bn.ph);
        const bow = 0.25 * Math.sin(Math.PI * u) * (0.3 + s); // the cloth bellies between its edges
        bn.g[r * (COLS + 1) + c].set(bn.x + u * bn.w * (1 - 0.12 * s) + side + 0.06 * bn.w * s, bn.y - s * bn.L * (1 - 0.05 * Math.abs(bil)), bn.z + bil + bow * (0.4 + wind));
      }
      for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
        const i = r * (COLS + 1) + c;
        B.quad(bn.g[i], bn.g[i + 1], bn.g[i + COLS + 2], bn.g[i + COLS + 1], 0.75);
      }
      // ragged tatters off the hem
      for (const tt of bn.tat) {
        const c0 = Math.min(COLS - 1, Math.floor(tt.c * COLS)), i = ROWS * (COLS + 1) + c0;
        m0.copy(bn.g[i]).lerp(bn.g[i + 1], 0.5);
        m1.copy(m0).add(_t1.set(wind * 0.3 * Math.sin(t * 0.9 + bn.ph), -tt.L, wind * 0.4 * Math.sin(t * 0.7 + bn.ph + 1)));
        tatterW[0] = bn.w / COLS * 0.6;
        ribbon(B, tatter, AX, tatterW, 0.7);
      }
    }
  }
  P.dyn(clothGeometry);
  P.finish();
  function pose({ t = 0, wind = 0.5 } = {}) { st.t = t; st.wind = wind; P.update(); }
  pose({});
  return { group: P.group, pose, puppet: P, get triangles() { return P.triangles; } };
}

// ================================================================== HARNESS LINEUP
let DEBUG_SHADE = false; // true: draw the lineup with normal colours to judge form (never shipped on)

/**
 * lineup(world): the harness only. One of everything on open ground around z = +400, with shots named fig-*.
 */
export function lineup(world) {
  const Z = 400, S = world.shots, scene = world.scene;
  const add = (o, x, y, z) => { o.position.set(x, y, z); scene.add(o); return o; };
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1400, 900).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xb4b4b4 }));
  ground.name = 'figures lineup ground'; ground.position.set(200, -0.002, Z + 250); scene.add(ground);
  const tb = new Builder();
  for (let i = -10; i <= 10; i++) tb.box(V(0.55, 0.003, i * 0.5), V(0.01, 0, 0), V(0, 0.003, 0), V(0, 0, 0.01), 0.3);
  const ticks = new THREE.Mesh(tb.geometry(), ink(0.3)); ticks.name = 'figures lineup ticks'; add(ticks, 0, 0, Z);

  const hp = HORSE_STRIDE / 1.35; // seconds per horse stride at the ride's walking speed
  const side = (name, target, dist, h, time, fov) => { S[name] = { position: [target[0] + dist, h, target[2]], lookAt: target, time, ...(fov ? { fov } : {}) }; };

  // the horse alone
  const horse = makeHorse({}); add(horse.group, 0, 0, Z);
  for (let k = 0; k < 4; k++) side(`fig-horse-side-${k}`, [0, 0.95, Z - 0.2], 5, 1.0, 10 + (k / 4) * hp, 40);
  for (let k = 0; k < 8; k++) side(`fig-gait-horse-${k}`, [0, 0.8, Z - 0.2], 5, 0.8, 10 + (k / 8) * hp, 32);
  S['fig-horse-front'] = { position: [1.6, 1.5, Z - 4.5], lookAt: [0, 0.9, Z - 0.5], time: 10, fov: 45 };
  S['fig-horse-back'] = { position: [-2.2, 1.9, Z + 4.2], lookAt: [0, 1.0, Z], time: 10.3, fov: 45 };
  S['fig-horse-head'] = { position: [1.6, 1.3, Z - 1.9], lookAt: [0, 1.0, Z - 1.4], time: 10.1, fov: 45 };
  S['fig-horse-dip0'] = { position: [5, 1.0, Z - 0.2], lookAt: [0, 0.95, Z - 0.2], time: 2.0, fov: 40 };

  // the robot alone
  const robot = makeRobot(); add(robot.group, 0, 0, Z + 12);
  for (let k = 0; k < 4; k++) side(`fig-robot-side-${k}`, [0, 0.95, Z + 12], 4.5, 1.1, 10 + (k / 4) * hp, 35);
  S['fig-robot-back'] = { position: [0.9, 2.3, Z + 12 + 3.2], lookAt: [0, 1.3, Z + 12], time: 10, fov: 50 };
  S['fig-robot-front'] = { position: [-0.6, 1.6, Z + 12 - 3.5], lookAt: [0, 1.1, Z + 12], time: 10, fov: 45 };
  // the head and shoulders, close: from where the rider's eye is, from straight above, and face on
  S['fig-robot-above'] = { position: [-ROBOT_OFFSET.x, 2.35, Z + 12 - ROBOT_OFFSET.z - 0.17], lookAt: [0, 1.5, Z + 12 - 0.05], time: 10, fov: 30 };
  S['fig-robot-above-b'] = { ...S['fig-robot-above'], time: 10 + hp / 2 };
  S['fig-robot-crown'] = { position: [0.001, 3.1, Z + 12 + 0.3], lookAt: [0, 1.6, Z + 12], time: 10, fov: 30 };
  S['fig-robot-face'] = { position: [0.5, 1.72, Z + 12 - 1.3], lookAt: [0, 1.66, Z + 12], time: 10, fov: 30 };
  // the head as a model sheet, on the pale ground: profile (facing left, like the sketches), front, front and rear three-quarter, straight down
  {
    const hz = Z + 12, hy = 1.72;
    S['fig-head-profile'] = { position: [-2.2, hy + 0.02, hz + 0.03], lookAt: [0, hy + 0.02, hz + 0.03], time: 10, fov: 14 };
    S['fig-head-profile-right'] = { position: [2.2, hy + 0.02, hz + 0.03], lookAt: [0, hy + 0.02, hz + 0.03], time: 10, fov: 14 };
    S['fig-head-front'] = { position: [0, hy, hz - 2.2], lookAt: [0, hy, hz], time: 10, fov: 14 };
    S['fig-head-front-34'] = { position: [-1.35, hy + 0.25, hz - 1.7], lookAt: [0, hy, hz + 0.03], time: 10, fov: 14 };
    S['fig-head-rear-34'] = { position: [1.35, hy + 0.75, hz + 1.5], lookAt: [0, hy, hz + 0.03], time: 10, fov: 14 };
    S['fig-robot-lean'] = { position: [-ROBOT_OFFSET.x, 2.25, hz - ROBOT_OFFSET.z - 0.17 - 0.45], lookAt: [0, 1.62, hz - 0.05], time: 10, fov: 30 };   // the rider leaning well forward
    S['fig-head-top'] = { position: [0.001, hy + 2.2, hz + 0.05], lookAt: [0, hy, hz + 0.04], time: 10, fov: 14 };
  }
  S['fig-robot-hand'] = { position: [1.0, 1.75, Z + 12 + 0.5], lookAt: [0.25, 1.1, Z + 12 - 0.1], time: 10, fov: 35 };

  // the party
  const pz = Z + 30;
  const partyA = makeParty(); add(partyA.group, 0, 0, pz);
  for (let k = 0; k < 4; k++) side(`fig-party-side-${k}`, [-0.4, 1.0, pz - 0.4], 7, 1.4, 10 + (k / 4) * hp, 45);
  for (let k = 0; k < 2; k++) side(`fig-party-near-${k}`, [-0.4, 1.0, pz - 0.4], -7, 1.4, 10 + (k / 2) * hp, 45); // from the robot's side
  S['fig-party-rider'] = { position: [2.3, 2.1, pz - 1.0], lookAt: [0, 1.95, pz], time: 10, fov: 45 };
  S['fig-party-rider-look'] = { position: [-2.4, 2.2, pz - 1.6], lookAt: [0, 2.0, pz - 0.1], time: 20, fov: 45 };

  // the visitor's mount, out in front of everything so nothing else is in view
  const mz = Z - 30, mx = -12;
  const mount = makeMount(); add(mount.group, mx, 0, mz);
  {
    const e = [mx, 1.2 + 1.15, mz + H.seat.z];
    S['fig-saddle'] = { position: e, lookAt: [e[0], e[1] - 0.75, e[2] - 1.6], time: 10 };
    S['fig-saddle-down'] = { position: e, lookAt: [e[0] + 0.1, e[1] - 1.3, e[2] - 1.3], time: 10.2 };
    S['fig-saddle-ahead'] = { position: e, lookAt: [e[0], e[1] - 0.2, e[2] - 3], time: 10.4 };
    // down and to the left, at the one who leads: the glance, then closer on the head, then on the hand and the lead
    for (let k = 0; k < 4; k++) S[`fig-saddle-left-${k}`] = { position: e, lookAt: [e[0] - 0.72, e[1] - 0.95, e[2] - 0.95], time: 10 + (k / 4) * hp };
    S['fig-saddle-left'] = S['fig-saddle-left-1'];
    S['fig-saddle-head'] = { position: e, lookAt: [mx + ROBOT_OFFSET.x, 1.62, mz + ROBOT_OFFSET.z], time: 10.4, fov: 30 };
    S['fig-saddle-hand'] = { position: e, lookAt: [mx + ROBOT_OFFSET.x * 0.55, 1.0, mz + ROBOT_OFFSET.z - 0.2], time: 10.4, fov: 40 };
    S['fig-saddle-wide'] = { position: e, lookAt: [e[0], e[1] - 0.1, e[2] - 3], time: 10.4, fov: 100 };
  }

  // the runner, the watcher, the hands
  const runner = makeRunner(); add(runner.group, 0, 0, Z + 48);
  const rp = RUNNER_STRIDE / 6.5;
  for (let k = 0; k < 4; k++) side(`fig-runner-side-${k}`, [0, 1.05, Z + 48], 5, 1.1, 10 + (k / 4) * rp, 35);
  for (let k = 0; k < 8; k++) side(`fig-gait-robot-${k}`, [0, 0.9, Z + 12], 4.5, 1.0, 10 + (k / 8) * hp, 35);
  for (let k = 0; k < 8; k++) side(`fig-gait-runner-${k}`, [0, 1.05, Z + 48], 5, 1.1, 10 + (k / 8) * rp, 35);
  S['fig-runner-back'] = { position: [-2.5, 1.9, Z + 48 + 3.5], lookAt: [0, 1.4, Z + 48], time: 10, fov: 45 };
  const watcher = makeWatcher(); add(watcher.group, 0, 0, Z + 62);
  S['fig-watcher-front'] = { position: [0.7, 1.6, Z + 62 - 4.5], lookAt: [0, 1.15, Z + 62], time: 10, fov: 40 };
  side('fig-watcher-side', [0, 1.1, Z + 62], 4.5, 1.3, 10, 40);
  const hands = makeHands();
  add(hands.left, -0.18, 1.2, Z + 72); add(hands.right, 0.18, 1.2, Z + 72);
  for (const h of [hands.left, hands.right]) h.rotation.set(-0.55, 0, 0); // as if held loosely forward, a little down
  S['fig-hands'] = { position: [0, 1.62, Z + 72 + 0.28], lookAt: [0, 1.2, Z + 72 - 0.05], time: 10, fov: 70 };
  S['fig-hands-out'] = { position: [0.55, 1.45, Z + 72 + 0.1], lookAt: [0.18, 1.18, Z + 72 - 0.03], time: 10, fov: 40 };

  // the tall one and the cloth, further back
  const tall = makeTall(); add(tall.group, -40, 0, Z + 130);
  for (let k = 0; k < 3; k++) S[`fig-tall-${k}`] = { position: [40, 8, Z + 130], lookAt: [-40, 15, Z + 130 - 3], time: 10 + k * 5 };
  const cloth = makeCloth(); add(cloth.group, -30, 0, Z + 200);
  S['fig-cloth'] = { position: [10, 2, Z + 200 + 70], lookAt: [-30, 30, Z + 200], time: 10 };
  S['fig-cloth-b'] = { position: [10, 2, Z + 200 + 70], lookAt: [-30, 30, Z + 200], time: 22 };

  // distant copies for silhouettes at 80 to 120 m, far from the rest
  const FX = 600;
  const farParty = makeParty(); add(farParty.group, FX, 0, Z);
  const farRunner = makeRunner(); add(farRunner.group, FX, 0, Z + 200);
  const farWatcher = makeWatcher(); add(farWatcher.group, FX, 0, Z + 400);
  S['fig-far-party'] = { position: [FX + 95, 2.3, Z + 30], lookAt: [FX, 1.3, Z - 2], time: 10 };
  S['fig-far-party-b'] = { position: [FX + 95, 2.3, Z + 30], lookAt: [FX, 1.3, Z - 2], time: 10.5 };
  S['fig-far-runner'] = { position: [FX + 100, 2.3, Z + 200 - 20], lookAt: [FX, 1.2, Z + 200], time: 10 };
  S['fig-far-watcher'] = { position: [FX + 10, 2.3, Z + 400 - 85], lookAt: [FX, 1.3, Z + 400], time: 10 };
  S['fig-far-party-tele'] = { ...S['fig-far-party'], fov: 12 };
  S['fig-far-party-near'] = { position: [FX - 55, 2.3, Z + 18], lookAt: [FX, 1.3, Z - 1], time: 10 };       // from its robot's side, at the ride's distance
  S['fig-far-party-off'] = { position: [FX + 55, 2.3, Z + 18], lookAt: [FX, 1.3, Z - 1], time: 10 };        // from the other side: the robot beyond the horse
  S['fig-far-runner-tele'] = { ...S['fig-far-runner'], fov: 10 };
  S['fig-far-watcher-tele'] = { ...S['fig-far-watcher'], fov: 10 };
  S['fig-far-tall'] = { position: [-40 + 110, 2.3, Z + 130 + 40], lookAt: [-40, 12, Z + 130], time: 10 };

  if (DEBUG_SHADE) scene.traverse((o) => { if (o.isMesh && o.name.endsWith('(drawn)')) o.material = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide }); });

  world.onUpdate((t) => {
    const ph = t / hp, breath = 0.5 + 0.5 * Math.sin(t * 1.3);
    horse.pose({ phase: ph, headDip: clamp((t - 2.5) / 4), breath });
    robot.pose({ phase: ph + 0.12, headTurn: 0, slow: 0 });
    const look = Math.sin(t * 0.4) * 1.35;
    partyA.pose({ phase: ph + 0.3, headDip: 1, riderYaw: look, riderPitch: 0.15 * Math.sin(t * 0.7), breath });
    mount.pose({ phase: ph, headDip: 1, breath });
    runner.pose({ phase: t / rp });
    watcher.pose({ breath });
    tall.pose({ phase: (t / 20) % 2 });
    cloth.pose({ t, wind: 0.6 });
    farParty.pose({ phase: ph, headDip: 1, riderYaw: look });
    farRunner.pose({ phase: t / rp });
    farWatcher.pose({ breath });
  });
}
