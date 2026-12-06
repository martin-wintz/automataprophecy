// The painted world: a second-growth forest of tall bare trunks, a canopy that is mostly light,
// a soft floor, and shafts of sun slanting down from ahead and to the right.
//
// buildForest(world) adds everything to world.scene, registers `forest-*` harness shots, and
// returns (and stores as world.forest) the things a timeline needs:
//
//   LIGHT_DIR                    unit Vector3 from the ground toward the sun (also exported by style.js)
//   trunks                       every trunk: { x, z, r (radius at chest height, m), h (height, m), near (within 60 m of a track) }
//   trunksNear(x, z, radius)     the trunks within `radius` of a point, nearest first. For standing a watcher
//                                beside a trunk, or finding the trunks a runner passes behind.
//   sightClear(x0, z0, x1, z1, pad = 0)
//                                true if no trunk stands on the straight line between two points at rider height
//                                (pad widens every trunk by that many metres). For knowing when the other party is glimpsed.
//   groundHeight(x, z)           the floor, exactly (the mesh is sampled from it). Off the ways it has real relief:
//                                mounds and hollows of a metre or so, a few shallow gullies and banks. Along the
//                                centre of either track it only rolls: within 0.6 m of the centre line it is a
//                                sum of two slow sines (about +-0.12 m, wavelengths well over 100 m, slope under
//                                1 in 150), smooth to every derivative; the verges rise 10 cm by 2.8 m out, and
//                                the relief begins 2 m out, complete by 10.5 m. Stand things on this, never on 0.
//   canopyHeight(x, z)           underside of the lower canopy (23 to 31 m). Cloth hung just under it shows against the light.
//   shafts                       the light columns: { x, z (where the centre lands), width, length }. They slant along LIGHT_DIR.
//   sunlit(x, z)                 0..1, whether the floor there is in a sun patch
//   trunkGeometry, trunkMaterial (on world.forest only) a plain trunk, 0.3 m in radius and 45 m tall with its foot at the
//                                origin, and the paint the trunks wear: for anything that must pass for a trunk
//   sightReport()                (on world.forest only) how often the other track is open to view; see the note on density below
//
// The same functions are exported from this module for import after buildForest has run.
//
// Harness-only: a shot may carry `slip: { ahead, side, up, radius, amount, swell, fade }` (metres ahead of the
// seat along track A at the shot's time, to the right, and up; or `at: [x, y, z]`) to show the rule slipping.
// Without such a shot it leaves the style uniforms alone while world.rideOwnsStyle is true, so ride.js need only set that flag.
//
// Cost: trunks, ferns and understory are InstancedMesh, cut into slabs along the ride and switched off past
// the haze; near slabs carry trunks with branch stubs, far ones plain prisms. The floor and what lies on it
// (roots, logs, stumps, rocks) are plain merged meshes in four long pieces. All the light (shafts, rays,
// blooms) is one instanced draw of additive quads standing in the world, so it is right in stereo; a quad
// too faint to matter is collapsed in the vertex shader and costs no fill.

import * as THREE from 'three';
import { HARNESS } from '../../lib/world.js';
import { rng } from '../../lib/build.js';
import { U, PALE, LIGHT_DIR, GLSL, FOG_FAR, DAPPLE_T, dapple, paintMaterial, bindStyle } from './style.js';
import { EXTENT, CORRIDOR, SPEED, DURATION, trackPoint, clearance } from './path.js';

export { LIGHT_DIR };

const SLAB = 60;               // metres of ride per slab
const NEAR_LOD = 30;           // slabs closer than this draw trunks in full
const FERN_FAR = 125;          // ferns are not drawn past this
const SAPLING_FAR = 150;       // nor the understory past this (by then it is nine tenths haze)
const FLOOR_FAR = 150;         // nor roots, logs, stumps and rocks past this
const R0 = 0.3, H0 = 45;       // the trunk the geometry is modelled as; instances scale from it
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

// ---------------------------------------------------------------- fields
const ih = (i, j, s) => { let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(s, 362437)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const sm = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
function vn(x, z, s = 0) {
  const i = Math.floor(x), j = Math.floor(z), fx = sm(x - i), fz = sm(z - j);
  return (ih(i, j, s) * (1 - fx) + ih(i + 1, j, s) * fx) * (1 - fz) + (ih(i, j + 1, s) * (1 - fx) + ih(i + 1, j + 1, s) * fx) * fz;
}

// The floor. Distances to the ways are measured across (x at the same z), which is exact and smooth; the
// ways never turn more than a dozen degrees from -Z.
const _tp = new THREE.Vector3();
const wayX = (track, z) => trackPoint(track, -z, _tp).x;
const bell = (d, w) => Math.exp(-(d * d) / (w * w));
const TRAIL_FLAT = 0.6, RELIEF_FROM = 2, RELIEF_FULL = 10.5;
// The slow roll that is all a rider feels: two long sines, nothing else, on the centre line of a way.
const roll = (x, z) => 0.07 * Math.sin(x * 0.043 + 1.2) * Math.cos(z * 0.037) + 0.05 * Math.sin(x * 0.021 - z * 0.049 + 0.5);
// Everything else, as { h, rel }: rel is the height above the roll (for shading: hollows dark, crowns light).
function relief(x, z) {
  const xa = wayX('A', z), xb = wayX('B', z), dA = x - xa, dB = x - xb, c = Math.min(Math.abs(dA), Math.abs(dB));
  let h = 0.1 * sm((c - TRAIL_FLAT) / 2.2);                       // the trodden way lies a little below its verges
  const k = sm((c - RELIEF_FROM) / (RELIEF_FULL - RELIEF_FROM));
  if (k > 0) {
    const far = 1 - 0.7 * sm((c - 38) / 30);                       // out in the haze only the broad shapes are left
    const u = x * 0.8 + z * 0.6, v = z * 0.8 - x * 0.6;
    let m = 1.5 * (vn(u / 14, v / 14, 21) - 0.5) + 1.0 * (vn(x / 6.7 + 7.7, z / 6.7, 22) - 0.5) * far + 0.16 * (vn(u / 4.3, v / 4.3, 23) - 0.5) * far * far;
    // gullies: one wandering to the right of A, one between the ways, one left of B; each comes and goes
    const g1 = dA - 16 - 5 * Math.sin(z * 0.021 + 1), p1 = sm((Math.sin(z * 0.0113 + 0.4) - 0.1) / 0.5);
    const g2 = x - (xa + xb) / 2 - 9 * Math.sin(z * 0.017 + 2), p2 = sm((Math.sin(z * 0.0091 + 2.6) + 0.1) / 0.5);
    const g3 = dB + 15 + 5 * Math.sin(z * 0.019 + 4), p3 = sm((Math.sin(z * 0.0127 + 5) - 0.15) / 0.5);
    m -= p1 * (0.8 * bell(g1, 2.3) - 0.22 * bell(g1 - 4.5, 2.6)) + p2 * (0.9 * bell(g2, 2.6) - 0.2 * bell(g2 + 5, 3)) + p3 * (0.8 * bell(g3, 2.3) - 0.22 * bell(g3 + 4.5, 2.6));
    // banks: the ground steps up, away from the ways, on either outer side
    m += 0.55 * sm((dA - 25 - 7 * Math.sin(z * 0.013 + 3)) / 6) * sm((Math.sin(z * 0.0083 + 1.7) + 0.2) / 0.6)
       + 0.6 * sm((-dB - 24 - 7 * Math.sin(z * 0.015)) / 6) * sm((Math.sin(z * 0.0071 + 4.1) + 0.2) / 0.6);
    if (m > 0) m = 0.85 * Math.tanh(m / 0.85);                     // crowns stay low enough to see over; hollows may run deep
    h += k * m;
  }
  return h;
}
export function groundHeight(x, z) { return roll(x, z) + relief(x, z); }
export const canopyHeight = (x, z) => 23 + 6 * vn(x / 34, z / 34, 3) + 2 * vn(x / 13, z / 13, 4);
const upperHeight = (x, z) => 37 + 7 * vn(x / 31, z / 31, 5);
export const sunlit = (x, z) => sm((dapple(x, z) - (DAPPLE_T - 0.035)) / 0.08);

const state = { trunks: [], grid: new Map(), shafts: [] };
const CELL = 16, key = (i, j) => i * 4096 + j;
export const trunks = state.trunks;
export const shafts = state.shafts;
export function trunksNear(x, z, radius) {
  const out = [];
  for (let i = Math.floor((x - radius) / CELL); i <= Math.floor((x + radius) / CELL); i++)
    for (let j = Math.floor((z - radius) / CELL); j <= Math.floor((z + radius) / CELL); j++)
      for (const t of state.grid.get(key(i, j)) || []) { const d = Math.hypot(t.x - x, t.z - z); if (d <= radius) out.push([d, t]); }
  return out.sort((a, b) => a[0] - b[0]).map((e) => e[1]);
}
export function sightClear(x0, z0, x1, z1, pad = 0) {
  const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz || 1e-9;
  for (let i = Math.floor((Math.min(x0, x1) - 2) / CELL); i <= Math.floor((Math.max(x0, x1) + 2) / CELL); i++)
    for (let j = Math.floor((Math.min(z0, z1) - 2) / CELL); j <= Math.floor((Math.max(z0, z1) + 2) / CELL); j++)
      for (const t of state.grid.get(key(i, j)) || []) {
        const u = Math.min(1, Math.max(0, ((t.x - x0) * dx + (t.z - z0) * dz) / L2));
        if (Math.hypot(x0 + dx * u - t.x, z0 + dz * u - t.z) < t.r + pad) return false;
      }
  return true;
}

// ---------------------------------------------------------------- geometry
// Smooth-sided tubes and spikes, modelled as a trunk R0 thick and H0 tall.
class Tubes {
  constructor() { this.pos = []; this.nor = []; this.tint = []; this.idx = []; }
  // rings: [{ c: Vector3, r, n = 0 (how far the normal leans along the axis, -1..1: for caps and crowns),
  //           dy(i) (optional: each vertex pushed this far along the axis, for a ragged edge) }], around `axis`.
  // wob(k, i), if given, multiplies the radius of vertex i of ring k: nothing in a forest is round.
  tube(rings, sides, tint, axis = V3(0, 1, 0), wob = null) {
    const u = V3(0, 0, 0), v = V3(0, 0, 0);
    if (Math.abs(axis.y) < 0.99) u.set(0, 1, 0).cross(axis).normalize(); else u.set(1, 0, 0);
    v.crossVectors(axis, u).normalize();
    const start = this.pos.length / 3;
    rings.forEach((ring, k) => {
      const na = ring.n || 0, nr = Math.sqrt(1 - na * na);
      for (let i = 0; i <= sides; i++) {
        const a = (i / sides) * Math.PI * 2, cs = Math.cos(a), sn = Math.sin(a), ii = i % sides;
        const r = ring.r * (wob ? wob(k, ii) : 1), d = ring.dy ? ring.dy(ii) : 0;
        this.pos.push(ring.c.x + (u.x * cs + v.x * sn) * r + axis.x * d, ring.c.y + (u.y * cs + v.y * sn) * r + axis.y * d, ring.c.z + (u.z * cs + v.z * sn) * r + axis.z * d);
        this.nor.push((u.x * cs + v.x * sn) * nr + axis.x * na, (u.y * cs + v.y * sn) * nr + axis.y * na, (u.z * cs + v.z * sn) * nr + axis.z * na);
        this.tint.push(typeof tint === 'function' ? tint(k, ii) : tint);
      }
    });
    for (let k = 0; k < rings.length - 1; k++) for (let i = 0; i < sides; i++) {
      const a = start + k * (sides + 1) + i, b = a + 1, c = a + sides + 1, d = c + 1;
      // wound so the outside is the front (it used to be the inside, which lit every trunk from the wrong side)
      if (rings[k + 1].r < 1e-5) this.idx.push(a, b, c); else if (rings[k].r < 1e-5) this.idx.push(b, d, c); else this.idx.push(a, b, c, b, d, c);
    }
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(this.tint, 1));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

function trunkGeometry(level) {
  const T = new Tubes(), rand = rng(77);
  if (level === 2) {
    T.tube([{ c: V3(0, -0.4, 0), r: R0 * 1.15 }, { c: V3(-0.2, H0, 0.12), r: R0 * 0.3 }], 4, 0.5);
    return T.geometry();
  }
  if (level === 1) {
    T.tube([{ c: V3(0, -0.4, 0), r: R0 * 1.45 }, { c: V3(0, 1.7, 0), r: R0 }, { c: V3(-0.2, H0, 0.12), r: R0 * 0.3 }], 5, 0.5);
    return T.geometry();
  }
  T.tube([
    { c: V3(0, -0.4, 0), r: R0 * 1.7 }, { c: V3(0, 0.45, 0), r: R0 * 1.22 }, { c: V3(0, 1.7, 0), r: R0 },
    { c: V3(0.1, 15, 0.04), r: R0 * 0.86 }, { c: V3(-0.2, H0, 0.12), r: R0 * 0.3 },
  ], 6, (k) => [0.36, 0.42, 0.5, 0.52, 0.5][k]);
  // dead branch stubs low down, a few live limbs reaching up toward the canopy
  for (const y of [5.2, 9.4, 14.6]) {
    const a = rand() * Math.PI * 2, len = 0.4 + rand() * 0.6, dir = V3(Math.cos(a), -0.25 + rand() * 0.3, Math.sin(a)).normalize();
    const base = V3(Math.cos(a) * R0 * 0.8, y, Math.sin(a) * R0 * 0.8);
    T.tube([{ c: base, r: 0.07 }, { c: base.clone().addScaledVector(dir, len), r: 0 }], 3, 0.4, dir);
  }
  for (const y of [18.5, 22.5]) {
    const a = rand() * Math.PI * 2, out = 2.6 + rand() * 2, up = 2.4 + rand() * 2, dir = V3(Math.cos(a) * out, up, Math.sin(a) * out);
    const len = dir.length(); dir.normalize();
    const base = V3(Math.cos(a) * R0 * 0.6, y, Math.sin(a) * R0 * 0.6), mid = base.clone().addScaledVector(dir, len * 0.5).add(V3(0, -0.5, 0));
    T.tube([{ c: base, r: 0.13 }, { c: mid, r: 0.07 }, { c: base.clone().addScaledVector(dir, len).add(V3(0, 0.6, 0)), r: 0.012 }], 3, 0.45, dir);
  }
  return T.geometry();
}

// Leaves are loose triangles with soft made-up normals, so a plant shades as one mass and not as facets.
class Leaves {
  constructor() { this.pos = []; this.nor = []; this.tint = []; }
  tri(a, b, c, n, tint) { for (const p of [a, b, c]) { this.pos.push(p.x, p.y, p.z); this.nor.push(n.x, n.y, n.z); this.tint.push(tint); } }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(this.tint, 1));
    g.computeBoundingSphere();
    return g;
  }
}

// A sword fern, a metre and a half across: thin arching blades from one point, each a single stroke.
function fernGeometry() {
  const B = new Leaves(), rand = rng(31);
  const n = 20;
  for (let i = 0; i < n; i++) {
    const inner = i % 3 === 0;
    const a = (i / n) * Math.PI * 2 + rand() * 0.6, len = (inner ? 0.3 : 0.6) + rand() * 0.45, rise = (inner ? 0.75 : 0.42) + rand() * 0.3;
    const d = V3(Math.cos(a), 0, Math.sin(a)), s = V3(-d.z, 0, d.x), w = 0.05 + rand() * 0.035, tint = 0.42 + rand() * 0.16 + (inner ? 0.1 : 0);
    const foot = d.clone().multiplyScalar(0.06), tip = d.clone().multiplyScalar(len).setY(rise), nrm = V3(d.x * 0.4, 1, d.z * 0.4).normalize();
    B.tri(foot.clone().addScaledVector(s, w), foot.clone().addScaledVector(s, -w), tip, nrm, tint);
  }
  return B.geometry();
}

// A young tree five metres tall: a bent stem and a loose cloud of small leaves above head height.
// Scaled small it is a shrub, scaled large an understory maple.
function saplingGeometry() {
  const B = new Leaves(), rand = rng(12);
  const stem = [V3(0, -0.2, 0), V3(0.12, 1.6, 0.05), V3(0.42, 3.3, 0.16), V3(0.95, 4.8, 0.3)];
  const knots = [V3(0.95, 4.8, 0.3), V3(-0.8, 4.0, 0.6), V3(0.5, 3.7, -1.0), V3(1.7, 4.1, 0.5), V3(0.1, 5.1, -0.4), V3(-0.3, 3.4, -0.5)];
  const twig = (a, b, w) => {
    const side = V3(b.z - a.z, 0, a.x - b.x).normalize().multiplyScalar(w), side2 = V3(-side.z, 0, side.x);
    B.tri(a.clone().add(side), a.clone().sub(side), b, V3(side2.x, 0.3, side2.z).normalize(), 0.22);
    B.tri(a.clone().add(side2), a.clone().sub(side2), b, V3(side.x, 0.3, side.z).normalize(), 0.22);
  };
  for (let i = 0; i < 3; i++) twig(stem[i], stem[i + 1].clone().lerp(stem[Math.min(3, i + 2)], 0.25), 0.045 - i * 0.01);
  for (const k of knots.slice(1)) twig(V3(0.3 + (k.x - 0.3) * 0.1, 2.9, 0.1), k, 0.018);
  for (let i = 0; i < 32; i++) {
    const k = knots[i % knots.length];
    const c = V3(k.x + (rand() - 0.5) * 1.5, k.y + (rand() - 0.5) * 1.0, k.z + (rand() - 0.5) * 1.5);
    const a = rand() * Math.PI * 2, sz = 0.13 + rand() * 0.14;
    const u = V3(Math.cos(a), (rand() - 0.5) * 0.9, Math.sin(a)).normalize().multiplyScalar(sz), v = V3(-Math.sin(a), (rand() - 0.5) * 0.7, Math.cos(a)).normalize().multiplyScalar(sz * 0.55);
    const nrm = V3((rand() - 0.5) * 0.9, 1, (rand() - 0.5) * 0.9).normalize();
    B.tri(c.clone().sub(u), c.clone().add(v), c.clone().add(u).addScaledVector(v, -0.6), nrm, 0.5 + rand() * 0.5);
  }
  return B.geometry();
}

// ---------------------------------------------------------------- shaders that are the forest's own
const GROUND_VERT = /* glsl */`
attribute vec2 aTrail;
attribute vec3 aNrm;
attribute float aRel;
varying vec3 vW; varying vec2 vTrail; varying vec3 vN; varying float vRel;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.);
  vW = w.xyz; vTrail = aTrail; vN = aNrm; vRel = aRel;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const GROUND_FRAG = /* glsl */`
varying vec3 vW; varying vec2 vTrail; varying vec3 vN; varying float vRel;
${GLSL.common}
void main(){
  vec3 toCam = cameraPosition - vW;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec2 q = vW.xz;
  float mott = texture2D(uBrush, q * .021).r;
  float mott2 = texture2D(uBrush, q * .087 + .4).r;
  vec2 sq = vec2(dot(q, vec2(.86, .5)), dot(q, vec2(-.5, .86)));
  vec4 st = texture2D(uBrush, sq * vec2(.09, .31));
  float dab = texture2D(uBrush, q * .17).b;

  // the lie of the land: slopes that face the sun are lighter, hollows are dark and full of growth
  float hollow = 1. - smoothstep(-.55, .45, vRel);
  float slope = clamp(1. + 4.6 * (dot(normalize(vN), uSun) - uSun.y), .35, 2.1);
  float v = .2 * (.42 + .72 * mott + .5 * mott2) * (.8 + .4 * st.g);
  v *= slope * (1.3 - .72 * hollow);
  v *= 1. - (.4 + .25 * hollow) * smoothstep(.15 - .1 * hollow, .7, dab);     // low growth, as darker dabs
  v += (st.a - .5) * .07;
  // the two trodden ways, barely there
  float way = 1. - smoothstep(.35, 1.5, min(abs(vTrail.x), abs(vTrail.y)));
  v = mix(v, .25 * (.82 + .36 * st.g), way * .55);
  v *= .5 + .5 * nearDark(dist);
  vec2 g = vW.xz - uSun.xz * (vW.y / uSun.y);
  float col = texture2D(uBrush, g * ${(1 / 110).toFixed(8)}).r;
  float sun = smoothstep(DAPPLE_T - .035, DAPPLE_T + .045, col) * smoothstep(.2, .55, mott2 + .3 * st.g);   // broken by leaf shadow
  float pool = smoothstep(DAPPLE_T - .16, DAPPLE_T + .02, col);                                          // light spilt round it
  v += pool * pool * .05 * (1. + uSwell);
  // and flecks: small coins of sun scattered round every patch, where single leaves let it through
  float fleck = smoothstep(.8, .86, texture2D(uBrush, g * .043 + .27).r) * pool;
  v = mix(v, v * 2.3 + .46, max(sun, fleck * .8) * (1. + .6 * uSwell));

  float fogScale = 1.;
  if (uSlip > 0.) {
    float s = slipMask(vW);
    float line = mix(.86, .12, hatch(sq * vec2(.035, .11)));
    line = mix(line, .93, sun);
    v = mix(v, line, s);
    fogScale = mix(1., .5, s);
  }
  v = mix(v, haze(-V), fogAmt(dist * fogScale * fogDir(V) * fogBank(vW)));
  gl_FragColor = finish(v, gl_FragCoord.xy);
}`;

const CANOPY_VERT = /* glsl */`
varying vec3 vW;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
// Two sheets. The lower one has real holes; the upper one is a painted ceiling of leaf and sky.
// Holes open wherever a column of sun comes down, so shafts, floor patches and gaps agree.
const CANOPY_FRAG = /* glsl */`
varying vec3 vW;
uniform float uUpper;
${GLSL.common}
void main(){
  vec3 toCam = cameraPosition - vW;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec2 q = vW.xz + uUpper * 37.3;
  // leaf masses are dabs at two sizes, pushed about by two soft fields so they gather and thin
  float big = texture2D(uBrush, q * .0105).r;
  float r2 = texture2D(uBrush, q * .039 + .3).r;
  float dabA = texture2D(uBrush, q * .017 + .2).b;
  float dabB = texture2D(uBrush, q * .061 + .6).b;
  float mass = dabA * .5 + dabB * .38 + (r2 - .5) * .3 + (big - .5) * .35;
  vec2 g = vW.xz - uSun.xz * (vW.y / uSun.y);
  float col = texture2D(uBrush, g * ${(1 / 110).toFixed(8)}).r;
  float d = max(mix(.27, .25, uUpper) - mass, (col - DAPPLE_T + .03) * 2.2);   // > 0 is open sky
  float edge = smoothstep(-.2, 0., d);
  float back = max(dot(-V, uSun), 0.);
  // leaf: dark in the thick of it, thin and lit toward every gap, brighter the nearer the sun you look
  float leaf = mix(mix(.07, .22, uUpper), mix(.4, .68, uUpper), edge * edge * edge) * (.55 + .9 * r2) + .42 * back * back * back;
  // the bloom where the sun breaks through: leaf near a column of light is burnt out by it
  float bloom = smoothstep(DAPPLE_T - .19, DAPPLE_T - .03, col);
  leaf = mix(leaf, 1.05, bloom * bloom);
  float open = clamp(.5 + d / max(fwidth(d), 1e-5), 0., 1.);
  float fog = fogAmt(dist * fogDir(V));
  float alpha = 1.;
  float v;
  if (uUpper > .5) {
    v = mix(leaf, haze(-V), fog);
    v = mix(v, mix(1.05, haze(-V), fog * .6), open);
  } else {
    alpha = 1. - open;
    if (alpha < .04) discard;
    v = leaf;
    float fogScale = 1.;
    if (uSlip > 0.) {
      float s = slipMask(vW);
      v = mix(v, mix(.88, .1, hatch(q * vec2(.05, .13))), s);
      fog *= mix(1., .5, s);
    }
    v = mix(v, haze(-V), fog);
  }
  gl_FragColor = finish(v, gl_FragCoord.xy);
  gl_FragColor.a = alpha;
}`;

const SKY_FRAG = /* glsl */`
varying vec3 vW;
${GLSL.common}
void main(){
  gl_FragColor = finish(haze(normalize(vW - cameraPosition)), gl_FragCoord.xy);
}`;

// All the light in one draw: slanting shafts and thin rays (kind 0, turned about their own axis to face the
// eye, as a column of lit air would look) and blooms (kind 1, soft discs where the sun breaks through).
// Lit air scatters forward, so everything here is brighter when you look into the sun and dim with it behind you.
const LIGHT_VERT = /* glsl */`
// The instance "matrix" is not a transform here, just sixteen numbers per shaft:
//   column 0: where it stands (shafts: where the centre lands), kind;  column 1: width, length, strength, seed
uniform vec3 uSun; uniform float uTime;
varying vec2 vUv; varying float vI; varying float vKind; varying float vSeed; varying vec3 vDim;
void main(){
  vec4 aA = instanceMatrix[0], aB = instanceMatrix[1];
  vec3 base = aA.xyz; float w = aB.x, len = aB.y;
  float I = aB.z;
  vec3 P, mid;
  if (aA.w < .5) {
    mid = base + uSun * len * .5;
    vec3 side = normalize(cross(uSun, cameraPosition - mid));
    P = base + uSun * (len * position.y) + side * (w * position.x);
    vec3 rel = cameraPosition - base;
    float dAxis = length(rel - uSun * clamp(dot(rel, uSun), 0., len));
    I *= smoothstep(.3 * w, 1.5 * w, dAxis);            // fades as you ride into it
    mid = base + uSun * min(len * .5, 9.);               // judged where it passes at about head height and above
  } else {
    mid = base;
    vec3 fwd = normalize(cameraPosition - base);
    vec3 right = normalize(cross(vec3(.2, 0., .98), fwd));
    P = base + (right * position.x + cross(fwd, right) * (position.y - .5)) * w;
  }
  vec3 to = mid - cameraPosition;
  float dist = length(to);
  float into = dot(normalize(to.xz + 1e-4), normalize(uSun.xz));
  I *= .6 + .42 * into + .26 * max(into, 0.) * into;    // .6 across, 1.28 into the sun, .18 away from it
  I *= 1. - .78 * smoothstep(35., ${FOG_FAR.toFixed(1)}, dist);
  I *= .92 + .08 * sin(uTime * .37 + aB.w * 40.);
  vUv = vec2(position.x, position.y); vI = I; vKind = aA.w; vSeed = aB.w;
  vDim = vec3(w, len, 1. - smoothstep(5., 26., dist));  // size in metres, and how near (for the motes)
  gl_Position = I < .012 ? vec4(2., 2., 2., 1.) : projectionMatrix * viewMatrix * vec4(P, 1.);
}`;
const LIGHT_FRAG = /* glsl */`
varying vec2 vUv; varying float vI; varying float vKind; varying float vSeed; varying vec3 vDim;
${GLSL.common}
void main(){
  float I;
  if (vKind < .5) {
    float a = clamp(1. - abs(vUv.x) * 2., 0., 1.); a = a * a * (3. - 2. * a);
    // rays within the shaft: two sets of streaks, one drifting slowly across the other as the leaves above move
    float s = texture2D(uBrush, vec2(vUv.y * .2 + vSeed, vUv.x * .4 + vSeed * 7.)).g;
    float s2 = texture2D(uBrush, vec2(vUv.y * .13 - vSeed * 3., vUv.x * .23 + vSeed * 11. + uTime * .0028)).g;
    float ends = smoothstep(0., .07, vUv.y) * smoothstep(1., .5, vUv.y);
    I = a * (.14 + .95 * s * s * (.4 + 1.2 * s2)) * ends;
    if (vDim.z > 0.) {
      // motes: dust and midges adrift in the lit air, seen only in the nearest shafts
      vec2 m = vec2(vUv.x * vDim.x, vUv.y * vDim.y);
      float t = uTime * .011;
      float m1 = texture2D(uBrush, m * .23 + vec2(vSeed * 5. + t * .6, t)).b;
      float m2 = texture2D(uBrush, m * .31 + vec2(-t * .8, vSeed * 3. + t * .35)).b;
      I += a * ends * vDim.z * .5 * smoothstep(.5, .8, m1 * m2);
    }
  } else {
    float r = length(vec2(vUv.x, vUv.y - .5)) * 2.;
    float k = max(1. - r, 0.);
    I = exp(-r * r * 6.) + .35 * k * k;
    I *= step(r, 1.);
  }
  I *= vI * (1. + uSwell) * (1. - uFade);
  I += (hash21(gl_FragCoord.xy + fract(uTime) * 37.) - .5) * (1.2 / 255.) * step(.004, I);
  gl_FragColor = vec4(vec3(max(I, 0.)), 1.);
}`;

// ---------------------------------------------------------------- build
export function buildForest(world) {
  const { scene } = world;
  bindStyle(world);
  scene.background = PALE.clone();
  const rand = rng(20240);
  const xA = (z) => trackPoint('A', -z).x, xB = (z) => trackPoint('B', -z).x;
  const shader = (vertexShader, fragmentShader, uniforms = {}, extra = {}) =>
    new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: { ...U, ...uniforms }, ...extra });

  // ---- sky: the haze itself, in every direction
  const sky = new THREE.Mesh(new THREE.IcosahedronGeometry(700, 2), shader(CANOPY_VERT, SKY_FRAG, {}, { side: THREE.BackSide, depthWrite: false }));
  sky.name = 'sky'; sky.renderOrder = 4; sky.frustumCulled = false;   // drawn last of the solid things: almost all of it is already hidden
  scene.add(sky);

  // ---- sheets: the floor and the two canopies
  const W = EXTENT.xMax - EXTENT.xMin, D = EXTENT.zMax - EXTENT.zMin;
  function sheet(step, height, withTrail) {
    const nx = Math.ceil(W / step), nz = Math.ceil(D / step);
    const pos = [], trail = [], idx = [];
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const x = EXTENT.xMin + (i / nx) * W, z = EXTENT.zMin + (j / nz) * D;
      pos.push(x, height(x, z), z);
      if (withTrail) trail.push(x - xA(z), x - xB(z));
    }
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    if (withTrail) g.setAttribute('aTrail', new THREE.Float32BufferAttribute(trail, 2));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }
  // The floor is finer than the canopies and not a plain grid: its columns follow the two ways, close-set on
  // and between them (the trail and the relief are seen from two metres up) and widening out into the haze.
  // Four pieces along the ride, so what is behind the head or past the haze is not drawn.
  const NPIECE = 4, PIECE = D / NPIECE;
  const pieceOf = (z) => Math.min(NPIECE - 1, Math.max(0, Math.floor((EXTENT.zMax - z) / PIECE)));
  const pieceBox = (i, y0, y1) => new THREE.Box3(V3(EXTENT.xMin - 80, y0, EXTENT.zMax - (i + 1) * PIECE - 4), V3(EXTENT.xMax + 80, y1, EXTENT.zMax - i * PIECE + 4));
  const groundMat = shader(GROUND_VERT, GROUND_FRAG);
  const groundPieces = [];
  {
    const offs = []; { let o = 0, st = 0.75; while (o < 235) { o += st; offs.push(o); st *= o < 34 ? 1.06 : 1.2; } }
    const BETWEEN = 38, ROWS = 66, STEP = PIECE / ROWS, nx = offs.length * 2 + BETWEEN + 1, e = 0.6;
    for (let pc = 0; pc < NPIECE; pc++) {
      const pos = [], trail = [], nrm = [], rel = [], idx = [];
      for (let j = 0; j <= ROWS; j++) {
        const z = EXTENT.zMax - pc * PIECE - j * STEP, xa = xA(z), xb = xB(z);
        for (let i = 0; i < nx; i++) {
          let x;
          if (i < offs.length) x = xb - offs[offs.length - 1 - i];
          else if (i > offs.length + BETWEEN) x = xa + offs[i - offs.length - BETWEEN - 1];
          else { const t = (i - offs.length) / BETWEEN; x = xb + (xa - xb) * (t - 0.45 * Math.sin(2 * Math.PI * t) / (2 * Math.PI)); }
          const r = relief(x, z), h = roll(x, z) + r;
          pos.push(x, h, z); trail.push(x - xa, x - xb); rel.push(r);
          const gx = (groundHeight(x + e, z) - groundHeight(x - e, z)) / (2 * e), gz = (groundHeight(x, z + e) - groundHeight(x, z - e)) / (2 * e), gl = Math.hypot(gx, 1, gz);
          nrm.push(-gx / gl, 1 / gl, -gz / gl);
        }
      }
      // rows run toward -Z here, so the winding is the other way round from sheet()
      for (let j = 0; j < ROWS; j++) for (let i = 0; i < nx - 1; i++) {
        const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('aTrail', new THREE.Float32BufferAttribute(trail, 2));
      g.setAttribute('aNrm', new THREE.Float32BufferAttribute(nrm, 3));
      g.setAttribute('aRel', new THREE.Float32BufferAttribute(rel, 1));
      g.setIndex(idx);
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, groundMat);
      m.name = `ground ${pc}`; m.renderOrder = 1; m.frustumCulled = false;
      m.userData.box = pieceBox(pc, -3, 3);
      scene.add(m); groundPieces.push(m);
    }
  }
  const canopyLow = new THREE.Mesh(sheet(8, canopyHeight, false), shader(CANOPY_VERT, CANOPY_FRAG, { uUpper: { value: 0 } }, { side: THREE.DoubleSide, alphaToCoverage: true }));
  canopyLow.name = 'canopy (lower)'; canopyLow.renderOrder = 2;
  const canopyHigh = new THREE.Mesh(sheet(12, upperHeight, false), shader(CANOPY_VERT, CANOPY_FRAG, { uUpper: { value: 1 } }, { side: THREE.DoubleSide }));
  canopyHigh.name = 'canopy (upper)'; canopyHigh.renderOrder = 3;
  scene.add(canopyLow, canopyHigh);

  // ---- trunks
  const nSlab = Math.ceil(D / SLAB);
  const slabOf = (z) => Math.min(nSlab - 1, Math.max(0, Math.floor((EXTENT.zMax - z) / SLAB)));
  const slabs = Array.from({ length: nSlab }, (_, i) => ({ near: [], far: [], ferns: [], saplings: [], z0: EXTENT.zMax - i * SLAB, z1: EXTENT.zMax - (i + 1) * SLAB }));
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), S = V3(1, 1, 1), P = V3(0, 0, 0);
  // Density. One trunk to a 4 m cell, thinned by a slow field into stands and openings, in three girths.
  // This is what decides how much of the other party is seen: measured by sightReport(), a rider on track A
  // has a clear line to the point keeping pace on track B about three tenths of the time, and almost never a
  // gap a metre wide. Glimpses, then. Change SPACING or the girths and measure again.
  const SPACING = 4.0;
  for (let gz = 0; gz < D / SPACING; gz++) for (let gx = 0; gx < W / SPACING; gx++) {
    const x = EXTENT.xMin + (gx + 0.12 + 0.76 * rand()) * SPACING, z = EXTENT.zMin + (gz + 0.12 + 0.76 * rand()) * SPACING;
    const pick = rand(), size = rand(), a = rand(), b = rand(), c = rand(), hh = rand();
    const stand = 0.5 + 0.7 * vn(x / 38, z / 38, 1);              // stands and thin places
    const c0 = clearance(x, z);
    const thin = c0 > 105 ? 0.55 : 1;                              // out in the haze, fewer and fatter
    if (pick > stand * thin) continue;
    let r = size < 0.24 ? 0.07 + 0.07 * a : size < 0.86 ? 0.17 + 0.2 * a : 0.4 + 0.42 * a * a;
    if (c0 > 105) r *= 1.35;
    if (c0 < CORRIDOR + r * 1.8 + 0.25) continue;                  // off the ways, root flare and lean included
    if (dapple(x, z) > DAPPLE_T - 0.02) continue;                  // sun reaches the floor here: a gap
    const h = 36 + 16 * hh + r * 9;
    const t = { x, z, r, h, near: c0 < 60 };
    state.trunks.push(t);
    const k = key(Math.floor(x / CELL), Math.floor(z / CELL));
    if (!state.grid.has(k)) state.grid.set(k, []);
    state.grid.get(k).push(t);
    E.set((b - 0.5) * 0.07, c * Math.PI * 2, (a - 0.5) * 0.07, 'YXZ'); Q.setFromEuler(E);
    M.compose(P.set(x, groundHeight(x, z), z), Q, S.set(r / R0, h / H0, r / R0));
    slabs[slabOf(z)][t.near ? 'near' : 'far'].push(M.clone());
  }

  const geoNear = trunkGeometry(0), geoMid = trunkGeometry(1), geoFar = trunkGeometry(2);
  const trunkMat = paintMaterial({ tone: 0.098, brush: 1.3, ao: 0.4, instVar: 0.55 });
  const leafMat = paintMaterial({ tone: 0.25, side: THREE.DoubleSide, brush: 0.5, brushScale: 1.5, ao: 0.2, instVar: 0.5, sun: 0.9, wrap: 0, soft: true });
  const instanced = (geo, mat, mats, name) => {
    const m = new THREE.InstancedMesh(geo, mat, Math.max(1, mats.length));
    mats.forEach((mm, i) => m.setMatrixAt(i, mm));
    m.count = mats.length; m.instanceMatrix.needsUpdate = true;
    m.name = name; m.frustumCulled = false; m.visible = mats.length > 0;
    m.userData.any = mats.length > 0;
    scene.add(m);
    return m;
  };

  // ---- the floor's growth: ferns, shrubs, young trees
  const fernGeo = fernGeometry(), saplingGeo = saplingGeometry();
  for (const s of slabs) {
    let lo = Infinity, hi = -Infinity;
    for (let z = s.z1; z <= s.z0; z += 10) { lo = Math.min(lo, xB(z)); hi = Math.max(hi, xA(z)); }
    lo -= 62; hi += 62;
    const area = (hi - lo) * SLAB;
    // ferns come in drifts, thick in the damp hollows and along the gullies, with bare floor between
    for (let n = Math.floor(area * 0.17); n > 0; n--) {
      const x = lo + rand() * (hi - lo), z = s.z1 + rand() * SLAB, keep = rand(), sc = rand(), yaw = rand();
      const c0 = clearance(x, z);
      if (c0 < 1.5) continue;
      const drift = sm((vn(x / 10, z / 10, 7) - 0.47) / 0.2), damp = sm((-relief(x, z) - 0.1) / 0.45);
      const patch = Math.min(1, 0.025 + 0.75 * drift * drift + 0.5 * damp);
      if (keep > patch * (c0 < 30 ? 1 : Math.max(0, 1 - (c0 - 30) / 30))) continue;
      const k = (0.55 + 0.8 * sc) * (c0 < 2.6 ? 0.7 : 1);
      E.set(0, yaw * Math.PI * 2, 0); Q.setFromEuler(E);
      s.ferns.push(M.compose(P.set(x, groundHeight(x, z) - 0.03, z), Q, S.set(k, k * (0.8 + 0.5 * keep / Math.max(patch, 0.01)), k)).clone());
    }
    for (let n = Math.floor(area * 0.011); n > 0; n--) {
      const x = lo + rand() * (hi - lo), z = s.z1 + rand() * SLAB, kind = rand(), sc = rand(), yaw = rand(), lean = rand();
      const c0 = clearance(x, z);
      // shrubs stay under the horse's belly, young trees carry their leaf above a rider's head: sight lines stay with the trunks
      const k = kind < 0.5 ? 0.2 + 0.12 * sc : kind < 0.8 ? 0.85 + 0.4 * sc : 1.5 + 0.6 * sc;
      if (c0 < (kind < 0.5 ? 1.9 : kind < 0.8 ? 4.6 : 7.5)) continue;
      E.set((lean - 0.5) * 0.25, yaw * Math.PI * 2, 0, 'YXZ'); Q.setFromEuler(E);
      s.saplings.push(M.compose(P.set(x, groundHeight(x, z), z), Q, S.set(k, k * (0.9 + 0.3 * lean), k)).clone());
    }
  }
  slabs.forEach((s, i) => {
    s.box = new THREE.Box3(V3(EXTENT.xMin - 8, -2, s.z1 - 8), V3(EXTENT.xMax + 8, 62, s.z0 + 8));
    s.nearMesh = instanced(geoMid, trunkMat, s.near, `trunks ${i}`);
    s.farMesh = instanced(geoFar, trunkMat, s.far, `far trunks ${i}`);
    s.fernMesh = instanced(fernGeo, leafMat, s.ferns, `ferns ${i}`);
    s.saplingMesh = instanced(saplingGeo, leafMat, s.saplings, `understory ${i}`);
  });

  // ---- on the floor: root flares at the feet of the trunks beside the ways, fallen logs and nurse logs,
  //      stumps, rocks. All one paint, merged into the same four pieces as the floor. Nothing here comes
  //      inside CORRIDOR of a way, and nothing stands more than 0.9 m above the ground it lies on.
  const floorPieces = [];
  {
    const fr = rng(5150), wood = Array.from({ length: NPIECE }, () => new Tubes());
    const ROOT_FAR = 12.5;
    // A buttress root: deep where it leaves the trunk, dropping fast, then running out along the ground.
    const roots = (T, x, z, r, gy, n, sides, tint, rise = 9) => {
      const a0 = fr() * 6.283;
      for (let i = 0; i < n; i++) {
        const a = a0 + ((i + (fr() - 0.5) * 0.6) / n) * 6.283, bend = (fr() - 0.5) * 0.8, hgt = fr(), dx = Math.cos(a), dz = Math.sin(a);
        let len = Math.min(2.1, r * (1.3 + 1.8 * fr()) + 0.3);
        while (len > 0.25 && clearance(x + dx * (r + len), z + dz * (r + len)) < CORRIDOR + 0.35) len *= 0.7;
        if (len <= 0.25) continue;
        const at = (d, side) => [x + dx * d - dz * side, z + dz * d + dx * side];
        const p1 = at(r * 1.2, 0), p2 = at(r + len * 0.55, bend * len * 0.25), p3 = at(r + len, bend * len * 0.7);
        T.tube([
          { c: V3(x + dx * r * 0.35, gy + Math.min(rise, r * (1.5 + 1.3 * hgt) + 0.1), z + dz * r * 0.35), r: r * 0.6, n: 0.55 },
          { c: V3(p1[0], gy + Math.min(rise * 0.6, r * 0.5), p1[1]), r: r * 0.52, n: 0.5 },
          { c: V3(p2[0], groundHeight(p2[0], p2[1]) + r * 0.02, p2[1]), r: r * 0.34, n: 0.45 },
          { c: V3(p3[0], groundHeight(p3[0], p3[1]) - 0.3, p3[1]), r: r * 0.12, n: 0.45 },
        ], sides, (k) => tint + k * 0.03, V3(dx, 0, dz));
      }
    };
    for (const t of state.trunks) {
      if (t.r < 0.2) continue;
      const c0 = clearance(t.x, t.z);
      if (c0 > ROOT_FAR) continue;
      roots(wood[pieceOf(t.z)], t.x, t.z, t.r, groundHeight(t.x, t.z), 3 + Math.floor(fr() * 1.6), c0 < 8 ? 4 : 3, 0.1);
    }
    // somewhere beside a way: mostly within a stone's throw of it, where it will be ridden past
    const spot = () => { const z = EXTENT.zMin + 50 + fr() * (D - 80), o = CORRIDOR + 0.6 + 62 * Math.pow(fr(), 1.7); return [(fr() < 0.5 ? xA(z) : xB(z)) + (fr() < 0.5 ? o : -o), z]; };
    const stats = { roots: wood.reduce((k, T) => k + T.idx.length / 3, 0), logs: 0, stumps: 0, rocks: 0 };
    // logs: most are slim windfall; a third are old nurse logs, thick, half sunk, lying where they fell
    for (let n = 0; n < 6000 && stats.logs < 200; n++) {
      const [x, z] = spot(), a = fr() * Math.PI, nurse = fr() < 0.36, l = fr(), q = fr(), taper = fr();
      const rad = nurse ? 0.34 + 0.2 * q : 0.12 + 0.2 * q, len = nurse ? 8 + 10 * l : 4 + 8 * l;
      const dx = Math.cos(a), dz = Math.sin(a), x0 = x - dx * len / 2, z0 = z - dz * len / 2, x1 = x + dx * len / 2, z1 = z + dz * len / 2;
      if (clearance(x, z) > 72 || relief(x, z) > 0.45) continue;
      const y0 = groundHeight(x0, z0), y1 = groundHeight(x1, z1);
      let ok = true, bury = 0, hang = 0;
      for (let f = 0; f <= 1.0001 && ok; f += 0.125) {
        const px = x0 + (x1 - x0) * f, pz = z0 + (z1 - z0) * f, gap = y0 + (y1 - y0) * f - groundHeight(px, pz);
        if (clearance(px, pz) < CORRIDOR + rad + 0.7) ok = false;
        bury = Math.max(bury, -gap); hang = Math.max(hang, gap);
      }
      // it rests on the highest ground under it and bridges the rest; not if that leaves it up in the air
      if (!ok || bury > 0.3 || bury + hang + rad * 1.5 > 0.82 || !sightClear(x0, z0, x1, z1, rad + 0.08)) continue;
      const lift = bury + rad * (nurse ? 0.5 : 0.75), sides = nurse ? 7 : 5, nseg = nurse ? 3 : 2, base = (nurse ? 0.3 : 0.36) + 0.12 * fr();
      const axis = V3(x1 - x0, y1 - y0, z1 - z0).normalize(), wobT = Array.from({ length: sides }, () => 0.86 + 0.28 * fr()), rag = Array.from({ length: sides }, () => (fr() - 0.5) * rad * 1.1);
      const ring = (f, r, extra) => ({ c: V3(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f + lift, z0 + (z1 - z0) * f), r, ...extra });
      const rs = [ring(0, 0, { n: -1 }), ring(0, rad, { n: -1 })];
      for (let k = 0; k <= nseg; k++) rs.push(ring(k / nseg, rad * (1 - 0.3 * taper * k / nseg) * (0.94 + 0.12 * fr()), k === nseg ? { dy: (i) => rag[i] } : {}));
      const rEnd = rs[rs.length - 1].r;
      rs.push(ring(1, rEnd, { n: 1, dy: (i) => rag[i] }), ring(1, 0, { n: 1 }));
      const T = wood[pieceOf(z)];
      T.tube(rs, sides, (k, i) => base + (wobT[i] - 1) * 0.5, axis, (k, i) => wobT[i]);
      if (nurse) for (let j = 0; j < 2; j++) {
        // the stub of a limb, snapped short
        const f = 0.2 + 0.6 * fr(), a2 = (fr() - 0.5) * 2.2, side = V3(-dz, 0, dx), dir = V3(0, Math.cos(a2), 0).addScaledVector(side, Math.sin(a2)).normalize(), sl = 0.18 + 0.2 * fr();
        const c = V3(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f + lift, z0 + (z1 - z0) * f).addScaledVector(dir, rad * 0.7);
        if (c.y + dir.y * (rad * 0.3 + sl) - groundHeight(c.x, c.z) > 0.9) continue;
        T.tube([{ c, r: 0.09 }, { c: c.clone().addScaledVector(dir, rad * 0.3 + sl), r: 0.035 }, { c: c.clone().addScaledVector(dir, rad * 0.3 + sl + 0.03), r: 0, n: 1 }], 4, base - 0.05, dir);
      }
      stats.logs++;
    }
    // stumps: what is left of the old forest, ragged-topped, on their own roots
    for (let n = 0; n < 2500 && stats.stumps < 120; n++) {
      const [x, z] = spot(), q = fr(), hh = fr(), c0 = clearance(x, z);
      const rad = 0.32 + 0.4 * q, h = 0.25 + 0.5 * hh * hh;
      if (c0 < CORRIDOR + rad * 2 + 0.6 || c0 > 68 || relief(x, z) > 0.45 || trunksNear(x, z, rad + 1).length || dapple(x, z) > DAPPLE_T - 0.01) continue;
      const gy = groundHeight(x, z), sides = 6, rag = Array.from({ length: sides }, () => -fr() * Math.min(0.3, h * 0.6)), wobT = Array.from({ length: sides }, () => 0.9 + 0.2 * fr());
      const T = wood[pieceOf(z)], top = (r, yy, extra) => ({ c: V3(x, gy + yy, z), r, ...extra });
      T.tube([top(rad * 1.7, -0.35), top(rad * 1.12, 0.2), top(rad * 0.94, h, { dy: (i) => rag[i] }), top(rad * 0.94, h, { n: 0.85, dy: (i) => rag[i] }),
        top(rad * 0.45, h - 0.16, { n: 1 }), top(0, h - 0.22, { n: 1 })], sides, (k) => [0.2, 0.25, 0.3, 0.34, 0.16, 0.08][k], V3(0, 1, 0), (k, i) => wobT[i]);
      roots(T, x, z, rad * 0.8, gy, 2 + Math.floor(fr() * 2), 3, 0.16, h * 0.5);
      stats.stumps++;
    }
    // rocks: in ones and small scatters, bedded in, pale on top where the sky reaches them
    for (let n = 0; n < 1500 && stats.rocks < 330; n++) {
      const [cx, cz] = spot(), many = 1 + Math.floor(fr() * fr() * 6);
      if (clearance(cx, cz) > 66) continue;
      for (let j = 0; j < many; j++) {
        const d = j === 0 ? 0 : 0.7 + 2.2 * fr(), a = fr() * 6.283, x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d, q = fr(), sq = fr(), tl = fr(), ta = fr() * 6.283;
        const rad = (j === 0 ? 0.4 + 0.55 * q : 0.2 + 0.35 * q), h = Math.min(0.8, rad * (0.45 + 0.6 * sq));
        if (clearance(x, z) < CORRIDOR + rad + 0.3 || relief(x, z) > 0.5 || trunksNear(x, z, rad + 0.45).length) continue;
        const gy = groundHeight(x, z), sides = 6, wobT = Array.from({ length: sides }, () => 0.72 + 0.5 * fr()), tone = 0.62 + 0.36 * fr();
        const axis = V3(Math.cos(ta) * 0.3 * tl, 1, Math.sin(ta) * 0.3 * tl).normalize(), at = (yy) => V3(x, gy, z).addScaledVector(axis, yy);
        wood[pieceOf(z)].tube([{ c: at(-0.3), r: rad * 0.9 }, { c: at(h * 0.4), r: rad, n: 0.2 }, { c: at(h * 0.88), r: rad * 0.6, n: 0.7 }, { c: at(h), r: 0, n: 1 }],
          sides, (k, i) => tone * (0.62 + 0.18 * k) + (wobT[i] - 1) * 0.2, axis, (k, i) => wobT[i]);
        stats.rocks++;
      }
    }
    const floorMat = paintMaterial({ tone: 0.13, brush: 1.25, ao: 0.22, instVar: 0, rim: 0.4 });
    wood.forEach((T, i) => {
      const m = new THREE.Mesh(T.geometry(), floorMat);
      m.name = `floor things ${i}`; m.frustumCulled = false; m.userData.box = pieceBox(i, -3, 4);
      scene.add(m); floorPieces.push(m);
    });
    state.floor = stats;
  }

  // ---- light: a shaft over each sun patch near the ways with thin rays beside it, a bloom up where it
  //      breaks through the canopy, and broad faint sheets of rays and blooms far off on the sun's side
  {
    const L = LIGHT_DIR, A = [], Bv = [], lr = rng(4711);
    const put = (x, y, z, kind, w, len, I) => { A.push(x, y, z, kind); Bv.push(w, len, I, lr()); };
    const found = [];
    for (let z = EXTENT.zMin + 30; z < EXTENT.zMax - 20; z += 2) for (let x = -165; x < 105; x += 2) {
      const v = dapple(x, z);
      if (v > DAPPLE_T + 0.02) found.push([v, x, z]);
    }
    found.sort((p, q) => q[0] - p[0]);
    const picked = [];
    for (const [v, x, z] of found) {
      if (picked.some((p) => Math.hypot(p.x - x, p.z - z) < 9)) continue;
      const c0 = clearance(x, z);
      if (c0 > 76) continue;
      let lit = 0;
      for (let dz = -6; dz <= 6; dz += 2) for (let dx = -6; dx <= 6; dx += 2) if (dapple(x + dx, z + dz) > DAPPLE_T) lit++;
      picked.push({ x, z, v, c0, width: Math.min(8, Math.max(2.4, 1.7 * Math.sqrt(lit * 4 / Math.PI))) });
    }
    picked.sort((p, q) => q.width - p.width);
    const hx = L.x / Math.hypot(L.x, L.z), hz = L.z / Math.hypot(L.x, L.z);
    for (const p of picked.slice(0, 150)) {
      const top = canopyHeight(p.x + L.x * 25 / L.y, p.z + L.z * 25 / L.y) + 2.5;
      const len = top / L.y, y0 = groundHeight(p.x, p.z);
      state.shafts.push({ x: p.x, z: p.z, width: p.width, length: len });
      put(p.x, y0, p.z, 0, p.width, len, 0.3 + 0.2 * lr());
      for (const sgn of [-1, 1]) {
        const off = sgn * p.width * (0.5 + 0.5 * lr()), al = (lr() - 0.5) * p.width, x = p.x - hz * off + hx * al, z = p.z + hx * off + hz * al;
        put(x, groundHeight(x, z), z, 0, Math.max(0.8, p.width * (0.18 + 0.2 * lr())), len * (0.85 + 0.15 * lr()), 0.24 + 0.2 * lr());
      }
      if (p.width > 3) put(p.x + L.x * len * 0.9, y0 + L.y * len * 0.9, p.z + L.z * len * 0.9, 1, Math.min(20, p.width * 2.7), 0, 0.26 + 0.16 * lr());
    }
    // rays through the middle distance, most of them on the sun's side of the ways: no patch on the floor
    // to show for them, only the slant of lit air between one rank of trunks and the next
    for (let n = 0; n < 70; n++) {
      const s = (n + lr()) / 70 * (SPEED * DURATION + 200) - 30, side = lr() < 0.7 ? 1 : -1, off = 9 + lr() * 50;
      const x = (side > 0 ? trackPoint('A', s).x + off : trackPoint('B', s).x + (lr() < 0.5 ? off : -off)), z = -s;
      put(x, groundHeight(x, z), z, 0, 2.2 + lr() * 4, (canopyHeight(x, z) + 6) / L.y, 0.15 + 0.13 * lr());
    }
    // broad sheets and far blooms, mostly ahead and to the right, where the light comes from
    for (let n = 0; n < 44; n++) {
      const s = (n + lr()) / 44 * (SPEED * DURATION + 240) - 40, side = lr() < 0.75 ? 1 : -1, off = 38 + lr() * 85, kind = n % 2;
      const x = (side > 0 ? trackPoint('A', s).x + off : trackPoint('B', s).x - off), z = -s;
      if (kind === 0) put(x, 0, z, 0, 11 + lr() * 10, 44 / L.y, 0.15 + 0.09 * lr());
      else put(x, 11.5 + lr() * 3, z, 1, 13 + lr() * 9, 0, 0.26 + 0.18 * lr());
    }
    const n = A.length / 4;
    const light = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0),
      shader(LIGHT_VERT, LIGHT_FRAG, {}, { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }), n);
    for (let i = 0; i < n; i++) light.instanceMatrix.array.set([A[i * 4], A[i * 4 + 1], A[i * 4 + 2], A[i * 4 + 3], Bv[i * 4], Bv[i * 4 + 1], Bv[i * 4 + 2], Bv[i * 4 + 3], 0, 0, 1, 0, 0, 0, 0, 1], i * 16);
    light.instanceMatrix.needsUpdate = true;
    light.name = 'light'; light.frustumCulled = false; light.renderOrder = 5;
    scene.add(light);
    state.lights = n;
  }

  // ---- each frame: the sky follows the eye; slabs past the haze or behind the head are not drawn
  const eye = V3(0, 0, 0), inv = new THREE.Matrix4(), wide = new THREE.Matrix4().makePerspective(-0.3, 0.3, 0.3, -0.3, 0.1, FOG_FAR + 40);
  const frustum = new THREE.Frustum(), pv = new THREE.Matrix4();
  let applied = false;
  world.onUpdate((t) => {
    const cam = world.camera;
    cam.updateMatrixWorld();
    eye.setFromMatrixPosition(cam.matrixWorld);
    sky.position.copy(eye);
    frustum.setFromProjectionMatrix(pv.multiplyMatrices(wide, inv.copy(cam.matrixWorld).invert()));
    for (const m of groundPieces) { const b = m.userData.box; m.visible = Math.max(0, b.min.z - eye.z, eye.z - b.max.z) < FOG_FAR && frustum.intersectsBox(b); }
    for (const m of floorPieces) { const b = m.userData.box; m.visible = Math.max(0, b.min.z - eye.z, eye.z - b.max.z) < FLOOR_FAR && frustum.intersectsBox(b); }
    for (const s of slabs) {
      const dz = Math.max(0, s.z1 - eye.z, eye.z - s.z0);
      const seen = dz < FOG_FAR && frustum.intersectsBox(s.box);
      s.nearMesh.renderOrder = s.farMesh.renderOrder = s.fernMesh.renderOrder = s.saplingMesh.renderOrder = -1 + dz / 1000;   // nearest slab first, then the sheets behind
      s.nearMesh.visible = seen && s.nearMesh.userData.any;
      s.nearMesh.geometry = dz < NEAR_LOD ? geoNear : geoMid;
      s.farMesh.visible = seen && s.farMesh.userData.any;
      s.saplingMesh.visible = seen && dz < SAPLING_FAR && s.saplingMesh.userData.any;
      s.fernMesh.visible = seen && dz < FERN_FAR && s.fernMesh.userData.any;
    }
    // harness: a shot may ask for a slip so its look can be judged. Otherwise the ride, once it exists, owns these uniforms.
    if (world.rideOwnsStyle && !world.debugSlip) { applied = false; return; }
    const d = world.debugSlip;
    if (d) {
      if (d.at) U.uSlipAt.value.fromArray(d.at);
      else {
        const s = t * SPEED + (d.ahead ?? 30), p = trackPoint('A', s), q = trackPoint('A', s + 1);
        const fx = q.x - p.x, fz = q.z - p.z, fl = Math.hypot(fx, fz);
        U.uSlipAt.value.set(p.x - (fz / fl) * (d.side ?? 0), d.up ?? 3, p.z + (fx / fl) * (d.side ?? 0));
      }
      U.uSlipRadius.value = d.radius ?? 30; U.uSlip.value = d.amount ?? 1; U.uSwell.value = d.swell ?? 0; U.uFade.value = d.fade ?? 0;
      applied = true;
    } else if (applied) { U.uSlip.value = 0; U.uSwell.value = 0; U.uFade.value = 0; applied = false; }
  });
  if (HARNESS) {
    const pose = world.pose;
    world.pose = (s, fov) => { world.debugSlip = s.slip || null; return pose(s, fov); };
  }

  // ---- shots
  const seat = (name, yaw, pitch, times, extra = {}) => { for (const time of times) world.shots[`forest-${name}-${time}`] = { ride: true, look: [yaw, pitch], time, ...extra }; };
  seat('forward', 0, 0, [15, 90, 180, 250]);
  seat('left', Math.PI / 2, 0, [15, 90, 180, 250]);
  seat('right', -Math.PI / 2, 0, [90, 250]);
  seat('up', 0, 1.5, [15, 180]);
  seat('upahead', -0.5, 0.75, [90]);
  seat('behind', Math.PI, 0, [90, 250]);
  seat('down', 0.4, -0.7, [90]);
  seat('slip', 0, 0.12, [176], { slip: { ahead: 34, side: 4, radius: 26, amount: 1, swell: 0.5 } });
  seat('slip-half', 0.5, 0.1, [60], { slip: { ahead: 26, side: -14, radius: 22, amount: 0.5 } });
  seat('slip-near', -0.6, 0.2, [130], { slip: { ahead: 6, side: 6, radius: 16, amount: 1 } });
  seat('swell', -0.3, 0.2, [200], { slip: { amount: 0, swell: 1 } });
  seat('fade', 0, 0, [5], { slip: { amount: 0, fade: 0.55 } });
  {
    // from the other way, as after the trade: on track B looking across at track A, and along B
    const s = 215 * SPEED, b = trackPoint('B', s), a = trackPoint('A', s), b2 = trackPoint('B', s + 30);
    world.shots['forest-fromB-across'] = { position: [b.x, 2.35, b.z], lookAt: [a.x, 1.8, a.z], time: 215 };
    world.shots['forest-fromB-forward'] = { position: [b.x, 2.35, b.z], lookAt: [b2.x, 2.35, b2.z], time: 215 };
  }

  // How often is the other track open to view? Walk the ride and look across at whoever keeps pace.
  const sightReport = () => {
    let open = 0, wide = 0, n = 0;
    for (let s = 0; s < SPEED * DURATION; s += 0.5) {
      const a = trackPoint('A', s), b = trackPoint('B', s).clone();
      if (sightClear(a.x, a.z, b.x, b.z)) open++;
      if (sightClear(a.x, a.z, b.x, b.z, 0.5)) wide++;
      n++;
    }
    return { open: open / n, clearOfHalfMetre: wide / n, trunks: state.trunks.length, nearTrunks: state.trunks.filter((t) => t.near).length, shafts: state.shafts.length, lights: state.lights, floor: state.floor,
      ferns: slabs.reduce((k, s) => k + s.ferns.length, 0), understory: slabs.reduce((k, s) => k + s.saplings.length, 0) };
  };

  world.forest = { LIGHT_DIR, trunks: state.trunks, shafts: state.shafts, trunksNear, sightClear, groundHeight, canopyHeight, sunlit, sightReport, trunkGeometry: geoMid, trunkMaterial: trunkMat };
  return world.forest;
}
