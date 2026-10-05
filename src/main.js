import * as THREE from 'three';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';
import { createDoor, DOOR_W, DOOR_H, TOTAL_H, MAX_ANGLE, DEPTH, POST } from './door.js';
import { createWorld, heightAt } from './world.js';
import { createCloset, createGun } from './closet.js';
import { createTeleport } from './teleport.js';
import { createTutorial } from './tutorial.js';
import { Particles } from './particles.js';
import { Sfx } from './audio.js';

// --- renderer / scene -----------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, stencil: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x000000, 0);
renderer.localClippingEnabled = true;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
// Foveation renders the outer corners at lower resolution in square tiles, which makes point
// sprites (tree leaves) visibly change brightness there. The scene is light enough without it.
renderer.xr.setFoveation(0);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.02, 200);
camera.position.set(0, 1.6, 0);
scene.add(new THREE.HemisphereLight(0xd8d0ff, 0x302838, 1.6));
const sunLight = new THREE.DirectionalLight(0xffe2c8, 1.6);
sunLight.position.set(2, 5, 3);
scene.add(sunLight);

const door = createDoor();
const world = createWorld();
door.root.add(world.group);
scene.add(door.root);
scene.fog = world.fog;

const closet = createCloset();
door.riser.add(closet.group);
const gun = createGun();

const teleport = createTeleport();
scene.add(teleport.group, teleport.blink);
const tutorial = createTutorial(scene);

const dust = new Particles({ count: 400, size: 0.03, gravity: 0.6, drag: 1.5 });
const motes = new Particles({ count: 250, size: 0.06, drag: 0.3, wander: 0.15 });
scene.add(dust.points, motes.points);

// Stand-in room for headsets without passthrough
const grid = new THREE.GridHelper(20, 40, 0x555566, 0x333344);
grid.visible = false;
scene.add(grid);
let vrMode = false;

const sfx = new Sfx();

// --- input ----------------------------------------------------------------------
const controllerModels = new XRControllerModelFactory();
const handModels = new XRHandModelFactory();
const grabbers = [0, 1].map((i) => {
  const g = {
    controller: renderer.xr.getController(i),
    grip: renderer.xr.getControllerGrip(i),
    hand: renderer.xr.getHand(i),
    source: null,
    pressed: 0,
    grabOffset: 0, // handle height or door angle relative to the grab point
    holding: null,
    aiming: false,
    model: controllerModels.createControllerModel(renderer.xr.getControllerGrip(i)),
    handModel: null,
  };
  g.grip.add(g.model);
  g.handModel = handModels.createHandModel(g.hand, 'mesh');
  g.hand.add(g.handModel);
  scene.add(g.controller, g.grip, g.hand);
  g.controller.addEventListener('connected', (e) => { g.source = e.data; });
  g.controller.addEventListener('disconnected', () => { g.source = null; g.pressed = 0; release(g); });
  const down = () => { if (g.pressed++ === 0) press(g); };
  const up = () => { g.pressed = Math.max(0, g.pressed - 1); if (g.pressed === 0) release(g); };
  g.controller.addEventListener('selectstart', down);
  g.controller.addEventListener('selectend', up);
  g.controller.addEventListener('squeezestart', down);
  g.controller.addEventListener('squeezeend', up);
  return g;
});

let gunHolder = null; // the grabber holding the gun, if any
returnGun(); // onto the closet's pegs

// three.js never updates the grip space for hands, so with hands use the pointer pose instead
const anchor = (g) => (g.source?.hand ? g.controller : g.grip);

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
function grabPoint(g, out) {
  const tip = g.hand.joints?.['index-finger-tip'];
  const thumb = g.hand.joints?.['thumb-tip'];
  if (g.source?.hand && tip?.visible && thumb?.visible) {
    tip.getWorldPosition(out);
    return out.add(thumb.getWorldPosition(_b)).multiplyScalar(0.5);
  }
  return anchor(g).getWorldPosition(out);
}

function haptic(g, intensity, ms) {
  const act = g.source?.gamepad?.hapticActuators?.[0];
  act?.pulse?.(Math.min(1, intensity), ms);
}

// --- state ----------------------------------------------------------------------
const initialState = () => ({
  phase: 'placing', // placing -> buried -> rising -> risen
  lift: 0,
  angle: 0,
  angleVel: 0,
  inside: false,
  lastSide: 1,
  frames: 0,
  closet: false, // the doorway shows the closet instead of your room
});
const state = initialState();
window.__door = { state, door, world, grabbers, scene, renderer, closet, gun, teleport, tutorial };

function press(g) {
  tutorial.pressed();
  const p = grabPoint(g, _a);
  if (state.phase === 'buried' && p.distanceTo(door.handleWorld(_b)) < 0.2) {
    g.holding = 'handle';
    g.grabOffset = p.y - state.lift;
    haptic(g, 0.4, 60);
    sfx.scrape();
    return;
  }
  if (state.phase === 'risen') {
    for (let k = 0; k < 2; k++) {
      if (p.distanceTo(door.knobWorld(k, _b)) < 0.16) {
        // The door only opens from its "front": your room's side while outside, the world's side
        // while inside. Walk around the back and it's locked.
        if (state.lastSide !== (state.inside ? -1 : 1)) {
          haptic(g, 0.5, 30);
          sfx.rattle();
          return;
        }
        g.holding = 'door';
        g.grabOffset = state.angle - pointAngle(p);
        haptic(g, 0.3, 40);
        sfx.clunk();
        return;
      }
    }
  }
  if (state.closet && !gunHolder && p.distanceTo(gun.group.getWorldPosition(_b)) < 0.22) {
    takeGun(g);
    return;
  }
  if (g === gunHolder && state.inside) g.aiming = true;
}

function release(g) {
  if (g.holding === 'door') state.angleVel = THREE.MathUtils.clamp(state.angleVel, -4, 4);
  g.holding = null;
  if (g.aiming) {
    g.aiming = false;
    if (teleport.valid) teleportTo(teleport.target);
    teleport.hide();
  }
}

function takeGun(g) {
  gunHolder = g;
  closet.release(gun.group); // out of the closet's stencil role: drawn normally
  holdGun(g);
  haptic(g, 0.8, 150);
  sfx.shimmer();
}

// Controllers: the gun sits in the grip, tipped down along the controller body (aiming still uses
// the pointer ray). Hands: it follows the pointer pose (see anchor).
function holdGun(g) {
  const parent = anchor(g);
  if (gun.group.parent === parent) return;
  parent.add(gun.group);
  gun.group.position.set(0, 0, 0);
  gun.group.rotation.set(parent === g.grip ? -1.4 : 0, 0, 0);
}

function returnGun() {
  for (const g of grabbers) g.aiming = false;
  gunHolder = null;
  closet.gunMount.add(gun.group);
  gun.group.position.set(0, 0, 0);
  gun.group.rotation.set(0, 0, 0);
  closet.adopt(gun.group);
}

// Teleporting moves the world (which hangs off the door root), not you, so your real room
// stays where it physically is.
function teleportTo(local) {
  const off = _a.set(local.x, 0, local.z).applyQuaternion(door.root.quaternion);
  door.root.position.set(head.x - off.x, -heightAt(local.x, local.z), head.z - off.z);
  door.root.updateMatrixWorld(true);
  state.lastSide = headSide(); // don't count the jump as walking through the door
  teleport.startBlink();
  sfx.whoosh();
}

// no landing in or right next to the door
const canLand = (p) => !(Math.abs(p.x) < 0.8 && Math.abs(p.z) < 0.9);

// angle of a world point around the hinge, in the door's frame (0 = closed, + = swung into the world)
function pointAngle(p) {
  const l = door.root.worldToLocal(_b.copy(p));
  return Math.atan2(-l.z, l.x + DOOR_W / 2); // the hinge is at x = -DOOR_W / 2
}

// which side of the door your head is on (+1 = your room's side); leaves the local position in headLocal
function headSide() {
  door.root.worldToLocal(headLocal.copy(head));
  return headLocal.z >= 0 ? 1 : -1;
}

function placeDoor() {
  const xrCam = renderer.xr.getCamera();
  const head = xrCam.getWorldPosition(new THREE.Vector3());
  const fwd = xrCam.getWorldDirection(new THREE.Vector3()).setY(0);
  if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
  fwd.normalize();
  door.root.position.set(head.x + fwd.x * 1.3, 0, head.z + fwd.z * 1.3);
  door.root.rotation.y = Math.atan2(-fwd.x, -fwd.z); // local +Z faces the user
  door.root.updateMatrixWorld(true);
  door.root.visible = true;
  state.phase = 'buried';
}

function reset() {
  door.root.position.set(0, 0, 0);
  door.root.visible = false; // until placeDoor puts it in front of you
  Object.assign(state, initialState());
  returnGun();
  teleport.hide();
  dust.clear();
  motes.clear();
  sfx.rumble = 0;
  // the rest (lift, angle, stencil roles, slot, ambience, closet) follows from state every frame
}

// --- per-frame ------------------------------------------------------------------
const timer = new THREE.Timer();
const head = new THREE.Vector3();
const headLocal = new THREE.Vector3();
const portalNormal = new THREE.Vector3();
const tmpV = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();
const dustColor = new THREE.Color(0xffd48a);
const moteColors = [0x7cf0ff, 0xff8fe0, 0xb6ff9a].map((c) => new THREE.Color(c));
let hintsLive = false; // tutorial.update runs until one call after it has finished (which hides it)

function frame(time) {
  timer.update(time);
  const dt = Math.min(Math.max(timer.getDelta(), 1e-4), 0.05); // never 0: speeds divide by it
  const t = timer.getElapsed();
  const xr = renderer.xr.isPresenting;

  if (xr && state.phase === 'placing' && ++state.frames > 10) placeDoor();

  renderer.xr.getCamera().getWorldPosition(head);

  // --- pulling the handle up
  const handGrab = grabbers.find((g) => g.holding === 'handle');
  if (state.phase === 'buried') {
    if (handGrab) {
      const target = THREE.MathUtils.clamp(grabPoint(handGrab, _a).y - handGrab.grabOffset, 0, TOTAL_H);
      const prev = state.lift;
      state.lift += (target - state.lift) * Math.min(1, dt * 10);
      const speed = Math.abs(state.lift - prev) / dt;
      haptic(handGrab, 0.15 + speed * 0.6, 30);
      sfx.rumble = Math.min(0.8, speed * 1.5);
      if (state.lift > 0.8) {
        state.phase = 'rising';
        handGrab.holding = null;
        haptic(handGrab, 1, 300);
      }
    } else {
      state.lift = Math.max(0, state.lift - dt * 0.8);
      sfx.rumble = state.lift > 0 ? 0.2 : 0;
    }
  } else if (state.phase === 'rising') {
    const speed = 0.25 + 0.9 * (TOTAL_H - state.lift);
    state.lift = Math.min(TOTAL_H, state.lift + speed * dt);
    sfx.rumble = 0.9;
    for (const g of grabbers) haptic(g, 0.25, 30);
    if (state.lift >= TOTAL_H) {
      state.phase = 'risen';
      sfx.rumble = 0;
      sfx.thud();
      sfx.shimmer();
      for (const g of grabbers) haptic(g, 0.8, 120);
    }
  }

  // dust while the door is moving out of the floor
  if (state.phase === 'rising' || (state.phase === 'buried' && handGrab && state.lift > 0.02)) {
    for (let i = 0; i < 6; i++) {
      tmpV.set((Math.random() - 0.5) * (DOOR_W + 2 * POST), 0.01, (Math.random() - 0.5) * DEPTH);
      door.root.localToWorld(tmpV);
      tmpV2.set((Math.random() - 0.5) * 0.6, 0.4 + Math.random() * 0.8, (Math.random() - 0.5) * 0.6);
      dust.spawn(tmpV, tmpV2, dustColor, 0.6 + Math.random() * 0.8);
    }
  }
  const shake = state.phase === 'rising' ? 0.004 : 0;
  door.setLift(state.lift);
  door.riser.position.x = (Math.random() - 0.5) * shake;
  door.riser.position.z = (Math.random() - 0.5) * shake;

  // floor seam fades out once the door is up
  const risen = state.phase === 'risen';
  const seamPulse = 0.45 + 0.35 * Math.sin(t * 2.5);
  door.seamMat.opacity = risen ? Math.max(0, door.seamMat.opacity - dt) : seamPulse;
  door.hole.material.opacity = risen ? Math.max(0, door.hole.material.opacity - dt * 0.5) : 0.9;
  door.slot.visible = door.hole.material.opacity > 0.01;
  door.glowMat.opacity = risen ? (0.6 + 0.25 * Math.sin(t * 1.7)) * (1 - Math.min(1, state.angle * 4)) : state.lift / TOTAL_H * 0.4;

  // --- swinging the door
  const doorGrab = grabbers.find((g) => g.holding === 'door');
  const prevAngle = state.angle;
  if (risen && doorGrab) {
    const target = THREE.MathUtils.clamp(pointAngle(grabPoint(doorGrab, _a)) + doorGrab.grabOffset, 0, MAX_ANGLE);
    state.angle += (target - state.angle) * Math.min(1, dt * 14);
    state.angleVel = (state.angle - prevAngle) / dt;
  } else if (risen) {
    state.angleVel *= Math.max(0, 1 - dt * 2.5);
    state.angle += state.angleVel * dt;
    if (state.angle > MAX_ANGLE) { state.angle = MAX_ANGLE; state.angleVel *= -0.2; }
  }
  if (state.angle < 0.03 && prevAngle >= 0.03) {
    sfx.clunk();
    if (state.inside) {
      // Shut yourself in and the doorway becomes a closet (with a gun in it). Once you've taken
      // the gun, shutting it again brings your room back.
      state.closet = !gunHolder;
      closet.group.scale.z = -state.lastSide;
    }
  }
  if (state.angle <= 0.03 && !doorGrab) {
    // latch shut
    state.angle = Math.max(0, state.angle - dt);
    state.angleVel = 0;
  }
  door.setAngle(state.angle);
  sfx.creak = Math.abs(state.angleVel);
  if (doorGrab && Math.abs(state.angleVel) > 0.3) haptic(doorGrab, Math.abs(state.angleVel) * 0.15, 20);

  // --- portal
  const open = risen && state.angle > 0.03;
  door.root.updateWorldMatrix(true, false); // just the root: anything below updates itself when asked
  const side = headSide();
  const inFrame = risen && state.angle > 0.35 && Math.abs(headLocal.x) < DOOR_W / 2 + 0.1 && headLocal.y < DOOR_H + 0.3;
  if (side !== state.lastSide && inFrame) {
    state.inside = !state.inside;
    sfx.shimmer();
    sfx.burst(2200, 'bandpass', 0.15, 0.8, 0.7);
  }
  state.lastSide = side;

  // In line with the doorway, use the box mask so each eye stays correct while passing through.
  // It always extends away from the side your head is on, so it works from either face of the
  // door, whether you got there by walking through or around.
  const inLine = Math.abs(headLocal.x) < DOOR_W / 2 && headLocal.y > 0 && headLocal.y < DOOR_H;
  door.mask.visible = open && !inLine;
  door.maskBox.visible = open && inLine;
  door.maskBox.scale.z = side;
  world.setInside(state.inside);
  world.group.visible = state.inside || open;
  closet.setInside(state.inside);
  closet.group.visible = state.closet;
  door.floorClip.constant = -door.root.position.y;

  if (!state.inside) {
    // keep only the world on the far side of the doorway from wherever you're standing
    portalNormal.set(0, 0, 1).transformDirection(door.root.matrixWorld);
    world.clipPlane.normal.copy(portalNormal).multiplyScalar(-side);
    world.clipPlane.constant = side * portalNormal.dot(door.root.position);
  }

  // things from the other world drifting out into your room
  if (!state.inside && state.angle > 0.25 && Math.random() < state.angle * dt * 6) {
    tmpV.set((Math.random() - 0.5) * DOOR_W * 0.8, 0.3 + Math.random() * 1.6, -0.05);
    door.riser.localToWorld(tmpV);
    tmpV2.set((Math.random() - 0.5) * 0.1, 0.03 + Math.random() * 0.04, 0.12 + Math.random() * 0.15)
      .applyQuaternion(door.root.quaternion);
    motes.spawn(tmpV, tmpV2, moteColors[Math.floor(Math.random() * 3)], 7 + Math.random() * 5);
  }

  // controller / hand models only when the room is hidden (in passthrough you see your real hands)
  const immersed = state.inside || state.closet || vrMode;
  for (const g of grabbers) {
    g.model.visible = g.handModel.visible = immersed;
  }

  if (gunHolder) holdGun(gunHolder); // input can switch between hands and controllers mid-session

  grid.visible = vrMode && !state.inside;

  // teleport aiming
  const aimer = grabbers.find((g) => g.aiming);
  if (aimer && state.inside) {
    aimer.controller.getWorldPosition(_a);
    aimer.controller.getWorldDirection(_b).negate(); // the pointer ray is -Z
    teleport.aim(_a, _b, door.root, canLand);
  } else if (aimer) {
    aimer.aiming = false;
    teleport.hide();
  }
  gun.glowMat.opacity = aimer ? 1 : 0.55 + 0.2 * Math.sin(t * 3);
  teleport.update(dt, t, head);

  if (hintsLive) {
    tutorial.update({
      grabbers, anchor, head, t, haptic,
      phase: state.phase,
      angle: state.angle,
      handlePos: door.handleWorld(tmpV),
      knobPos: door.knobWorld(1, tmpV2),
    });
    hintsLive = tutorial.step !== 'off';
  }

  sfx.ambient = state.inside ? 1 : risen ? 0.08 + Math.min(1, state.angle) * 0.5 : 0;
  sfx.update();

  if (world.group.visible) world.update(t, dt);
  dust.update(dt, t);
  motes.update(dt, t);

  renderer.render(scene, camera);
}
renderer.setAnimationLoop(frame);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// --- entering XR ----------------------------------------------------------------
const button = document.getElementById('enter');
const status = document.getElementById('status');
const tutorialBox = document.getElementById('tutorial');
try { tutorialBox.checked = localStorage.getItem('tutorial') === '1'; } catch {}
tutorialBox.addEventListener('change', () => {
  try { localStorage.setItem('tutorial', tutorialBox.checked ? '1' : '0'); } catch {}
});

async function setupButton() {
  if (!navigator.xr) {
    status.textContent = 'WebXR isn\'t available here. Open this page in the Quest browser.';
    return;
  }
  const ar = await navigator.xr.isSessionSupported('immersive-ar');
  const vr = !ar && (await navigator.xr.isSessionSupported('immersive-vr'));
  if (!ar && !vr) {
    status.textContent = 'This browser can\'t start an immersive session.';
    return;
  }
  const mode = ar ? 'immersive-ar' : 'immersive-vr';
  button.textContent = ar ? 'Enter' : 'Enter (VR, no passthrough)';
  button.disabled = false;
  button.onclick = async () => {
    status.textContent = '';
    let session;
    try {
      sfx.init();
      sfx.resume();
      session = await navigator.xr.requestSession(mode, {
        requiredFeatures: ['local-floor'],
        optionalFeatures: ['hand-tracking'],
      });
    } catch (e) {
      status.textContent = `Couldn't start: ${e.message}`;
      return;
    }
    vrMode = !ar;
    reset();
    tutorial.start(tutorialBox.checked);
    hintsLive = true;
    await renderer.xr.setSession(session);
    document.body.classList.add('presenting');
    session.addEventListener('end', () => {
      document.body.classList.remove('presenting');
      reset();
    });
  };
}
setupButton();
