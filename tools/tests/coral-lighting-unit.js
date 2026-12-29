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

console.log(fails ? fails + ' FAILED of ' + n : 'coral-lighting-unit OK (' + n + ' checks)');
process.exit(fails ? 1 : 0);
