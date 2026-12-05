// The painted world. PLACEHOLDER.
import * as THREE from 'three';
import { paintMaterial, PALE } from './style.js';
import { EXTENT } from './path.js';

export function buildForest(world) {
  world.scene.background = PALE.clone();
  const g = new THREE.PlaneGeometry(EXTENT.xMax - EXTENT.xMin, EXTENT.zMax - EXTENT.zMin).rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(g, paintMaterial({ tone: 0.45 }));
  ground.position.set((EXTENT.xMax + EXTENT.xMin) / 2, 0, (EXTENT.zMax + EXTENT.zMin) / 2);
  ground.name = 'ground';
  world.scene.add(ground);
  world.shots['forest-seat'] = { ride: true, look: [0, 0], time: 30 };
}
