// The paint and the line. PLACEHOLDER: flat greys so the other modules can be built against the interface.
//
// Interface (keep it):
//   U                      shared uniforms. uTime; uSlip (0..1, how far the rule has slipped);
//                          uSlipAt (world-space centre of the slip) and uSlipRadius (metres): inside the
//                          radius painted things go to line and drawn things take on paint, scaled by uSlip;
//                          uSwell (0..1, the light swelling); uFade (0..1, 1 = lost in pale light).
//   paintMaterial(opts)    for the world. opts: { tone = 0.5, instanced = false, side }
//   lineMaterial(opts)     for the beings. opts: { tone = 0.12, side }
// Geometry comes from lib/build.js (position, normal, aTint, aGlow).

import * as THREE from 'three';

export const U = {
  uTime: { value: 0 },
  uSlip: { value: 0 },
  uSlipAt: { value: new THREE.Vector3() },
  uSlipRadius: { value: 40 },
  uSwell: { value: 0 },
  uFade: { value: 0 },
};
export const PALE = new THREE.Color(0.79, 0.79, 0.79);

export function paintMaterial({ tone = 0.5, side = THREE.FrontSide } = {}) {
  return new THREE.MeshBasicMaterial({ color: new THREE.Color(tone, tone, tone), side });
}
export function lineMaterial({ tone = 0.12, side = THREE.DoubleSide } = {}) {
  return new THREE.MeshBasicMaterial({ color: new THREE.Color(tone, tone, tone), side });
}
