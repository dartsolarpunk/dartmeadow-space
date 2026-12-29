// (Cosmos Slice 2) DMCelestials: determinism, no pi, finite sweeps, phase extremes, horizon, zero allocations, Low slot cap.
//   node --expose-gc tools/tests/celestials-unit.js
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '../..');
const src = fs.readFileSync(path.join(ROOT, 'ui/dm-celestials.js'), 'utf8');
const Capi = require('../../ui/dm-celestials.js');
let n = 0;
const ok = (c, m) => { assert(c, m); n++; };

ok(!/Math\.PI/.test(src), 'zero Math.PI in ui/dm-celestials.js');
ok(!/LineLoop/.test(src), 'no THREE.LineLoop');
ok(/Ported from Radical Deepscale Visible Universe Engine/.test(src), 'Visible Universe attribution');
ok(/Radical Circumference/.test(src), 'Radical Circumference attribution');
ok(Math.abs(Capi.radicalCircumference(2) - 6) < 1e-12, 'radical circumference of diameter 2 is 6');

function snap(C) {
  return {
    count: C.count,
    dir: Array.from(C.dir), col: Array.from(C.col), angR: Array.from(C.angR),
    phase: Array.from(C.phase), litDir: Array.from(C.litDir), vis: Array.from(C.vis),
    kind: C.kind.slice(),
    gal: C.galaxies.map((g) => [g.dx, g.dy, g.dz, g.kind, g.size]),
    neb: C.nebulae.map((g) => [g.dx, g.dy, g.dz, g.size]),
  };
}
function finite(C) {
  for (let i = 0; i < C.count; i++) {
    const i3 = i * 3;
    const vals = [C.dir[i3], C.dir[i3 + 1], C.dir[i3 + 2], C.col[i3], C.col[i3 + 1], C.col[i3 + 2], C.angR[i], C.phase[i], C.litDir[i3], C.litDir[i3 + 1], C.litDir[i3 + 2], C.vis[i]];
    if (!vals.every(Number.isFinite)) return false;
    const L = Math.hypot(C.dir[i3], C.dir[i3 + 1], C.dir[i3 + 2]);
    if (Math.abs(L - 1) > 1e-4) return false;
    if (C.phase[i] < -1e-6 || C.phase[i] > 1 + 1e-6) return false;
    if (C.vis[i] < -1e-6 || C.vis[i] > 1 + 1e-6) return false;
  }
  return true;
}

const inp = {
  timeDays: 12.5, lat: 18, lon: -40, sunX: 0.2, sunY: 0.7, sunZ: -0.4, tier: 'high',
  live: false, bodies: null, nBodies: 0, vx: 0, vy: 0, vz: 0,
  qx: 0, qy: 0, qz: 0, qw: 1, hx: 0, hy: 0, hz: 0, hostIndex: -1, hasQ: false, seed: 424242,
};

const A = Capi.create({ seed: 424242 });
const B = Capi.create({ seed: 424242 });
A.update(inp); B.update(inp);
ok(JSON.stringify(snap(A)) === JSON.stringify(snap(B)), 'same seed/time -> identical positions, phases, backdrop');
ok(A.count >= 2 && A.count <= Capi.MAX_BODIES, 'fallback fills moons/siblings, count=' + A.count);
ok(finite(A), 'fallback outputs finite and unit directions');
const kinds = new Set(A.kind.slice(0, A.count));
ok(kinds.has('moon'), 'fallback includes a moon');

const D = Capi.create({ seed: 99 });
D.update(Object.assign({}, inp, { seed: 99 }));
ok(JSON.stringify(D.galaxies.map((g) => g.dx)) !== JSON.stringify(A.galaxies.map((g) => g.dx)), 'different seeds give different backdrops');

// full 24h and multi-day sweeps
let sweepOk = true;
for (let h = 0; h <= 24 * 8; h++) {
  inp.timeDays = h / 24;
  inp.lon = (h * 15) % 360 - 180;
  A.update(inp);
  if (!finite(A)) sweepOk = false;
}
ok(sweepOk, 'finite across 8 days of hourly samples');

// live geometry phase extremes. Identity rotation: open space == drawn frame, +Y up.
const bodies = [
  { px: 0, py: 0, pz: 0, radius: 10, color: 0x888888, moon: false, rings: false, parent: -1, star: true, skip: false },
  { px: 100, py: 0, pz: 0, radius: 6, color: 0x3366aa, moon: false, rings: false, parent: -1, star: false, skip: false },
  { px: 0, py: 0, pz: 0, radius: 2, color: 0xcccccc, moon: true, rings: false, parent: 1, star: false, skip: false },
];
const live = {
  timeDays: 0, lat: 0, lon: 0, sunX: 0, sunY: 1, sunZ: 0, tier: 'high',
  live: true, bodies, nBodies: 3, vx: 100, vy: 8, vz: 0,
  qx: 0, qy: 0, qz: 0, qw: 1, hx: 0, hy: 0, hz: 0, hostIndex: 1, hasQ: true, seed: 7,
};
const L = Capi.create({ seed: 7 });

// opposition: moon opposite the star as seen from the host. Host at x=100. Star at origin, so star is -X from host.
// Full moon when moon is further +X, opposite the star. Viewer near host.
bodies[2].px = 130; bodies[2].py = 0; bodies[2].pz = 0;
live.vx = 100; live.vy = 6; live.vz = 0;
L.update(live);
ok(L.count >= 1 && L.kind[0] === 'moon', 'live host moon is listed first, kind=' + L.kind[0]);
ok(L.phase[0] > 0.95, 'opposition = full ~1, phase=' + L.phase[0].toFixed(3));

// conjunction: moon between host and star, new
bodies[2].px = 78; bodies[2].py = 0; bodies[2].pz = 0;
L.update(live);
ok(L.phase[0] < 0.08, 'conjunction = new ~0, phase=' + L.phase[0].toFixed(3));

// quadrature: moon off to +Z of host
bodies[2].px = 90; bodies[2].py = 0; bodies[2].pz = 30;
live.vy = 0;
L.update(live);
ok(Math.abs(L.phase[0] - 0.5) < 0.08, 'quadrature ~0.5, phase=' + L.phase[0].toFixed(3));

// horizon: put moon below the viewer so local y is negative. Identity frame, viewer above host? 
// Place moon far below viewer.
bodies[2].px = 100; bodies[2].py = -40; bodies[2].pz = 0;
live.vx = 100; live.vy = 6; live.vz = 0;
L.update(live);
ok(L.dir[1] < -0.2, 'moon direction is below horizon, y=' + L.dir[1].toFixed(3));
ok(L.vis[0] < 0.05, 'below-horizon body is masked, vis=' + L.vis[0].toFixed(3));

bodies[2].py = 46;
L.update(live);
ok(L.dir[1] > 0.2 && L.vis[0] > 0.9, 'above-horizon body is visible, vis=' + L.vis[0].toFixed(3));

// Low-tier slot caps
const many = [{ px: 0, py: 0, pz: 0, radius: 8, color: 0xffffff, moon: false, rings: false, parent: -1, star: true, skip: false }];
for (let i = 0; i < 8; i++) many.push({ px: 40 + i * 18, py: 10, pz: 12, radius: 3, color: 0xaabbcc, moon: false, rings: i === 2, parent: -1, star: false, skip: false });
const capIn = Object.assign({}, live, { bodies: many, nBodies: many.length, hostIndex: -1, tier: 'high', vx: 0, vy: 30, vz: 0 });
const Hi = Capi.create({ seed: 3 });
Hi.update(capIn);
ok(Hi.count === Capi.MAX_BODIES, 'high tier uses up to MAX_BODIES, count=' + Hi.count);
capIn.tier = 'low';
Hi.update(capIn);
ok(Hi.count <= Capi.LOW_BODIES && Hi.slotCap === Capi.LOW_BODIES, 'Low tier caps body slots at ' + Capi.LOW_BODIES + ', count=' + Hi.count);

// zero allocations in hot update: object identity of buffers stays, and heap does not grow
const dirRef = L.dir, colRef = L.col, kindRef = L.kind, galRef = L.galaxies;
live.tier = 'medium';
for (let i = 0; i < 200; i++) { live.timeDays = i * 0.01; L.update(live); }
if (global.gc) global.gc();
const h0 = process.memoryUsage().heapUsed;
for (let i = 0; i < 4000; i++) { live.timeDays = i * 0.003; bodies[2].pz = Math.sin(i * 0.01) * 20; L.update(live); }
if (global.gc) global.gc();
const h1 = process.memoryUsage().heapUsed;
ok(L.dir === dirRef && L.col === colRef && L.kind === kindRef && L.galaxies === galRef, 'hot update reuses preallocated buffers');
const grew = h1 - h0;
ok(!global.gc || grew < 512 * 1024, 'heap growth across 4000 updates is small (' + grew + ' bytes)' + (global.gc ? '' : ' [gc unavailable, identity check is the gate]'));

// sky integration present and graceful
const sky = fs.readFileSync(path.join(ROOT, 'ui/dm-sky.js'), 'utf8');
ok(/DMCelestials/.test(sky), 'dm-sky.js integrates DMCelestials');
ok(/Ported from dartsolarpunk\/coral/.test(sky), 'coral attribution in dm-sky.js');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
ok(html.indexOf('ui/dm-celestials.js') >= 0 && html.indexOf('ui/dm-celestials.js') < html.indexOf('ui/dm-sky.js'), 'celestials script loads beside dm-sky.js');
ok(/const ATMO_DEFAULT_AGL\s*=\s*46/.test(html), 'ATMO_DEFAULT_AGL == 46');


// regression: 42+ gathered bodies, unknown host, normalized galaxies, sky UV / depth / horizon
{
  const big = [{ px: 0, py: 0, pz: 0, radius: 8, color: 0xffffff, moon: false, rings: false, parent: -1, star: true, skip: false }];
  for (let i = 0; i < 46; i++) big.push({ px: 30 + i * 7, py: 18, pz: 9, radius: 2, color: 0xaabbcc, moon: i % 5 === 0, rings: false, parent: 1, star: false, skip: false });
  ok(big.length >= 42, 'fixture has 42+ bodies (' + big.length + ')');
  const skySrc = fs.readFileSync(path.join(ROOT, 'ui/dm-sky.js'), 'utf8');
  ok(/for \(let i = 0; i < 64; i\+\+\) recs\.push/.test(skySrc), 'gather pool holds 64 bodies so Sol (42) is not truncated');
  ok(/uv\(\)\.sub\(0\.5\)\.mul\(4\.4\)/.test(skySrc) && !/uv\(\)\.sub\(0\.5\)\.mul\(2\.2\)/.test(skySrc), 'moon UV spans [-2.2, 2.2] so r = 1 matches angR and rings fit');
  ok(/ringBand/.test(skySrc.slice(skySrc.indexOf('matM.opacityNode'), skySrc.indexOf('matM.opacityNode') + 900)), 'rings contribute to opacityNode');
  ok(/depthWrite: false, depthTest: true \}\)/.test(skySrc), 'moon quads do not write depth');
  ok(/Uu\.day\.mul\(Uu\.atm\)/.test(skySrc), 'daytime crescent limb uses day and atmos');
  ok(/positionWorld\.sub\(W\.cameraPosition\)/.test(skySrc), 'nebula horizon uses camera-relative up');
  ok(/W\.step\(W\.float\(k \+ 0\.5\), BU\.nNeb\)/.test(skySrc), 'Low-tier nebula gate is a hard step');

  const U = Capi.create({ seed: 11 });
  const uin = Object.assign({}, live, { bodies: big, nBodies: big.length, hostIndex: 1, tier: 'high', vx: 30, vy: 22, vz: 9 });
  U.update(uin);
  ok(U.count > 0 && U.count <= Capi.MAX_BODIES, '42+ body list still projects visible slots, count=' + U.count);
  let moons = 0;
  for (let i = 0; i < U.count; i++) if (U.kind[i] === 'moon') moons++;
  ok(moons >= 1, 'host moons are kept when the host is indexed, moons=' + moons);

  uin.hostIndex = -1;
  U.update(uin);
  let stray = 0;
  for (let i = 0; i < U.count; i++) if (U.kind[i] === 'moon') stray++;
  ok(stray === 0, 'hostIndex < 0 does not accept gathered moons, moons=' + stray);

  let galOk = true;
  for (const seed of [1, 7, 99, 424242, 1234567]) {
    const Gset = Capi.create({ seed });
    Gset.update(Object.assign({}, inp, { seed, live: false }));
    for (const g of Gset.galaxies) {
      const L = Math.hypot(g.dx, g.dy, g.dz);
      if (Math.abs(L - 1) > 1e-5) galOk = false;
    }
  }
  ok(galOk, 'galaxy directions are unit length');
}

console.log('celestials-unit', n, 'OK');
