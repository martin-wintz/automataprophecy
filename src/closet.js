import * as THREE from 'three';
import { DOOR_W, DOOR_H, woodTexture } from './door.js';
import { spriteTexture } from './particles.js';

const DEPTH = 0.75;

// Teleport gun: brass body, wooden grip, glowing orb. Barrel points along -Z.
export function createGun() {
  const gun = new THREE.Group();
  const brass = new THREE.MeshStandardMaterial({ color: 0xd4a94c, metalness: 0.85, roughness: 0.3, fog: false });
  const wood = new THREE.MeshStandardMaterial({ color: 0x6a3f24, roughness: 0.8, fog: false });
  const orbMat = new THREE.MeshBasicMaterial({ color: 0x8ff3ff, fog: false });
  const glowMat = new THREE.SpriteMaterial({
    map: spriteTexture(), color: 0x7ce8ff, transparent: true, opacity: 0.7, depthWrite: false, fog: false,
  });

  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.02, 0.16, 16), brass);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.03, -0.07);
  const muzzle = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.006, 8, 20), brass);
  muzzle.position.set(0, 0.03, -0.15);
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.035, 20, 14), brass);
  body.scale.set(1, 0.9, 1.3);
  body.position.set(0, 0.03, 0.02);
  const orb = new THREE.Mesh(new THREE.SphereGeometry(0.022, 16, 12), orbMat);
  orb.position.set(0, 0.068, 0.0);
  const glow = new THREE.Sprite(glowMat);
  glow.scale.setScalar(0.12);
  glow.position.copy(orb.position);
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.019, 0.1, 12), wood);
  grip.position.set(0, -0.025, 0.04);
  grip.rotation.x = -0.35;
  const fins = [];
  for (const s of [-1, 1]) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.03, 0.06), brass);
    fin.position.set(s * 0.03, 0.03, -0.02);
    fins.push(fin);
  }
  gun.add(barrel, muzzle, body, orb, glow, grip, ...fins);
  return { group: gun, orbMat, glowMat, materials: [brass, wood, orbMat, glowMat] };
}

// A small closet that replaces your room in the doorway. Built extending toward +Z from the
// doorway; flip group.scale.z to put it on the other side. Uses the "room" stencil role:
// drawn wherever the world isn't.
export function createCloset() {
  const group = new THREE.Group();
  const materials = [];
  const reg = (m) => {
    m.fog = false;
    m.stencilWrite = true;
    m.stencilRef = 1;
    m.stencilFail = m.stencilZFail = m.stencilZPass = THREE.KeepStencilOp;
    materials.push(m);
    return m;
  };

  const tex = woodTexture();
  tex.repeat.set(2, 1);
  const wallMat = reg(new THREE.MeshLambertMaterial({ map: tex, color: 0xb08a6a, emissive: 0x3a2412, side: THREE.BackSide }));
  const shelfMat = reg(new THREE.MeshLambertMaterial({ map: tex, color: 0x8a6448, emissive: 0x2a1a0c }));
  const brassMat = reg(new THREE.MeshStandardMaterial({ color: 0xd4a94c, metalness: 0.8, roughness: 0.35 }));

  // walls, floor, ceiling: inside faces of a box with the doorway face removed. It's a bit wider
  // and taller than the doorway so its walls tuck behind the frame instead of lining up with the
  // stencil edge and the posts' inner faces (which z-fought and flickered).
  const geo = new THREE.BoxGeometry(DOOR_W + 0.08, DOOR_H + 0.06, DEPTH);
  const front = geo.groups[5]; // -Z face sits in the doorway
  const idx = geo.index.array;
  geo.setIndex([...idx.slice(0, front.start), ...idx.slice(front.start + front.count)]);
  geo.clearGroups();
  geo.translate(0, (DOOR_H + 0.06) / 2 - 0.01, DEPTH / 2);
  group.add(new THREE.Mesh(geo, wallMat));

  // shelf with a couple of boxes
  const shelf = new THREE.Mesh(new THREE.BoxGeometry(DOOR_W + 0.08, 0.025, 0.4), shelfMat);
  shelf.position.set(0, 1.62, DEPTH - 0.2);
  group.add(shelf);
  const boxMat = reg(new THREE.MeshLambertMaterial({ color: 0x5a6f8a }));
  const hatBox = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.16, 24), boxMat);
  hatBox.position.set(-0.22, 1.71, DEPTH - 0.2);
  const crate = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.22), reg(new THREE.MeshLambertMaterial({ color: 0x9a7a52 })));
  crate.position.set(0.22, 1.7, DEPTH - 0.22);
  crate.rotation.y = 0.3;
  group.add(hatBox, crate);

  // dusty floor boxes
  const floorCrate = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), reg(new THREE.MeshLambertMaterial({ color: 0x7d5f3e })));
  floorCrate.position.set(0.22, 0.15, DEPTH - 0.2);
  floorCrate.rotation.y = -0.2;
  group.add(floorCrate);

  // bare bulb
  const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.25, 6), reg(new THREE.MeshBasicMaterial({ color: 0x111111 })));
  cord.position.set(0, DOOR_H - 0.125, DEPTH / 2);
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), reg(new THREE.MeshBasicMaterial({ color: 0xfff1c4 })));
  bulb.position.set(0, DOOR_H - 0.27, DEPTH / 2);
  group.add(cord, bulb);

  // two pegs on the back wall that hold the gun
  const pegY = 1.18;
  for (const x of [-0.08, 0.08]) {
    const peg = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.5, 8), brassMat);
    peg.rotation.x = Math.PI / 2;
    peg.position.set(x, pegY - 0.045, DEPTH - 0.25);
    group.add(peg);
  }
  // where the gun rests (local); it sits across the pegs, barrel pointing sideways
  const gunMount = new THREE.Object3D();
  gunMount.position.set(0, pegY, 0.3);
  gunMount.rotation.y = Math.PI / 2;
  group.add(gunMount);

  group.traverse((o) => { o.renderOrder = 2; });
  group.visible = false;

  return {
    group,
    gunMount,
    materials,
    // inside=true: you're in the world, the closet shows only through the doorway
    setInside(inside) {
      for (const m of materials) m.stencilFunc = inside ? THREE.EqualStencilFunc : THREE.NotEqualStencilFunc;
    },
    addMaterials(ms) {
      for (const m of ms) if (!materials.includes(m)) reg(m);
    },
    removeMaterials(ms) {
      for (const m of ms) {
        const i = materials.indexOf(m);
        if (i >= 0) materials.splice(i, 1);
        m.stencilWrite = false;
      }
    },
  };
}
