// The two tracks and the clock. Everything else asks this file where things are.
//
// Units are metres and seconds. The ride heads roughly toward -Z. Track A is
// where the visitor starts; track B runs parallel, 45 to 70 m to the left
// (-X side), deep in the trees. After the trade the visitor is on B.

import * as THREE from 'three';

export const SPEED = 1.0;         // a horse led at an unhurried walk, m/s (was 1.35: too brisk from the saddle)
export const DURATION = 270;      // seconds, fade to fade
export const SEAT_HEIGHT = 1.2;   // floor of the visitor's rig above the ground: seated eye ends up about 2.35 m
export const CORRIDOR = 4.5;      // keep trunks this far from either track

// The beats, in ride seconds. ride.js owns what happens; the others may read these to place things.
export const BEATS = {
  fadeIn: [0, 10],
  runner: 30,           // the early, unmistakable one: crosses the open path ahead, twenty seconds after the fade clears
  cloth: 56,            // a quieter beat after it: far right and high
  otherAppears: 88,     // the other party first glimpsed on the left
  watcher: 124,         // drawn level with the standing figure
  tall: 148,            // the trunks that lift (three lifts over the next 25 s)
  passing: [180, 214],  // the shepherd; the rule slips
  trade: 197,           // the instant of trading places (inside the swell), about three quarters through
  fadeOut: [255, 270],  // 41 s of ride on the other side between the passing settling and this
};

// The clock. The party walks at SPEED except through the passing, where the robot slows "as if being
// polite" and the horse with it. slowAt is the robot's slow parameter (0..SLOW_MAX); the ground speed is
// SPEED * (1 - SLOW_GAIN * slowAt), the same factor by which the robot's stride shortens. distanceAt is
// its integral in closed form, so where anything is stays a pure function of ride time.
export const SLOW_MAX = 0.6, SLOW_GAIN = 0.45;
const SLOW_IN = [BEATS.passing[0] + 3, BEATS.passing[0] + 12], SLOW_OUT = [BEATS.trade + 2, BEATS.trade + 13];
const ss = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
const ssInt = (T, a, b) => { const w = b - a, u = (T - a) / w; return u <= 0 ? 0 : u >= 1 ? w / 2 + (T - b) : w * (u * u * u - 0.5 * u * u * u * u); };
export const slowAt = (T) => SLOW_MAX * (ss((T - SLOW_IN[0]) / (SLOW_IN[1] - SLOW_IN[0])) - ss((T - SLOW_OUT[0]) / (SLOW_OUT[1] - SLOW_OUT[0])));
/** Metres travelled along the track at ride time T. */
export const distanceAt = (T) => SPEED * (T - SLOW_GAIN * SLOW_MAX * (ssInt(T, SLOW_IN[0], SLOW_IN[1]) - ssInt(T, SLOW_OUT[0], SLOW_OUT[1])));
export const TRADE_S = distanceAt(BEATS.trade); // where along the tracks the trade happens

const _p = new THREE.Vector3(), _q = new THREE.Vector3();
// Lateral wander of track A as a function of distance travelled s (metres). Gentle; never sharp.
const wander = (s) => 9 * Math.sin(s * 0.011) + 4 * Math.sin(s * 0.027 + 1.3);
// Distance from A to B. It is at its least exactly where the trade happens, so there the two tracks run
// parallel and the visitor can be handed from one to the other with no change of heading.
const gapAt = (s) => 56 - 11 * Math.cos((s - TRADE_S) * 0.013);

/** Position on a track at distance s. track: 'A' | 'B'. y is ground height (0). */
export function trackPoint(track, s, out = new THREE.Vector3()) {
  const x = wander(s) - (track === 'B' ? gapAt(s) : 0);
  return out.set(x, 0, -s);
}
/** Heading (rotation about Y so that local -Z points along travel) at distance s. */
export function trackHeading(track, s) {
  const a = trackPoint(track, s - 0.5, _q), b = trackPoint(track, s + 0.5, _p);
  return Math.atan2(-(b.x - a.x), -(b.z - a.z));
}
/** Shortest horizontal distance from a point to either track, for keeping trunks off the paths. */
export function clearance(x, z) {
  let best = Infinity;
  for (const tr of ['A', 'B']) for (let ds = -6; ds <= 6; ds += 2) {
    trackPoint(tr, -z + ds, _p);
    best = Math.min(best, Math.hypot(_p.x - x, _p.z - z));
  }
  return best;
}
/** The whole forest only needs to exist inside this box (with margin for what is seen at a distance). */
export const EXTENT = { xMin: -260, xMax: 200, zMin: -584.5, zMax: 120 };
