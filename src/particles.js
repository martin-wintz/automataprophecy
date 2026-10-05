import * as THREE from 'three';

let cachedSprite;
export function spriteTexture() {
  if (cachedSprite) return cachedSprite;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.7)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  cachedSprite = new THREE.CanvasTexture(c);
  return cachedSprite;
}

// Fixed-size particle pool. Particles fade via vertex alpha; fading color to black instead would
// leave opaque black specks over passthrough.
export class Particles {
  constructor({ count, size, gravity = 0, drag = 0, wander = 0 }) {
    this.count = count;
    this.gravity = gravity;
    this.drag = drag;
    this.wander = wander;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.col = new Float32Array(count * 4);
    this.base = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    this.maxLife = new Float32Array(count).fill(1);
    this.next = 0;
    this.alive = 0;
    this.settled = true; // nothing alive and every alpha already zeroed: update() can skip
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4));
    this.points = new THREE.Points(geo, new THREE.PointsMaterial({
      size, map: spriteTexture(), vertexColors: true, transparent: true, depthWrite: false,
      fog: false,
    }));
    this.points.frustumCulled = false;
  }

  spawn(p, v, color, life) {
    const i = this.next;
    const k = i * 3;
    this.next = (this.next + 1) % this.count;
    this.pos[k] = p.x; this.pos[k + 1] = p.y; this.pos[k + 2] = p.z;
    this.vel[k] = v.x; this.vel[k + 1] = v.y; this.vel[k + 2] = v.z;
    this.base[k] = color.r; this.base[k + 1] = color.g; this.base[k + 2] = color.b;
    if (this.life[i] <= 0) this.alive++;
    this.life[i] = this.maxLife[i] = life;
    this.settled = false;
  }

  clear() {
    this.life.fill(0);
    for (let i = 0; i < this.count; i++) this.col[i * 4 + 3] = 0;
    this.points.geometry.attributes.color.needsUpdate = true;
    this.alive = 0;
    this.settled = true;
  }

  update(dt, t) {
    if (this.settled) return;
    // with nothing alive at the start, this pass zeroes the last alphas and then we can rest
    this.settled = this.alive === 0;
    const { pos, vel, col, base, life, maxLife } = this;
    for (let i = 0; i < this.count; i++) {
      const k = i * 3;
      const c = i * 4;
      if (life[i] <= 0) { col[c + 3] = 0; continue; }
      life[i] -= dt;
      if (life[i] <= 0) this.alive--;
      const damp = Math.max(0, 1 - this.drag * dt);
      vel[k] = vel[k] * damp + Math.sin(t * 1.7 + i) * this.wander * dt;
      vel[k + 1] = vel[k + 1] * damp - this.gravity * dt;
      vel[k + 2] = vel[k + 2] * damp + Math.cos(t * 1.3 + i * 0.7) * this.wander * dt;
      pos[k] += vel[k] * dt;
      pos[k + 1] += vel[k + 1] * dt;
      pos[k + 2] += vel[k + 2] * dt;
      const a = life[i] / maxLife[i];
      const fade = Math.min(1, a * 3) * Math.min(1, (1 - a) * 8);
      col[c] = base[k];
      col[c + 1] = base[k + 1];
      col[c + 2] = base[k + 2];
      col[c + 3] = fade;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.color.needsUpdate = true;
  }
}
