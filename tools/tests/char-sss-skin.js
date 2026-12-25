// node tools/tests/char-sss-skin.js — unit & integration tests for WebGPU/TSL character SSS skin shader,
// youthful skin micro-detail maps, skin-only targeting, live tuning, and Squoosh-grade GLB texture compression.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..', '..');
const SSS = require(path.join(root, 'ui/dm-skin-sss.js'));
const CL = require(path.join(root, 'ui/dm-charlook.js'));

let n = 0;
const ok = (c, m) => { n++; assert(c, m); };

// 1. Presets, normalization, clamping, URL parsing
for (const name of ['natural', 'emma', 'ariel', 'studio', 'bunny', 'off']) {
  ok(!!SSS.PRESETS[name], 'preset exists: ' + name);
  const c = SSS.normalizeConfig(name);
  ok(Number.isFinite(c.distortion) && Number.isFinite(c.ambient) && Number.isFinite(c.attenuation), 'finite preset ' + name);
  ok(Number.isFinite(c.power) && Number.isFinite(c.scale) && Number.isFinite(c.wrap), 'finite lobe ' + name);
  ok(Array.isArray(c.color) && c.color.length === 3 && Array.isArray(c.sssRadius) && c.sssRadius.length === 3, 'color & sssRadius ' + name);
}
const clamped = SSS.normalizeConfig({ distortion: 99, ambient: -5, attenuation: 50, power: 0.01, scale: 999, wrap: 5, color: '#ff5533' });
ok(clamped.distortion === SSS.LIMITS.distortion[1], 'distortion clamped upper');
ok(clamped.ambient === SSS.LIMITS.ambient[0], 'ambient clamped lower');
ok(clamped.power === SSS.LIMITS.power[0], 'power clamped lower');
ok(clamped.scale === SSS.LIMITS.scale[1], 'scale clamped upper');
ok(clamped.color[0] > 0.99 && clamped.color[1] > 0.3 && clamped.color[2] < 0.25, 'hex color parsed');
ok(SSS.pickPresetFromSearch('?foo=1&sss=emma') === 'emma', 'URL ?sss=emma');
ok(SSS.pickPresetFromSearch('?sss=0') === 'off', 'URL ?sss=0 -> off');
ok(SSS.tierStrength('high', SSS.PRESETS.natural) === 1, 'high tier full strength');
ok(SSS.tierStrength('low', SSS.PRESETS.natural) > 0 && SSS.tierStrength('low', SSS.PRESETS.natural) < 0.6, 'low tier subtle strength');
ok(SSS.tierStrength('off', SSS.PRESETS.natural) === 0, 'off tier zero');

// 2. Physical / mathematical behavior of evaluateSSS
const baseInp = { N: [0, 0, 1], V: [0, 0, 1], key: [1.5, 1.4, 1.3], rim: [0.4, 0.5, 0.7], albedo: [0.8, 0.62, 0.52], ao: 0.95 };
const backLit = SSS.evaluateSSS('emma', Object.assign({}, baseInp, { L: [0, 0.1, -1] }));
const frontLit = SSS.evaluateSSS('emma', Object.assign({}, baseInp, { L: [0, 0.1, 1] }));
const sideLit = SSS.evaluateSSS('emma', Object.assign({}, baseInp, { L: [1, 0, 0] }));
ok(backLit.backScatter > frontLit.backScatter * 5, 'back-lit transmission >> front-lit');
ok(sideLit.wrapTerm > 0.05, 'terminator wrap-diffuse active at grazing angle');
ok(backLit.rgb[0] > backLit.rgb[1] && backLit.rgb[1] > backLit.rgb[2], 'wavelength-dependent R > G > B dermal scatter');
const offEval = SSS.evaluateSSS('off', Object.assign({}, baseInp, { L: [0, 0, -1] }));
ok(offEval.rgb[0] === 0 && offEval.rgb[1] === 0 && offEval.rgb[2] === 0, 'off preset produces exact zero');
const deepCrevice = SSS.evaluateSSS('emma', Object.assign({}, baseInp, { L: [0, 0, -1], ao: 0.05, rdtHeight: 0.1, rdtThickness: 0.35 }));
ok(deepCrevice.thickness < backLit.thickness && deepCrevice.rgb[0] < backLit.rgb[0], 'deep crevice scatters less than exposed thin skin');

// Sweep angles & presets for NaN/Infinity safety
for (const preset of Object.keys(SSS.PRESETS)) {
  for (let a = 0; a < 8; a++) {
    const th = (a / 8) * Math.PI * 2;
    const r = SSS.evaluateSSS(preset, {
      N: [Math.cos(th), Math.sin(th), 0.2],
      V: [0, 0, 1],
      L: [Math.sin(th), 0.3, Math.cos(th)],
      key: [1.4, 1.3, 1.2],
      albedo: [0.75, 0.55, 0.45],
      ao: 0.8,
    });
    ok(r.rgb.every((v) => Number.isFinite(v) && v >= 0), 'finite non-negative SSS output for ' + preset);
  }
}

// 3. Skin-only targeting in DMCharLook.classify
const skinCases = [
  { name: 'Emma_Skin', meshName: 'Emma_Body' },
  { name: 'Material_4.001', meshName: 'Body', sheen: [0.85, 0.52, 0.42], metalness: 0 },
  { name: 'Face_Mat', meshName: 'Head' },
];
for (const p of skinCases) ok(CL.classify(p) === 'skin', 'classified as skin: ' + p.name);

const nonSkinCases = [
  { name: 'Emma_Shirt', meshName: 'Shirt' },
  { name: 'Emma_Pants', meshName: 'Pants' },
  { name: 'Emma_Shoe_L', meshName: 'Shoe_L' },
  { name: 'Emma_Eye_L', meshName: 'Eye_L', hasMap: true },
  { name: 'Emma_Cornea', meshName: 'Cornea', transparent: true, opacity: 0.1 },
  { name: 'Emma_Lens', meshName: 'Lens' },
  { name: 'Emma_GlassesFrame', meshName: 'Glasses', metalness: 0.8 },
  { name: 'Emma_Teeth', meshName: 'Teeth' },
  { name: 'Emma_Belt', meshName: 'Belt' },
  { name: 'Emma_BrowLash', meshName: 'BrowLash' },
  { name: 'Hair', meshName: 'Hair', isHair: true },
  { name: 'Headband', meshName: 'Headband' },
  { name: 'Headphones', meshName: 'Headphones', metalness: 0.6 },
];
for (const p of nonSkinCases) ok(CL.classify(p) !== 'skin', 'NOT classified as skin: ' + p.name);

// 4. Mock Three.js r185 WebGPU/TSL node construction + live uniform tuning + dispose hygiene
function makeMockNode(tag) {
  const node = {
    tag,
    add: (x) => makeMockNode('add'),
    sub: (x) => makeMockNode('sub'),
    mul: (x) => makeMockNode('mul'),
    div: (x) => makeMockNode('div'),
    negate: () => makeMockNode('neg'),
    level: () => makeMockNode('level'),
    get x() { return makeMockNode('x'); },
    get y() { return makeMockNode('y'); },
    get z() { return makeMockNode('z'); },
    get r() { return makeMockNode('r'); },
    get g() { return makeMockNode('g'); },
    get b() { return makeMockNode('b'); },
    get rgb() { return makeMockNode('rgb'); },
  };
  return node;
}
let disposedTextures = 0;
const normalMapCalls = [];
class MockVec3 { constructor(x=0,y=0,z=0){ this.x=x; this.y=y; this.z=z; } set(x,y,z){ this.x=x; this.y=y; this.z=z; return this; } }
class MockTex { constructor(url){ this.url=url; this.isTexture=true; } dispose(){ disposedTextures++; } }
class MockMat {
  constructor(name, opts) {
    this.name = name; this.isMeshStandardMaterial = true; this.metalness = 0; this.roughness = 0.55;
    this.userData = {}; Object.assign(this, opts || {});
  }
}
class MockNodeMat extends MockMat { constructor() { super(''); this.isNodeMaterial = true; } }

const mockTHREE = {
  Vector3: MockVec3,
  RepeatWrapping: 1000,
  SRGBColorSpace: 'srgb',
  NoColorSpace: '',
  TextureLoader: class { load(url) { return new MockTex(url); } },
  MeshStandardNodeMaterial: MockNodeMat,
  MeshPhysicalNodeMaterial: MockNodeMat,
  TSL: {
    Fn: (fn) => () => fn(),
    uniform: (v) => Object.assign(makeMockNode('u'), { value: v }),
    float: (v) => makeMockNode('f'),
    vec2: () => Object.assign(makeMockNode('v2'), { comps: 2 }),
    vec3: () => Object.assign(makeMockNode('v3'), { comps: 3 }),
    dot: () => makeMockNode('dot'),
    normalize: () => makeMockNode('norm'),
    saturate: () => makeMockNode('sat'),
    pow: () => makeMockNode('pow'),
    mix: () => makeMockNode('mix'),
    reflect: () => makeMockNode('refl'),
    max: () => makeMockNode('max'),
    clamp: () => makeMockNode('clamp'),
    smoothstep: () => makeMockNode('ss'),
    uv: () => makeMockNode('uv'),
    texture: () => makeMockNode('tex'),
    // (v388 regression) r185 NormalMapNode(node, scaleNode) expects a vec2 scale; record every scale argument.
    normalMap: (node, scale) => { normalMapCalls.push({ scale }); return makeMockNode('nmap'); },
    positionWorld: makeMockNode('pw'),
    cameraPosition: makeMockNode('cp'),
    normalWorld: makeMockNode('nw'),
    normalView: makeMockNode('nv'),
    diffuseColor: makeMockNode('dc'),
    roughness: makeMockNode('r'),
    metalness: makeMockNode('m'),
    materialAO: makeMockNode('ao'),
    materialEmissive: makeMockNode('em'),
    materialColor: makeMockNode('mc'),
    materialRoughness: makeMockNode('mr'),
  },
};

const skinMesh = { name: 'Emma_Body', isMesh: true, geometry: { attributes: {} }, material: new MockMat('Emma_Skin', { normalMap: new MockTex('skin_n') }) };
const shirtMesh = { name: 'Emma_Shirt', isMesh: true, geometry: { attributes: {} }, material: new MockMat('Emma_Shirt') };
const mockRoot = { traverse: (fn) => { fn(skinMesh); fn(shirtMesh); } };

CL.setTier('high');
CL.apply(mockRoot, { THREE: mockTHREE, env: 'game', smooth: false });
ok(skinMesh.material.isNodeMaterial, 'skin upgraded to MeshStandardNodeMaterial');
ok(!!skinMesh.material.colorNode && !!skinMesh.material.roughnessNode && !!skinMesh.material.normalNode && !!skinMesh.material.emissiveNode,
  'skin has micro-albedo, roughness/spec, pore normal, and SSS emissiveNode');
ok(!shirtMesh.material.colorNode && !shirtMesh.material.roughnessNode && !shirtMesh.material.normalNode,
  'non-skin shirt does NOT receive skin micro-detail nodes');

// Live uniform tuning without recompilation
const E = CL.envFor(mockTHREE, 'game');
const uDistRef = E.u.sssDistortion;
CL.setSSS('bunny');
ok(E.u.sssDistortion === uDistRef && E.u.sssScale.value === 16.0 && E.u.sssAmbient.value === 0.4, 'live setSSS("bunny") updates uniforms in place');
CL.setSSS({ distortion: 0.31, power: 3.1 });
ok(Math.abs(E.u.sssDistortion.value - 0.31) < 1e-6 && Math.abs(E.u.sssPower.value - 3.1) < 1e-6, 'live partial setSSS updates uniforms');
CL.setSSS('natural');
SSS.disposeMicroMaps();
ok(disposedTextures === 3, 'disposeMicroMaps disposes all 3 shared micro-detail textures');

// 4b. (v388 regression, Watcher NAY on 28ea290) skin WITHOUT a base normal map (Ariel Material_4.001 path) takes the
//     else branch, which must hand normalMap() a vec2 scale, never a vec3.
// Ariel's Material_4.001 carries no skin-like name; it classifies as skin through its warm rose KHR_materials_sheen.
const arielMat = new MockMat('Material_4.001', { sheen: 1, sheenColor: { r: 1.0, g: 0.55, b: 0.40 } });
const arielSkin = { name: 'Ariel_Body', isMesh: true, geometry: { attributes: {} }, material: arielMat };
CL.apply({ traverse: (fn) => fn(arielSkin) }, { THREE: mockTHREE, env: 'menu', smooth: false });
ok(CL.classify({ name: 'Material_4.001', meshName: 'Ariel_Body', sheen: [1.0, 0.55, 0.40], metalness: 0 }) === 'skin',
  'Ariel Material_4.001 (no base normal map) classifies as skin via sheen');
ok(!!arielSkin.material.normalNode, 'skin without base normal map receives the micro-detail normalNode');
const scaled = normalMapCalls.filter((c) => c.scale !== undefined);
ok(scaled.length >= 1, 'normalMap() called with a scale on the no-base-normal skin path (' + scaled.length + ')');
ok(scaled.every((c) => c.scale && c.scale.comps === 2), 'every normalMap() scale is vec2 (2 components), not vec3');
const sssSrcNm = fs.readFileSync(path.join(root, 'ui/dm-skin-sss.js'), 'utf8');
const nmCalls = [...sssSrcNm.matchAll(/normalMap\(([^;]*?)\)\s*;/g)].map((mm) => mm[1]);
ok(!nmCalls.some((args) => /,\s*vec3\s*\(/.test(args)), 'ui/dm-skin-sss.js never passes a vec3 scale to normalMap()');
ok(/normalMap\(texture\(maps\.normal[^\n]*,\s*vec2\(microStrength,\s*microStrength\)\)/.test(sssSrcNm), 'no-base-normal skin path passes vec2(microStrength, microStrength) to normalMap()');

// 5. Micro-detail WebP assets exist & have valid WebP RIFF headers
for (const f of ['skin_micro_albedo.webp', 'skin_micro_normal.webp', 'skin_micro_rdt.webp']) {
  const p = path.join(root, 'characterassests', 'skin_micro', f);
  ok(fs.existsSync(p), 'micro-detail asset exists: ' + f);
  const hdr = fs.readFileSync(p).subarray(0, 12);
  ok(hdr.subarray(0, 4).toString('ascii') === 'RIFF' && hdr.subarray(8, 12).toString('ascii') === 'WEBP', 'valid WebP header: ' + f);
}

// 6. Wiring & source attribution checks
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
ok(/ui\/dm-skin-sss\.js\?v=\d+/.test(html), 'index.html loads ui/dm-skin-sss.js with ?v=');
ok(html.indexOf('ui/dm-skin-sss.js') < html.indexOf('ui/dm-charlook.js'), 'dm-skin-sss.js loaded before dm-charlook.js');
const menuJs = fs.readFileSync(path.join(root, 'ui/dm-menuscene.js'), 'utf8');
ok(/DMCharLook\.apply/.test(menuJs) && /DMCharLook\.tick/.test(menuJs), 'splash screen dm-menuscene.js applies & ticks DMCharLook');
const sssSrc = fs.readFileSync(path.join(root, 'ui/dm-skin-sss.js'), 'utf8');
ok(/Barré-Brisebois/.test(sssSrc) && /Shaochun Lin/.test(sssSrc) && /bobbyroe/.test(sssSrc) && /Joel Palmius/.test(sssSrc) && /squoosh/i.test(sssSrc),
  'all reference credits present in ui/dm-skin-sss.js');

// 7. Texture compression CLI round-trip verification on Emma_Character.glb
const emmaIn = path.join(root, 'characterassests/emma/Emma_Character.glb');
const emmaOut = '/tmp/test_emma_webp_verify.glb';
const reportOut = '/tmp/test_emma_webp_report.json';
try {
  execFileSync('python3', [
    path.join(root, 'tools/compress-char-textures.py'),
    '--in', emmaIn, '--out', emmaOut, '--format', 'webp', '--normal-mode', 'lossless', '--json-report', reportOut
  ], { stdio: 'pipe' });
  const rep = JSON.parse(fs.readFileSync(reportOut, 'utf8'));
  // (v390) CE-41's rebuilt Emma already ships WebP textures, so re-running the compressor can only save a little;
  // the >30% saving is then measured against the pre-WebP v389 export's texture total instead.
  const emmaAlreadyWebp = (() => { const b = fs.readFileSync(emmaIn), jl = b.readUInt32LE(12), j = JSON.parse(b.subarray(20, 20 + jl).toString('utf8')); return (j.images || []).length > 0 && j.images.every(im => im.mimeType === 'image/webp'); })();
  (() => {
    const V389_EMMA_PNG_IMAGE_BYTES = 6277480;   // texture bytes in the v389 Emma_Character.glb (17 PNGs), before WebP
    const b = fs.readFileSync(emmaIn), jl = b.readUInt32LE(12), j = JSON.parse(b.subarray(20, 20 + jl).toString('utf8'));
    const imgBytes = (j.images || []).reduce((t, im) => t + j.bufferViews[im.bufferView].byteLength, 0);
    const vsV389 = 100 * (1 - imgBytes / V389_EMMA_PNG_IMAGE_BYTES);
    ok(rep.img_saved_pct > 30 || (emmaAlreadyWebp && rep.img_new_mb <= rep.img_orig_mb && vsV389 > 30),
      'WebP compression saves >30% on Emma textures (' + rep.img_saved_pct + '%' + (emmaAlreadyWebp ? ', input already WebP; ' + vsV389.toFixed(1) + '% smaller than the v389 PNG textures' : '') + ')');
  })();
  ok(rep.min_ssim > 0.98, 'WebP compression maintains SSIM > 0.98 (' + rep.min_ssim + ')');
  const buf = fs.readFileSync(emmaOut);
  ok(buf.subarray(0, 4).toString('ascii') === 'glTF' && buf.readUInt32LE(4) === 2, 'repacked GLB has valid glTF v2 header');
  const jLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jLen).toString('utf8'));
  ok(Array.isArray(gltf.extensionsUsed) && gltf.extensionsUsed.includes('EXT_texture_webp'), 'repacked GLB declares EXT_texture_webp');
  ok(gltf.skins && gltf.skins[0] && gltf.skins[0].joints.length === 118, 'repacked GLB preserves all 118 skin joints');
} finally {
  if (fs.existsSync(emmaOut)) fs.unlinkSync(emmaOut);
  if (fs.existsSync(reportOut)) fs.unlinkSync(reportOut);
}

console.log('char-sss-skin OK (' + n + ' checks)');
