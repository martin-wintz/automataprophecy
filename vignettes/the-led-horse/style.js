// The paint and the line.
//
// THE RULE in shader form: the world is painted (soft greyscale brushwork in world space, dissolving
// into a pale luminous haze with distance) and the beings are drawn (flat tone, an inked edge, a
// single hard shadow step, and hardly any haze at all, so they stay dark marks far off).
//
// Interface (keep it):
//   U                      shared uniforms, the same objects in every material made here:
//                            uTime        seconds (world time; bound by bindStyle(world), which forest.js calls)
//                            uSlip        0..1, how far the rule has slipped
//                            uSlipAt      world-space centre of the slip (Vector3)
//                            uSlipRadius  metres. Inside it painted things go to line and drawn things
//                                         take on paint, scaled by uSlip. The boundary is brushed, not a sphere.
//                            uSwell       0..1, the light swelling (haze lifts, sun patches and shafts bloom)
//                            uFade        0..1, 1 = everything lost in PALE
//                            (also uSun, uBrush, uPale: set here, leave them alone)
//   PALE                   THREE.Color the world fades to; also a good scene.background
//   paintMaterial(opts)    for the world. Works on Mesh and InstancedMesh alike. opts:
//                            tone = 0.5        base paint value, 0 black .. 1 white (before light and haze)
//                            side = FrontSide
//                            instanced         accepted and ignored (three detects InstancedMesh itself)
//                            brush = 1         strength of the brushwork value variation
//                            brushScale = 1    size of the brushwork (bigger number = finer marks)
//                            fog = 1           multiplier on atmospheric fade
//                            sun = 1           how strongly the dappled sun patches light it
//                            ao = 0.35         darkening toward the ground (0 = none)
//                            instVar = 0.35    per-instance tone variation on InstancedMesh
//                            soft = false      true for leaves and other loose cards: both faces shade alike, from the normals given
//                            wrap = 1          how much the haze eats into its turning edges (0 for flat cards)
//                            rim = 1           strength of the rim light on turning edges that face the sun (none on soft or wrap = 0 things)
//                            flat = 0.86, ink = 0.05
//                                              the two tones it takes when slipped to line: the paper it is left as, and the pen
//                                              line round its edge (far off, the line closes over the whole thing)
//   lineMaterial(opts)     for the beings. opts:
//                            tone = 0.12       flat fill value
//                            side = DoubleSide
//                            edge = 0.0        value of the drawn edge (try 0.6 for a chalk edge on a black fill)
//                            rim = 0.5         where the edge starts, 0..1 (higher = thinner line)
//                            lift = 0.12       how much lighter the planes facing the light are (the one shadow step); 0 = pure flat
//                            fog = 0.3         multiplier on atmospheric fade (paint is 1)
//   Both read lib/build.js geometry: position, normal, aTint (0.5 = neutral, multiplies tone by 0.5 + aTint)
//   and aGlow (0..1, pushes toward white). Geometry without those attributes still works (it reads as aTint 0,
//   i.e. half tone).
//
// Also exported, for forest.js and anyone writing a special-case shader that must agree with these:
//   bindStyle(world)       keeps U.uTime in step with world time. Safe to call more than once.
//   LIGHT_DIR              unit Vector3 pointing from the ground toward the sun (ahead, to the right, high)
//   GLSL                   { vertex, common } shader chunks: the shared vertex shader and the fragment
//                          functions haze(), fogAmt(), fogDir(), fogBank(), nearDark(), sunPatch(), slipMask(), hatch(), finish()
//   dapple(x, z)           the sun-patch field at ground level, same numbers the shaders see; > DAPPLE_T is sunlit
//   DAPPLE_T, FOG_K, FOG_FAR
//
// Everything is worked in display values (what the eye sees, 0..1): this is a painting, not a simulation.
// There is no post-processing; fade, swell and grain all happen in each material.

import * as THREE from 'three';
import { rng } from '../../lib/build.js';

export const PALE = new THREE.Color(0.79, 0.79, 0.79);
export const LIGHT_DIR = new THREE.Vector3(0.48, 1.0, -0.62).normalize();

export const FOG_K = 0.0135;   // haze per metre for the drawn beings (they take only a fraction of it: see lineMaterial's fog)
export const FOG_FAR = 185;    // nothing painted survives past this; the forest need not exist beyond it
const FOG_RAMP = 120;
// The paint's own haze is slower to start and quicker to finish than the beings': near things keep their
// blacks, the middle distance steps through clear greys, and the far forest burns out into the light.
const PAINT_K = 0.0128, PAINT_POW = 1.9;
const DAPPLE_SCALE = 1 / 110;  // one tile of the sun-patch field, in 1/metres

// ---------------------------------------------------------------- the brush texture
// One small tileable RGBA texture carries all the brushwork, so marks are mip-mapped and never shimmer:
//   R  soft broad mottling (also the sun-patch field, read at a large scale)
//   G  streaks, long along u: the drag of a brush
//   B  dabs: scattered soft blots, leaf masses
//   A  fine tooth
const BRUSH_SIZE = 256;
function makeBrush() {
  const N = BRUSH_SIZE, rand = rng(90210);
  const lattice = (cx, cy) => { const a = new Float32Array(cx * cy); for (let i = 0; i < a.length; i++) a[i] = rand(); return { a, cx, cy }; };
  const sm = (t) => t * t * (3 - 2 * t);
  const sample = (L, u, v) => {
    const x = u * L.cx, y = v * L.cy, x0 = Math.floor(x), y0 = Math.floor(y), fx = sm(x - x0), fy = sm(y - y0);
    const at = (i, j) => L.a[((j % L.cy + L.cy) % L.cy) * L.cx + ((i % L.cx + L.cx) % L.cx)];
    return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
  };
  const Rl = [lattice(4, 4), lattice(8, 8), lattice(16, 16), lattice(32, 32)];
  const Gl = [lattice(3, 22), lattice(7, 52), lattice(13, 110)];
  const Al = [lattice(64, 64), lattice(128, 128)];
    // dabs: ragged, leaning blots, some cells left empty, the whole field pushed about so nothing sits on a grid
  const cells = (n) => { const p = []; for (let i = 0; i < n * n; i++) p.push([rand(), rand(), rand() < 0.3 ? 0 : 0.4 + 0.6 * rand(), 0.6 + 0.7 * rand(), rand() * Math.PI, 1.2 + 1.3 * rand()]); return { p, n }; };
  const Bl = [cells(7), cells(17)];
  const Wl = [lattice(5, 5), lattice(5, 5), lattice(19, 19)];
  const dabs = (C, u0, v0) => {
    const rag = sample(Wl[2], u0, v0) + 0.5 * sample(Al[0], u0, v0) - 0.75;
    const u = u0 + (sample(Wl[0], u0, v0) - 0.5) * 0.16, v = v0 + (sample(Wl[1], u0, v0) - 0.5) * 0.16;
    const x = u * C.n, y = v * C.n, cx = Math.floor(x), cy = Math.floor(y); let best = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const c = C.p[(((cy + j) % C.n + C.n) % C.n) * C.n + (((cx + i) % C.n + C.n) % C.n)];
      const dx = cx + i + c[0] - x, dy = cy + j + c[1] - y, cs = Math.cos(c[4]), sn = Math.sin(c[4]);
      const d = Math.hypot((dx * cs + dy * sn) * c[5], (dy * cs - dx * sn) / c[5]) / (0.6 * c[3]) * (1 + 0.9 * rag);
      if (d < 1) best = Math.max(best, c[2] * sm(Math.min(1, (1 - d) * 1.6)));
    }
    return best;
  };
  const ch = [0, 1, 2, 3].map(() => new Float32Array(N * N));
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const u = (i + 0.5) / N, v = (j + 0.5) / N, k = j * N + i;
    ch[0][k] = sample(Rl[0], u, v) + 0.5 * sample(Rl[1], u, v) + 0.25 * sample(Rl[2], u, v) + 0.12 * sample(Rl[3], u, v);
    ch[1][k] = 0.5 * sample(Gl[0], u, v) + 0.32 * sample(Gl[1], u, v) + 0.18 * sample(Gl[2], u, v);
    ch[2][k] = Math.max(dabs(Bl[0], u, v), 0.7 * dabs(Bl[1], u, v));
    ch[3][k] = 0.5 * sample(Al[0], u, v) + 0.5 * sample(Al[1], u, v);
  }
  // stretch R, G, A to fill 0..1 around a mean of one half; B is left as drawn
  const data = new Uint8Array(N * N * 4);
  for (const c of [0, 1, 3]) {
    const s = Float32Array.from(ch[c]).sort(), lo = s[Math.floor(s.length * 0.004)], hi = s[Math.floor(s.length * 0.996)];
    for (let k = 0; k < N * N; k++) ch[c][k] = Math.min(1, Math.max(0, (ch[c][k] - lo) / (hi - lo)));
  }
  for (let k = 0; k < N * N; k++) for (let c = 0; c < 4; c++) data[k * 4 + c] = Math.round(ch[c][k] * 255);
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true; tex.anisotropy = 2; tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true; tex.name = 'brush';
  // a high percentile of R: about a twentieth of the ground is in sun
  const r = Array.from(data.filter((_, i) => i % 4 === 0)).sort((a, b) => a - b);
  return { tex, data, threshold: r[Math.floor(r.length * 0.945)] / 255 };
}
const BRUSH = makeBrush();
export const DAPPLE_T = BRUSH.threshold;

/** The sun-patch field on the ground at (x, z): above DAPPLE_T the sun reaches the floor there. Matches the shaders. */
export function dapple(x, z) {
  const N = BRUSH_SIZE, d = BRUSH.data;
  const u = x * DAPPLE_SCALE * N - 0.5, v = z * DAPPLE_SCALE * N - 0.5, i0 = Math.floor(u), j0 = Math.floor(v), fx = u - i0, fy = v - j0;
  const at = (i, j) => d[(((j % N) + N) % N * N + ((i % N) + N) % N) * 4] / 255;
  return (at(i0, j0) * (1 - fx) + at(i0 + 1, j0) * fx) * (1 - fy) + (at(i0, j0 + 1) * (1 - fx) + at(i0 + 1, j0 + 1) * fx) * fy;
}

// ---------------------------------------------------------------- uniforms
export const U = {
  uTime: { value: 0 },
  uSlip: { value: 0 },
  uSlipAt: { value: new THREE.Vector3() },
  uSlipRadius: { value: 40 },
  uSwell: { value: 0 },
  uFade: { value: 0 },
  uSun: { value: LIGHT_DIR },
  uBrush: { value: BRUSH.tex },
  uPale: { value: PALE.r },
};

const bound = new WeakSet();
/** Keep U.uTime in step with the world's clock. forest.js calls this; calling it again does nothing. */
export function bindStyle(world) {
  if (bound.has(world)) return;
  bound.add(world);
  world.onUpdate((t) => { U.uTime.value = t; });
}

// ---------------------------------------------------------------- shader chunks
const f = (n) => (Number.isInteger(n) ? n + '.' : String(n));

const VERTEX = /* glsl */`
attribute float aTint;
attribute float aGlow;
uniform float uInstVar;
varying vec3 vW; varying vec3 vN; varying float vTint; varying float vGlow;
float vhash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main(){
  vec4 p = vec4(position, 1.);
  vec3 n = normal;
  float tint = .5 + aTint;
#ifdef USE_INSTANCING
  p = instanceMatrix * p;
  mat3 im = mat3(instanceMatrix);
  n = im * (n / vec3(dot(im[0], im[0]), dot(im[1], im[1]), dot(im[2], im[2])));
  tint *= 1. + (vhash(instanceMatrix[3].xz) - .5) * uInstVar;
#endif
  vec4 w = modelMatrix * p;
  mat3 mm = mat3(modelMatrix);
  vN = normalize(mm * (n / vec3(dot(mm[0], mm[0]), dot(mm[1], mm[1]), dot(mm[2], mm[2]))));
  vW = w.xyz; vTint = tint; vGlow = aGlow;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const COMMON = /* glsl */`
uniform float uTime, uSlip, uSlipRadius, uSwell, uFade, uPale;
uniform vec3 uSlipAt, uSun;
uniform sampler2D uBrush;
const float DAPPLE_T = ${f(DAPPLE_T)};

float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

// The pale light everything dissolves into, seen in direction d. Brighter toward the sun and upward.
// Toward the sun the distance burns out to white; with your back to it the forest closes in, grey and dim.
float haze(vec3 d){
  float az = dot(d.xz, normalize(uSun.xz));
  float sd = max(dot(d, uSun), 0.);
  float h = .65 + .175 * az + .04 * az * az + .06 * max(d.y, 0.) + .3 * sd * sd * sd * sd;
  return h + uSwell * (.07 + .2 * sd * sd);
}
float fogAmt(float dist){
  float a = 1. - exp(-pow(dist * ${f(PAINT_K)}, ${f(PAINT_POW)}));
  return mix(a, 1., smoothstep(${f(FOG_RAMP)}, ${f(FOG_FAR)}, dist));
}
// The haze lies in banks: some stands sit deep in it and some stand clear, so the trunks come in layers.
// A multiplier on distance, fixed in the world.
float fogBank(vec3 p){
  return .7 + .75 * texture2D(uBrush, p.xz * .0067 + .13).r;
}
// Things close to the eye are pushed down toward black: the dark frame the bright distance is seen through.
float nearDark(float dist){
  return .7 + .3 * smoothstep(3., 34., dist);
}
// Toward the light things are eaten by it: the haze thickens that way.
float fogDir(vec3 V){
  float t = max(dot(normalize(-V.xz + 1e-5), normalize(uSun.xz)), 0.);
  return 1. + .2 * t * t;
}
// 1 where a column of sunlight passes through p. Columns slant along uSun, so a patch on the
// floor, the lit flank of a trunk and the gap in the canopy above all line up.
float sunPatch(vec3 p){
  vec2 g = p.xz - uSun.xz * (p.y / uSun.y);
  return smoothstep(DAPPLE_T - .035, DAPPLE_T + .045, texture2D(uBrush, g * ${f(DAPPLE_SCALE)}).r);
}
// How far the rule has slipped at p, 0..1. A brushed, ragged boundary; arrives stroke by stroke as uSlip rises.
float slipMask(vec3 p){
  float d = distance(p, uSlipAt) / uSlipRadius;
  if (d > 1.45) return 0.;
  vec4 n = texture2D(uBrush, p.xz * .027 + p.y * vec2(.019, .008));
  vec4 n2 = texture2D(uBrush, vec2(p.y * .05 + dot(p.xz, vec2(.03, .02)), dot(p.xz, vec2(-.05, .08))));
  float edge = d + (n.r - .5) * .55 + (n2.g - .5) * .42;
  float m = 1. - smoothstep(.96, 1., edge);
  return m * smoothstep(n2.g * .62, n2.g * .62 + .38, uSlip);
}
// A drawn mark across a flat tone: sparse hatching for things that have gone to line.
float hatch(vec2 uv){
  float g = texture2D(uBrush, uv).g;
  float w = fwidth(g) * 1.2 + .012;
  return smoothstep(.62 - w, .62, g) * (1. - smoothstep(.66, .66 + w, g)) * smoothstep(.2, .05, w);
}
vec4 finish(float v, vec2 frag){
  v = clamp(v, 0., 1.);
  v = mix(v, v * v * (3. - 2. * v), .3);          // a little more contrast everywhere: darks down, lights up
  v += uSwell * .16 * (1. - v);
  v = mix(clamp(v, 0., 1.), uPale, uFade);
  v += (hash21(frag + fract(uTime) * 61.) - .5) * (1.6 / 255.);
  return vec4(vec3(v), 1.);
}
`;

const VARYINGS = /* glsl */`varying vec3 vW; varying vec3 vN; varying float vTint; varying float vGlow;`;

const PAINT_FRAG = /* glsl */`
${VARYINGS}
uniform float uTone, uFog, uBrushAmt, uBrushScale, uSunAmt, uAO, uFlat, uInk, uWrap, uSoft, uRimLight;
${COMMON}
void main(){
  vec3 toCam = cameraPosition - vW;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec3 N = normalize(vN) * (gl_FrontFacing || uSoft > .5 ? 1. : -1.);

  // brushwork, fixed in the world: dragged vertically on upright things, across the ground on flat ones
  vec2 uv = (abs(N.y) > .7 ? vW.xz * .2 : vec2(vW.y * .075, dot(vW.xz, vec2(.8, .6)) * .33)) * uBrushScale;
  vec4 b = texture2D(uBrush, uv);
  float mott = texture2D(uBrush, uv.yx * .37 + .31).r;
  float brush = ((b.g - .5) * .6 + (mott - .5) * 1.5 + (b.a - .5) * .2) * uBrushAmt;

  // soft light: sky from above, a broad glow from the sun's side, no highlight
  vec2 sunXZ = normalize(uSun.xz);
  float facing = dot(N.xz, sunXZ);
  float light = .52 + .2 * N.y + .5 * smoothstep(-.25, 1., facing);
  float v = uTone * vTint * (1. + brush) * light;
  v *= mix(1. - uAO, 1., smoothstep(0., 2.6, vW.y));
  v *= nearDark(dist);
  float sun = sunPatch(vW) * (.25 + .75 * smoothstep(-.3, .5, dot(N, uSun))) * uSunAmt;
  v = mix(v, v * 3. + .3, sun * (1. + .6 * uSwell));
  // rim light: the turning edge on the sun's side catches it, most of all when you look into the light
  float turn = 1. - abs(dot(N, V));
  float into = max(dot(-V.xz, sunXZ), 0.);
  v += uRimLight * turn * turn * turn * smoothstep(-.4, .35, facing) * smoothstep(.8, .4, abs(N.y)) * (.12 + .5 * into * into) * (1. + uSwell) * (.6 + .8 * b.g);
  v = mix(v, 1., vGlow);

  float fogScale = uFog;
  if (uSlip > 0.) {
    // the rule slips: brushwork gone, a flat tone and a drawn edge, and it stands out of the haze
    float s = slipMask(vW);
    // The edge is at least a pen's width on screen, so far-off things close up into single strokes.
    float rim = 1. - abs(dot(N, V));
    float pen = fwidth(rim) * 1.6;
    float line = mix(uFlat, uInk, smoothstep(.6 - pen, .64 - pen * .6, rim));
    v = mix(v, line, s);
    fogScale *= mix(1., .35, s);
  }
  // the haze, which also wraps a little round turning edges so nothing has a cut-out silhouette
  float hz = haze(-V), fd = fogDir(V);
  float wrap = 1. - abs(dot(N, V));
  v = mix(v, hz, wrap * wrap * wrap * (.3 * fd - .12) * uWrap);
  v = mix(v, hz, fogAmt(dist * fogScale * fd * fogBank(vW)));
  gl_FragColor = finish(v, gl_FragCoord.xy);
}`;

const LINE_FRAG = /* glsl */`
${VARYINGS}
uniform float uTone, uFog, uEdge, uRim, uLift;
${COMMON}
void main(){
  vec3 toCam = cameraPosition - vW;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec3 N = normalize(vN) * (gl_FrontFacing ? 1. : -1.);

  // flat fill, one hard shadow step, an inked edge where the form turns away
  float fill = uTone * vTint + uLift * smoothstep(.30, .34, dot(N, uSun));
  float rim = 1. - abs(dot(N, V));
  float pen = fwidth(rim) * 1.5;          // never thinner than a pen stroke on screen
  float v = mix(fill, uEdge, smoothstep(uRim - pen, uRim + .05 - pen * .6, rim));
  v = mix(v, .96, vGlow);

  float fogScale = uFog;
  if (uSlip > 0.) {
    // the rule slips: the drawn thing takes on paint
    float s = slipMask(vW);
    vec2 uv = abs(N.y) > .7 ? vW.xz * .9 : vec2(vW.y * .7, dot(vW.xz, vec2(.8, .6)) * 2.2);
    vec4 b = texture2D(uBrush, uv);
    float mott = texture2D(uBrush, uv * .23 + .31).r;
    float soft = .45 + .55 * smoothstep(-.6, .9, dot(N, uSun)) + .15 * N.y;
    float paint = (uTone * vTint * 2.4 + .05) * (1. + (b.g - .5) * 1.1 + (mott - .5) * 1.3) * soft;
    paint = mix(paint, paint * 2.2 + .15, sunPatch(vW) * .8);
    v = mix(v, paint, s);
    fogScale = mix(fogScale, 1., s);
  }
  // beings barely fade: far off they are still dark marks
  v = mix(v, haze(-V), 1. - exp(-pow(dist * ${f(FOG_K)} * fogScale, 1.25)));
  gl_FragColor = finish(v, gl_FragCoord.xy);
}`;

export const GLSL = { vertex: VERTEX, common: COMMON, varyings: VARYINGS };

// ---------------------------------------------------------------- the two materials
export function paintMaterial({
  tone = 0.5, side = THREE.FrontSide, brush = 1, brushScale = 1, fog = 1, sun = 1, ao = 0.35, instVar = 0.35, wrap = 1, soft = false,
  flat = 0.86, ink = 0.05, rim = 1,
} = {}) {
  const m = new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: PAINT_FRAG, side,
    uniforms: {
      ...U,
      uTone: { value: tone }, uFog: { value: fog }, uBrushAmt: { value: brush }, uBrushScale: { value: brushScale },
      uSunAmt: { value: sun }, uAO: { value: ao }, uInstVar: { value: instVar }, uFlat: { value: flat }, uInk: { value: ink }, uWrap: { value: wrap }, uSoft: { value: soft ? 1 : 0 },
      uRimLight: { value: wrap > 0 && !soft ? rim : 0 },
    },
  });
  m.name = 'paint';
  return m;
}

export function lineMaterial({ tone = 0.12, side = THREE.DoubleSide, edge = 0.0, rim = 0.5, lift = 0.12, fog = 0.3 } = {}) {
  const m = new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: LINE_FRAG, side,
    uniforms: {
      ...U,
      uTone: { value: tone }, uFog: { value: fog }, uEdge: { value: edge }, uRim: { value: rim }, uLift: { value: lift },
      uInstVar: { value: 0 },
    },
  });
  m.name = 'line';
  return m;
}
