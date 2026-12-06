// The sound of the ride. Air moving through a cathedral of trunks, and light. Greyscale to the ear too:
// soft, wide, unhurried, mostly tone. Pure Web Audio synthesis; nothing is loaded.
//
//   const sound = createSound(world)      installs world.audio; returns:
//   sound.hoof(which, own)                a hoof lands. which: 0..3 (LH, LF, RH, RF); own: true for the visitor's horse
//   sound.robotStep()                     the robot's footfall, close beside the horse's neck: low and to the left
//   sound.place(name, x, y, z)            where a named source is, in the listener's local space (metres; -Z ahead,
//                                         +X right). names: 'runner', 'other', 'tall', 'cloth'
//   sound.runnerMessage()                 the runner's cryptic transmission; arrives late, like thunder
//   sound.tallStep()                      one of the tall limbs sets down, far off
//   sound.state({ slip, swell, fade })    0..1 each, every frame: the passing changes how everything sounds;
//                                         fade 1 is silence
//
// Every call is safe before the audio context exists (the browser only allows it after the visitor presses
// Enter) and in the harness, where there is none. Nothing is queued: an event that happens while there is no
// running context is simply not heard, so nothing fires in a heap when the sound starts.
//
// The listener is the camera and stays at the origin facing -Z; place() positions are already camera-local.
// The visitor's own hooves and the robot are fixed to the mount, so they are carried into camera space here
// (from world.mount and world.camera when present), and turn correctly when the visitor turns their head.
//
// WHAT YOU HEAR
//   the wind     not hiss: air through a bank of narrow resonators tuned to the pitch set, so the wind sings
//                softly on a few related pitches. Gusts are a seeded random walk (seconds) under a slower
//                weather (minutes), so it swells and leans and never loops. A dark, low breath under it.
//   the ground   a deep soft pad, well under everything, with enough upper harmonics for small speakers.
//   the notes    sparse single tones, far apart, around you at different distances: glass, felt, a bowed
//                bowl, a soft FM bell. One small modal set (D E G A C: no third, so no key declares itself).
//   the horses   felt more than heard: a round, dull sine pulse per hoof. The robot is a muted tap.
//   the passing  the resonators rise and open into a high chord, the notes come quicker, higher and longer,
//                the hooves thin to nothing, the long room opens: overexposed, but soft. Then it settles.
//
// The graph:  sources -> (sum, short room, long room) -> sum -> EQ (presence dip, 9.5 kHz roll-off)
//             -> master -> glue -> limiter -> fade -> out

// Mount-local places (metres). The mount origin is the seat floor, SEAT_HEIGHT (1.2) above the ground;
// these mirror path.js and figures.js (ROBOT_OFFSET) without importing them, so this file stands alone.
const GROUND = -1.2;
const FEET = [ // LH, LF, RH, RF: a little left/right, front/back of the rider; each its own weight and pitch
  { p: [-0.24, GROUND, 0.85], f: 104, body: 1.0 },
  { p: [-0.22, GROUND, -0.72], f: 116, body: 0.84 },
  { p: [0.25, GROUND, 0.9], f: 99, body: 0.95 },
  { p: [0.21, GROUND, -0.68], f: 121, body: 0.8 },
];
const ROBOT = [-0.95, GROUND + 0.1, -0.85];   // ROBOT_OFFSET, less the saddle's 0.17 m (the mount's origin is under the seat)

// Per named source: how it falls off with distance, how far away it stops being heard, and whether its
// direction matters enough to pay for HRTF.
const SOURCES = {
  runner: { ref: 18, roll: 0.7, gate: Infinity, hrtf: true },
  other: { ref: 6, roll: 1.0, gate: 80, hrtf: true },
  tall: { ref: 60, roll: 0.45, gate: Infinity, hrtf: true },
  cloth: { ref: 25, roll: 1.0, gate: 150, hrtf: false },
};

// The pitch world: D E G A C (a pentatonic with no third). Everything tonal is drawn from it.
const PCS = [0, 2, 5, 7, 10]; // semitones above D
const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const inSet = (m) => PCS.includes((((m - 62) % 12) + 12) % 12);
const LADDER = []; for (let m = 45; m <= 91; m++) if (inSet(m)) LADDER.push(m); // A2 .. G6
const LOWS = [45, 50, 55, 57]; // A2 D3 G3 A3: the rare low one

// The singing wind: [Hz, Q, share]. Narrow enough to sing (a few Hz wide), wide enough to breathe.
const BED = [
  [196.0, 45, 0.75], // G3
  [293.66, 60, 0.9], // D4
  [440.0, 75, 1.0], // A4
  [587.33, 90, 0.9], // D5
  [659.26, 90, 0.6], // E5
  [783.99, 105, 0.55], // G5
  [1046.5, 120, 0.35], // C6
];
// The light: a higher bank that only opens during the passing, and a sustained chord of pure partials.
const HIGH = [[880.0, 110, 1], [1174.66, 130, 0.8], [1318.51, 130, 0.6], [1567.98, 140, 0.45]];
const CHORD = [[587.33, 1], [880.0, 0.85], [1046.5, 0.6], [1318.51, 0.45], [1567.98, 0.3], [1760.0, 0.18]];

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

export function createSound(world) {
  // Positions are remembered even before there is audio, so sources are where they should be when it starts.
  const placed = new Map(); // name -> [x, y, z]
  const st = { slip: 0, swell: 0, fade: 0 };
  let A = null; // the running engine, once world.audio has been called

  world.audio = (ctx) => {
    if (A) return;
    try { A = build(ctx, world, placed, st); } catch (e) { A = null; console.warn('led-horse sound unavailable', e); }
  };

  const safe = (fn) => (...args) => {
    if (!A) return;
    try { fn(...args); } catch (e) { if (!A.warned) { A.warned = true; console.warn('led-horse sound', e); } }
  };

  const api = {
    hoof: safe((which, own) => A.hoof(which | 0, own !== false)),
    robotStep: safe(() => A.robotStep()),
    place: (name, x, y, z) => {
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
      const p = placed.get(name);
      if (p) { p[0] = x; p[1] = y; p[2] = z; } else placed.set(name, [x, y, z]);
      if (A) { try { A.place(name); } catch (e) { /* never let sound break a frame */ } }
    },
    runnerMessage: safe(() => A.runnerMessage()),
    tallStep: safe(() => A.tallStep()),
    state: (s = {}) => {
      if (Number.isFinite(s.slip)) st.slip = clamp(s.slip);
      if (Number.isFinite(s.swell)) st.swell = clamp(s.swell);
      if (Number.isFinite(s.fade)) st.fade = clamp(s.fade);
      if (A) { try { A.update(); } catch (e) { /* as above */ } }
    },
  };
  // For tests: the engine's output node, its count of live one-shots, and the notes it has played.
  // Not part of the interface.
  Object.defineProperty(api, 'debug', {
    get: () => (A ? { out: A.out, live: () => A.live, made: () => A.made, notes: () => A.notes.slice() } : null),
  });
  return api;
}

// ------------------------------------------------------------------------------------------ the engine
function build(ctx, world, placed, st) {
  const SR = ctx.sampleRate;
  const rnd = mulberry(0x1ed4);       // incidental variation
  const wx = mulberry(0x5eed);        // the weather and the wind
  const mus = mulberry(0x0dd5e7);     // the notes: their own stream, so nothing else reshuffles them
  const E = { live: 0, made: 0, warned: false, notes: [] };
  // An offline render (tests) is never 'running' between its suspends, and must never be resumed from here.
  const offline = typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext;
  const running = () => offline || ctx.state === 'running';
  let resumeAt = 0;
  const resume = () => {
    if (offline || ctx.state !== 'suspended') return;
    const now = performance.now();
    if (now < resumeAt) return;
    resumeAt = now + 2000;
    try { ctx.resume?.()?.catch?.(() => {}); } catch (e) { /* not allowed yet */ }
  };
  resume();

  // The listener: origin, facing -Z, up +Y (the default, but say so).
  const L = ctx.listener;
  if (L.positionX) {
    L.positionX.value = 0; L.positionY.value = 0; L.positionZ.value = 0;
    L.forwardX.value = 0; L.forwardY.value = 0; L.forwardZ.value = -1; L.upX.value = 0; L.upY.value = 1; L.upZ.value = 0;
  } else { L.setPosition?.(0, 0, 0); L.setOrientation?.(0, 0, -1, 0, 1, 0); }

  // ---------------------------------------------------------------- buffers
  const noiseBuf = (secs, ch, seed) => {
    const r = mulberry(seed), b = ctx.createBuffer(ch, Math.floor(SR * secs), SR);
    for (let c = 0; c < ch; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = r() * 2 - 1; }
    return b;
  };
  // Two stereo airs of unrelated lengths (decorrelated left and right), so no loop lines up with another.
  const AIR1 = noiseBuf(9.1, 2, 11), AIR2 = noiseBuf(6.7, 2, 12);
  // A brownish rumble for the enormous and the soft-heavy things. Nothing in it reaches the highs.
  const BROWN = (() => {
    const r = mulberry(13), b = ctx.createBuffer(1, SR * 4, SR), d = b.getChannelData(0);
    let y = 0, m = 0;
    for (let i = 0; i < d.length; i++) { y = 0.985 * y + 0.15 * (r() * 2 - 1); d[i] = y; m = Math.max(m, Math.abs(y)); }
    for (let i = 0; i < d.length; i++) d[i] /= m;
    return b;
  })();
  // A room: noise under an exponential decay, darkening as it goes (low branches eat the highs first).
  // fc0 -> fc1 is the corner of a one-pole lowpass that closes over the tail; bloom is a soft build-up.
  const impulse = (secs, t60, fc0, fc1, bloom, seed) => {
    const r = mulberry(seed), n = Math.floor(SR * secs), b = ctx.createBuffer(2, n, SR);
    const pre = Math.floor(SR * 0.018);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c); let y = 0, y2 = 0;
      for (let i = 0; i < n; i++) {
        const t = i / SR, u = i / n;
        const fc = fc0 * Math.pow(fc1 / fc0, u), k = 1 - Math.exp(-2 * Math.PI * fc / SR);
        y += k * ((r() * 2 - 1) - y); y2 += k * (y - y2); // two poles: no fizz in the tail
        const on = i < pre ? 0 : Math.min(1, (i - pre) / (SR * bloom));
        d[i] = y2 * on * on * Math.exp(-6.9 * t / t60) * (1 - Math.pow(u, 8));
      }
    }
    // normalise to a sensible energy, so the return gains mean something at any sample rate
    let e = 0; for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < n; i++) e += d[i] * d[i]; }
    const s = 1 / Math.sqrt(e / 2 + 1e-12);
    for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < n; i++) d[i] *= s; }
    return b;
  };

  // ---------------------------------------------------------------- the output chain
  // The compressors below add their own make-up gain (Chrome), so the limiter's ceiling sits near -4 dBFS;
  // this trim after it keeps the true peak under about -8.
  const out = ctx.createGain(); out.gain.value = 0.7; out.connect(ctx.destination);
  const fadeG = ctx.createGain(); fadeG.gain.value = 0; fadeG.connect(out);
  fadeG.gain.setTargetAtTime(1, ctx.currentTime + 0.05, 2.0); // an unhurried start
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -9; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.25;
  limiter.connect(fadeG);
  const glue = ctx.createDynamicsCompressor();
  glue.threshold.value = -26; glue.knee.value = 14; glue.ratio.value = 2; glue.attack.value = 0.03; glue.release.value = 0.6;
  glue.connect(limiter);
  const master = ctx.createGain(); master.gain.value = 0.5; master.connect(glue);
  // EQ for small speakers near the ears: a dip through the presence band, a firm roll-off above 9.5 kHz,
  // and shelves the passing leans on (it thins the low end and lifts the air a little, never the bite).
  const biq = (type, f, q, g = 0) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = g; return b; };
  const loShelf = biq('lowshelf', 200, 0.7);
  const hiShelf = biq('highshelf', 1600, 0.7);
  const presence = biq('peaking', 3300, 0.8, -5);
  const roll1 = biq('lowpass', 9500, 0.6), roll2 = biq('lowpass', 11000, 0.5);
  const floor = biq('highpass', 32, 0.5);
  loShelf.connect(hiShelf); hiShelf.connect(presence); presence.connect(roll1); roll1.connect(roll2); roll2.connect(floor); floor.connect(master);
  const sum = loShelf;

  // Two rooms: the trunks close round you, and the long luminous one everything drifts into.
  const shortVerb = ctx.createConvolver(); shortVerb.normalize = false; shortVerb.buffer = impulse(1.8, 1.5, 2600, 700, 0.02, 21);
  const longVerb = ctx.createConvolver(); longVerb.normalize = false; longVerb.buffer = impulse(8.5, 7.5, 5200, 1400, 0.09, 22);
  const shortRet = ctx.createGain(); shortRet.gain.value = 0.35; shortVerb.connect(shortRet); shortRet.connect(sum);
  const longRet = ctx.createGain(); longRet.gain.value = 0.42; longVerb.connect(longRet); longRet.connect(sum);
  // The common bus for the bodies (hooves, robot, runner, other, tall, cloth): dry, a little room, some hall.
  const bus = ctx.createGain(); bus.connect(sum);
  const toShort = ctx.createGain(); toShort.gain.value = 0.5; bus.connect(toShort); toShort.connect(shortVerb);
  const toLong = ctx.createGain(); toLong.gain.value = 0.18; bus.connect(toLong); toLong.connect(longVerb);

  // ---------------------------------------------------------------- panners
  const panner = (ref, roll, hrtf, max = 2000) => {
    const p = ctx.createPanner();
    try { p.panningModel = hrtf ? 'HRTF' : 'equalpower'; } catch (e) { p.panningModel = 'equalpower'; }
    p.distanceModel = 'inverse'; p.refDistance = ref; p.rolloffFactor = roll; p.maxDistance = max;
    return p;
  };
  const setPos = (p, x, y, z, tau = 0) => {
    const t = ctx.currentTime;
    if (p.positionX) {
      if (tau > 0) { p.positionX.setTargetAtTime(x, t, tau); p.positionY.setTargetAtTime(y, t, tau); p.positionZ.setTargetAtTime(z, t, tau); }
      else { p.positionX.setValueAtTime(x, t); p.positionY.setValueAtTime(y, t); p.positionZ.setValueAtTime(z, t); }
    } else p.setPosition(x, y, z);
  };
  // A cheap stereo placement for the near, body-fixed sources: just left/right from the direction.
  const stereo = () => (ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain());
  const setPan = (sp, x, y, z) => { if (sp.pan) sp.pan.setTargetAtTime(clamp(0.85 * x / (Math.hypot(x, z) + 0.3), -1, 1), ctx.currentTime, 0.03); };

  // Carry a mount-local point into camera space (the listener). Falls back to a seated head at the origin.
  const T = world.THREE, mount = world.mount, cam = world.camera;
  const _v = T ? new T.Vector3() : null;
  const local = (x, y, z) => {
    if (_v && mount && cam) {
      _v.set(x, y, z); mount.localToWorld(_v); cam.worldToLocal(_v);
      if (Number.isFinite(_v.x + _v.y + _v.z)) return [_v.x, _v.y, _v.z];
    }
    return [x, y - 1.15, z];
  };

  // The visitor's own horse: a stereo placement per foot, all through one soft lowpass.
  const hoofLP = biq('lowpass', 750, 0.5); hoofLP.connect(bus);
  const footP = FEET.map((f) => { const p = stereo(); p.connect(hoofLP); setPan(p, ...local(...f.p)); return p; });
  // The robot is close by and off to one side: kept under the hooves.
  const robotG = ctx.createGain(); robotG.gain.value = 0.6; const robotP = stereo(); robotG.connect(robotP); robotP.connect(hoofLP);
  setPan(robotP, ...local(...ROBOT));

  const src = new Map(); // name -> { p, in, lp, cfg, d }
  const source = (name) => {
    let s = src.get(name);
    if (s) return s;
    const cfg = SOURCES[name] || { ref: 10, roll: 1, gate: Infinity, hrtf: false };
    const p = panner(cfg.ref, cfg.roll, cfg.hrtf); p.connect(bus);
    const lp = biq('lowpass', 4000, 0.5); lp.connect(p);
    const input = ctx.createGain(); input.connect(lp);
    s = { p, in: input, lp, cfg, d: Infinity };
    const q = placed.get(name);
    if (q) { setPos(p, q[0], q[1], q[2]); s.d = Math.hypot(q[0], q[1], q[2]); }
    else setPos(p, 0, 0, -1000);
    src.set(name, s);
    return s;
  };
  const place = (name) => {
    if (!SOURCES[name]) return;
    const s = source(name), q = placed.get(name);
    s.d = Math.hypot(q[0], q[1], q[2]);
    setPos(s.p, q[0], q[1], q[2], 0.08);
    // the air between: the further, the duller (the other horse most of all: it is only ever felt)
    const fc = name === 'other' ? 180 + 700 * Math.exp(-s.d / 18) : 1200 + 6000 * Math.exp(-s.d / 60);
    s.lp.frequency.setTargetAtTime(fc, ctx.currentTime, 0.2);
  };
  for (const n of Object.keys(SOURCES)) source(n);

  // ---------------------------------------------------------------- one-shot plumbing
  // Every voice ends: its source is stopped by schedule and, when it ends, every node of it is disconnected.
  const MAX_LIVE = 220;
  const room = () => running() && E.live < MAX_LIVE;
  const voice = (s, nodes, t0, t1, offset = 0) => {
    E.live++; E.made++;
    s.onended = () => { E.live--; for (const n of nodes) { try { n.disconnect(); } catch (e) { /* already */ } } };
    s.start(t0, offset); s.stop(t1);
  };
  // Filtered noise burst (only ever dark noise, now): buffer -> filter -> gain(env) -> dest.
  const burst = (dest, t, { type = 'lowpass', f = 300, q = 0.7, a = 0.01, d = 0.2, g = 0.1, rate = 1, buf = BROWN }) => {
    const s = ctx.createBufferSource(); s.buffer = buf; s.playbackRate.value = rate;
    const fl = biq(type, f, q);
    const e = ctx.createGain(); e.gain.value = 0;
    e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(g, t + a); e.gain.setTargetAtTime(0, t + a, d / 3);
    s.connect(fl); fl.connect(e); e.connect(dest);
    const len = a + d * 2.5 + 0.02;
    const off = rnd() * Math.max(0, buf.duration - len * rate - 0.05); // buffer time
    voice(s, [s, fl, e], t, t + len, off);
  };
  // A sine (or other) partial with an optional pitch path and a two-stage envelope:
  // attack a to g, a quick fall (tau d1) toward g*lvl, then a long tail of T60 d2.
  const partial = (dest, t, { type = 'sine', f = 440, f2 = 0, glide = 0.05, a = 0.005, g = 0.05, d1 = 0, lvl = 1, d2 = 1, hold = 0, vib = 0, vibRate = 5 }) => {
    const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + glide);
    const e = ctx.createGain(); e.gain.value = 0;
    e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(g, t + a);
    let tt = t + a;
    if (hold) { e.gain.setValueAtTime(g, tt + hold); tt += hold; }
    if (d1 > 0 && lvl < 1) { e.gain.setTargetAtTime(g * lvl, tt, d1); tt += d1 * 2; }
    e.gain.setTargetAtTime(0, tt, d2 / 6.9);
    o.connect(e); e.connect(dest);
    const end = tt + d2 * 1.05 + 0.02, nodes = [o, e];
    if (vib) {
      const l = ctx.createOscillator(); l.frequency.value = vibRate; const lg = ctx.createGain(); lg.gain.value = vib;
      l.connect(lg); lg.connect(o.detune); l.start(t); l.stop(end); nodes.push(l, lg);
    }
    voice(o, nodes, t, end);
    return o;
  };

  // ---------------------------------------------------------------- the wind: air that sings
  // Each band is stereo noise through one narrow resonator: decorrelated in each ear, so it is wide and
  // never sits in the middle of the head. Its level is in RMS terms (normalised by its bandwidth), so the
  // balance is the same at any sample rate.
  const bandNorm = (f, q) => 1 / Math.sqrt(Math.PI * (f / q) / (3 * SR));
  const air1 = ctx.createBufferSource(); air1.buffer = AIR1; air1.loop = true;
  const air2 = ctx.createBufferSource(); air2.buffer = AIR2; air2.loop = true;
  const bed = ctx.createGain(); bed.gain.value = 1; // the passing lifts it
  bed.connect(sum);
  const bedToLong = ctx.createGain(); bedToLong.gain.value = 0.55; bed.connect(bedToLong); bedToLong.connect(longVerb);
  const BED_RMS = 0.035; // the loudest a leading band gets, before the room
  const mkBand = ([f, q, w], i, into, startLvl) => {
    const bp = biq('bandpass', f, q);
    const n = ctx.createGain(); n.gain.value = bandNorm(f, q);
    const g = ctx.createGain(); g.gain.value = startLvl;
    (i & 1 ? air2 : air1).connect(bp); bp.connect(n); n.connect(g); g.connect(into);
    return { bp, g, w, f };
  };
  const bands = BED.map((b, i) => mkBand(b, i, bed, 0));
  // the light's bank: silent until the passing
  const high = ctx.createGain(); high.gain.value = 0; high.connect(bed);
  HIGH.forEach((b, i) => mkBand(b, i + 1, high, BED_RMS * b[2]));
  // The breath: the same air, but only its dark body, a slow broad band moving between 250 and 700 Hz.
  const breathLP1 = biq('lowpass', 650, 0.5), breathLP2 = biq('lowpass', 800, 0.5), breathBP = biq('bandpass', 380, 0.8);
  const breath = ctx.createGain(); breath.gain.value = 0;
  const BREATH = 0.08 * Math.sqrt(SR / 48000); // (white noise spreads thinner the higher the rate)
  air1.connect(breathLP1); breathLP1.connect(breathLP2); breathLP2.connect(breathBP); breathBP.connect(breath); breath.connect(bed);
  air1.start(); air2.start();

  // ---------------------------------------------------------------- the ground: a deep soft pad
  // D2 and A2 with their octaves, slow-beating pairs; triangles carry harmonics up into what a small
  // speaker can play (220, 330 Hz), and a lowpass keeps it round.
  const PAD = 0.008;
  const pad = ctx.createGain(); pad.gain.value = 0.0; pad.connect(sum);
  const padLP = biq('lowpass', 520, 0.5); padLP.connect(pad);
  const padToLong = ctx.createGain(); padToLong.gain.value = 0.25; pad.connect(padToLong); padToLong.connect(longVerb);
  const padVoices = [[73.42, 'triangle', 1], [110.0, 'sine', 0.6], [146.83, 'sine', 0.45], [220.0, 'sine', 0.18]].map(([f, type, w]) => {
    const g = ctx.createGain(); g.gain.value = w * 0.5; g.connect(padLP);
    for (const det of [-0.12, 0.17]) {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f + det;
      const og = ctx.createGain(); og.gain.value = 0.5; o.connect(og); og.connect(g); o.start();
    }
    return { g, w };
  });
  pad.gain.setTargetAtTime(PAD, ctx.currentTime + 0.5, 4);

  // ---------------------------------------------------------------- the light (only during the passing)
  // A sustained chord of pure partials, each pair slowly beating and breathing on its own, so it shimmers.
  const chord = ctx.createGain(); chord.gain.value = 0;
  const chordLP = biq('lowpass', 2200, 0.4);
  chord.connect(chordLP); chordLP.connect(sum);
  const chordToLong = ctx.createGain(); chordToLong.gain.value = 1.4; chordLP.connect(chordToLong); chordToLong.connect(longVerb);
  for (const [f, w] of CHORD) {
    const g = ctx.createGain(); g.gain.value = 0.5 * w / CHORD.length; g.connect(chord);
    for (const det of [-2.5, 3]) {
      const o = ctx.createOscillator(); o.frequency.value = f; o.detune.value = det + (rnd() - 0.5) * 2;
      o.connect(g); o.start();
    }
    const l = ctx.createOscillator(); l.frequency.value = 0.04 + rnd() * 0.1; const lg = ctx.createGain(); lg.gain.value = 0.35 * w / CHORD.length;
    l.connect(lg); lg.connect(g.gain); l.start();
  }

  // ---------------------------------------------------------------- the notes
  // Three HRTF slots, used in turn. Each: in -> lowpass (distance) -> panner -> sum, and in -> wet -> hall.
  const slots = [0, 1, 2].map(() => {
    const input = ctx.createGain();
    const lp = biq('lowpass', 6000, 0.5);
    const p = panner(9, 0.8, true);
    const wet = ctx.createGain(); wet.gain.value = 0.6;
    input.connect(lp); lp.connect(p); p.connect(sum); input.connect(wet); wet.connect(longVerb);
    return { in: input, lp, p, wet };
  });
  let slotN = 0;
  // Timbres. f in Hz, g peak, L stretches the tails (the passing lengthens them). Partials above ~4 kHz
  // are left out: small speakers, near the ears.
  const TOP = 4200;
  const timbres = {
    // glass: a struck bar; the fundamental with a twin a breath apart, and the bar's inharmonic overtones
    glass: (d, t, f, g, L) => {
      const P = [[1, 1, 0, 5.5], [1, 0.45, 0.7, 4.5], [2.0, 0.08, 0, 2.2], [2.76, 0.14, 0, 1.3], [5.4, 0.035, 0, 0.5]];
      for (const [r, a, beat, d2] of P) if (f * r < TOP) partial(d, t, { f: f * r + beat, a: r > 1.5 ? 0.003 : 0.007, g: g * a, d2: d2 * L });
    },
    // felt: a soft hammer on a string; quick first fall, long quiet tail, unison a hair apart
    felt: (d, t, f, g, L) => {
      const P = [[1, 1, 0, 4.5], [1, 0.55, 0.35, 4], [2, 0.3, 0, 1.8], [3, 0.1, 0, 0.9], [4, 0.04, 0, 0.45]];
      for (const [r, a, beat, d2] of P) if (f * r < TOP) partial(d, t, { f: f * r + beat, a: 0.014, g: g * a, d1: 0.18, lvl: 0.45, d2: d2 * L });
    },
    // bowl: bowed metal; a slow swell, then a long, beating ring
    bowl: (d, t, f, g, L) => {
      const a = 0.7 + mus() * 0.9;
      const P = [[1, 1, 0, 8], [1, 0.8, 0.9, 8], [2.71, 0.2, 0, 4.5], [2.71, 0.12, 1.3, 4.5], [5.15, 0.04, 0, 2]];
      for (const [r, amp, beat, d2] of P) if (f * r < TOP) partial(d, t, { f: f * r + beat, a, g: g * amp, hold: 0.3, d2: d2 * L });
    },
    // bell: soft FM, the brightness gone within a breath, leaving a near-pure tail
    bell: (d, t, f, g, L) => {
      const ratio = mus() < 0.5 ? 1.4 : 3.5;
      const car = partial(d, t, { f, a: 0.006, g, d2: 5 * L });
      const m = ctx.createOscillator(); m.frequency.value = f * ratio;
      const mg = ctx.createGain(); mg.gain.value = 0;
      const idx = f * (ratio > 2 ? 0.9 : 1.6);
      mg.gain.setValueAtTime(idx, t); mg.gain.setTargetAtTime(0, t, 0.35);
      m.connect(mg); mg.connect(car.frequency);
      voice(m, [m, mg], t, t + 2.5);
      partial(d, t, { f: f * 2.001, a: 0.01, g: g * 0.08, d2: 1.8 * L });
    },
  };
  // The ladder walk: mostly steps and small skips, drawn toward a centre register, shy of repeating itself.
  let cur = LADDER.indexOf(69), recent = [69, 74];
  const pickPitch = (open) => {
    const centre = lerp(73, 82, open), lo = open > 0.4 ? 67 : 60, hi = open > 0.4 ? 91 : 86;
    const W = [];
    for (const k of [-4, -3, -2, -1, 1, 2, 3, 4]) {
      const j = cur + k; if (j < 0 || j >= LADDER.length) continue;
      const m = LADDER[j]; if (m < lo || m > hi) continue;
      let w = { 1: 3, 2: 3, 3: 1.4, 4: 0.6 }[Math.abs(k)];
      w *= Math.exp(-(((m - centre) / 8) ** 2));
      if (recent.includes(m)) w *= 0.15;
      W.push([j, w]);
    }
    if (!W.length) { cur = LADDER.indexOf(74); return 74; }
    let s = W.reduce((a, [, w]) => a + w, 0) * mus();
    for (const [j, w] of W) { s -= w; if (s <= 0) { cur = j; break; } }
    const m = LADDER[cur];
    recent = [m, recent[0]];
    return m;
  };
  const note = (t, m, { g = 1, kind = null, L = 1, low = false } = {}) => {
    if (!room()) return;
    const f = midiHz(m);
    const s = slots[slotN++ % slots.length];
    // somewhere around you: any direction, some above, at a distance (the low ones far and large)
    const az = mus() * Math.PI * 2;
    const dist = low ? 28 + mus() * 20 : 6 + 30 * Math.pow(mus(), 1.4);
    const y = low ? 2 + mus() * 4 : 1 + mus() * 12;
    setPos(s.p, Math.sin(az) * dist, y, -Math.cos(az) * dist);
    // (eased, not stepped: the slot's last tail may still be ringing)
    s.lp.frequency.setTargetAtTime(1800 + 7000 * Math.exp(-dist / 18), t - 0.04, 0.015);
    s.wet.gain.setTargetAtTime(0.45 + 0.6 * clamp(dist / 36) + 0.5 * Math.max(st.swell, st.slip), t - 0.04, 0.015);
    if (!kind) {
      const r = mus();
      kind = low ? (r < 0.6 ? 'bowl' : 'felt')
        : m >= 79 ? (r < 0.5 ? 'glass' : r < 0.8 ? 'bell' : 'bowl')
          : (r < 0.3 ? 'felt' : r < 0.55 ? 'glass' : r < 0.8 ? 'bell' : 'bowl');
    }
    // high notes softer (they carry, and the ear is keener up there); a little life in every one
    const peak = 0.055 * g * (0.72 + 0.28 * mus()) * Math.min(1.25, Math.pow(700 / f, 0.35));
    timbres[kind](s.in, t, f, peak, L);
    E.notes.push({ t: +t.toFixed(2), m, kind, d: Math.round(dist) }); if (E.notes.length > 200) E.notes.shift();
  };
  // When: a fresh draw per gap, its length decided when it is due, so the passing can shorten one that is
  // already running. Mostly 7-23 s, now and then a long silence; sometimes a second note close behind.
  let lastNote = ctx.currentTime - 4, gapU = mus(), gapNow = Infinity, sinceLow = 2, sincePair = 1;
  const gapFor = (u, open) => {
    const calm = u < 0.12 ? 25 + u / 0.12 * 11 : 7 + 16 * Math.pow((u - 0.12) / 0.88, 1.3);
    return lerp(calm, 1.8 + 3.6 * u, smooth(0.05, 0.7, open));
  };
  const notes = (now) => {
    const open = Math.max(st.swell, st.slip * 0.8);
    if (st.fade > 0.4) { lastNote = now; gapNow = Infinity; return; } // nothing new as the world goes
    // a gap only ever shortens while it runs: once the passing has hurried it, it stays hurried
    gapNow = Math.min(gapNow, gapFor(gapU, open));
    if (now < lastNote + gapNow) return;
    lastNote = now; gapU = mus(); gapNow = Infinity;
    const L = 1 + 1.2 * open, t = now + 0.05 + mus() * 0.2, G = 1 - 0.35 * open; // longer, and a little softer
    // chance is shaped, not flat: the longer since the last low note or the last pair, the likelier the next,
    // so they neither cluster nor vanish for a whole ride
    sinceLow++; sincePair++;
    if (open < 0.3 && sinceLow > 4 && mus() < 0.1 * (sinceLow - 4)) {
      sinceLow = 0;
      note(t, LOWS[Math.floor(mus() * LOWS.length)], { low: true, g: 1.2 * G, L });
      return;
    }
    const m = pickPitch(open);
    note(t, m, { L, g: G });
    if (sincePair > 1 && mus() < 0.08 * sincePair + 0.3 * open) { // an answer, close behind, softer
      sincePair = 0;
      note(t + 0.7 + mus() * 2.2, pickPitch(open), { L, g: 0.7 * G });
    }
  };

  // ---------------------------------------------------------------- the weather
  // Gusts every 5-14 s pick which resonators lead; the weather under them drifts over minutes.
  let weather = 0.55, lead = [2, 3], nextGust = ctx.currentTime + 0.5;
  const gust = (now) => {
    weather = clamp(weather + (wx() - 0.5) * 0.2, 0.3, 1);
    // keep one leader, move or add others to a neighbour: the colour shifts, it does not jump
    const keep = lead[Math.floor(wx() * lead.length)];
    const next = new Set([keep]);
    const extra = 1 + (wx() < 0.45 ? 1 : 0);
    for (let i = 0; i < extra; i++) next.add(clamp(keep + Math.round((wx() - 0.5) * 5), 0, bands.length - 1));
    lead = [...next];
    const strength = weather * (0.6 + 0.4 * wx());
    bands.forEach((b, i) => {
      const on = lead.includes(i);
      const lvl = on ? 0.55 + 0.45 * wx() : 0.07 + 0.14 * wx();
      b.g.gain.setTargetAtTime(BED_RMS * b.w * lvl * strength, now, 3 + wx() * 6);
      // wind whistles a touch higher when it blows harder
      b.bp.detune.setTargetAtTime((lvl * strength - 0.3) * 28 + (wx() - 0.5) * 12, now, 5 + wx() * 6);
    });
    breath.gain.setTargetAtTime(BREATH * (0.35 + 0.65 * strength), now, 3 + wx() * 4);
    breathBP.frequency.setTargetAtTime(260 + 420 * strength * wx(), now, 4 + wx() * 4);
    padVoices.forEach((v) => v.g.gain.setTargetAtTime(v.w * (0.35 + 0.65 * wx()), now, 8 + wx() * 8));
    nextGust = now + 5 + wx() * 9;
  };

  // ---------------------------------------------------------------- cloth: a soft low flap and a wooden creak
  const clothS = source('cloth');
  const clothGate = ctx.createGain(); clothGate.gain.value = 0; clothGate.connect(clothS.in);
  const flapSrc = ctx.createBufferSource(); flapSrc.buffer = BROWN; flapSrc.loop = true; flapSrc.playbackRate.value = 0.8;
  const flapLP = biq('bandpass', 170, 0.9); // a body of cloth, not a rumble: nothing under ~80 Hz
  const flap = ctx.createGain(); flap.gain.value = 0.5;
  flapSrc.connect(flapLP); flapLP.connect(flap); flap.connect(clothGate); flapSrc.start();
  // the flap: a slow uneven pulse from two near-rates beating (kept positive: it swells, it never inverts)
  const lfo = (freq, depth, target) => { const o = ctx.createOscillator(); o.frequency.value = freq; const g = ctx.createGain(); g.gain.value = depth; o.connect(g); g.connect(target); o.start(); return o; };
  lfo(0.37, 0.28, flap.gain); lfo(0.23, 0.2, flap.gain); lfo(0.07, 40, flapLP.frequency);
  let nextCreak = ctx.currentTime + 4;
  const creak = (t) => {
    const g = 0.5 + rnd() * 0.5, f0 = 70 + rnd() * 40, dur = 0.4 + rnd() * 0.7;
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(f0, t); o.frequency.linearRampToValueAtTime(f0 * (0.85 + rnd() * 0.4), t + dur);
    // the grain of wood: a slow irregular stick-slip, through a dark resonance
    const am = ctx.createOscillator(); am.type = 'triangle'; am.frequency.value = 14 + rnd() * 14; const amg = ctx.createGain(); amg.gain.value = 0.5;
    const vca = ctx.createGain(); vca.gain.value = 0.5; am.connect(amg); amg.connect(vca.gain);
    const bp = biq('bandpass', 480 + rnd() * 300, 5);
    const lp = biq('lowpass', 1100, 0.5);
    const e = ctx.createGain(); e.gain.value = 0;
    e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(0.35 * g, t + dur * 0.35); e.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(vca); vca.connect(bp); bp.connect(lp); lp.connect(e); e.connect(clothGate);
    am.start(t); am.stop(t + dur + 0.05);
    voice(o, [o, am, amg, vca, bp, lp, e], t, t + dur + 0.05);
  };

  // ---------------------------------------------------------------- the pulse
  // A hoof on soft ground: a round sine that sinks a little in pitch, its octave for small speakers, and a
  // soft knock a third of the way up for the moment of contact. No noise but a breath of dark earth.
  const thump = (dest, t, f0, g, { dur = 0.15, h2 = 0.45, knock = 0.14, earth = 0 } = {}) => {
    partial(dest, t, { f: f0 * 1.3, f2: f0, glide: 0.05, a: 0.005, g, d2: dur });
    partial(dest, t, { f: f0 * 2.5, f2: f0 * 2, glide: 0.04, a: 0.004, g: g * h2, d2: dur * 0.6 });
    if (knock > 0) partial(dest, t, { type: 'triangle', f: f0 * 3.3, f2: f0 * 2.9, glide: 0.02, a: 0.0025, g: g * knock, d2: dur * 0.22 });
    if (earth > 0) burst(dest, t, { f: 220, q: 0.6, a: 0.008, d: dur * 0.5, g: g * earth, rate: 0.7 });
  };
  const hoof = (which, own) => {
    if (!room()) return;
    const f = FEET[which & 3];
    const open = Math.max(st.slip, st.swell * 0.85), body = 1 - 0.93 * smooth(0, 0.75, open);
    if (body < 0.03) return;
    const t = ctx.currentTime + 0.005 + rnd() * 0.015;
    const v = 0.82 + rnd() * 0.3; // no two alike
    const f0 = f.f * (0.96 + rnd() * 0.08);
    if (own) {
      const p = footP[which & 3];
      setPan(p, ...local(f.p[0], f.p[1], f.p[2]));
      thump(p, t, f0, 0.075 * v * body * f.body, { dur: 0.15 + rnd() * 0.04, earth: 0.5 });
    } else {
      const s = source('other');
      if (!(s.d < s.cfg.gate)) return;
      const near = 1 - smooth(50, 80, s.d);
      if (near <= 0.001) return;
      thump(s.in, t, f0 * 0.95, 0.15 * v * body * near * f.body, { dur: 0.18, knock: 0.05 });
    }
  };

  // ---------------------------------------------------------------- the robot, close on the left, at the horse's neck
  let robotN = 0;
  const robotStep = () => {
    if (!room()) return;
    setPan(robotP, ...local(...ROBOT));
    const t = ctx.currentTime + 0.003 + rnd() * 0.01, v = 0.8 + rnd() * 0.3;
    const body = 1 - 0.9 * smooth(0, 0.75, Math.max(st.slip, st.swell * 0.85));
    thump(robotG, t, 150 + rnd() * 12, 0.03 * v * body, { dur: 0.09, h2: 0.3, knock: 0.1 });
    // now and then, a faint pitched tick from inside it: a note of the set, very small
    if ((robotN++ % 3) === 0 && rnd() < 0.7) {
      const m = [81, 84, 86][Math.floor(rnd() * 3)];
      partial(robotG, t + 0.04 + rnd() * 0.03, { f: midiHz(m), a: 0.002, g: 0.0035 * v, d2: 0.12 });
    }
  };

  // ---------------------------------------------------------------- the runner's message
  // The one quick, articulate sound: clocked-out blips, sliding calls, and a held interval, all in the set.
  let msgN = 0;
  const runnerMessage = () => {
    if (!room()) return;
    const r = mulberry(0xa11 + 977 * msgN++);
    const s = source('runner'), dest = s.in;
    const t0 = ctx.currentTime + 1.5 + r() * 1.0; // late, like thunder
    const pick = (lo, hi) => { const c = LADDER.filter((m) => m >= lo && m <= hi); return c[Math.floor(r() * c.length)]; };
    const g = 0.12;
    let t = t0;
    // 1. a data burst: quick soft blips on the set, like a pattern being clocked out
    const nBits = 9 + Math.floor(r() * 6);
    for (let i = 0; i < nBits; i++) {
      partial(dest, t, { f: midiHz(pick(76, 88)), a: 0.003, hold: 0.015 + r() * 0.02, g: g * (0.3 + r() * 0.3), d2: 0.08 });
      t += 0.05 + (r() < 0.25 ? 0.05 : 0);
    }
    t += 0.14;
    // 2. calls: slides from one note of the set to another
    const nSlur = 3 + Math.floor(r() * 2);
    for (let i = 0; i < nSlur; i++) {
      const a = midiHz(pick(74, 86)), b = midiHz(pick(69, 88)), dur = 0.1 + r() * 0.08;
      partial(dest, t, { f: a, f2: b, glide: dur, a: 0.008, hold: dur * 0.6, g: g * 0.6, d2: 0.18 });
      t += dur + 0.06 + r() * 0.05;
    }
    t += 0.12;
    // 3. a sung interval, held, a fourth or a fifth, with a slow vibrato: the last word, untranslatable
    const lo = midiHz(r() < 0.5 ? 69 : 74), hi = lo * (r() < 0.5 ? 4 / 3 : 3 / 2), hold = 0.8 + r() * 0.5;
    partial(dest, t, { f: lo, a: 0.15, hold, g: g * 0.5, d2: 1.6, vib: 16, vibRate: 5.1 });
    partial(dest, t + 0.09, { f: hi, a: 0.18, hold: hold - 0.09, g: g * 0.4, d2: 1.8, vib: 20, vibRate: 5.6 });
    partial(dest, t, { type: 'triangle', f: lo / 2, a: 0.15, hold, g: g * 0.12, d2: 1.2 });
  };

  // ---------------------------------------------------------------- the tall one sets down
  const tallStep = () => {
    if (!room()) return;
    const s = source('tall'), dest = s.in;
    const t = ctx.currentTime + 0.25 + rnd() * 0.3; // far away: sound takes its time
    const v = 0.85 + rnd() * 0.3;
    // the weight: a very low falling sine, with octave and twelfth for small speakers
    partial(dest, t, { f: 46, f2: 31, glide: 0.8, a: 0.08, hold: 0.2, g: 0.13 * v, d2: 2.2 });
    partial(dest, t, { f: 92, f2: 64, glide: 0.6, a: 0.06, hold: 0.1, g: 0.07 * v, d2: 1.5 });
    partial(dest, t, { type: 'triangle', f: 138, f2: 96, glide: 0.5, a: 0.05, g: 0.03 * v, d2: 0.9 });
    // the ground answering: a long dark rumble (no highs in it at all)
    burst(dest, t, { f: 150, q: 0.6, a: 0.12, d: 1.8, g: 0.15 * v, rate: 0.7 });
  };

  // ---------------------------------------------------------------- the passing, each frame (throttled)
  let lastT = -1, last = { slip: -1, swell: -1, fade: -1 };
  const update = () => {
    resume();
    const now = ctx.currentTime;
    if (!running()) return;
    const { slip, swell, fade } = st, open = Math.max(swell, slip * 0.8);
    const changed = Math.abs(slip - last.slip) + Math.abs(swell - last.swell) + Math.abs(fade - last.fade) > 0.002;
    if (now - lastT > 0.1 || (changed && now - lastT > 0.03)) {
      lastT = now; last = { ...st };
      const tau = 0.5;
      // fade: toward true silence
      const f = 1 - fade;
      fadeG.gain.setTargetAtTime(fade >= 0.999 ? 0 : f * f, now, 0.25);
      // the wind rises and opens: the bed swells, the high bank and the chord come in, the room grows
      const o = smooth(0, 1, open);
      bed.gain.setTargetAtTime(1 + 0.35 * o, now, 0.8);
      high.gain.setTargetAtTime(0.14 * Math.pow(smooth(0.05, 0.9, Math.max(swell, slip * 0.6)), 1.3), now, 0.9);
      chord.gain.setTargetAtTime(0.035 * Math.pow(smooth(0.1, 1, Math.max(swell, slip * 0.5)), 1.5), now, 0.9);
      chordLP.frequency.setTargetAtTime(1800 + 2600 * swell, now, tau);
      longRet.gain.setTargetAtTime(0.42 + 0.35 * o, now, tau);
      bedToLong.gain.setTargetAtTime(0.55 + 0.5 * o, now, tau);
      shortRet.gain.setTargetAtTime(0.35 * (1 - 0.6 * slip), now, tau);
      // overexposure: the low end thins, the air above 1.6 kHz lifts a little (the presence dip stays)
      hiShelf.gain.setTargetAtTime(3 * swell, now, tau);
      loShelf.gain.setTargetAtTime(-7 * Math.max(swell, slip * 0.7), now, tau);
      pad.gain.setTargetAtTime(PAD * (1 - 0.5 * o), now, 1.5);
      // cloth: only within reach
      const cs = src.get('cloth');
      clothGate.gain.setTargetAtTime(cs ? 0.4 * (1 - smooth(110, 150, cs.d)) : 0, now, 0.8);
    }
    // occasional events, scheduled from the frame, never in arrears
    if (now > nextGust) gust(now);
    notes(now);
    const cs = src.get('cloth');
    if (now > nextCreak) {
      nextCreak = now + 3 + rnd() * 8;
      if (cs && cs.d < 150 && room()) creak(now + 0.05);
    }
  };

  return Object.assign(E, { out, hoof, robotStep, runnerMessage, tallStep, place, update });
}
