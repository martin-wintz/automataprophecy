// TIERS
//
// What the visitor took for the scale of this place was its smallest term.
// The haze that closed the distance withdraws, very slowly, and behind the
// ring of shepherds stands another ring, three times taller, bowed over the
// same point; behind that another, and another, in a strict series, until the
// outermost are some fifty kilometres tall and their bodies are only a
// darkening of the zenith. Nothing arrives. It was always there.
//
// Every tier is one figure, the same figure, at H = 660 * 2.9^k. Each tier
// stands a little closer, relative to its height, than the one inside it, so
// that its heads hang nearer the zenith: the head rings of the tiers sit
// exactly on the radii of the rings in the Celestial drawing the water has
// been showing all along (celestial() in scene.js, rings 8, 6, 4, 2, 0).
// At the end they carry light, and the sky overhead is the diagram, real.
//
// Geometry: one figure, built twice at two levels of detail, drawn instanced
// (gl_InstanceID into a uniform table), so 36 figures cost 2 meshes. Placement
// and normals are rotated in our own vertex shader; the fragment shader is the
// stock SOLID_FRAG with three small insertions.

import * as THREE from 'three';

const RATIO = 2.9;
const H0 = 660;                 // the mean height of the near ring
const N = 9;                    // figures per tier, like the near ring
const TIERS = 4;
// celestial ring radius, in the drawing's units (1 = horizon, 0 = zenith)
const ringR = (i) => 0.040 + i * 0.047 + 0.012 * Math.sin(i * 2.3);
const TIER_RING = [6, 4, 2, 0];   // the near ring's heads already sit on ring 8
// when each tier comes out of the haze: [start, end] of uFall
const WIN = [[0.0, 0.40], [0.16, 0.58], [0.34, 0.77], [0.52, 0.95]];
const EYE = 1.65;

let snd = null;
let ringLightsUp = null;
let U_ = null;

const GLSL = /* glsl */`
uniform float uTurn;      // 0..1, how far the head rings have come round
uniform float uRingLight; // 0..1, the last light
uniform vec4 uNearC[9];   // near ring heads: centre, R
uniform vec4 uNearP[9];   // pivot (the neck), unused w
uniform vec4 uNearA[9];   // axis, full angle

float tiersW(){ return smoothstep(0., .9, uFall); }
float tierShow(float k){
  vec2 w = k < 1.5 ? vec2(${WIN[0]}) : k < 2.5 ? vec2(${WIN[1]}) : k < 3.5 ? vec2(${WIN[2]}) : vec2(${WIN[3]});
  float s = smoothstep(w.x, w.y, uFall);
  return s * s * (.4 + .6 * s);
}
vec3 rotAA(vec3 v, vec3 k, float a){
  float c = cos(a), s = sin(a);
  return v * c + cross(k, v) * s + k * dot(k, v) * (1. - c);
}

// The only motion: every head ring comes round, a few degrees in two and a
// half minutes, to face the one standing at the centre a little more exactly.
#define TAKE_WARP
vec3 takeWarp(vec3 p){
  if (uTurn <= 0.) return p;
  float sg = p.y < 0. ? -1. : 1.;
  vec3 q = vec3(p.x, p.y * sg, p.z);
  if (q.y < 330. || q.y > 900. || dot(q.xz, q.xz) > 1.2e6) return p;
  float az = atan(q.x, q.z);
  int i = int(mod(floor((az - .31) / 0.6981317 + .5), 9.));
  vec4 C = uNearC[i];
  float d = length(q - C.xyz);
  float wgt = smoothstep(1.55 * C.w, 1.05 * C.w, d);
  if (wgt <= 0.) return p;
  vec3 piv = uNearP[i].xyz; vec4 A = uNearA[i];
  q = piv + rotAA(q - piv, A.xyz, A.w * uTurn * wgt);
  return vec3(q.x, q.y * sg, q.z);
}

// The air stops hiding it: the haze thins with time, and thins with height,
// so that looking up one sees further than one has ever seen across.
#define TAKE_FOG
float takeFog(float f, vec3 p, float dist){
  float W = tiersW();
  float b = smoothstep(.3, 1., uBuild) * (1. - W);
  if (W <= 0. && b <= 0.) return f;
  float od = -log(max(1. - f, 1e-5));
  float x = max(p.y, 1.) / 12000.;
  float alt = (1. - exp(-x)) / x;
  float k = mix(1., alt, W) * (1. - .05 * b);
  return 1. - exp(-od * k);
}

// As the bodies close over it the zenith goes dark, from the near ring's
// heads inward, band by band, on the radii of the drawing. In skyColor, so
// that the haze the bodies stand in darkens with it.
float tierBand(float r){
  // 0 outside the near ring's heads, k inside the head ring of tier k
  const float R0 = ${ringR(8).toFixed(4)}, R1 = ${ringR(6).toFixed(4)}, R2 = ${ringR(4).toFixed(4)}, R3 = ${ringR(2).toFixed(4)}, R4 = ${ringR(0).toFixed(4)};
  return r > R0 ? 0. : r > R1 ? 1. : r > R2 ? 2. : r > R3 ? 3. : 4.;
}
#define TAKE_SKY_BASE
vec3 takeSkyBase(vec3 col, vec3 d){
  if (uFall <= 0.) return col;
  float r = acos(clamp(d.y, 0., 1.)) / 1.5708;
  float k = tierBand(r);
  float dark = k < .5 ? 0. : tierShow(k) * (.3 + .08 * k);
  dark = max(dark, .25 * tiersW() * smoothstep(.6, .2, r));
  return col * (1. - dark);
}
`;

// One instanced figure: the placement every tier vertex goes through.
const TIER_PLACE = /* glsl */`
uniform vec4 uTI[36];    // x, z, yaw, H
uniform vec4 uTT[4];     // per tier: turn axis (canonical), full angle
uniform vec4 uHead;      // canonical head centre, R
uniform vec3 uPivot;     // canonical neck
uniform float uFirst;    // index of this mesh's first instance in uTI
uniform float uSpecial;  // the instance whose one leg shows in the build
float tierOf(float idx){ return 1. + floor(idx / 9.); }
vec3 tierLocal(vec3 p, float k, out float wgt){
  float d = length(p - uHead.xyz);
  wgt = smoothstep(1.55 * uHead.w, 1.05 * uHead.w, d);
  if (wgt <= 0. || uTurn <= 0.) return p;
  vec4 A = uTT[int(k) - 1];
  return uPivot + rotAA(p - uPivot, A.xyz, A.w * uTurn * wgt);
}
vec3 tierWorld(vec3 p, vec4 I){
  float c = cos(I.z), s = sin(I.z);
  return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z) * I.w + vec3(I.x, 0., I.y);
}
vec3 tierDir(vec3 n, vec4 I){
  float c = cos(I.z), s = sin(I.z);
  return vec3(c * n.x + s * n.z, n.y, -s * n.x + c * n.z);
}
float tierHide(float k, float idx, float part){
  float h = 1. - tierShow(k);
  // the build: one leg of the second ring, a vertical tone you could take for weather
  if (part > .5 && part < 1.5 && abs(idx - uSpecial) < .5)
    h = min(h, 1. - .2 * smoothstep(.3, 1., uBuild) - .1 * smoothstep(0., .2, uFall));
  return h;
}
`;

function tierVert(S) {
  return /* glsl */`
uniform float uMirror;
attribute float aTint;
attribute float aGlow;
attribute float aPart;
varying vec3 vTrue; varying vec3 vPos; varying vec3 vNor; varying float vTint; varying float vGlow;
varying float vHide;
${S.COMMON}
${S.PLACE}
${TIER_PLACE}
void main(){
  float idx = uFirst + float(gl_InstanceID);
  vec4 I = uTI[int(idx)];
  float k = tierOf(idx);
  float wgt;
  vec3 lp = tierLocal(position, k, wgt);
  vec3 n = normal;
  if (wgt > 0. && uTurn > 0.) { vec4 A = uTT[int(k) - 1]; n = rotAA(n, A.xyz, A.w * uTurn * wgt); }
  vec3 w = tierWorld(lp, I);
  vTrue = w; vNor = tierDir(n, I); vTint = aTint; vGlow = aGlow;
  vHide = tierHide(k, idx, aPart);
  vPos = place(w, uMirror);
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.);
  if (vHide > .999) gl_Position = vec4(0., 0., 2., 1.); // wholly hidden: not drawn at all
}`;
}

function tierFrag(S) {
  let f = S.SOLID_FRAG;
  const must = (a, b) => { if (!f.includes(a)) throw new Error('tiers: SOLID_FRAG changed, cannot find ' + a); f = f.replace(a, b); };
  must('varying float vGlow;', 'varying float vGlow; varying float vHide;');
  must('void main(){', /* glsl */`
// the sky exactly as the dome draws it (without the Celestial), for what the haze still hides
vec3 tierDome(vec3 d){
  vec3 u = vec3(d.x, abs(d.y), d.z);
  vec3 col = skyColor(u);
  float az = atan(u.z, u.x);
  float band = vnoise(vec2(az * 3., u.y * 90.)) * vnoise(vec2(az * 9. + 4., u.y * 40.));
  col *= 1. - .55 * smoothstep(.18, .5, band) * exp(-u.y * 9.);
  vec3 sd = u * 260.;
  vec3 sc = floor(sd);
  float sh = hash21(sc.xy + sc.z * 17.3);
  float st = step(.9975, sh) * smoothstep(.45, .0, length(fract(sd) - .5)) * smoothstep(.08, .4, u.y);
  col += st * vec3(.8, .9, 1.) * (.5 + .5 * hash11(sh * 91.));
  return col;
}
void main(){
  if (vHide > .998) discard;`);
  must('  gl_FragColor = vec4(finish(col', '  col = mix(col, tierDome(normalize(vPos - cameraPosition)), vHide);\n  gl_FragColor = vec4(finish(col');
  return f;
}

function glowVert(S) {
  return /* glsl */`
uniform float uMirror;
attribute float aA;
varying float vA; varying vec3 vTrue; varying vec3 vPos; varying float vHide;
${S.COMMON}
${S.PLACE}
${TIER_PLACE}
void main(){
  float idx = float(gl_InstanceID);
  vec4 I = uTI[int(idx)];
  float k = tierOf(idx);
  float wgt;
  vec3 w = tierWorld(tierLocal(position, k, wgt), I);
  vTrue = w; vA = aA;
  // the innermost heads overlap into one rosette; let them glow less each
  vHide = 1. - tierShow(k) * (k < 3.5 ? 1. - .12 * (k - 1.) : .3);
  vPos = place(w, uMirror);
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.);
  if (uRingLight <= 0.) gl_Position = vec4(0., 0., 2., 1.);
}`;
}
function glowFrag(S) {
  return /* glsl */`
uniform float uMirror; uniform vec3 uColor;
varying float vA; varying vec3 vTrue; varying vec3 vPos; varying float vHide;
${S.COMMON}
void main(){
  float dist = length(cameraPosition - vPos);
  float f = takeFog(fogAmount(cameraPosition.y * uMirror, vTrue.y, dist), vTrue, dist);
  vec3 c = uColor * vA * uRingLight * (1. - vHide) * (1. - f * .8);
  gl_FragColor = vec4(c, 1.);
}`;
}

// ------------------------------------------------------------------ the figure
// The colossus of scene.js, rebuilt at unit height with a level of detail and
// without the hidden caps, with its proportions fixed (bow 1, four legs set
// outward) so that every tier is exactly the same body.
function figure(THREE, Builder, rng, L) {
  const V = THREE.Vector3;
  const B = new Builder();
  const part = [];
  const mark = (p) => { while (part.length < B.pos.length / 3) part.push(p); };
  const rand = rng(4711);
  const up = new V(0, 1, 0), fwd = new V(0, 0, 1), side = new V(1, 0, 0);
  const P = (f, y, s = 0) => new V(s, y, f);
  const tint = 0.5;

  const tube = (pts, rAt, sides, { gap = 0, joint = 0.5, tn = tint, twist = 0 } = {}) => {
    const axis = new V();
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      axis.subVectors(b, a); const len = axis.length(); if (len < 1e-9) continue; axis.multiplyScalar(1 / len);
      const t0 = i / (pts.length - 1), t1 = (i + 1) / (pts.length - 1);
      const r0 = rAt(t0), r1 = rAt(t1);
      const tj = tn + (rand() - 0.5) * 0.15;
      const plate = len * (1 - gap);
      B.frustum(a, axis, plate, r0, r0 + (r1 - r0) * (1 - gap), sides, tj, 0, twist * i, false);
      if (gap > 0) B.frustum(new V().copy(a).addScaledVector(axis, plate), axis, len - plate, r1 * joint, r1 * joint, sides, tn * 0.6, 0, twist * i, false);
    }
  };

  const spineC = new THREE.CatmullRomCurve3([P(0, 0.40), P(-0.035, 0.57), P(0.03, 0.75), P(0.15, 0.895), P(0.29, 0.95), P(0.39, 0.915)], false, 'catmullrom', 0.5);
  const spine = spineC.getPoints(L.spine);
  tube(spine, (t) => 0.03 * (1 - 0.6 * t) + 0.012 + 0.058 * Math.exp(-Math.pow((t - 0.42) / 0.2, 2)) + 0.005 * Math.sin(t * 40), L.spineSides, { gap: L.gap, joint: 0.5, twist: 0.2 });
  mark(0);
  for (const t of L.ribs) {
    const a = spineC.getPoint(t), ax = spineC.getTangent(t);
    const k = Math.exp(-Math.pow((t - 0.42) / 0.2, 2));
    B.torus(a, ax, 0.06 + 0.07 * k, 0.006, L.ribSeg, 3, tint * 0.8, 0, 0.78, 0.7 + (rand() - 0.5) * 0.3);
  }
  B.frustum(P(0, 0.385), up, 0.04, 0.125, 0.095, L.pelvis, tint * 0.8, 0, 0, false);
  B.frustum(P(0, 0.35), up, 0.035, 0.06, 0.125, L.pelvis, tint * 0.7, 0, 0, false);
  mark(0);
  // legs: knees above the hips, feet lost in the mist; set out to the sides and back
  [0.85, 2.2, 4.08, 5.43].forEach((a, li) => {
    const cf = Math.cos(a), sf = Math.sin(a), reach = 1.05, kneeY = 0.56;
    const Lp = (r, y) => P(cf * r * reach, y, sf * r * reach);
    const leg = new THREE.CatmullRomCurve3([Lp(0.06, 0.385), Lp(0.17, kneeY), Lp(0.25, kneeY - 0.04), Lp(0.30, 0.26), Lp(0.325, -0.01)], false, 'catmullrom', 0.5).getPoints(L.leg);
    tube(leg, (t) => 0.040 - 0.020 * t + (Math.abs(t - 0.3) < 0.08 ? 0.012 : 0), L.legSides, { tn: tint * 0.9 });
    mark(li === 0 ? 1 : 0);
  });
  const yc = spineC.getPoint(26 / 36);
  const yokeW = 0.18;
  B.box(yc, side.clone().multiplyScalar(yokeW), up.clone().multiplyScalar(0.018), fwd.clone().multiplyScalar(0.04), tint * 1.1);
  for (const sgn of [-1, 1]) {
    const sh = yc.clone().addScaledVector(side, sgn * yokeW);
    B.frustum(sh.clone().addScaledVector(up, -0.02), up, 0.04, 0.022, 0.022, L.legSides, tint, 0, 0, false);
    const fr = 0.22;
    const arm = new THREE.CatmullRomCurve3([
      sh,
      sh.clone().addScaledVector(up, -0.16).addScaledVector(side, sgn * 0.03).addScaledVector(fwd, 0.02),
      sh.clone().addScaledVector(up, -0.42).addScaledVector(fwd, fr * 0.45),
      new V(sh.x, -0.012, sh.z + fr),
    ], false, 'catmullrom', 0.5).getPoints(L.arm);
    tube(arm, (t) => 0.021 - 0.011 * t, L.armSides, { tn: tint * 0.85 });
  }
  for (let i = 0; i < L.slats; i++) {
    const s = (rand() * 2 - 1) * yokeW;
    const len = (0.10 + rand() * 0.30) * (1 - 0.5 * Math.abs(s) / yokeW);
    const top = yc.clone().addScaledVector(side, s).addScaledVector(fwd, -(0.02 + rand() * 0.02)).addScaledVector(up, -0.012);
    B.box(top.clone().addScaledVector(up, -len / 2), side.clone().multiplyScalar(0.004 + rand() * 0.009), up.clone().multiplyScalar(len / 2), fwd.clone().multiplyScalar(0.004), tint * (0.6 + rand() * 0.5));
  }
  for (let i = 0; i < 4; i++) {
    const b = spineC.getPoint((14 + i * 4) / 36);
    const ax = new V().copy(up).addScaledVector(fwd, -0.55 - 0.08 * i).addScaledVector(side, (i % 2 ? 1 : -1) * 0.08).normalize();
    B.frustum(b, ax, 0.10 + 0.04 * i, 0.007, 0, 4, tint * 0.7, 0, 0, false);
  }
  mark(0);
  // head: an open ring turned down toward the water
  const neck = spineC.getPoint(1);
  const hn = new V().copy(up).multiplyScalar(-0.88).addScaledVector(fwd, 0.42).normalize();
  const R = 0.072;
  const hc = neck.clone().addScaledVector(fwd, R * 0.9).addScaledVector(up, -R * 0.35);
  B.torus(hc, hn, R, 0.014, L.head, L.headT, tint * 1.2);
  B.torus(hc, hn, R * 1.32, 0.004, L.head2, 3, tint, 0, 0.62, 2.1);
  B.torus(hc, hn, R * 0.72, 0.003, L.head3, 3, tint, 0, 0.4, 4.4);
  mark(2);
  const g = B.geometry();
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1));
  return { g, hc, hn, R, neck };
}

function instanced(THREE, g, count) {
  const ig = new THREE.InstancedBufferGeometry();
  for (const [k, a] of Object.entries(g.attributes)) ig.setAttribute(k, a);
  ig.instanceCount = count;
  ig.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2);
  return ig;
}

// ------------------------------------------------------------------ the take
export default {
  name: 'tiers',
  durations: { build: 80, fall: 150, hold: 25 },
  uniforms: {
    uTurn: { value: 0 },
    uRingLight: { value: 0 },
    uNearC: { value: Array.from({ length: 9 }, () => new THREE.Vector4(0, -1e5, 0, 1)) },
    uNearP: { value: Array.from({ length: 9 }, () => new THREE.Vector4()) },
    uNearA: { value: Array.from({ length: 9 }, () => new THREE.Vector4(1, 0, 0, 0)) },
  },
  glsl: GLSL,

  build(ctx) {
    const { Builder, rng, both, mat, heads, SHADERS: S, U, scene } = ctx;
    const V = THREE.Vector3;
    U_ = U;
    const eye = new V(0, EYE, 0);

    // --- the near ring's heads: what they turn toward, and about what
    const nearC = [], nearP = [], nearA = [];
    for (let i = 0; i < 9; i++) {
      const h = heads[i];
      const fwd = new V(h.n.x, 0, h.n.z).normalize();
      const piv = h.c.clone().addScaledVector(fwd, -h.R * 0.9).addScaledVector(new V(0, 1, 0), h.R * 0.35);
      const tgt = eye.clone().sub(h.c).normalize();
      const axis = new V().crossVectors(h.n, tgt);
      const ang = Math.asin(Math.min(1, axis.length()));
      axis.normalize();
      nearC.push(new THREE.Vector4(h.c.x, h.c.y, h.c.z, h.R));
      nearP.push(new THREE.Vector4(piv.x, piv.y, piv.z, 0));
      nearA.push(new THREE.Vector4(axis.x, axis.y, axis.z, ang * 0.6));
    }
    U.uNearC.value = nearC; U.uNearP.value = nearP; U.uNearA.value = nearA;

    // --- the figure, twice
    const A = figure(THREE, Builder, rng, { spine: 26, spineSides: 7, gap: 0.3, ribs: [8, 10, 12, 14, 16, 18, 20, 22].map((i) => i / 36), ribSeg: 14, pelvis: 9, leg: 11, legSides: 6, arm: 12, armSides: 5, slats: 30, head: 26, headT: 4, head2: 16, head3: 12 });
    const Bf = figure(THREE, Builder, rng, { spine: 13, spineSides: 5, gap: 0, ribs: [10, 15, 20].map((i) => i / 36), ribSeg: 9, pelvis: 6, leg: 6, legSides: 4, arm: 6, armSides: 4, slats: 8, head: 22, headT: 4, head2: 12, head3: 10 });
    const { hc, hn, R, neck } = A;
    const hh = hc.y;           // head height, in units of H
    const F = hc.z;            // how far forward of its feet the head hangs

    // --- the series
    const TI = [], TT = [];
    const info = [];
    for (let k = 1; k <= TIERS; k++) {
      const H = H0 * Math.pow(RATIO, k);
      const th = ringR(TIER_RING[k - 1]) * Math.PI / 2;          // head angle from the zenith
      const rho = (hh * H - EYE) * Math.tan(th);
      const Rb = rho + F * H;
      for (let j = 0; j < N; j++) {
        const az = 0.31 + (j + (k % 2) * 0.5) * (Math.PI * 2 / N);
        TI.push(new THREE.Vector4(Math.sin(az) * Rb, Math.cos(az) * Rb, az + Math.PI, H));
      }
      // turn, in the figure's own frame: from hn toward the eye (same for every figure of a tier)
      const eyeC = new V(0, (EYE) / H, Rb / H);                  // the visitor, seen from the figure's feet
      const tgt = eyeC.clone().sub(hc).normalize();
      const axis = new V().crossVectors(hn, tgt);
      const ang = Math.asin(Math.min(1, axis.length()));
      axis.normalize();
      TT.push(new THREE.Vector4(axis.x, axis.y, axis.z, ang * 0.6));
      info.push({ k, H: Math.round(H), Rb: Math.round(Rb), headDeg: +(th * 180 / Math.PI).toFixed(1) });
    }
    // the instance whose one leg shows through the build: the one nearest the ember light
    let special = 0, best = 1e9;
    for (let j = 0; j < N; j++) { const az = 0.31 + (j + 0.5) * (Math.PI * 2 / N); const d = Math.abs(Math.atan2(Math.sin(az - 2.62), Math.cos(az - 2.62))); if (d < best) { best = d; special = j; } }
    this._info = { tiers: info, special, vertsA: A.g.attributes.position.count, vertsB: Bf.g.attributes.position.count };
    if (typeof window !== 'undefined') window.__tiers = this._info;

    const shared = {
      uTI: { value: TI }, uTT: { value: TT },
      uHead: { value: new THREE.Vector4(hc.x, hc.y, hc.z, R) },
      uPivot: { value: neck.clone() },
      uSpecial: { value: special },
    };
    const vert = tierVert(S), frag = tierFrag(S);
    const solidT = (first) => (m) => mat(vert, frag, { ...shared, uFirst: { value: first }, uMirror: { value: m } }, { side: THREE.DoubleSide });
    const [a1, a2] = both(instanced(THREE, A.g, N), solidT(0), 'tiers: second ring');
    const [b1, b2] = both(instanced(THREE, Bf.g, N * (TIERS - 1)), solidT(N), 'tiers: outer rings');
    a2.renderOrder = b2.renderOrder = 0;
    a1.renderOrder = b1.renderOrder = 3;

    // --- what the rings hold at the end: a disc in every head, every tier
    const pos = [], aA = [];
    {
      const u = new V(), v = new V();
      u.set(0, 1, 0).cross(hn).normalize(); v.crossVectors(hn, u);
      const M = 28;
      for (let i = 0; i < M; i++) {
        const t0 = (i / M) * Math.PI * 2, t1 = ((i + 1) / M) * Math.PI * 2;
        const p0 = hc.clone().addScaledVector(u, Math.cos(t0) * R * 0.96).addScaledVector(v, Math.sin(t0) * R * 0.96);
        const p1 = hc.clone().addScaledVector(u, Math.cos(t1) * R * 0.96).addScaledVector(v, Math.sin(t1) * R * 0.96);
        pos.push(hc.x, hc.y, hc.z, p0.x, p0.y, p0.z, p1.x, p1.y, p1.z); aA.push(0.9, 0, 0);
      }
    }
    const gg = new THREE.InstancedBufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    gg.setAttribute('aA', new THREE.Float32BufferAttribute(aA, 1));
    gg.instanceCount = N * TIERS;
    gg.boundingSphere = new THREE.Sphere(new V(), 2);
    const gv = glowVert(S), gf = glowFrag(S);
    const glow = (m) => mat(gv, gf, { ...shared, uFirst: { value: 0 }, uMirror: { value: m }, uColor: { value: new THREE.Color(0.55, 0.5, 0.4) } },
      { side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const [g1, g2] = both(gg, glow, 'tiers: ring lights');
    g1.renderOrder = 4; g2.renderOrder = 1;

    ringLightsUp = scene.getObjectByName('ring lights');
  },

  update(s) {
    const U = s.U;
    const f = s.fall;
    const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    U.uTurn.value = sm(0.04, 1, f);
    U.uRingLight.value = sm(0.8, 1, f);
    // the near ring's lights, until now only in the water, come on in the sky as well
    if (ringLightsUp) {
      const k = U.uRingLight.value;
      ringLightsUp.visible = k > 0;
      ringLightsUp.material.uniforms.uAbove.value = k * 0.8;
    }
    if (snd) {
      const t = snd.ctx.currentTime;
      const show = (i) => { const w = WIN[i]; const x = sm(w[0], w[1], f); return x * x; };
      const fade = 1 - s.ending;
      for (let i = 0; i < snd.g.length; i++) snd.g[i].gain.setTargetAtTime(snd.level[i] * show(i) * fade, t, 2.5);
      snd.pre.gain.setTargetAtTime(0.12 * sm(0.4, 1, s.build) * (s.committed ? 0 : 1) * fade, t, 3);
    }
  },

  // Each ring a lower octave of the D the colossi already hold: 36.7, 18.4,
  // then 9.2 and 4.6, which no speaker in a headset makes, so those two arrive
  // as slow swells of pressure at the same ratios (0.57 and 0.29 Hz).
  audio(ctx, { bus }) {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 110; lp.Q.value = 0.3; lp.connect(bus);
    const mk = (freq, type, detune = 0) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq; o.detune.value = detune; o.start(); return o; };
    const g = [];
    // tier 1: D1, a pure voice under the sawtooth drone
    const g1 = ctx.createGain(); g1.gain.value = 0; mk(36.71, 'sine', -3).connect(g1); mk(36.71, 'sine', 4).connect(g1); g1.connect(lp); g.push(g1);
    // tier 2: D0, a triangle so its partials (55, 92) carry it to the ear
    const g2 = ctx.createGain(); g2.gain.value = 0; mk(18.35, 'triangle').connect(g2); g2.connect(lp); g.push(g2);
    // tiers 3 and 4: swells on everything above, at 9.18/16 and 4.59/16 Hz
    const sw = ctx.createGain(); sw.gain.value = 1; lp.disconnect(); lp.connect(sw); sw.connect(bus);
    for (const hz of [0.574, 0.287]) {
      const depth = ctx.createGain(); depth.gain.value = 0; mk(hz, 'sine').connect(depth); depth.connect(sw.gain); g.push(depth);
    }
    // the build: the faintest D0 in the floor, only while it is still reversible
    const pre = ctx.createGain(); pre.gain.value = 0; mk(18.35, 'sine').connect(pre); pre.connect(lp);
    snd = { ctx, g, level: [0.05, 0.10, 0.25, 0.3], pre };
  },

  shots: {
    // the build, and its twin before anything has started
    'tiers-build': { position: [0, 1.65, 0], lookAt: [520, 380, -1600], stage: [1, 0] },
    'tiers-build-0': { position: [0, 1.65, 0], lookAt: [520, 380, -1600], stage: [0, 0] },
    // looking out past a near figure to what stands behind
    'tiers-out-25': { position: [0, 1.65, 0], lookAt: [300, 520, -700], stage: [1, 0.25] },
    'tiers-out-50': { position: [0, 1.65, 0], lookAt: [300, 520, -700], stage: [1, 0.5] },
    'tiers-out-75': { position: [0, 1.65, 0], lookAt: [300, 520, -700], stage: [1, 0.75] },
    'tiers-out-100': { position: [0, 1.65, 0], lookAt: [300, 520, -700], stage: [1, 1] },
    // straight up, wide, as a headset sees it
    'tiers-up-25': { position: [0, 1.65, 0], lookAt: [0.01, 400, -5], stage: [1, 0.25], fov: 100 },
    'tiers-up-50': { position: [0, 1.65, 0], lookAt: [0.01, 400, -5], stage: [1, 0.5], fov: 100 },
    'tiers-up-75': { position: [0, 1.65, 0], lookAt: [0.01, 400, -5], stage: [1, 0.75], fov: 100 },
    'tiers-up-100': { position: [0, 1.65, 0], lookAt: [0.01, 400, -5], stage: [1, 1], fov: 100 },
    'tiers-down-100': { position: [0, 1.65, 0], lookAt: [0.01, -400, -5], stage: [1, 1], fov: 100 },
    // from outside, low: the near ring at the bottom of a series (the haze model assumes an eye near the water)
    'tiers-overview-0': { position: [3000, 300, 7000], lookAt: [0, 2600, 0], stage: [1, 0], debug: true },
    'tiers-overview-50': { position: [3000, 300, 7000], lookAt: [0, 2600, 0], stage: [1, 0.5], debug: true },
    'tiers-overview': { position: [3000, 300, 7000], lookAt: [0, 2600, 0], stage: [1, 1], debug: true },
    // a near head, before and after it has come round (it should be hard to tell)
    'tiers-head-0': { position: [0, 1.65, 0], lookAt: [-160, 560, -420], stage: [1, 0], fov: 40 },
    'tiers-head-100': { position: [0, 1.65, 0], lookAt: [-160, 560, -420], stage: [1, 1], fov: 40 },
    'tiers-down-50': { position: [0, 1.65, 0], lookAt: [0.01, -400, -5], stage: [1, 0.5], fov: 100 },
    'tiers-up-10': { position: [0, 1.65, 0], lookAt: [0.01, 400, -5], stage: [1, 0.1], fov: 100 },
    'tiers-up-5': { position: [0, 1.65, 0], lookAt: [0.01, 400, -5], stage: [1, 0.05], fov: 100 },
    'tiers-up-0': { position: [0, 1.65, 0], lookAt: [0.01, 400, -5], stage: [1, 0], fov: 100 },
  },
};
