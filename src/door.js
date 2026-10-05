import * as THREE from 'three';
import { STENCIL_REF, RENDER } from './stencil.js';

export const DOOR_W = 0.9;
export const DOOR_H = 2.05;
export const POST = 0.09;
export const DEPTH = 0.16;
export const TOTAL_H = DOOR_H + POST;
export const MAX_ANGLE = 1.95;
const MASK_DEPTH = 0.4;
export const BRASS = { color: 0xd4a94c, metalness: 0.85, roughness: 0.3 };

// Box with one face removed (face = BoxGeometry group: +X, -X, +Y, -Y, +Z, -Z)
export function openBox(w, h, d, omitFace) {
  const geo = new THREE.BoxGeometry(w, h, d);
  const { start, count } = geo.groups[omitFace];
  const idx = Array.from(geo.index.array);
  idx.splice(start, count);
  geo.setIndex(idx);
  geo.clearGroups();
  return geo;
}

export function woodTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#5b3a24';
  g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < 260; i++) {
    const x = Math.random() * c.width;
    const w = 0.5 + Math.random() * 2.5;
    const dark = Math.random() < 0.6;
    g.strokeStyle = dark ? `rgba(30,15,8,${0.15 + Math.random() * 0.3})` : `rgba(140,95,60,${0.1 + Math.random() * 0.2})`;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(x, 0);
    for (let y = 0; y <= c.height; y += 32) g.lineTo(x + Math.sin(y * 0.02 + x) * 3, y);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

// The whole door assembly. Local +Z faces the user's side; the other world is on -Z.
export function createDoor() {
  const root = new THREE.Group();
  const riser = new THREE.Group();
  root.add(riser);

  // Hides anything below the real floor while the door is still buried.
  const floorClip = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const common = { fog: false, clippingPlanes: [floorClip] };

  const wood = woodTexture();
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x3b2a20, roughness: 0.85, map: wood, ...common });
  const panelMat = new THREE.MeshStandardMaterial({ color: 0xc9a07a, roughness: 0.7, map: wood, ...common });
  const insetMat = new THREE.MeshStandardMaterial({ color: 0x9a7050, roughness: 0.75, map: wood, ...common });
  const brassMat = new THREE.MeshStandardMaterial({ ...BRASS, ...common });
  const glowMat = new THREE.MeshBasicMaterial({
    color: 0x9fe8ff, transparent: true, opacity: 0, depthWrite: false, ...common,
  });

  const box = (w, h, d, mat) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);

  // Frame
  for (const s of [-1, 1]) {
    const post = box(POST, TOTAL_H, DEPTH, frameMat);
    post.position.set(s * (DOOR_W / 2 + POST / 2), TOTAL_H / 2, 0);
    riser.add(post);
  }
  const beam = box(DOOR_W + 2 * POST + 0.06, POST, DEPTH + 0.03, frameMat);
  beam.position.set(0, DOOR_H + POST / 2, 0);
  riser.add(beam);
  const keystone = box(0.14, 0.16, DEPTH + 0.05, brassMat);
  keystone.position.set(0, DOOR_H + POST / 2, 0);
  riser.add(keystone);

  // Light leaking through the cracks around the closed door
  const glowL = box(0.014, DOOR_H, 0.06, glowMat);
  glowL.position.set(-DOOR_W / 2 + 0.004, DOOR_H / 2, 0);
  const glowR = glowL.clone();
  glowR.position.x = DOOR_W / 2 - 0.004;
  const glowT = box(DOOR_W, 0.014, 0.06, glowMat);
  glowT.position.set(0, DOOR_H - 0.004, 0);
  riser.add(glowL, glowR, glowT);

  // Handle on top of the beam: the thing you pull out of the floor
  const handle = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.014, 12, 40), brassMat);
  ring.position.y = 0.085;
  const mount = box(0.06, 0.03, 0.05, brassMat);
  mount.position.y = 0.012;
  handle.add(ring, mount);
  handle.position.set(0, TOTAL_H, 0);
  riser.add(handle);

  // Door panel hinged on the left (user's view)
  const pivot = new THREE.Group();
  pivot.position.set(-DOOR_W / 2, 0, 0);
  riser.add(pivot);
  const panel = new THREE.Group();
  panel.position.x = DOOR_W / 2;
  pivot.add(panel);
  const slab = box(DOOR_W - 0.012, DOOR_H - 0.01, 0.05, panelMat);
  slab.position.y = DOOR_H / 2;
  panel.add(slab);
  for (const z of [-1, 1]) {
    for (const [x, y] of [[-0.2, 0.55], [0.2, 0.55], [-0.2, 1.45], [0.2, 1.45]]) {
      const inset = box(0.3, 0.72, 0.012, insetMat);
      inset.position.set(x, y, z * 0.03);
      panel.add(inset);
    }
  }
  const knobs = [];
  for (const z of [-1, 1]) {
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.05, 10), brassMat);
    stem.rotation.x = Math.PI / 2;
    stem.position.set(DOOR_W / 2 - 0.09, 1.0, z * 0.045);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), brassMat);
    knob.position.set(DOOR_W / 2 - 0.09, 1.0, z * 0.08);
    const plate = box(0.05, 0.16, 0.008, brassMat);
    plate.position.set(DOOR_W / 2 - 0.09, 0.97, z * 0.03);
    panel.add(stem, knob, plate);
    knobs.push(knob);
  }

  // Stencil mask: wherever this plane is visible, the other world is drawn.
  const mask = new THREE.Mesh(
    new THREE.PlaneGeometry(DOOR_W, DOOR_H),
    new THREE.MeshBasicMaterial({
      side: THREE.DoubleSide,
      colorWrite: false,
      depthWrite: false,
      stencilWrite: true,
      stencilRef: STENCIL_REF,
      stencilFunc: THREE.AlwaysStencilFunc,
      stencilZPass: THREE.ReplaceStencilOp,
    }),
  );
  mask.position.y = DOOR_H / 2;
  mask.renderOrder = RENDER.MASK;
  mask.visible = false;
  riser.add(mask);

  // Same mask as an open-fronted box extending behind the doorway, seen from inside. Used while
  // your head is in line with the doorway: as an eye pushes through, it ends up inside the box
  // instead of near-clipping a flat plane. Flip scale.z to put it on the other side.
  const boxGeo = openBox(DOOR_W, DOOR_H, MASK_DEPTH, 4); // without the +Z face, which sits in the doorway
  boxGeo.translate(0, DOOR_H / 2, -MASK_DEPTH / 2);
  const maskBoxMat = mask.material.clone();
  maskBoxMat.side = THREE.BackSide;
  const maskBox = new THREE.Mesh(boxGeo, maskBoxMat);
  maskBox.renderOrder = RENDER.MASK;
  maskBox.visible = false;
  riser.add(maskBox);

  // The seam in the floor where the door is buried
  const slot = new THREE.Group();
  const slotW = DOOR_W + 2 * POST + 0.08;
  const slotD = DEPTH + 0.06;
  const hole = new THREE.Mesh(
    new THREE.PlaneGeometry(slotW, slotD),
    new THREE.MeshBasicMaterial({ color: 0x020101, transparent: true, opacity: 0.9, fog: false, depthWrite: false }),
  );
  hole.rotation.x = -Math.PI / 2;
  slot.add(hole);
  const seamMat = new THREE.MeshBasicMaterial({
    color: 0x9fe8ff, transparent: true, opacity: 0.8, depthWrite: false, fog: false,
  });
  for (const [w, d, x, z] of [
    [slotW, 0.012, 0, slotD / 2], [slotW, 0.012, 0, -slotD / 2],
    [0.012, slotD, slotW / 2, 0], [0.012, slotD, -slotW / 2, 0],
  ]) {
    const seam = new THREE.Mesh(new THREE.PlaneGeometry(w, d), seamMat);
    seam.rotation.x = -Math.PI / 2;
    seam.position.set(x, 0.001, z);
    slot.add(seam);
  }
  slot.position.y = 0.002;
  slot.renderOrder = RENDER.FLOOR;
  root.add(slot);

  return {
    root, riser, mask, maskBox, slot, glowMat, seamMat, hole, floorClip,
    setLift(l) { riser.position.y = l - TOTAL_H; },
    setAngle(a) { pivot.rotation.y = a; },
    handleWorld(out) { return ring.getWorldPosition(out); },
    knobWorld(i, out) { return knobs[i].getWorldPosition(out); },
  };
}
