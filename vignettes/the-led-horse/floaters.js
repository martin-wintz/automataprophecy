// Floaters: seed-down, dust and small bright things adrift in the air around the visitor.
// They are only really seen where they catch the light, and they travel with nobody: the ride
// passes through them. One draw call of points in a box that wraps around the seat, faded at
// its edges so nothing pops, and placed in the world (not on the screen) so they sit in depth.

import * as THREE from 'three';
import { rng } from '../../lib/build.js';
import { U, LIGHT_DIR } from './style.js';

const COUNT = 640;
const BOX = new THREE.Vector3(16, 8, 16); // metres; centred on the seat, lifted a little

const VERT = /* glsl */`
uniform float uTime; uniform vec3 uCentre; uniform vec3 uBox; uniform float uPx; uniform vec3 uSun;
attribute vec4 aSeed;
varying float vA; varying float vTw;
void main(){
  // a slow fall and sideways wander, each on its own clock
  vec3 p = position;
  float t = uTime * (.35 + .5 * aSeed.x);
  p.x += sin(t * .23 + aSeed.y * 40.) * 1.6 + sin(t * .07 + aSeed.z * 17.) * 2.5;
  p.z += cos(t * .19 + aSeed.z * 33.) * 1.6 + t * .12;
  p.y += sin(t * .31 + aSeed.w * 21.) * .7 - t * (.03 + .05 * aSeed.w);
  // wrap into the box around the seat
  vec3 q = mod(p - uCentre + .5 * uBox, uBox) - .5 * uBox;
  vec3 e = 1. - smoothstep(.36, .5, abs(q) / uBox);
  vec3 w = uCentre + q;
  vec4 mv = viewMatrix * vec4(w, 1.);
  float d = -mv.z;
  // they live in the lit air: clustered by a slow world-space field, brighter looking into the sun
  float lit = sin(w.x * .21 + w.y * .13) * sin(w.z * .17 - w.y * .11 + 1.7) * .5 + .5;
  lit = smoothstep(.42, .8, lit);
  float into = max(dot(normalize(w - cameraPosition), uSun), 0.);
  vTw = .65 + .35 * sin(uTime * (1.2 + 2.5 * aSeed.y) + aSeed.x * 60.);
  vA = e.x * e.y * e.z * (.3 + .7 * lit) * (.8 + 1.2 * into * into) * smoothstep(.5, 1.6, d);
  float size = mix(.02, .06, aSeed.w * aSeed.w);
  float px = uPx * size / max(d, .3);
  // never smaller than a pixel and a half: thin it instead, so far ones do not shimmer
  vA *= min(1., px / 1.5);
  gl_PointSize = clamp(px, 1.5, 22.);
  gl_Position = projectionMatrix * mv;
}`;
const FRAG = /* glsl */`
uniform float uFade; uniform float uSwell;
varying float vA; varying float vTw;
void main(){
  vec2 c = gl_PointCoord - .5;
  float r = 1. - smoothstep(.12, .5, length(c));
  float a = r * vA * vTw * (1. - uFade) * (.5 + .9 * uSwell);
  gl_FragColor = vec4(vec3(a * .95), 1.);
}`;

export function buildFloaters(world) {
  const rand = rng(7719);
  const pos = new Float32Array(COUNT * 3), seed = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT; i++) {
    pos[i * 3] = rand() * BOX.x; pos[i * 3 + 1] = rand() * BOX.y; pos[i * 3 + 2] = rand() * BOX.z;
    for (let k = 0; k < 4; k++) seed[i * 4 + k] = rand();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 600);
  const uniforms = {
    uTime: world.uTime, uCentre: { value: new THREE.Vector3() }, uBox: { value: BOX }, uPx: { value: 500 },
    uSun: { value: LIGHT_DIR }, uFade: U.uFade, uSwell: U.uSwell,
  };
  const points = new THREE.Points(g, new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, uniforms,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  points.name = 'floaters';
  points.frustumCulled = false;
  points.renderOrder = 6;
  const vp = new THREE.Vector4(), eye = new THREE.Vector3();
  points.onBeforeRender = (renderer, scene, camera) => {
    renderer.getCurrentViewport(vp);
    // pixels per metre at one metre, for this eye's viewport
    uniforms.uPx.value = 0.5 * vp.w * camera.projectionMatrix.elements[5];
  };
  world.onUpdate(() => {
    // one centre for both eyes, so the wrap never differs between them
    world.camera.getWorldPosition(eye);
    uniforms.uCentre.value.set(eye.x, eye.y + 1.5, eye.z);
  });
  world.scene.add(points);

  world.shots['floaters-forward'] = { ride: true, look: [-0.5, 0.12], time: 46 };
  world.shots['floaters-sunward'] = { ride: true, look: [-0.9, 0.3], time: 112 };
  world.shots['floaters-away'] = { ride: true, look: [2.4, 0.1], time: 112 };
  return points;
}
