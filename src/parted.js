// A model of parts that move against each other (a person's 16 bones) as one mesh: its parts' textures share one atlas
// (src/static-batch.js), every corner carries the number of its part, and the graphics processor puts it where that part
// is. A person was up to 25 meshes and a car some 8, each with a material of its own, and each was placed, looked at,
// sorted and drawn.
import * as THREE from 'three';
import { ATLAS_VERTEX, ATLAS_FRAGMENT, ATLAS_MAP, packTiles, mergeParts, drawKey, setLevels, decalProject, isNeverSeen, newAtlas, copyAnyTile } from './static-batch.js';

export const PARTS = 16;
const TILES_AT_ONCE = 3;    // copied before the game's next picture may come between

// The texture as the hardware reads it, one look a pixel, but inside a tile: the ring around the tile is what a repeat
// shows next, and a clamp stops half a texel before the edge. The pack's atlases have levels and need the long way.
const PART_MAP = /* glsl */`
#ifdef ATLAS_MIPMAPS
  if (vTile.z > 0.0) {
${ATLAS_MAP}
  }
#else
  if (vTile.z > 0.0) {
    vec2 inset = 0.5 / vTile.zw, u = vMapUv;
    if (vWrap.x < 0.5) u.x = fract(u.x);
    else u.x = clamp(vWrap.x < 1.5 ? u.x : 1.0 - abs(fract(u.x * 0.5) * 2.0 - 1.0), inset.x, 1.0 - inset.x);
    if (vWrap.y < 0.5) u.y = fract(u.y);
    else u.y = clamp(vWrap.y < 1.5 ? u.y : 1.0 - abs(fract(u.y * 0.5) * 2.0 - 1.0), inset.y, 1.0 - inset.y);
    diffuseColor *= textureLod(map, (vTile.xy + u * vTile.zw) / atlasSize, 0.0);
  }
#endif
`;

/** A material that draws like `sample`, from `atlas`, with each corner placed by its part's matrix in `places` (PARTS x 16 numbers); `shade` changes its shader further, under the name `shadeKey`. */
function partedMaterial(sample, atlas, places, { shade, shadeKey } = {}) {
  const m = new THREE.MeshBasicMaterial({
    map: atlas, vertexColors: true, color: 0xffffff,
    alphaTest: sample.alphaTest, alphaToCoverage: sample.alphaToCoverage, side: sample.side, transparent: sample.transparent, opacity: 1,
    depthWrite: sample.depthWrite, depthTest: sample.depthTest, blending: sample.blending,
    polygonOffset: sample.polygonOffset, polygonOffsetFactor: sample.polygonOffsetFactor, polygonOffsetUnits: sample.polygonOffsetUnits,
  });
  const decal = !shade && sample.userData.decal === true, layer = sample.userData.pull || 1, { layoutSize } = atlas.userData;
  m.userData.atlasScale = { value: atlas.image.width / layoutSize };
  setLevels(m, atlas);
  m.onBeforeCompile = (shader) => {
    shader.uniforms.atlasSize = { value: new THREE.Vector2(layoutSize, layoutSize) };
    shader.uniforms.atlasScale = m.userData.atlasScale;
    shader.uniforms.parts = { value: places };
    shader.vertexShader = `attribute float part;\nuniform mat4 parts[${PARTS}];\n` + ATLAS_VERTEX + shader.vertexShader
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n  vTile = tile;\n  vWrap = wrap;')
      .replace('#include <begin_vertex>', 'vec3 transformed = (parts[int(part)] * vec4(position, 1.0)).xyz;');
    if (decal) shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', decalProject(layer));
    shader.fragmentShader = ATLAS_FRAGMENT + shader.fragmentShader.replace('#include <map_fragment>', PART_MAP);
    if (shade) shade(shader);
  };
  m.customProgramCacheKey = () => (shade ? `parted-${shadeKey}` : decal ? `parted-decal${layer}` : 'parted');
  return m;
}

const pause = () => new Promise((resolve) => setTimeout(resolve));

/** One atlas of the textures of `materials`: what swapAtlases and scaledAtlases (the texture pack) want of a batched world. */
export async function partedAtlas(renderer, materials) {
  const sources = new Map();
  for (const { map } of materials) if (map) sources.set(map.source, map);
  const wanted = [...sources].map(([id, map]) => ({ id, width: map.image.width, height: map.image.height }));
  let atlasSize = 64, tiles = null;
  while (!tiles) {
    if (wanted.every((t) => Math.max(t.width, t.height) + 2 <= atlasSize)) {
      const packed = packTiles(wanted, atlasSize);
      if (packed.every((t) => t.atlas === 0)) tiles = packed;
    }
    if (!tiles) atlasSize *= 2;
  }
  const atlas = newAtlas(renderer, atlasSize, atlasSize, false, 'parted atlas');
  for (let i = 0; i < tiles.length; i++) {
    if (i && i % TILES_AT_ONCE === 0) await pause();
    copyAnyTile(renderer, sources.get(tiles[i].id), atlas, tiles[i], 1, true);
  }
  return { tiles, sources, atlasCount: 1, atlasSize, atlases: [atlas], drawn: [atlas], materials: [] };
}

/**
 * The meshes of a model as few: `parts` is [{ mesh, part, isMirrored }], each mesh placed by its matrixWorld in its part;
 * a mirrored part's matrix turns its faces round. The result's groups are [{ geometry, sample, renderOrder, part }] (part:
 * the only one of a see-through mesh, or -1).
 */
export function mergeParted(batch, parts) {
  const tileOf = new Map(batch.tiles.map((t) => [t.id, t])), byKey = new Map();
  for (const one of parts) {
    const { material: sample, renderOrder } = one.mesh;
    if (isNeverSeen(sample)) continue;
    // Of what is see-through it matters which comes first: each stays by itself, and is sorted by where it is.
    const key = sample.transparent ? one.mesh : `${drawKey(sample)}|${sample.userData.decal ? sample.userData.pull || 1 : 0}|${renderOrder}`;
    if (!byKey.has(key)) byKey.set(key, { sample, renderOrder, list: [] });
    byKey.get(key).list.push({ ...one, tile: sample.map ? tileOf.get(sample.map.source) : null });
  }
  const groups = [...byKey.values()].map(({ sample, renderOrder, list }) => {
    const geometry = mergeParts(list, true), part = new Uint8Array(geometry.attributes.position.count);
    const index = geometry.index.array;
    let at = 0, first = 0;
    for (const { mesh: { geometry: g }, part: number, isMirrored } of list) {
      const n = g.attributes.position.count, count = g.index ? g.index.count : n;
      part.fill(number, at, at += n);
      if (isMirrored) for (let i = first; i < first + count; i += 3) { const k = index[i]; index[i] = index[i + 1]; index[i + 1] = k; }
      first += count;
    }
    geometry.setAttribute('part', new THREE.BufferAttribute(part, 1));
    return { geometry, sample, renderOrder, part: sample.transparent ? list[0].part : -1 };
  });
  return { groups, batch, userData: {} };
}

/**
 * One more of a merged model, which reaches as far as `reach` from its first part: { meshes, places, update }. Where its
 * parts are goes into `places`, column by column; then update() says so to the meshes' spheres.
 */
export function partedMeshes(merged, reach, look) {
  const { groups, batch } = merged, places = new Float32Array(PARTS * 16), whole = new THREE.Sphere(new THREE.Vector3(), reach), single = [];
  const meshes = groups.map(({ geometry, sample, renderOrder, part }) => {
    const material = partedMaterial(sample, batch.drawn[0], places, look);
    batch.materials.push([0, material]);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.renderOrder = renderOrder;
    mesh.boundingSphere = whole;
    if (part >= 0) {
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      mesh.boundingSphere = geometry.boundingSphere.clone();
      single.push({ sphere: mesh.boundingSphere, center: geometry.boundingSphere.center, at: part * 16 });
    }
    mesh.matrixAutoUpdate = false;
    return mesh;
  });
  const update = () => {
    whole.center.set(places[12], places[13], places[14]);
    for (const { sphere, center: { x, y, z }, at } of single) {
      sphere.center.set(places[at] * x + places[at + 4] * y + places[at + 8] * z + places[at + 12],
        places[at + 1] * x + places[at + 5] * y + places[at + 9] * z + places[at + 13],
        places[at + 2] * x + places[at + 6] * y + places[at + 10] * z + places[at + 14]);
    }
  };
  return { meshes, places, update };
}

const _placed = new THREE.Matrix4();

/** `sample` itself, its texture and its own shader too, but with each corner placed by its part's matrix. */
function placedMaterial(sample, count, places, unbind) {
  const m = sample.clone();
  m.onBeforeCompile = (shader, renderer) => {
    sample.onBeforeCompile(shader, renderer);
    shader.uniforms.parts = { value: places };
    if (unbind) shader.uniforms.unbind = { value: unbind };
    shader.vertexShader = `attribute float part;\nuniform mat4 parts[${count}];\n` + (unbind
      ? 'uniform mat4 unbind;\n' + shader.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = (unbind * (parts[int(part)] * vec4(position, 1.0))).xyz;')
      : shader.vertexShader.replace('#include <project_vertex>', 'vec4 mvPosition = parts[int(part)] * vec4(transformed, 1.0);\n  gl_Position = projectionMatrix * mvPosition;'));
  };
  m.customProgramCacheKey = () => `placed${count}${unbind ? 's' : ''}-${sample.customProgramCacheKey()}`;
  return m;
}

/**
 * A model of parts as one mesh for each texture, which it keeps: for the mods' drivers, whose shaders and textures' levels
 * an atlas would change. `pieces` is [{ material, position, uv, index, part }], arrays, all with an index or none; `part` is a number
 * for all or one for each corner: where in `nodes` the object is that places it. Those of a material that draws alike go
 * together. A corner is worked out by the very steps three.js takes, so that not a pixel is another: for meshes of their
 * own by the node's place before the camera, for a skinned mesh (isSkin) by its place in the world and back.
 */
export function placedMeshes(pieces, nodes, isSkin) {
  const byKey = new Map(), places = new Float32Array(nodes.length * 16), unbind = isSkin ? new THREE.Matrix4() : null;
  for (const piece of pieces) {
    const { material: m } = piece, key = [m.map ? m.map.uuid : '', m.color.getHex(), drawKey(m), m.customProgramCacheKey()].join('|');
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(piece);
  }
  const place = function (renderer, scene, camera) {
    if (isSkin) unbind.copy(this.matrixWorld).invert();
    nodes.forEach((o, i) => (isSkin ? o.matrixWorld : _placed.multiplyMatrices(camera.matrixWorldInverse, o.matrixWorld)).toArray(places, i * 16));
  };
  // Materials are drawn in the order they were made in: so are these.
  return [...byKey.values()].sort((a, b) => a[0].material.id - b[0].material.id).map((list) => {
    const n = list.reduce((sum, p) => sum + p.position.length / 3, 0), { material } = list[0];
    const position = new Float32Array(n * 3), uv = new Float32Array(n * 2), part = new Uint8Array(n), index = [];
    let at = 0;
    for (const p of list) {
      const count = p.position.length / 3;
      if (p.index) for (const i of p.index) index.push(at + i);
      position.set(p.position, at * 3);
      if (p.uv) uv.set(p.uv, at * 2);
      if (typeof p.part === 'number') part.fill(p.part, at, at + count); else part.set(p.part, at);
      at += count;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    if (material.map) geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.setAttribute('part', new THREE.BufferAttribute(part, 1));
    if (index.length) geometry.setIndex(index);
    const mesh = new THREE.Mesh(geometry, placedMaterial(material, nodes.length, places, unbind));
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.onBeforeRender = place;
    return mesh;
  });
}
