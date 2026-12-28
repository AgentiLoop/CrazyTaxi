// A city as mergeStatic (static-batch.js) makes it, in a file. The city is some 14,000 meshes that are read, looked through
// for overlays, merged and thrown away; it is the same city every time, and a slow computer needed 25 s for it. So
// tools/bake_city.mjs does it once, with the very same code, and here only the textures are loaded and the atlas made.
//
// The file: the length of the JSON, the JSON, and behind it, each at a multiple of 4, the arrays it tells of.
import * as THREE from 'three';
import { drawStatic } from './static-batch.js';
import { bakedTextures } from './scene.js';

const ARRAYS = { Float32Array, Uint32Array, Uint16Array, Uint8Array };

/** The file's bytes. `textures`: [{ uri, alpha }], one for each of merged.tiles, the uri from the models' folder on. */
export function writeCity(merged, textures) {
  const arrays = [];
  let place = 0;
  const put = (array) => {
    const at = place;
    arrays.push([at, array]);
    place += Math.ceil(array.byteLength / 4) * 4;
    return { kind: array.constructor.name, at, length: array.length };
  };
  const { tiles, atlasCount, atlasSize, materials, meshes } = merged;
  const text = JSON.stringify({
    atlasCount, atlasSize, materials, textures, from: meshes.length,
    tiles: tiles.map(({ atlas, x, y, width, height }) => ({ atlas, x, y, width, height })),
    joined: merged.joined.map(({ geometry, ranges, ...rest }) => ({
      ...rest,
      ranges: ranges.map(({ start, count, first, sphere }) => ({ start, count, first, sphere: [...sphere.center.toArray(), sphere.radius] })),
      index: put(geometry.index.array),
      attributes: Object.entries(geometry.attributes).map(([name, a]) => ({ name, itemSize: a.itemSize, normalized: a.normalized, ...put(a.array) })),
    })),
  });
  const head = new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 4) * 4)), all = new Uint8Array(4 + head.length + place);
  new DataView(all.buffer).setUint32(0, head.length, true);
  all.set(head, 4);
  for (const [at, array] of arrays) all.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), 4 + head.length + at);
  return all;
}

/** What writeCity was given, but for the meshes; its arrays are the file's own. The tiles have no id yet. */
export function readCity(buffer) {
  const length = new DataView(buffer).getUint32(0, true), city = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length)));
  const take = ({ kind, at, length: count }) => new ARRAYS[kind](buffer, 4 + length + at, count);
  city.joined = city.joined.map(({ index, attributes, ranges, ...rest }) => {
    const geometry = new THREE.BufferGeometry();
    for (const a of attributes) geometry.setAttribute(a.name, new THREE.BufferAttribute(take(a), a.itemSize, a.normalized));
    geometry.setIndex(new THREE.BufferAttribute(take(index), 1));
    return { ...rest, geometry, ranges: ranges.map(({ sphere: [x, y, z, radius], ...range }) => ({ ...range, sphere: new THREE.Sphere(new THREE.Vector3(x, y, z), radius) })) };
  });
  return city;
}

/** The city at `url`, or null if there is no such file: { city, textures }, for drawCity. */
export async function loadCity(url, onProgress) {
  const answer = await fetch(url);
  if (!answer.ok) return null;
  const city = readCity(await answer.arrayBuffer()), folder = url.slice(0, url.lastIndexOf('/') + 1), byUri = new Map();
  onProgress();
  const loaded = await bakedTextures(city.textures.filter(({ uri }) => !byUri.has(uri) && byUri.set(uri, byUri.size)).map(({ uri, alpha }) => ({ uri: folder + uri, alpha })));
  const taken = new Set();
  // The city and its set objects have some pictures both: a tile for each, as if there were two.
  const textures = city.textures.map(({ uri }) => {
    const n = byUri.get(uri), texture = loaded[n];
    if (!taken.has(n)) { taken.add(n); return texture; }
    const other = texture.clone();
    other.source = new THREE.Source(texture.source.data);
    return other;
  });
  return { city, textures };
}

/** Draws it: batchStatic's group, and `gltf`, what packBatched wants of the models it was made of. */
export function drawCity(scene, { city, textures }, renderer) {
  city.tiles.forEach((tile, i) => { tile.id = textures[i].source; });
  const json = { textures: city.textures.map((_, source) => ({ source })), images: city.textures.map(({ uri }) => ({ uri })) };
  return {
    batched: drawStatic(scene, city, new Map(textures.map((t) => [t.source, t])), renderer),
    gltf: { parser: { json, getDependencies: async () => textures } },
  };
}
