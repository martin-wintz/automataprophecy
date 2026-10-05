import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { spriteTexture } from './particles.js';
import { createStencilRole, RENDER } from './stencil.js';

// --- tiny deterministic noise -------------------------------------------------
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const hash = (x, z) => {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const smooth = (t) => t * t * (3 - 2 * t);
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = smooth(x - ix), fz = smooth(z - iz);
  const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}
function fbm(x, z) {
  let v = 0, amp = 0.5;
  for (let i = 0; i < 4; i++) {
    v += vnoise(x, z) * amp;
    x *= 2.03; z *= 2.03; amp *= 0.5;
  }
  return v;
}
const sstep = (a, b, x) => smooth(Math.min(1, Math.max(0, (x - a) / (b - a))));

const TREE_Z = -24;
const onPath = (x, z) => z < 1.5 && z > TREE_Z + 4 && Math.abs(x - pathX(z)) < 1.3;
function pathX(z) { return Math.sin(z * 0.18) * 1.6 * sstep(0, -6, z); }

export function heightAt(x, z) {
  const r = Math.hypot(x, z);
  const rt = Math.hypot(x, z - TREE_Z);
  let h = (fbm(x * 0.08, z * 0.08) - 0.5) * 2.2 * sstep(3, 14, r);
  h += fbm(x * 0.025 + 10, z * 0.025) * 26 * sstep(32, 75, r); // distant mountains
  h += 1.2 * (1 - sstep(0, 9, rt)); // little hill under the tree
  return h * (r < 3 ? 0 : 1);
}

// --- world ---------------------------------------------------------------------
export function createWorld() {
  const group = new THREE.Group();
  const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  const role = createStencilRole({ beyond: true, clipPlanes: [clipPlane] });
  const updaters = [];
  const sprite = spriteTexture();
  const add = (obj) => group.add(role.adopt(obj));

  // Sky: dusk gradient, stars, aurora
  const skyUniforms = { uTime: { value: 0 } };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(95, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: skyUniforms,
      vertexShader: /* glsl */`
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position.z = gl_Position.w; // pinned to the far plane: never hides terrain beyond its radius
        }`,
      fragmentShader: /* glsl */`
        uniform float uTime;
        varying vec3 vDir;
        float h3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 horizon = vec3(1.0, 0.42, 0.33);
          vec3 mid = vec3(0.36, 0.13, 0.48);
          vec3 zenith = vec3(0.03, 0.03, 0.13);
          vec3 col = mix(horizon, mid, smoothstep(-0.02, 0.22, h));
          col = mix(col, zenith, smoothstep(0.22, 0.75, h));
          col = mix(col, vec3(0.08, 0.04, 0.1), smoothstep(0.0, -0.15, h));
          // sunset glow toward -Z
          float sun = max(dot(d, normalize(vec3(0.3, 0.05, -1.0))), 0.0);
          col += vec3(1.0, 0.5, 0.25) * pow(sun, 12.0) * 0.6 * smoothstep(-0.1, 0.1, h);
          // stars
          vec3 p = d * 180.0;
          vec3 cell = floor(p);
          vec3 jitter = vec3(h3(cell), h3(cell + 17.0), h3(cell + 41.0)) - 0.5;
          float r = h3(cell + 3.0);
          float s = smoothstep(0.12, 0.0, length(fract(p) - 0.5 - jitter * 0.6));
          float tw = 0.6 + 0.4 * sin(uTime * (1.0 + r * 3.0) + r * 50.0);
          col += vec3(0.9, 0.95, 1.0) * s * step(0.93, r) * tw * smoothstep(0.08, 0.4, h);
          // aurora ribbons
          float a = sin(d.x * 5.0 + uTime * 0.15 + sin(d.z * 3.0 + uTime * 0.21) * 1.8) * 0.5 + 0.5;
          float band = smoothstep(0.3, 0.5, h) * (1.0 - smoothstep(0.6, 0.9, h));
          col += mix(vec3(0.1, 1.0, 0.6), vec3(0.6, 0.3, 1.0), d.x * 0.5 + 0.5) * pow(a, 8.0) * band * 0.55;
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
    }),
  );
  add(sky);
  sky.renderOrder = RENDER.SPACE + 1; // after the rest of the world, so depth testing skips covered sky
  updaters.push((t) => { skyUniforms.uTime.value = t; });

  // Ringed planet + moon
  {
    const c = document.createElement('canvas');
    c.width = 4; c.height = 256;
    const g = c.getContext('2d');
    for (let y = 0; y < 256; y++) {
      const v = 0.5 + 0.5 * Math.sin(y * 0.15) * Math.sin(y * 0.031 + 1);
      g.fillStyle = `rgb(${Math.floor(140 + 90 * v)},${Math.floor(90 + 70 * v)},${Math.floor(150 + 60 * (1 - v))})`;
      g.fillRect(0, y, 4, 1);
    }
    const bands = new THREE.CanvasTexture(c);
    bands.colorSpace = THREE.SRGBColorSpace;
    const planet = new THREE.Group();
    planet.add(new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), new THREE.MeshBasicMaterial({ map: bands, fog: false })));

    const rc = document.createElement('canvas');
    rc.width = 256; rc.height = 4;
    const rg = rc.getContext('2d');
    for (let x = 0; x < 256; x++) {
      const a = Math.max(0, Math.sin(x * 0.09) * 0.5 + Math.sin(x * 0.37) * 0.3 + 0.35) * Math.sin((x / 256) * Math.PI);
      rg.fillStyle = `rgba(255,220,200,${a.toFixed(3)})`;
      rg.fillRect(x, 0, 1, 4);
    }
    const ringTex = new THREE.CanvasTexture(rc);
    ringTex.colorSpace = THREE.SRGBColorSpace;
    const inner = 13, outer = 21;
    const ringGeo = new THREE.RingGeometry(inner, outer, 128, 1);
    const pos = ringGeo.attributes.position, uv = ringGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      uv.setXY(i, (Math.hypot(pos.getX(i), pos.getY(i)) - inner) / (outer - inner), 0.5);
    }
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
      map: ringTex, transparent: true, side: THREE.DoubleSide, forceSinglePass: true, depthWrite: false, fog: false,
    }));
    ring.rotation.x = -Math.PI / 2 + 0.35;
    ring.rotation.y = 0.25;
    planet.add(ring);
    planet.position.set(-34, 26, -62);
    planet.rotation.z = 0.3;
    add(planet);

    const moon = new THREE.Mesh(new THREE.SphereGeometry(2.6, 32, 16), new THREE.MeshBasicMaterial({ color: 0xdfe8ff, fog: false }));
    moon.position.set(40, 34, -30);
    add(moon);
  }

  // Terrain
  {
    const geo = new THREE.PlaneGeometry(180, 180, 180, 180);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const moss = new THREE.Color(0x0e2a2a), rock = new THREE.Color(0x2a1838), glow = new THREE.Color(0x1d5c58);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const y = heightAt(x, z);
      pos.setY(i, y);
      c.copy(moss).lerp(rock, sstep(2, 12, y));
      c.lerp(glow, fbm(x * 0.3, z * 0.3) * 0.5 * (1 - sstep(1, 6, y)));
      if (onPath(x, z)) c.lerp(new THREE.Color(0x3a3046), 0.6);
      colors.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true })));
  }

  // Stepping stones from the door to the tree
  {
    const geo = new THREE.CylinderGeometry(0.32, 0.36, 0.08, 9);
    const stones = [];
    for (let z = -0.9; z > TREE_Z + 5; z -= 0.75) {
      stones.push([pathX(z) + (rand() - 0.5) * 0.3, z + (rand() - 0.5) * 0.15, 0.7 + rand() * 0.5]);
    }
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0x6a6280, emissive: 0x10222a }), stones.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    stones.forEach(([x, z, sc], i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * 6);
      s.set(sc, 1, sc * (0.8 + rand() * 0.3));
      m.compose(new THREE.Vector3(x, heightAt(x, z) + 0.02, z), q, s);
      mesh.setMatrixAt(i, m);
    });
    add(mesh);
  }

  // Grass that sways
  const windUniform = { value: 0 };
  {
    const count = 9000;
    const blade = new THREE.BufferGeometry();
    blade.setAttribute('position', new THREE.Float32BufferAttribute([-0.025, 0, 0, 0.025, 0, 0, 0, 1, 0], 3));
    blade.setAttribute('color', new THREE.Float32BufferAttribute([0.02, 0.1, 0.1, 0.02, 0.1, 0.1, 0.25, 0.95, 0.75], 3));
    blade.computeVertexNormals();
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWind = windUniform;
      shader.vertexShader = 'uniform float uWind;\n' + shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 ip = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float sway = sin(uWind * 1.3 + ip.x * 0.35 + ip.z * 0.2) * 0.5 + sin(uWind * 2.1 + ip.z * 0.7) * 0.25;
        transformed.x += sway * 0.25 * position.y;
        transformed.z += sway * 0.12 * position.y;`,
      );
    };
    const mesh = new THREE.InstancedMesh(blade, mat, count);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    let n = 0;
    while (n < count) {
      const r = 1.2 + Math.pow(rand(), 0.7) * 30;
      const a = rand() * Math.PI * 2;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (onPath(x, z) || fbm(x * 0.15, z * 0.15) < 0.38) continue;
      q.setFromAxisAngle(p.set(0, 1, 0), rand() * 6.28);
      const h = 0.15 + rand() * 0.45;
      s.set(1 + rand(), h, 1);
      m.compose(p.set(x, heightAt(x, z), z), q, s);
      mesh.setMatrixAt(n++, m);
    }
    add(mesh);
    updaters.push((t) => { windUniform.value = t; });
  }

  // Glowing mushrooms
  {
    const spots = [];
    for (let c = 0; c < 40; c++) {
      const r = 2.5 + rand() * 26, a = rand() * Math.PI * 2;
      const cx = Math.cos(a) * r, cz = Math.sin(a) * r;
      const giant = rand() < 0.15;
      const k = giant ? 2 : 3 + Math.floor(rand() * 6);
      for (let i = 0; i < k; i++) {
        const x = cx + (rand() - 0.5) * 1.6, z = cz + (rand() - 0.5) * 1.6;
        if (onPath(x, z) || Math.hypot(x, z) < 1.6) continue;
        spots.push([x, z, giant ? 1.8 + rand() * 1.5 : 0.25 + rand() * 0.6]);
      }
    }
    // a little cluster just past the door so you see it through the doorway
    spots.push([1.4, -2.2, 0.5], [1.7, -2.6, 0.8], [1.2, -2.8, 0.35], [-1.6, -3.2, 0.6], [-2.0, -3.0, 0.3]);

    const stemGeo = new THREE.CylinderGeometry(0.05, 0.08, 1, 8);
    stemGeo.translate(0, 0.5, 0);
    const capGeo = new THREE.SphereGeometry(0.25, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    capGeo.scale(1, 0.6, 1);
    const stems = new THREE.InstancedMesh(stemGeo, new THREE.MeshLambertMaterial({ color: 0xcfc4e0, emissive: 0x1a1430 }), spots.length);
    const caps = new THREE.InstancedMesh(capGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }), spots.length);
    const palette = [0x46f0ff, 0xff5fd2, 0x9d7bff, 0x6dff9e, 0xffb35c].map((c) => new THREE.Color(c));
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    spots.forEach(([x, z, sc], i) => {
      const y = heightAt(x, z);
      q.setFromEuler(new THREE.Euler((rand() - 0.5) * 0.25, 0, (rand() - 0.5) * 0.25));
      m.compose(p.set(x, y, z), q, s.set(sc, sc, sc));
      stems.setMatrixAt(i, m);
      m.compose(p.set(x, y + sc * 0.98, z), q, s.set(sc, sc, sc));
      caps.setMatrixAt(i, m);
      caps.setColorAt(i, palette[Math.floor(rand() * palette.length)]);
    });
    add(stems);
    add(caps);
  }

  // Crystal spires
  {
    const geo = new THREE.OctahedronGeometry(0.5, 0);
    geo.scale(0.35, 2.2, 0.35);
    geo.translate(0, 0.8, 0);
    const n = 70;
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x2a1060 }), n);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    const cols = [0x7fe9ff, 0xd28bff, 0x8affd6].map((c) => new THREE.Color(c));
    let i = 0;
    while (i < n) {
      const r = 6 + rand() * 30, a = rand() * Math.PI * 2;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (onPath(x, z)) continue;
      const sc = 0.4 + rand() * 1.8;
      q.setFromEuler(new THREE.Euler((rand() - 0.5) * 0.6, rand() * 6, (rand() - 0.5) * 0.6));
      m.compose(p.set(x, heightAt(x, z) - 0.1, z), q, s.set(sc, sc, sc));
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, cols[i % cols.length]);
      i++;
    }
    add(mesh);
  }

  // The great glowing tree
  {
    const branches = [];
    const tips = [];
    const up = new THREE.Vector3(0, 1, 0);
    function grow(start, dir, len, rad, depth) {
      const end = start.clone().addScaledVector(dir, len);
      const g = new THREE.CylinderGeometry(rad * 0.7, rad, len, 8, 1);
      g.translate(0, len / 2, 0);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir));
      g.translate(start.x, start.y, start.z);
      branches.push(g);
      if (depth === 0) { tips.push(end); return; }
      const kids = depth > 2 ? 3 : 3 + Math.floor(rand() * 2);
      for (let k = 0; k < kids; k++) {
        const a = (k / kids) * Math.PI * 2 + rand();
        const tilt = 0.5 + rand() * 0.45;
        const nd = new THREE.Vector3(Math.cos(a) * Math.sin(tilt), Math.cos(tilt), Math.sin(a) * Math.sin(tilt));
        nd.lerp(dir, 0.35).normalize();
        grow(end, nd, len * (0.62 + rand() * 0.15), rad * 0.62, depth - 1);
      }
    }
    const base = new THREE.Vector3(0, heightAt(0, TREE_Z) - 0.5, TREE_Z);
    grow(base, up.clone(), 7.5, 1.3, 4);
    const trunk = new THREE.Mesh(mergeGeometries(branches), new THREE.MeshLambertMaterial({ color: 0x3a2a40, emissive: 0x0c1830 }));
    for (const g of branches) g.dispose();
    branches.length = 0;
    add(trunk);

    const leafCount = tips.length * 55;
    const lp = new Float32Array(leafCount * 3), lc = new Float32Array(leafCount * 3);
    const a = new THREE.Color(0xff6fcf), b = new THREE.Color(0x6fe8ff), c = new THREE.Color();
    for (let i = 0; i < leafCount; i++) {
      const tip = tips[i % tips.length];
      const v = new THREE.Vector3(rand() - 0.5, rand() - 0.4, rand() - 0.5).normalize().multiplyScalar(Math.pow(rand(), 0.5) * 2.4);
      lp.set([tip.x + v.x, tip.y + v.y, tip.z + v.z], i * 3);
      c.copy(a).lerp(b, rand() * rand()).multiplyScalar(0.5 + rand() * 0.6);
      lc.set([c.r, c.g, c.b], i * 3);
    }
    const leafGeo = new THREE.BufferGeometry();
    leafGeo.setAttribute('position', new THREE.BufferAttribute(lp, 3));
    leafGeo.setAttribute('color', new THREE.BufferAttribute(lc, 3));
    const leaves = new THREE.Points(leafGeo, new THREE.PointsMaterial({
      size: 0.45, map: sprite, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    add(leaves);

    // petals drifting down from the canopy
    const petalCount = 400;
    const pp = new Float32Array(petalCount * 3);
    const top = Math.max(...tips.map((t) => t.y));
    const resetPetal = (i, anywhere) => {
      const tip = tips[Math.floor(rand() * tips.length)];
      pp[i * 3] = tip.x + (rand() - 0.5) * 3;
      pp[i * 3 + 1] = anywhere ? rand() * top : tip.y;
      pp[i * 3 + 2] = tip.z + (rand() - 0.5) * 3;
    };
    for (let i = 0; i < petalCount; i++) resetPetal(i, true);
    const petalGeo = new THREE.BufferGeometry();
    petalGeo.setAttribute('position', new THREE.BufferAttribute(pp, 3));
    const petals = new THREE.Points(petalGeo, new THREE.PointsMaterial({
      size: 0.12, color: 0xff9ee0, map: sprite, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    add(petals);
    updaters.push((t, dt) => {
      for (let i = 0; i < petalCount; i++) {
        pp[i * 3] += Math.sin(t * 0.7 + i) * dt * 0.4 + dt * 0.3;
        pp[i * 3 + 1] -= dt * (0.35 + (i % 7) * 0.05);
        pp[i * 3 + 2] += Math.cos(t * 0.5 + i * 1.3) * dt * 0.4;
        // within r < 32 the ground stays below 2.2 (no mountains, fbm < 0.94, plus the hill), so
        // only petals lower than that or farther out need the real height
        const x = pp[i * 3], y = pp[i * 3 + 1], z = pp[i * 3 + 2];
        if ((y < 2.4 || Math.hypot(x, z) >= 32) && y < heightAt(x, z)) resetPetal(i, false);
      }
      petalGeo.attributes.position.needsUpdate = true;
    });
  }

  // Floating jellyfish lanterns, instanced. White materials tinted per jelly by instance color;
  // bells and tentacles are additive, so the order they draw in doesn't matter.
  {
    const TENTS = 7;
    const bellGeo = new THREE.SphereGeometry(0.35, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
    const coreGeo = new THREE.SphereGeometry(0.1, 12, 8);
    const tentGeo = new THREE.CylinderGeometry(0.006, 0.002, 1, 4);
    tentGeo.translate(0, -0.5, 0);
    const hues = [0xff6fd8, 0x7ce8ff, 0xb48cff, 0x8affc1].map((c) => new THREE.Color(c));
    const placements = [[0.7, 2.0, -3.2, 0.8]];
    for (let i = 0; i < 18; i++) {
      const r = 4 + rand() * 22, a = rand() * Math.PI * 2;
      placements.push([Math.cos(a) * r, 2.5 + rand() * 7, Math.sin(a) * r + TREE_Z * 0.4, 0.6 + rand() * 1.4]);
    }
    const n = placements.length;
    const bells = new THREE.InstancedMesh(bellGeo, new THREE.MeshBasicMaterial({
      transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    }), n);
    const cores = new THREE.InstancedMesh(coreGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }), n);
    const tents = new THREE.InstancedMesh(tentGeo, new THREE.MeshBasicMaterial({
      transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false,
    }), n * TENTS);
    const tentPos = Array.from({ length: TENTS }, (_, k) => {
      const a = (k / TENTS) * Math.PI * 2;
      return new THREE.Vector3(Math.cos(a) * 0.2, 0, Math.sin(a) * 0.2);
    });
    const jellies = placements.map(([x, y, z, sc], i) => {
      const color = hues[i % hues.length];
      bells.setColorAt(i, color);
      const lengths = [];
      for (let k = 0; k < TENTS; k++) {
        tents.setColorAt(i * TENTS + k, color);
        lengths.push(0.6 + rand() * 0.8);
      }
      return { sc, lengths, base: new THREE.Vector3(x, y, z), phase: rand() * 10, speed: 0.6 + rand() * 0.5 };
    });

    const jm = new THREE.Matrix4(), lm = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
    const p = new THREE.Vector3(), s = new THREE.Vector3();
    const pose = (t) => {
      jellies.forEach(({ sc, lengths, base, phase, speed }, i) => {
        const pulse = Math.sin(t * speed * 2 + phase);
        p.set(
          base.x + Math.sin(t * 0.1 + phase) * 0.8,
          base.y + Math.sin(t * speed + phase) * 0.35 + Math.max(0, -pulse) * 0.1,
          base.z + Math.cos(t * 0.08 + phase) * 0.8,
        );
        jm.compose(p, q.identity(), s.setScalar(sc)); // the whole jelly; parts are relative to it
        bells.setMatrixAt(i, lm.makeScale(1 + pulse * 0.08, 1 - pulse * 0.12, 1 + pulse * 0.08).premultiply(jm));
        cores.setMatrixAt(i, lm.makeTranslation(0, 0.08, 0).premultiply(jm));
        for (let k = 0; k < TENTS; k++) {
          q.setFromEuler(e.set(Math.sin(t * 1.5 + k + phase) * 0.15, 0, Math.cos(t * 1.2 + k) * 0.15));
          tents.setMatrixAt(i * TENTS + k, lm.compose(tentPos[k], q, s.set(1, lengths[k], 1)).premultiply(jm));
        }
      });
      bells.instanceMatrix.needsUpdate = cores.instanceMatrix.needsUpdate = tents.instanceMatrix.needsUpdate = true;
    };
    pose(0);
    // Kept in a Group, as each jelly was, so they hold their place in the draw order (a Group's
    // renderOrder sorts everything under it). Instance bounds go stale as they drift: no culling.
    const swarm = new THREE.Group();
    for (const mesh of [bells, cores, tents]) {
      mesh.frustumCulled = false;
      swarm.add(mesh);
    }
    add(swarm);
    updaters.push(pose);
  }

  // Drifting spores / fireflies everywhere
  {
    const n = 1400;
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      pos.set([(rand() - 0.5) * 50, rand() * 8, (rand() - 0.5) * 50 - 6], i * 3);
      c.setHSL(0.25 + rand() * 0.3, 1, 0.5 + rand() * 0.2).multiplyScalar(0.5 + rand() * 0.5);
      col.set([c.r, c.g, c.b], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    add(new THREE.Points(geo, new THREE.PointsMaterial({
      size: 0.07, map: sprite, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    })));
    updaters.push((t, dt) => {
      for (let i = 0; i < n; i++) {
        const k = i * 3;
        pos[k] += Math.sin(t * 0.3 + i) * dt * 0.15;
        pos[k + 1] += dt * (0.05 + (i % 5) * 0.02);
        pos[k + 2] += Math.cos(t * 0.27 + i * 0.7) * dt * 0.15;
        if (pos[k + 1] > 8) pos[k + 1] = heightAt(pos[k], pos[k + 2]);
      }
      geo.attributes.position.needsUpdate = true;
    });
  }

  // Lights live in the scene; fog only touches world materials (door materials opt out)
  const fog = new THREE.FogExp2(0x2a1430, 0.022);

  const farPlane = 1e6;
  return {
    group,
    fog,
    clipPlane,
    update(t, dt) { for (const u of updaters) u(t, dt); },
    // inside=false: world only visible through the doorway (stencil == 1)
    // inside=true:  world everywhere except the doorway, which shows your room
    setInside(inside) {
      role.setInside(inside);
      if (inside) clipPlane.constant = farPlane;
    },
  };
}
