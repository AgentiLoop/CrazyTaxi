// The traffic drawn as putCarModel / putTrainModel draw it: each car entryCarPut
// lists (src/dc-car.js, TrafficCar) gets the extracted vehicle model of its type
// (local-assets/vehicles/traffic/type_NN_*.glb: scenes "near" - body, shadow,
// wheels -, "far" - the simple body - and "lamps"), the body tinted with its
// colour (the KHR_materials_variants paint "paint_NN", baked by the extractor),
// placed by the car's position and pitch/heading/roll, the body lifted and
// tilted by its suspension (+0xF8 + 0xFC, +0xAA, +0xAE), the wheels spun by
// 0.2 x the speed per frame, the brake lamps (lamp set index 2) on while the
// car brakes. The game's turn signals (night only) and the ground-fitted shadow
// transform are not reproduced: the shadow sits under the body.
// The shadow model is a modifier volume (PutMVObj: an open-bottomed box whose
// face colour is meaningless), so it is drawn as one: its front faces in front
// of the scene add 1 to the stencil, its back faces in front subtract 1, then
// the pixels left non-zero are darkened (and the stencil cleared). Needs a
// renderer with stencil: true (src/main.js). The darkness is a guess (50%).
// The darkening pass is fogged: the game darkens the shaded colour before the
// fog is mixed in, so a far shadow fades with the road (black blended at 50%
// after fogging would stay a grey box on the fogged road).
import * as THREE from 'three';
import { loadGltf, makeUnlit, toUnlit, blendPass, HIRES } from './scene.js';
import { partedAtlas, mergeParted, partedMeshes, PARTS } from './parted.js';
import { holdStill } from './still.js';

const LAMP = /^lamp_([ab])_(near|far)_(\d)_/;
// Shadow volumes farther than this from the camera are hidden: past it the depth
// buffer is too coarse for the stencil test and the volume shows as a grey box.
const SHADOW_DIST = 600;
// entryCarPut stops drawing cars past 1800 (src/dc-car.js): fade them in with a screen
// dither between these camera distances instead of popping in at the edge.
const FADE_NEAR = 1400, FADE_FAR = 1750;
const faded = new WeakSet();

/** Dithers with the fragments' distance from the camera. */
function fadeShader(shader) {
  shader.vertexShader = 'varying float vFadeDist;\n' + shader.vertexShader.replace(
    '#include <project_vertex>', '#include <project_vertex>\n  vFadeDist = length(mvPosition.xyz);');
  shader.fragmentShader = 'varying float vFadeDist;\n' + shader.fragmentShader.replace(
    '#include <clipping_planes_fragment>',
    `#include <clipping_planes_fragment>
  float fadeA = clamp((${FADE_FAR.toFixed(1)} - vFadeDist) / ${(FADE_FAR - FADE_NEAR).toFixed(1)}, 0.0, 1.0);
  if (fadeA < 1.0 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) >= fadeA) discard;`);
}
const FADING = { shade: fadeShader, shadeKey: 'trafficFade' };

/** Dither a traffic material out with its fragments' distance from the camera. */
function fadeIn(mat) {
  if (!mat || faded.has(mat)) return;
  faded.add(mat);
  mat.onBeforeCompile = fadeShader;
  mat.customProgramCacheKey = () => 'trafficFade';
}

const volume = (side, zPass) => new THREE.MeshBasicMaterial({
  side, colorWrite: false, depthWrite: false, transparent: true, fog: false,
  stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: zPass,
});
/**
 * The darkening pass: halves the colour the way the game does, before its fog is mixed
 * in. Black at 50% blended over an already fogged pixel left a dark box on the fogged
 * road at distance (and none close up on a black road); fogging this pass's black adds
 * back 0.5 x fogFactor x fogColor, giving dst / 2 + fogFactor / 2 x fogColor =
 * mix(colour / 2, fogColor, fogFactor) for any road colour, so a far shadow fades out.
 */
export function shadowDarken(params) {
  return new THREE.MeshBasicMaterial({
    color: 0x000000, opacity: 0.5, transparent: true, depthWrite: false, depthTest: false, fog: true,
    stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc, stencilZPass: THREE.ZeroStencilOp,
    ...params,
  });
}

const SHADOW_PASSES = [
  [volume(THREE.FrontSide, THREE.IncrementWrapStencilOp), 10],
  [volume(THREE.BackSide, THREE.DecrementWrapStencilOp), 10],
  [shadowDarken(), 11],
];

/** Replace a shadow mesh's (opaque, garbage-coloured) material by the three volume passes. */
function shadowVolume(mesh) {
  const [first, ...rest] = SHADOW_PASSES;
  mesh.material = first[0];
  mesh.renderOrder = first[1];
  for (const [material, order] of rest) {
    const pass = new THREE.Mesh(mesh.geometry, material);
    pass.renderOrder = order;
    mesh.add(pass);
  }
}

/** Paint a mesh with one of its type's paints. A paint with see-through texels draws twice (src/scene.js makeUnlit). */
function paint(mesh, material) {
  mesh.material = material;
  const pass = blendPass(material);
  let b = mesh.children.find((o) => o.name === `${mesh.name}#blend`);
  if (pass && !b) { b = new THREE.Mesh(mesh.geometry, pass); b.name = `${mesh.name}#blend`; b.matrixAutoUpdate = false; mesh.add(b); }
  if (b) { b.visible = !!pass; if (pass) b.material = pass; }
}

const paintName = (colour) => `paint_${String(colour).padStart(2, '0')}`;
const _still = new THREE.Matrix4(), _box = new THREE.Box3(), _sphere = new THREE.Sphere();

/** The wheels of a merged car are not in the scene: where they are goes to its places. */
function placeWheels(wheels, places) {
  for (let i = 0; i < wheels.length; i++) { wheels[i].updateMatrix(); wheels[i].matrix.toArray(places, (i + 1) * 16); }
}

/** The near model in one paint as one mesh or a few (src/parted.js): part 0 the body, the others the wheels. */
function mergeCar(model, colour) {
  const near = model.near.clone(), parts = [], wheels = [];
  near.remove(...near.children.filter((o) => o.name.startsWith('shadow_')));
  near.traverse((o) => {
    const v = o.isMesh && colour >= 0 && model.variants.get(o.name), material = v && v.get(paintName(colour));
    if (material) paint(o, material);
  });
  near.updateMatrixWorld(true);
  _box.setFromObject(near).getBoundingSphere(_sphere);
  const reach = _sphere.radius + _sphere.center.length();
  for (const node of near.children) {
    const isWheel = node.name.startsWith('wheel_'), part = isWheel ? wheels.push(node) : 0, isMirrored = isWheel && node.matrixWorld.determinant() < 0;
    const back = isWheel ? node.matrixWorld.clone().invert() : null;
    node.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      if (back) o.matrixWorld.premultiply(back);
      parts.push({ mesh: o, part, isMirrored });
    });
  }
  return wheels.length < PARTS && parts.every(({ mesh }) => !Array.isArray(mesh.material)) ? { ...mergeParted(model.batch, parts), wheels, reach } : null;
}

export class TrafficView {
  /**
   * @param {THREE.Scene} scene
   * @param {string} assets the local-assets/ URL prefix
   * @param {object} manifest local-assets/vehicles/manifest.json
   * @param renderer to draw each car's body and wheels as one mesh; without it as the model's own
   */
  constructor(scene, assets, manifest, renderer = null) {
    this.renderer = renderer;
    this.scene = scene;
    this.assets = assets;
    this.types = manifest.traffic;          // by index: { glb, name, ... }
    this.models = new Map();                // type -> { near, far, lamps, variants } or a promise
    this.instances = new Map();             // car id -> instance
    this.pool = new Map();                  // key(type, colour) -> spare instances
    this.group = new THREE.Group();
    this.group.name = 'traffic';
    scene.add(this.group);
    this.drawn = 0;
  }

  model(type) {
    let m = this.models.get(type);
    if (m) return m;
    const entry = this.types[type];
    if (!entry) return null;
    m = loadGltf(this.assets + 'vehicles/' + entry.glb).then(async (gltf) => {
      const cache = new Map();
      const scenes = {};
      for (const s of gltf.scenes) scenes[s.name] = makeUnlit(s, cache);
      const variants = new Map();
      for (const [mesh, byName] of gltf.variants) {
        const u = new Map();
        for (const [name, mat] of byName) u.set(name, toUnlit(mat, true, cache));
        variants.set(mesh, u);
      }
      const fade = (mat) => { fadeIn(mat); fadeIn(blendPass(mat)); };
      for (const s of Object.values(scenes)) {
        s.traverse((o) => { if (o.isMesh) [].concat(o.material).forEach(fade); });
      }
      for (const u of variants.values()) u.forEach(fade);
      const loaded = { near: scenes.near, far: scenes.far, lamps: scenes.lamps, variants, batch: null, painted: new Map() };
      if (this.renderer && loaded.near) {
        const materials = new Set();
        loaded.near.traverse((o) => { if (o.isMesh) for (const x of [].concat(o.material)) materials.add(x); });
        for (const u of variants.values()) for (const x of u.values()) materials.add(x);
        loaded.batch = await partedAtlas(this.renderer, materials);
      }
      this.models.set(type, loaded);
      return loaded;
    });
    this.models.set(type, m);
    return m;
  }

  /** Loads every type before the run, and makes a car of each in each of its paints: all that they are drawn with, for DrawList.prepare. */
  async loadAll() {
    const meshes = [], isMerged = !!this.renderer && !HIRES;
    await Promise.all(this.types.map(async (_, type) => {
      await this.model(type);
      const model = this.models.get(type), paints = new Set();
      for (const u of model.variants.values()) for (const name of u.keys()) paints.add(+name.slice('paint_'.length));
      for (const colour of isMerged && paints.size ? paints : [-1]) {
        const inst = this.build(type, model, colour, isMerged);
        this.release(inst);
        inst.root.traverse((o) => { if (o.isMesh) meshes.push(o); });
        for (const { name, geometry } of inst.painted) {
          for (const paint of model.variants.get(name).values()) for (const material of [paint, blendPass(paint)]) if (material) meshes.push({ geometry, material });
        }
        await new Promise((resolve) => setTimeout(resolve));
      }
    }));
    return meshes;
  }

  /** A new instance of a loaded model: root > [shadow, body > [near/far parts, lamps]]. */
  build(type, model, colour, isMerged) {
    const root = new THREE.Group();
    root.name = `car_${type}`;
    const body = new THREE.Group();
    root.add(body);
    const near = model.near ? model.near.clone() : new THREE.Group();
    let merged = null;
    if (isMerged && model.batch) {
      if (!model.painted.has(colour)) model.painted.set(colour, mergeCar(model, colour));
      merged = model.painted.get(colour);
    }
    if (merged) near.remove(...near.children.filter((o) => !o.name.startsWith('shadow_')));
    const far = model.far ? model.far.clone() : new THREE.Group();
    const lamps = model.lamps ? model.lamps.clone() : new THREE.Group();
    body.add(near, far, lamps);
    const wheels = [], painted = [], shadows = [], lampSets = { near: {}, far: {} };
    for (const part of [near, far]) {
      for (const o of [...part.children]) {
        if (o.name.startsWith('wheel_')) wheels.push(o);
        else if (o.name.startsWith('shadow_')) {
          if (part === near) { root.add(o); shadows.push(o); } // the shadow stays on the ground under the body
          else o.visible = false;
          const meshes = [];
          o.traverse((m) => { if (m.isMesh) meshes.push(m); });
          meshes.forEach(shadowVolume);
        }
      }
    }
    for (const o of lamps.children) {
      const m = LAMP.exec(o.name);
      if (m) { (lampSets[m[2]][m[3]] ||= []).push(o); o.visible = false; }
    }
    let places = null;
    if (merged) {
      const { meshes, places: at, update } = partedMeshes(merged, merged.reach, FADING);
      places = at;
      _still.toArray(places);
      for (const w of merged.wheels) wheels.push(w.clone(false));
      placeWheels(wheels, places);
      update();
      near.add(...meshes);
    } else root.traverse((o) => { if (o.isMesh && model.variants.has(o.name)) painted.push(o); });
    holdStill(root, new Set([root, body, ...wheels]));
    this.group.add(root);
    return { type, root, body, near, far, lamps, wheels, painted, shadows, lampSets, wheelAngle: 0, colour: merged ? colour : null, model, places, key: this.key(type, colour) };
  }

  /** Merged cars are kept by their paint. The texture pack's paints are in the plain models (scene.js useTexturePack). */
  key(type, colour) {
    return this.renderer && !HIRES ? type * 100 + colour + 1 : -1 - type;
  }

  take(type, colour) {
    const spare = this.pool.get(this.key(type, colour));
    if (spare && spare.length) { const i = spare.pop(); i.root.visible = true; return i; }
    const model = this.models.get(type);
    if (!model || model.then) return null;      // still loading
    return this.build(type, model, colour, !HIRES);
  }

  release(inst) {
    inst.root.visible = false;
    (this.pool.get(inst.key) || this.pool.set(inst.key, []).get(inst.key)).push(inst);
  }

  /** @param {import('./dc-car.js').TrafficCar[]} cars the cars drawn this frame */
  update(cars, camera) {
    const seen = new Set();
    this.drawn = 0;
    for (const c of cars) {
      let inst = this.instances.get(c.id);
      if (inst && inst.key !== this.key(c.type, c.colour)) { this.release(inst); this.instances.delete(c.id); inst = null; }
      if (!inst) {
        const m = this.model(c.type);
        if (!m) continue;
        inst = this.take(c.type, c.colour);
        if (!inst) continue;
        inst.wheelAngle = 0;
        this.instances.set(c.id, inst);
      }
      seen.add(c.id);
      this.pose(inst, c);
      // The cable car's (P_Cable) volume showed as a grey box too: its shadow is not drawn.
      const shadowOn = this.types[c.type].name !== 'P_Cable' &&
        (!camera || inst.root.position.distanceTo(camera.position) < SHADOW_DIST);
      for (const s of inst.shadows) s.visible = shadowOn;
      this.drawn++;
    }
    for (const [id, inst] of this.instances) {
      if (!seen.has(id)) { this.release(inst); this.instances.delete(id); }
    }
  }

  pose(inst, c) {
    inst.root.position.set(c.x, c.y, c.z);
    inst.root.rotation.set(c.pitch, c.heading, c.roll, 'YXZ');
    inst.body.position.y = c.bodyY;
    inst.body.rotation.set(c.bodyPitch, 0, c.bodyRoll, 'XZY');
    const detailed = true;                // distant cars draw the detailed model too, like the close ones
    inst.near.visible = detailed;
    inst.far.visible = !detailed;
    inst.wheelAngle += 0.2 * c.speed;
    for (const w of inst.wheels) w.rotation.x = inst.wheelAngle;
    if (inst.places) placeWheels(inst.wheels, inst.places);
    const lit = detailed ? 'near' : 'far';
    for (const level of ['near', 'far']) {
      for (const idx in inst.lampSets[level]) {
        const on = level === lit && c.brake > 0.01 && idx === '2';
        for (const o of inst.lampSets[level][idx]) o.visible = on;
      }
    }
    if (inst.colour !== c.colour) {
      inst.colour = c.colour;
      for (const mesh of inst.painted) {
        const mat = c.colour >= 0 && inst.model.variants.get(mesh.name).get(paintName(c.colour));
        if (mat) paint(mesh, mat);
      }
    }
  }

  clear() {
    for (const [id, inst] of this.instances) { this.release(inst); this.instances.delete(id); }
  }
}
