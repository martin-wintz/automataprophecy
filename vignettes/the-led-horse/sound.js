// The sound of the ride. PLACEHOLDER with the interface ride.js is written against. All calls are safe
// before the audio context exists (the browser only allows it after the visitor presses Enter).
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
export function createSound(world) {
  world.audio = () => {};
  const nop = () => {};
  return { hoof: nop, robotStep: nop, place: nop, runnerMessage: nop, tallStep: nop, state: nop };
}
