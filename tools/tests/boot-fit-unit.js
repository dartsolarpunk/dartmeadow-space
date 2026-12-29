'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// Load ui/dm-boot-fit.js into a clean window shim
const W = {
  innerWidth: 390,
  innerHeight: 844,
  devicePixelRatio: 3,
  addEventListener() {},
  removeEventListener() {},
  requestAnimationFrame(cb) { return setTimeout(cb, 1); },
};
global.window = W;
require(path.resolve(__dirname, '../../ui/dm-boot-fit.js'));
const BF = W.DMBootFit;
assert(BF && typeof BF.prewarm === 'function' && typeof BF.fit === 'function' && typeof BF.watchCanvas === 'function' && typeof BF.breathe === 'function');

(async () => {
  let ok = 0;

  // 1. WebGPU compileAsync 2-arg and 3-arg
  let calls = [];
  const rGpu = {
    compileAsync(a, b, c) { calls.push([a, b, c]); return Promise.resolve(); },
  };
  await BF.prewarm(rGpu, 'scene', 'cam', { timeoutMs: 200 });
  await BF.prewarm(rGpu, 'obj', 'cam', { targetScene: 'tgt', timeoutMs: 200 });
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[0][2], undefined);
  assert.strictEqual(calls[1][2], 'tgt');
  ok += 3;

  // 2. WebGL2 / Safari fallback when compileAsync is absent
  let syncCalls = 0;
  const rGl2 = { compile() { syncCalls++; } };
  await BF.prewarm(rGl2, 'scene', 'cam', { timeoutMs: 200 });
  assert.strictEqual(syncCalls, 1);
  ok += 1;

  // 3. Hanging compileAsync bounded by timeoutMs
  const t0 = Date.now();
  const rHang = { compileAsync() { return new Promise(() => {}); } };
  await BF.prewarm(rHang, 'scene', 'cam', { timeoutMs: 35 });
  assert(Date.now() - t0 < 300, 'prewarm must not hang past timeoutMs');
  ok += 1;

  // 4. Rejecting / throwing compileAsync never rejects
  const rThrow = { compileAsync() { throw new Error('boom'); } };
  const rRej = { compileAsync() { return Promise.reject(new Error('nope')); } };
  assert.strictEqual(await BF.prewarm(rThrow, 's', 'c', { timeoutMs: 50 }), true);
  assert.strictEqual(await BF.prewarm(rRej, 's', 'c', { timeoutMs: 50 }), true);
  ok += 2;

  // 5. fit() resizes once, skips unchanged, refits on rotation or DPR change
  let sizeCalls = 0, aspectSet = 0;
  const cv = { clientWidth: 390, clientHeight: 844 };
  const rFit = {
    domElement: cv,
    setPixelRatio() {},
    setSize() { sizeCalls++; },
  };
  const cam = { aspect: 1, updateProjectionMatrix() { aspectSet++; } };
  const st = {};
  assert.strictEqual(BF.fit(rFit, cam, st, 2), true);
  assert.strictEqual(BF.fit(rFit, cam, st, 2), false);
  cv.clientWidth = 844; cv.clientHeight = 390; // iOS PWA rotation
  assert.strictEqual(BF.fit(rFit, cam, st, 2), true);
  assert.strictEqual(sizeCalls, 2);
  assert.strictEqual(aspectSet, 2);
  assert(Math.abs(cam.aspect - 844 / 390) < 1e-6);
  ok += 6;

  // 6. watchCanvas ignores <= jitterPx Android toolbar micro-jitter, fires on real resize
  let roCb = null;
  W.ResizeObserver = class {
    constructor(cb) { roCb = cb; }
    observe() {}
    disconnect() {}
  };
  const wcv = { clientWidth: 412, clientHeight: 915 };
  const seen = [];
  const unw = BF.watchCanvas(wcv, (w, h) => seen.push([w, h]), { jitterPx: 3 });
  roCb(); // initial 412x915
  wcv.clientHeight = 913; roCb(); // 2px jitter -> ignored
  wcv.clientHeight = 860; roCb(); // genuine resize -> fires
  wcv.clientWidth = 915; wcv.clientHeight = 412; roCb(); // orientation flip -> fires
  unw();
  assert.strictEqual(seen.length, 3);
  ok += 1;

  // 7. Emma_Character.glb scalp invariants (v392 carry-over)
  const glb = fs.readFileSync(path.resolve(__dirname, '../../characterassests/emma/Emma_Character.glb'));
  const jsonLen = glb.readUInt32LE(12);
  const g = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8'));
  const binOff = 20 + jsonLen + 8;
  const scalpNode = g.nodes.find((n) => n.name === 'Emma_Scalp');
  assert(scalpNode && /^[A-Za-z]+_Scalp$/.test(scalpNode.name), 'Emma_Scalp node name must match hair_strands.js:304');
  const prim = g.meshes[scalpNode.mesh].primitives[0];
  const mat = g.materials[prim.material];
  assert.strictEqual(mat.doubleSided, true, 'Emma_Scalp material must be doubleSided: true');
  assert(mat.name !== 'Emma_Skin.001', 'Emma_Scalp must not use skin material');
  const bc = mat.pbrMetallicRoughness.baseColorFactor;
  assert(bc && bc[0] < 0.08 && bc[1] < 0.08 && bc[2] < 0.08, 'Emma_Scalp cap must be dark');
  const headJi = g.skins[0].joints.findIndex((ni) => g.nodes[ni].name === 'Head');
  assert(headJi >= 0);
  const ja = g.accessors[prim.attributes.JOINTS_0];
  const wa = g.accessors[prim.attributes.WEIGHTS_0];
  const jOff = binOff + (g.bufferViews[ja.bufferView].byteOffset || 0) + (ja.byteOffset || 0);
  const wOff = binOff + (g.bufferViews[wa.bufferView].byteOffset || 0) + (wa.byteOffset || 0);
  for (let i = 0; i < ja.count; i++) {
    assert.strictEqual(glb[jOff + i * 4], headJi, `vert ${i} joint0 must be Head`);
    assert(Math.abs(glb.readFloatLE(wOff + i * 16) - 1.0) < 1e-6, `vert ${i} weight0 must be 1.0`);
  }
  ok += 6;

  console.log(`boot-fit-unit: ${ok}/${ok} OK`);
})().catch((e) => { console.error(e); process.exit(1); });
