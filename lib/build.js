// A tiny procedural geometry builder. Everything in these worlds is made of
// code, so this is the chisel: push primitives, get one merged BufferGeometry
// with flat normals plus two free per-vertex channels (tint, glow).

import * as THREE from 'three';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const _u = new THREE.Vector3(), _v = new THREE.Vector3(), _n = new THREE.Vector3(), _e1 = new THREE.Vector3(), _e2 = new THREE.Vector3();

export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function basis(axis, u, v) {
  if (Math.abs(axis.y) < 0.99) u.set(0, 1, 0).cross(axis).normalize();
  else u.set(1, 0, 0).cross(axis).normalize();
  v.crossVectors(axis, u).normalize();
}

export class Builder {
  constructor() { this.pos = []; this.nor = []; this.tint = []; this.glow = []; }

  tri(a, b, c, tint = 0.5, glow = 0) {
    _e1.subVectors(b, a); _e2.subVectors(c, a); _n.crossVectors(_e1, _e2);
    const l = _n.length();
    if (l < 1e-12) return;
    _n.multiplyScalar(1 / l);
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < 3; i++) { this.nor.push(_n.x, _n.y, _n.z); this.tint.push(tint); this.glow.push(glow); }
  }

  quad(a, b, c, d, tint, glow) { this.tri(a, b, c, tint, glow); this.tri(a, c, d, tint, glow); }

  // A tapered prism from `base` along unit `axis`.
  frustum(base, axis, length, r0, r1, sides = 6, tint = 0.5, glow = 0, twist = 0, caps = true) {
    const u = new THREE.Vector3(), v = new THREE.Vector3();
    basis(axis, u, v);
    const top = new THREE.Vector3().copy(base).addScaledVector(axis, length);
    const p0 = [], p1 = [];
    for (let i = 0; i < sides; i++) {
      const th = (i / sides) * Math.PI * 2 + twist;
      const cs = Math.cos(th), sn = Math.sin(th);
      p0.push(new THREE.Vector3().copy(base).addScaledVector(u, cs * r0).addScaledVector(v, sn * r0));
      p1.push(new THREE.Vector3().copy(top).addScaledVector(u, cs * r1).addScaledVector(v, sn * r1));
    }
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      this.quad(p0[i], p0[j], p1[j], p1[i], tint, glow);
      if (caps) {
        if (r1 > 1e-6) this.tri(top, p1[i], p1[j], tint, glow);
        if (r0 > 1e-6) this.tri(base, p0[j], p0[i], tint, glow);
      }
    }
    return top;
  }

  // Box from a centre and three half-extent vectors.
  box(c, hx, hy, hz, tint = 0.5, glow = 0) {
    const p = [];
    for (let i = 0; i < 8; i++) {
      p.push(new THREE.Vector3().copy(c)
        .addScaledVector(hx, i & 1 ? 1 : -1)
        .addScaledVector(hy, i & 2 ? 1 : -1)
        .addScaledVector(hz, i & 4 ? 1 : -1));
    }
    const f = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    for (const q of f) this.quad(p[q[0]], p[q[1]], p[q[2]], p[q[3]], tint, glow);
  }

  // Faceted torus around `normal`. arc < 1 leaves it open.
  torus(center, normal, R, r, segR = 24, segT = 6, tint = 0.5, glow = 0, arc = 1, phase = 0) {
    const u = new THREE.Vector3(), v = new THREE.Vector3();
    basis(normal, u, v);
    const pt = (i, j, out) => {
      const th = phase + (i / segR) * Math.PI * 2 * arc, ph = (j / segT) * Math.PI * 2;
      const rr = R + Math.cos(ph) * r;
      return out.copy(center).addScaledVector(u, Math.cos(th) * rr).addScaledVector(v, Math.sin(th) * rr).addScaledVector(normal, Math.sin(ph) * r);
    };
    for (let i = 0; i < segR; i++) for (let j = 0; j < segT; j++) {
      pt(i, j, _a); pt(i + 1, j, _b); pt(i + 1, j + 1, _c); pt(i, j + 1, _d);
      this.quad(_a.clone(), _b.clone(), _c.clone(), _d.clone(), tint, glow);
    }
  }

  // A chain of prisms following a list of points: vertebrae, limbs, cables.
  chain(points, radiusAt, sides = 6, opts = {}) {
    const { gap = 0.25, joint = 0.55, tint = 0.5, tintJitter = 0.15, rand = Math.random, twist = 0 } = opts;
    const axis = new THREE.Vector3();
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1];
      axis.subVectors(b, a);
      const len = axis.length();
      if (len < 1e-6) continue;
      axis.multiplyScalar(1 / len);
      const t0 = i / (points.length - 1), t1 = (i + 1) / (points.length - 1);
      const r0 = radiusAt(t0), r1 = radiusAt(t1);
      const tn = tint + (rand() - 0.5) * tintJitter;
      const plate = len * (1 - gap);
      this.frustum(a, axis, plate, r0, r0 + (r1 - r0) * (1 - gap), sides, tn, 0, twist * i);
      if (gap > 0) {
        const j = new THREE.Vector3().copy(a).addScaledVector(axis, plate);
        this.frustum(j, axis, len - plate, r1 * joint, r1 * joint, sides, tint * 0.6, 0, twist * i, false);
      }
    }
  }

  get triangles() { return this.pos.length / 9; }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(this.tint, 1));
    g.setAttribute('aGlow', new THREE.Float32BufferAttribute(this.glow, 1));
    g.computeBoundingSphere();
    return g;
  }
}

// Smooth curve through control points, as an array of n+1 Vector3.
export function curve(controls, n) {
  return new THREE.CatmullRomCurve3(controls, false, 'catmullrom', 0.5).getPoints(n);
}
