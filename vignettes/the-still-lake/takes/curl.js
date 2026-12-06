// CURL
//
// The plane stops being a plane. Without a ripple the lake curls upward around
// the visitor until it is the inside of a closed sphere. Nothing on it moves a
// joint: the ground carries the colossi up the wall and overhead. The mirror
// becomes the inner surface of the world; the open sky shrinks to a disc at
// the zenith, then to a point, then it is gone.
//
// The warp. A flat point at distance r from the centre and height h is laid
// on a surface of revolution whose profile has arclength r, and stood off it
// along the inward normal. The profile is the visitor's bowl (an arc of radius
// R1 = 1/k, turning PHI1), a cone, and a great vault (an arc of radius
// M * R1) that closes overhead: an egg standing on its point, the visitor at
// the point. It is the same egg at every k, only smaller, so k = 0 is exactly
// the flat lake and the whole fall is one number. A pure sphere small enough
// to put the near ring overhead would have to shrink the far colossi to
// needles; the vault lets them keep their size and hang in it.
//   radius from the axis' focal point D:  D exp(-h / D)   above the water
//                                         D - h           below (the mirrored world, outside)
// so nothing can cross the axis, and what is tall converges on it.
// The far lake is drawn in so that its rim (30 km) arrives at the top.
//
// The sky dome is not geometry, so it is re-mapped to match: the horizon of
// the sky rides up with the rim of the water (uCurlH), the real sky is
// squeezed into what is left above it, the mirrored sky stretched below.

const RIM = 30000;            // the water grid's last ring
const K_BUILD = 1.75e-6;      // curvature when the build completes: horizon +1.5 degrees
const K_FINAL = 1 / 900;      // the visitor's bowl ends 900 m in radius; the vault above it 2.3 km
const PHI1 = 0.87, M = 2.6;  // the bowl turns 50 degrees before the cone; vault radius / bowl radius
const SIG = PHI1 + (M - 1) * Math.tan(PHI1) + (Math.PI - PHI1) * M;   // whole profile length * k
const HALF_PI = Math.PI / 2;

const U = {
  uCurlK: { value: 0 },     // curvature, 1/m
  uCurlH: { value: 0 },     // elevation of the horizon, radians
  uCurlDim: { value: 1 },   // how much of the sky's light is left
  uCurlC: { value: 0 },     // closure, 0..1
  uCurlLine: { value: 0 },  // the hairline on the rim
  uCurlWake: { value: 0 },
  uCurlEmber: { value: 0 }, // the last of the sky, burning as it is squeezed  // windows waking on the bodies overhead
};

const sm = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
const smoother = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * x * (x * (x * 6 - 15) + 10); };

// where the rim of the water is, seen from the centre: the same profile as the shader's
function rimElevation(k) {
  if (k <= 0) return 0;
  const u = RIM * k / SIG, s = RIM * Math.pow(1 + u * u * u * u, -0.25);
  let x, y;
  if (s * k <= PHI1) { x = Math.sin(s * k) / k; y = (1 - Math.cos(s * k)) / k; }
  else {
    const d = s - PHI1 / k, Lc = (M - 1) * Math.tan(PHI1) / k, e = Math.min(d, Lc);
    x = Math.sin(PHI1) / k + Math.cos(PHI1) * e; y = (1 - Math.cos(PHI1)) / k + Math.sin(PHI1) * e;
    if (d > Lc) {
      const R2 = M / k, dp = (d - Lc) / R2, hm = PHI1 + 0.5 * dp, ch = 2 * R2 * Math.sin(0.5 * dp);
      x += ch * Math.cos(hm); y += ch * Math.sin(hm);
    }
  }
  return Math.atan2(y, Math.max(x, 0));
}

let ringLights = null;   // the lights the rings hold, so far only in the water
let snd = null;

export default {
  name: 'curl',
  durations: { build: 80, fall: 210, hold: 25 },
  uniforms: U,

  glsl: /* glsl */`
uniform float uCurlK;
uniform float uCurlH;
uniform float uCurlDim;
uniform float uCurlC;
uniform float uCurlLine;
uniform float uCurlWake;
uniform float uCurlEmber;

float curlSinc(float x){ return abs(x) < 1e-3 ? 1. - x * x / 6. : sin(x) / x; }

#define CURL_PHI1 0.87
#define CURL_M 2.6
#define CURL_SIG 8.672661
// the profile at ground distance r: where it is (x from the axis over r, and y),
// which way the ground faces there (phi), and 1 / distance to the axis along the normal
void curlProfile(float r, out float xr, out float y, out float phi, out float kD){
  float k = uCurlK;
  float u = r * k / CURL_SIG; u *= u;
  float c = pow(1. + u * u, -.25);        // the far lake is drawn in
  float s = r * c;
  float sk = s * k;
  if (sk <= CURL_PHI1) {
    phi = sk; kD = k;
    float sh = curlSinc(.5 * phi);
    xr = c * curlSinc(phi); y = .5 * s * s * k * sh * sh;
  } else {
    float sp = sin(CURL_PHI1), cp = cos(CURL_PHI1);
    float d = s - CURL_PHI1 / k;
    float Lc = (CURL_M - 1.) * sp / cp / k;
    float e = min(d, Lc);
    float x = sp / k + cp * e;
    y = (1. - cp) / k + sp * e;
    phi = CURL_PHI1; kD = sp / x;
    if (d > Lc) {
      float R2 = CURL_M / k;
      float dp = (d - Lc) / R2, hm = CURL_PHI1 + .5 * dp, ch = 2. * R2 * sin(.5 * dp);
      x += ch * cos(hm); y += ch * sin(hm);
      phi = CURL_PHI1 + dp; kD = k / CURL_M;
    }
    xr = x / r;
  }
}

#define TAKE_WARP
vec3 takeWarp(vec3 p){
  if (uCurlK <= 0.) return p;
  float xr, y, phi, kD;
  curlProfile(length(p.xz), xr, y, phi, kD);
  float h = p.y, t = h * kD;
  float off = h < 0. ? h : (t < 1e-3 ? h * (1. - .5 * t) : (1. - exp(-t)) / kD);
  float s = xr * (1. - off * kD);
  return vec3(p.x * s, y + cos(phi) * off, p.z * s);
}

// the stock sky, copied, so that it can be asked about a direction of our choosing
vec3 curlGrad(vec3 d){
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
  c *= uCurlDim;
  c += mix(vec3(.10, .16, .22), vec3(.95, .34, .10), sw) * exp(-h * 5.) * uCurlEmber;
  return c;
}
vec3 curlDecor(vec3 col, vec3 u, float cloud){
  float az = atan(u.z, u.x);
  float band = vnoise(vec2(az * 3., u.y * 90.)) * vnoise(vec2(az * 9. + 4., u.y * 40.));
  col *= 1. - .55 * cloud * smoothstep(.18, .5, band) * exp(-u.y * 9.);
  vec3 sd = u * 260.;
  vec3 sc = floor(sd);
  float sh = hash21(sc.xy + sc.z * 17.3);
  float st = step(.9975, sh) * smoothstep(.45, .0, length(fract(sd) - .5)) * smoothstep(.08, .4, u.y);
  col += st * vec3(.8, .9, 1.) * (.5 + .5 * hash11(sh * 91.));
  return col;
}
// elevation in the world as it is now -> elevation in the sky as it was.
// Negative is the sky in the water.
float curlRemap(float e){
  float h = uCurlH;
  if (e >= h) return (e - h) / max(1.5708 - h, 1e-4) * 1.5708;
  // the water that has risen was seen at a grazing angle and showed the foot of
  // the sky; it keeps what it showed, so the mirror is brightest under its rim
  float m = clamp((h - e) / (h + 1.5708), 0., 1.);
  return -1.5708 * pow(m, 1. + .55 * smoothstep(0., .6, uCurlC));
}
vec3 curlDir(vec3 d, float e2){
  vec2 az = normalize(d.xz + vec2(1e-5));
  return vec3(az.x * cos(e2), sin(e2), az.y * cos(e2));
}

#define TAKE_SKY_BASE
vec3 takeSkyBase(vec3 col, vec3 d){
  if (uCurlH <= 0.) return col;
  float e2 = abs(curlRemap(asin(clamp(d.y, -1., 1.))));
  return curlGrad(curlDir(d, e2));
}

#define TAKE_SKY
vec3 takeSky(vec3 col, vec3 d){
  if (uCurlH <= 0.) return col;
  // what the stock sky drew that was not sky: the Celestial, left where it is
  vec3 u = vec3(d.x, abs(d.y), d.z);
  vec3 cel = d.y < 0. ? max(col - curlDecor(takeSkyBase(vec3(0.), u), u, 1.), vec3(0.)) : vec3(0.);
  float e = asin(clamp(d.y, -1., 1.));
  float e2 = curlRemap(e);
  vec3 u2 = curlDir(d, abs(e2));
  vec3 c = curlDecor(curlGrad(u2), u2, 1. - .85 * uCurlC * uCurlC);
  c += cel;

  float a = atan(d.z, d.x);
  // the rim of the mirror: a hairline where the water ends, closing like an iris
  float w = .0016 + .004 * uCurlC * uCurlC;
  float rim = exp(-pow((e - uCurlH) / w, 2.));
  c += rim * uCurlLine * vec3(.75, .85, 1.) * .22;

  // the Celestial goes on: its circles and spokes continue up the water
  // toward the rim, further as the sphere closes
  if (e < uCurlH && uCurlLine > 0.) {
    float nad = (e + 1.5708) / 1.5708;                 // 0 at the feet, 1 at eye level, 2 overhead
    float m = (e + 1.5708) / (uCurlH + 1.5708);        // 0 at the feet, 1 at the rim
    float gate = smoothstep(.50, .62, nad) * uCurlLine * smoothstep(.02, .3, uFall);
    float acc = 0.;
    for (int i = 0; i < 7; i++){
      float fi = float(i);
      float m0 = .30 + fi * .105 + .02 * sin(fi * 2.3);
      float n = floor(9. + fi * 5.);
      float dir = mod(fi, 2.) < 1. ? 1. : -1.;
      float uu = (a + uTime * dir * .006 + fi * 1.3) / 6.28318 * n;
      float seg = fract(uu), cell = floor(uu);
      float span = .35 + .6 * hash11(cell + fi * 11.);
      float arc = smoothstep(0., .02, seg) * smoothstep(span + .02, span, seg);
      float de = (m - m0) * (uCurlH + 1.5708);
      acc += exp(-pow(de / .0016, 2.)) * arc * (1. - fi * .08);
    }
    float su = fract(a / 6.28318 * 9. + .5);
    float sp = abs(su - .5) * 6.28318 / 9. * max(cos(e), .02);   // angle off the meridian
    acc += exp(-pow(sp / .0014, 2.)) * .7;
    c += acc * gate * vec3(.72, .86, 1.) * .08;
  }
  return c;
}

#define TAKE_FOG
float takeFog(float f, vec3 p, float dist){
  if (uCurlK <= 0.) return f;
  // the mist lies on the water; once the water is a wall the eye crosses it
  // steeply and only briefly
  float od = -log(max(1. - f, 1e-5));
  float haze = dist * .00017;
  float mist = max(od - haze, 0.);
  float xr, y, phi, kD;
  float r = length(p.xz);
  curlProfile(r, xr, y, phi, kD);
  float x = xr * r;
  float inc = abs(y * cos(phi) - x * sin(phi)) / max(length(vec2(x, y)), 1e-3);   // how steeply the eye meets the water there
  float cap = .034 / max(inc, 1e-4) + .02;
  mist = min(mist, cap);
  return 1. - exp(-(haze * (1. - .6 * uCurlC * uCurlC) + mist));
}

#define TAKE_SOLID
vec3 takeSolid(vec3 col, vec3 p, vec3 N){
  if (uCurlWake <= 0.) return col;
  // cells waking in the bodies, as the reflection always had them
  vec2 q = abs(N.y) > .75 ? p.xz : (abs(N.x) > abs(N.z) ? p.zy : p.xy);
  vec2 cs = vec2(7., 11.);
  vec2 cell = floor(q / cs), cf = fract(q / cs);
  float lit = step(1. - .035 * uCurlWake, hash21(cell + 11.9));
  vec2 wc = abs(cf - .5);
  float dist = length(cameraPosition - p);
  float win = lit * step(wc.x, .11) * step(wc.y, .16) * smoothstep(1800., 500., dist) * step(40., abs(p.y));
  return col + win * vec3(1.2, .55, .16) * (.3 + .7 * hash21(cell + 2.1)) * uCurlWake;
}
`,

  build(ctx) {
    ringLights = ctx.scene.getObjectByName('ring lights') || null;
    if (ringLights) ringLights.renderOrder = 4;
  },

  update(s) {
    const b = s.build, f = s.fall;
    const kb = K_BUILD * Math.pow(b, 2.4);
    // one number: the curvature, eased in its logarithm
    const E = sm(f);
    const k = f > 0 ? K_BUILD * Math.pow(K_FINAL / K_BUILD, E) : kb;
    const eh = rimElevation(k);
    const c = eh / HALF_PI;
    U.uCurlK.value = k;
    U.uCurlH.value = eh;
    U.uCurlC.value = c;
    U.uCurlDim.value = 1 - 0.8 * c * c;
    U.uCurlEmber.value = 0.4 * c * c * c;
    U.uCurlLine.value = sm(f / 0.04);
    U.uCurlWake.value = sm((f - 0.5) / 0.45);
    if (ringLights) {
      const v = 0.9 * sm((f - 0.35) / 0.5);
      ringLights.visible = v > 0.001;
      ringLights.material.uniforms.uAbove.value = v;
    }
    if (snd) {
      const t = snd.ctx.currentTime;
      // pressure: a low pair of sines, a fifth above the drone, sinking an octave as the sphere closes
      snd.tone.gain.setTargetAtTime(0.012 * b * b + 0.10 * Math.sin(Math.PI * Math.pow(E, 0.7)) * 0.8 + 0.05 * E, t, 2.0);
      const fr = 110 * Math.pow(2, -E);
      snd.o1.frequency.setTargetAtTime(fr, t, 1.5);
      snd.o2.frequency.setTargetAtTime(fr * (1.006 - 0.004 * E), t, 1.5);
      // the air narrowing
      snd.air.gain.setTargetAtTime(0.006 * b * b + 0.03 * Math.sin(Math.PI * E), t, 2.0);
      snd.bp.frequency.setTargetAtTime(520 - 360 * E, t, 2.0);
      snd.bp.Q.setTargetAtTime(0.8 + 7 * E, t, 2.0);
    }
  },

  audio(ctx, { bus, verb }) {
    const tone = ctx.createGain(); tone.gain.value = 0; tone.connect(bus);
    const o1 = ctx.createOscillator(); o1.type = 'sine'; o1.frequency.value = 110;
    const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = 110.6;
    o1.connect(tone); o2.connect(tone); o1.start(); o2.start();
    const nb = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate); const nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource(); noise.buffer = nb; noise.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 520; bp.Q.value = 0.8;
    const air = ctx.createGain(); air.gain.value = 0;
    noise.connect(bp); bp.connect(air); air.connect(verb); noise.start();
    snd = { ctx, tone, o1, o2, bp, air };
  },

  shots: {
    // the build against the lake as it was: same view, level with the horizon
    'curl-flat-level': { position: [0, 1.65, 0], lookAt: [160, 20, -700], stage: [0, 0] },
    'curl-build-level': { position: [0, 1.65, 0], lookAt: [160, 20, -700], stage: [1, 0] },
    'curl-build-30-level': { position: [0, 1.65, 0], lookAt: [160, 20, -700], stage: [0.3, 0] },
    'curl-10-out': { position: [0, 1.65, 0], lookAt: [160, 150, -700], stage: [1, 0.1] },
    'curl-25-up': { position: [0, 1.65, 0], lookAt: [0.01, 400, -5], stage: [1, 0.25] },
    'curl-40-out': { position: [0, 1.65, 0], lookAt: [-300, 220, 600], stage: [1, 0.4] },
    'curl-60-out': { position: [0, 1.65, 0], lookAt: [-500, 300, 500], stage: [1, 0.6] },
    'curl-68-out': { position: [0, 1.65, 0], lookAt: [600, 420, 300], stage: [1, 0.68] },
    'curl-60-high': { position: [0, 1.65, 0], lookAt: [160, 900, -700], stage: [1, 0.6] },
    'curl-75-up': { position: [0, 1.65, 0], lookAt: [0.01, 400, -5], stage: [1, 0.75] },
    'curl-75-high': { position: [0, 1.65, 0], lookAt: [-300, 700, 600], stage: [1, 0.75] },
    'curl-75-down': { position: [0, 1.65, 0], lookAt: [0.01, -400, -5], stage: [1, 0.75] },
    'curl-90-high': { position: [0, 1.65, 0], lookAt: [160, 800, -700], stage: [1, 0.9] },
    'curl-100-level': { position: [0, 1.65, 0], lookAt: [160, 20, -700], stage: [1, 1] },
    'curl-100-high': { position: [0, 1.65, 0], lookAt: [-300, 700, 600], stage: [1, 1] },
    'curl-100-high-b': { position: [0, 1.65, 0], lookAt: [500, 600, 300], stage: [1, 1] },
    'curl-100-path': { position: [0, 1.65, 0], lookAt: [0, 60, 300], stage: [1, 1] },
  },
  flights: {
    'curl-closing': { seconds: 210, keys: [
      { position: [0, 1.65, 0], lookAt: [160, 60, -700], stage: [1, 0] },
      { position: [0, 1.65, 0], lookAt: [160, 200, -700], stage: [1, 0.33] },
      { position: [0, 1.65, 0], lookAt: [160, 600, -700], stage: [1, 0.66] },
      { position: [0, 1.65, 0], lookAt: [100, 900, -400], stage: [1, 1] },
    ] },
  },
};
