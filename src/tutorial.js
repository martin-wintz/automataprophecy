import * as THREE from 'three';

// Floating text card that always faces you. Drawn on top of everything.
function makeLabel(lines, width = 0.32) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 256;
  const g = c.getContext('2d');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, width / 4),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, fog: false }),
  );
  mesh.renderOrder = 50;
  mesh.visible = false;
  let current = '';
  mesh.setText = (ls) => {
    const key = ls.join('\n');
    if (key === current) return;
    current = key;
    g.clearRect(0, 0, c.width, c.height);
    g.fillStyle = 'rgba(14,10,24,0.82)';
    g.beginPath();
    g.roundRect(8, 8, c.width - 16, c.height - 16, 60);
    g.fill();
    g.strokeStyle = 'rgba(159,232,255,0.8)';
    g.lineWidth = 5;
    g.stroke();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#ffffff';
    g.font = '600 74px system-ui, sans-serif';
    if (ls.length === 1) {
      g.fillText(ls[0], c.width / 2, c.height / 2);
    } else {
      g.fillText(ls[0], c.width / 2, c.height / 2 - 40);
      g.fillStyle = 'rgba(220,235,255,0.75)';
      g.font = '400 54px system-ui, sans-serif';
      g.fillText(ls[1], c.width / 2, c.height / 2 + 50);
    }
    tex.needsUpdate = true;
  };
  mesh.setText(lines);
  return mesh;
}

// First-timer hints: where the trigger is, then the ring on the floor, then the doorknob.
export function createTutorial(scene) {
  const controllerLabels = [makeLabel(['']), makeLabel([''])];
  const hint = makeLabel([''], 0.42);
  const arrow = new THREE.Mesh(
    new THREE.ConeGeometry(0.035, 0.08, 16),
    new THREE.MeshBasicMaterial({ color: 0x9fe8ff, depthTest: false, transparent: true, fog: false }),
  );
  arrow.renderOrder = 50;
  arrow.visible = false;
  scene.add(...controllerLabels, hint, arrow);

  let step = 'off';
  let nextBuzz = 0;
  const tmp = new THREE.Vector3();

  const face = (obj, head) => {
    obj.lookAt(head);
  };

  return {
    get step() { return step; },
    start(enabled) { step = enabled ? 'trigger' : 'off'; },
    pressed() { if (step === 'trigger') step = 'handle'; },

    // ctx: { grabbers, head, t, phase, angle, handlePos, knobPos, haptic }
    update(ctx) {
      const { grabbers, head, t } = ctx;
      if (step === 'handle' && ctx.phase !== 'buried') step = 'knob';
      if (step === 'knob' && ctx.angle > 0.6) step = 'off';

      grabbers.forEach((g, i) => {
        const label = controllerLabels[i];
        label.visible = step === 'trigger' && !!g.source;
        if (!label.visible) return;
        label.setText(g.source.hand ? ['Pinch to grab', 'thumb + index finger'] : ['Pull the trigger', 'under your index finger']);
        (g.source.hand ? g.controller : g.grip).getWorldPosition(tmp); // three doesn't update the grip for hands
        label.position.copy(tmp).y += 0.12;
        face(label, head);
      });
      if (step === 'trigger' && t > nextBuzz) {
        for (const g of grabbers) if (!g.source?.hand) ctx.haptic(g, 0.3, 80);
        nextBuzz = t + 2;
      }

      hint.visible = arrow.visible = step === 'handle' || step === 'knob';
      if (!hint.visible) return;
      const bob = Math.sin(t * 4) * 0.025;
      if (step === 'handle') {
        hint.setText(['Grab the ring', 'and pull it up']);
        hint.position.copy(ctx.handlePos).y += 0.5;
        arrow.position.copy(ctx.handlePos).y += 0.22 + bob;
        arrow.rotation.set(Math.PI, 0, 0); // pointing down at the ring
      } else {
        hint.setText(['Grab the knob', 'and push the door open']);
        hint.position.copy(ctx.knobPos).y += 0.3;
        hint.position.lerp(head, 0.15);
        arrow.position.copy(ctx.knobPos).y += 0.11 + bob;
        arrow.rotation.set(Math.PI, 0, 0);
      }
      face(hint, head);
    },
  };
}
