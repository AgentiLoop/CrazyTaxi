// The cab's shadow, built the way the game builds it. putPlayerCar calls
// PutMVObj(cab type) (USA 0x0C03858C) in the body's matrix: the car's position,
// heading/pitch/roll (+0x86/+0x84/+0x88), the body tilt (+0xAC about x, +0xB0 about z)
// and the 1.2 drop. PutMVObj hands the cab's list of shadow pieces
// (tools/extract_vehicles.py: the GLB's "shadow" scene) and the shadow settings
// (USA 0x0C2840F4, set at boot by 0x0C038388: flag bit 0 clear = a directional
// light, +0x14 length 100) to the library's shadow volume routine (0x0C07B630).
// That routine brings the light into the model's frame, then for each piece
// (0x0C07B760) marks every face whose normal points away from the light
// (dot(normal, light) < 0; 0x0C07BAF0), draws those faces twice - in place and
// moved 100 units away from the light - and joins the two copies along each edge
// used by exactly one marked face (0x0C07C130). Each piece ends its own closed
// modifier volume.
// The light is the game's: gameState0 (USA ~0x0C02BFD6) calls SetLight(0x2200, b)
// (USA 0x0C02FE80; light = (cos a sin b, sin a, cos a cos b) at 0x0C26BEE0,
// pointing towards the light) with b = 0x6100 in Crazy Box mini game 1 (CourseMode
// 2, MiniGame_No 1), else 0x2900 - run here in the interpreter.
// The PowerVR modifier volume darkens what lies inside any volume, but only polygons
// whose PCW shadow bit (7) is set (the GLB node extras "shadowed": the cab's wheels
// have it, its body does not). Here the visible surfaces of the cab's parts without it
// first set stencil bit 7; then the bits below count, where bit 7 is clear, how many volumes
// each pixel lies in, and the last pass darkens every pixel that lies in any and clears the
// stencil. The darkness is the traffic shadows' guess
// (50%). Needs a renderer with stencil: true.
import * as THREE from 'three';
import { shadowDarken } from './traffic-view.js';

const SET_LIGHT = 0x0C02FE80, LIGHT = 0x0C26BEE0;
const COURSE_MODE = 0x0C1EBF2C, MINI_GAME_NO = 0x0C1EBF34;
const LENGTH = 100;
// The four cabbies' cabs are drawn by putPlayerCarByView (USA 0x0C0200E4): its drop is 2.3
// (putPlayerCar's, for cabs 4+, is 1.2), and PutMVObj runs in that matrix.
export const BY_VIEW_DROP = 2.3;
const ORDER = 20;   // after the traffic shadows (10, 11), which leave the stencil cleared
const UNAFFECTED = 0x80;

const shield = new THREE.MeshBasicMaterial({
  colorWrite: false, depthWrite: false, transparent: true, fog: false,
  stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilRef: UNAFFECTED, stencilWriteMask: UNAFFECTED,
  stencilZPass: THREE.ReplaceStencilOp,
});
// The volumes' front faces add 1 to the bits below, their back faces take 1 off: what is left is how many of them a
// pixel lies in. All pieces go together that way, where one bit to be flipped would need a draw for each.
const count = (side, zPass) => new THREE.MeshBasicMaterial({
  side, colorWrite: false, depthWrite: false, transparent: true, fog: false,
  stencilWrite: true, stencilFunc: THREE.EqualStencilFunc, stencilRef: 0, stencilFuncMask: UNAFFECTED,
  stencilWriteMask: 0x7F, stencilZPass: zPass,
});
const enter = count(THREE.FrontSide, THREE.IncrementWrapStencilOp), leave = count(THREE.BackSide, THREE.DecrementWrapStencilOp);
const darken = shadowDarken({ side: THREE.DoubleSide, stencilFuncMask: 0x7F });
darken.forceSinglePass = true;      // the first side to be drawn darkens a pixel and clears it

/** Whether each face's corners go round its normal counter-clockwise. */
function windings({ vertices: v, faces, normals }) {
  return faces.map(([a, b, c], f) => {
    const e = [0, 1, 2].map((k) => v[3 * b + k] - v[3 * a + k]), g = [0, 1, 2].map((k) => v[3 * c + k] - v[3 * a + k]), n = normals[f];
    return (e[1] * g[2] - e[2] * g[1]) * n[0] + (e[2] * g[0] - e[0] * g[2]) * n[1] + (e[0] * g[1] - e[1] * g[0]) * n[2] >= 0;
  });
}

/**
 * One piece's volume this frame, in the body's frame, from out[3 * start] on: [x, y, z, ...] triangles (see the header), seen
 * from outside counter-clockwise. Returns where it ends.
 */
export function pieceVolume(piece, light, out, start = 0) {
  const { vertices, faces, normals, edges, faceEdges } = piece;
  const [lx, ly, lz] = light;
  const turns = piece.windings ||= windings(piece), used = piece.used ||= new Uint8Array(edges.length);
  let n = 3 * start;
  const put = (k, far) => {
    out[n++] = vertices[3 * k] - (far ? lx * LENGTH : 0);
    out[n++] = vertices[3 * k + 1] - (far ? ly * LENGTH : 0);
    out[n++] = vertices[3 * k + 2] - (far ? lz * LENGTH : 0);
  };
  const away = (f) => normals[f][0] * lx + normals[f][1] * ly + normals[f][2] * lz < 0;
  used.fill(0);
  for (let f = 0; f < faces.length; f++) {
    if (!away(f)) continue;
    for (const e of faceEdges[f]) used[e]++;
    const [a, b, c] = faces[f], [q, r] = turns[f] ? [b, c] : [c, b];
    put(a, false); put(r, false); put(q, false);
    put(a, true); put(q, true); put(r, true);
  }
  for (let f = 0; f < faces.length; f++) {
    if (!away(f)) continue;
    const [a, b, c] = faces[f], round = turns[f] ? [a, b, c] : [a, c, b];
    for (const e of faceEdges[f]) {
      if (used[e] !== 1) continue;
      let [p, q] = edges[e];
      if (round[(round.indexOf(p) + 1) % 3] !== q) [p, q] = [q, p];
      put(p, false); put(q, false); put(q, true);
      put(p, false); put(q, true); put(p, true);
    }
  }
  return n / 3;
}

export class CabShadow {
  /**
   * @param {THREE.Scene} scene
   * @param {object} gltf the cab GLB (its "shadow" scene)
   * @param {import('./dc-car.js').DreamcastCar} car
   * @param {THREE.Object3D} model the drawn cab (its parts' node extras "shadowed")
   */
  constructor(scene, gltf, car, model) {
    this.car = car;
    const box1 = car.cpu.r32(COURSE_MODE) === 2 && car.cpu.r32(MINI_GAME_NO) === 1;
    car.call(SET_LIGHT, { r4: 0x2200, r5: box1 ? 0x6100 : 0x2900 });
    this.light = new THREE.Vector3(car.cpu.rf(LIGHT), car.cpu.rf(LIGHT + 4), car.cpu.rf(LIGHT + 8));
    const unaffected = [];
    model.traverse((o) => {
      let p = o;
      while (p && p.userData.shadowed === undefined) p = p.parent;
      if (o.isMesh && p && p.userData.shadowed === 0) unaffected.push(o);
    });
    for (const o of unaffected) {
      const mesh = new THREE.Mesh(o.geometry, shield);
      mesh.renderOrder = ORDER - 1;
      o.add(mesh);
    }
    this.unaffected = unaffected.length;
    this.group = new THREE.Group();
    this.group.name = 'cab-shadow';
    this.group.matrixAutoUpdate = false;
    this.pieces = [];
    const source = gltf.scenes.find((s) => s.name === 'shadow');
    const meshes = [];
    if (source) source.traverse((o) => { if (o.isMesh) meshes.push(o); });
    let most = 0;
    for (const o of meshes) {
      const g = o.geometry, d = o.userData;
      const faces = [];
      for (let k = 0; k < g.index.count; k += 3) faces.push([g.index.getX(k), g.index.getX(k + 1), g.index.getX(k + 2)]);
      this.pieces.push({ vertices: Array.from(g.attributes.position.array), faces, normals: d.normals, edges: d.edges, faceEdges: d.face_edges });
      most += 6 * faces.length + 6 * d.edges.length;
    }
    this.volume = new THREE.BufferGeometry();
    this.volume.setAttribute('position', new THREE.BufferAttribute(new Float32Array(most * 3), 3).setUsage(THREE.DynamicDrawUsage));
    for (const [i, material] of [enter, leave, darken].entries()) {
      const mesh = new THREE.Mesh(this.volume, material);
      mesh.renderOrder = ORDER + i;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
    }
    scene.add(this.group);
    this.rotation = new THREE.Matrix4();
    this.local = new THREE.Vector3();
  }

  /** The body's matrix as putPlayerCar builds it (car.drawn: the pose it saw), and every piece's volume for the light. */
  update() {
    const d = this.car.drawn, m = this.group.matrix, r = this.rotation, t = new THREE.Matrix4();
    r.makeRotationY(d.heading)
      .multiply(t.makeRotationX(d.pitch)).multiply(t.makeRotationZ(d.roll))
      .multiply(t.makeRotationX(d.bodyPitch)).multiply(t.makeRotationZ(d.bodyRoll));
    m.makeTranslation(d.pos.x, d.pos.y, d.pos.z).multiply(r)
      .multiply(t.makeTranslation(0, -BY_VIEW_DROP, 0));
    this.group.matrixWorldNeedsUpdate = true;
    // The light in the body's frame: the rotation's transpose (0x0C077990) times the light.
    const l = this.local.copy(this.light).applyMatrix4(r.transpose());
    const light = [l.x, l.y, l.z];
    if (this.from && light.every((v, i) => v === this.from[i])) return;
    this.from = light;
    const position = this.volume.attributes.position;
    let end = 0;
    for (const p of this.pieces) end = pieceVolume(p, light, position.array, end);
    this.volume.setDrawRange(0, end);
    position.clearUpdateRanges();
    position.addUpdateRange(0, end * 3);
    position.needsUpdate = true;
  }
}
