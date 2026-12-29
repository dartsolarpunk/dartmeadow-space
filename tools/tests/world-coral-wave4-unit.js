#!/usr/bin/env node
/* Unit tests for Wave 4 Global Canonical & Procedural World Polish (ui/dm-world-coral.js +
 * Watcher Slice 2 polish in ui/dm-underwater.js & ui/dm-weather.js + surgical index.html wiring).
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const WC = require(path.join(ROOT, 'ui/dm-world-coral.js'));
const Touch = require(path.join(ROOT, 'ui/dm-touch.js'));
const Weather = require(path.join(ROOT, 'ui/dm-weather.js'));
const Underwater = require(path.join(ROOT, 'ui/dm-underwater.js'));
const WildAI = require(path.join(ROOT, 'ui/dm-wild-ai.js'));
const Settlements = require(path.join(ROOT, 'ui/dm-settlements.js'));
const Lighting = require(path.join(ROOT, 'ui/dm-coral-lighting.js'));
const TerrainLod = require(path.join(ROOT, 'ui/dm-terrain-lod.js'));

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) pass++;
  else { fail++; console.error('FAIL:', msg); }
}

// 1. Source hygiene & attribution gates
{
  const files = ['ui/dm-world-coral.js', 'ui/dm-underwater.js', 'ui/dm-weather.js'];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    ok(!/Math\.PI|\bTAU\b|3\.1415|6\.2831/.test(src), rel + ': zero pi/tau literals');
    ok(!/\bPilot\b/.test(src), rel + ': zero Pilot string');
    ok(!/THREE\.LineLoop/.test(src), rel + ': zero THREE.LineLoop');
    ok(/dartsolarpunk\/coral/.test(src), rel + ': dartsolarpunk/coral attribution present');
  }
}

// 2. getWorldProfile across canonical_home (Solenne 475), canonical worlds, and procedural worlds/asteroids
{
  const solenne = { name: 'Solenne', seed: 475, home: true };
  const snapSol = JSON.stringify(solenne);
  for (const tier of ['low', 'med', 'high', 'ultra']) {
    const p = WC.getWorldProfile(solenne, tier);
    ok(p.worldKind === 'canonical_home', 'Solenne classified as canonical_home (' + tier + ')');
    ok(p.seed === 475, 'Solenne seed 475 preserved (' + tier + ')');
    ok(p.qualityTier === tier, 'tier normalized: ' + tier);
    ok(p.textures.diffuseRes >= 512 && p.textures.specularRes >= 256 && p.textures.normalRes >= 512 && p.textures.deformRes >= 256, 'Solenne texture map resolutions valid (' + tier + ')');
    ok(p.textures.usesHeightBlend === true && p.textures.heightBlendDepth > 0, 'Solenne heightBlendDepth valid (' + tier + ')');
    ok(p.water.hasOcean === true && p.water.caustics.enabled === true && p.water.caustics.intensity > 0, 'Solenne ocean & caustics enabled (' + tier + ')');
    ok(p.water.waterRefract.enabled === true && p.water.underwaterShafts.enabled === true, 'Solenne water refract & shafts enabled (' + tier + ')');
    ok(p.crystal.crystalRefract.enabled === true && p.crystal.crystalRefract.ior > 1.3, 'Solenne crystal refract enabled (' + tier + ')');
    const expSsr = tier === 'low' ? 0 : (tier === 'med' ? 12 : 24);
    ok(p.water.waterReflect.ssrSteps === expSsr, 'Solenne water SSR steps ' + expSsr + ' (' + tier + ')');
    ok(p.crystal.crystalReflect.ssrSteps === expSsr, 'Solenne crystal SSR steps ' + expSsr + ' (' + tier + ')');
    ok(p.weather.auto === true && p.weather.hasAtmo === true && p.weather.allowed.includes('Storm'), 'Solenne lush weather (' + tier + ')');
    ok(p.protections.protectSolenneMansion === true && p.protections.preserveBirdTemple === true && p.protections.preserveBtAtlases === true, 'Solenne protections intact (' + tier + ')');
  }
  ok(JSON.stringify(solenne) === snapSol, 'getWorldProfile never mutates body');

  // Verify tier progression (low <= med <= high <= ultra)
  const pL = WC.getWorldProfile(solenne, 'low');
  const pM = WC.getWorldProfile(solenne, 'medium');
  const pH = WC.getWorldProfile(solenne, 'high');
  const pU = WC.getWorldProfile(solenne, 'ultra');
  ok(pM.qualityTier === 'med', 'medium normalizes to med');
  ok(pL.textures.diffuseRes < pM.textures.diffuseRes && pM.textures.diffuseRes < pH.textures.diffuseRes, 'diffuseRes scales low < med < high');
  ok(pL.textures.specularRes < pM.textures.specularRes && pM.textures.specularRes < pH.textures.specularRes && pH.textures.specularRes < pU.textures.specularRes, 'specularRes scales low < med < high < ultra');
  ok(pL.textures.anisotropy < pM.textures.anisotropy && pM.textures.anisotropy < pH.textures.anisotropy && pH.textures.anisotropy < pU.textures.anisotropy, 'anisotropy scales cleanly');

  // Canonical worlds
  const earth = WC.getWorldProfile({ name: 'Earth' }, 'high');
  ok(earth.worldKind === 'canonical' && earth.water.hasOcean === true && earth.weather.allowed.includes('Rain'), 'Earth canonical lush ocean');
  const mars = WC.getWorldProfile({ name: 'Mars' }, 'high');
  ok(mars.worldKind === 'canonical' && mars.water.hasOcean === false && mars.weather.allowed.includes('Heat') && !mars.weather.allowed.includes('Rain'), 'Mars canonical arid');
  const titan = WC.getWorldProfile({ name: 'Titan' }, 'med');
  ok(titan.worldKind === 'canonical' && titan.water.hasOcean === true && titan.weather.initial === 'Cold snap', 'Titan canonical cold ocean');
  const pluto = WC.getWorldProfile({ name: 'Pluto' }, 'med');
  ok(pluto.worldKind === 'canonical' && pluto.water.hasOcean === false && pluto.weather.initial === 'Cold snap', 'Pluto canonical cold');
  const moon = WC.getWorldProfile({ name: 'Moon' }, 'high');
  ok(moon.worldKind === 'canonical' && moon.water.hasOcean === false && moon.weather.auto === false && moon.weather.hasAtmo === false, 'Moon canonical airless');
  const europa = WC.getWorldProfile({ name: 'Europa' }, 'high');
  ok(europa.worldKind === 'canonical' && europa.water.hasOcean === true && europa.weather.auto === false, 'Europa canonical icy ocean');

  // Procedural worlds & asteroids
  const procLush = WC.getWorldProfile({ name: 'Kepler-442b', seed: 90210, habitable: true }, 'high');
  ok(procLush.worldKind === 'procedural' && procLush.seed === 90210 && procLush.water.hasOcean === true && procLush.weather.auto === true, 'Procedural habitable planet');
  const procAst = WC.getWorldProfile({ name: 'Vesta-9', seed: 777, kind: 'asteroid' }, 'med');
  ok(procAst.worldKind === 'procedural' && procAst.isAsteroid === true && procAst.water.hasOcean === false && procAst.weather.auto === false, 'Procedural asteroid airless');

  // TerrainLod heightBlend4 compatibility check with profile heightBlendDepth
  const hbOut = [0, 0, 0, 0];
  TerrainLod.heightBlend4(0.8, 0.3, 0.1, 0.0, 0.5, 0.5, 0, 0, pH.textures.heightBlendDepth, hbOut);
  ok(Math.abs(hbOut[0] + hbOut[1] + hbOut[2] + hbOut[3] - 1) < 1e-6, 'DMTerrainLod.heightBlend4 integrates with profile.textures.heightBlendDepth');
}

// 3. Smooth continuous shaft ramp in DMUnderwater (no 0.35 jump) + NaN/Infinity guards
{
  const o = Underwater.makeOut();
  let prev = 0, maxJump = 0;
  for (let i = 0; i <= 84; i++) {
    const hd = -0.12 + i * 0.005; // headDepth from -0.12 to +0.30
    const y = -hd - Underwater.EYE;
    Underwater.swimState(y, 0, -30, o);
    if (i > 0) {
      const jump = Math.abs(o.shafts - prev);
      if (jump > maxJump) maxJump = jump;
    }
    prev = o.shafts;
  }
  ok(maxJump < 0.05, 'DMUnderwater shafts ramp smoothly across waterline (maxJump=' + maxJump.toFixed(4) + ')');

  // NaN / Infinity guards on swimState & BubblePool
  Underwater.swimState(NaN, Infinity, -Infinity, o);
  ok(Number.isFinite(o.depth) && Number.isFinite(o.submerge) && Number.isFinite(o.shafts) && Number.isFinite(o.tint.r), 'DMUnderwater.swimState survives NaN/Infinity');

  const bp = new Underwater.BubblePool(16);
  bp.emit(NaN, Infinity, -Infinity, NaN, Infinity, NaN, NaN, 0, NaN);
  bp.silt(NaN, Infinity, NaN, NaN);
  const alive = bp.step(NaN, NaN);
  ok(Number.isFinite(alive) && alive >= 0, 'BubblePool survives NaN/Infinity');
  for (let i = 0; i < bp.data.length; i++) {
    if (!Number.isFinite(bp.data[i])) { ok(false, 'BubblePool data contains non-finite at ' + i); break; }
  }
  ok(true, 'BubblePool Float32Array remains 100% finite');

  // NaN / Infinity guards on DMWeather
  const w = Weather.create({ preset: 'Clear', seed: 475, hour: 10 });
  w.setReference(NaN, Infinity, -Infinity);
  w.setHour(NaN, Infinity);
  w.set('Rain', NaN);
  const ws = w.step(NaN);
  w.step(Infinity);
  ok(Number.isFinite(ws.hour) && Number.isFinite(ws.wet) && Number.isFinite(ws.temperature) && Number.isFinite(ws.altitude), 'DMWeather survives NaN/Infinity inputs');
}

// 4. Full lifecycle: attachWorld -> step (zero alloc, JOTS_WATER gating, NaN resilience) -> detachWorld
{
  const touchInst = Touch.create();
  let inWaterFlag = false;
  const mockWater = {
    surfaceY: 0,
    floorY: -25,
    containsPoint(p) { return inWaterFlag && !!p && p.y <= 0; },
  };
  const mockFac = {
    footprint() {
      // Deliberately placed right on top of the first default candidate (420, -360) to test exclusion!
      return {
        box: [[360, -420], [480, -420], [480, -300], [360, -300]],
        apron: [[340, -300], [500, -300], [500, -240], [340, -240]],
        feather: 24,
      };
    },
  };

  const bridge = WC.createBridge({
    touch: touchInst,
    weather: Weather,
    underwater: Underwater,
    wildAI: WildAI,
    settlements: Settlements,
    lighting: Lighting,
    fac: mockFac,
    jotsWater: mockWater,
  });

  // Register a rock SDF sphere at (10, 0, 0) radius 2
  const sdfField = {
    type: 'rock',
    c: { x: 10, y: 0, z: 0 },
    r: 2.5,
    dist(x, y, z) { return Math.hypot(x - 10, y, z) - 2.0; },
  };

  const act = bridge.attachWorld({
    body: { name: 'Solenne', seed: 475, home: true },
    qualityTier: 'high',
    seaY: 0,
    fields: [sdfField],
  });

  ok(act && act.profile.worldKind === 'canonical_home', 'attachWorld activated Solenne');
  ok(act.worldGroup === 'world:solenne:475', 'worldGroup cleanly namespaced');
  ok(touchInst.fields.length === 1, 'DMTouch registered world SDF field');

  // Verify Solenne mansion footprint exclusion worked!
  const excl = WC.footprintCircle(mockFac.footprint());
  ok(act.settlements.length >= 1, 'Solenne planned settlements (' + act.settlements.length + ')');
  for (let i = 0; i < act.settlements.length; i++) {
    const s = act.settlements[i];
    const dist = Math.hypot(s.cx - excl.cx, s.cz - excl.cz);
    ok(dist >= s.radius + excl.radius + 16, 'Settlement #' + i + ' clears Solenne mansion footprint (dist=' + dist.toFixed(1) + ' >= ' + (s.radius + excl.radius + 16).toFixed(1) + ')');
  }

  // Test fineContact pushes player out of rock SDF
  const pTest = { x: 11.5, y: 0, z: 0 };
  bridge.step(1 / 60, { x: 11.5, y: 0, z: 0, groundY: 0, floorY: 0, playerSpeed: 0 });
  const pushed = bridge.fineContact(pTest, 0.5);
  ok(pushed > 0 && pTest.x > 12.0, 'fineContact resolves rock SDF collision (pushed=' + pushed.toFixed(3) + ', x=' + pTest.x.toFixed(3) + ')');

  // Test JOTS_WATER.containsPoint gating: dry when containsPoint() is false even if y < surfaceY
  inWaterFlag = false;
  const stDry = bridge.step(1 / 60, { x: 0, y: -3, z: 0, groundY: -10, floorY: -10, playerSpeed: 1 });
  ok(stDry.swim.mode === 'dry' && stDry.swim.shafts === 0, 'JOTS_WATER.containsPoint=false gates swimState to dry');

  // Test diving when containsPoint() is true
  inWaterFlag = true;
  let stDive = null;
  for (let i = 0; i < 40; i++) {
    stDive = bridge.step(1 / 60, { x: 0, y: -4, z: 0, groundY: -20, floorY: -20, playerSpeed: 1.5 });
  }
  ok(stDive === stDry && stDive.swim === stDry.swim && stDive.weather === stDry.weather, 'Zero per-frame state object allocations across repeated steps');
  ok(stDive.swim.mode === 'dive' && stDive.swim.shafts > 0 && stDive.bubblesAlive > 0, 'Diving activates underwater shafts and bubbles');
  ok(stDive.lighting && stDive.lighting.profile === 'underwater', 'DMCoralLighting receives underwater profile when diving');

  // NaN resilience in bridge.step
  const stNan = bridge.step(NaN, { x: NaN, y: Infinity, z: -Infinity, groundY: NaN, floorY: NaN, playerSpeed: NaN });
  ok(Number.isFinite(stNan.weather.hour) && Number.isFinite(stNan.swim.depth) && Number.isFinite(stNan.swim.shafts), 'bridge.step survives NaN/Infinity frame');

  // Detach cleans up DMTouch group completely
  const detached = bridge.detachWorld();
  ok(detached === true, 'detachWorld returns true');
  ok(touchInst.fields.length === 0 && touchInst.items.length === 0, 'detachWorld cleared DMTouch group cleanly');
  ok(bridge.getActive() === null && bridge.getState().active === false, 'bridge state reset after detachWorld');
}

// 5. index.html surgical wiring verification
{
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  ok(/<script src="ui\/dm-world-coral\.js\?v=\d+"><\/script>/.test(html), 'index.html loads ui/dm-world-coral.js without defer');
  ok(/DMWorldCoral\.attachWorld\(/.test(html), 'index.html calls DMWorldCoral.attachWorld in _pwOpen');
  ok(/DMWorldCoral\.step\(/.test(html), 'index.html calls DMWorldCoral.step in _pwWorldTick');
  ok(/DMWorldCoral\.detachWorld\(/.test(html), 'index.html calls DMWorldCoral.detachWorld in _pwClose');
  ok(/ATMO_DEFAULT_AGL\s*=\s*46\b/.test(html), 'ATMO_DEFAULT_AGL == 46 preserved');
}

console.log('world-coral-wave4-unit ' + (fail ? 'FAIL' : 'OK') + ' (' + pass + '/' + (pass + fail) + ')');
process.exit(fail ? 1 : 0);
