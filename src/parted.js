// A model of parts that move against each other (a person's 16 bones) as one mesh: its parts' textures share one atlas
// (src/static-batch.js), every corner carries the number of its part, and the graphics processor puts it where that part
// is. A person was up to 25 meshes, each with a material of its own, and each was placed, looked at, sorted and drawn.
import * as THREE from 'three';
import { ATLAS_VERTEX, ATLAS_FRAGMENT, ATLAS_MAP, packTiles, mergeParts, drawKey, setLevels, decalProject, newAtlas, copyAnyTile } from './static-batch.js';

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

/** A material that draws like `sample`, from `atlas`, with each corner placed by its part's matrix in `places` (PARTS x 16 numbers). */
function partedMaterial(sample, atlas, places) {
  const m = new THREE.MeshBasicMaterial({
    map: atlas, vertexColors: true, color: 0xffffff,
    alphaTest: sample.alphaTest, alphaToCoverage: sample.alphaToCoverage, side: sample.side, transparent: sample.transparent, opacity: 1,
    depthWrite: sample.depthWrite, depthTest: sample.depthTest, blending: sample.blending,
    polygonOffset: sample.polygonOffset, polygonOffsetFactor: sample.polygonOffsetFactor, polygonOffsetUnits: sample.polygonOffsetUnits,
  });
  const decal = sample.userData.decal === true, layer = sample.userData.pull || 1, { layoutSize } = atlas.userData;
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
  };
  m.customProgramCacheKey = () => (decal ? `parted-decal${layer}` : 'parted');
  return m;
}

const pause = () => new Promise((resolve) => setTimeout(resolve));

/**
 * The meshes of a model as few: `parts` is [{ mesh, part }], each mesh placed by its matrixWorld in its part. Resolves to
 * { batch, groups: [{ geometry, sample, renderOrder, part }] } (part: the only one of a see-through mesh, or -1); batch is what swapAtlases and scaledAtlases (the texture pack) want.
 */
export async function mergeParted(renderer, parts) {
  const sources = new Map();
  for (const { mesh } of parts) { const { map } = mesh.material; if (map) sources.set(map.source, map); }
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
  const tileOf = new Map(tiles.map((t) => [t.id, t])), byKey = new Map();
  for (const one of parts) {
    const { material: sample, renderOrder } = one.mesh;
    // Of what is see-through it matters which comes first: each stays by itself, and is sorted by where it is.
    const key = sample.transparent ? one.mesh : `${drawKey(sample)}|${sample.userData.decal ? sample.userData.pull || 1 : 0}|${renderOrder}`;
    if (!byKey.has(key)) byKey.set(key, { sample, renderOrder, list: [] });
    byKey.get(key).list.push({ ...one, tile: sample.map ? tileOf.get(sample.map.source) : null });
  }
  const groups = [...byKey.values()].map(({ sample, renderOrder, list }) => {
    const geometry = mergeParts(list, true), part = new Uint8Array(geometry.attributes.position.count);
    let at = 0;
    for (const { mesh, part: number } of list) { const n = mesh.geometry.attributes.position.count; part.fill(number, at, at += n); }
    geometry.setAttribute('part', new THREE.BufferAttribute(part, 1));
    return { geometry, sample, renderOrder, part: sample.transparent ? list[0].part : -1 };
  });
  return { groups, userData: {}, batch: { tiles, sources, atlasCount: 1, atlasSize, atlases: [atlas], drawn: [atlas], materials: [] } };
}

/**
 * One more of a merged model, which reaches as far as `reach` from its first part: { meshes, places, update }. Where its
 * parts are goes into `places`, column by column; then update() says so to the meshes' spheres.
 */
export function partedMeshes(merged, reach) {
  const { groups, batch } = merged, places = new Float32Array(PARTS * 16), whole = new THREE.Sphere(new THREE.Vector3(), reach), single = [];
  const meshes = groups.map(({ geometry, sample, renderOrder, part }) => {
    const material = partedMaterial(sample, batch.drawn[0], places);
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
