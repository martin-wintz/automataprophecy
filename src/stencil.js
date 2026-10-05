import * as THREE from 'three';

// The door's mask writes STENCIL_REF wherever the doorway is visible. A "beyond" role (the other
// world) draws only there while you're outside and everywhere but there once you're inside; the
// other role (what stands in for your room: the closet and the gun on its pegs) is the inverse.
export const STENCIL_REF = 1;
export const RENDER = { FLOOR: -1, MASK: 1, SPACE: 2, TELEPORT: 5, UI: 50, BLINK: 100 };

// Visits every material of an Object3D tree (setting renderOrder on the way), or of a material list.
function eachMaterial(target, renderOrder, fn) {
  if (!target.isObject3D) { for (const m of target) fn(m); return; }
  target.traverse((o) => {
    o.renderOrder = renderOrder;
    if (Array.isArray(o.material)) o.material.forEach(fn);
    else if (o.material) fn(o.material);
  });
}

export function createStencilRole({ beyond, clipPlanes = null, fog }) {
  const materials = [];
  let func = beyond ? THREE.EqualStencilFunc : THREE.NotEqualStencilFunc; // outside

  const reg = (m) => {
    m.stencilFunc = func;
    if (materials.includes(m)) return;
    m.stencilWrite = true;
    m.stencilRef = STENCIL_REF;
    m.stencilFail = m.stencilZFail = m.stencilZPass = THREE.KeepStencilOp;
    if (fog === false) m.fog = false;
    if (clipPlanes && !m.isShaderMaterial) m.clippingPlanes = clipPlanes;
    materials.push(m);
  };
  const unreg = (m) => {
    const i = materials.indexOf(m);
    if (i >= 0) materials.splice(i, 1);
    m.stencilWrite = false;
  };

  return {
    materials,
    adopt(target) { eachMaterial(target, RENDER.SPACE, reg); return target; },
    release(target) { eachMaterial(target, 0, unreg); return target; },
    setInside(inside) {
      const f = beyond === inside ? THREE.NotEqualStencilFunc : THREE.EqualStencilFunc;
      if (f === func) return;
      func = f;
      for (const m of materials) m.stencilFunc = f;
    },
  };
}
