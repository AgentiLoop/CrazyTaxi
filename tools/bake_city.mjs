// The cities ready to be drawn (src/baked-city.js): node tools/bake_city.mjs [asset-release/lowres]
// writes models/BINC1_batched.BIN and BINC2_batched.BIN, and their Brotli copies. To be run again whenever the models or
// src/static-batch.js, overlays.js or scene.js change (deploy/publish.sh does). The Crazy Box's course is not: each of its
// games shows other pieces.
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, relative } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import * as THREE from 'three';
import { loadGltf, ktx2Loader, makeUnlit } from '../src/scene.js';
import { pullOverlays } from '../src/overlays.js';
import { mergeStatic } from '../src/static-batch.js';
import { writeCity } from '../src/baked-city.js';
import { CITIES } from '../src/start.js';

const folder = process.argv[2] || 'asset-release/lowres';
const server = createServer((request, answer) => answer.end(readFileSync(join(folder, decodeURIComponent(request.url))))).listen(0, '127.0.0.1');
await new Promise((resolve) => server.on('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
globalThis.self ??= globalThis;
globalThis.ProgressEvent ??= class extends Event { constructor(type, init) { super(type); Object.assign(this, init); } };

// Of a texture only its size counts here, and where it came from.
const uris = new Map();
ktx2Loader().load = (url, onLoad) => {
  const path = new URL(url).pathname.slice(1), head = readFileSync(join(folder, path));
  const texture = new THREE.CompressedTexture([], head.readUInt32LE(20), head.readUInt32LE(24));
  uris.set(texture.image, relative('models', path));
  onLoad(texture);
};

for (const name of ['arcade', 'original']) {
  const { models, props } = CITIES[name], alphas = new Map(), roots = [];
  for (const path of [models, props]) {
    const gltf = await loadGltf(base + path), { json } = gltf.parser;
    (await gltf.parser.getDependencies('texture')).forEach((t, i) => { if (json.textures[i].extras?.alpha) alphas.set(t.image, json.textures[i].extras.alpha); });
    makeUnlit(gltf.scene);
    pullOverlays(gltf.scene);
    roots.push(gltf.scene);
  }
  const merged = mergeStatic(roots);
  const bytes = writeCity(merged, merged.tiles.map(({ id }) => ({ uri: uris.get(id.data), alpha: alphas.get(id.data) })));
  const file = join(folder, models.replace('.glb', '_batched.BIN'));
  const packed = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
  writeFileSync(file, bytes);
  writeFileSync(`${file}.br`, packed);
  console.log(`${file}: ${merged.meshes.length} meshes in ${merged.joined.length}, ${merged.tiles.length} pictures, ${(bytes.length / 1e6).toFixed(1)} MB, packed ${(packed.length / 1e6).toFixed(1)}`);
}
server.close();
