// node tools/tests/touch-unit.js — unit tests for ui/dm-touch.js (Coral Tessera fine contact + SDF debris fields)
// and Coral-framework extensions in ui/dm-terrain-lod.js (geomorphT, snapStep, horizonWeight, heightBlend2/4).
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const DMTouch = require(path.join(root, 'ui', 'dm-touch.js'));
const TL = require(path.join(root, 'ui', 'dm-terrain-lod.js'));

let n = 0, fails = 0;
function ok(cond, msg) {
  n++;
  if (!cond) { fails++; console.log('FAIL:', msg); }
}

// ── 0. Zero-pi & attribution compliance ───────────────────────────────────────────────────────────
const touchSrc = fs.readFileSync(path.join(root, 'ui', 'dm-touch.js'), 'utf8');
const lodSrc = fs.readFileSync(path.join(root, 'ui', 'dm-terrain-lod.js'), 'utf8');
ok(!/Math\.PI|\bTAU\b/.test(touchSrc), 'dm-touch.js has no Math.PI or TAU');
ok(!/Math\.PI|\bTAU\b/.test(lodSrc), 'dm-terrain-lod.js has no Math.PI or TAU');
ok(/dartsolarpunk\/coral/.test(touchSrc), 'dm-touch.js attributes dartsolarpunk/coral');
ok(/dartsolarpunk\/coral/.test(lodSrc), 'dm-terrain-lod.js attributes dartsolarpunk/coral');
ok(/Radical Circumference/.test(lodSrc), 'dm-terrain-lod.js credits Radical Circumference');

// ── Helper: build a mock Mesh (indexed flat slab or curved dome) ──────────────────────────────────
function makeIdentityMat() {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}
function makeTranslationMat(tx, ty, tz) {
  const m = makeIdentityMat();
  m[12] = tx; m[13] = ty; m[14] = tz;
  return m;
}
function makeFlatQuadMesh(y, tx, tz) {
  // 4x4 flat top surface at y, facing +Y
  const P = new Float32Array([
    -2, y, -2,   2, y, -2,   2, y,  2,  -2, y,  2
  ]);
  const N = new Float32Array([
    0, 1, 0,   0, 1, 0,   0, 1, 0,   0, 1, 0
  ]);
  const I = new Uint16Array([0, 2, 1, 0, 3, 2]);
  return {
    visible: true,
    matrixWorld: { elements: makeTranslationMat(tx || 0, 0, tz || 0) },
    geometry: {
      attributes: {
        position: { array: P, itemSize: 3, count: 4 },
        normal: { array: N, itemSize: 3, count: 4 }
      },
      index: { array: I, count: 6 }
    }
  };
}
function makeCurvedOctaDome(radius) {
  // Upper hemisphere octant triangles with outward radial vertex normals — triggers adaptive curved patch subdivision (n > 1)
  const r = radius;
  const P = new Float32Array([
    0, r, 0,   r, 0, 0,   0, 0, r,   -r, 0, 0,   0, 0, -r
  ]);
  const N = new Float32Array([
    0, 1, 0,   1, 0, 0,   0, 0, 1,   -1, 0, 0,   0, 0, -1
  ]);
  const I = new Uint16Array([
    0, 2, 1,
    0, 3, 2,
    0, 4, 3,
    0, 1, 4
  ]);
  return {
    visible: true,
    matrixWorld: { elements: makeIdentityMat() },
    geometry: {
      attributes: {
        position: { array: P, itemSize: 3, count: 5 },
        normal: { array: N, itemSize: 3, count: 5 }
      },
      index: { array: I, count: 12 }
    }
  };
}

// ── 1. Sliced indexing, contacts, pushOut, feel on flat drawn mesh ────────────────────────────────
{
  const T = DMTouch.create();
  const slab = makeFlatQuadMesh(1.0, 0, 0);
  T.addMesh(slab, 'rock', 'chunk-a');
  const pos = { x: 0, y: 1.3, z: 0 };
  for (let i = 0; i < 10; i++) T.update(pos, 2.0);
  ok(T.covers('rock'), 'flat slab finishes sliced indexing and covers("rock")');
  ok(T.stats.live === 1, 'flat slab is live');

  const planes = new Float32Array(4 * 5);
  const cnt = T.contacts(pos, 0.5, 0.1, planes, 0, 4);
  ok(cnt === 1, 'contacts returns 1 plane on flat slab (got ' + cnt + ')');
  ok(planes[1] > 0.99, 'contact normal points +Y');
  ok(Math.abs(planes[4] - (-0.2)) < 1e-4, 'contact gap is -0.2 (got ' + planes[4] + ')');

  const ball = { x: 0.2, y: 1.25, z: -0.3 };
  const pushed = T.pushOut(ball, 0.5);
  ok(Math.abs(pushed - 0.25) < 1e-4 && Math.abs(ball.y - 1.5) < 1e-4, 'pushOut resolves sphere onto y=1.5');

  const nOut = { x: 0, y: 0, z: 0 };
  const h = T.feel({ x: 0.1, y: 1.5, z: 0.1 }, { x: 0, y: 1, z: 0 }, 1.0, 2.0, nOut);
  ok(h !== null && Math.abs(h - (-0.5)) < 1e-4 && nOut.y > 0.99, 'feel finds exact surface height -0.5 and +Y normal');

  T.clearGroup('chunk-a');
  T.update(pos, 2.0);
  ok(T.stats.live === 0 && !T.covers('rock'), 'clearGroup removes chunk meshes cleanly');
}

// ── 2. Curved PN-patch Tessera refinement on coarse sphere octant ─────────────────────────────────
{
  const T = DMTouch.create();
  const dome = makeCurvedOctaDome(2.0);
  T.addMesh(dome, 'rock', 'dome');
  const probe = { x: 0.95, y: 0.95, z: 0.95 }; // along (1,1,1)/sqrt(3) at radius ~1.645
  for (let i = 0; i < 10; i++) T.update(probe, 2.5);
  ok(T.covers('rock'), 'curved dome indexed');
  const planes = new Float32Array(4 * 5);
  const cnt = T.contacts(probe, 0.3, 0.5, planes, 0, 4);
  ok(cnt >= 1, 'curved dome yields fine contact plane');
  ok(T.stats.finest > 1, 'Tessera curved patch subdivided beyond flat triangle (finest=' + T.stats.finest + ')');
  // Flat triangle center is at radius 2/sqrt(3) ≈ 1.1547; curved patch rises well above flat triangle toward r=2
  const d = planes[3];
  ok(d > 1.45, 'curved patch surface plane rises significantly above flat triangle (D=' + d.toFixed(3) + ')');
}

// ── 3. InstancedMesh debris support ───────────────────────────────────────────────────────────────
{
  const T = DMTouch.create();
  const base = makeFlatQuadMesh(0.0, 0, 0);
  const mats = [makeTranslationMat(10, 2, 0), makeTranslationMat(-50, 2, 0)];
  const im = {
    visible: true,
    count: 2,
    matrixWorld: { elements: makeIdentityMat() },
    geometry: base.geometry,
    getMatrixAt(i, out) { out.fromArray(mats[i], 0); }
  };
  T.addInstanced(im, 2, 'debris', 'belt');
  const near0 = { x: 10, y: 2.3, z: 0 };
  for (let i = 0; i < 10; i++) T.update(near0, 2.0);
  ok(T.stats.live === 1, 'InstancedMesh culls far instance and keeps near instance live');
  const pushed = T.pushOut(near0, 0.5, 'debris');
  ok(Math.abs(pushed - 0.2) < 1e-4 && Math.abs(near0.y - 2.5) < 1e-4, 'InstancedMesh pushOut resolves debris contact');
}


// ── 3b. BatchedMesh r185 contract (.fromArray, .copy, and me.matrixWorld) ─────────────────────────
{
  const T = DMTouch.create();
  const base = makeFlatQuadMesh(0.0, 0, 0);
  const instMat = makeTranslationMat(3, 1, 0);
  const batchWorld = makeTranslationMat(20, 4, 0); // combined world position = (23, 5, 0)
  const sp = { center: { x: 0, y: 0, z: 0 }, radius: 3.0 };
  const batch = {
    visible: true,
    matrixWorld: { elements: batchWorld },
    geometry: base.geometry,
    getGeometryIdAt() { return 0; },
    getGeometryRangeAt() { return { indexStart: 0, indexCount: 6 }; },
    getBoundingSphereAt(id, target) { target.copy(sp); return target; },
    getMatrixAt(i, out) { out.fromArray(instMat, 0); return out; }
  };
  T.addBatch(batch, 1, null, 'tree', 'forest');
  const near = { x: 23, y: 5.3, z: 0 };
  for (let i = 0; i < 10; i++) T.update(near, 2.0);
  ok(T.stats.live === 1 && T.covers('tree'), 'BatchedMesh applies matrixWorld and passes r185 fromArray/copy');
  const pushed = T.pushOut(near, 0.5, 'tree');
  ok(Math.abs(pushed - 0.2) < 1e-4 && Math.abs(near.y - 5.5) < 1e-4, 'BatchedMesh pushOut resolves in world space (y=5.5, got ' + near.y.toFixed(3) + ')');
}

// ── 4. Coral SDF field rock/sea-stack collider ────────────────────────────────────────────────────
{
  const T = DMTouch.create();
  // Sphere SDF centered at (0, 3, 0), radius 2
  T.addField({
    tag: 'rock',
    group: 'stack-1',
    c: { x: 0, y: 3, z: 0 },
    r: 2.2,
    box: [-2.2, 0.8, -2.2, 2.2, 5.2, 2.2],
    dist: (x, y, z) => Math.hypot(x, y - 3, z) - 2.0,
    climbable: true
  });
  const p = { x: 0, y: 5.1, z: 0 }; // 0.1 outside sphere of r=2 (surface at y=5)
  T.update(p, 2.0);
  ok(T.stats.liveFields === 1, 'SDF field is live');
  const pushed = T.pushOut(p, 0.5, 'rock');
  ok(Math.abs(pushed - 0.4) < 1e-2 && Math.abs(p.y - 5.5) < 1e-2, 'SDF pushOut lifts sphere to y=5.5 (got ' + p.y.toFixed(3) + ')');
  const nOut = { x: 0, y: 0, z: 0 };
  const h = T.feel({ x: 0, y: 5.6, z: 0 }, { x: 0, y: 1, z: 0 }, 0.5, 2.0, nOut, 'rock');
  ok(h !== null && Math.abs(h - (-0.6)) < 0.03 && nOut.y > 0.99, 'SDF feel finds sea-stack top and +Y normal');
  T.clearGroup('stack-1');
  T.update(p, 2.0);
  ok(T.stats.fields === 0 && T.stats.liveFields === 0, 'clearGroup removes SDF field');
}

// ── 5. DMTerrainLod Coral extensions (geomorphT, snapStep, horizonWeight, heightBlend2/4) ────────
{
  // Monotonicity & continuity of geomorphT (no hard rings)
  let prev = -1;
  for (let d = 0; d <= 120; d += 1) {
    const g = TL.geomorphT(d, 100, 0.25);
    ok(g >= prev - 1e-12 && g >= 0 && g <= 1, 'geomorphT monotonic in [0,1] at d=' + d);
    if (d > 0) ok(g - prev < 0.08, 'geomorphT has no hard step at d=' + d);
    prev = g;
  }
  ok(TL.geomorphT(70, 100, 0.25) === 0 && TL.geomorphT(100, 100, 0.25) === 1, 'geomorphT endpoints exact');
  ok(TL.snapStep(13.4, 4) === 12 && TL.snapStep(14.1, 4) === 16, 'snapStep snaps to coarse grid');

  // horizonWeight continuity
  let hp = -1;
  for (let d = 0; d <= 1000; d += 10) {
    const w = TL.horizonWeight(d, 1000, 0.75, 0.875);
    ok(w >= hp - 1e-12 && w >= 0 && w <= 1, 'horizonWeight monotonic at d=' + d);
    hp = w;
  }
  ok(TL.horizonWeight(750, 1000) === 0 && TL.horizonWeight(875, 1000) === 1, 'horizonWeight endpoints exact');

  // heightBlend2 / heightBlend4
  ok(TL.heightBlend2(0.2, 0.9, 0.5, 0.5, 0.08) === 1, 'heightBlend2 picks taller crevice/bump cleanly');
  ok(TL.heightBlend2(0.9, 0.2, 0.5, 0.5, 0.08) === 0, 'heightBlend2 keeps dominant layer 0');
  const out4 = new Float32Array(4);
  TL.heightBlend4(0.3, 0.85, 0.82, 0.1, 0.25, 0.25, 0.25, 0.25, 0.08, out4);
  const sum4 = out4[0] + out4[1] + out4[2] + out4[3];
  ok(Math.abs(sum4 - 1) < 1e-5 && out4[1] > out4[2] && out4[0] === 0 && out4[3] === 0, 'heightBlend4 sums to 1 and favors highest layers');
}

if (fails) {
  console.error('touch-unit FAILED (' + fails + '/' + n + ')');
  process.exit(1);
}
console.log('touch-unit OK (' + n + ' checks)');
