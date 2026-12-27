// What three.js need not work out again for every picture. Its renderer goes through all of the scene, also what is
// hidden, and makes each object's matrices anew: after a minute's drive 1,600 of 2,300 are cars and people that wait
// hidden for their next turn (src/traffic-view.js, src/people.js), and 460 are the city, which never moves.
import * as THREE from 'three';

const { updateMatrixWorld } = THREE.Object3D.prototype;

function update(o, force) {
  // Shown again, it has to be told what moved meanwhile.
  if (!o.visible) { if (force) o.matrixWorldNeedsUpdate = true; return; }
  if (o.isStill && !force && !o.matrixWorldNeedsUpdate) return;
  if (o.updateMatrixWorld !== updateMatrixWorld) { o.updateMatrixWorld(force); return; }   // skinned meshes, SPMAN's rig
  if (o.matrixAutoUpdate) o.updateMatrix();
  if (o.matrixWorldNeedsUpdate || force) {
    if (o.matrixWorldAutoUpdate) {
      if (o.parent === null) o.matrixWorld.copy(o.matrix); else o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix);
    }
    o.matrixWorldNeedsUpdate = false;
    force = true;
  }
  const { children } = o;
  for (let i = 0, l = children.length; i < l; i++) update(children[i], force);
}

/** `scene` leaves out what is hidden when it is drawn. */
export function skipHidden(scene) {
  scene.updateMatrixWorld = function (force) {
    if (this.matrixAutoUpdate) this.updateMatrix();
    if (this.matrixWorldNeedsUpdate || force) { this.matrixWorld.copy(this.matrix); this.matrixWorldNeedsUpdate = false; force = true; }
    for (const c of this.children) update(c, force);
  };
}

/** Nothing under `root` ever moves, comes or goes: it is not looked through again. */
export function holdForGood(root) {
  holdStill(root);
  root.updateMatrixWorld(true);
  root.isStill = true;
}

/** The objects under `root`, with it, keep the place in their parents that they have now; but `moving` ones do not. */
export function holdStill(root, moving = new Set()) {
  root.traverse((o) => {
    if (moving.has(o) || !o.matrixAutoUpdate) return;
    o.updateMatrix();
    o.matrixAutoUpdate = false;
  });
}
