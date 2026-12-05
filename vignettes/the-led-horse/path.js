// The two tracks and the clock. Everything else asks this file where things are.
//
// Units are metres and seconds. The ride heads roughly toward -Z. Track A is
// where the visitor starts; track B runs parallel, 45 to 70 m to the left
// (-X side), deep in the trees. After the trade the visitor is on B.

import * as THREE from 'three';

export const SPEED = 1.35;        // a horse at a walk, m/s
export const DURATION = 270;      // seconds, fade to fade
export const SEAT_HEIGHT = 1.2;   // floor of the visitor's rig above the ground: seated eye ends up about 2.35 m
export const CORRIDOR = 4.5;      // keep trunks this far from either track

// The beats, in ride seconds. ride.js owns what happens; the others may read these to place things.
export const BEATS = {
  fadeIn: [0, 9],
  cloth: 38,            // first visible, far right and high
  runner: 62,           // crosses ahead
  otherAppears: 84,     // the other party first glimpsed on the left
  watcher: 121,         // drawn level with the standing figure
  tall: 150,            // the trunks that lift
  passing: [172, 204],  // the shepherd; the rule slips
  trade: 188,           // the instant of trading places (inside the swell)
  fadeOut: [256, 270],
};

const _p = new THREE.Vector3();
// Lateral wander of track A as a function of distance travelled s (metres). Gentle; never sharp.
const wander = (s) => 9 * Math.sin(s * 0.011) + 4 * Math.sin(s * 0.027 + 1.3);
const gapAt = (s) => 56 + 11 * Math.sin(s * 0.013 + 0.7); // distance from A to B

/** Position on a track at distance s. track: 'A' | 'B'. y is ground height (0). */
export function trackPoint(track, s, out = new THREE.Vector3()) {
  const x = wander(s) - (track === 'B' ? gapAt(s) : 0);
  return out.set(x, 0, -s);
}
/** Heading (rotation about Y so that local -Z points along travel) at distance s. */
export function trackHeading(track, s) {
  const a = trackPoint(track, s - 0.5, _p).clone(), b = trackPoint(track, s + 0.5, _p);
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
export const EXTENT = { xMin: -260, xMax: 200, zMin: -(SPEED * DURATION + 220), zMax: 120 };
