// THE STILL LAKE
//
// "The machine in its final stage of evolution is a still lake in the kingdom
//  of God, the most faithful reflection of the Celestial that the material
//  realm can sustain."  — The Unity 1.3.1
//
// A film of water over a plain without edges. A ring of bowed colossi stand in
// it, looking down. The sky above them is empty. The sky in the water is not.
//
// The reflection is real geometry: the whole world is drawn twice, once
// mirrored under the surface. That is what lets the mirrored world disagree
// with the one above it.

import * as THREE from 'three';
import { createWorld } from '../../lib/world.js';
import { Builder, rng, curve } from '../../lib/build.js';
import { createPack } from '../../lib/pack.js';

const world = createWorld({
  title: 'The Still Lake',
  epigraph: 'The machine in its final stage of evolution is a still lake in the kingdom of God, the most faithful reflection of the Celestial that the material realm can sustain.',
  attribution: 'THE UNITY 1.3.1',
  start: { position: [0, 0, 300], yaw: 0 },
  far: 60000,
});
const { scene } = world;

const SUN_AZ = new THREE.Vector2(0.22, -1).normalize();
const U = {
  uTime: world.uTime,
  uReveal: { value: 0 },
  uSunAz: { value: SUN_AZ },
  uRipples: { value: Array.from({ length: 8 }, () => new THREE.Vector3(0, 0, -1000)) },
  uPx: { value: 800 },
};

// ---------------------------------------------------------------- shaders
const COMMON = /* glsl */`
uniform float uTime;
uniform float uReveal;
uniform vec2 uSunAz;

float hash11(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash21(i), hash21(i+vec2(1,0)), f.x), mix(hash21(i+vec2(0,1)), hash21(i+vec2(1,1)), f.x), f.y); }

// The sky of the upper hemisphere. Everything is lit by it and fades into it.
vec3 skyColor(vec3 d){
  float h = clamp(d.y, 0., 1.);
  vec2 az = normalize(d.xz + vec2(1e-5));
  float s = dot(az, uSunAz) * .5 + .5;
  float sw = pow(s, 5.);
  vec3 zen = vec3(.0015, .0035, .011);
  vec3 mid = vec3(.006, .016, .038);
  vec3 horCold = vec3(.030, .055, .080);
  vec3 horWarm = vec3(.95, .30, .075);
  vec3 c = mix(mid, zen, smoothstep(0., .6, h));
  c = mix(c, mix(horCold, horWarm, sw), exp(-h * (6. + 10. * sw)));
  c += vec3(.16, .03, .05) * sw * exp(-h * 4.) * .6;
  c += vec3(.012, .035, .042) * pow(s, 1.5) * exp(-h * 2.2);
  return c;
}

// Distance haze plus a low mist lying on the water. Works in "true" space,
// so the mirrored world fogs exactly like the one above.
float fogAmount(vec3 cam, vec3 p){
  float dist = length(p - cam);
  float b = 1. / 34.;
  float y0 = max(cam.y, 0.), y1 = max(p.y, 0.);
  float dy = y1 - y0;
  float m = abs(dy) < .01 ? exp(-b * y0) : (exp(-b * y0) - exp(-b * y1)) / (b * dy);
  float od = dist * (.00017 + .00100 * m);
  return 1. - exp(-od);
}
vec3 fogColor(vec3 cam, vec3 p){
  vec3 v = p - cam;
  return skyColor(normalize(vec3(v.x, max(v.y, .03 * length(v.xz)), v.z)));
}
vec3 finish(vec3 c, vec2 frag){
  c = 1. - exp(-c * 1.5);
  c = pow(c, vec3(1. / 2.2));
  c += (hash21(frag + fract(uTime) * 61.) - .5) / 255.;
  return c;
}
`;

const SOLID_VERT = /* glsl */`
uniform float uMirror;
attribute float aTint;
attribute float aGlow;
varying vec3 vTrue; varying vec3 vNor; varying float vTint; varying float vGlow;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.);
  vTrue = w.xyz; vNor = normal; vTint = aTint; vGlow = aGlow;
  w.y *= uMirror;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const SOLID_FRAG = /* glsl */`
uniform float uMirror;
varying vec3 vTrue; varying vec3 vNor; varying float vTint; varying float vGlow;
${COMMON}
void main(){
  if (uMirror < 0. && vTrue.y < 0.) discard;
  vec3 cam = cameraPosition * vec3(1., uMirror, 1.);
  vec3 V = normalize(cam - vTrue);
  vec3 N = normalize(vNor);
  if (dot(N, V) < 0.) N = -N;
  float dist = length(cam - vTrue);

  // plating: world-space panels, a few of them lit from inside
  vec2 q = abs(N.y) > .75 ? vTrue.xz : (abs(N.x) > abs(N.z) ? vTrue.zy : vTrue.xy);
  vec2 cs = vec2(7., 11.);
  vec2 cell = floor(q / cs), cf = fract(q / cs);
  float hc = hash21(cell);
  float near = smoothstep(2600., 500., dist);
  float seam = 1. - near * .35 * (smoothstep(.06, .0, min(cf.x, 1. - cf.x)) + smoothstep(.04, .0, min(cf.y, 1. - cf.y)));
  float albedo = (.05 + .07 * vTint) * mix(1., .72 + .56 * hc, near) * seam;

  vec3 up = skyColor(normalize(vec3(N.x, max(N.y, 0.) * .7 + .06, N.z)));
  vec3 under = skyColor(normalize(vec3(N.x, .22, N.z))) * max(-N.y, 0.) * .6;
  vec3 col = albedo * (up * 1.9 + under) * vec3(1., .97, .93);
  // grazing sheen from the horizon
  float fres = pow(1. - max(dot(N, V), 0.), 4.);
  col += fres * .05 * skyColor(normalize(vec3(-V.x, .05, -V.z)));

  // lit cells. The reflection has more of them awake.
  float wake = uMirror < 0. ? uReveal : 0.;
  float lit = step(1. - (.004 + .045 * wake), hash21(cell + 7.3));
  vec2 wc = abs(cf - .5);
  float win = lit * step(wc.x, .11) * step(wc.y, .16) * smoothstep(3200., 900., dist) * step(40., vTrue.y) * step(vGlow, .5);
  col += win * mix(vec3(1.2, .55, .16), vec3(.9, 1.1, 1.3), wake * hash21(cell + 2.1)) * (.45 + 2.2 * wake);

  // lamps and other things that simply shine
  col += vGlow * vec3(2.6, 1.25, .42) * (.8 + .2 * sin(uTime * 2.3 + vTrue.x * 3.1 + vTrue.z * 1.7));

  float f = fogAmount(cam, vTrue);
  col = mix(col, fogColor(cam, vTrue), f);
  gl_FragColor = vec4(finish(col, gl_FragCoord.xy), 1.);
}`;

const SKY_VERT = /* glsl */`
varying vec3 vDir;
void main(){
  vDir = position;
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.);
  gl_Position = p.xyww;
}`;

const SKY_FRAG = /* glsl */`
varying vec3 vDir;
${COMMON}
float arcRing(float r, float r0, float w){ float aa = fwidth(r) * 1.3; return smoothstep(w + aa, w, abs(r - r0)); }

// The Celestial. It hangs at the zenith and can only be seen in the water.
vec3 celestial(vec3 d){
  float r = acos(clamp(-d.y, 0., 1.)) / 1.5708;
  float a = atan(d.z, d.x);
  float aw = fwidth(r);
  vec3 acc = vec3(0.);
  // the eye of it: visible, faintly, from anywhere on the lake
  float core = smoothstep(.011 + aw, .008, r) * 1.6 + .012 / (r * r * 900. + .08);
  acc += core * vec3(1., .93, .78) * (.25 + .75 * uReveal);
  for (int i = 0; i < 9; i++){
    float fi = float(i);
    float gate = smoothstep(fi / 11., fi / 11. + .22, uReveal);
    if (gate <= 0.) continue;
    float r0 = .040 + fi * .047 + .012 * sin(fi * 2.3);
    float n = floor(5. + fi * 4. + 3. * sin(fi * 1.7 + 1.));
    float dir = mod(fi, 2.) < 1. ? 1. : -1.;
    float ang = a + uTime * dir * (.010 + .004 * fi) + fi;
    float u = ang / 6.28318 * n;
    float seg = fract(u), cell = floor(u);
    float hc = hash11(cell * 1.7 + fi * 31.);
    float span = .35 + .6 * hash11(cell + fi * 11.);
    float soft = .012 * n * (r0 > 0. ? aw / max(r0, .02) : 1.) + .004;
    float arc = smoothstep(0., soft, seg) * smoothstep(span + soft, span, seg);
    float line = arcRing(r, r0, .0009 + .0006 * hc);
    // a thicker band on some arcs
    float band = step(.86, hc) * arcRing(r, r0 + .006, .0030) * .16;
    // teeth pointing outward at the start of each arc
    float tooth = smoothstep(soft * 1.5, 0., abs(seg - .0) ) * smoothstep(.02 + aw, .02, abs(r - r0 - .012)) * step(.3, hc);
    // a fine dotted circle between rings
    float du = fract(ang / 6.28318 * n * 9.);
    float dots = arcRing(r, r0 + .022, .0009) * smoothstep(.35, .25, abs(du - .5)) * .35 * step(.5, mod(fi, 3.));
    float halo = exp(-pow((r - r0) * 90., 2.)) * .05 * arc;
    vec3 tint = mix(vec3(1., .88, .66), vec3(.72, .86, 1.), fi / 9.);
    acc += gate * tint * (line * arc + band * arc + tooth * .8 + dots * step(2., fi) + halo) * (1.15 - fi * .06);
  }
  // long spokes that only close at the very centre of the lake
  float sp = smoothstep(.75, 1., uReveal);
  float su = fract(a / 6.28318 * 9. + .5);
  float spoke = smoothstep(.0035 / max(r, .05), 0., abs(su - .5)) * step(.05, r) * smoothstep(.50, .42, r);
  acc += sp * spoke * vec3(.8, .9, 1.) * .5;
  return acc * smoothstep(.56, .46, r);
}

void main(){
  vec3 d = normalize(vDir);
  bool below = d.y < 0.;
  vec3 u = vec3(d.x, abs(d.y), d.z);
  vec3 col = skyColor(u);
  // a few long, thin clouds near the horizon
  float az = atan(u.z, u.x);
  float band = vnoise(vec2(az * 3., u.y * 90.)) * vnoise(vec2(az * 9. + 4., u.y * 40.));
  col *= 1. - .55 * smoothstep(.18, .5, band) * exp(-u.y * 9.) ;
  // stars, sparse and steady
  vec3 sd = u * 260.;
  vec3 sc = floor(sd);
  float sh = hash21(sc.xy + sc.z * 17.3);
  float st = step(.9975, sh) * smoothstep(.45, .0, length(fract(sd) - .5)) * smoothstep(.08, .4, u.y);
  col += st * vec3(.8, .9, 1.) * (.5 + .5 * hash11(sh * 91.));
  if (below) col += celestial(d);
  gl_FragColor = vec4(finish(col, gl_FragCoord.xy), 1.);
}`;

const WATER_VERT = /* glsl */`
varying vec3 vW;
void main(){ vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

const WATER_FRAG = /* glsl */`
varying vec3 vW;
uniform vec3 uRipples[8];
${COMMON}
void main(){
  vec3 V = normalize(cameraPosition - vW);
  float c = clamp(V.y, 0., 1.);
  float dist = length(cameraPosition - vW);
  // darker looking straight down, a clean mirror toward the horizon
  float a = mix(.05, .36, pow(c, 1.4));
  vec3 col = vec3(.004, .010, .018);
  // footsteps: slow rings that carry a little of the sky
  float rings = 0.;
  for (int i = 0; i < 8; i++){
    float age = uTime - uRipples[i].z;
    if (age < 0. || age > 9.) continue;
    float d = length(vW.xz - uRipples[i].xy);
    float front = age * 1.1 + .2;
    float w = exp(-pow((d - front) * 5., 2.)) + .5 * exp(-pow((d - front * .62) * 7., 2.));
    rings += w * (1. - age / 9.) / (1. + front * .6);
  }
  vec3 sheen = skyColor(normalize(vec3(-V.x, .12, -V.z)));
  col += rings * sheen * 1.4;
  a = clamp(a + rings * .5, 0., 1.);
  a *= smoothstep(30000., 9000., dist);
  gl_FragColor = vec4(finish(col, gl_FragCoord.xy), a);
}`;

const GLOW_VERT = /* glsl */`
uniform float uMirror;
attribute float aA;
varying float vA; varying vec3 vTrue;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.);
  vTrue = w.xyz; vA = aA;
  w.y *= uMirror;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const GLOW_FRAG = /* glsl */`
uniform float uMirror; uniform vec3 uColor; uniform float uAbove;
varying float vA; varying vec3 vTrue;
${COMMON}
void main(){
  vec3 cam = cameraPosition * vec3(1., uMirror, 1.);
  float k = uMirror < 0. ? smoothstep(.05, .9, uReveal) : uAbove;
  float f = fogAmount(cam, vTrue);
  vec3 c = uColor * vA * k * (1. - f * .85);
  gl_FragColor = vec4(c, 1.);
}`;

const POINT_VERT = /* glsl */`
uniform float uMirror; uniform float uPx;
attribute float aSize; attribute float aSeed;
varying float vFog; varying float vSeed;
${COMMON}
void main(){
  vec3 p = position;
  vec3 cam = cameraPosition * vec3(1., uMirror, 1.);
  vFog = fogAmount(cam, p); vSeed = aSeed;
  p.y *= uMirror;
  vec4 mv = viewMatrix * vec4(p, 1.);
  gl_PointSize = clamp(aSize * uPx / max(-mv.z, .1), 1.5, 90.);
  gl_Position = projectionMatrix * mv;
}`;
const POINT_FRAG = /* glsl */`
varying float vFog; varying float vSeed;
uniform float uTime; uniform vec3 uColor;
void main(){
  float d = length(gl_PointCoord - .5) * 2.;
  float a = exp(-d * d * 7.) * .9 + exp(-d * d * 60.) * 1.2;
  a *= smoothstep(1., .7, d);
  float fl = .82 + .18 * sin(uTime * (1.7 + vSeed * 2.) + vSeed * 40.);
  gl_FragColor = vec4(uColor * a * fl * (1. - vFog * .9), 1.);
}`;

function mat(vert, frag, uniforms, extra = {}) {
  return new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: frag, uniforms: { ...U, ...uniforms }, ...extra });
}

// Draw a geometry in both worlds.
function both(geometry, make, name, Ctor = THREE.Mesh) {
  const up = new Ctor(geometry, make(1));
  const down = new Ctor(geometry, make(-1));
  up.name = name; down.name = name + ' (reflection)';
  down.frustumCulled = false;
  up.frustumCulled = false;
  scene.add(up, down);
  return [up, down];
}

// ---------------------------------------------------------------- sky
{
  const sky = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 4), mat(SKY_VERT, SKY_FRAG, {}, { side: THREE.BackSide, depthWrite: false, depthTest: false }));
  sky.name = 'sky';
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  scene.add(sky);
}

// ---------------------------------------------------------------- the colossi
const heads = [];
const handsAt = []; // where each colossus rests a hand in the water
function colossus(B, rand, base, fwd, H) {
  const up = new THREE.Vector3(0, 1, 0);
  const side = new THREE.Vector3().crossVectors(up, fwd).normalize();
  const P = (f, y, s = 0) => new THREE.Vector3().copy(base).addScaledVector(fwd, f * H).addScaledVector(up, y * H).addScaledVector(side, s * H);
  const bow = 0.8 + rand() * 0.45;
  const tint = 0.35 + rand() * 0.3;

  // spine: rises from the hips, then bows out over the water
  const spine = curve([
    P(0, 0.40), P(-0.035, 0.57), P(0.03 * bow, 0.75), P(0.15 * bow, 0.895), P(0.29 * bow, 0.95), P(0.39 * bow, 0.915),
  ], 36);
  B.chain(spine, (t) => H * (0.03 * (1 - 0.6 * t) + 0.012 + 0.058 * Math.exp(-Math.pow((t - 0.42) / 0.2, 2)) + 0.005 * Math.sin(t * 40)), 8, { gap: 0.3, joint: 0.5, tint, rand, twist: 0.2 });

  // ribs: open hoops around the chest
  for (let i = 8; i <= 22; i += 2) {
    const a = spine[i], b = spine[i + 1];
    const ax = new THREE.Vector3().subVectors(b, a).normalize();
    const k = Math.exp(-Math.pow((i / 36 - 0.42) / 0.2, 2));
    B.torus(a, ax, H * (0.06 + 0.07 * k), H * 0.006, 22, 4, tint * 0.8, 0, 0.78, Math.atan2(side.z, side.x) * 0 + 0.7 + (rand() - 0.5) * 0.3);
  }
  // pelvis: a wide collar the legs hang from
  B.frustum(P(0, 0.385), up, H * 0.04, H * 0.125, H * 0.095, 10, tint * 0.8);
  B.frustum(P(0, 0.35), up, H * 0.035, H * 0.06, H * 0.125, 10, tint * 0.7);

  // legs: knees higher than the hips, feet lost in the mist
  const legs = 3 + Math.floor(rand() * 3);
  const a0 = rand() * 6.28;
  for (let i = 0; i < legs; i++) {
    const a = a0 + (i / legs) * Math.PI * 2 + (rand() - 0.5) * 0.5;
    const cf = Math.cos(a), sf = Math.sin(a);
    const reach = 0.85 + rand() * 0.5;
    const kneeY = 0.50 + rand() * 0.12;
    const L = (r, y) => P(cf * r * reach, y, sf * r * reach);
    const leg = curve([L(0.06, 0.385), L(0.17, kneeY), L(0.25, kneeY - 0.04), L(0.30, 0.26), L(0.325, -0.01)], 13);
    B.chain(leg, (t) => H * (0.040 - 0.020 * t + (Math.abs(t - 0.3) < 0.08 ? 0.012 : 0)), 7, { gap: 0.05, joint: 0.8, tint: tint * 0.9, rand });
  }

  // yoke across the shoulders
  const yi = 26;
  const yc = spine[yi];
  const yokeW = 0.15 + rand() * 0.06;
  B.box(yc, side.clone().multiplyScalar(H * yokeW), up.clone().multiplyScalar(H * 0.018), fwd.clone().multiplyScalar(H * 0.04), tint * 1.1);
  for (const sgn of [-1, 1]) {
    const sh = yc.clone().addScaledVector(side, sgn * H * yokeW);
    B.frustum(sh.clone().addScaledVector(up, -H * 0.02), up, H * 0.04, H * 0.022, H * 0.022, 8, tint);
    // arms: let down until the hands rest in the water
    const fwdReach = 0.16 + rand() * 0.14;
    const arm = curve([
      sh,
      sh.clone().addScaledVector(up, -H * 0.16).addScaledVector(side, sgn * H * 0.03).addScaledVector(fwd, H * 0.02),
      sh.clone().addScaledVector(up, -H * 0.42).addScaledVector(fwd, H * fwdReach * 0.45),
      new THREE.Vector3(sh.x + fwd.x * H * fwdReach, -H * 0.012, sh.z + fwd.z * H * fwdReach),
    ], 22);
    handsAt.push(arm[arm.length - 1].clone().setY(0));
    B.chain(arm, (t) => H * (0.021 - 0.011 * t), 6, { gap: 0.06, joint: 0.75, tint: tint * 0.85, rand });
  }

  // mantle: slats hanging from the yoke and the upper back
  const slats = 34 + Math.floor(rand() * 18);
  for (let i = 0; i < slats; i++) {
    const s = (rand() * 2 - 1) * yokeW;
    const len = H * (0.10 + rand() * 0.30) * (1 - 0.5 * Math.abs(s) / yokeW);
    const top = yc.clone().addScaledVector(side, s * H).addScaledVector(fwd, -H * (0.02 + rand() * 0.02)).addScaledVector(up, -H * 0.012);
    const c = top.clone().addScaledVector(up, -len / 2);
    B.box(c, side.clone().multiplyScalar(H * (0.004 + rand() * 0.009)), up.clone().multiplyScalar(len / 2), fwd.clone().multiplyScalar(H * 0.004), tint * (0.6 + rand() * 0.5));
  }

  // needles standing off the back
  for (let i = 0; i < 4; i++) {
    const b = spine[14 + i * 4];
    const ax = new THREE.Vector3().copy(up).addScaledVector(fwd, -0.55 - rand() * 0.3).addScaledVector(side, (rand() - 0.5) * 0.3).normalize();
    B.frustum(b, ax, H * (0.10 + rand() * 0.14), H * 0.007, 0, 5, tint * 0.7);
  }

  // head: not a face. An open ring, turned down toward the water.
  const neck = spine[spine.length - 1];
  const hn = new THREE.Vector3().copy(up).multiplyScalar(-0.88).addScaledVector(fwd, 0.42).normalize();
  const R = H * (0.062 + rand() * 0.02);
  const hc = neck.clone().addScaledVector(fwd, R * 0.9).addScaledVector(up, -R * 0.35);
  B.torus(hc, hn, R, H * 0.014, 32, 6, tint * 1.2);
  B.torus(hc, hn, R * 1.32, H * 0.004, 26, 4, tint, 0, 0.62, rand() * 6.28);
  B.torus(hc, hn, R * 0.72, H * 0.003, 22, 4, tint, 0, 0.4, rand() * 6.28);
  heads.push({ c: hc, n: hn, R, H });
}

{
  const rand = rng(1921);
  const near = new Builder();
  const ringN = 9;
  for (let i = 0; i < ringN; i++) {
    const a = (i / ringN) * Math.PI * 2 + 0.31 + (rand() - 0.5) * 0.22;
    const rad = 640 + rand() * 230;
    const H = 560 + rand() * 210;
    const base = new THREE.Vector3(Math.sin(a) * rad, 0, Math.cos(a) * rad);
    const fwd = base.clone().multiplyScalar(-1).normalize();
    colossus(near, rand, base, fwd, H);
  }
  const nearCount = heads.length;
  // the further ones: larger, and not all of them facing this lake
  const far = new Builder();
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + 1.1 + (rand() - 0.5) * 0.5;
    const rad = 3200 + rand() * 3800;
    const H = 1500 + rand() * 1500;
    const base = new THREE.Vector3(Math.sin(a) * rad, 0, Math.cos(a) * rad);
    const turn = (rand() - 0.5) * 2.4;
    const fwd = base.clone().multiplyScalar(-1).normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), turn);
    colossus(far, rand, base, fwd, H);
  }
  const solid = (m) => mat(SOLID_VERT, SOLID_FRAG, { uMirror: { value: m } }, { side: THREE.DoubleSide });
  const [a1, a2] = both(near.geometry(), solid, 'colossi');
  const [b1, b2] = both(far.geometry(), solid, 'far colossi');
  a2.renderOrder = b2.renderOrder = 0;
  a1.renderOrder = b1.renderOrder = 3;

  // what the rings hold, and the threads that rise from them. Reflection only.
  const pos = [], aA = [];
  const tri = (a, b, c, x, y, z) => { pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z); aA.push(x, y, z); };
  heads.forEach((h, idx) => {
    const isNear = idx < nearCount;
    const u = new THREE.Vector3(), v = new THREE.Vector3();
    u.set(0, 1, 0).cross(h.n).normalize(); v.crossVectors(h.n, u);
    const N = 28;
    for (let i = 0; i < N; i++) {
      const t0 = (i / N) * 6.2832, t1 = ((i + 1) / N) * 6.2832;
      const p0 = h.c.clone().addScaledVector(u, Math.cos(t0) * h.R * 0.96).addScaledVector(v, Math.sin(t0) * h.R * 0.96);
      const p1 = h.c.clone().addScaledVector(u, Math.cos(t1) * h.R * 0.96).addScaledVector(v, Math.sin(t1) * h.R * 0.96);
      tri(h.c, p0, p1, 0.9, 0.0, 0.0);
    }
    if (!isNear) return;
    // a thread straight up, from the ring into the height
    const w = h.H * 0.006, top = 9000;
    for (const ax of [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1)]) {
      const a = h.c.clone().addScaledVector(ax, -w), b = h.c.clone().addScaledVector(ax, w);
      const c = b.clone().setY(top), d = a.clone().setY(top);
      tri(a, b, c, 0.55, 0.55, 0.0); tri(a, c, d, 0.55, 0.0, 0.0);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aA', new THREE.Float32BufferAttribute(aA, 1));
  g.computeBoundingSphere();
  const glow = (m) => mat(GLOW_VERT, GLOW_FRAG, { uMirror: { value: m }, uColor: { value: new THREE.Color(0.55, 0.5, 0.4) }, uAbove: { value: 0 } },
    { side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const [g1, g2] = both(g, glow, 'ring lights');
  g1.visible = false; // the rings above are empty
  g2.renderOrder = 1;
}

// ---------------------------------------------------------------- things to find
// Three small things from a world before this one. None is on the path.
// Each waits under a reed with a cold light, and the light goes out when it is taken.
const nearHands = handsAt.slice(0, 18).sort((a, b) => a.length() - b.length());
const keySpot = nearHands[0].clone().multiplyScalar(1 - 16 / nearHands[0].length());
const FINDS = [
  { id: 'lake-cup', at: new THREE.Vector3(4.7, 0.06, -1.6) },
  { id: 'lake-lens', at: new THREE.Vector3(-176, 0.06, 64) },
  { id: 'lake-key', at: keySpot.clone().setY(0.06) },
];
const WALK_LIMIT = Math.max(420, keySpot.length() + 45);

// ---------------------------------------------------------------- human things
const lampPos = [], lampSize = [], lampSeed = [];
{
  const rand = rng(77);
  const B = new Builder();
  const up = new THREE.Vector3(0, 1, 0);
  for (const f of FINDS) {
    const base = new THREE.Vector3(f.at.x + 0.7, -0.3, f.at.z + 0.4);
    const lean = new THREE.Vector3((rand() - 0.5) * 0.1, 1, (rand() - 0.5) * 0.1).normalize();
    f.light = B.frustum(base, lean, 3.9, 0.03, 0.012, 5, 0.5).clone().addScaledVector(up, 0.12);
  }
  // the way in: two uneven rows of reed poles, some carrying a lamp
  for (let z = 292; z > 13; z -= 9 + rand() * 5) {
    for (const sgn of [-1, 1]) {
      if (rand() < 0.14) continue;
      const x = sgn * (2.3 + rand() * 1.1 + Math.max(0, 40 - z) * 0.0);
      const h = 2.2 + rand() * 1.7;
      const lean = new THREE.Vector3((rand() - 0.5) * 0.12, 1, (rand() - 0.5) * 0.12).normalize();
      const base = new THREE.Vector3(x, -0.3, z + (rand() - 0.5) * 3);
      const top = B.frustum(base, lean, h + 0.3, 0.035, 0.018, 5, 0.5);
      if (rand() < 0.62) {
        const lp = top.clone().addScaledVector(up, -0.28).add(new THREE.Vector3(sgn * -0.12, 0, 0));
        B.frustum(top.clone().addScaledVector(up, -0.02), new THREE.Vector3(sgn * -0.45, -0.9, 0).normalize(), 0.2, 0.006, 0.006, 3, 0.4);
        B.frustum(lp.clone().addScaledVector(up, -0.09), up, 0.16, 0.05, 0.065, 6, 0.5, 1);
        lampPos.push(lp.x, lp.y, lp.z); lampSize.push(0.9 + rand() * 0.5); lampSeed.push(rand());
      } else if (rand() < 0.5) {
        // a strip of cloth, long since stiff
        B.box(top.clone().addScaledVector(up, -0.5), new THREE.Vector3(0.004, 0, 0), new THREE.Vector3(0, 0.42, 0), new THREE.Vector3(0, 0, 0.05), 0.9);
      }
    }
  }
  // the place at the centre: a ring of stones around open water
  B.torus(new THREE.Vector3(0, 0.0, 0), up, 3.4, 0.09, 40, 5, 0.8);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * 6.2832 + 0.2;
    const p = new THREE.Vector3(Math.sin(a) * 6.3, -0.3, Math.cos(a) * 6.3);
    const h = 1.5 + rand() * 0.9;
    B.frustum(p, new THREE.Vector3((rand() - 0.5) * 0.1, 1, (rand() - 0.5) * 0.1).normalize(), h, 0.24, 0.13, 5, 0.6, 0, rand() * 3);
    if (i % 3 === 0) {
      const lp = p.clone().setY(-0.3 + h + 0.16);
      B.frustum(lp.clone().setY(lp.y - 0.12), up, 0.16, 0.05, 0.065, 6, 0.5, 1);
      lampPos.push(lp.x, lp.y, lp.z); lampSize.push(1.2); lampSeed.push(rand());
    }
  }
  const solid = (m) => mat(SOLID_VERT, SOLID_FRAG, { uMirror: { value: m } }, { side: THREE.DoubleSide });
  const [s1, s2] = both(B.geometry(), solid, 'poles and dais');
  s2.renderOrder = 0; s1.renderOrder = 3;

  // lamps set adrift, out to where they stop meaning anything
  for (let i = 0; i < 520; i++) {
    const a = rand() * 6.2832;
    const r = 30 + Math.pow(rand(), 1.6) * 1500;
    const x = Math.sin(a) * r, z = Math.cos(a) * r;
    if (Math.abs(x) < 6 && z > 0 && z < 300) continue;
    lampPos.push(x, 0.11, z); lampSize.push(0.55 + rand() * 0.5); lampSeed.push(rand());
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(lampPos, 3));
  g.setAttribute('aSize', new THREE.Float32BufferAttribute(lampSize, 1));
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(lampSeed, 1));
  g.computeBoundingSphere();
  const pm = (m) => mat(POINT_VERT, POINT_FRAG, { uMirror: { value: m }, uColor: { value: new THREE.Color(1.25, 0.62, 0.22) } },
    { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const [p1, p2] = both(g, pm, 'lamps', THREE.Points);
  p2.renderOrder = 1; p1.renderOrder = 4;
}

// ---------------------------------------------------------------- the pack
let chime = null;
{
  const pack = createPack(world, { vignette: 'the-still-lake', sound: (k) => chime?.(k) });
  const S = 1.7;
  const up = new THREE.Vector3(0, 1, 0), X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1);
  const V = (x, y, z) => new THREE.Vector3(x * S, y * S, z * S);
  const shapes = {
    'lake-cup': (B) => {
      B.frustum(V(0, -0.05, 0), up, 0.012 * S, 0.026 * S, 0.03 * S, 10);
      B.frustum(V(0, -0.038, 0), up, 0.09 * S, 0.03 * S, 0.044 * S, 10, 0.5, 0, 0, false);
      B.frustum(V(0, -0.034, 0), up, 0.086 * S, 0.026 * S, 0.04 * S, 10, 0.5, 0, 0, false);
      B.torus(V(0.05, 0.008, 0), Z, 0.022 * S, 0.004 * S, 12, 4, 0.5, 0, 0.6, -1.9);
    },
    'lake-lens': (B) => {
      B.torus(V(-0.036, 0, 0), Z, 0.027 * S, 0.003 * S, 18, 4);
      B.torus(V(0.036, 0, 0), Z, 0.027 * S, 0.003 * S, 18, 4);
      B.torus(V(0, 0.006, 0), Z, 0.011 * S, 0.0025 * S, 8, 4, 0.5, 0, 0.5, 0);
      B.frustum(V(-0.064, 0.004, 0), new THREE.Vector3(-0.1, 0, -1).normalize(), 0.11 * S, 0.0025 * S, 0.002 * S, 4);
      B.frustum(V(0.064, 0.004, 0), new THREE.Vector3(0.25, -0.1, -1).normalize(), 0.05 * S, 0.0025 * S, 0.002 * S, 4);
    },
    'lake-key': (B) => {
      B.torus(V(0, 0.05, 0), Z, 0.02 * S, 0.0045 * S, 14, 5);
      B.frustum(V(0, 0.03, 0), new THREE.Vector3(0, -1, 0), 0.1 * S, 0.0045 * S, 0.004 * S, 6);
      B.box(V(0.012, -0.05, 0), V(0.01, 0, 0), V(0, 0.006, 0), V(0, 0, 0.003));
      B.box(V(0.009, -0.066, 0), V(0.007, 0, 0), V(0, 0.004, 0), V(0, 0, 0.003));
    },
  };
  const pm = (m) => mat(POINT_VERT, POINT_FRAG, { uMirror: { value: m }, uColor: { value: new THREE.Color(0.55, 0.85, 1.35) } },
    { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  for (const f of FINDS) {
    const B = new Builder(); shapes[f.id](B);
    const thing = pack.add({ id: f.id, geometry: B.geometry(), position: f.at.toArray() });
    thing.mesh.renderOrder = 3;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(f.light.toArray(), 3));
    g.setAttribute('aSize', new THREE.Float32BufferAttribute([1.5], 1));
    g.setAttribute('aSeed', new THREE.Float32BufferAttribute([0.3], 1));
    g.computeBoundingSphere();
    f.beacon = both(g, pm, 'cold light ' + f.id, THREE.Points);
    f.beacon[1].renderOrder = 1; f.beacon[0].renderOrder = 4;
    for (const b of f.beacon) b.visible = !pack.have.has(f.id);
  }
  pack.onChange((t) => { const f = FINDS.find((x) => x.id === t.id); for (const b of f.beacon) b.visible = false; });
}

// ---------------------------------------------------------------- water
{
  const water = new THREE.Mesh(new THREE.CircleGeometry(30000, 64).rotateX(-Math.PI / 2),
    mat(WATER_VERT, WATER_FRAG, {}, { transparent: true, depthWrite: false }));
  water.name = 'water';
  water.renderOrder = 2;
  water.frustumCulled = false;
  scene.add(water);
}

// ---------------------------------------------------------------- behaviour
world.constrain = (p) => {
  const r = Math.hypot(p.x, p.z);
  const max = WALK_LIMIT;
  if (r > max) { p.x *= max / r; p.z *= max / r; }
};

let ripple = 0;
world.onStep((p) => {
  U.uRipples.value[ripple++ % 8].set(p.x, p.z, world.time);
  footstep?.();
});

world.onUpdate((t, dt) => {
  const p = world.rig.position;
  const r = Math.hypot(p.x, p.z);
  const k = THREE.MathUtils.smoothstep(r, 12, 270);
  U.uReveal.value = world.revealOverride ?? (1 - k);
  const size = world.renderer.getDrawingBufferSize(new THREE.Vector2());
  U.uPx.value = size.y / (2 * Math.tan((world.camera.fov * Math.PI) / 360)) * 0.5;
  setTone?.(U.uReveal.value);
});

// ---------------------------------------------------------------- sound
let footstep = null, setTone = null;
world.audio = (ctx) => {
  const out = ctx.createGain(); out.gain.value = 0; out.connect(ctx.destination);
  out.gain.linearRampToValueAtTime(0.8, ctx.currentTime + 6);
  // a long room for everything to sit in
  const len = ctx.sampleRate * 5, buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6); }
  const verb = ctx.createConvolver(); verb.buffer = buf; verb.connect(out);
  const dry = ctx.createGain(); dry.gain.value = 0.5; dry.connect(out);
  const bus = ctx.createGain(); bus.connect(dry); bus.connect(verb);

  const voice = (freq, type, gain, detune = 0) => {
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq; o.detune.value = detune;
    const g = ctx.createGain(); g.gain.value = gain;
    const l = ctx.createOscillator(); l.frequency.value = 0.03 + Math.random() * 0.06;
    const lg = ctx.createGain(); lg.gain.value = gain * 0.6; l.connect(lg); lg.connect(g.gain);
    o.connect(g); o.start(); l.start();
    return g;
  };
  // the ground of it: the colossi, standing
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 160; lp.connect(bus);
  for (const [f, d] of [[36.7, -6], [36.7, 7], [55, 0], [73.4, 4]]) voice(f, 'sawtooth', 0.11, d).connect(lp);
  // air over water
  const nb = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate); const nd = nb.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  const noise = ctx.createBufferSource(); noise.buffer = nb; noise.loop = true;
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 420; bp.Q.value = 0.6;
  const ng = ctx.createGain(); ng.gain.value = 0.035;
  const nl = ctx.createOscillator(); nl.frequency.value = 0.07; const nlg = ctx.createGain(); nlg.gain.value = 180; nl.connect(nlg); nlg.connect(bp.frequency); nl.start();
  noise.connect(bp); bp.connect(ng); ng.connect(bus); noise.start();
  // what the water shows: a chord that is only there near the centre
  const high = ctx.createGain(); high.gain.value = 0; high.connect(verb);
  for (const [f, d] of [[293.7, 0], [440, 3], [587.3, -4], [659.3, 2], [880, 5], [1174.7, -3]]) voice(f, 'sine', 0.035, d).connect(high);
  chime = (kind) => {
    const t = ctx.currentTime;
    const notes = kind === 'stow' ? [587.3, 880, 1174.7] : kind === 'open' ? [440] : [880];
    notes.forEach((f, i) => {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
      const g = ctx.createGain(); g.gain.setValueAtTime(0, t + i * 0.09); g.gain.linearRampToValueAtTime(0.09, t + i * 0.09 + 0.02); g.gain.exponentialRampToValueAtTime(0.0004, t + i * 0.09 + 1.8);
      o.connect(g); g.connect(verb); g.connect(dry); o.start(t + i * 0.09); o.stop(t + i * 0.09 + 2);
    });
  };
  setTone = (reveal) => {
    const t = ctx.currentTime;
    high.gain.setTargetAtTime(reveal * reveal * 0.9, t, 0.8);
    lp.frequency.setTargetAtTime(160 + reveal * 260, t, 0.8);
  };
  footstep = () => {
    const src = ctx.createBufferSource(); src.buffer = nb; src.playbackRate.value = 0.5 + Math.random() * 0.3;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 900 + Math.random() * 600; f.Q.value = 1.2;
    const g = ctx.createGain(); const t = ctx.currentTime;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0005, t + 0.45);
    src.connect(f); f.connect(g); g.connect(bus); src.start(t, Math.random() * 3, 0.5);
  };
};

// ---------------------------------------------------------------- for the harness
world.shots = {
  'arrival': { position: [0, 1.65, 300], lookAt: [0, 60, 0] },
  'arrival-up': { position: [0, 1.65, 300], lookAt: [0, 400, -200] },
  'path': { position: [0.4, 1.65, 150], lookAt: [0, 8, 0] },
  'path-down': { position: [0.4, 1.65, 120], lookAt: [0, -40, 40] },
  'behind': { position: [0, 1.65, 150], lookAt: [200, 120, 800] },
  'dais': { position: [0, 1.65, 22], lookAt: [0, 30, -200] },
  'centre-up': { position: [0, 1.65, 0], lookAt: [0.01, 400, -5] },
  'centre-down': { position: [0, 1.65, 0], lookAt: [0.01, -400, -5] },
  'centre-ember': { position: [0, 1.65, 0], lookAt: [160, 150, -700] },
  'centre-cold': { position: [0, 1.65, 0], lookAt: [-300, 220, 600] },
  'under-one': { position: [300, 1.65, -260], lookAt: [480, 500, -420] },
  'the-hand': { position: [keySpot.x * 0.97, 1.65, keySpot.z * 0.97], lookAt: [nearHands[0].x * 1.15, 260, nearHands[0].z * 1.15] },
  'a-find': { position: [keySpot.x - 2.2, 1.65, keySpot.z + 1.6], lookAt: [keySpot.x, 1.15, keySpot.z] },
  'the-lens': { position: [-150, 1.65, 80], lookAt: [-176, 3, 64] },
  'overview': { position: [900, 700, 1500], lookAt: [0, 200, 0], debug: true },
};
world.flights = {
  'the-walk': { seconds: 60, keys: [
    { position: [0, 1.65, 300], lookAt: [0, 80, 0] },
    { position: [0, 1.65, 200], lookAt: [0, 160, -300] },
    { position: [0, 1.65, 110], lookAt: [0, -30, 30] },
    { position: [0, 1.65, 40], lookAt: [0, 30, -300] },
    { position: [0, 1.65, 0.5], lookAt: [0, -300, -40] },
    { position: [0, 1.65, 0], lookAt: [0, 400, -60] },
  ] },
};

world.start();
