// Shared runtime for every vignette: renderer, player rig (desktop, touch, VR),
// the entry overlay, and the hooks the test harness drives.
//
// A vignette calls createWorld(), adds things to world.scene, registers
// world.onUpdate callbacks, named world.shots and world.flights, then world.start().

import * as THREE from 'three';

const params = new URLSearchParams(location.search);
export const HARNESS = params.has('harness');

export function createWorld(opts = {}) {
  const {
    title = 'Untitled',
    epigraph = '',
    attribution = '',
    eyeHeight = 1.65,
    near = 0.1,
    far = 40000,
    fov = 70,
    walkSpeed = 5,
    runSpeed = 14,
    start = { position: [0, 0, 0], yaw: 0 },
    ride = false, // the visitor is carried: no walking, the vignette moves world.mount
    hint = '',
  } = opts;

  // Ask for a headset-compatible context up front. Without this, entering VR
  // can force the browser to move the context to another GPU and lose it.
  const canvas = document.createElement('canvas');
  const attrs = { antialias: true, alpha: false, depth: true, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: HARNESS, xrCompatible: true };
  const context = canvas.getContext('webgl2', attrs);
  const renderer = new THREE.WebGLRenderer({ canvas, context, ...attrs });
  renderer.setPixelRatio(HARNESS ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  // Vignette shaders tone-map and gamma-encode themselves.
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.xr.enabled = true;
  renderer.xr.setFoveation?.(1);
  document.body.appendChild(renderer.domElement);
  renderer.domElement.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none';

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(fov, window.innerWidth / window.innerHeight, near, far);
  const rig = new THREE.Group();
  rig.add(camera);
  // In a ride the rig sits on a mount that the vignette moves (world.mountPose).
  const mount = new THREE.Group();
  mount.name = 'mount';
  scene.add(mount);
  mount.add(rig);

  const world = {
    THREE, renderer, scene, camera, rig,
    time: 0,
    uTime: { value: 0 },
    shots: {},
    flights: {},
    updaters: [],
    stepListeners: [],
    constrain: null, // (Vector3 rigPosition) => void
    audio: null, // (AudioContext) => void, built on first gesture
    audioCtx: null,
    errors: [],
    onUpdate(fn) { this.updaters.push(fn); },
    onStep(fn) { this.stepListeners.push(fn); },
    mount, ride,
    mountPose: null, // (t, mount) => void, called every frame unless a free camera is posed
    free: false,
    entered: false, enterTime: 0, enterListeners: [],
    onEnter(fn) { this.enterListeners.push(fn); },
  };

  let yaw = start.yaw || 0;
  let pitch = start.pitch || 0;
  rig.position.fromArray(start.position);
  camera.position.set(0, eyeHeight, 0);

  function applyLook() {
    rig.rotation.set(0, yaw, 0);
    if (!renderer.xr.isPresenting) camera.rotation.set(pitch, 0, 0);
  }
  applyLook();

  // ---- input ----
  const keys = new Set();
  let touchForward = 0;
  if (!HARNESS) {
    addEventListener('keydown', (e) => keys.add(e.code));
    addEventListener('keyup', (e) => keys.delete(e.code));
    addEventListener('blur', () => keys.clear());
    const el = renderer.domElement;
    let dragging = false, lx = 0, ly = 0;
    const pointers = new Set();
    el.addEventListener('pointerdown', (e) => {
      pointers.add(e.pointerId);
      if (e.pointerType === 'mouse') {
        if (document.pointerLockElement !== el) el.requestPointerLock?.();
      } else {
        dragging = true; lx = e.clientX; ly = e.clientY;
        touchForward = pointers.size >= 2 ? 1 : 0;
      }
    });
    const release = (e) => {
      pointers.delete(e.pointerId);
      touchForward = pointers.size >= 2 ? 1 : 0;
      if (pointers.size === 0) dragging = false;
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('pointermove', (e) => {
      let dx = 0, dy = 0;
      if (document.pointerLockElement === el) { dx = e.movementX; dy = e.movementY; }
      else if (dragging && e.pointerType !== 'mouse') { dx = -(e.clientX - lx) * 1.6; dy = -(e.clientY - ly) * 1.6; lx = e.clientX; ly = e.clientY; }
      else return;
      yaw -= dx * 0.0022;
      pitch = Math.max(-1.55, Math.min(1.55, pitch - dy * 0.0022));
    });
  }

  addEventListener('resize', () => {
    if (renderer.xr.isPresenting) return;
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // What happened in the last VR session, so a failed entry can be reported
  // from the title screen without opening developer tools.
  const xr = world.xr = { started: 0, frames: 0, firstFrameMs: null, lastError: '', contextLost: false, note: null };
  renderer.xr.addEventListener('sessionstart', () => {
    camera.position.set(0, 0, 0); camera.rotation.set(0, 0, 0);
    xr.started = performance.now(); xr.frames = 0; xr.firstFrameMs = null; xr.lastError = ''; xr.contextLost = false;
  });
  renderer.xr.addEventListener('sessionend', () => {
    camera.position.set(0, eyeHeight, 0); applyLook();
    const secs = (performance.now() - xr.started) / 1000;
    const bits = [`VR session ended after ${secs.toFixed(1)}s`, `${xr.frames} frames drawn`];
    if (xr.firstFrameMs != null) bits.push(`first frame at ${Math.round(xr.firstFrameMs)}ms`);
    if (xr.frames > 1) bits.push(`${Math.round(xr.frames / secs)} fps`);
    if (xr.contextLost) bits.push('graphics context was lost');
    if (xr.lastError) bits.push('error: ' + xr.lastError);
    xr.summary = bits.join(' · ');
    xr.note?.(xr.summary);
  });
  canvas.addEventListener('webglcontextlost', () => { xr.contextLost = true; world.errors.push('webglcontextlost'); });

  // ---- movement ----
  const fwd = new THREE.Vector3(), right = new THREE.Vector3(), move = new THREE.Vector3();
  let snapArmed = true, stride = 0;
  function movePlayer(dt) {
    let mx = 0, mz = 0, run = false;
    if (keys.has('KeyW') || keys.has('ArrowUp')) mz += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) mz -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) mx += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) mx -= 1;
    if (keys.has('ShiftLeft') || keys.has('ShiftRight')) run = true;
    mz += touchForward;

    const session = renderer.xr.getSession?.();
    if (session) {
      for (const src of session.inputSources) {
        const gp = src.gamepad;
        if (!gp || gp.axes.length < 4) continue;
        const ax = gp.axes[2], ay = gp.axes[3];
        if (src.handedness === 'left') {
          if (Math.abs(ax) > 0.15) mx += ax;
          if (Math.abs(ay) > 0.15) mz -= ay;
          if (gp.buttons[1]?.pressed) run = true; // grip to hurry
        } else if (src.handedness === 'right') {
          if (Math.abs(ax) > 0.6 && snapArmed) { yaw -= Math.sign(ax) * Math.PI / 6; snapArmed = false; }
          if (Math.abs(ax) < 0.3) snapArmed = true;
          if (Math.abs(ay) > 0.15 && Math.abs(ax) < 0.5) mz -= ay;
        }
      }
    }
    applyLook();
    if (ride || world.locomotion === false) return; // a climbing vignette switches walking off while off the ground
    if (mx === 0 && mz === 0) return;
    rig.updateMatrixWorld(true);
    camera.getWorldDirection(fwd);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    fwd.normalize();
    right.set(-fwd.z, 0, fwd.x);
    move.set(0, 0, 0).addScaledVector(fwd, mz).addScaledVector(right, mx);
    const len = move.length();
    if (len > 1) move.multiplyScalar(1 / len);
    const d = (run ? runSpeed : walkSpeed) * dt;
    rig.position.addScaledVector(move, d);
    world.constrain?.(rig.position);
    stride += d * Math.min(len, 1);
    if (stride > 1.5) { stride = 0; for (const fn of world.stepListeners) fn(rig.position); }
  }

  // ---- frame ----
  function frame(t, dt) {
    world.time = t;
    world.uTime.value = t;
    if (!HARNESS) movePlayer(dt);
    if (world.free) { mount.position.set(0, 0, 0); mount.rotation.set(0, 0, 0); }
    else world.mountPose?.(t, mount);
    mount.updateMatrixWorld(true);
    try {
      for (const fn of world.updaters) fn(t, dt);
      renderer.render(scene, camera);
    } catch (e) {
      xr.lastError = String(e?.message || e);
      if (world.errors.length < 20) world.errors.push(xr.lastError);
      if (HARNESS) throw e;
    }
    if (renderer.xr.isPresenting) {
      if (xr.frames === 0) xr.firstFrameMs = performance.now() - xr.started;
      xr.frames++;
    }
  }

  // ---- harness hooks ----
  world.setPose = (position, lookAt, fovDeg) => {
    world.free = true;
    mount.position.set(0, 0, 0); mount.rotation.set(0, 0, 0); mount.updateMatrixWorld(true);
    rig.position.set(position[0], 0, position[2]);
    rig.rotation.set(0, 0, 0);
    camera.position.set(0, position[1], 0);
    rig.updateMatrixWorld(true);
    camera.lookAt(lookAt[0], lookAt[1], lookAt[2]);
    if (fovDeg && fovDeg !== camera.fov) { camera.fov = fovDeg; camera.updateProjectionMatrix(); }
  };
  // Sit in the visitor's seat on the mount, looking [yaw, pitch] radians away from straight ahead.
  world.setSeat = (look = [0, 0], fovDeg) => {
    world.free = false;
    rig.position.set(0, 0, 0); rig.rotation.set(0, look[0], 0);
    camera.position.set(0, eyeHeight, 0); camera.rotation.set(look[1], 0, 0);
    if (fovDeg && fovDeg !== camera.fov) { camera.fov = fovDeg; camera.updateProjectionMatrix(); }
  };
  // A shot is either a free camera { position, lookAt } or a seat on the ride { ride: true, look: [yaw, pitch] }.
  world.pose = (s, fovDeg) => (s.ride ? world.setSeat(s.look, fovDeg || s.fov || 70) : world.setPose(s.position, s.lookAt, fovDeg || s.fov || 70));
  world.look = (y, p = 0) => { yaw = y; pitch = p; applyLook(); }; // for tests of the live page
  world.frame = (t = world.time) => frame(t, 1 / 60);
  world.resize = (w, h) => { camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h); };

  world.start = () => {
    window.__world = world;
    if (HARNESS) { world.ready = true; frame(0, 0); return; }
    buildOverlay(world, { title, epigraph, attribution, hint, ride });
    let last = performance.now();
    let t = 0;
    renderer.setAnimationLoop(() => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      t += dt;
      frame(t, dt);
    });
    world.ready = true;
  };

  addEventListener('error', (e) => world.errors.push(String(e.message)));
  return world;
}

function buildOverlay(world, { title, epigraph, attribution, hint, ride }) {
  const style = document.createElement('style');
  style.textContent = `
    .ap-veil{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;
      background:radial-gradient(ellipse at 50% 60%,rgba(4,6,12,.55),rgba(2,3,6,.92));color:#e9e3d6;
      font-family:Georgia,'Times New Roman',serif;text-align:center;padding:6vh 8vw;transition:opacity 1.6s ease;z-index:10}
    .ap-veil.gone{opacity:0;pointer-events:none}
    .ap-veil h1{font-weight:400;letter-spacing:.42em;text-transform:uppercase;font-size:clamp(20px,3.2vw,40px);margin:0 0 4vh;padding-left:.42em}
    .ap-veil blockquote{max-width:34em;margin:0 0 1.2em;font-style:italic;font-size:clamp(14px,1.35vw,18px);line-height:1.7;color:#cfc6b4}
    .ap-veil cite{font-style:normal;font-size:12px;letter-spacing:.2em;color:#8f8878;display:block;margin-bottom:6vh}
    .ap-row{display:flex;gap:18px;flex-wrap:wrap;justify-content:center}
    .ap-veil button{background:none;border:1px solid rgba(233,227,214,.55);color:#e9e3d6;padding:13px 34px;font:inherit;
      letter-spacing:.3em;text-transform:uppercase;font-size:12px;cursor:pointer;transition:background .3s,color .3s}
    .ap-veil button:hover{background:#e9e3d6;color:#05070c}
    .ap-hint{margin-top:5vh;font-size:11px;letter-spacing:.16em;color:#77715f;font-family:system-ui,sans-serif}
    .ap-back{position:fixed;left:18px;top:14px;z-index:11;font:11px system-ui,sans-serif;letter-spacing:.2em;color:#8f8878;text-decoration:none;text-transform:uppercase}
    .ap-back:hover{color:#e9e3d6}`;
  document.head.appendChild(style);

  const veil = document.createElement('div');
  veil.className = 'ap-veil';
  veil.innerHTML = `<h1></h1>${epigraph ? '<blockquote></blockquote>' : ''}${attribution ? '<cite></cite>' : ''}
    <div class="ap-row"><button class="ap-enter">Enter</button><button class="ap-vr" hidden>Enter in VR</button></div>
    <div class="ap-hint ap-how">Mouse to look · W A S D to walk · Shift to hurry · On a headset, the left stick walks</div>
    <div class="ap-hint ap-diag" style="margin-top:2vh;color:#a08a6a;user-select:text"></div>`;
  veil.querySelector('h1').textContent = title;
  if (hint || ride) veil.querySelector('.ap-how').textContent = hint || 'Sit down. Look around. You are carried.';
  if (epigraph) veil.querySelector('blockquote').textContent = epigraph;
  if (attribution) veil.querySelector('cite').textContent = attribution;
  document.body.appendChild(veil);

  const back = document.createElement('a');
  back.className = 'ap-back'; back.href = '../../'; back.textContent = '← Automata Prophecy';
  document.body.appendChild(back);

  const startAudio = () => {
    if (world.audioCtx || !world.audio) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      world.audioCtx = new AC();
      world.audio(world.audioCtx);
    } catch (e) { console.warn('audio unavailable', e); }
  };
  const enter = () => {
    startAudio(); veil.classList.add('gone'); back.style.opacity = '0.5';
    if (!world.entered) { world.entered = true; world.enterTime = world.time; for (const fn of world.enterListeners) fn(world.time); }
  };
  veil.querySelector('.ap-enter').addEventListener('click', () => {
    enter();
    world.renderer.domElement.requestPointerLock?.();
  });
  addEventListener('keydown', (e) => {
    if (e.code === 'Escape') veil.classList.remove('gone');
  });
  document.addEventListener('pointerlockchange', () => {
    if (!document.pointerLockElement && !world.renderer.xr.isPresenting && matchMedia('(pointer:fine)').matches) veil.classList.remove('gone');
  });

  const diag = veil.querySelector('.ap-diag');
  world.xr.note = (text) => { diag.textContent = text; };
  const vrBtn = veil.querySelector('.ap-vr');
  if (navigator.xr?.isSessionSupported) {
    navigator.xr.isSessionSupported('immersive-vr').then((ok) => {
      if (!ok) return;
      vrBtn.hidden = false;
      vrBtn.addEventListener('click', async () => {
        try {
          const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor'] });
          enter();
          await world.renderer.xr.setSession(session);
          session.addEventListener('end', () => veil.classList.remove('gone'));
        } catch (e) { console.warn('could not start VR', e); diag.textContent = 'Could not start VR: ' + (e?.message || e); }
      });
    }).catch(() => {});
  }
}
