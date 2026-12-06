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
//   groundHeight(x, z)           the floor is exactly 0 within 6 m of either track and rolls by up to about half a
//                                metre elsewhere: stand things on this, not on 0, when they are off the path.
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
// the haze; near slabs carry trunks with branch stubs, far ones plain prisms. All the light (shafts, blooms)
// is one instanced draw of additive quads standing in the world, so it is right in stereo.

import * as THREE from 'three';
import { HARNESS } from '../../lib/world.js';
import { Builder, rng } from '../../lib/build.js';
import { U, PALE, LIGHT_DIR, GLSL, FOG_FAR, DAPPLE_T, dapple, paintMaterial, bindStyle } from './style.js';
import { EXTENT, CORRIDOR, SPEED, DURATION, trackPoint, clearance } from './path.js';

export { LIGHT_DIR };

const SLAB = 60;               // metres of ride per slab
const NEAR_LOD = 30;           // slabs closer than this draw trunks in full
const FERN_FAR = 125;          // ferns are not drawn past this
const R0 = 0.3, H0 = 45;       // the trunk the geometry is modelled as; instances scale from it
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

// ---------------------------------------------------------------- fields
const ih = (i, j, s) => { let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(s, 362437)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const sm = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
function vn(x, z, s = 0) {
  const i = Math.floor(x), j = Math.floor(z), fx = sm(x - i), fz = sm(z - j);
  return (ih(i, j, s) * (1 - fx) + ih(i + 1, j, s) * fx) * (1 - fz) + (ih(i, j + 1, s) * (1 - fx) + ih(i + 1, j + 1, s) * fx) * fz;
}

export function groundHeight(x, z) {
  const k = sm((clearance(x, z) - 6) / 16);
  if (k === 0) return 0;
  return k * (0.3 * Math.sin(x * 0.071 + 1.2) * Math.cos(z * 0.053) + 0.2 * Math.sin(x * 0.031 - z * 0.043 + 0.5) + 0.1 * Math.sin(x * 0.17 + z * 0.13));
}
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
  // rings: [{ c: Vector3, r }], around `axis`
  tube(rings, sides, tint, axis = V3(0, 1, 0)) {
    const u = V3(0, 0, 0), v = V3(0, 0, 0);
    if (Math.abs(axis.y) < 0.99) u.set(0, 1, 0).cross(axis).normalize(); else u.set(1, 0, 0);
    v.crossVectors(axis, u).normalize();
    const start = this.pos.length / 3;
    rings.forEach((ring, k) => {
      for (let i = 0; i <= sides; i++) {
        const a = (i / sides) * Math.PI * 2, cs = Math.cos(a), sn = Math.sin(a);
        this.pos.push(ring.c.x + (u.x * cs + v.x * sn) * ring.r, ring.c.y + (u.y * cs + v.y * sn) * ring.r, ring.c.z + (u.z * cs + v.z * sn) * ring.r);
        this.nor.push(u.x * cs + v.x * sn, u.y * cs + v.y * sn, u.z * cs + v.z * sn);
        this.tint.push(typeof tint === 'function' ? tint(k, i) : tint);
      }
    });
    for (let k = 0; k < rings.length - 1; k++) for (let i = 0; i < sides; i++) {
      const a = start + k * (sides + 1) + i, b = a + 1, c = a + sides + 1, d = c + 1;
      if (rings[k + 1].r < 1e-5) this.idx.push(a, c, b); else this.idx.push(a, c, b, b, c, d);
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
varying vec3 vW; varying vec2 vTrail;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.);
  vW = w.xyz; vTrail = aTrail;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const GROUND_FRAG = /* glsl */`
varying vec3 vW; varying vec2 vTrail;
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

  float v = .2 * (.42 + .72 * mott + .5 * mott2) * (.8 + .4 * st.g);
  v *= 1. - .4 * smoothstep(.15, .7, dab);                 // low growth, as darker dabs
  v += (st.a - .5) * .08;
  // the two trodden ways, barely there
  float way = 1. - smoothstep(.35, 1.5, min(abs(vTrail.x), abs(vTrail.y)));
  v = mix(v, .27 * (.82 + .36 * st.g), way * .6);
  float sun = sunPatch(vW) * smoothstep(.2, .55, mott2 + .3 * st.g);   // broken by leaf shadow
  v = mix(v, v * 1.9 + .2, sun * (1. + .6 * uSwell));

  float fogScale = 1.;
  if (uSlip > 0.) {
    float s = slipMask(vW);
    float line = mix(.86, .12, hatch(sq * vec2(.035, .11)));
    line = mix(line, .93, sun);
    v = mix(v, line, s);
    fogScale = mix(1., .5, s);
  }
  v = mix(v, haze(-V), fogAmt(dist * fogScale * fogDir(V)));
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
  float leaf = mix(mix(.1, .26, uUpper), mix(.4, .66, uUpper), edge * edge * edge) * (.55 + .9 * r2) + .3 * back * back * back;
  // the bloom where the sun breaks through: leaf near a column of light is burnt out by it
  float bloom = smoothstep(DAPPLE_T - .15, DAPPLE_T - .035, col);
  leaf = mix(leaf, 1.02, bloom * bloom);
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

// All the light in one draw: slanting shafts (kind 0, turned about their own axis to face the eye, as a
// column of lit air would look) and blooms (kind 1, soft discs where the sun breaks through).
const LIGHT_VERT = /* glsl */`
// The instance "matrix" is not a transform here, just sixteen numbers per shaft:
//   column 0: where it stands (shafts: where the centre lands), kind;  column 1: width, length, strength, seed
uniform vec3 uSun; uniform float uTime;
varying vec2 vUv; varying float vI; varying float vKind; varying float vSeed;
void main(){
  vec4 aA = instanceMatrix[0], aB = instanceMatrix[1];
  vec3 base = aA.xyz; float w = aB.x, len = aB.y;
  float I = aB.z;
  vec3 P;
  if (aA.w < .5) {
    vec3 mid = base + uSun * len * .5;
    vec3 side = normalize(cross(uSun, cameraPosition - mid));
    P = base + uSun * (len * position.y) + side * (w * position.x);
    vec3 rel = cameraPosition - base;
    float dAxis = length(rel - uSun * clamp(dot(rel, uSun), 0., len));
    I *= smoothstep(.3 * w, 1.5 * w, dAxis);            // fades as you ride into it
  } else {
    vec3 fwd = normalize(cameraPosition - base);
    vec3 right = normalize(cross(vec3(.2, 0., .98), fwd));
    P = base + (right * position.x + cross(fwd, right) * (position.y - .5)) * w;
  }
  float dist = distance(cameraPosition, P);
  I *= 1. - .82 * smoothstep(20., ${FOG_FAR.toFixed(1)}, dist);
  I *= .93 + .07 * sin(uTime * .37 + aB.w * 40.);
  vUv = vec2(position.x, position.y); vI = I; vKind = aA.w; vSeed = aB.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(P, 1.);
}`;
const LIGHT_FRAG = /* glsl */`
varying vec2 vUv; varying float vI; varying float vKind; varying float vSeed;
${GLSL.common}
void main(){
  float I;
  if (vKind < .5) {
    float a = clamp(1. - abs(vUv.x) * 2., 0., 1.); a = a * a * (3. - 2. * a);
    float s = texture2D(uBrush, vec2(vUv.y * .2 + vSeed, vUv.x * .33 + vSeed * 7.)).g;
    float ends = smoothstep(0., .1, vUv.y) * smoothstep(1., .62, vUv.y);
    I = a * (.28 + 1.25 * s * s) * ends;
  } else {
    float r = length(vec2(vUv.x, vUv.y - .5)) * 2.;
    float k = max(1. - r, 0.);
    I = exp(-r * r * 7.) + .3 * k * k;
    I *= step(r, 1.);
  }
  I *= vI * (1. + 1.5 * uSwell) * (1. - uFade);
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
  const ground = new THREE.Mesh(sheet(7, groundHeight, true), shader(GROUND_VERT, GROUND_FRAG));
  ground.name = 'ground'; ground.renderOrder = 1;
  scene.add(ground);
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
  const trunkMat = paintMaterial({ tone: 0.12, brush: 1.3, ao: 0.4, instVar: 0.55 });
  const leafMat = paintMaterial({ tone: 0.26, side: THREE.DoubleSide, brush: 0.5, brushScale: 1.5, ao: 0.2, instVar: 0.5, sun: 0.8, wrap: 0, soft: true });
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
    for (let n = Math.floor(area * 0.11); n > 0; n--) {
      const x = lo + rand() * (hi - lo), z = s.z1 + rand() * SLAB, keep = rand(), sc = rand(), yaw = rand();
      const c0 = clearance(x, z);
      if (c0 < 1.5) continue;
      const patch = 0.12 + 0.8 * sm((vn(x / 13, z / 13, 7) - 0.3) / 0.4);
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

  // ---- deadwood: fallen logs and old stumps, one draw
  {
    const B = new Builder();
    B.frustum(V3(0, 0, 0), V3(0, 1, 0), 1, 1, 0.9, 9, 0.5);
    const mats = [], up = V3(0, 1, 0), dir = V3(0, 0, 0);
    for (let n = 0; n < 900 && mats.length < 230; n++) {
      const x = -150 + rand() * 260, z = EXTENT.zMin + 60 + rand() * (D - 90), isLog = rand() < 0.55, a = rand() * Math.PI, r = rand(), l = rand();
      const c0 = clearance(x, z);
      if (isLog) {
        const rad = 0.16 + 0.3 * r * r, len = 5 + 12 * l;
        if (c0 < 3.2 + len || c0 > 70) continue;
        dir.set(Math.cos(a), 0.02, Math.sin(a)).normalize(); Q.setFromUnitVectors(up, dir);
        mats.push(M.compose(P.set(x, groundHeight(x, z) + rad * 0.7, z), Q, S.set(rad, len, rad)).clone());
      } else {
        const rad = 0.3 + 0.45 * r;
        if (c0 < 3.4 || c0 > 70) continue;
        E.set((l - 0.5) * 0.2, a, 0); Q.setFromEuler(E);
        mats.push(M.compose(P.set(x, groundHeight(x, z) - 0.2, z), Q, S.set(rad, 0.6 + 1.0 * l, rad)).clone());
      }
    }
    instanced(B.geometry(), paintMaterial({ tone: 0.15, ao: 0.3, instVar: 0.5 }), mats, 'deadwood');
  }

  // ---- light: a shaft over each sun patch near the ways, a bloom where it breaks through, and a few
  //      broad faint sheets of rays far off on the sun's side
  {
    const L = LIGHT_DIR, A = [], Bv = [];
    const found = [];
    for (let z = EXTENT.zMin + 30; z < EXTENT.zMax - 20; z += 2) for (let x = -165; x < 105; x += 2) {
      const v = dapple(x, z);
      if (v > DAPPLE_T + 0.03) found.push([v, x, z]);
    }
    found.sort((p, q) => q[0] - p[0]);
    const picked = [];
    for (const [v, x, z] of found) {
      if (picked.some((p) => Math.hypot(p.x - x, p.z - z) < 10)) continue;
      const c0 = clearance(x, z);
      if (c0 > 72) continue;
      let lit = 0;
      for (let dz = -6; dz <= 6; dz += 2) for (let dx = -6; dx <= 6; dx += 2) if (dapple(x + dx, z + dz) > DAPPLE_T) lit++;
      picked.push({ x, z, v, c0, width: Math.min(8, Math.max(2.4, 1.7 * Math.sqrt(lit * 4 / Math.PI))) });
    }
    picked.sort((p, q) => q.width - p.width);
    for (const p of picked.slice(0, 110)) {
      const top = canopyHeight(p.x + L.x * 25 / L.y, p.z + L.z * 25 / L.y) + 2.5;
      const len = top / L.y, y0 = groundHeight(p.x, p.z), seed = rand();
      state.shafts.push({ x: p.x, z: p.z, width: p.width, length: len });
      A.push(p.x, y0, p.z, 0); Bv.push(p.width, len, 0.2 + 0.16 * rand(), seed);
    }
    // broad sheets and far blooms, mostly ahead and to the right, where the light comes from
    for (let n = 0; n < 34; n++) {
      const s = (n + rand()) / 34 * (SPEED * DURATION + 240) - 40, side = rand() < 0.72 ? 1 : -1, off = 38 + rand() * 85, kind = n % 2;
      const x = (side > 0 ? trackPoint('A', s).x + off : trackPoint('B', s).x - off), z = -s;
      if (kind === 0) { A.push(x, 0, z, 0); Bv.push(11 + rand() * 10, 44 / L.y, 0.1 + 0.07 * rand(), rand()); }
      else { A.push(x, 11.5 + rand() * 2, z, 1); Bv.push(12 + rand() * 8, 0, 0.2 + 0.16 * rand(), rand()); }
    }
    const n = A.length / 4;
    const light = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0),
      shader(LIGHT_VERT, LIGHT_FRAG, {}, { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }), n);
    for (let i = 0; i < n; i++) light.instanceMatrix.array.set([A[i * 4], A[i * 4 + 1], A[i * 4 + 2], A[i * 4 + 3], Bv[i * 4], Bv[i * 4 + 1], Bv[i * 4 + 2], Bv[i * 4 + 3], 0, 0, 1, 0, 0, 0, 0, 1], i * 16);
    light.instanceMatrix.needsUpdate = true;
    light.name = 'light'; light.frustumCulled = false; light.renderOrder = 5;
    scene.add(light);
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
    for (const s of slabs) {
      const dz = Math.max(0, s.z1 - eye.z, eye.z - s.z0);
      const seen = dz < FOG_FAR && frustum.intersectsBox(s.box);
      s.nearMesh.renderOrder = s.farMesh.renderOrder = s.fernMesh.renderOrder = s.saplingMesh.renderOrder = -1 + dz / 1000;   // nearest slab first, then the sheets behind
      s.nearMesh.visible = seen && s.nearMesh.userData.any;
      s.nearMesh.geometry = dz < NEAR_LOD ? geoNear : geoMid;
      s.farMesh.visible = seen && s.farMesh.userData.any;
      s.saplingMesh.visible = seen && s.saplingMesh.userData.any;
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
    return { open: open / n, clearOfHalfMetre: wide / n, trunks: state.trunks.length, nearTrunks: state.trunks.filter((t) => t.near).length, shafts: state.shafts.length,
      ferns: slabs.reduce((k, s) => k + s.ferns.length, 0), understory: slabs.reduce((k, s) => k + s.saplings.length, 0) };
  };

  world.forest = { LIGHT_DIR, trunks: state.trunks, shafts: state.shafts, trunksNear, sightClear, groundHeight, canopyHeight, sunlit, sightReport, trunkGeometry: geoMid, trunkMaterial: trunkMat };
  return world.forest;
}
