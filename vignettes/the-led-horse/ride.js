// The timeline: who is where when, the passing, the trade, and the sound cues.
//
// Everything here is a pure function of ride seconds T (path.js owns the clock and the beats), so the
// harness can ask for any moment and get the same picture. The single exception is the other rider's
// head, which follows the visitor's gaze a beat late; in the harness it is derived from the shot instead
// (looked at = fully turned).
//
// THE DISCIPLINE is kept by the forest itself: nothing out there is closer than about 45 m except the
// watcher, who stands behind a trunk, and at those distances the trunks leave only glimpses. The one thing
// meant to be unmistakable comes early: the runner crosses the open path ahead, a second or two of clean
// silhouette between two stretches of trunks, so the visitor knows the forest is inhabited and waits. This file
// places things where forest.sightClear-style tests say they are glimpsed and then covered, switches
// figures on and off only at moments when a trunk hides them, and registers `ride-*` shots at the
// measured best and covered moments so that can be checked by eye.
//
// THE TRADE. Until BEATS.trade the visitor rides track A with the other party on B; after it the visitor
// rides B and the other party A, at the same distances along. The tracks are parallel at that point
// (path.js puts the least gap there), so only the position changes, and it changes at the top of the
// swell, inside the slip, when the near trunks are paper and the far ones are light.
//
// THE GROUND. Everything stands on forest.groundHeight. The two parties ride a smoothed copy of it sampled
// along the tracks (translation only: the visitor's view never pitches or rolls), and round the trade each
// party's height is blended from one track's ground to the other's, so nothing steps up or down.
//
// world.ride (for tests and the curious): { at(T), heightAt(T), groundOn(track, s), times, seen, look, ... }.

import * as THREE from 'three';
import { HARNESS } from '../../lib/world.js';
import { SEAT_HEIGHT, DURATION, BEATS, SPEED, trackPoint, trackHeading, distanceAt, slowAt } from './path.js';
import { U } from './style.js';
import { makeMount, makeParty, makeHands, makeRunner, makeWatcher, makeTall, makeCloth, HORSE_STRIDE, RUNNER_STRIDE, ROBOT_OFFSET } from './figures.js';
import { createSound } from './sound.js';

const TAU = Math.PI * 2;
const ROBOT_AHEAD = -ROBOT_OFFSET.z;   // how far ahead of the horse's middle its robot walks (beside the neck: about a metre)
const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const ss = (u) => { u = clamp(u); return u * u * (3 - 2 * u); };
const lerp = (a, b, t) => a + (b - a) * t;

// ---------------------------------------------------------------- direction (the numbers to tune)
const EYE = SEAT_HEIGHT + 1.15;            // the seated eye above the ground
const [P0, P1] = BEATS.passing, TT = BEATS.trade;

// Before Enter: a short stretch of the early ride, looped through a breath of pale light.
// A whole number of strides, so the loop closes on the same footfall; it ends before the runner's beat.
const PRE_START = 12, PRE_LENGTH = 12 * HORSE_STRIDE / SPEED, PRE_FADE = 1.8;

// The saddle. Translation only, and small: the horse's back moves more than this; the visitor gets a hint of it.
const SADDLE_RISE = 0.005, SADDLE_ROCK = 0.003;

// The other party: how far ahead of the visitor it walks. It is first seen well ahead and is slowly
// caught up with, then keeps pace a little ahead, where a seated person can look at it without twisting.
const OTHER_LEAD_FAR = 24, OTHER_LEAD = 8, OTHER_SETTLE = 75;

// The runner: crosses the path somewhere this far ahead of where the visitor is at BEATS.runner, left to
// right. The distance is searched for: where the open path gives the longest clean look at the crossing.
const RUNNER_AHEAD = [42, 54], RUNNER_SPEED = 5.0, RUNNER_SLANT = 0.2, RUNNER_WINDOW = 8.5, RUNNER_OPEN = 2.6;

// The cloth: ahead and to the right of where the visitor is at BEATS.cloth.
// The spot is searched for: where the trunks leave the most of it showing over the following half minute.
const CLOTH_AHEAD = [12, 44], CLOTH_RIGHT = [84, 104], CLOTH_STRETCH = [-8, 20];

// The tall: ahead and to the right of where the visitor is at BEATS.tall; when each limb starts to lift.
// Searched for likewise: where each lifting limb in its turn can be glimpsed between the trunks.
const TALL_AHEAD = [50, 84], TALL_RIGHT = [54, 76], TALL_NEAREST = 64, TALL_LIFTS = [0, 9.5, 20], TALL_LIFT_SECONDS = 5;
const TALL_FEET = [[-2.4, 1.3], [2.6, -1.4], [2.1, 1.9]];   // the limbs that lift, in order (figures.js: feet 0, 3, 1)

// The watcher: beside a trunk this far off the path on the right, tucked this far beyond it.
const WATCHER_OFF = [5.0, 8.0], WATCHER_TUCK = 0.8, WATCHER_REVEAL = 6 / SPEED;

// The passing.
const SLIP_AHEAD = 52, SLIP_SIDE = 15, SLIP_BEHIND = 46;
const SLIP_R0 = 12, SLIP_R1 = 34, SLIP_R2 = 46;
const SWELL_IN = 12.5, SWELL_OUT = 13, WASH = 0.94, WASH_POWER = 6;   // WASH: how far into pale light the top of the swell goes

// The ground under the tracks: sampled every G_STEP metres, smoothed over a few metres either side, and
// read back through a smooth curve. Round the trade each party's height goes over from the ground of the
// track it leaves to the ground of the track it arrives on, across this many seconds (inside the swell).
const G_STEP = 1, G_SMOOTH = 4, TRADE_BLEND = 9;

// Figures out of sight are not re-posed (their pose is a pure function of T, so they are right again the
// moment they are looked at). Out of sight = outside a cone round last frame's gaze this much wider than the view.
const VIEW_MARGIN = 0.35;

// The other rider's head.
const LOOK_IN = Math.cos(25 * Math.PI / 180), LOOK_OUT = Math.cos(31 * Math.PI / 180);
const LOOK_LATE = 0.6, LOOK_EASE = 1.0, LOOK_RETURN = 1.4, HEAD_MAX = 1.4, TWIST_MAX = 0.36;

// ---------------------------------------------------------------- where the visitor is
const _p = new THREE.Vector3();
/** The visitor's horse at ride time T: track, distance along, ground position, heading. */
function seatAt(T, out = {}) {
  out.track = T < TT ? 'A' : 'B';
  out.s = distanceAt(T);
  trackPoint(out.track, out.s, _p);
  out.x = _p.x; out.z = _p.z;
  out.h = trackHeading(out.track, out.s);
  out.fx = -Math.sin(out.h); out.fz = -Math.cos(out.h);   // forward
  out.rx = -out.fz; out.rz = out.fx;                      // right
  return out;
}
// A point given as metres ahead and to the right of a seat.
const offsetFrom = (seat, ahead, right) => [seat.x + seat.fx * ahead + seat.rx * right, seat.z + seat.fz * ahead + seat.rz * right];
// Look angles [yaw (+ left), pitch] from a seat to a world point.
function lookFrom(seat, x, y, z) {
  const dx = x - seat.x, dz = z - seat.z, c = Math.cos(seat.h), s = Math.sin(seat.h);
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  return [Math.atan2(-lx, -lz), Math.atan2(y - EYE - (seat.y || 0), Math.hypot(lx, lz))];
}

// ---------------------------------------------------------------- what the trunks let through
// How much of a thing `half` metres to either side of (x1, z1) can be seen from (x0, z0): 1 = all of it,
// 0 = a trunk (or several) stands across the whole of it. Trunks are upright, so this holds at any height.
function makeSight(trunks) {
  const CELL = 16, grid = new Map(), key = (i, j) => i * 8192 + j;
  for (const t of trunks) { const k = key(Math.floor(t.x / CELL), Math.floor(t.z / CELL)); (grid.get(k) || grid.set(k, []).get(k)).push(t); }
  const spans = [];
  return function seen(x0, z0, x1, z1, half) {
    const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz || 1e-9, L = Math.sqrt(L2), nx = -dz / L, nz = dx / L;
    spans.length = 0;
    for (let i = Math.floor((Math.min(x0, x1) - 3) / CELL); i <= Math.floor((Math.max(x0, x1) + 3) / CELL); i++)
      for (let j = Math.floor((Math.min(z0, z1) - 3) / CELL); j <= Math.floor((Math.max(z0, z1) + 3) / CELL); j++)
        for (const t of grid.get(key(i, j)) || []) {
          const u = ((t.x - x0) * dx + (t.z - z0) * dz) / L2;
          if (u < 0.01 || u > 0.999) continue;
          const p = (t.x - x0) * nx + (t.z - z0) * nz, a = (p - t.r) / u, b = (p + t.r) / u;
          if (b > -half && a < half) spans.push([Math.max(a, -half), Math.min(b, half)]);
        }
    spans.sort((a, b) => a[0] - b[0]);
    let covered = 0, edge = -half;
    for (const [a, b] of spans) { if (b > edge) { covered += b - Math.max(a, edge); edge = b; } }
    return 1 - covered / (2 * half);
  };
}

export function buildRide(world) {
  const { scene, renderer, camera } = world;
  const forest = world.forest;
  const sound = createSound(world);
  world.rideOwnsStyle = true;
  const seen = makeSight(forest.trunks);

  // ---- the clock
  // Ride seconds: in the harness, the frame time itself; live, time since Enter, looping; before Enter, a held stretch.
  const preTime = (t) => t % PRE_LENGTH;
  world.rideTime = (t) => (HARNESS ? t : world.entered ? (((t - world.enterTime) % DURATION) + DURATION) % DURATION : PRE_START + preTime(t));

  // ---- the ground under the two tracks (fixed at build; pure functions of distance and of T)
  const G0 = -16, GN = Math.ceil((distanceAt(DURATION) + OTHER_LEAD_FAR + 32 - G0) / G_STEP);
  const groundTable = (track) => {
    let a = new Float64Array(GN), b = new Float64Array(GN);
    for (let i = 0; i < GN; i++) { trackPoint(track, G0 + i * G_STEP, _p); const y = forest.groundHeight(_p.x, _p.z); a[i] = Number.isFinite(y) ? y : 0; }
    for (let n = 0; n < G_SMOOTH; n++) { for (let i = 0; i < GN; i++) b[i] = 0.25 * a[Math.max(i - 1, 0)] + 0.5 * a[i] + 0.25 * a[Math.min(i + 1, GN - 1)]; [a, b] = [b, a]; }
    return a;
  };
  const GROUND = { A: groundTable('A'), B: groundTable('B') };
  /** Smoothed ground height under a track at distance s (C1: a Catmull-Rom curve through the smoothed samples). */
  const groundOn = (track, s) => {
    const g = GROUND[track], u = clamp((s - G0) / G_STEP, 1, GN - 2.001), i = Math.floor(u), f = u - i;
    const p0 = g[i - 1], p1 = g[i], p2 = g[i + 1], p3 = g[i + 2];
    return p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
  };
  // 0 while the visitor's ground is track A's, 1 once it is track B's; the other party's is the reverse
  const tradeBlend = (T) => ss((T - (TT - TRADE_BLEND / 2)) / TRADE_BLEND);
  const blendedGround = (T, s, toB) => { const k = tradeBlend(T), w = toB ? k : 1 - k; return w <= 0 ? groundOn('A', s) : w >= 1 ? groundOn('B', s) : lerp(groundOn('A', s), groundOn('B', s), w); };
  /** Height of the ground the visitor's horse stands on at ride time T. */
  const heightAt = (T) => blendedGround(T, distanceAt(T), true);

  // ---- the cast
  const mountParty = makeMount();
  const other = makeParty();
  const runner = makeRunner(), watcher = makeWatcher(), tall = makeTall(), cloth = makeCloth();
  scene.add(mountParty.group, other.group, runner.group, watcher.group, tall.group, cloth.group);
  const saddleZ = mountParty.rigFloor.position.z;

  // ---- the visitor's hands, on the grips, by handedness
  const hands = makeHands();
  const grips = [0, 1].map((i) => {
    const grip = renderer.xr.getControllerGrip(i);
    grip.name = 'grip ' + i;
    world.rig.add(grip);
    let held = null;
    grip.addEventListener('connected', (e) => {
      const side = e.data?.handedness;
      held = side === 'left' ? hands.left : side === 'right' ? hands.right : null;
      if (held) grip.add(held);
    });
    grip.addEventListener('disconnected', () => { if (held) grip.remove(held); held = null; });
    return grip;
  });

  // ---- where things are (all fixed at build, or pure functions of T)
  const sA = seatAt(0), sB = seatAt(0);
  const sample = (T0, T1, step, fn) => { const out = []; for (let T = T0; T <= T1 + 1e-6; T += step) out.push([T, fn(T)]); return out; };
  const mean = (T0, T1, step, fn) => { let a = 0, n = 0; for (let T = T0; T <= T1; T += step) { a += fn(T); n++; } return a / n; };
  // the stretch of a sampled glimpse: its best moment, and the first moment after it when a trunk has it
  const bestAndCovered = (rows, width = 3) => {
    let best = 0, score = -1;
    for (let i = 0; i < rows.length; i++) {
      let a = 0, n = 0;
      for (let k = -width; k <= width; k++) if (rows[i + k]) { a += rows[i + k][1]; n++; }
      a = a / n + 0.25 * rows[i][1];
      if (a > score) { score = a; best = i; }
    }
    let gone = rows.findIndex((r, i) => i > best && r[1] < 0.03);
    if (gone < 0) { gone = best; for (let i = best; i < rows.length; i++) if (rows[i][1] < rows[gone][1]) gone = i; }
    return { seen: rows[best][0], covered: rows[gone][0], amount: rows[best][1], amountCovered: rows[gone][1] };
  };

  // the other party
  const otherLead = (T) => OTHER_LEAD + (OTHER_LEAD_FAR - OTHER_LEAD) * (1 - ss((T - BEATS.otherAppears) / OTHER_SETTLE));
  const otherAt = (T, out = {}) => {
    out.track = T < TT ? 'B' : 'A';
    out.s = distanceAt(T) + otherLead(T);
    trackPoint(out.track, out.s, _p);
    out.x = _p.x; out.z = _p.z; out.h = trackHeading(out.track, out.s);
    return out;
  };
  const otherSeen = (T) => { const a = seatAt(T, sA), o = otherAt(T, sB); return seen(a.x, a.z, o.x - Math.sin(o.h) * 0.2, o.z - Math.cos(o.h) * 0.2, 0.7); };
  // it comes into being behind a trunk, a little before it is first glimpsed
  let otherFrom = BEATS.otherAppears - 5;
  for (let T = otherFrom; T < BEATS.otherAppears; T += 0.05) if (otherSeen(T) < 0.01) otherFrom = T;

  // the runner
  const r0 = seatAt(BEATS.runner);
  const rdx = r0.rx * Math.cos(RUNNER_SLANT) + r0.fx * Math.sin(RUNNER_SLANT), rdz = r0.rz * Math.cos(RUNNER_SLANT) + r0.fz * Math.sin(RUNNER_SLANT);
  let rcx = 0, rcz = 0;
  const runnerAt = (T, out = [0, 0]) => { out[0] = rcx + rdx * RUNNER_SPEED * (T - BEATS.runner); out[1] = rcz + rdz * RUNNER_SPEED * (T - BEATS.runner); return out; };
  const runnerSeen = (T) => { const a = seatAt(T, sA), r = runnerAt(T, rr0); return seen(a.x, a.z, r[0], r[1], 0.35); };
  const rr0 = [0, 0];
  // how long, in one unbroken stretch through the beat, the whole of it shows on the open path
  const runnerOpen = () => {
    let from = BEATS.runner, to = BEATS.runner;
    if (runnerSeen(BEATS.runner) < 0.98) return [from, to];
    while (from > BEATS.runner - RUNNER_OPEN && runnerSeen(from - 0.05) >= 0.98) from -= 0.05;
    while (to < BEATS.runner + RUNNER_OPEN && runnerSeen(to + 0.05) >= 0.98) to += 0.05;
    return [from, to];
  };
  {
    let top = -1, best = RUNNER_AHEAD[0];
    for (let a = RUNNER_AHEAD[0]; a <= RUNNER_AHEAD[1] + 1e-6; a += 0.5) {
      [rcx, rcz] = offsetFrom(r0, a, 0);
      const [from, to] = runnerOpen();
      // a long clean crossing, and a few glimpses among the trunks to either side of it rather than none or all
      const glimpses = mean(BEATS.runner - RUNNER_WINDOW + 1, BEATS.runner + RUNNER_WINDOW - 1, 0.1, (T) => (Math.abs(T - BEATS.runner) > RUNNER_OPEN ? runnerSeen(T) : 0));
      const v = Math.min(to - BEATS.runner, BEATS.runner - from) * 2 + (to - from) * 0.5 + Math.min(glimpses, 0.2);
      if (v > top) { top = v; best = a; }
    }
    [rcx, rcz] = offsetFrom(r0, best, 0);
  }
  const runnerAhead = Math.hypot(rcx - r0.x, rcz - r0.z), runnerClean = runnerOpen();
  runner.group.rotation.y = Math.atan2(-rdx, -rdz);
  // it exists only between two moments when a trunk hides it
  let runnerFrom = BEATS.runner - RUNNER_WINDOW, runnerTo = BEATS.runner + RUNNER_WINDOW;
  for (let T = runnerFrom; T < BEATS.runner - RUNNER_OPEN; T += 0.02) if (runnerSeen(T) < 0.01) { runnerFrom = T; break; }
  for (let T = runnerTo; T > BEATS.runner + RUNNER_OPEN; T -= 0.02) if (runnerSeen(T) < 0.01) { runnerTo = T; break; }

  // the cloth
  const c0 = seatAt(BEATS.cloth);
  const search = (base, ahead, right, step, score) => {
    let best = null, top = -Infinity;
    for (let a = ahead[0]; a <= ahead[1]; a += step) for (let r = right[0]; r <= right[1]; r += step) {
      const [x, z] = offsetFrom(base, a, r), v = score(x, z, a, r);
      if (v > top) { top = v; best = [x, z]; }
    }
    return best;
  };
  const clothSeenAt = (x, z) => (T) => { const a = seatAt(T, sA); return seen(a.x, a.z, x, z, 7); };
  const [cx, cz] = search(c0, CLOTH_AHEAD, CLOTH_RIGHT, 4, (x, z) => mean(BEATS.cloth + CLOTH_STRETCH[0], BEATS.cloth + CLOTH_STRETCH[1], 1, clothSeenAt(x, z)));
  cloth.group.position.set(cx, forest.groundHeight(cx, cz), cz);
  cloth.group.rotation.y = c0.h + 0.9;   // its long side turned partly toward the path
  const clothSeen = clothSeenAt(cx, cz);

  // the tall
  const t0 = seatAt(BEATS.tall);
  const tallYaw = t0.h - 0.35;           // it is going its own way, a little away from the path
  const tallPhase = (T) => { let p = 0; for (const at of TALL_LIFTS) p += 0.25 * clamp((T - BEATS.tall - at) / TALL_LIFT_SECONDS); return p; };
  const tallFoot = (x, z, i) => { const f = TALL_FEET[i], c = Math.cos(tallYaw), s = Math.sin(tallYaw); return [x + f[0] * c + f[1] * s, z - f[0] * s + f[1] * c]; };
  const tallEnd = seatAt(BEATS.tall + TALL_LIFTS[TALL_LIFTS.length - 1] + TALL_LIFT_SECONDS);
  const tallLiftSeen = (x, z, i) => {
    const f = tallFoot(x, z, i), from = BEATS.tall + TALL_LIFTS[i];
    return mean(from + 0.5, from + TALL_LIFT_SECONDS - 0.5, 0.25, (T) => { const a = seatAt(T, sA); return seen(a.x, a.z, f[0], f[1], 0.4); });
  };
  const [tx, tz] = search(t0, TALL_AHEAD, TALL_RIGHT, 2, (x, z) => {
    if (Math.hypot(x - tallEnd.x, z - tallEnd.z) < TALL_NEAREST) return -1;
    const v = TALL_LIFTS.map((_, i) => tallLiftSeen(x, z, i)).sort((p, q) => p - q);
    return v[0] * 2 + v[1] + v[2] * 0.5;   // every lift should show a little, rather than one of them a lot
  });
  tall.group.position.set(tx, forest.groundHeight(tx, tz) - 0.1, tz);
  tall.group.rotation.y = tallYaw;
  const tallSeen = (T) => { const a = seatAt(T, sA); return seen(a.x, a.z, tx, tz, 3.2); };

  // the watcher: beside a trunk on the right, on the side of it away from the visitor's approach. Of the trunks
  // that stand at the right distance from the path, take the one that keeps it hidden best until the last moments.
  const w0 = seatAt(BEATS.watcher);
  const levelWith = (x, z, around) => { let at = around, d = Infinity; for (let T = around - 30; T < around + 30; T += 0.05) { const a = seatAt(T, sA), q = Math.hypot(a.x - x, a.z - z); if (q < d) { d = q; at = T; } } return [at, d]; };
  let watch = null;
  for (const t of forest.trunksNear(w0.x, w0.z, 24)) {
    const [lvl] = levelWith(t.x, t.z, BEATS.watcher), st = seatAt(lvl);
    const off = (t.x - st.x) * st.rx + (t.z - st.z) * st.rz;
    if (off < WATCHER_OFF[0] || off > WATCHER_OFF[1]) continue;
    // straight behind the trunk as seen from a dozen metres back down the path
    const from = seatAt(lvl - 12 / SPEED), dx = t.x - from.x, dz = t.z - from.z, d = Math.hypot(dx, dz);
    const x = t.x + (dx / d) * WATCHER_TUCK, z = t.z + (dz / d) * WATCHER_TUCK;
    const [level, dist] = levelWith(x, z, lvl);
    const fn = (T) => { const a = seatAt(T, sA); return seen(a.x, a.z, x, z, 0.28); };
    const early = mean(level - 46 / SPEED, level - WATCHER_REVEAL, 0.1, fn), late = mean(level - 2 / SPEED, level + 0.7 / SPEED, 0.1, fn);
    const score = 2 * late - 6 * early + t.r - Math.abs(level - BEATS.watcher) * 0.03;
    if (!watch || score > watch.score) watch = { score, x, z, level, dist, fn, early, late };
  }
  if (!watch) { const [x, z] = offsetFrom(w0, 0, 6.5); watch = { x, z, level: BEATS.watcher, dist: 6.5, fn: () => 1 }; }
  const wx = watch.x, wz = watch.z, watcherLevel = watch.level, wBest = watch.dist, watcherSeen = watch.fn;
  // it faces the place where the visitor will draw level, and does not follow
  const wl = seatAt(watcherLevel);
  watcher.group.position.set(wx, forest.groundHeight(wx, wz), wz);
  watcher.group.rotation.y = Math.atan2(-(wl.x - wx), -(wl.z - wz));
  // and it is not there at all until the last moment its trunk has the whole of it
  let watcherFrom = watcherLevel - WATCHER_REVEAL - 40 / SPEED;
  for (let T = watcherFrom; T < watcherLevel - WATCHER_REVEAL; T += 0.05) if (watcherSeen(T) < 0.01) watcherFrom = T;

  // ---- the passing: the slip, the swell, the wash of light, as functions of T
  const pass = { amount: 0, ahead: 0, side: 0, up: 0, radius: SLIP_R0, swell: 0, wash: 0 };
  function passingAt(T) {
    if (T <= P0 || T >= P1) { pass.amount = 0; pass.swell = 0; pass.wash = 0; return pass; }
    const u = clamp((T - P0) / (TT - P0)), v = clamp((T - TT) / (P1 - TT));
    pass.amount = ss((T - P0) / 5.5) * (1 - ss((T - (P1 - 12)) / 12));
    pass.ahead = T < TT ? SLIP_AHEAD * (1 - u) : -SLIP_BEHIND * v;
    pass.side = T < TT ? SLIP_SIDE * (1 - u) : -9 * v;
    pass.up = lerp(5, 2, T < TT ? u : 1 - v);
    pass.radius = T < TT ? lerp(SLIP_R0, SLIP_R1, u * u) : lerp(SLIP_R1, SLIP_R2, v);
    const sw = T < TT ? ss((T - (TT - SWELL_IN)) / SWELL_IN) : 1 - ss((T - TT) / SWELL_OUT);
    pass.swell = sw;
    pass.wash = WASH * Math.pow(sw, WASH_POWER);
    return pass;
  }
  const rideFade = (T) => Math.max(1 - ss((T - BEATS.fadeIn[0]) / (BEATS.fadeIn[1] - BEATS.fadeIn[0])), ss((T - BEATS.fadeOut[0]) / (BEATS.fadeOut[1] - BEATS.fadeOut[0])));

  // ---- one frame
  const seat = seatAt(0), oth = otherAt(0);
  seat.y = 0; oth.y = 0;
  const now = { T: 0, phase: 0, otherPhase: 0, tallPhase: 0, slow: 0, fade: 0, otherOn: false, runnerOn: false };
  let lastTall = -1;
  const eye = new THREE.Vector3(), gaze = new THREE.Vector3(), v3 = new THREE.Vector3(), inv = new THREE.Matrix4();
  const rr = [0, 0];
  // the reusable arguments of the per-frame poses
  const mountArgs = { phase: 0, headDip: 1, robotSlow: 0, breath: 0 }, otherArgs = { phase: 0, headDip: 1, robotSlow: 0, breath: 0, riderYaw: 0, riderPitch: 0 };
  const runnerArgs = { phase: 0 }, watcherArgs = { breath: 0 }, clothArgs = { t: 0, wind: 0 }, tallArgs = { phase: 0 }, soundArgs = { slip: 0, swell: 0, fade: 0 };

  // What might be on screen: last frame's camera (in a headset the head pose arrives only at render), widened.
  const view = { x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: -1, half: Math.PI };
  function updateView() {
    if (HARNESS) return;   // the harness jumps about in time and place: pose everything, always
    const e = camera.matrixWorld.elements, P = camera.projectionMatrix.elements;
    view.x = e[12]; view.y = e[13]; view.z = e[14];
    const l = Math.sqrt(e[8] * e[8] + e[9] * e[9] + e[10] * e[10]) || 1;
    view.fx = -e[8] / l; view.fy = -e[9] / l; view.fz = -e[10] / l;
    const th = (1 + Math.abs(P[8])) / P[0], tv = (1 + Math.abs(P[9])) / P[5];
    view.half = Number.isFinite(th + tv) ? Math.atan(Math.sqrt(th * th + tv * tv)) + VIEW_MARGIN : Math.PI;
  }
  function inView(x, y, z, r) {
    if (view.half >= Math.PI) return true;
    const dx = x - view.x, dy = y - view.y, dz = z - view.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d <= r) return true;
    return Math.acos(clamp((dx * view.fx + dy * view.fy + dz * view.fz) / d, -1, 1)) < view.half + Math.asin(r / d);
  }
  const near = (g, d) => { const dx = g.position.x - seat.x, dz = g.position.z - seat.z; return dx * dx + dz * dz < d * d; };

  // Everything that does not depend on where the visitor is looking.
  function place(t) {
    const T = world.rideTime(t);
    now.T = T;
    updateView();
    seatAt(T, seat);
    now.phase = seat.s / HORSE_STRIDE;
    now.slow = slowAt(T);
    const breath = 0.5 + 0.5 * Math.sin(T * 1.7);

    // the visitor's own party
    seat.y = blendedGround(T, seat.s, true);
    mountParty.group.position.set(seat.x, seat.y, seat.z);
    mountParty.group.rotation.y = seat.h;
    mountParty.robot.group.position.y = blendedGround(T, seat.s + ROBOT_AHEAD, true) - seat.y;   // the robot stands on its own ground
    mountArgs.phase = now.phase; mountArgs.robotSlow = now.slow; mountArgs.breath = breath;
    mountParty.pose(mountArgs);

    // the style: fade, and the passing
    const p = passingAt(T);
    let fade = rideFade(T);
    if (!HARNESS && !world.entered) { const k = preTime(t); fade = Math.max(fade, 1 - ss(Math.min(k, PRE_LENGTH - k) / PRE_FADE)); }
    now.fade = fade;
    U.uFade.value = 1 - (1 - fade) * (1 - p.wash);
    U.uSwell.value = p.swell;
    U.uSlip.value = p.amount;
    U.uSlipRadius.value = p.radius;
    if (p.amount > 0) U.uSlipAt.value.set(seat.x + seat.fx * p.ahead + seat.rx * p.side, seat.y + p.up, seat.z + seat.fz * p.ahead + seat.rz * p.side);

    // the other party
    now.otherOn = T >= otherFrom;
    other.group.visible = now.otherOn;
    otherAt(T, oth);
    now.otherPhase = oth.s / HORSE_STRIDE + 0.37;
    oth.y = blendedGround(T, oth.s, false);
    other.group.position.set(oth.x, oth.y, oth.z);
    other.group.rotation.y = oth.h;
    other.robot.group.position.y = blendedGround(T, oth.s + ROBOT_AHEAD, false) - oth.y;

    // the runner
    now.runnerOn = T >= runnerFrom && T <= runnerTo && (HARNESS || world.entered);   // not in the stretch held before Enter
    runner.group.visible = now.runnerOn;
    const r = runnerAt(T, rr), rp = runner.group.position;
    rp.set(r[0], forest.groundHeight(r[0], r[1]), r[1]);
    if (now.runnerOn && inView(rp.x, rp.y + 1.1, rp.z, 2)) { runnerArgs.phase = RUNNER_SPEED * (T - BEATS.runner) / RUNNER_STRIDE + 40; runner.pose(runnerArgs); }

    // the standing things: drawn only while they could be seen at all, posed only while they might be on screen
    watcher.group.visible = T >= watcherFrom && near(watcher.group, 150);
    if (watcher.group.visible && inView(wx, watcher.group.position.y + 1.1, wz, 1.6)) { watcherArgs.breath = breath; watcher.pose(watcherArgs); }
    cloth.group.visible = near(cloth.group, 260);
    if (cloth.group.visible && inView(cx, cloth.group.position.y + 31, cz, 24)) { clothArgs.t = T; clothArgs.wind = 0.55 + 0.25 * Math.sin(T * 0.23); cloth.pose(clothArgs); }
    tall.group.visible = near(tall.group, 240);
    now.tallPhase = tallPhase(T);
    if (tall.group.visible && now.tallPhase !== lastTall && inView(tx, tall.group.position.y + 17, tz, 30)) { tallArgs.phase = now.tallPhase; tall.pose(tallArgs); lastTall = now.tallPhase; }
  }

  // The seat: the rig's floor rides the saddle. Translation only.
  world.mountPose = (t, mount) => {
    place(t);
    const ph = now.phase;
    const rise = SADDLE_RISE * Math.cos(TAU * 2 * (ph - 0.12)), rock = SADDLE_ROCK * Math.sin(TAU * (ph - 0.1));
    mount.position.set(seat.x + seat.rx * rock - seat.fx * saddleZ, seat.y + SEAT_HEIGHT + rise, seat.z + seat.rz * rock - seat.fz * saddleZ);
    mount.rotation.set(0, seat.h, 0);
  };

  // ---- the other rider's head, and everything that needs to know where the visitor is looking
  const look = { want: false, since: 0, held: false, v: 0, turned: 0 };
  const prev = { T: -1, phase: 0, otherPhase: 0, tallPhase: 0 };
  const tell = (name, x, y, z) => { v3.set(x, y, z).applyMatrix4(inv); sound.place(name, v3.x, v3.y, v3.z); };
  // strikes: every multiple of 1/n that a phase passed between two frames, as a foot number 0..n-1
  const beats = (a, b, n, fn) => { for (let i = Math.floor(a * n) + 1; i <= Math.floor(b * n); i++) fn(((i % n) + n) % n); };
  const ownHoof = (w) => sound.hoof(w, true), otherHoof = (w) => sound.hoof(w, false);
  world.onUpdate((t, dt) => {
    if (world.free) place(t);
    const T = now.T;
    camera.updateMatrixWorld(true);
    eye.setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(gaze);
    for (const g of grips) g.visible = g.visible && renderer.xr.isPresenting;

    // the rider: where her head is, whether the visitor is looking that way, and the turn that would face them
    const c = Math.cos(oth.h), s = Math.sin(oth.h);
    const hx = oth.x + s * 0.2, hy = oth.y + 2.24, hz = oth.z + c * 0.2;   // her head, near enough (the saddle is 0.17 behind the horse's middle)
    v3.set(hx - eye.x, hy - eye.y, hz - eye.z);
    const dist = v3.length(), toward = v3.dot(gaze) / (dist || 1);
    const looking = now.otherOn && !world.free && toward > (look.want ? LOOK_OUT : LOOK_IN);
    if (HARNESS) look.v = looking ? 1 : 0;
    else {
      // at the trade she is carried to the other side: she starts there unturned, and has to be looked at again
      if (prev.T < TT && T >= TT && T - prev.T < 0.25) { look.want = look.held = false; look.since = 0; look.v = 0; }
      if (looking !== look.want) { look.want = looking; look.since = 0; } else look.since += dt;
      if (look.want !== look.held && look.since >= LOOK_LATE) look.held = look.want;
      const rate = dt / (look.held ? LOOK_EASE : LOOK_RETURN);
      look.v = clamp(look.v + clamp((look.held ? 1 : 0) - look.v, -rate, rate));
    }
    const dx = eye.x - hx, dz = eye.z - hz, lx = dx * c - dz * s, lz = dx * s + dz * c;
    const yaw = Math.atan2(-lx, -lz), pitch = Math.atan2(eye.y - hy, Math.hypot(lx, lz));
    const k = ss(look.v);
    const headYaw = clamp(yaw, -HEAD_MAX, HEAD_MAX), twist = clamp(yaw - headYaw, -TWIST_MAX, TWIST_MAX);
    look.turned = k * (headYaw + twist);
    if (now.otherOn && inView(oth.x - Math.sin(oth.h) * 2.2, oth.y + 1.2, oth.z - Math.cos(oth.h) * 2.2, 4.5)) {
      other.rider.group.rotation.y = k * twist;   // past what a neck allows, she turns in the saddle
      otherArgs.phase = now.otherPhase; otherArgs.robotSlow = now.slow; otherArgs.breath = 0.5 + 0.5 * Math.sin(T * 1.5 + 2);
      otherArgs.riderYaw = lerp(0.07 * Math.sin(T * 0.19), headYaw, k); otherArgs.riderPitch = lerp(0.03 * Math.sin(T * 0.13 + 1), pitch, k);
      other.pose(otherArgs);
    }

    // sound: where things are for the listener, and how the passing colours it
    inv.copy(camera.matrixWorld).invert();
    tell('other', oth.x, oth.y + 1.2, oth.z);
    tell('runner', runner.group.position.x, runner.group.position.y + 1.2, runner.group.position.z);
    tell('tall', tall.group.position.x, tall.group.position.y + 3, tall.group.position.z);
    tell('cloth', cx, cloth.group.position.y + 27, cz);
    const dSlip = eye.distanceTo(U.uSlipAt.value);
    soundArgs.slip = pass.amount * clamp(1.5 - dSlip / pass.radius); soundArgs.swell = pass.swell; soundArgs.fade = now.fade;
    sound.state(soundArgs);

    // sound: the strikes, found by phases crossing between one frame and the next (never in the harness)
    if (!HARNESS) {
      const step = T - prev.T;
      if (step > 0 && step < 0.25) {
        beats(prev.phase, now.phase, 4, ownHoof);
        if (now.otherOn) beats(prev.otherPhase, now.otherPhase, 4, otherHoof);
        beats(prev.phase + 0.12, now.phase + 0.12, 2, sound.robotStep);
        // a limb of the tall lands at the end of each quarter of its cycle
        beats(prev.tallPhase + 0.03, now.tallPhase + 0.03, 4, sound.tallStep);
        if (world.entered && prev.T < BEATS.runner && T >= BEATS.runner) sound.runnerMessage();   // sound.js delays it: it arrives late
      }
      prev.T = T; prev.phase = now.phase; prev.otherPhase = now.otherPhase; prev.tallPhase = now.tallPhase;
    }
  });

  // ---- the harness: the measured moments, and the shots that prove them
  const times = { otherFrom, runnerFrom, runnerTo, watcherLevel, watcherFrom, watcherOff: wBest, watcherEarly: watch.early, watcherLate: watch.late, tallLifts: TALL_LIFTS.map((_, i) => tallLiftSeen(tx, tz, i)), tallDistance: [Math.hypot(tx - t0.x, tz - t0.z), Math.hypot(tx - tallEnd.x, tz - tallEnd.z)], clothDistance: Math.hypot(cx - c0.x, cz - c0.z) };
  const lookAtThing = (T, x, y, z, dy = 0, dp = 0) => { const st = seatAt(T); st.y = heightAt(T); const l = lookFrom(st, x, y + forest.groundHeight(x, z), z); return [l[0] + dy, l[1] + dp]; };
  const S = world.shots;
  const shot = (name, time, lookDir, extra = {}) => { S['ride-' + name] = { ride: true, look: lookDir, time: Math.round(time * 100) / 100, ...extra }; };

  // straight ahead at the quiet moments between the beats (named by what they are near, so they move with the beats)
  const quiet = { 'fade-in': BEATS.fadeIn[0] + 4, clear: BEATS.fadeIn[1] + 4, 'after-runner': BEATS.runner + 12, 'after-cloth': BEATS.cloth + 18, pacing: BEATS.otherAppears + 16,
    'before-passing': P0 - 10, after: P1 + 18, 'fade-out': BEATS.fadeOut[0] + 9 };
  for (const [name, T] of Object.entries(quiet)) shot('forward-' + name, T, [0, -0.04]);
  const NECK = BEATS.fadeIn[1] + 8;
  shot('neck', NECK, [0, -0.8]);
  shot('neck-left', NECK + 0.3, [0.5, -0.6]);
  // the one who leads, found by looking down and to the left: four moments of one stride, the glances on the way
  // there, the head alone, and the same looks through a headset's wider field (is the path ahead open?)
  for (let k = 0; k < 4; k++) shot('robot-' + k, NECK + (k / 4) * HORSE_STRIDE / SPEED, [0.72, -0.62]);
  shot('robot-glance-a', NECK + 0.2, [0.3, -0.25]);
  shot('robot-glance-b', NECK + 0.5, [0.5, -0.45]);
  shot('robot-glance-c', NECK + 0.8, [1.05, -0.5]);
  shot('robot-glance-d', NECK + 1.1, [0.6, -0.95]);
  shot('robot-head', NECK + 0.3, [0.8, -0.47], { fov: 30 });
  shot('robot-ahead-wide', NECK, [0, -0.04], { fov: 100 });
  shot('robot-down-wide', NECK + 0.3, [0.6, -0.6], { fov: 100 });
  {
    // the visitor's party from outside, on the robot's side: square on, three-quarter from ahead, and from behind and above
    const st = seatAt(NECK), y = heightAt(NECK), free = (name, a, r, h, la, lr, lh, fov = 60) => {
      const [px, pz] = offsetFrom(st, a, r), [lx, lz] = offsetFrom(st, la, lr);
      S['ride-party-' + name] = { position: [px, y + h, pz], lookAt: [lx, y + lh, lz], time: NECK, fov };
    };
    free('left', 0.9, -4.2, 1.4, 0.7, 0, 1.15);
    free('three-quarter', 4.2, -2.6, 1.6, 0.6, -0.3, 1.2);
    free('behind', -2.6, -2.2, 2.6, 1.2, -0.6, 1.2);
  }
  // the visitor's own party from the side, a free camera walking beside it, through one stride: is the walk a walk?
  for (let k = 0; k < 8; k++) {
    const T = NECK + (k / 8) * HORSE_STRIDE / SPEED, st = seatAt(T), y = heightAt(T);
    const [px, pz] = offsetFrom(st, 2.2, 4.2), [lx, lz] = offsetFrom(st, 2.2, 0);   // inside the corridor, so no trunk stands between
    S['ride-side-' + k] = { position: [px, y + 1.3, pz], lookAt: [lx, y + 1.0, lz], time: Math.round(T * 1000) / 1000, fov: 86 };
  }

  {
    const g = bestAndCovered(sample(BEATS.cloth - 14, BEATS.cloth + 30, 0.25, clothSeen), 4);
    times.cloth = g;
    shot('cloth-seen', g.seen, lookAtThing(g.seen, cx, 25, cz, 0.12, -0.1));
    shot('cloth-covered', g.covered, lookAtThing(g.covered, cx, 25, cz, 0.12, -0.1));
    shot('cloth-close', g.seen, lookAtThing(g.seen, cx, 24, cz), { fov: 30 });
    shot('cloth-forward', BEATS.cloth - 10, [-0.45, 0.2]);
  }
  {
    // the early event. On the path it is seen whole (runner-crossing, -open-in, -open-out: all straight ahead from the
    // seat); among the trunks to either side it is glimpsed (runner-seen) and covered (runner-covered).
    const rows = sample(runnerFrom, runnerTo, 0.05, runnerSeen);
    const g = bestAndCovered(rows.filter((r) => r[0] < runnerClean[0] - 0.3 || r[0] > runnerClean[1] + 0.3), 3);   // off the path, among the trunks
    times.runner = g;
    times.runnerAhead = runnerAhead;
    times.runnerClean = runnerClean;
    times.runnerCleanSeconds = runnerClean[1] - runnerClean[0];
    times.runnerSeenSeconds = rows.reduce((a, r) => a + (r[1] > 0.5 ? 0.05 : 0), 0);
    times.runnerGlimpses = rows.reduce((a, r, i) => a + (r[1] > 0.5 && !(rows[i - 1]?.[1] > 0.5) ? 1 : 0), 0);
    const at = (T) => { const r = runnerAt(T); return lookAtThing(T, r[0], 1.6, r[1]); };
    const after = rows.find((r) => r[0] > runnerClean[1] && r[1] < 0.03) || [runnerClean[1] + 0.4];
    shot('runner-crossing', BEATS.runner, [0, -0.03]);                     // seat forward, at the beat: whole, on the open path
    shot('runner-open-in', runnerClean[0] + 0.1, [0, -0.03]);              // seat forward: just clear of the trunks on the left
    shot('runner-open-out', runnerClean[1] - 0.1, [0, -0.03]);             // seat forward: about to go behind the trunks on the right
    shot('runner-gone', after[0], [0, -0.03]);                             // seat forward: the first trunk has it
    shot('runner-seen', g.seen, [at(g.seen)[0] * 0.5, -0.03]);
    shot('runner-covered', g.covered, [at(g.covered)[0] * 0.5, -0.03]);
    shot('runner-forward', g.seen, [0, -0.03]);                            // seat forward at the moment of the best glimpse
    shot('runner-before', runnerFrom - 0.3, [0.25, -0.03]);
    shot('runner-close', BEATS.runner, at(BEATS.runner), { fov: 18 });
  }
  {
    const g = bestAndCovered(sample(BEATS.otherAppears + 22, BEATS.passing[0] - 6, 0.1, otherSeen), 6);
    times.other = g;
    const at = (T, dy = 0) => { const o = otherAt(T); return lookAtThing(T, o.x + Math.sin(o.h) * 0.2, 2.24, o.z + Math.cos(o.h) * 0.2, dy); };
    const first = bestAndCovered(sample(otherFrom, BEATS.otherAppears + 14, 0.1, otherSeen), 3);
    times.otherFirst = first;
    shot('other-first', first.seen, [at(first.seen)[0] - 0.45, -0.03]);
    shot('other-seen', g.seen, [at(g.seen)[0] - 0.3, -0.03]);
    shot('other-covered', g.covered, [at(g.covered)[0] - 0.3, -0.03]);
    // the head: looked at (the camera on her) and not (the camera well off her, she still in frame)
    shot('other-looked', g.seen, at(g.seen));
    shot('other-unlooked', g.seen, at(g.seen, -0.62));
    shot('other-looked-close', g.seen, at(g.seen), { fov: 9 });
    shot('other-unlooked-close', g.seen, at(g.seen, -0.6), { fov: 62 });
    const h = bestAndCovered(sample(BEATS.passing[1] + 4, BEATS.fadeOut[0] - 4, 0.1, otherSeen), 6);
    times.otherAfter = h;
    shot('after-right', h.seen, [at(h.seen)[0] + 0.3, -0.03]);
    shot('after-right-covered', h.covered, [at(h.covered)[0] + 0.3, -0.03]);
    shot('after-looked-close', h.seen, at(h.seen), { fov: 9 });
    shot('after-forward', BEATS.passing[1] + 8, [0, -0.04]);
  }
  {
    const rows = sample(watcherLevel - 40 / SPEED, watcherLevel + 2, 0.1, watcherSeen);
    times.watcherSeenAt = (rows.find((r) => r[1] > 0.5) || [watcherLevel])[0];
    const at = (T, dy = 0) => lookAtThing(T, wx, 1.5, wz, dy);
    const far = watcherLevel - 30 / SPEED, approach = watcherLevel - 12 / SPEED, nearly = watcherLevel - 4.7 / SPEED, past = watcherLevel + 6.7 / SPEED;
    shot('watcher-far', far, [at(far)[0] * 0.5, -0.04]);
    shot('watcher-approach', approach, [at(approach)[0] * 0.6, -0.04]);
    shot('watcher-nearly', nearly, [at(nearly)[0] * 0.75, -0.06]);
    shot('watcher-level', watcherLevel, [at(watcherLevel)[0] + 0.25, -0.1]);
    shot('watcher-past', past, [at(past)[0], -0.08]);
  }
  {
    const lifts = TALL_LIFTS.map((a) => BEATS.tall + a);
    const g = bestAndCovered(sample(BEATS.tall - 8, BEATS.tall - 0.5, 0.25, tallSeen), 3);
    times.tall = g;
    const at = (T) => lookAtThing(T, tx, 9, tz, 0.15);
    shot('tall-rest', BEATS.tall - 1, at(BEATS.tall - 1));
    for (let i = 0; i < lifts.length; i++) shot('tall-lift-' + (i + 1), lifts[i] + TALL_LIFT_SECONDS * 0.5, at(lifts[i] + TALL_LIFT_SECONDS * 0.5));
    shot('tall-set-down', lifts[0] + TALL_LIFT_SECONDS + 1, at(lifts[0] + TALL_LIFT_SECONDS + 1));
    shot('tall-close', lifts[1] + TALL_LIFT_SECONDS * 0.5, lookAtThing(lifts[1] + TALL_LIFT_SECONDS * 0.5, tx, 8, tz), { fov: 24 });
    shot('tall-forward', lifts[1] + TALL_LIFT_SECONDS * 0.5, [-0.4, 0.05]);
  }
  {
    const marks = [P0 + 2.5, P0 + 6, P0 + 10, TT - 3.5, TT - 1.2, TT - 0.05, TT + 0.05, TT + 1.5, TT + 5, TT + 10, P1 - 1, P1 + 4];
    marks.forEach((T, i) => shot('passing-' + String(i).padStart(2, '0'), T, [0, -0.06]));
    shot('passing-neck', TT - 4.5, [0.1, -0.55]);
    shot('passing-left', TT - 5, [1.2, 0]);
    shot('passing-behind', P1 - 6, [Math.PI * 0.85, 0]);
  }

  world.flights['ride-whole'] = { ride: true, from: 2, to: DURATION - 2, look: [0, -0.04] };
  world.flights['ride-passing'] = { ride: true, from: P0 - 2, to: P1 + 3, look: [0, -0.05] };
  world.flights['ride-trade'] = { ride: true, from: TT - 3, to: TT + 3, look: [0, -0.05] };
  world.flights['ride-left-pace'] = { ride: true, from: BEATS.otherAppears - 2, to: P0, look: [1.25, -0.02] };
  world.flights['ride-right-after'] = { ride: true, from: P1 - 4, to: BEATS.fadeOut[0] + 4, look: [-1.25, -0.02] };
  world.flights['ride-runner'] = { ride: true, from: BEATS.runner - 3.75, to: BEATS.runner + 3.75, look: [0, -0.03] };
  world.flights['ride-watcher'] = { ride: true, from: watcherLevel - 21 / SPEED, to: watcherLevel + 2.5 / SPEED, look: [-0.55, -0.05] };
  world.flights['ride-tall'] = { ride: true, from: BEATS.tall - 3, to: BEATS.tall + TALL_LIFTS[TALL_LIFTS.length - 1] + TALL_LIFT_SECONDS + 2, look: lookAtThing(BEATS.tall + 12, tx, 9, tz) };

  world.ride = { at: seatAt, heightAt, groundOn, tradeBlend, otherAt, times, look, now, pass, U, seen: { other: otherSeen, runner: runnerSeen, cloth: clothSeen, tall: tallSeen, watcher: watcherSeen }, cast: { mountParty, other, runner, watcher, tall, cloth, hands } };
}
