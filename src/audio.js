// All sound is synthesized, no assets.
export class Sfx {
  init() {
    if (this.ctx) return;
    const ctx = (this.ctx = new AudioContext());
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(ctx.destination);

    // brown noise buffer, reused by several effects
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      d[i] = last * 3.5;
    }

    // simple echo used as "reverb" for the world
    this.verb = ctx.createDelay(1);
    this.verb.delayTime.value = 0.33;
    const fb = ctx.createGain();
    fb.gain.value = 0.45;
    const verbFilter = ctx.createBiquadFilter();
    verbFilter.type = 'lowpass';
    verbFilter.frequency.value = 2500;
    this.verb.connect(verbFilter).connect(fb).connect(this.verb);
    verbFilter.connect(this.master);

    // rumble (door rising)
    this.rumbleGain = this.loopNoise(140, 'lowpass');
    // creak (door swinging)
    const creakOsc = ctx.createOscillator();
    creakOsc.type = 'sawtooth';
    creakOsc.frequency.value = 80;
    const creakBp = ctx.createBiquadFilter();
    creakBp.type = 'bandpass';
    creakBp.frequency.value = 700;
    creakBp.Q.value = 6;
    this.creakGain = ctx.createGain();
    this.creakGain.gain.value = 0;
    creakOsc.connect(creakBp).connect(this.creakGain).connect(this.master);
    creakOsc.start();
    this.creakOsc = creakOsc;

    // ambient pad for the other world
    this.ambGain = ctx.createGain();
    this.ambGain.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoAmt = ctx.createGain();
    lfoAmt.gain.value = 500;
    lfo.connect(lfoAmt).connect(lp.frequency);
    lfo.start();
    lp.connect(this.ambGain);
    this.ambGain.connect(this.master);
    this.ambGain.connect(this.verb);
    for (const [f, type] of [[73.4, 'sine'], [146.8, 'triangle'], [220, 'sine'], [329.6, 'sine'], [370, 'triangle'], [440.4, 'sine']]) {
      for (const det of [-4, 4]) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = f;
        o.detune.value = det;
        const g = ctx.createGain();
        g.gain.value = 0.05;
        o.connect(g).connect(lp);
        o.start();
      }
    }
    this.ambLevel = 0;
    this.nextChime = 0;
    this.targets = new Map(); // AudioParam -> last scheduled target
  }

  resume() { this.ctx?.resume(); }

  loopNoise(freq, type) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.value = 0;
    src.connect(f).connect(g).connect(this.master);
    src.start();
    return g;
  }

  // The setters below run every frame; only schedule a glide when the target changes.
  glide(param, v, tc) {
    if (this.targets.get(param) === v) return;
    this.targets.set(param, v);
    param.setTargetAtTime(v, this.ctx.currentTime, tc);
  }

  burst(freq, type, gain, dur, q = 1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  tone(freq, gain, dur, type = 'sine', toVerb = true) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    if (toVerb) g.connect(this.verb);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  thud() { this.burst(180, 'lowpass', 1.2, 0.6); this.tone(55, 0.5, 0.5, 'sine', false); }
  clunk() { this.burst(1400, 'bandpass', 0.6, 0.12, 3); this.tone(110, 0.3, 0.15, 'triangle', false); }
  whoosh() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.2;
    f.frequency.setValueAtTime(2400, t);
    f.frequency.exponentialRampToValueAtTime(300, t + 0.35);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    src.connect(f).connect(g).connect(this.master);
    g.connect(this.verb);
    src.start(t, Math.random());
    src.stop(t + 0.45);
    this.tone(1174.7, 0.04, 1.2);
  }
  rattle() { if (!this.ctx) return; [0, 70, 150].forEach((d) => setTimeout(() => this.burst(1100, 'bandpass', 0.35, 0.06, 4), d)); }
  scrape() { this.burst(900, 'bandpass', 0.25, 0.2, 2); }
  shimmer() {
    if (!this.ctx) return;
    [587.3, 740, 880, 1174.7, 1480].forEach((f, i) => setTimeout(() => this.tone(f, 0.06, 2.5), i * 90));
  }

  set rumble(v) { if (this.ctx) this.glide(this.rumbleGain.gain, v, 0.05); }

  set creak(speed) {
    if (!this.ctx) return;
    const v = Math.min(1, Math.max(0, (speed - 0.15) * 0.8)) * 0.08;
    const silent = this.targets.get(this.creakGain.gain) === 0;
    this.glide(this.creakGain.gain, v, 0.04);
    if (v === 0 && silent) return; // no point wobbling the pitch while it can't be heard
    this.creakOsc.frequency.setTargetAtTime(60 + speed * 30 + Math.random() * 25, this.ctx.currentTime, 0.02);
  }

  set ambient(v) {
    if (!this.ctx) return;
    this.ambLevel = v;
    this.glide(this.ambGain.gain, v * 0.9, 0.4);
  }

  update() {
    if (!this.ctx || this.ambLevel < 0.05) return;
    const t = this.ctx.currentTime;
    if (t > this.nextChime) {
      const notes = [587.3, 659.3, 740, 880, 987.8, 1174.7, 1318.5];
      this.tone(notes[Math.floor(Math.random() * notes.length)], 0.05 * this.ambLevel, 3);
      this.nextChime = t + 1.2 + Math.random() * 3;
    }
  }
}
