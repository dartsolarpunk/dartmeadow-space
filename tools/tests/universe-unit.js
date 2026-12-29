// tools/tests/universe-unit.js — DMUniverse 5-tier procedural hierarchy (JOTS Cosmos, Slice 3)
'use strict';
const fs = require('fs');
const path = require('path');
const U = require('../../ui/dm-universe.js');

let ok = 0, fail = 0;
function check(cond, msg) { if (cond) ok++; else { fail++; console.error('FAIL:', msg); } }

function strip(o) {
  return JSON.stringify(o, (k, v) => (typeof v === 'function' ? undefined : v));
}
function finiteDeep(o, where) {
  if (typeof o === 'number') { if (!Number.isFinite(o)) { check(false, where + ' non-finite ' + o); return; } return; }
  if (Array.isArray(o)) { o.forEach((v, i) => finiteDeep(v, where + '[' + i + ']')); return; }
  if (o && typeof o === 'object') { for (const k of Object.keys(o)) finiteDeep(o[k], where + '.' + k); }
}

// 1. Source rules
const src = fs.readFileSync(path.join(__dirname, '../../ui/dm-universe.js'), 'utf8');
check(!/Math\.PI/.test(src), 'zero Math.PI in ui/dm-universe.js');
check(!/\bTAU\b/.test(src), 'no TAU');
check(!/document\.|THREE\./.test(src), 'zero DOM / Three.js');
check(/Ported from Radical Deepscale Visible Universe Engine/.test(src), 'source attribution present');
check(/radicalCircumference/.test(src) && /FULL_TURN/.test(src), 'Radical Circumference + FULL_TURN');
check(Math.abs(U.radicalCircumference(2) - 6) < 1e-12, 'radicalCircumference(2) = 6');
check(Math.abs(U.radicalCircumference(10) - 30) < 1e-12, 'radicalCircumference(10) = 30');
check(U.HABITABLE_ATMOSPHERE_COMPOSITION === 'N₂ 77% · O₂ 21% · Ar 1% · H₂O 1%', 'habitable composition table');

// 2. Determinism across "runs" (fresh module instance vs reseeded same seed)
function snapshot() {
  const ov = U.generateUniverseOverview();
  const clusters = U.getClusterCatalog();
  const out = { ov, clusters, quads: [], gals: [], sys: [], worlds: [], charts: [], hab: null, map: null };
  clusters.slice(0, 6).forEach(cl => {
    const q = U.generateQuadrant(cl.cellId);
    out.quads.push(q);
    q.galaxies.slice(0, 3).forEach(g => {
      const gal = U.generateGalaxy(g.travelId);
      out.gals.push(gal);
      out.charts.push(U.getGalaxySystems(g.travelId));
      gal.starSystems.slice(0, 4).forEach(s => {
        const sys = U.generateStarSystem(s);
        out.sys.push(sys);
        sys.planets.forEach(p => out.worlds.push(U.generateWorldProfile(p)));
      });
    });
  });
  out.hab = U.getHabitableWorlds(12);
  out.map = U.getMapGalaxies(16);
  return strip(out);
}
const a = snapshot();
U.setSeed(U.DEFAULT_SEED);
const b = snapshot();
check(a === b, 'same seed -> identical hierarchy after cache reset');
const fresh = require('module').createRequire(__filename)('../../ui/dm-universe.js');
delete require.cache[require.resolve('../../ui/dm-universe.js')];
const U2 = require('../../ui/dm-universe.js');
check(strip(U2.generateUniverseOverview()) === strip(U.generateUniverseOverview()), 'fresh module instance -> identical overview');
check(strip(U2.getHabitableWorlds(12)) === strip(U.getHabitableWorlds(12)), 'fresh module instance -> identical habitable worlds');
U.setSeed('OTHER-SEED');
const c = snapshot();
check(c !== a, 'different seed -> different universe');
U.setSeed(U.DEFAULT_SEED);
check(snapshot() === a, 'restoring seed restores universe');

// 3. Tier 1 structure
const ov = U.generateUniverseOverview();
check(ov.cells.length === 512, 'tier 1 is 8x8x8 volumetric grid');
check(ov.clusters.length > 0 && ov.filaments.length > 0 && ov.voids.length > 0 && ov.dustClouds.length === 48, 'clusters, filaments, voids, dust clouds');
const types = new Set(ov.cells.map(x => x.regionType));
check(types.has('GALAXY_CLUSTER') && types.has('VOID_REGION'), 'region types present');
finiteDeep(ov, 'overview');

// 4. Tier 2
const clusters = U.getClusterCatalog();
check(clusters.length === ov.clusters.length, 'cluster catalog matches overview clusters');
const gtypes = new Set();
clusters.forEach(cl => {
  const gs = U.getClusterGalaxies(cl.cellId);
  check(gs.length === cl.galaxyCount && gs.length >= 14, 'cluster galaxy count ' + cl.cellId);
  gs.forEach(g => {
    gtypes.add(g.type);
    check(U.isProceduralGalaxy(g.travelId) && /^vu-[a-z0-9-]+$/.test(g.travelId), 'travel id prefix ' + g.travelId);
    check(!U.isCanonicalSystem(g.travelId), 'procedural galaxy id not canonical');
    check(['spiral', 'barred-spiral'].includes(g.type) ? (g.arms >= 2 && g.arms <= 5) : g.arms === 0, 'arm count ' + g.id);
    check(Math.abs(g.circumferenceKly - 3 * g.diameterKly) < 1e-9, 'galaxy circumference radical ' + g.id);
    check(!U.isCanonicalSystem(g.name) , 'galaxy name not canonical ' + g.name);
  });
});
check(gtypes.size >= 3, 'varied galaxy types: ' + [...gtypes].join(','));

// 5. Tier 3 + 4 + 5
const SPEC = new Set(['O', 'B', 'A', 'F', 'G', 'K', 'M']);
const seenSpec = new Set(), seenStars = new Set();
let habCount = 0, sysCount = 0;
clusters.slice(0, 8).forEach(cl => {
  U.getClusterGalaxies(cl.cellId).slice(0, 4).forEach(g => {
    const gal = U.generateGalaxy(g.id);
    check(gal.starSystems.length === 64 && gal.visitableCount === 64, 'galaxy has 64 star systems');
    check(gal.nebulae.length === 24, 'galaxy nebulae');
    finiteDeep(gal, 'galaxy');
    const charts = U.getGalaxySystems(g.travelId);
    check(charts.systems.length === 64 && charts.id === g.travelId, 'chart adapter');
    gal.starSystems.forEach((s, i) => {
      check(SPEC.has(s.spectralClass), 'spectral class ' + s.spectralClass);
      seenSpec.add(s.spectralClass);
      check(s.planetCount >= 3 && s.planetCount <= 9, 'planetCount 3..9');
      const sys = U.generateStarSystem(s);
      sysCount++;
      seenStars.add(sys.stars.length);
      check(sys.stars.length >= 1 && sys.stars.length <= 3, '1..3 host stars');
      sys.stars.forEach(st => check(SPEC.has(st.spectralClass), 'companion spectral ' + st.spectralClass));
      check(sys.planets.length >= 3 && sys.planets.length <= 9, '3..9 planets');
      check(sys.planets.length === s.planetCount, 'planet count follows galaxy ref');
      let prev = 0;
      sys.planets.forEach(p => {
        check(p.orbitAU > prev, 'orbits increase outward ' + p.id); prev = p.orbitAU;
        check(p.radiusKm > 0 && p.gravityMs2 > 0, 'positive radius/gravity');
        check(Math.abs(p.circumferenceKm - 6 * p.radiusKm) < 1e-6 * p.radiusKm + 1e-6, 'planet circumference radical');
        check(U.WORLD_STYLES.includes(p.worldStyle), 'world style ' + p.worldStyle);
        if (p.inHabitableZone) check(p.orbitAU >= sys.habitableZone.innerAU && p.orbitAU <= sys.habitableZone.outerAU, 'HZ bounds');
        if (p.habitable) {
          habCount++;
          check(p.inHabitableZone, 'habitable world is in habitable zone');
          check(p.atmosphereComposition === U.HABITABLE_ATMOSPHERE_COMPOSITION, 'habitable composition on planet');
          const w = U.generateWorldProfile(p.id);
          check(w.habitable && w.atmosphere.composition === U.HABITABLE_ATMOSPHERE_COMPOSITION && w.worldStyle === 'lush' && w.hasOcean, 'habitable world profile ' + p.id);
          check(w.seaLevelNorm === 0, 'habitable sea level');
        }
        const w = U.generateWorldProfile(p);
        check(U.WORLD_STYLES.includes(w.worldStyle) && typeof w.atmosphere.composition === 'string', 'world profile style');
        finiteDeep(w, 'world');
      });
      finiteDeep(sys, 'system');
      const chart = charts.systems[i];
      check(chart.name === sys.name && chart.bodies.length === sys.planets.length && chart.seed === (sys.seed >>> 0), 'chart matches system');
      chart.bodies.forEach(bd => check(typeof bd.type === 'string' && typeof bd.landable === 'boolean' && Number.isFinite(bd.radius), 'chart body shape'));
    });
  });
});
check(seenSpec.size >= 5, 'spectral variety ' + [...seenSpec].join(','));
check(seenStars.has(1) && seenStars.has(2) && seenStars.has(3), 'single, binary and trinary systems all occur');
check(habCount > 0, 'habitable-zone worlds exist (' + habCount + ')');
check(sysCount > 100, 'sampled systems ' + sysCount);

// 6. Habitable worlds list + map placements
const hw = U.getHabitableWorlds(12);
check(hw.length === 12, 'habitable worlds list filled');
hw.forEach(w => {
  check(w.profile.habitable && w.profile.atmosphere.composition === U.HABITABLE_ATMOSPHERE_COMPOSITION, 'habitable list composition');
  check(U.isProceduralGalaxy(w.galaxyId) && w.chart && w.chart.bodies.some(b => b.habitable), 'habitable list chart');
});
const map = U.getMapGalaxies(16);
check(map.length === 16, 'map galaxies');
map.forEach(m => {
  check(Math.hypot(m.x, m.y, m.z) >= 119999, 'map galaxy in deep field');
  check(m.r > 0 && ['spiral', 'elliptical', 'irregular'].includes(m.type), 'map galaxy def');
  check(U.galaxyName(m.id) === m.name, 'galaxyName lookup');
});

// 7. Canonical preservation
['Sol', 'sol', 'Home', 'Mars', 'Veyra', 'Solenne', 'Lumenreach', 'Bird Temple', 'BirdTemple', 'Milky Way', 'milkyway'].forEach(n => check(U.isCanonicalSystem(n), 'canonical ' + n));
['vu-c-0008-g01', 'Kepler-123', 'Arcteth-59'].forEach(n => check(!U.isCanonicalSystem(n), 'not canonical ' + n));
check(!U.isProceduralGalaxy('milkyway') && !U.isProceduralGalaxy('lumenreach') && !U.isProceduralGalaxy('andromedam31'), 'canonical galaxy ids are not procedural');

// 8. index.html wiring
const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
check(/<script src="ui\/dm-universe\.js(?:\?v=\d+)?"><\/script>/.test(html), 'index.html includes dm-universe.js (stamp-ready ?v=NNN)');
check(/DMUniverse\.isProceduralGalaxy\(galaxyId\)\) return DMUniverse\.getGalaxySystems\(galaxyId\)/.test(html), 'getGalaxySystems routes vu- ids');
check(html.includes('_ttUniverseRoots(cur)'), 'travel tree lists procedural clusters');
check(html.includes('DMUniverse.getMapGalaxies(16)'), 'galaxy map shows procedural galaxies');
check(/const ATMO_DEFAULT_AGL\s*=\s*46\s*;/.test(html), 'ATMO_DEFAULT_AGL == 46');
check(!/THREE\.LineLoop/.test(html) && !/THREE\.LineLoop/.test(src), 'zero THREE.LineLoop');
check(!/Pilot/.test(src), 'no "Pilot"');
const sw = fs.readFileSync(path.join(__dirname, '../../sw.js'), 'utf8');
check(/CACHE_NAME\s*=\s*'dartmeadow-engine-v39\d'/.test(sw), 'sw.js present');

// 9. Unique system names within every galaxy of every cluster
{
  let galaxies = 0, systems = 0, dups = 0;
  U.getClusterCatalog().forEach(cl => {
    U.getClusterGalaxies(cl.cellId).forEach(g => {
      galaxies++;
      const gal = U.generateGalaxy(g.travelId);
      const charts = U.getGalaxySystems(g.travelId);
      const seen = new Set(), seenChart = new Set();
      gal.starSystems.forEach((s, i) => {
        systems++;
        const k = s.name.toLowerCase();
        if (seen.has(k)) dups++;
        seen.add(k);
        const ck = charts.systems[i].name.toLowerCase();
        if (seenChart.has(ck)) dups++;
        seenChart.add(ck);
        if (charts.systems[i].name !== s.name) dups++;
        if (U.getSystemDef(s.id).name !== s.name) dups++;
      });
      check(seen.size === gal.starSystems.length && seenChart.size === charts.systems.length, 'unique system names in ' + g.id);
    });
  });
  check(galaxies > 500 && dups === 0, 'system names unique per galaxy across ' + galaxies + ' galaxies / ' + systems + ' systems (dups ' + dups + ')');
  // save-restore lookup by name resolves to exactly one system
  const g0 = U.getClusterGalaxies(U.getClusterCatalog()[0].cellId)[0];
  const ch0 = U.getGalaxySystems(g0.travelId);
  ch0.systems.forEach(c => check(ch0.systems.filter(x => x.name === c.name).length === 1 && U.findSystemByName(g0.travelId, c.name) === c, 'name lookup unique ' + c.name));
}

// 10. Unknown / arbitrary procedural IDs are rejected without generating or caching
{
  const before = JSON.stringify(U.cacheStats());
  const bad = ['vu-nope', 'vu-c-9999-g01', 'vu-c-0008-g99', 'vu-', 'vu-c-0008', 'C-0008-G00', 'milkyway', ''];
  bad.forEach(id => {
    check(U.generateGalaxy(id) === null, 'unknown galaxy rejected ' + id);
    check(U.getGalaxySystems(id) === null, 'unknown galaxy chart rejected ' + id);
    check(U.findSystemByName(id, 'x') === null, 'unknown galaxy name lookup rejected ' + id);
  });
  check(U.generateGalaxy(null) === null && U.generateGalaxy({}) === null, 'null/object galaxy rejected');
  ['C-0008-G01-S999', 'C-0008-G01-S000', 'abc', 'vu-c-0008-g01', 'C-9999-G01-S001'].forEach(id => check(U.generateStarSystem(id) === null && U.getSystemDef(id) === null, 'unknown system rejected ' + id));
  check(U.generateStarSystem(null) === null, 'null system rejected');
  ['C-9999', 'bogus', 'C-0008-G01', ''].forEach(id => check(U.generateQuadrant(id) === null && U.getClusterGalaxies(id).length === 0, 'unknown cell rejected ' + id));
  check(U.generateQuadrant(null) === null, 'null cell rejected');
  ['C-0008-G01-S001-P99', 'nope', 'C-0008-G01-S999-P1'].forEach(id => check(U.generateWorldProfile(id) === null, 'unknown world rejected ' + id));
  check(JSON.stringify(U.cacheStats()) === before, 'unknown IDs do not grow any cache');
}

// 11. Bounded LRU caches
{
  const ids = [];
  U.getClusterCatalog().forEach(cl => U.getClusterGalaxies(cl.cellId).forEach(g => ids.push(g.travelId)));
  ids.slice(0, 40).forEach(id => { U.generateGalaxy(id); U.getGalaxySystems(id); });
  let st = U.cacheStats();
  check(st.galaxies <= 16 && st.charts <= 16, 'galaxy/chart LRU bounded after 40 galaxies (' + st.galaxies + '/' + st.charts + ')');
  ids.slice(0, 40).forEach(id => U.getGalaxySystems(id).systems.forEach(c => U.getSystemDef(c.vuId)));
  st = U.cacheStats();
  check(st.systems <= 64, 'system LRU bounded (' + st.systems + ')');
  check(st.worlds <= 64, 'world LRU bounded (' + st.worlds + ')');
  // eviction keeps results deterministic
  const first = ids[0];
  const a1 = strip(U.getGalaxySystems(first));
  ids.slice(0, 40).forEach(id => U.getGalaxySystems(id));
  check(strip(U.getGalaxySystems(first)) === a1, 'evicted galaxy regenerates identically');
}

// 12. Map galaxy colors
U.getMapGalaxies(16).forEach(m => check(Number.isInteger(m.c) && m.c > 0, 'map galaxy has color ' + m.id));

console.log((fail ? 'FAILED ' : '') + 'universe-unit: ' + ok + ' OK, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
