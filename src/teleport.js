import * as THREE from 'three';
import { heightAt } from './world.js';
import { RENDER } from './stencil.js';

const STEPS = 100;
const STEP_DT = 0.016;
const SPEED = 8;
const GRAVITY = 9.8;
const MAX_RANGE = 55;

// Parabolic teleport arc, landing marker, and a short blink when you jump.
export function createTeleport() {
  const group = new THREE.Group();

  const dotMat = new THREE.MeshBasicMaterial({ color: 0x8ff3ff, transparent: true, opacity: 0.9, fog: false, depthWrite: false });
  const dots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.014, 8, 6), dotMat, STEPS);
  dots.frustumCulled = false;
  dots.renderOrder = RENDER.TELEPORT;

  const marker = new THREE.Group();
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x8ff3ff, transparent: true, opacity: 0.9, fog: false, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.24, 0.31, 48), ringMat);
  ring.rotation.x = -Math.PI / 2;
  const disc = new THREE.Mesh(
    new THREE.CircleGeometry(0.22, 48),
    new THREE.MeshBasicMaterial({ color: 0x8ff3ff, transparent: true, opacity: 0.18, fog: false, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true }),
  );
  disc.rotation.x = -Math.PI / 2;
  const pillar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.24, 0.24, 1.2, 32, 1, true),
    new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, blending: THREE.AdditiveBlending,
      uniforms: { uColor: { value: new THREE.Color(0x8ff3ff) } },
      vertexShader: 'varying float vY; void main() { vY = position.y / 1.2 + 0.5; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform vec3 uColor; varying float vY; void main() { gl_FragColor = vec4(uColor * pow(1.0 - vY, 2.0) * 0.6, 1.0); }',
    }),
  );
  pillar.position.y = 0.6;
  marker.add(ring, disc, pillar);
  marker.traverse((o) => { o.renderOrder = RENDER.TELEPORT; });

  group.add(dots, marker);
  group.visible = false;

  const blink = new THREE.Mesh(
    new THREE.SphereGeometry(0.4, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0x140a20, transparent: true, opacity: 0, side: THREE.BackSide, depthTest: false, depthWrite: false, fog: false }),
  );
  blink.renderOrder = RENDER.BLINK;
  blink.visible = false;

  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const v = new THREE.Vector3();
  const prev = new THREE.Vector3();
  const w = new THREE.Vector3();
  const invQ = new THREE.Quaternion();
  const target = new THREE.Vector3();
  let valid = false;
  let blinkT = 1;

  return {
    group,
    blink,
    target,
    get valid() { return valid; },

    // origin/direction in world space; root is the door root that the world hangs from.
    // canLand(localPoint) lets the caller veto spots (e.g. inside the door).
    aim(origin, direction, root, canLand) {
      group.visible = true;
      root.updateWorldMatrix(true, false);
      p.copy(origin).applyMatrix4(m.copy(root.matrixWorld).invert());
      invQ.copy(root.quaternion).invert();
      v.copy(direction).applyQuaternion(invQ).normalize().multiplyScalar(SPEED);
      valid = false;
      let n = 0;
      let prevGround = heightAt(p.x, p.z);
      for (; n < STEPS; n++) {
        prev.copy(p);
        p.addScaledVector(v, STEP_DT);
        v.y -= GRAVITY * STEP_DT;
        const ground = heightAt(p.x, p.z);
        if (p.y <= ground) {
          const a = (prev.y - prevGround) / (prev.y - p.y + ground - prevGround + 1e-6);
          target.lerpVectors(prev, p, Math.min(1, Math.max(0, a)));
          target.y = heightAt(target.x, target.z);
          valid = Math.hypot(target.x, target.z) < MAX_RANGE && canLand(target);
          break;
        }
        prevGround = ground;
        m.makeTranslation(w.copy(prev).applyMatrix4(root.matrixWorld));
        dots.setMatrixAt(n, m);
      }
      dots.count = n;
      dots.instanceMatrix.needsUpdate = true;
      dotMat.color.set(valid ? 0x8ff3ff : 0xff6a7a);
      dotMat.opacity = valid ? 0.9 : 0.4;
      marker.visible = valid;
      if (valid) {
        marker.position.copy(target).applyMatrix4(root.matrixWorld);
        marker.position.y += 0.08; // the terrain mesh is coarser than heightAt; stay above it
      }
    },

    hide() { group.visible = false; valid = false; },

    startBlink() { blinkT = 0; },

    update(dt, t, headPos) {
      ring.scale.setScalar(1 + Math.sin(t * 6) * 0.06);
      blinkT = Math.min(1, blinkT + dt / 0.25);
      blink.visible = blinkT < 1;
      blink.position.copy(headPos);
      blink.material.opacity = (1 - blinkT) * 0.95; // the jump happens at full dark
    },
  };
}
