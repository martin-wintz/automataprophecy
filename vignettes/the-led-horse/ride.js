// The timeline. PLACEHOLDER: carries the seat down track A at a walk.
import { HARNESS } from '../../lib/world.js';
import { SPEED, SEAT_HEIGHT, DURATION, trackPoint, trackHeading } from './path.js';

export function buildRide(world) {
  // Ride seconds: in the harness, the frame time itself; live, time since Enter, looping.
  world.rideTime = (t) => (HARNESS ? t : world.entered ? (t - world.enterTime) % DURATION : 20 + (t % 4) * 0);
  world.mountPose = (t, mount) => {
    const s = world.rideTime(t) * SPEED;
    trackPoint('A', s, mount.position); mount.position.y = SEAT_HEIGHT;
    mount.rotation.set(0, trackHeading('A', s), 0);
  };
}
