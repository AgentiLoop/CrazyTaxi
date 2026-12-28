import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { mergeStatic } from '../src/static-batch.js';
import { writeCity, readCity } from '../src/baked-city.js';

test('a baked city is what mergeStatic made: every array, range and material', () => {
  const root = new THREE.Group(), picture = (width) => { const t = new THREE.Texture({ width, height: 8 }); t.wrapS = THREE.RepeatWrapping; return t; };
  const maps = [picture(8), picture(16)];
  for (let i = 0; i < 12; i++) {
    const material = new THREE.MeshBasicMaterial({ map: maps[i % 2], transparent: i % 3 === 0, side: i % 4 ? THREE.FrontSide : THREE.DoubleSide, opacity: i % 3 ? 1 : 0.5 });
    if (i % 5 === 0) material.userData.decal = true;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1 + i, 2, 3), material);
    mesh.position.set(i * 1000, i / 3, -i * 700);
    root.add(mesh);
  }
  const merged = mergeStatic([root]), textures = merged.tiles.map((_, i) => ({ uri: `${i}.ktx2`, alpha: 'mask' }));
  const read = readCity(writeCity(merged, textures).buffer);
  assert.equal(read.from, 12);
  assert.deepEqual(read.textures, textures);
  assert.deepEqual(read.tiles, merged.tiles.map(({ id, ...place }) => place));
  assert.deepEqual(read.materials, JSON.parse(JSON.stringify(merged.materials)));
  assert.ok(merged.joined.some((one) => one.order) && merged.joined.some((one) => !one.order));
  assert.equal(read.joined.length, merged.joined.length);
  merged.joined.forEach(({ geometry, ranges, ...rest }, i) => {
    const { geometry: g, ranges: r, ...others } = read.joined[i];
    assert.deepEqual(others, rest);
    assert.deepEqual(r, ranges);
    assert.deepEqual(g.index.array, geometry.index.array);
    assert.deepEqual(Object.keys(g.attributes), Object.keys(geometry.attributes));
    for (const [name, a] of Object.entries(geometry.attributes)) {
      assert.deepEqual(g.attributes[name].array, a.array);
      assert.equal(g.attributes[name].itemSize, a.itemSize);
    }
  });
});
