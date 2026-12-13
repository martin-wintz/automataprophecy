// Climbing by hand, for any vignette.
//
// The body has no legs to speak of. A hand that closes near something thin
// enough to grip holds it, and from then on moving that hand moves the body the
// other way: pull down and you rise. Let go with both hands while the body is
// moving and it keeps moving: that is a dyno. Close a hand near a hold on the
// way past and you have caught it.
//
// A vignette gives this three things:
//   holds   line segments with a radius (a pole, a rung, a cord, a hanging strap)
//   floors  flat rectangles to stand on or be caught by, plus world.ground(x, z)
//   nothing else. Hands come from a driver: headset controllers, the mouse,
//   or a script (climb.sim) so the harness can climb without anybody present.
//
// Tuning lives in climb.P and can be overridden from the address bar while
// trying things in a headset: ?boost=2&slow=0.5&catch=0.4

import * as THREE from 'three';
import { HARNESS } from './world.js';

const V = () => new THREE.Vector3();
const _p = V(), _q = V(), _d = V(), _e = V(), _w = V(), _r = V(), _eye = V(), _dir = V(), _right = V();

function closestOnSegment(a, b, p, out) {
  _d.subVectors(b, a);
  const l2 = _d.lengthSq();
  const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, _e.subVectors(p, a).dot(_d) / l2));
  return out.copy(a).addScaledVector(_d, t);
}

// Closest points between segment p1-q1 and segment p2-q2 (Ericson). Returns squared distance.
function segSeg(p1, q1, p2, q2, c1, c2) {
  const d1 = _d.subVectors(q1, p1), d2 = _e.subVectors(q2, p2), r = _r.subVectors(p1, p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r);
  let s, t;
  if (a <= 1e-9 && e <= 1e-9) { s = t = 0; }
  else if (a <= 1e-9) { s = 0; t = Math.max(0, Math.min(1, f / e)); }
  else {
    const c = d1.dot(r);
    if (e <= 1e-9) { t = 0; s = Math.max(0, Math.min(1, -c / a)); }
    else {
      const b = d1.dot(d2), den = a * e - b * b;
      s = den > 1e-9 ? Math.max(0, Math.min(1, (b * f - c * e) / den)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -c / a)); }
      else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (b - c) / a)); }
    }
  }
  c1.copy(p1).addScaledVector(d1, s);
  c2.copy(p2).addScaledVector(d2, t);
  return c1.distanceToSquared(c2);
}

export function createClimb(world, opts = {}) {
  const { rig, camera, renderer } = world;
  const q = new URLSearchParams(location.search);
  const num = (k, d) => (q.has(k) && Number.isFinite(Number(q.get(k))) ? Number(q.get(k)) : d);

  const P = {
    reach: num('reach', 0.12),      // how near a hold a closing hand must be, beyond the hold's own radius
    catchReach: num('catch', 0.32), // the same while in the air: generous
    buffer: 0.25,                   // a hand closed this long before reaching a hold still takes it
    boost: num('boost', 1.6),       // a throw carries further than the arm really sent it
    maxLaunch: num('maxlaunch', 9),
    gravity: num('gravity', 9.8),
    slow: num('slow', 0.6),         // time in the air runs at this rate
    window: 0.1,                    // seconds of motion a throw is measured over
    settle: 0.14,                   // seconds for a caught hand to draw onto the hold
    ...opts.tuning,
  };

  const holds = [];   // { a, b, r, kind, id }
  const floors = [];  // { x0, x1, z0, z1, y, soft }
  const listeners = { grab: [], release: [], launch: [], catch: [], land: [] };
  const emit = (name, ...a) => { for (const fn of listeners[name]) fn(...a); };

  const mkHand = (side) => ({
    side,
    local: new THREE.Vector3(side === 'left' ? -0.2 : 0.2, 1.1, -0.25), // where the hand is, in the rig's space
    grip: false,           // is it closed
    was: false,
    wants: false, pressedAt: -1,
    hold: null,            // { point, offset, hold, at }
    near: null,            // the hold it could take right now, for a visible cue
    world: V(),
    mesh: null, source: null, grip3d: null,
  });
  const hands = [mkHand('left'), mkHand('right')];

  const climb = {
    P, holds, floors, hands,
    state: 'standing',     // standing | hanging | flying
    velocity: V(),
    air: 0,                // 0..1, eased: how much the body is in flight. For the world to react to.
    airTime: 0,
    clock: 0,
    lastCatch: null,
    on(name, fn) { listeners[name].push(fn); },
    addHold(a, b, r = 0.03, kind = 'pole') {
      const h = { a: a.clone ? a.clone() : new THREE.Vector3(...a), b: b.clone ? b.clone() : new THREE.Vector3(...b), r, kind, id: holds.length };
      holds.push(h); return h;
    },
    addFloor(f) { floors.push({ soft: false, ...f }); return f; },
  };

  const ground = (x, z) => (world.ground ? world.ground(x, z) : 0);

  // The highest thing to stand on under (x, z) that is no higher than `below`.
  function supportAt(x, z, below) {
    let y = ground(x, z), floor = null;
    if (y > below) y = -Infinity;
    for (const f of floors) {
      if (x < f.x0 || x > f.x1 || z < f.z0 || z > f.z1) continue;
      if (f.y <= below && f.y > y) { y = f.y; floor = f; }
    }
    return { y, floor };
  }

  function nearestHold(p, reach, out) {
    let best = null, bd = Infinity;
    for (const h of holds) {
      closestOnSegment(h.a, h.b, p, _q);
      const d = _q.distanceTo(p) - h.r;
      if (d < reach && d < bd) { bd = d; best = h; out.copy(_q); }
    }
    return best;
  }

  // The body is wherever the head is, on the ground plane.
  function bodyXZ(out) { camera.getWorldPosition(out); return out; }

  const history = []; // { t, p } of the rig while hanging
  function measuredVelocity(out) {
    out.set(0, 0, 0);
    if (history.length < 2) return out;
    const last = history[history.length - 1];
    let first = history[0];
    for (let i = history.length - 1; i >= 0; i--) { first = history[i]; if (last.t - history[i].t >= P.window) break; }
    const dt = last.t - first.t;
    if (dt < 1e-4) return out;
    return out.subVectors(last.p, first.p).multiplyScalar(1 / dt);
  }

  function pulse(hand, strength, ms) {
    try { hand.source?.gamepad?.hapticActuators?.[0]?.pulse?.(strength, ms); } catch { /* no haptics */ }
  }

  function take(hand, hold, point) {
    const flying = climb.state === 'flying';
    hand.hold = { point: point.clone(), offset: V().subVectors(hand.world, point), hold, at: climb.clock };
    hand.wants = false;
    if (flying || climb.state === 'standing') history.length = 0;
    climb.velocity.set(0, 0, 0);
    climb.state = 'hanging';
    pulse(hand, flying ? 1 : 0.45, flying ? 90 : 35);
    if (flying) { climb.lastCatch = { hold, point: point.clone(), airTime: climb.airTime }; emit('catch', hand, hold, point); }
    emit('grab', hand, hold, point);
  }

  function step(dt) {
    climb.clock += dt;
    rig.updateMatrixWorld(true);

    // 1. hands close, open, and take hold
    for (const h of hands) {
      h.world.copy(h.local); rig.localToWorld(h.world);
      if (h.grip && !h.was) { h.wants = true; h.pressedAt = climb.clock; }
      if (!h.grip) {
        h.wants = false;
        if (h.hold) { const was = h.hold; h.hold = null; emit('release', h, was.hold); }
      }
      h.was = h.grip;
      const reach = climb.state === 'flying' ? P.catchReach : P.reach;
      h.near = h.hold ? null : nearestHold(h.world, reach, _p);
      if (h.wants && !h.hold) {
        const patient = climb.state === 'flying' || climb.clock - h.pressedAt <= P.buffer;
        if (!patient) h.wants = false;
        else if (h.near) take(h, h.near, _p);
      }
    }

    // 2. the newest grip carries the body
    let lead = null;
    for (const h of hands) if (h.hold && (!lead || h.hold.at > lead.hold.at)) lead = h;

    if (lead) {
      const k = Math.exp(-dt / (P.settle / 3));
      lead.hold.offset.multiplyScalar(k);
      _w.copy(lead.hold.point).add(lead.hold.offset).sub(lead.world);
      rig.position.add(_w);
      // the other holding hand may have drifted from its hold; let it slide rather than fight
      for (const h of hands) if (h.hold && h !== lead) { h.hold.offset.copy(h.world).add(_w).sub(h.hold.point); }
      history.push({ t: climb.clock, p: rig.position.clone() });
      while (history.length > 2 && climb.clock - history[0].t > 0.4) history.shift();
      climb.state = 'hanging';
    } else if (climb.state === 'hanging') {
      // let go of everything: keep whatever motion the arms gave
      const v = measuredVelocity(climb.velocity);
      const speed = v.length();
      const t = Math.max(0, Math.min(1, (speed - 1) / 1.5));
      v.multiplyScalar(1 + (P.boost - 1) * t * t * (3 - 2 * t));
      if (v.length() > P.maxLaunch) v.setLength(P.maxLaunch);
      history.length = 0;
      climb.state = 'flying';
      climb.airTime = 0;
      emit('launch', v.clone(), speed);
    }

    // 3. the body in the air, or on its feet
    if (climb.state === 'flying') {
      const sdt = dt * P.slow;
      climb.airTime += dt;
      const before = rig.position.y;
      climb.velocity.y -= P.gravity * sdt;
      rig.position.addScaledVector(climb.velocity, sdt);
      if (climb.velocity.y <= 0) {
        rig.updateMatrixWorld(true);
        bodyXZ(_eye);
        const s = supportAt(_eye.x, _eye.z, before + 1e-3);
        if (s.y >= rig.position.y) {
          rig.position.y = s.y;
          const impact = -climb.velocity.y;
          climb.velocity.set(0, 0, 0);
          climb.state = 'standing';
          for (const h of hands) pulse(h, Math.min(1, impact / 8), 120);
          emit('land', s.floor, impact);
        }
      }
    } else if (climb.state === 'standing') {
      bodyXZ(_eye);
      const s = supportAt(_eye.x, _eye.z, rig.position.y + 0.35);
      if (s.y < rig.position.y - 0.05) { climb.state = 'flying'; climb.airTime = 0; climb.velocity.set(0, 0, 0); emit('launch', climb.velocity.clone(), 0); }
      else rig.position.y = s.y;
    }

    world.locomotion = climb.state === 'standing';
    const target = climb.state === 'flying' ? 1 : 0;
    climb.air += (target - climb.air) * (1 - Math.exp(-dt * (target ? 14 : 7)));
    rig.updateMatrixWorld(true);
  }
  climb.step = step;

  climb.reset = (position, yaw = 0) => {
    rig.position.set(position[0], position[1], position[2]);
    world.look?.(yaw, 0);
    for (const h of hands) { h.hold = null; h.grip = h.was = h.wants = false; }
    climb.velocity.set(0, 0, 0); climb.state = 'standing'; climb.air = 0; history.length = 0; climb.lastCatch = null;
    rig.updateMatrixWorld(true);
  };

  // ---- hands you can see ----
  const handGeo = new THREE.BoxGeometry(0.075, 0.035, 0.11);
  for (const h of hands) {
    h.mesh = new THREE.Mesh(handGeo, new THREE.MeshBasicMaterial({ color: 0x2a2622 }));
    h.mesh.name = 'hand-' + h.side;
    h.mesh.frustumCulled = false;
    rig.add(h.mesh);
  }
  function showHands() {
    for (const h of hands) {
      h.mesh.position.copy(h.local);
      if (h.grip3d) h.mesh.quaternion.copy(h.grip3d.quaternion);
      h.mesh.material.color.setHex(h.hold ? 0x14110f : h.near ? 0xd9b25a : 0x2a2622);
      h.mesh.scale.setScalar(h.grip ? 0.82 : 1);
    }
  }

  // ---- driver: headset controllers ----
  const grips = [0, 1].map((i) => {
    const g = renderer.xr.getControllerGrip(i);
    g.addEventListener('connected', (e) => { g.userData.source = e.data; });
    g.addEventListener('disconnected', () => { g.userData.source = null; });
    rig.add(g);
    return g;
  });
  function driveXR() {
    for (const h of hands) { h.source = null; h.grip3d = null; }
    for (const g of grips) {
      const src = g.userData.source;
      if (!src || !g.visible) continue;
      const h = src.handedness === 'left' ? hands[0] : src.handedness === 'right' ? hands[1] : null;
      if (!h) continue;
      h.source = src; h.grip3d = g;
      h.local.copy(g.position);
      const b = src.gamepad?.buttons;
      h.grip = !!(b && (b[1]?.pressed || b[0]?.pressed));
    }
    for (const h of hands) if (!h.source) h.grip = false;
  }

  // ---- driver: the mouse ----
  // Left button is the left hand, right button the right. A press reaches for the
  // hold under the centre of the view and hauls the body up to it. Let go in the
  // middle of the haul with the other hand free and the body flies. Hold a button
  // in the air and that hand takes whatever comes within arm's length of where you look.
  const mouse = [
    { down: false, target: null, t: 0, from: V() },
    { down: false, target: null, t: 0, from: V() },
  ];
  const ARM = 1.05, HAUL = 0.5;
  let dot = null;
  if (!HARNESS) {
    const el = renderer.domElement;
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('mousedown', (e) => {
      if (document.pointerLockElement !== el) return;
      const i = e.button === 0 ? 0 : e.button === 2 ? 1 : -1;
      if (i >= 0) { mouse[i].down = true; mouse[i].fresh = true; }
    });
    addEventListener('mouseup', (e) => { const i = e.button === 0 ? 0 : e.button === 2 ? 1 : -1; if (i >= 0) mouse[i].down = false; });
    addEventListener('blur', () => { mouse[0].down = mouse[1].down = false; });
    dot = document.createElement('div');
    dot.style.cssText = 'position:fixed;left:50%;top:50%;width:6px;height:6px;margin:-3px;border-radius:50%;background:#fff;opacity:.35;pointer-events:none;z-index:5;transition:transform .12s,opacity .12s';
    document.body.appendChild(dot);
  }
  const _c1 = V(), _c2 = V(), _far = V(), _shoulder = V(), _rest = V(), _aim = V();
  function aimedHold(out) {
    camera.getWorldPosition(_eye); camera.getWorldDirection(_dir);
    _shoulder.copy(_eye); _shoulder.y -= 0.18;
    _far.copy(_eye).addScaledVector(_dir, ARM + 0.4);
    let best = null, bd = 0.3 * 0.3;
    for (const h of holds) {
      const d2 = segSeg(_eye, _far, h.a, h.b, _c1, _c2);
      if (d2 < bd && _c2.distanceTo(_shoulder) <= ARM) { bd = d2; best = h; out.copy(_c2); }
    }
    return best;
  }
  function driveMouse(dt) {
    camera.getWorldPosition(_eye); camera.getWorldDirection(_dir);
    _right.crossVectors(_dir, camera.up).normalize();
    const aimed = aimedHold(_aim);
    if (dot) { dot.style.opacity = aimed ? '.95' : '.35'; dot.style.transform = aimed ? 'scale(2.2)' : 'scale(1)'; }
    hands.forEach((h, i) => {
      const m = mouse[i];
      // where an idle hand hangs: low, to its side, a little forward
      _rest.copy(_eye).addScaledVector(_right, i ? 0.24 : -0.24).addScaledVector(_dir, 0.32); _rest.y -= 0.34;
      if (!m.down) {
        h.grip = false; m.target = null;
        rig.worldToLocal(_rest); h.local.lerp(_rest, 1 - Math.exp(-dt * 12));
        return;
      }
      if (!h.hold && (m.fresh || climb.state === 'flying') && aimed) {
        // reach: the hand goes to the hold, and closes
        m.fresh = false; m.t = 0;
        h.local.copy(_aim); rig.worldToLocal(h.local);
        m.from.copy(h.local);
        h.grip = true;
        return;
      }
      m.fresh = false;
      if (h.hold) {
        // haul: bring the gripping hand in to the chest, and the body goes up to meet it
        m.t = Math.min(1, m.t + dt / HAUL);
        const k = m.t * m.t * (3 - 2 * m.t);
        _rest.copy(_eye).addScaledVector(_right, i ? 0.2 : -0.2).addScaledVector(_dir, 0.3); _rest.y -= 0.3;
        // hauling moves the eye, so aim for a fixed place in the rig's space
        if (!m.target) { m.target = rig.worldToLocal(_rest.clone()); }
        h.local.lerpVectors(m.from, m.target, k);
        h.grip = true;
      } else {
        // an empty closed hand held out along the view
        m.target = null;
        _rest.copy(_eye).addScaledVector(_dir, 0.7); rig.worldToLocal(_rest);
        h.local.lerp(_rest, 1 - Math.exp(-dt * 14));
        h.grip = climb.state === 'flying';
      }
    });
    for (const [i, h] of hands.entries()) if (!h.hold) mouse[i].target = null;
  }

  world.onUpdate((t, dt) => {
    if (HARNESS) { showHands(); return; } // scripts step the climb themselves
    if (renderer.xr.isPresenting) driveXR(); else driveMouse(dt);
    step(Math.min(dt, 0.05));
    showHands();
  });

  // ---- driver: a script, for tests ----
  const DT = 1 / 90;
  climb.sim = {
    // put a hand at a place in the world
    place(i, p) { hands[i].local.set(p[0], p[1], p[2]); rig.updateMatrixWorld(true); rig.worldToLocal(hands[i].local); },
    close(i) { hands[i].grip = true; step(DT); return !!hands[i].hold; },
    open(i) { hands[i].grip = false; step(DT); },
    // move a hand, in the rig's own space, to `to` over `seconds`; with `letGo` it opens on the last step, still moving
    move(i, to, seconds, letGo = false) {
      const from = hands[i].local.clone(), end = new THREE.Vector3(...to), n = Math.max(1, Math.round(seconds / DT));
      for (let k = 1; k <= n; k++) {
        hands[i].local.lerpVectors(from, end, k / n);
        if (letGo && k === n) hands[i].grip = false;
        step(DT);
      }
    },
    // let time pass; `each` may steer the hands; stops early when `until` says so
    wait(seconds, until, each) {
      const n = Math.round(seconds / DT);
      for (let k = 0; k < n; k++) { each?.(k * DT); step(DT); if (until?.()) return true; }
      return false;
    },
    // hand over hand up a column of rungs at heights ys, at (x, z)
    ladder(x, z, ys) {
      let i = 0;
      for (const y of ys) {
        this.place(i, [x + (i ? 0.12 : -0.12), y, z]);
        if (!this.close(i)) return false;
        this.open(1 - i);
        this.move(i, [i ? 0.2 : -0.2, 1.25, hands[i].local.z], 0.35);
        i = 1 - i;
      }
      return true;
    },
  };

  world.climb = climb;
  return climb;
}
