// The sound of the ride. A quiet forest heard from horseback: greyscale to the ear too. Soft, close,
// unhurried, mostly air. Pure Web Audio synthesis; nothing is loaded.
//
//   const sound = createSound(world)      installs world.audio; returns:
//   sound.hoof(which, own)                a hoof lands. which: 0..3 (LH, LF, RH, RF); own: true for the visitor's horse
//   sound.robotStep()                     the robot's footfall ahead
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
// The graph:  sources -> bus -> (dry, short room, long room) -> sum -> shelves -> glue -> limiter -> fade -> out
// The passing (slip, swell) thins the hooves to pencil taps, opens a high chord in the air, lengthens the
// room and lifts the highs until it feels overexposed; then everything settles back.

// Mount-local places (metres). The mount origin is the seat floor, SEAT_HEIGHT (1.2) above the ground;
// these mirror path.js and figures.js (ROBOT_OFFSET) without importing them, so this file stands alone.
const GROUND = -1.2;
const FEET = [ // LH, LF, RH, RF: a little left/right, front/back of the rider
  { p: [-0.24, GROUND, 0.85], f: 118, body: 1.0, crunch: 0.9 },
  { p: [-0.22, GROUND, -0.72], f: 132, body: 0.86, crunch: 1.1 },
  { p: [0.25, GROUND, 0.9], f: 112, body: 0.95, crunch: 0.8 },
  { p: [0.21, GROUND, -0.68], f: 138, body: 0.82, crunch: 1.0 },
];
const ROBOT = [-0.8, GROUND + 0.1, -4.75];

// Per named source: how it falls off with distance, and how far away it stops being heard at all.
const SOURCES = {
  runner: { ref: 18, roll: 0.7, gate: Infinity },
  other: { ref: 6, roll: 1.0, gate: 80 },
  tall: { ref: 60, roll: 0.45, gate: Infinity },
  cloth: { ref: 25, roll: 1.0, gate: 150 },
  life: { ref: 20, roll: 0.8, gate: Infinity },
};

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
  // For tests: the engine's output node and its count of live one-shots. Not part of the interface.
  Object.defineProperty(api, 'debug', { get: () => (A ? { out: A.out, live: () => A.live, made: () => A.made } : null) });
  return api;
}

// ------------------------------------------------------------------------------------------ the engine
function build(ctx, world, placed, st) {
  const SR = ctx.sampleRate;
  const rnd = mulberry(0x1ed4);
  const E = { live: 0, made: 0, warned: false };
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
  const noiseBuf = (secs, ch = 1, seed = 1) => {
    const r = mulberry(seed), b = ctx.createBuffer(ch, Math.floor(SR * secs), SR);
    for (let c = 0; c < ch; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = r() * 2 - 1; }
    return b;
  };
  const WHITE = noiseBuf(3, 1, 7);
  const AIR = noiseBuf(6, 2, 11); // decorrelated left and right
  // A brownish rumble for the enormous things.
  const BROWN = (() => {
    const r = mulberry(13), b = ctx.createBuffer(1, SR * 4, SR), d = b.getChannelData(0);
    let y = 0, m = 0;
    for (let i = 0; i < d.length; i++) { y = 0.985 * y + 0.15 * (r() * 2 - 1); d[i] = y; m = Math.max(m, Math.abs(y)); }
    for (let i = 0; i < d.length; i++) d[i] /= m;
    return b;
  })();
  // A room: noise under a decay, darkening as it goes (low branches eat the highs first).
  const impulse = (secs, bright, seed) => {
    const r = mulberry(seed), n = Math.floor(SR * secs), b = ctx.createBuffer(2, n, SR);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c); let y = 0;
      for (let i = 0; i < n; i++) {
        const t = i / n, k = bright * (1 - 0.85 * t) + 0.02; // one-pole lowpass that closes over time
        y += k * ((r() * 2 - 1) - y);
        const pre = Math.min(1, i / (SR * 0.012)); // a soft onset, no pre-echo click
        d[i] = y * pre * Math.pow(1 - t, 2.2) * Math.exp(-t * 2);
      }
    }
    return b;
  };

  // ---------------------------------------------------------------- the output chain
  const out = ctx.createGain(); out.gain.value = 1; out.connect(ctx.destination);
  const fadeG = ctx.createGain(); fadeG.gain.value = 0; fadeG.connect(out);
  fadeG.gain.setTargetAtTime(1, ctx.currentTime + 0.05, 1.2); // an unhurried start
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -9; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.12;
  limiter.connect(fadeG);
  const glue = ctx.createDynamicsCompressor();
  glue.threshold.value = -24; glue.knee.value = 12; glue.ratio.value = 2.5; glue.attack.value = 0.01; glue.release.value = 0.4;
  glue.connect(limiter);
  const master = ctx.createGain(); master.gain.value = 0.45; master.connect(glue);
  const hiShelf = ctx.createBiquadFilter(); hiShelf.type = 'highshelf'; hiShelf.frequency.value = 4200; hiShelf.gain.value = 0;
  const loShelf = ctx.createBiquadFilter(); loShelf.type = 'lowshelf'; loShelf.frequency.value = 220; loShelf.gain.value = 0;
  const floor = ctx.createBiquadFilter(); floor.type = 'highpass'; floor.frequency.value = 24; floor.Q.value = 0.5;
  hiShelf.connect(loShelf); loShelf.connect(floor); floor.connect(master);
  const sum = hiShelf;

  // Two rooms: the forest close round you, and the long bright one that opens during the passing.
  const shortVerb = ctx.createConvolver(); shortVerb.buffer = impulse(2.2, 0.35, 21);
  const longVerb = ctx.createConvolver(); longVerb.buffer = impulse(6.5, 0.75, 22);
  const shortRet = ctx.createGain(); shortRet.gain.value = 0.55; shortVerb.connect(shortRet); shortRet.connect(sum);
  const longRet = ctx.createGain(); longRet.gain.value = 0.08; longVerb.connect(longRet); longRet.connect(sum);
  // Sends: everything feeds the bus; the bus feeds dry and both rooms.
  const bus = ctx.createGain(); bus.connect(sum);
  const toShort = ctx.createGain(); toShort.gain.value = 0.35; bus.connect(toShort); toShort.connect(shortVerb);
  const toLong = ctx.createGain(); toLong.gain.value = 0.25; bus.connect(toLong); toLong.connect(longVerb);

  // ---------------------------------------------------------------- panners
  const panner = (ref, roll, max = 2000) => {
    const p = ctx.createPanner();
    try { p.panningModel = 'HRTF'; } catch (e) { p.panningModel = 'equalpower'; }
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

  // The visitor's own horse: one panner per foot, and two buses so the passing can thin the body away.
  const footP = FEET.map((f) => { const p = panner(2.4, 1); p.connect(bus); const q = local(...f.p); setPos(p, ...q); return p; });
  const robotP = panner(3, 1); robotP.connect(bus); setPos(robotP, ...local(...ROBOT));

  const src = new Map(); // name -> { p, in, cfg }
  const source = (name) => {
    let s = src.get(name);
    if (s) return s;
    const cfg = SOURCES[name] || { ref: 10, roll: 1, gate: Infinity };
    const p = panner(cfg.ref, cfg.roll); p.connect(bus);
    const input = ctx.createGain(); input.connect(p);
    s = { p, in: input, cfg, d: Infinity };
    const q = placed.get(name);
    if (q) { setPos(p, q[0], q[1], q[2]); s.d = Math.hypot(q[0], q[1], q[2]); }
    else setPos(p, 0, 0, -1000);
    src.set(name, s);
    return s;
  };
  const place = (name) => {
    const s = source(name), q = placed.get(name);
    s.d = Math.hypot(q[0], q[1], q[2]);
    setPos(s.p, q[0], q[1], q[2], 0.08);
  };
  for (const n of ['runner', 'other', 'tall', 'cloth']) source(n);

  // ---------------------------------------------------------------- one-shot plumbing
  // Every voice ends: its source is stopped by schedule and, when it ends, every node of it is disconnected.
  const MAX_LIVE = 260;
  const room = () => running() && E.live < MAX_LIVE;
  const voice = (s, nodes, t0, t1) => {
    E.live++; E.made++;
    s.onended = () => { E.live--; for (const n of nodes) { try { n.disconnect(); } catch (e) { /* already */ } } };
    s.start(t0); s.stop(t1);
  };
  // Filtered noise burst: buffer -> filter -> gain(env) -> dest.
  const burst = (dest, t, { type = 'bandpass', f = 1000, q = 0.7, a = 0.003, d = 0.08, g = 0.1, rate = 1, buf = WHITE, f2 = 0 }) => {
    const s = ctx.createBufferSource(); s.buffer = buf; s.playbackRate.value = rate;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    if (f2) { fl.frequency.setValueAtTime(f, t); fl.frequency.exponentialRampToValueAtTime(f2, t + a + d); }
    const e = ctx.createGain(); e.gain.value = 0;
    e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(g, t + a); e.gain.setTargetAtTime(0, t + a, d / 3);
    s.connect(fl); fl.connect(e); e.connect(dest);
    const off = rnd() * (buf.duration - (a + d * 2.5) - 0.05);
    s.loop = false;
    E.live++; E.made++;
    s.onended = () => { E.live--; s.disconnect(); fl.disconnect(); e.disconnect(); };
    s.start(t, Math.max(0, off)); s.stop(t + a + d * 2.5 + 0.02);
  };
  // A pitched blip: oscillator with a pitch path and an envelope.
  const tone = (dest, t, { type = 'sine', f = 440, f2 = 0, glide = 0.05, a = 0.004, d = 0.1, g = 0.05, hold = 0, vib = 0, vibRate = 5.5 }) => {
    const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + glide);
    const e = ctx.createGain(); e.gain.value = 0;
    e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(g, t + a);
    if (hold) e.gain.setValueAtTime(g, t + a + hold);
    e.gain.setTargetAtTime(0, t + a + hold, d / 3);
    o.connect(e); e.connect(dest);
    const nodes = [o, e];
    if (vib) {
      const l = ctx.createOscillator(); l.frequency.value = vibRate; const lg = ctx.createGain(); lg.gain.value = vib;
      l.connect(lg); lg.connect(o.detune); l.start(t); l.stop(t + a + hold + d * 2.5 + 0.02); nodes.push(l, lg);
    }
    voice(o, nodes, t, t + a + hold + d * 2.5 + 0.02);
  };

  // ---------------------------------------------------------------- the air
  // Canopy hiss: high, wide, and breathing slowly; a lower band under it, barely there.
  const air = ctx.createBufferSource(); air.buffer = AIR; air.loop = true;
  const canopyHP = ctx.createBiquadFilter(); canopyHP.type = 'highpass'; canopyHP.frequency.value = 2600; canopyHP.Q.value = 0.4;
  const canopyLP = ctx.createBiquadFilter(); canopyLP.type = 'lowpass'; canopyLP.frequency.value = 9000; canopyLP.Q.value = 0.3;
  const canopy = ctx.createGain(); canopy.gain.value = 0.012;
  air.connect(canopyHP); canopyHP.connect(canopyLP); canopyLP.connect(canopy); canopy.connect(bus);
  const lowBand = ctx.createBiquadFilter(); lowBand.type = 'bandpass'; lowBand.frequency.value = 380; lowBand.Q.value = 0.5;
  const low = ctx.createGain(); low.gain.value = 0.008;
  air.connect(lowBand); lowBand.connect(low); low.connect(bus);
  // breathing: two slow, unrelated swells on the canopy, one on the low band
  const lfo = (freq, depth, target) => { const o = ctx.createOscillator(); o.frequency.value = freq; const g = ctx.createGain(); g.gain.value = depth; o.connect(g); g.connect(target); o.start(); return o; };
  lfo(0.047, 0.0055, canopy.gain); lfo(0.113, 0.003, canopy.gain); lfo(0.031, 0.004, low.gain);
  lfo(0.021, 700, canopyHP.frequency);
  air.start();

  // ---------------------------------------------------------------- the light (only during the passing)
  // A luminous chord in the air: high, slow-beating sine pairs, plus a bloom of very high air.
  const chord = ctx.createGain(); chord.gain.value = 0;
  const chordLP = ctx.createBiquadFilter(); chordLP.type = 'lowpass'; chordLP.frequency.value = 2500; chordLP.Q.value = 0.3;
  chord.connect(chordLP); chordLP.connect(toLong); chordLP.connect(bus);
  const chordToLong = ctx.createGain(); chordToLong.gain.value = 1.2; chordLP.connect(chordToLong); chordToLong.connect(longVerb);
  for (const [f, w] of [[587.33, 1], [880, 0.9], [1108.73, 0.7], [1318.5, 0.6], [1760, 0.4], [2217.5, 0.25], [2637, 0.15]]) {
    for (const det of [-3, 4]) {
      const o = ctx.createOscillator(); o.frequency.value = f; o.detune.value = det + (rnd() - 0.5) * 2;
      const g = ctx.createGain(); g.gain.value = 0.5 * w / 7;
      // each partial breathes on its own so the chord shimmers rather than sits
      const l = ctx.createOscillator(); l.frequency.value = 0.05 + rnd() * 0.12; const lg = ctx.createGain(); lg.gain.value = 0.35 * w / 7;
      l.connect(lg); lg.connect(g.gain); o.connect(g); g.connect(chord); o.start(); l.start();
    }
  }
  const bloomHP = ctx.createBiquadFilter(); bloomHP.type = 'highpass'; bloomHP.frequency.value = 7000; bloomHP.Q.value = 0.5;
  const bloom = ctx.createGain(); bloom.gain.value = 0;
  air.connect(bloomHP); bloomHP.connect(bloom); bloom.connect(toLong); bloom.connect(bus);

  // ---------------------------------------------------------------- cloth: a faint flap and creak, high and far
  const clothS = source('cloth');
  const clothGate = ctx.createGain(); clothGate.gain.value = 0; clothGate.connect(clothS.in);
  const flapBP = ctx.createBiquadFilter(); flapBP.type = 'bandpass'; flapBP.frequency.value = 700; flapBP.Q.value = 0.8;
  const flap = ctx.createGain(); flap.gain.value = 0;
  air.connect(flapBP); flapBP.connect(flap); flap.connect(clothGate);
  // the flap: a slow uneven pulse made from two near-rates beating
  lfo(0.37, 0.5, flap.gain); lfo(0.23, 0.4, flap.gain); lfo(0.09, 260, flapBP.frequency);
  let nextCreak = ctx.currentTime + 4;
  const creak = (t) => {
    const g = 0.5 + rnd() * 0.5, f0 = 70 + rnd() * 50, dur = 0.35 + rnd() * 0.6;
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(f0, t); o.frequency.linearRampToValueAtTime(f0 * (0.85 + rnd() * 0.4), t + dur);
    // the grain of wood: a fast irregular stick-slip
    const am = ctx.createOscillator(); am.type = 'square'; am.frequency.value = 18 + rnd() * 20; const amg = ctx.createGain(); amg.gain.value = 0.5;
    const vca = ctx.createGain(); vca.gain.value = 0.5; am.connect(amg); amg.connect(vca.gain);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900 + rnd() * 700; bp.Q.value = 6;
    const e = ctx.createGain(); e.gain.value = 0;
    e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(0.4 * g, t + dur * 0.3); e.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(vca); vca.connect(bp); bp.connect(e); e.connect(clothGate);
    am.start(t); am.stop(t + dur + 0.05);
    voice(o, [o, am, amg, vca, bp, e], t, t + dur + 0.05);
  };

  // ---------------------------------------------------------------- the visitor's horse
  // Body and taps go through separate gains per hit so the passing can trade one for the other.
  const hoof = (which, own) => {
    if (!room()) return;
    const f = FEET[which & 3];
    const slip = st.slip, body = 1 - 0.88 * smooth(0, 0.8, slip), tap = smooth(0.05, 0.7, slip);
    const t = ctx.currentTime + 0.005 + rnd() * 0.018;
    const v = 0.8 + rnd() * 0.35; // no two alike
    let dest;
    if (own) {
      dest = footP[which & 3];
      setPos(dest, ...local(f.p[0] + (rnd() - 0.5) * 0.06, f.p[1], f.p[2] + (rnd() - 0.5) * 0.08));
    } else {
      const s = source('other');
      if (!(s.d < s.cfg.gate)) return;
      // barely: and the further, the duller
      const near = 1 - smooth(55, 80, s.d);
      if (near <= 0.001) return;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 250 + 1800 * Math.exp(-s.d / 22); lp.Q.value = 0.5;
      const g = ctx.createGain(); g.gain.value = 2 * near;
      lp.connect(g); g.connect(s.in);
      // the per-hit filter lives as long as the hit, then goes with it
      const k = ctx.createConstantSource ? ctx.createConstantSource() : null;
      if (k) { const z = ctx.createGain(); z.gain.value = 0; k.connect(z); z.connect(lp); voice(k, [k, z, lp, g], t, t + 0.6); }
      dest = lp;
    }
    // the thud: duff and soil, a low soft push
    if (body > 0.02) {
      burst(dest, t, { type: 'lowpass', f: 420 * (0.85 + rnd() * 0.3), q: 0.9, a: 0.004, d: 0.075, g: 0.18 * v * body * f.body, rate: 0.6 });
      tone(dest, t, { f: f.f * (1.25 + rnd() * 0.1), f2: f.f * 0.62, glide: 0.07, a: 0.003, d: 0.09, g: 0.1 * v * body * f.body });
      // needles and leaf litter, a hair after
      burst(dest, t + 0.006 + rnd() * 0.012, { f: 1700 + rnd() * 1800, q: 0.8, a: 0.002, d: 0.045 + rnd() * 0.04, g: 0.025 * v * body * f.crunch });
      const r = rnd();
      if (r < 0.06) { // a twig
        const tt = t + 0.01 + rnd() * 0.02;
        for (let i = 0, n = 2 + Math.floor(rnd() * 3); i < n; i++) burst(dest, tt + i * (0.006 + rnd() * 0.014), { type: 'highpass', f: 2800 + rnd() * 1500, q: 0.7, a: 0.0008, d: 0.006, g: 0.05 * v * body });
      } else if (r < 0.1) { // a stone underfoot
        const sf = 700 + rnd() * 500;
        tone(dest, t + 0.004, { f: sf, a: 0.001, d: 0.035, g: 0.02 * v * body });
        tone(dest, t + 0.004, { f: sf * 2.71, a: 0.001, d: 0.02, g: 0.01 * v * body });
      }
    }
    // the pencil tap: thin, dry, close
    if (tap > 0.02) {
      burst(dest, t, { f: 3300 + rnd() * 900, q: 2.5, a: 0.0008, d: 0.012, g: 0.05 * v * tap });
      tone(dest, t, { f: 1900 + rnd() * 500, a: 0.001, d: 0.018, g: 0.012 * v * tap });
    }
  };

  // ---------------------------------------------------------------- the robot, ahead and a little left
  let robotN = 0;
  const robotStep = () => {
    if (!room()) return;
    setPos(robotP, ...local(...ROBOT));
    const t = ctx.currentTime + 0.003 + rnd() * 0.01, v = 0.8 + rnd() * 0.3;
    const body = 1 - 0.85 * smooth(0, 0.8, st.slip);
    burst(robotP, t, { type: 'lowpass', f: 300, q: 0.7, a: 0.006, d: 0.07, g: 0.16 * v * body, rate: 0.5 });
    // cloth brushing the shin
    burst(robotP, t - 0.04, { f: 2600 + rnd() * 1200, q: 0.6, a: 0.05, d: 0.09, g: 0.016 * v });
    // a tiny servo settling, not every step, never quite the same
    if ((robotN++ & 1) === 0 || rnd() < 0.3) {
      const tt = t + 0.03 + rnd() * 0.03, sf = 3400 + rnd() * 900;
      tone(robotP, tt, { type: 'triangle', f: sf, f2: sf * (0.94 + rnd() * 0.04), glide: 0.03, a: 0.001, d: 0.022, g: 0.006 * v });
      burst(robotP, tt + 0.035, { type: 'highpass', f: 5000, q: 0.7, a: 0.0005, d: 0.004, g: 0.012 * v });
    }
  };

  // ---------------------------------------------------------------- the runner's message
  let msgN = 0;
  const runnerMessage = () => {
    if (!room()) return;
    const r = mulberry(0xa11 + 977 * msgN++);
    const s = source('runner'), dest = s.in;
    const t0 = ctx.currentTime + 1.5 + r() * 1.0; // late, like thunder
    const base = 1180 * Math.pow(2, (Math.floor(r() * 3) - 1) / 12); // the same voice, a slightly different key
    const g = 0.13;
    let t = t0;
    // 1. a data burst: quick bright blips on a small set of pitches, like a pattern being clocked out
    const set = [1, 9 / 8, 4 / 3, 3 / 2, 2];
    const nBits = 9 + Math.floor(r() * 6);
    for (let i = 0; i < nBits; i++) {
      const p = base * set[Math.floor(r() * set.length)] * 1.5;
      tone(dest, t, { type: 'sine', f: p, a: 0.002, d: 0.025, hold: 0.015 + r() * 0.02, g: g * (0.35 + r() * 0.3) });
      t += 0.045 + (r() < 0.25 ? 0.05 : 0);
    }
    t += 0.12;
    // 2. a bird phrase: falling and rising slurs, each a little different
    const nSlur = 3 + Math.floor(r() * 2);
    for (let i = 0; i < nSlur; i++) {
      const a = base * (1.6 + r() * 0.8), b = a * (r() < 0.5 ? 0.62 : 1.45), dur = 0.09 + r() * 0.08;
      tone(dest, t, { f: a, f2: b, glide: dur, a: 0.006, hold: dur * 0.6, d: 0.05, g: g * 0.7 });
      t += dur + 0.05 + r() * 0.05;
    }
    t += 0.1;
    // 3. a sung interval, held, a fifth or a sixth, with a slow vibrato: the last word, untranslatable
    const lo = base * (r() < 0.5 ? 0.5 : 0.5 * 9 / 8), hi = lo * (r() < 0.5 ? 3 / 2 : 5 / 3), hold = 0.7 + r() * 0.5;
    tone(dest, t, { f: lo, a: 0.12, hold, d: 0.5, g: g * 0.55, vib: 18, vibRate: 5.1 });
    tone(dest, t + 0.09, { f: hi, a: 0.15, hold: hold - 0.09, d: 0.6, g: g * 0.45, vib: 22, vibRate: 5.7 });
    tone(dest, t, { type: 'triangle', f: lo * 2, a: 0.12, hold, d: 0.4, g: g * 0.08, vib: 18, vibRate: 5.1 });
  };

  // ---------------------------------------------------------------- the tall one sets down
  const tallStep = () => {
    if (!room()) return;
    const s = source('tall'), dest = s.in;
    const t = ctx.currentTime + 0.25 + rnd() * 0.3; // far away: sound takes its time
    const v = 0.85 + rnd() * 0.3;
    // the weight: a very low falling sine, and a second one for small speakers
    tone(dest, t, { f: 46, f2: 31, glide: 0.8, a: 0.08, hold: 0.2, d: 1.4, g: 0.13 * v });
    tone(dest, t, { f: 92, f2: 64, glide: 0.6, a: 0.06, hold: 0.1, d: 0.9, g: 0.07 * v });
    // the ground answering: a long dark rumble, and the forest ringing after it
    burst(dest, t, { type: 'lowpass', f: 160, q: 0.6, a: 0.12, d: 1.8, g: 0.16 * v, buf: BROWN, rate: 0.7 });
    burst(dest, t + 0.05, { type: 'bandpass', f: 380, q: 0.7, a: 0.15, d: 0.9, g: 0.05 * v, buf: BROWN, f2: 180 });
  };

  // ---------------------------------------------------------------- sparse odd life
  // Now and then, far off, a soft glassy two-note fall from somewhere. Not a bird. Not often.
  let nextLife = ctx.currentTime + 35 + rnd() * 30;
  const life = (t) => {
    const s = source('life'), a = rnd() * Math.PI * 2, d = 50 + rnd() * 60;
    setPos(s.p, Math.sin(a) * d, 8 + rnd() * 15, -Math.cos(a) * d);
    const f = 1500 + rnd() * 700;
    tone(s.in, t, { f, a: 0.03, hold: 0.12, d: 0.4, g: 0.05 });
    tone(s.in, t + 0.32 + rnd() * 0.1, { f: f * (rnd() < 0.5 ? 0.75 : 0.8909), a: 0.03, hold: 0.18, d: 0.7, g: 0.04 });
  };

  // ---------------------------------------------------------------- the passing, each frame (throttled)
  let lastT = -1, last = { slip: -1, swell: -1, fade: -1 };
  const update = () => {
    resume();
    const now = ctx.currentTime;
    if (!running()) return;
    const changed = Math.abs(st.slip - last.slip) + Math.abs(st.swell - last.swell) + Math.abs(st.fade - last.fade) > 0.002;
    if (now - lastT > 0.1 || (changed && now - lastT > 0.03)) {
      lastT = now; last = { ...st };
      const { slip, swell, fade } = st, open = Math.max(slip, swell);
      const tau = 0.35;
      // fade: toward true silence
      const f = 1 - fade;
      fadeG.gain.setTargetAtTime(fade >= 0.999 ? 0 : f * f, now, 0.25);
      // the rooms: the long one opens, the close one recedes
      longRet.gain.setTargetAtTime(0.08 + 0.75 * open, now, tau);
      toLong.gain.setTargetAtTime(0.25 + 0.5 * open, now, tau);
      shortRet.gain.setTargetAtTime(0.55 * (1 - 0.6 * slip), now, tau);
      // the chord and the bloom: there only during the passing
      chord.gain.setTargetAtTime(0.03 * Math.pow(smooth(0.05, 1, Math.max(swell, slip * 0.6)), 1.4), now, 0.6);
      chordLP.frequency.setTargetAtTime(1800 + 5000 * swell, now, tau);
      bloom.gain.setTargetAtTime(0.012 * swell * swell, now, tau);
      // the picture overexposes: the highs lift, the low end thins
      hiShelf.gain.setTargetAtTime(5 * swell, now, tau);
      loShelf.gain.setTargetAtTime(-8 * Math.max(swell, slip * 0.7), now, tau);
      canopy.gain.setTargetAtTime(0.012 * (1 + 0.8 * swell), now, tau);
      // cloth: only within reach
      const cs = src.get('cloth');
      clothGate.gain.setTargetAtTime(cs ? 2.2 * (1 - smooth(110, 150, cs.d)) : 0, now, 0.8);
    }
    // occasional events, scheduled from the frame, never in arrears
    const cs = src.get('cloth');
    if (now > nextCreak) {
      nextCreak = now + 3 + rnd() * 7;
      if (cs && cs.d < 150 && room()) creak(now + 0.05);
    }
    if (now > nextLife) {
      nextLife = now + 40 + rnd() * 60;
      if (st.fade < 0.5 && room()) life(now + 0.05);
    }
  };

  return Object.assign(E, { out, hoof, robotStep, runnerMessage, tallStep, place, update });
}
