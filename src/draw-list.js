// The game's scene drawn from what is known of it, in place of three.js's way through each mesh: that asks some hundred
// things of every one in every picture (13 of 26 ms on a Raspberry Pi 5), and nearly all the answers are the last ones.
//
// three.js still makes everything: programs, buffers, textures. A picture with something in it that is new, or changed, is
// drawn by it, and what it made is noted. A picture in which all is known is drawn here: the same meshes in the same order
// with the same settings and numbers, but only those that are others than for the mesh before are sent.
//
// Known here are unlit materials with a map at most, the arrow's Lambert material under one directional light, and wide
// lines. With anything else in view three.js draws the picture. A buffer that is written again has to say so by its usage
// (DynamicDrawUsage), or nobody looks.
import * as THREE from 'three';

const { onBeforeRender, onAfterRender } = THREE.Object3D.prototype;
const PLAIN = ['alphaMap', 'aoMap', 'bumpMap', 'displacementMap', 'emissiveMap', 'envMap', 'lightMap', 'normalMap', 'specularMap', 'gradientMap'];
// Set for a program by three.js and the same ever after, or set here on their own.
const ELSEWHERE = /^(fog|light|directional|spot|point|hemisphere|rectArea|ltc|ambientLight|probes|sun|projectionMatrix|viewMatrix|modelMatrix|modelViewMatrix|normalMatrix|cameraPosition|logDepth|isOrthographic|toneMapping|receiveShadow)/;

const _frustum = new THREE.Frustum(), _seen = new THREE.Matrix4(), _sphere = new THREE.Sphere(), _centre = new THREE.Vector4();
const _light = new THREE.Vector3(), _aim = new THREE.Vector3(), _eye = new THREE.Vector3(), _normal = new THREE.Matrix3();
const _view = new Float32Array(16), _placed = new Float32Array(16);

const opaqueOrder = (a, b) => a.group - b.group || a.order - b.order || a.material.id - b.material.id || a.z - b.z || a.id - b.id;
const seeThroughOrder = (a, b) => a.group - b.group || a.order - b.order || b.z - a.z || a.id - b.id;

/** Whether it hides whatever is behind it, all over. */
const isSolid = (m) => !m.alphaTest && !m.alphaToCoverage && m.depthTest && m.depthWrite && m.colorWrite && !m.stencilWrite;

/** Whether a world matrix leaves everything where it is: the city's do. */
const isStill = (e) => e[12] === 0 && e[14] === 0 && e[13] === 0 && e[0] === 1 && e[5] === 1 && e[10] === 1 && e[15] === 1;

export class DrawList {
  constructor(renderer) {
    this.renderer = renderer;
    this.gl = renderer.getContext();
    this.programs = new Map();      // three.js's program -> what is known of it
    this.materials = new WeakMap();
    this.geometries = new WeakMap();
    this.still = new WeakMap();
    this.planes = new Float64Array(24);
    this.items = [];                // used again for every picture
    this.opaque = [];
    this.seeThrough = [];
    this.light = null;
    this.clear = null;              // the background as WebGL has it
    this.picture = 0;
    this.isDepthFirst = false;      // what is solid is drawn twice, first without colors: then no pixel's color is calculated for nothing
    this.isColorless = false;
    this.states = 0;
    this.isAhead = false;           // WebGL has numbers that three.js does not know of
    this.own = 0;                   // pictures drawn here, and by three.js: for tests and probes
    this.others = 0;
    this.whole = renderer.render;
    const list = this;
    renderer.render = function (scene, camera) {
      if (list.isAhead) list.giveBack();
      return list.whole.call(this, scene, camera);
    };
  }

  /** Before three.js draws again: it may not go by what it remembers to have sent. */
  giveBack() {
    this.isAhead = false;
    const { depth } = this.renderer.state.buffers, isReversed = depth.getReversed(), target = this.renderer.getRenderTarget();
    this.renderer.resetState();     // which forgets both, too
    this.renderer.setRenderTarget(target);
    depth.setReversed(isReversed);
    depth.setClear(1);
    const forget = (list) => { for (const u of list) { if (u.cache) u.cache.length = 0; if (u.seq) forget(u.seq); } };
    for (const p of this.programs.values()) forget(p.uniforms.seq);
  }

  render(scene, camera) {
    if (scene.matrixWorldAutoUpdate) scene.updateMatrixWorld();
    if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
    this.opaque.length = this.seeThrough.length = 0;
    this.count = 0;
    this.light = null;
    _frustum.setFromProjectionMatrix(_seen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth);
    if (this.clear && this.gather(scene, camera.layers, 0)) this.draw(scene, camera); else this.learn(scene, camera);
  }

  /**
   * Draws these meshes once where nobody sees them: their programs are made, their buffers and textures are on the GPU,
   * and all is known here when the first of them comes into view, which took up to a tenth of a second in the middle of a drive.
   */
  prepare(scene, camera, meshes) {
    const group = new THREE.Group(), hidden = scene.children.filter((o) => o.visible && !o.isLight), done = new Map();
    for (const { geometry, material } of meshes) {
      for (const m of Array.isArray(material) ? material : [material]) {
        const known = done.get(geometry) || done.set(geometry, new Set()).get(geometry);
        if (known.has(m)) continue;
        known.add(m);
        const o = new THREE.Mesh(geometry, m);
        o.frustumCulled = false;
        group.add(o);
      }
    }
    for (const o of hidden) o.visible = false;
    scene.add(group);
    this.learn(scene, camera);
    scene.remove(group);
    for (const o of hidden) o.visible = true;
    this.renderer.clear();
  }

  // MARK: What is in view

  /** False: something in view is not known. */
  gather(o, layers, group) {
    if (!o.visible) return true;
    if (o.layers.test(layers)) {
      if (o.isGroup) group = o.renderOrder;
      else if (o.isMesh) { if (!this.add(o, group)) return false; }
      else if (o.isDirectionalLight) this.light = o;
      else if (o.isLine || o.isPoints || o.isSprite) return false;
    }
    const { children } = o;
    if (o.isStill) return this.gatherStill(o, layers, group);
    for (let i = 0, l = children.length; i < l; i++) if (!this.gather(children[i], layers, group)) return false;
    return true;
  }

  /** The same for what never moves (still.js holdForGood): where its meshes are is noted once, as numbers in a row. */
  gatherStill(root, layers, group) {
    let places = this.still.get(root);
    if (!places) {
      const { children } = root;
      if (!children.every((o) => o.isMesh && !o.children.length && o.visible && isStill(o.matrixWorld.elements))) { root.isStill = false; return this.gather(root, layers, group); }
      places = new Float64Array(children.length * 4);
      children.forEach((o, i) => {
        const { geometry } = o;
        if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
        const { center, radius } = geometry.boundingSphere;
        places.set([center.x, center.y, center.z, o.frustumCulled ? radius : Infinity], i * 4);
      });
      this.still.set(root, places);
    }
    const { planes } = _frustum, { children } = root, p = this.planes;
    for (let i = 0; i < 6; i++) { const { normal, constant } = planes[i]; p[i * 4] = normal.x; p[i * 4 + 1] = normal.y; p[i * 4 + 2] = normal.z; p[i * 4 + 3] = constant; }
    for (let i = 0, l = children.length; i < l; i++) {
      const x = places[i * 4], y = places[i * 4 + 1], z = places[i * 4 + 2], less = -places[i * 4 + 3];
      let k = 0;
      while (k < 24 && p[k] * x + p[k + 1] * y + p[k + 2] * z + p[k + 3] >= less) k += 4;
      if (k === 24 && children[i].layers.test(layers) && !this.add(children[i], group, true)) return false;
    }
    return true;
  }

  add(o, group, isInView = false) {
    const { geometry, material } = o, still = isInView || isStill(o.matrixWorld.elements);
    if (o.frustumCulled && !isInView) {
      if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
      let sphere = o.boundingSphere || geometry.boundingSphere;     // three.js, too, asks the object first
      if (!still) sphere = _sphere.copy(sphere).applyMatrix4(o.matrixWorld);
      if (!_frustum.intersectsSphere(sphere)) return true;
    }
    if (Array.isArray(material)) return false;
    if (!material.visible) return true;
    const m = this.materials.get(material);
    if (!m || m.version !== material.version || m.map !== (material.map || null) || (m.map && m.mapVersion !== m.map.version)) return false;
    const known = this.geometries.get(geometry.arraysOf || geometry), arrays = known && known.arrays.get(m.program.id);
    if (!arrays || known.index !== geometry.index) return false;
    let item = this.items[this.count];
    if (!item) item = this.items[this.count] = { o: null, geometry: null, material: null, m: null, known: null, arrays: null, group: 0, order: 0, id: 0, z: 0, still: false };
    this.count++;
    if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
    const c = _centre.copy((o.boundingSphere || geometry.boundingSphere).center);
    if (!still) c.applyMatrix4(o.matrixWorld);
    c.applyMatrix4(_seen);
    item.o = o; item.geometry = geometry; item.material = material; item.m = m; item.known = known; item.arrays = arrays;
    item.group = group; item.order = o.renderOrder; item.id = o.id; item.z = c.z; item.still = still;
    (material.transparent ? this.seeThrough : this.opaque).push(item);
    return true;
  }

  // MARK: Drawn here

  draw(scene, camera) {
    const { gl, renderer, clear } = this, { state, info } = renderer, { buffers } = state;
    this.isAhead = true;
    this.own++;
    this.picture++;
    info.render.frame++;
    if (info.autoReset) info.reset();
    buffers.color.setClear(clear[0], clear[1], clear[2], clear[3], false);
    buffers.depth.setTest(true); buffers.depth.setMask(true); buffers.color.setMask(true);
    renderer.clear(true, true, true);
    _view.set(camera.matrixWorldInverse.elements);
    this.arrays = null;
    this.state = 0;
    this.program = this.map = this.last = null;
    if (this.opaque.length > 1) this.opaque.sort(opaqueOrder);
    if (this.seeThrough.length > 1) this.seeThrough.sort(seeThroughOrder);
    if (this.isDepthFirst) {
      this.isColorless = true;
      for (const item of this.opaque) if (isSolid(item.material)) this.drawItem(item, scene, camera, 0);
      this.isColorless = false;
      this.state = 0;
      this.last = null;
      buffers.color.setMask(true);
    }
    for (const item of this.opaque) this.drawItem(item, scene, camera, 0);
    for (const item of this.seeThrough) {
      if (item.m.isTwice) { this.drawItem(item, scene, camera, 1); this.drawItem(item, scene, camera, 2); } else this.drawItem(item, scene, camera, 0);
    }
    gl.bindVertexArray(null);
    buffers.depth.setTest(true); buffers.depth.setMask(true); buffers.color.setMask(true);
    state.setPolygonOffset(false);
  }

  /** side: 1 the back alone, 2 the front alone, 0 as the material says. */
  drawItem(item, scene, camera, side) {
    const { gl, renderer } = this, { o, geometry, material, m, known } = item, p = m.program;
    if (o.onBeforeRender !== onBeforeRender) o.onBeforeRender(renderer, scene, camera, geometry, material, null);
    const range = geometry.drawRange, all = known.index ? known.index.count : geometry.attributes.position.count;
    const start = Math.max(0, range.start), count = Math.min(all, range.start + range.count) - start;
    if (count <= 0) return;
    if (known.moving) this.sendMoving(known.moving);
    // As the one before, but for the range: the city's cells.
    if (item.still && this.last === m && this.arrays === item.arrays && !side && p.isStill && !p.normal && !p.model && known.index && !geometry.isInstancedBufferGeometry) {
      gl.drawElements(gl.TRIANGLES, count, known.type, start * known.size);
      const { render } = renderer.info;
      render.calls++;
      render.triangles += count / 3;
      if (o.onAfterRender !== onAfterRender) o.onAfterRender(renderer, scene, camera, geometry, material, null);
      return;
    }
    this.last = side ? null : m;

    if (this.program !== p) {
      this.program = p;
      renderer.state.useProgram(p.program.program);
      if (p.picture !== this.picture) this.beginProgram(p, camera);
    }
    if (p.material !== m) { p.material = m; this.sendMaterial(p, m, material); }
    if (m.map && this.map !== m) { this.map = m; renderer.state.bindTexture(gl.TEXTURE_2D, m.texture, gl.TEXTURE0); }     // that is not the program's own

    // Which side is the front does not matter where both are drawn alike.
    const turned = (side || material.side !== THREE.DoubleSide) && !item.still && o.matrixWorld.determinantAffine() < 0;
    const wanted = m.state + side * 2 + (turned ? 1 : 0);
    if (this.state !== wanted) {
      this.state = wanted;
      const own = material.side;
      if (side) material.side = side === 1 ? THREE.BackSide : THREE.FrontSide;
      renderer.state.setMaterial(material, turned);
      material.side = own;
      if (this.isColorless) renderer.state.buffers.color.setMask(false);
    }

    if (item.still) {
      if (!p.isStill) { p.isStill = true; gl.uniformMatrix4fv(p.modelView, false, _view); }
    } else {
      p.isStill = false;
      const a = camera.matrixWorldInverse.elements, b = o.matrixWorld.elements;
      const a0 = a[0], a1 = a[1], a2 = a[2], a4 = a[4], a5 = a[5], a6 = a[6], a8 = a[8], a9 = a[9], a10 = a[10];
      for (let c = 0; c < 16; c += 4) {      // the last row of both is 0 0 0 1
        const x = b[c], y = b[c + 1], z = b[c + 2], w = b[c + 3];
        _placed[c] = a0 * x + a4 * y + a8 * z + a[12] * w;
        _placed[c + 1] = a1 * x + a5 * y + a9 * z + a[13] * w;
        _placed[c + 2] = a2 * x + a6 * y + a10 * z + a[14] * w;
        _placed[c + 3] = w;
      }
      gl.uniformMatrix4fv(p.modelView, false, _placed);
    }
    if (p.normal || p.model) {
      o.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, o.matrixWorld);
      if (p.normal) p.normal.setValue(gl, _normal.getNormalMatrix(o.modelViewMatrix));
      if (p.model) p.model.setValue(gl, o.matrixWorld);
    }

    if (this.arrays !== item.arrays) { this.arrays = item.arrays; gl.bindVertexArray(item.arrays); }
    let copies = 1;
    if (geometry.isInstancedBufferGeometry) {
      copies = Math.min(geometry.instanceCount, geometry._maxInstanceCount !== undefined ? geometry._maxInstanceCount : Infinity);
      if (known.index) gl.drawElementsInstanced(gl.TRIANGLES, count, known.type, start * known.size, copies); else gl.drawArraysInstanced(gl.TRIANGLES, start, count, copies);
    } else if (known.index) gl.drawElements(gl.TRIANGLES, count, known.type, start * known.size);
    else gl.drawArrays(gl.TRIANGLES, start, count);
    const { render } = renderer.info;
    render.calls++;
    render.triangles += copies * count / 3;
    if (o.onAfterRender !== onAfterRender) o.onAfterRender(renderer, scene, camera, geometry, material, null);
  }

  beginProgram(p, camera) {
    const { gl } = this, { map } = p.uniforms;
    p.picture = this.picture;
    p.material = null;       // the same one may have another color now
    p.isStill = false;
    map.projectionMatrix.setValue(gl, camera.projectionMatrix);
    if (map.viewMatrix) map.viewMatrix.setValue(gl, camera.matrixWorldInverse);
    if (map.cameraPosition) map.cameraPosition.setValue(gl, _eye.setFromMatrixPosition(camera.matrixWorld));
    if (map.logDepthBufFC) map.logDepthBufFC.setValue(gl, 2 / (Math.log(camera.far + 1) / Math.LN2));
    if (p.light && this.light) {
      _light.setFromMatrixPosition(this.light.matrixWorld).sub(_aim.setFromMatrixPosition(this.light.target.matrixWorld)).transformDirection(camera.matrixWorldInverse);
      p.light.setValue(gl, _light);
    }
  }

  sendMaterial(p, m, material) {
    const { gl } = this, { values } = m;
    if (m.isPlain) { values.diffuse.value.copy(material.color); values.opacity.value = material.opacity; }
    for (const [u, value] of m.list) u.setValue(gl, value.value);
  }

  sendMoving(moving) {
    const { gl } = this;
    for (const one of moving) {
      const { attribute } = one;
      if (one.version === attribute.version) continue;
      one.version = attribute.version;
      const { array, updateRanges } = attribute, size = array.BYTES_PER_ELEMENT;
      gl.bindBuffer(gl.ARRAY_BUFFER, one.buffer);
      if (!updateRanges.length) gl.bufferSubData(gl.ARRAY_BUFFER, 0, array);
      for (const { start, count } of updateRanges) gl.bufferSubData(gl.ARRAY_BUFFER, start * size, array, start, count);
    }
  }

  // MARK: Drawn by three.js, and noted

  learn(scene, camera) {
    const { gl, renderer } = this, direct = renderer.renderBufferDirect, fresh = new Set();
    this.others++;
    renderer.renderBufferDirect = (c, s, geometry, material, o, group) => {
      direct.call(renderer, c, s, geometry, material, o, group);
      if (s !== scene || group || Array.isArray(o.material) || !this.canDraw(o, material)) return;
      fresh.add(material);
      this.noteGeometry(geometry, renderer.properties.get(material).currentProgram);
    };
    const { matrixWorldAutoUpdate } = scene;
    scene.matrixWorldAutoUpdate = false;    // render() has seen to it
    try { renderer.render(scene, camera); } finally { renderer.renderBufferDirect = direct; scene.matrixWorldAutoUpdate = matrixWorldAutoUpdate; }
    for (const material of fresh) this.noteMaterial(material);
    this.clear = gl.getParameter(gl.COLOR_CLEAR_VALUE);
  }

  canDraw(o, m) {
    if (o.isSkinnedMesh || o.isInstancedMesh || o.isBatchedMesh || o.morphTargetInfluences || m.wireframe || m.clippingPlanes) return false;
    if (m.isLineMaterial) return !m.dashed && !m.worldUnits;
    return (m.isMeshBasicMaterial || (m.isMeshLambertMaterial && !m.map)) && PLAIN.every((name) => !m[name]);
  }

  noteGeometry(geometry, program) {
    geometry = geometry.arraysOf || geometry;      // meshes of the same arrays (static-batch.js sharedCells): what is known of one is known of all
    const { gl } = this;
    let known = this.geometries.get(geometry);
    if (!known || known.index !== geometry.index) {
      const { index } = geometry, size = index ? index.array.BYTES_PER_ELEMENT : 0;
      if (!known) geometry.addEventListener('dispose', () => this.geometries.delete(geometry));
      known = { arrays: new Map(), index, size, type: size === 4 ? gl.UNSIGNED_INT : size === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_BYTE, moving: null };
      this.geometries.set(geometry, known);
    }
    if (known.arrays.has(program.id)) return;
    known.arrays.set(program.id, gl.getParameter(gl.VERTEX_ARRAY_BINDING));
    if (known.moving) return;
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      if (attribute.usage === undefined || attribute.usage === THREE.StaticDrawUsage) continue;
      const at = gl.getAttribLocation(program.program, name);
      if (at < 0) continue;
      (known.moving ||= []).push({ attribute, buffer: gl.getVertexAttrib(at, gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING), version: attribute.version });
    }
  }

  noteMaterial(material) {
    const { properties } = this.renderer, own = properties.get(material), map = material.map || null;
    const drawn = map && properties.get(map);
    if (map && map.version > 0 && drawn.__version !== map.version) { this.materials.delete(material); return; }    // its picture is not there yet
    const { currentProgram: program, uniforms: values } = own;
    let p = this.programs.get(program);
    if (!p) {
      const uniforms = program.getUniforms(), { modelViewMatrix, normalMatrix, modelMatrix, directionalLights } = uniforms.map;
      p = { id: program.id, program, uniforms, modelView: modelViewMatrix ? modelViewMatrix.addr : null, normal: normalMatrix, model: modelMatrix, light: directionalLights && directionalLights.map[0].map.direction, material: null, picture: 0, isStill: false };
      this.programs.set(program, p);
    }
    p.material = null;
    const before = this.materials.get(material), isPlain = !material.isShaderMaterial;
    if (!before) material.addEventListener('dispose', () => { this.materials.delete(material); if (program.usedTimes <= 1) this.programs.delete(program); });
    this.materials.set(material, {
      program: p, version: own.__version, map, mapVersion: map ? map.version : 0, texture: map ? drawn.__webglTexture : null, values, isPlain,
      state: ++this.states * 8,
      isTwice: material.transparent && material.side === THREE.DoubleSide && !material.forceSinglePass,
      list: p.uniforms.seq.filter((u) => values[u.id] && !u.seq && !ELSEWHERE.test(u.id) && !(values[u.id].value && values[u.id].value.isTexture) && u.id !== 'map').map((u) => [u, values[u.id]]),
    });
  }
}
