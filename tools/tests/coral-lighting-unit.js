// node tools/tests/coral-lighting-unit.js — unit + integration tests for the Coral lighting/GI/shadow/scattering/underwater/day-night pipeline.
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const C = require(path.join(ROOT, 'ui/dm-coral-lighting.js'));
const H = require(path.join(ROOT, 'ui/dm-hybrid-shadows.js'));

let n = 0, fails = 0;
const ok = (c, m) => { n++; if (!c) { fails++; console.log('FAIL:', m); } };

// 1. Analytic Chapman Rayleigh+Mie+Ozone scattering
const tNoon = C.sunTransmit(0.01, 0.95, 1.0, { r: 0, g: 0, b: 0 });
const tLow  = C.sunTransmit(0.01, 0.05, 1.0, { r: 0, g: 0, b: 0 });
ok(tNoon.r > 0.7 && tNoon.g > 0.6 && tNoon.b > 0.45, 'noon sunTransmit is bright');
ok(tLow.r > tLow.g && tLow.g > tLow.b && tLow.r < tNoon.r, 'low-sun sunTransmit reddens physically');
const skyZen = C.skyRadiance(0, 1, 0, { x: 0.5, y: 0.7, z: 0.5 }, 1.0, 2.4, { r: 0, g: 0, b: 0 });
ok(skyZen.b > skyZen.g && skyZen.g > skyZen.r && skyZen.b > 0.05, 'daytime zenith skyRadiance is blue');

// 2. Day / Twilight / Night cycle
const st = C.createState();
const stRef = C.evaluate({ profile: 'planet', sunDir: { x: 0.3, y: 0.85, z: 0.4 } }, st);
ok(stRef === st, 'evaluate reuses state object (zero per-frame alloc)');
ok(st.day === 1 && st.night === 0 && st.sunIntensity > 2.0, 'noon planetary state is bright day');
ok(st.ground.g > 0.05 && st.hemiIntensity > 0.4, 'noon planetary state has positive ground-bounce GI & hemi fill');

C.evaluate({ profile: 'planet', sunDir: { x: 0.99, y: -0.05, z: 0.0 } }, st);
ok(st.dusk > 0.2 && st.horizon.r > st.horizon.g, 'twilight produces pink horizon belt');

C.evaluate({ profile: 'planet', sunDir: { x: 0.2, y: -0.5, z: 0.8 } }, st);
ok(st.night === 1 && !st.useSun && st.sunColor.b > st.sunColor.r && st.exposure > 1.5, 'deep night hands off to cool moonlight + night exposure lift');

// 3. Storm & multi-pulse lightning
ok(C.lightningPulse(0, 1) > 0.95 && C.lightningPulse(0.12, 1) > 0.65 && C.lightningPulse(0.31, 1) > 0.35 && C.lightningPulse(0.95, 1) === 0, 'lightningPulse has multi-strike decay');
C.evaluate({ profile: 'planet', sunDir: { x: 0.4, y: 0.6, z: 0.5 }, over: 1, storm: 1, flash: 0.9 }, st);
ok(st.sunColor.b === 1.0 && st.sunColor.r < 0.75 && st.sunIntensity > 3.0 && st.hemiIntensity > 2.5, 'lightning flash overrides directional & boosts hemi');

// 4. Underwater spectral Beer-Lambert attenuation
const uwOcean = C.deepDown(10, false, { r: 0, g: 0, b: 0 });
const uwPond  = C.deepDown(10, true,  { r: 0, g: 0, b: 0 });
ok(uwOcean.r < uwOcean.g && uwOcean.g < uwOcean.b, 'ocean Beer-Lambert absorbs red first, blue penetrates deepest');
ok(uwPond.g > uwPond.b && uwPond.b > uwPond.r, 'pond Beer-Lambert favors green transmission');
C.evaluate({ profile: 'underwater', sunDir: { x: 0.3, y: 0.8, z: 0.4 }, underwaterDepth: 8, isPond: false }, st);
ok(st.underwater > 0.95 && st.fogDensity > 0.05 && st.hemiSky.b > st.hemiSky.r, 'underwater profile shifts ambient & fog to deep ocean teal/blue');

// 5. Splash, Bay, Builder, and Orbital Space profiles
C.evaluate({ profile: 'splash' }, st);
ok(st.horizon.r > st.horizon.b && st.envIntensity > 0.5, 'splash profile preserves warm desert horizon glow');
C.evaluate({ profile: 'builder' }, st);
ok(st.day === 1 && st.envIntensity > 0.6 && st.sunIntensity > 2.0, 'builder profile provides clean studio lighting');
C.evaluate({ profile: 'space', sunDir: { x: 1, y: 0, z: 0 }, bounce: { r: 0.2, g: 0.5, b: 0.9, I: 0 } }, st);
const spNoBounce = st.hemiGround.b;
C.evaluate({ profile: 'space', sunDir: { x: 1, y: 0, z: 0 }, bounce: { r: 0.2, g: 0.5, b: 0.9, I: 0.8 } }, st);
ok(st.zenith.r < 0.05 && st.hemiGround.b > spNoBounce + 0.15, 'orbital space profile keeps deep starfield vault & adds planet-albedo bounce');

// 6. Dynamic Equirect / PMREM controller + GPU resource disposal
const px = new Uint8Array(C.ENV_W * C.ENV_H * 4);
C.evaluate({ profile: 'planet', sunDir: { x: 0.4, y: 0.7, z: 0.5 } }, st);
C.fillEnvPixels(st, px);
let sum = 0; for (let i = 0; i < px.length; i += 4) sum += px[i] + px[i + 1] + px[i + 2];
ok(sum > 50000, 'fillEnvPixels synthesizes non-zero equirectangular sky+ground IBL');

let disposedDT = 0, disposedPM = 0, disposedRT = 0;
const mockTHREE = {
  RGBAFormat: 1, EquirectangularReflectionMapping: 2, SRGBColorSpace: 3, LinearFilter: 4,
  DataTexture: class { constructor(d, w, h) { this.d = d; this.w = w; this.h = h; } dispose() { disposedDT++; } },
  PMREMGenerator: class {
    fromEquirectangular() { return { texture: { isMockPMREM: true }, dispose() { disposedRT++; } }; }
    dispose() { disposedPM++; }
  },
};
const ctrl = C.createEnvController(mockTHREE, { isMockRenderer: true });
const tex1 = ctrl.update(st, { force: true });
ok(tex1 && tex1.isMockPMREM && ctrl.kind === 'pmrem-coral', 'createEnvController builds PMREM texture');
C.evaluate({ profile: 'space', sunDir: { x: 1, y: 0, z: 0 } }, st);
const tex2 = ctrl.update(st, { minIntervalMs: 0 });
ok(tex2 !== tex1 && disposedRT === 1, 'profile change rebuilds PMREM and disposes prior RT');
ctrl.dispose();
ok(disposedDT === 1 && disposedPM === 1 && disposedRT === 2 && ctrl.texture === null, 'dispose() frees all GPU textures and render targets');

// 7. Light-space texel-snapped & elevation-adaptive directional shadow fit
function makeMockDirLight(mapSize) {
  const v = () => ({ x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } });
  return {
    isDirectionalLight: true, position: v(), target: { position: v(), updateMatrixWorld() {} },
    updateMatrixWorld() {}, userData: {},
    shadow: { mapSize: { x: mapSize, y: mapSize }, bias: 0, normalBias: 0, camera: { left: -10, right: 10, top: 10, bottom: -10, updateProjectionMatrix() {} } },
  };
}
const dl = makeMockDirLight(1024);
C.fitDirectionalShadow(dl, { x: 12.34, y: 1.5, z: -7.89 }, { x: 0.6, y: 0.02, z: 0.8 }, { half: 34, distance: 120, force: true });
const lowBias = dl.shadow.normalBias;
const dyLow = (dl.position.y - dl.target.position.y) / 120;
ok(dyLow >= 0.059, 'grazing surface shadow direction clamps elevation >= 0.06');
C.fitDirectionalShadow(dl, { x: 12.34, y: 1.5, z: -7.89 }, { x: 0.2, y: 0.92, z: 0.3 }, { half: 34, distance: 120, force: true });
const highBias = dl.shadow.normalBias;
ok(lowBias > highBias * 2.0, 'elevation-adaptive normalBias increases at grazing angles to prevent acne');

// Verify light-space texel snapping via DMHybridShadows.trackShadowFocus
const dl2 = makeMockDirLight(1024);
const okTrack = H.trackShadowFocus(dl2, { x: 1.2345, y: 0.5, z: -2.3456 }, { x: 0.5, y: 0.7, z: 0.5 }, { half: 4.5, distance: 10 });
ok(okTrack && dl2.shadow.normalBias > 0, 'DMHybridShadows.trackShadowFocus runs light-space texel snap + adaptive bias');

// 8. Standing JOTS invariants & dartsolarpunk/coral attribution
for (const f of ['ui/dm-coral-lighting.js', 'ui/dm-scene-light.js', 'ui/dm-hybrid-shadows.js']) {
  const src = rd(f);
  ok(/dartsolarpunk\/coral/.test(src), f + ' has dartsolarpunk/coral attribution');
  ok(!/Math\.PI/.test(src), f + ' has zero Math.PI');
  ok(!/THREE\.LineLoop/.test(src), f + ' has no THREE.LineLoop');
}
const html = rd('index.html');
ok(/ATMO_DEFAULT_AGL\s*=\s*46\b/.test(html), 'ATMO_DEFAULT_AGL remains 46');
ok(/ui\/dm-coral-lighting\.js/.test(html), 'index.html loads ui/dm-coral-lighting.js');

// Zero per-frame allocation smoke check (1000 iterations reusing state)
let sameRef = true;
for (let i = 0; i < 1000; i++) {
  if (C.evaluate({ profile: 'planet', sunDir: { x: 0.4, y: 0.5 + (i % 10) * 0.02, z: 0.5 } }, st) !== st) sameRef = false;
}
ok(sameRef, '1000 evaluate() calls reuse state object without allocating');


// 9. Watcher CODE NAY Blocker #1: JOTS_WATER.immersionDepth + !space guard
ok(/!space&&window\.JOTS_WATER&&typeof window\.JOTS_WATER\.immersionDepth==='function'\)\?window\.JOTS_WATER\.immersionDepth\(PW\._camFlat\?PW\._camFlat\.p:cam\.position\):0/.test(html), 'index.html uses JOTS_WATER.immersionDepth(PW._camFlat?PW._camFlat.p:cam.position) with !space guard');
ok(!/TERRAIN\.Hw\(cam\.position\.x/.test(html), 'index.html no longer uses TERRAIN.Hw for underwater depth');

// 10. Watcher CODE NAY Blocker #2: viewer-relative orbital star dir & bn.rgb[0..2] bounce color
ok(/_sd\.copy\(_sunLight\.position\); if\(_vp\) _sd\.sub\(_vp\)/.test(html), 'index.html computes viewer-relative orbital star direction');
C.evaluate({ profile: 'space', sunDir: { x: 1, y: 0, z: 0 }, bounce: { rgb: [0.95, 0.25, 0.10], I: 1.0 } }, st);
ok(st.hemiGround.r > st.hemiGround.b * 2.0 && st.ground.r > st.ground.b * 2.0, 'space bounce reads bn.rgb[0..2] (red Mars bounce > blue)');

// 11. Watcher CODE NAY Blocker #3, #4, #6: DMSceneLight skipShadowSweep, castShadow===false preservation, dispose removes S.seen, zero throttled traverse
globalThis.DMCoralLighting = C;
require(path.join(ROOT, 'ui/dm-scene-light.js'));
const SL = globalThis.DMSceneLight;
let traverseCount = 0;
const moonL = { isDirectionalLight: true, name: 'JOTS_MoonFillPW', castShadow: false, shadow: { mapSize: { x: 512, y: 512, set(a,b){this.x=a;this.y=b;} }, camera: { left:-8,right:8,top:8,bottom:-8,near:0.5,far:50,updateProjectionMatrix(){} } }, userData: {} };
const natL  = { isPointLight: true, name: 'JOTS_NatPool', castShadow: false, shadow: { mapSize: { x: 256, y: 256, set(a,b){this.x=a;this.y=b;} }, camera: { near:0.5,far:10,updateProjectionMatrix(){} } }, userData: {} };
const lowSun = { isDirectionalLight: true, name: 'Sun', castShadow: true, shadow: { mapSize: { x: 512, y: 512, set(a,b){this.x=a;this.y=b;} }, bias: -0.0004, normalBias: 0, camera: { left:-45,right:45,top:45,bottom:-45,near:0.5,far:200,updateProjectionMatrix(){} } }, userData: { shadowKey: true } };
const mockScene = { userData: {}, environment: null, environmentIntensity: 1, traverse(fn) { traverseCount++; fn(moonL); fn(natL); fn(lowSun); } };
globalThis.GFX = { shadows: true, shadowSize: 512 };
// skipShadowSweep: true must not traverse at all or mutate lights
traverseCount = 0;
const rPw = SL.apply(mockScene, { isMockRenderer: true }, mockTHREE, { profile: 'planet', minIntervalMs: 1000, skipShadowSweep: true, skipStats: true, force: true });
ok(rPw === null && traverseCount === 0 && moonL.castShadow === false && natL.castShadow === false && lowSun.shadow.mapSize.x === 512, 'skipShadowSweep + skipStats skips traverse and preserves PW lights/512 map');
// Throttled apply must return null with 0 traverses
traverseCount = 0;
const rThrot = SL.apply(mockScene, { isMockRenderer: true }, mockTHREE, { profile: 'planet', minIntervalMs: 1000 });
ok(rThrot === null && traverseCount === 0, 'throttled DMSceneLight.apply does zero scene.traverse calls');
// Even with shadow sweep enabled, explicit castShadow===false and Low 512 shadowSize are preserved
SL.apply(mockScene, { isMockRenderer: true }, mockTHREE, { profile: 'builder', minIntervalMs: 0, force: true });
ok(moonL.castShadow === false && natL.castShadow === false && lowSun.shadow.mapSize.x === 512, 'shadow sweep preserves castShadow===false lights and GFX.shadowSize=512');
// Dispose removes scene from SL.seen and nulls owned environment
ok(SL.seen.indexOf(mockScene) >= 0, 'mockScene tracked in SL.seen while active');
SL.dispose(mockScene);
ok(SL.seen.indexOf(mockScene) === -1 && mockScene.environment === null, 'SL.dispose removes scene from SL.seen and clears environment');
ok(/DMSceneLight\.dispose\(scene\)/.test(html), '_pwClose disposes PW.scene from DMSceneLight');
ok(/DMSceneLight\.dispose\(X\.scene\)/.test(rd('ui/dm-charselect.js')), 'dm-charselect disposeSet disposes thumbnail/studio scene from DMSceneLight');
delete globalThis.GFX;

// 12. Watcher CODE NAY Blocker #5: WebGPU PMREM skip + sticky pmremFailed latch
let pmremCtorCalls = 0;
const mockTHREEWebGPU = {
  RGBAFormat: 1, EquirectangularReflectionMapping: 2, SRGBColorSpace: 3, LinearFilter: 4,
  DataTexture: class { constructor(d, w, h) { this.d = d; this.w = w; this.h = h; } dispose() {} },
  PMREMGenerator: class { constructor() { pmremCtorCalls++; throw new Error('swizzle bug'); } },
};
const wgCtrl = C.createEnvController(mockTHREEWebGPU, { backend: { isWebGPUBackend: true } });
wgCtrl.update(st, { force: true });
wgCtrl.update(st, { force: true });
ok(pmremCtorCalls === 0 && wgCtrl.kind === 'equirect-coral', 'WebGPU backend skips PMREMGenerator immediately');
wgCtrl.dispose();
const glFailCtrl = C.createEnvController(mockTHREEWebGPU, { backend: { isWebGPUBackend: false } });
glFailCtrl.update(st, { force: true });
glFailCtrl.update(st, { force: true });
glFailCtrl.update(st, { force: true });
ok(pmremCtorCalls === 1 && glFailCtrl.kind === 'equirect-coral', 'PMREMGenerator failure latches sticky pmremFailed (no 2s retry loop)');
glFailCtrl.dispose();

// 13. Watcher CODE NAY Blocker #6: zero literal pi constants anywhere in our lighting files
for (const f of ['ui/dm-coral-lighting.js', 'ui/dm-scene-light.js', 'ui/dm-hybrid-shadows.js']) {
  const src = rd(f);
  ok(!/3\.14159|6\.28318|Math\.PI/.test(src), f + ' has zero literal pi constants');
}

console.log(fails ? fails + ' FAILED of ' + n : 'coral-lighting-unit OK (' + n + ' checks)');
process.exit(fails ? 1 : 0);
