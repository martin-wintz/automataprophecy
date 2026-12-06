// THE LED HORSE
//
// From a thumbnail Martin sketched years ago: a cloaked robot leading a girl
// on a horse through tall straight trunks, light coming down in shafts.
// Black and white. See /mnt/project-files/sketches/robot-leading-girl-on-horse.jpg.
//
// You ride. You sit down, and you are on the horse: its neck and lowered head
// below you, the path open ahead. The robot that leads it walks close at your
// left knee, beside the horse's neck, the lead short in its hand. You find it
// by looking down: the long plated skull swept back to a point, a blade laid back from each temple, the hood thrown back, the brow, and
// under the brow just the edge of a band where eyes might be. It looks straight
// ahead. It never looks up. You do not steer. You look.
//
// THE RULE. The world is painted and the beings are drawn. The forest is soft
// greyscale brushwork. The robot, the horse, your own hands and everything
// else alive is flat line and shadow, like the thumbnail. Anything alive reads
// instantly against the paint, even a hundred metres off between trunks, and
// then a trunk slides across it and it is gone.
//
// THE DISCIPLINE. You never get a clear look at anything out there. Everything
// is partly hidden, at a distance, and the path never bends toward it.
//
// WHAT IS OUT THERE (not all of it, not in every stretch):
//   cloth      high and far off in the canopy, the edge of a structure never reached
//   a runner   early, so the visitor knows the forest is inhabited: crossing the open path ahead,
//              fast, a contraption on its back; a few seconds, and its message arrives late
//   the other  another led horse on a parallel track deep in the trees, with its own
//              cloaked figure at its head. It keeps pace. When you turn your head to look
//              at its rider, the rider's head turns toward you, a beat late.
//   a watcher  someone standing still near the path, facing you, noticed only as you draw level
//   the tall   a few distant trunks that are not trunks: they lift and set down again
//
// THE PASSING. The shepherds have no bodies. One passes, and the rule slips:
// a stand of trees ahead goes to line, the horse's mane takes on paint, the
// light swells. The robot never looks up, though it slows, as if being
// polite. When it settles, the other party is on your other side. You have
// traded places and nothing announces it.
//
// It does not arrive anywhere. It fades the way it began, mid-journey.
//
// Layout of the code (each module registers its own harness shots):
//   path.js     the two tracks and the clock; shared by everything
//   style.js    the paint and the line: uniforms and the two materials
//   forest.js   the painted world
//   figures.js  the drawn beings, posed by plain numbers
//   floaters.js seed-down and dust adrift in the lit air
//   ride.js     the timeline: who is where when, the passing, the trade, the sound

import { createWorld, HARNESS } from '../../lib/world.js';
import { SEAT_HEIGHT } from './path.js';
import { buildForest } from './forest.js';
import { buildRide } from './ride.js';
import { buildFloaters } from './floaters.js';
import * as figures from './figures.js';

const world = createWorld({
  title: 'The Led Horse',
  epigraph: '',
  ride: true,
  eyeHeight: 1.15, // a seated person; the saddle lifts the rest (SEAT_HEIGHT)
  near: 0.05,
  far: 900,
  hint: 'Sit down. Look around. You are led · Mouse or headset to look',
});

buildForest(world);
buildRide(world);
buildFloaters(world);
// For the harness only: the beings stood in a row outside the forest, to be looked at plainly.
if (HARNESS) figures.lineup?.(world);

world.start();
export { SEAT_HEIGHT };
