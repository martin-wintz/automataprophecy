// The pack. Small things left in the worlds can be picked up and carried from
// one vignette to the next.
//
// In a headset: reach for a thing and squeeze to take it in your hand, then
// let go of it over your shoulder to put it in the pack. Squeeze an empty hand
// over your shoulder to bring out what you carry.
// On a screen: walk up, look at it, press E (or tap). Hold Tab to see the pack.

import * as THREE from 'three';
import { HARNESS } from './world.js';
import { CATALOG, loadPack, savePack } from './catalog.js';

const VERT = /* glsl */`
varying vec3 vN; varying vec3 vW;
void main(){ vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; vN = mat3(modelMatrix) * normal; gl_Position = projectionMatrix * viewMatrix * w; }`;
const FRAG = /* glsl */`
uniform vec3 uTint; uniform float uTime; uniform float uLift;
varying vec3 vN; varying vec3 vW;
void main(){
  vec3 N = normalize(vN), V = normalize(cameraPosition - vW);
  if (dot(N, V) < 0.) N = -N;
  float up = N.y * .5 + .5;
  vec3 c = uTint * (.10 + .34 * up);
  c += uTint * pow(1. - max(dot(N, V), 0.), 2.5) * (.35 + .5 * uLift);
  c += uTint * .10 * uLift * (.6 + .4 * sin(uTime * 1.3));
  c = pow(1. - exp(-c * 1.6), vec3(1. / 2.2));
  gl_FragColor = vec4(c, 1.);
}`;

export function createPack(world, { vignette, tint = [0.92, 0.95, 1.0], sound } = {}) {
  const { scene, rig, camera, renderer } = world;
  const have = loadPack();
  const things = [];
  const material = () => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide,
    uniforms: { uTint: { value: new THREE.Color(...tint) }, uTime: world.uTime, uLift: { value: 0 } } });

  const pack = world.pack = {
    have, things,
    listeners: [],
    onChange(fn) { this.listeners.push(fn); },
    // geometry is authored in metres around the origin, about hand-sized
    add({ id, geometry, position }) {
      const entry = CATALOG.find((c) => c.id === id);
      if (!entry) throw new Error('artifact not in catalog: ' + id);
      const mesh = new THREE.Mesh(geometry, material());
      mesh.name = 'artifact ' + id;
      const home = new THREE.Vector3(...position);
      mesh.position.copy(home);
      mesh.visible = !have.has(id);
      scene.add(mesh);
      const t = { id, name: entry.name, mesh, home, lift: 0, state: have.has(id) ? 'kept' : 'resting', hand: -1, spin: Math.random() * 6 };
      things.push(t);
      return t;
    },
    collect(t) {
      if (t.state === 'kept') return;
      t.state = 'kept'; t.mesh.visible = false; t.hand = -1;
      have.add(t.id); savePack(have);
      sound?.('stow');
      for (const fn of this.listeners) fn(t);
      hud();
    },
  };

  // ---- screen: a quiet mark for what is carried, and a way to take things
  let hintEl, dotsEl, listEl, hud = () => {};
  if (!HARNESS) {
    const css = document.createElement('style');
    css.textContent = `.ap-take{position:fixed;left:50%;bottom:12vh;transform:translateX(-50%);font:11px system-ui,sans-serif;letter-spacing:.3em;text-transform:uppercase;color:#cfd8e6;opacity:0;transition:opacity .6s;pointer-events:none;z-index:5}
      .ap-dots{position:fixed;right:20px;bottom:16px;font:13px Georgia,serif;letter-spacing:.5em;color:#8f97a6;z-index:5;pointer-events:none}
      .ap-pack{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1.1em;background:rgba(2,3,6,.72);color:#dfe5ee;font:italic clamp(16px,2vw,24px) Georgia,serif;opacity:0;transition:opacity .4s;pointer-events:none;z-index:6}
      .ap-pack small{font:11px system-ui,sans-serif;letter-spacing:.3em;text-transform:uppercase;color:#6f7786;font-style:normal;margin-bottom:1em}
      .ap-pack .none{color:#4d5361}`;
    document.head.appendChild(css);
    hintEl = Object.assign(document.createElement('div'), { className: 'ap-take' });
    dotsEl = Object.assign(document.createElement('div'), { className: 'ap-dots' });
    listEl = Object.assign(document.createElement('div'), { className: 'ap-pack' });
    document.body.append(hintEl, dotsEl, listEl);
    hud = () => {
      const here = CATALOG.filter((c) => c.vignette === vignette);
      dotsEl.textContent = here.map((c) => (have.has(c.id) ? '●' : '○')).join('');
      listEl.innerHTML = '<small>The pack</small>' + CATALOG.map((c) => `<div class="${have.has(c.id) ? '' : 'none'}">${have.has(c.id) ? c.name : '·'}</div>`).join('');
    };
    hud();
    const coarse = matchMedia('(pointer:coarse)').matches;
    hintEl.textContent = coarse ? 'tap to take' : 'E · take';
    addEventListener('keydown', (e) => {
      if (e.code === 'KeyE' && looked) takeOnScreen(looked);
      if (e.code === 'Tab' || e.code === 'KeyB') { e.preventDefault(); listEl.style.opacity = 1; }
    });
    addEventListener('keyup', (e) => { if (e.code === 'Tab' || e.code === 'KeyB') listEl.style.opacity = 0; });
    renderer.domElement.addEventListener('pointerdown', () => { if (looked) takeOnScreen(looked); });
  }
  let looked = null;
  function takeOnScreen(t) {
    if (t.state !== 'risen') return;
    t.state = 'taking'; t.clock = 0; sound?.('take');
  }

  // ---- headset: hands
  const hands = [0, 1].map((i) => {
    const ctrl = renderer.xr.getController(i);
    const grip = renderer.xr.getControllerGrip(i);
    rig.add(ctrl, grip);
    const mark = new THREE.Mesh(new THREE.OctahedronGeometry(0.028, 0), material());
    mark.name = 'hand ' + i;
    mark.scale.set(1, 1.5, 1);
    grip.add(mark);
    const shelf = new THREE.Group(); // where the pack's contents appear
    grip.add(shelf);
    const h = { i, ctrl, grip, held: null, open: false, shelf, source: null };
    ctrl.addEventListener('connected', (e) => { h.source = e.data; });
    ctrl.addEventListener('disconnected', () => { h.source = null; });
    for (const ev of ['selectstart', 'squeezestart']) ctrl.addEventListener(ev, () => grab(h));
    for (const ev of ['selectend', 'squeezeend']) ctrl.addEventListener(ev, () => release(h));
    return h;
  });
  const hp = new THREE.Vector3(), hl = new THREE.Vector3(), tmp = new THREE.Vector3();
  const handPos = (h, out) => h.grip.getWorldPosition(out);
  function overShoulder(h) {
    handPos(h, hl);
    camera.worldToLocal(hl); // head space: -z is ahead
    return hl.z > -0.08 && hl.y > -0.4 && Math.abs(hl.x) < 0.5;
  }
  const pulse = (h, strength, ms) => { try { h.source?.gamepad?.hapticActuators?.[0]?.pulse(strength, ms); } catch { /* no haptics */ } };

  function grab(h) {
    if (h.held || h.open) return;
    handPos(h, hp);
    let best = null, bd = 0.45;
    for (const t of things) {
      if (t.state !== 'risen' && t.state !== 'resting') continue;
      const d = t.mesh.position.distanceTo(hp);
      if (d < bd) { bd = d; best = t; }
    }
    if (best) { best.state = 'held'; best.hand = h.i; h.held = best; pulse(h, 0.6, 40); sound?.('take'); return; }
    if (overShoulder(h)) openShelf(h);
  }
  function release(h) {
    if (h.open) { h.open = false; h.shelf.clear(); return; }
    const t = h.held;
    if (!t) return;
    h.held = null;
    if (overShoulder(h)) { pulse(h, 1, 90); pack.collect(t); }
    else { t.state = 'returning'; t.hand = -1; }
  }
  function openShelf(h) {
    h.open = true; pulse(h, 0.3, 30); sound?.('open');
    const kept = things.filter((t) => t.state === 'kept');
    kept.forEach((t, k) => {
      const m = new THREE.Mesh(t.mesh.geometry, t.mesh.material);
      m.name = 'pack item ' + t.id;
      const a = (k - (kept.length - 1) / 2) * 0.5;
      m.position.set(Math.sin(a) * 0.16, 0.12 + Math.cos(a) * 0.05, -0.04);
      m.scale.setScalar(0.45);
      h.shelf.add(m);
    });
  }

  // ---- every frame
  const fwd = new THREE.Vector3();
  world.onUpdate((t, dt) => {
    camera.getWorldPosition(tmp);
    camera.getWorldDirection(fwd);
    const inVR = renderer.xr.isPresenting;
    looked = null;
    let bestDot = 0.9;
    for (const th of things) {
      const m = th.mesh;
      if (th.state === 'kept') continue;
      const flat = Math.hypot(th.home.x - tmp.x, th.home.z - tmp.z);
      if (th.state === 'resting' && flat < 3.2) th.state = 'risen';
      if (th.state === 'risen' && flat > 4.5) th.state = 'resting';
      // a thing you come near lifts out of the water to meet your hand
      const want = th.state === 'resting' ? 0 : 1;
      th.lift += (want - th.lift) * Math.min(1, dt * 1.6);
      m.material.uniforms.uLift.value = th.lift;
      th.spin += dt * (0.25 + th.lift * 0.5);
      if (th.state === 'held') {
        const h = hands[th.hand];
        handPos(h, hp); m.position.lerp(hp, Math.min(1, dt * 22)); m.quaternion.slerp(h.grip.getWorldQuaternion(new THREE.Quaternion()), Math.min(1, dt * 10));
        continue;
      }
      if (th.state === 'taking') {
        th.clock += dt;
        hp.copy(tmp).addScaledVector(fwd, 0.3); hp.y -= 0.45;
        m.position.lerp(hp, Math.min(1, dt * 5)); m.scale.setScalar(Math.max(0.01, 1 - th.clock * 1.6));
        if (th.clock > 0.6) { m.scale.setScalar(1); pack.collect(th); }
        continue;
      }
      const ease = th.lift * th.lift * (3 - 2 * th.lift);
      const y = th.home.y + ease * ((inVR ? tmp.y - 0.45 : tmp.y - 0.5) - th.home.y) + Math.sin(t * 0.8 + th.spin) * 0.02 * th.lift;
      hp.set(th.home.x, y, th.home.z);
      if (th.state === 'returning') { m.position.lerp(hp, Math.min(1, dt * 3)); if (m.position.distanceTo(hp) < 0.03) th.state = 'risen'; }
      else m.position.copy(hp);
      m.rotation.set(0.3 * th.lift, th.spin, 0);
      if (!inVR && th.state === 'risen' && th.lift > 0.7) {
        hl.copy(m.position).sub(tmp); const d = hl.length(); hl.multiplyScalar(1 / d);
        const dot = hl.dot(fwd);
        if (d < 4.5 && dot > bestDot) { bestDot = dot; looked = th; }
      }
    }
    if (hintEl) hintEl.style.opacity = looked && !inVR ? 0.85 : 0;
    for (const h of hands) h.shelf.rotation.y += dt * 0.0; // the shelf rides the hand
  });

  // harness: let a test take things without input devices
  pack.debugTake = (id) => { const t = things.find((x) => x.id === id); if (t) pack.collect(t); };
  pack.hands = hands; pack.overShoulder = overShoulder; pack.grab = grab; pack.release = release;
  return pack;
}
