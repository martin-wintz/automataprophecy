// INVERSION
//
// The tenuous answer: distance itself stops being reliable.
//
// The world is carried, very slowly, through a one-parameter family of
// conformal maps, the special conformal transformations
//
//     p' = (p - b |p|^2) / (1 - 2 b.p + |b|^2 |p|^2),      b = (0, beta, 0)
//
// which is "mirror in the lake, then invert in the sphere of radius h = 1/|beta|
// that touches the lake under the visitor's feet". It is the identity at
// beta = 0, the identity to first order at the visitor's feet for every beta,
// maps planes to spheres, keeps every angle, and sends the horizon (the whole
// of infinity) to a single point at height h straight overhead. The lake
// becomes the inside of a sphere of diameter h; the colossi, without moving a
// joint, hang from its upper half around that point. The reflected world is
// the Kelvin image of the real one in that sphere of water.
//
// Before that map, the things made to the visitor's measure (the stones, the
// reed poles, the lamps) are dilated about the centre and carried outward, a
// blend in log-radius that is the identity inside the ring and beyond the
// colossi's hands. That part is not conformal; it is what makes hand-sized
// things stand as tall as the shepherds.

const LN_H0 = Math.log(260000);   // sphere diameter at the end of the build (m): a whisper
const LN_H1 = Math.log(600);      // and at the end of the fall
const M_MAX = 8;                 // how far the near things are carried out
const D4 = 293.66;

const U = {
  uInvB: { value: 0 },   // beta = -1/h (1/m)
  uInvLnM: { value: 0 }, // log of the dilation of near things
  uInvE: { value: 0 },   // elevation the horizon's light has risen to (rad)
  uInvK: { value: 0 },   // 0..1, how far the knot has woken
  uInvC: { value: 0 },   // 0..1, the sky above the horizon closing to a disc of its light
};

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// the fall in log-diameter: nothing at first, one long even passage, a very slow settling
const ease = (f) => { const s = f * f * f * (f * (6 * f - 15) + 10); return 0.35 * s + 0.65 * (1 - Math.pow(1 - smooth(0, 1, f), 1.25)); };

let voices = null, master = null, actx = null;

export default {
  name: 'inversion',
  durations: { build: 85, fall: 170, hold: 30 },
  uniforms: U,

  glsl: /* glsl */`
uniform float uInvB;
uniform float uInvLnM;
uniform float uInvE;
uniform float uInvK;
uniform float uInvC;

// log of the dilation at flat radius rho: nothing inside the ring of stones,
// everything outside it, the stones included
float invLnLam(float rho){
  return uInvLnM * smoothstep(5.45, 5.93, rho);
}
vec3 invDilate(vec3 p){
  return p * exp(invLnLam(length(p.xz)));
}
// the special conformal map along the vertical. Its pole is at (0, 1/b, 0):
// under the lake, on the axis, where nothing is drawn.
vec3 invMobius(vec3 p, float b){
  float r2 = dot(p, p);
  b *= r2 / (r2 + 1600.);              // leave the ground under the visitor alone
  float den = max(1. - 2. * b * p.y + b * b * r2, 2e-4);
  return vec3(p.x, p.y - b * r2, p.z) / den;
}
#define TAKE_WARP
vec3 takeWarp(vec3 p){
  return invMobius(invDilate(p), uInvB);
}

// the stock sky gradient, so that it can be looked up somewhere else
vec3 invGrad(vec3 d){
  float h = clamp(d.y, 0., 1.);
  vec2 az = normalize(d.xz + vec2(1e-5));
  float s = dot(az, uSunAz) * .5 + .5;
  float sw = pow(s, 5.);
  vec3 c = mix(vec3(.006, .016, .038), vec3(.0015, .0035, .011), smoothstep(0., .6, h));
  c = mix(c, mix(vec3(.030, .055, .080), vec3(.95, .30, .075), sw), exp(-h * (6. + 10. * sw)));
  c += vec3(.16, .03, .05) * sw * exp(-h * 4.) * .6;
  c += vec3(.012, .035, .042) * pow(s, 1.5) * exp(-h * 2.2);
  return c;
}
// The horizon is the image of a circle on the lake; it rises with the water
// and closes at the zenith. Below it is the sky as the water holds it.
float invSkyEl(float y){
  float e = asin(clamp(y, 0., 1.));
  return e > uInvE ? (1. - .93 * uInvC) * (e - uInvE) * 1.5708 / max(1.5708 - uInvE, 1e-3) : (uInvE - e) * .3;
}
#define TAKE_SKY_BASE
vec3 takeSkyBase(vec3 col, vec3 d){
  if (uInvE <= 0.) return col;
  float es = invSkyEl(d.y);
  vec2 az = normalize(d.xz + vec2(1e-5));
  float ce = cos(es);
  vec3 c = invGrad(vec3(az.x * ce, sin(es), az.y * ce));
  // mist lying in the bowl of the lake once it has closed
  float s = dot(az, uSunAz) * .5 + .5;
  c += uInvK * mix(vec3(.010, .020, .032), vec3(.050, .030, .026), s * s) * exp(-clamp(d.y, 0., 1.) * 3.5);
  return c;
}
float invCloud(vec3 u, float y){
  float az = atan(u.z, u.x);
  float band = vnoise(vec2(az * 3., y * 90.)) * vnoise(vec2(az * 9. + 4., y * 40.));
  return 1. - .55 * smoothstep(.18, .5, band) * exp(-y * 9.);
}
// the thin clouds go up with the horizon they lay on
#define TAKE_SKY
vec3 takeSky(vec3 col, vec3 d){
  if (uInvE <= 0.) return col;
  vec3 u = vec3(d.x, abs(d.y), d.z);
  vec3 base = takeSkyBase(vec3(0.), u);
  return base * mix(invCloud(u, sin(invSkyEl(u.y))), 1., uInvC) + (col - base * invCloud(u, u.y));
}

// Haze is carried with the space: a thing keeps the air it stood in, and the
// dilation lays a little more between the visitor and everything else.
float invFlatFog(vec3 p){
  vec3 q = vec3(p.x, abs(p.y), p.z);
  float b = 1. / 34.;
  float y0 = max(cameraPosition.y, 0.), dy = q.y - y0;
  float m = abs(dy) < .01 ? exp(-b * y0) : (exp(-b * y0) - exp(-b * q.y)) / (b * dy);
  float od = length(cameraPosition - q) * (.00017 + .00100 * m);
  od = od * (1. - .3 * uInvK) + .10 * invLnLam(length(p.xz));
  return 1. - exp(-od);
}
#define TAKE_FOG
float takeFog(float f, vec3 p, float dist){
  if (uBuild + uFall <= 0.) return f;
  f = invFlatFog(p);
  // A reflection that the rising water has lifted above eye level is fogged
  // by scene.js toward the colour of the horizon, which is no longer what is
  // behind it. Find out whether this is one (the nearer of the two images to
  // the measured distance) and let it keep more of its own colour.
  vec3 wm = takeWarp(vec3(p.x, -p.y, p.z)) - cameraPosition;
  float isM = step(abs(length(wm) - dist), abs(length(takeWarp(p) - cameraPosition) - dist));
  return f * (1. - .6 * isM * smoothstep(.02, .12, wm.y / max(length(wm), 1.)));
}

// The light on a thing is the light it stood in, wherever the sky has gone.
#define TAKE_SOLID
vec3 takeSolid(vec3 col, vec3 p, vec3 N){
  if (uInvE <= 0.) return col;
  vec3 L = normalize(vec3(N.x, max(N.y, 0.) * .7 + .06, N.z));
  vec3 ratio = clamp(invGrad(L) / max(takeSkyBase(vec3(0.), L), vec3(1e-4)), 0., 12.);
  float hot = smoothstep(.6, 1.6, max(col.r, max(col.g, col.b)));
  col *= mix(ratio, vec3(1.), hot);
  // the contracted figures gather what light there is
  col *= 1. + 1.6 * uInvK * smoothstep(300., 900., length(p.xz));
  return col;
}
`,

  // The lamps and the ring lights have no fog hook: their haze is computed
  // from the warped distance, which the dilation makes eight times too long.
  // Give them the air they stood in, as the solids have (see takeFog).
  build({ scene }) {
    const patch = (name, key, from, to) => {
      const m = scene.getObjectByName(name)?.material;
      if (!m || !m[key].includes(from)) { console.warn('inversion: could not patch ' + name); return; }
      m[key] = m[key].replace(from, to); m.needsUpdate = true;
    };
    for (const n of ['lamps', 'lamps (reflection)']) {
      patch(n, 'vertexShader', 'vFog = fogAmount(cameraPosition.y * uMirror, position.y, length(cameraPosition - p));', 'vFog = invFlatFog(position);');
      patch(n, 'vertexShader', 'max(-mv.z, .1)', 'max(-mv.z * exp(-invLnLam(length(position.xz))) / (1. + 1.2 * uInvK), .1)');
    }
    patch('water', 'fragmentShader', 'a *= smoothstep(30000., 9000., dist);', 'a *= smoothstep(30000., 9000., length(cameraPosition - vW));');
    patch('ring lights (reflection)', 'fragmentShader', 'float f = fogAmount(cameraPosition.y * uMirror, vTrue.y, length(cameraPosition - vPos));', 'float f = uBuild + uFall > 0. ? invFlatFog(vTrue) : fogAmount(cameraPosition.y * uMirror, vTrue.y, length(cameraPosition - vPos));');
  },

  update(s) {
    const b = s.build, f = s.fall;
    const lnH = LN_H0 + (LN_H1 - LN_H0) * ease(f);
    const lnM = Math.log(M_MAX) * smooth(0.40, 0.96, f);
    const beta0 = Math.exp(-lnH) * (f > 0 ? 1 : b * b * (0.4 + 0.6 * b)); // of the picture
    const beta = beta0 * Math.exp(-lnM);                                // of the dilated world
    U.uInvB.value = -beta;
    U.uInvLnM.value = lnM;
    const rhoH = 9000;
    U.uInvE.value = Math.atan(rhoH * beta0);
    U.uInvK.value = smooth(0.45, 1, f);
    U.uInvC.value = smooth(0.25, 0.7, f);

    if (voices) {
      const t = actx.currentTime;
      // pitch p goes to k^2/p about the D, in log-frequency, with the space
      const u = ease(f);
      for (const v of voices) v.o.frequency.setTargetAtTime(v.f0 * Math.pow(D4 * D4 / (v.f0 * v.f0), u), t, 1.5);
      const g = 0.10 * b * b + (f > 0 ? 0.25 + 0.75 * smooth(0, 0.5, f) : 0);
      master.gain.setTargetAtTime(g * (1 - (s.ending || 0)), t, 2.5);
    }
  },

  // D A E over the low D, turned over about the D: A falls to G, E to C, and
  // half way through every voice is the same note.
  audio(ctx, { verb }) {
    actx = ctx;
    master = ctx.createGain(); master.gain.value = 0; master.connect(verb);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400; lp.connect(master);
    voices = [[440.0, 0.034, 3], [659.26, 0.026, -4], [587.33, 0.022, 2], [880.0, 0.012, -2], [293.66, 0.03, 0]].map(([f0, gain, detune]) => {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f0; o.detune.value = detune;
      const g = ctx.createGain(); g.gain.value = gain;
      o.connect(g); g.connect(lp); o.start();
      return { o, f0 };
    });
  },

  shots: {
    // the whisper, and the lake as it was, from the same place
    'inv-build-far': { position: [0, 1.65, 0], lookAt: [-900, 260, -700], stage: [1, 0] },
    'inv-build-far-0': { position: [0, 1.65, 0], lookAt: [-900, 260, -700], stage: [0, 0] },
    'inv-25-out': { position: [0, 1.65, 0], lookAt: [-900, 260, -700], stage: [1, 0.25] },
    'inv-25-up': { position: [0, 1.65, 0], lookAt: [0.01, 400, -5], stage: [1, 0.25] },
    'inv-40-out': { position: [0, 1.65, 0], lookAt: [160, 250, -700], stage: [1, 0.4] },
    'inv-50-high': { position: [0, 1.65, 0], lookAt: [160, 700, -700], stage: [1, 0.5] },
    'inv-62-out': { position: [0, 1.65, 0], lookAt: [160, 250, -700], stage: [1, 0.62] },
    'inv-75-high': { position: [0, 1.65, 0], lookAt: [160, 700, -700], stage: [1, 0.75] },
    'inv-75-up': { position: [0, 1.65, 0], lookAt: [0.01, 400, -5], stage: [1, 0.75] },
    'inv-75-down': { position: [0, 1.65, 0], lookAt: [0.01, -400, -5], stage: [1, 0.75] },
    'inv-88-out': { position: [0, 1.65, 0], lookAt: [160, 250, -700], stage: [1, 0.88] },
    'inv-100-high': { position: [0, 1.65, 0], lookAt: [160, 700, -700], stage: [1, 1] },
    'inv-100-path': { position: [0, 1.65, 0], lookAt: [0, 200, 700], stage: [1, 1] },
    'inv-100-edge': { position: [3.6, 1.65, -3.6], lookAt: [600, 500, -600], stage: [1, 1] },
    'inv-100-seam': { position: [3.6, 1.65, -3.6], lookAt: [30, -3, -34], stage: [1, 1] },
    'inv-100-level': { position: [0, 1.65, 0], lookAt: [-700, 1.65, 300], stage: [1, 1] },
  },
};
