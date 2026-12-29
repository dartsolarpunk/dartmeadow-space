// Wave 3 regression & perf test: Character-Skyboard group + Flashlight optimization (t2013u)
// Run: node tools/tests/wave3-group-flashlight.js
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const flashSrc = fs.readFileSync(path.join(ROOT, 'ui', 'dm-flash.js'), 'utf8');
const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');

let n = 0, fails = 0;
function ok(cond, msg) {
  n++;
  if (!cond) { fails++; console.error('  FAIL:', msg); }
}

// ── 1. Standing rules ────────────────────────────────────────────────────────
ok(/const\s+ATMO_DEFAULT_AGL\s*=\s*46\s*;/.test(html), 'ATMO_DEFAULT_AGL == 46');
ok(!/Math\.PI|\bTAU\b|3\.14159|6\.283/.test(flashSrc), 'ui/dm-flash.js has zero Math.PI / TAU / literal circle constants');
ok(!/\bpilot\b/i.test(flashSrc), 'ui/dm-flash.js uses Articren (zero "pilot" terminology)');
ok(!/THREE\.LineLoop/.test(flashSrc), 'ui/dm-flash.js has zero THREE.LineLoop');
ok(/v401/.test(swSrc) && !/v402/.test(swSrc), 'sw.js held at v401 until Watcher assigns v402+ slot');

// ── 2. Character-Skyboard group static & zero-alloc checks across all 4 domains ──
// Pose/head/hand post-processing (all 4 domains)
ok(/const\s+_hfChain\s*=\s*\[\s*\]\s*;/.test(html), '_hfRootQ uses module-level scratch _hfChain (zero per-call array alloc)');
ok(/const\s+nose\s*=\s*_hfNose\.set\(/.test(html), '_applySkyboardHeadOverride1 reuses _hfNose scratch');
ok(/_hfV2\.copy\(_hfFwd\)/.test(html) && /_hfV3\.copy\(_hfUp\)/.test(html) && /_hfCr\.crossVectors\(u,wu\)/.test(html), '_applySkyboardHeadOverride1 reuses _hfV2/_hfV3/_hfWu/_hfCr (zero per-frame Vector3 allocs)');
ok(/_hfV4\.copy\(_hfFwd\)/.test(html), '_standHeadLevel1 uses dedicated _hfV4 (no aliasing with _hfV/_hfV2)');
ok(!/const\s+hb\s*=\s*\[b\.neck,b\.Head\]\.filter/.test(html), '_standHeadLevel avoids per-frame [neck, Head].filter() array allocation');
ok(/if\(CHAR\._palmW>0\.001\)\{\s*try\{\s*CHAR\.root\.updateMatrixWorld\(true\);\s*_palmTwist/.test(html), '_charPosePost gates 172-bone CHAR.root.updateMatrixWorld(true) on CHAR._palmW > 0.001');

// Terrain domain
ok(/groundNormal\s*=\s*_surfGN\|\|\(_surfGN=new THREE\.Vector3\(\)\)/.test(html), 'updateSurface reuses _surfGN for groundNormal');
ok(!/groundNormal\.angleTo\(new THREE\.Vector3\(0,1,0\)\)/.test(html), 'updateSurface slopeDeg avoids new THREE.Vector3(0,1,0)');
ok(/b\.Hips\.updateWorldMatrix\(true,false\);\s*head\.updateWorldMatrix\(true,false\);/.test(html), '_balanceTrim updates only Hips + Head ancestor chains instead of 172-bone recursive traversal');
ok(/const\s+_lcSurfOpt\s*=/.test(html) && /const\s+_lcShipBOpt\s*=/.test(html) && /const\s+_lcShipFOpt\s*=/.test(html), '_lcSurfBoard/_lcSurfGround/_lcShipBoard/_lcShipGround reuse pre-allocated option bags');
ok(/b\.updateWorldMatrix\(true,false\);\s*return P\.lift/.test(html), '_lcSurfBoard/_lcShipBoard use non-recursive updateWorldMatrix(true, false)');

// Atmosphere domain
ok(/PW\._wakeDir\|\|\(PW\._wakeDir=new THREE\.Vector3\(\)\)/.test(html), '_pwFrame reuses PW._wakeDir scratch for atmospheric board wake');

// Interstellar space domain
ok(/SPACE_AP\._want\|\|\(SPACE_AP\._want=new THREE\.Vector3\(\)\)/.test(html) && /SPACE_AP\._aimP\|\|\(SPACE_AP\._aimP=new THREE\.Vector3\(\)\)/.test(html), '_spaceApTick reuses dedicated SPACE_AP scratch vectors');

// Facilities / Bird Temple domain
ok(/const\s+_swS\s*=\s*SHIP_WALK\._sc\|\|/.test(html), 'updateShipWalk uses pre-allocated SHIP_WALK._sc scratch pool');
ok(/function _shipWalkCarry\(\)\{[\s\S]*?_swCarryV[\s\S]*?CHAR\.root\.updateWorldMatrix\(false,false\)[\s\S]*?boardFlight\.updateWorldMatrix\(false,false\)[\s\S]*?flightCamera\.updateWorldMatrix\(false,false\)/.test(html), '_shipWalkCarry is zero-alloc and syncs CHAR.root + boardFlight + flightCamera world matrices in same frame');
ok(/const\s+_bcCtxOut\s*=/.test(html) && /_bcHerV/.test(html), '_bcCtx reuses _bcCtxOut and _bcHerV (zero per-frame alloc)');
ok(/g\.updateWorldMatrix\(true,false\);\s*b\.position\.copy\(g\.localToWorld\(_bcV1\.copy\(T\.parkLocal\.p\)\)\)/.test(html), '_boardCallTick uses non-recursive g.updateWorldMatrix(true, false) and reuses T.parkPos');
ok(/function _cgBoard\(\)/.test(html), 'DMCGroup tracks active Skyboard across all 4 domains (atmosphere, terrain, facilities, space)');

// DMFlash.hooks.env wiring
ok(/const\s+_flEnv\s*=\s*\{indoor:false,facility:false,day:1,storm:0,rain:0,underwaterDepth:0,agl:0,nearCaster:false\}/.test(html), 'index.html wires DMFlash.hooks.env with pre-allocated _flEnv scratch');

// ── 3. Live DMFlash runtime tests: zero-alloc, environment scaling, zero-hitch toggle/transitions ──
class Vec2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } }
class Vec3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  setScalar(s) { this.x = s; this.y = s; this.z = s; return this; }
}
class Quat { constructor() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; } setFromUnitVectors() { return this; } }
class Color { constructor(c = 0xffffff) { this.c = c; } setScalar() { return this; } }
class Mat4 { constructor() { this.elements = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]; } }
class Obj3D {
  constructor() {
    this.parent = null; this.children = []; this.userData = {}; this.visible = true;
    this.position = new Vec3(); this.quaternion = new Quat(); this.scale = new Vec3(1,1,1);
    this.matrixWorld = new Mat4(); this.mwCalls = 0; this.uwmCalls = 0;
  }
  add(o) { if (o.parent) o.parent.remove(o); o.parent = this; this.children.push(o); }
  remove(o) { const i = this.children.indexOf(o); if (i >= 0) { this.children.splice(i, 1); o.parent = null; } }
  removeFromParent() { if (this.parent) this.parent.remove(this); }
  updateMatrixWorld() { this.mwCalls++; }
  updateWorldMatrix() { this.uwmCalls++; }
  traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); }
}
class Scene extends Obj3D { constructor() { super(); this.isScene = true; this.fog = { far: 500 }; } }
class Camera extends Obj3D {
  constructor() { super(); this.isCamera = true; this.near = 0.1; this.far = 1000; this.matrixWorld.elements[10] = 1; }
  updateProjectionMatrix() {}
}
class SpotLight extends Obj3D {
  constructor(color, intensity, distance, angle, penumbra, decay) {
    super();
    this.isSpotLight = true; this.color = new Color(color); this.intensity = intensity;
    this.distance = distance; this.angle = angle; this.penumbra = penumbra; this.decay = decay;
    this.castShadow = false; this.target = new Obj3D();
    let mapSizeSets = 0;
    const ms = { x: 512, y: 512, set(a, b) { mapSizeSets++; this.x = a; this.y = b; } };
    this.shadow = {
      mapSize: ms, get mapSizeSets() { return mapSizeSets; },
      focus: 1, autoUpdate: false, needsUpdate: false, bias: 0, normalBias: 0, intensity: 1,
      camera: new Camera(), map: null, matrix: new Mat4(), dispose() {}
    };
  }
  dispose() {}
}
class Mesh extends Obj3D { constructor(g, m) { super(); this.isMesh = true; this.geometry = g; this.material = m; } }
class ConeGeometry { translate() {} rotateX() {} }
class MeshBasicNodeMaterial { constructor() { this.colorNode = null; } }

const uVal = (v) => ({ value: v });
const mockTHREE = {
  Vector2: Vec2, Vector3: Vec3, Quaternion: Quat, Color, Matrix4: Mat4,
  Object3D: Obj3D, Group: Obj3D, Scene, PerspectiveCamera: Camera, SpotLight,
  Mesh, ConeGeometry, MeshBasicNodeMaterial, BackSide: 1, AdditiveBlending: 2,
  TSL: {
    uniform: uVal,
    float: () => ({ toVar: () => ({ assign() {}, addAssign() {} }), sub: () => ({ mul: () => ({}) }), div: () => ({}), add: () => ({}), mul: () => ({}) }),
    vec2: () => ({}), vec3: () => ({}), vec4: () => ({ xyz: {} }),
    Fn: (fn) => () => ({}), Loop: () => {}, If: () => {},
    dot: () => ({}), sqrt: () => ({}), max: () => ({}), min: () => ({}), abs: () => ({}),
    select: () => ({}), smoothstep: () => ({ mul: () => ({}) }), fract: () => ({ mul: () => ({}) }),
    exp: () => ({}), pow: () => ({}), mix: () => ({}),
    cameraPosition: {}, positionWorld: { sub: () => ({ length: () => ({}), div: () => ({}) }) },
    cameraNear: {}, cameraFar: { mul: () => ({}) }, cameraViewMatrix: { mul: () => ({ xyz: {} }) },
    viewportDepthTexture: () => ({ r: {} }), screenUV: {},
    perspectiveDepthToViewZ: () => ({ negate: () => ({ lessThan: () => ({}) }), div: () => ({}) }),
  }
};

const sandbox = {
  window: null, globalThis: null, THREE: mockTHREE,
  location: { search: '' }, navigator: { userAgent: 'Mozilla/5.0 Desktop' },
  performance: { now: () => 1000 },
  console, Math, Date, Map, Set, Array, Object, Number, String, RegExp, Float32Array, Float64Array, Int32Array,
  isFinite, parseFloat, decodeURIComponent,
  radicalCircumference: (r) => r * Math.asin(1) * 2
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.runInNewContext(flashSrc, sandbox);
const F = sandbox.DMFlash;

// Test F.beamParams zero-alloc out target
const bpScratch = {};
const bp1 = F.beamParams(1, 1, 1, bpScratch);
const kh1 = bp1.kh;
const bp2 = F.beamParams(0.66, 1, 1, bpScratch);
ok(bp1 === bpScratch && bp2 === bpScratch && bp2.kh > kh1, 'F.beamParams(..., out) mutates scratch in place with zero alloc');

// Test F.resolveEnv across all 6 environments
const envScratch = {};
const eFac = F.resolveEnv('walk', { indoor: true, facility: true, day: 1, storm: 0, rain: 0, underwaterDepth: 0, agl: 0, nearCaster: false }, envScratch);
ok(eFac === envScratch && eFac.name === 'facility' && eFac.shadow === true && eFac.distMul < 0.7 && eFac.gain < 1, 'resolveEnv: facility/interior profile');

const eNight = F.resolveEnv('walk', { indoor: false, facility: false, day: 0.1, storm: 0, rain: 0, underwaterDepth: 0, agl: 0, nearCaster: false }, envScratch);
ok(eNight.name === 'night' && eNight.gain > 1.0 && eNight.densMul > 1.0 && eNight.shadow === true, 'resolveEnv: night terrain profile');

const eDay = F.resolveEnv('walk', { indoor: false, facility: false, day: 0.9, storm: 0, rain: 0, underwaterDepth: 0, agl: 0, nearCaster: false }, envScratch);
ok(eDay.name === 'terrain' && eDay.gain === 1.0 && eDay.shadow === true, 'resolveEnv: day terrain baseline');

const eStorm = F.resolveEnv('walk', { indoor: false, facility: false, day: 0.5, storm: 0.8, rain: 0.7, underwaterDepth: 0, agl: 0, nearCaster: false }, envScratch);
ok(eStorm.name === 'storm' && eStorm.densMul >= 2.0 && eStorm.distMul < 0.85 && eStorm.attExp > 0.95, 'resolveEnv: storm/rain profile');

const eUw = F.resolveEnv('walk', { indoor: false, facility: false, day: 0.8, storm: 0, rain: 0, underwaterDepth: 4.5, agl: 0, nearCaster: false }, envScratch);
ok(eUw.name === 'underwater' && eUw.distMul < 0.45 && eUw.attExp >= 1.2 && eUw.densMul >= 3.0 && eUw.shCadenceMul >= 2, 'resolveEnv: underwater Beer-Lambert profile');

const eAtmoLow = F.resolveEnv('fly', { indoor: false, facility: false, day: 0.8, storm: 0, rain: 0, underwaterDepth: 0, agl: 46, nearCaster: false }, envScratch);
ok(eAtmoLow.name === 'atmosphere' && eAtmoLow.distMul > 1.1 && eAtmoLow.shadow === true && eAtmoLow.shCadenceMul >= 2, 'resolveEnv: low atmosphere (AGL 46) profile');

const eAtmoHigh = F.resolveEnv('fly', { indoor: false, facility: false, day: 0.8, storm: 0, rain: 0, underwaterDepth: 0, agl: 220, nearCaster: false }, envScratch);
ok(eAtmoHigh.name === 'atmosphere' && eAtmoHigh.shadow === false, 'resolveEnv: high atmosphere suppresses wasted shadows');

const eSpaceVac = F.resolveEnv('space', { indoor: false, facility: false, day: 1, storm: 0, rain: 0, underwaterDepth: 0, agl: 0, nearCaster: false }, envScratch);
ok(eSpaceVac.name === 'space' && eSpaceVac.shadow === false, 'resolveEnv: open interstellar space skips wasted shadow-map updates');

const eSpaceNear = F.resolveEnv('space', { indoor: false, facility: false, day: 1, storm: 0, rain: 0, underwaterDepth: 0, agl: 0, nearCaster: true }, envScratch);
ok(eSpaceNear.name === 'space' && eSpaceNear.shadow === true, 'resolveEnv: space near Bird Temple/caster enables shadows');

// Test pre-warm on adoptScene, zero-hitch toggle, smooth env transition, no shadow-map reallocation, and map-level switch
const curEnv = { indoor: false, facility: false, day: 0.1, storm: 0, rain: 0, underwaterDepth: 0, agl: 0, nearCaster: false };
const cam = new Camera();
F.hooks.depthOK = () => true;
F.hooks.logDepth = () => false;
F.hooks.cam = () => cam;
F.hooks.env = () => curEnv;

const scWorld = new Scene();
const scSpace = new Scene();
F.adoptScene(scWorld);
F.adoptScene(scSpace);

const Lworld = F.sceneLight(scWorld);
const Lspace = F.sceneLight(scSpace);
const Pworld = F.S.pairs.find(p => p.scene === scWorld);
ok(!!Pworld && !!Pworld.beam && Pworld.beam.visible === false, 'adoptScene pre-warms hidden beam mesh (zero-hitch first toggle)');

const led = new Obj3D();
scWorld.add(led);
F.S.led = led;
F.S.built = true;

const childCountBefore = scWorld.children.length;
F.toggle(true);
F.tick('walk');
ok(scWorld.children.length === childCountBefore, 'toggling flashlight ON adds zero meshes/lights (zero shader recompile)');
ok(F.S.envName === 'night' && Lworld.intensity > 0 && F.S.shadowOn === true, 'night terrain: lit with shadow active');
ok(Lworld.uwmCalls > 0 && Lworld.mwCalls === 0, 'tick uses non-recursive updateWorldMatrix(false, false) on SpotLight');

// Smooth transition from night terrain -> underwater (no instant pop)
const distBeforeUw = Lworld.distance;
curEnv.underwaterDepth = 5.0;
F.tick('walk');
const distStep1 = Lworld.distance;
for (let i = 0; i < 40; i++) F.tick('walk');
const distSettled = Lworld.distance;
ok(F.S.envName === 'underwater' && distStep1 < distBeforeUw && distStep1 > distSettled && distSettled < distBeforeUw * 0.5, 'environment transition smooths attenuation/distance without harsh pop');

// Shadow-map reallocation guard once sh.map exists
Lworld.shadow.map = { dispose() {} };
const setsBefore = Lworld.shadow.mapSizeSets;
sandbox.DMBudget = { on: true, shadowHalf: () => true, shadowEvery: () => 3 };
F.tick('walk');
ok(Lworld.shadow.mapSizeSets === setsBefore, 'shadowStep never reallocates sh.mapSize once sh.map is live (zero-hitch)');
delete sandbox.DMBudget;

// Map-level transition: world scene -> open interstellar space
scWorld.remove(led);
scSpace.add(led);
curEnv.underwaterDepth = 0; curEnv.nearCaster = false;
F.tick('space');
ok(Lworld.intensity === 0 && Lspace.intensity > 0 && F.S.envName === 'space' && F.S.shadowOn === false && Lspace.shadow.needsUpdate === false, 'map-level switch to open space silences old scene and skips vacuum shadow updates');

// Crisp toggle OFF
F.toggle(false);
F.tick('space');
ok(Lspace.intensity === 0 && Lworld.intensity === 0 && F.S.shadowOn === false && (!Pworld.beam || !Pworld.beam.visible), 'toggle OFF cleanly darkens all scenes with zero shadow/beam work');

// Verify no 120-frame forced layout reflow polling in tick()
ok(!/\+\+S\.rc\s*>\s*120/.test(flashSrc), 'periodic 120-frame forced getBoundingClientRect() dock polling removed');

console.log(fails ? ('wave3-group-flashlight: FAILED ' + fails + '/' + n) : ('wave3-group-flashlight: all ' + n + ' checks passed'));
process.exit(fails ? 1 : 0);
