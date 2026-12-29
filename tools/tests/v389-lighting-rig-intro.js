/* tools/tests/v389-lighting-rig-intro.js — Comprehensive unit & asset tests for v389 */
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..', '..');
let n = 0;
function ok(cond, msg) { assert.ok(cond, msg); n++; }

// 1. DMHybridShadows unit checks
const H = require(path.join(ROOT, 'ui/dm-hybrid-shadows.js'));
ok(typeof H.contactOcclusionCPU === 'function', 'DMHybridShadows exports contactOcclusionCPU');
ok(typeof H.configureKeyShadow === 'function', 'DMHybridShadows exports configureKeyShadow');
ok(typeof H.trackShadowFocus === 'function', 'DMHybridShadows exports trackShadowFocus');
ok(typeof H.enableCharacterShadows === 'function', 'DMHybridShadows exports enableCharacterShadows');

const litVis = H.contactOcclusionCPU([0, 1, 0], [0, 0.5, 0.866], [0.2, 0.9, 0.3], 1.0);
const creaseVis = H.contactOcclusionCPU([0, -0.8, -0.6], [0, 0.2, 0.98], [0.2, 0.9, 0.3], 1.0);
ok(Number.isFinite(litVis) && litVis > 0.9, 'lit upward surface has high contact visibility (' + litVis.toFixed(3) + ')');
ok(Number.isFinite(creaseVis) && creaseVis < litVis - 0.35 && creaseVis >= H.DEFAULTS.minVis - 1e-6, 'shadowed downward crease has sculptural contact darkening (' + creaseVis.toFixed(3) + ')');

// configureKeyShadow & trackShadowFocus
const mockCam = { near: 0.1, far: 100, left: -10, right: 10, top: 10, bottom: -10, updated: false, updateProjectionMatrix() { this.updated = true; } };
const mockLight = {
  isDirectionalLight: true, castShadow: false, userData: {},
  position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
  target: { position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, updated: false, updateMatrixWorld() { this.updated = true; } },
  shadow: { mapSize: { x: 512, y: 512, set(a, b) { this.x = a; this.y = b; } }, bias: 0, normalBias: 0, radius: 1, camera: mockCam }
};
H.configureKeyShadow(mockLight, { mapSize: 1024, half: 1.9, near: 0.4, far: 12, bias: -0.00025, normalBias: 0.028, radius: 2.5 });
ok(mockLight.castShadow === true && mockLight.shadow.mapSize.x === 1024 && mockCam.right === 1.9 && mockCam.updated, 'configureKeyShadow configures shadow map & tight frustum');
H.trackShadowFocus(mockLight, { x: 10.123, y: 2.5, z: -4.77 }, { x: 0, y: 1, z: 0 }, { distance: 5, half: 2.0 });
ok(mockLight.target.updated && Math.abs(mockLight.position.y - (mockLight.target.position.y + 5)) < 1e-4, 'trackShadowFocus repositions light around target with texel snapping');

// enableCharacterShadows
const meshes = [
  { isMesh: true, isSkinnedMesh: true, name: 'Emma_Body', castShadow: false, receiveShadow: false, frustumCulled: true },
  { isMesh: true, name: 'EmmaHairStrands', castShadow: true, receiveShadow: true },
  { isMesh: true, name: 'Emma_Cornea_L', castShadow: true, receiveShadow: true },
];
H.enableCharacterShadows({ traverse(fn) { meshes.forEach(fn); } });
ok(meshes[0].castShadow === true && meshes[0].receiveShadow === true && meshes[0].frustumCulled === false, 'enableCharacterShadows enables shadows & disables frustum culling on body SkinnedMesh');
ok(meshes[1].castShadow === false && meshes[1].receiveShadow === false, 'enableCharacterShadows excludes hair strands');
ok(meshes[2].castShadow === false && meshes[2].receiveShadow === true, 'enableCharacterShadows excludes glass/cornea from casting');

// 2. Source wiring checks: DMCharLook, DMSkinSSS, DMMenuWorld, DMCharSelect, DMMenuScene, index.html
const clSrc = fs.readFileSync(path.join(ROOT, 'ui/dm-charlook.js'), 'utf8');
ok(/getHybrid/.test(clSrc) && /buildContactVisNode/.test(clSrc), 'dm-charlook.js integrates DMHybridShadows contact occlusion & IBL');
ok(/const envName = ctx\.env \|\| 'game'; const E = S\.envs\[envName\];/.test(clSrc), 'DMCharLook.tick updates requested env (menu/studio/game) instead of hardcoding game');
ok(/rigStudio[\s\S]*?configureKeyShadow/.test(clSrc), 'DMCharLook.rigStudio enables key shadow map');

const sssSrc = fs.readFileSync(path.join(ROOT, 'ui/dm-skin-sss.js'), 'utf8');
ok(!/normalMap\([^)]*vec3\(/.test(sssSrc), 'dm-skin-sss.js never passes vec3 scale to normalMap()');
ok(/toneGain/.test(sssSrc) && /vec3\(1\.26,\s*1\.24,\s*1\.22\)/.test(sssSrc) && /vec3\(0\.94,\s*0\.87,\s*0\.83\)/.test(sssSrc), 'dm-skin-sss.js restores Ariel brightness and warms Emma skin tone');
ok(/div\(vec3\(0\.967,\s*0\.948,\s*0\.936\)\)/.test(sssSrc), 'dm-skin-sss.js normalizes skin_micro_albedo around linear mean');

const hsSrc = fs.readFileSync(path.join(ROOT, 'hair_strands.js'), 'utf8');
ok(/Math\.min\(0\.78,\s*t\[0\] \* r\)/.test(hsSrc) && /Math\.min\(1\.45,/.test(hsSrc), 'hair_strands.js clamps tinted vertex colors <= 0.78 linear (prevents magenta HDR blow-out)');
ok(/Math\.max\(0\.82,\s*meta\.roughness/.test(hsSrc), 'hair_strands.js enforces hair roughness >= 0.82');

const mwSrc = fs.readFileSync(path.join(ROOT, 'ui/dm-menuworld.js'), 'utf8');
ok(/intensity:\s*cards\s*\?\s*28\s*:\s*18/.test(mwSrc), 'dm-menuworld.js bayStudioRig rebalanced cards spot intensity (64 -> 28)');
ok(/configureKeyShadow/.test(mwSrc), 'dm-menuworld.js applyBayStudioLights enables key shadow map');

const csSrc = fs.readFileSync(path.join(ROOT, 'ui/dm-charselect.js'), 'utf8');
ok(/pad\.receiveShadow\s*=\s*true/.test(csSrc), 'dm-charselect.js enables pad.receiveShadow');
ok(/(?:DMCharLook\.tick\(dt,\s*\{\s*THREE:\s*W\.THREE,\s*scene:\s*S\.X\.scene,\s*env:\s*'studio'\s*\}\)|DMCharLook\.tick\(dt,\s*_csLookOpts\))/.test(csSrc) && /env:\s*'studio'/.test(csSrc), 'dm-charselect.js ticks DMCharLook for studio env');

// 3. Issue #4: Emma defaultHands frame-0 quaternions
const charsSrc = fs.readFileSync(path.join(ROOT, 'ui/dm-chars.js'), 'utf8');
ok(/defaultHands:\s*\{[^}]*"LeftHand":\[/.test(charsSrc) && /"RightHand":\[/.test(charsSrc), 'dm-chars.js defines Emma defaultHands frame-0 quaternions');
const msSrc = fs.readFileSync(path.join(ROOT, 'ui/dm-menuscene.js'), 'utf8');
ok(/def\.defaultHands/.test(msSrc) && /hands:\s*initHands/.test(msSrc), 'dm-menuscene.js applies Emma defaultHands on frame 0 before clips download');

// 4. Issue #5: Resume Game fly-off animation restored
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
ok(/ui\/dm-hybrid-shadows\.js\?v=\d+/.test(html) && html.indexOf('ui/dm-hybrid-shadows.js') < html.indexOf('ui/dm-charlook.js'), 'index.html loads dm-hybrid-shadows.js before dm-charlook.js');
ok(/const _fromMenu=\(STATE\.screen==='menu'\|\|STATE\.screen==='loading'\);/.test(html), 'launchFlight triggers _introBegin from menu even when flightInited is true');
ok(/cv\.style\.transition='';\s*cv\.style\.opacity='1';/.test(html), '_introBegin resets menu canvas opacity to 1');
ok(/performance\.now\(\)-\(INTRO\.t0v\|\|0\)<650/.test(html) && /#jots-mode,#resume-btn,#start-btn/.test(html), '_introSkipTap protects launch tap with 650ms window & button exclusion');
ok(/M\._ctx\.duoReady\(\)/.test(html), '_introReadyToFly waits briefly for duoReady()');
ok(/DM_MENUSCENE\.introReset/.test(html), 'returnToMenu resets menu intro state');
ok(/Promise\.race\(\[Promise\.resolve\(pc\)/.test(msSrc), 'dm-menuscene.js bounds compileAsync wait so WebGPU compile never stalls fly-off');

// 5. Issue #2 + Steering: Emma_Character.glb scale parity, backface culling, weights, clearance
function loadGlb(p) {
  const b = fs.readFileSync(p);
  const jl = b.readUInt32LE(12);
  const j = JSON.parse(b.subarray(20, 20 + jl).toString('utf8'));
  const bo = 20 + jl + 8;
  const acc = (i) => {
    const a = j.accessors[i], bv = j.bufferViews[a.bufferView];
    const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type];
    const off = bo + (bv.byteOffset || 0) + (a.byteOffset || 0);
    if (a.componentType === 5126 && !bv.byteStride || (a.componentType === 5126 && bv.byteStride === comps * 4)) return new Float32Array(b.buffer, b.byteOffset + off, a.count * comps);
    // (v390) quantized GLBs (KHR_mesh_quantization): decode 16-bit / 8-bit accessors, normalized or not, honouring byteStride
    {
      const CT = { 5120: [1, (o) => b.readInt8(o)], 5121: [1, (o) => b.readUInt8(o)], 5122: [2, (o) => b.readInt16LE(o)], 5123: [2, (o) => b.readUInt16LE(o)], 5125: [4, (o) => b.readUInt32LE(o)], 5126: [4, (o) => b.readFloatLE(o)] }[a.componentType];
      const [sz, rd] = CT, stride = bv.byteStride || sz * comps, out = new Float32Array(a.count * comps);
      const den = a.normalized ? { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType] : 1;
      for (let k = 0; k < a.count; k++) for (let c = 0; c < comps; c++) { let v = rd(off + k * stride + c * sz); if (den !== 1) v = Math.max(v / den, -1); out[k * comps + c] = v; }
      return out;
    }
    if (a.componentType === 5123) return new Uint16Array(b.buffer, b.byteOffset + off, a.count * comps);
    return new Uint8Array(b.buffer, b.byteOffset + off, a.count * comps);
  };
  return { j, acc };
}

const emma = loadGlb(path.join(ROOT, 'characterassests/emma/Emma_Character.glb'));
let ymin = 1e9, ymax = -1e9;
const meshMap = {};
for (const m of emma.j.meshes) {
  const pr = m.primitives[0];
  // (v390) quantized GLBs: use bind-pose skinned positions (metres) instead of raw normalized accessor values
  const ni = emma.j.nodes.findIndex(n => n.mesh != null && emma.j.meshes[n.mesh] === m);
  const pos = (ni >= 0 && require('./lib/glb-bindpose.js').isQuantized(emma.j, pr)) ? require('./lib/glb-bindpose.js').bindPositions(emma.j, emma.acc, ni) : emma.acc(pr.attributes.POSITION);
  const w0 = emma.acc(pr.attributes.WEIGHTS_0);
  for (let i = 1; i < pos.length; i += 3) { if (pos[i] < ymin) ymin = pos[i]; if (pos[i] > ymax) ymax = pos[i]; }
  meshMap[m.name] = { pos, w0, mat: emma.j.materials[pr.material] };
  // (v390) CE-41 renamed the body mesh data to 'Emma_Body.001'; the node is still 'Emma_Body', so index by node name too
  if (ni >= 0 && emma.j.nodes[ni].name && !meshMap[emma.j.nodes[ni].name]) meshMap[emma.j.nodes[ni].name] = meshMap[m.name];
}
const emmaH = ymax - ymin;
ok(Math.abs(emmaH - 1.7204) < 0.003, 'Emma_Character.glb height matches Ariel 1:1 (' + emmaH.toFixed(4) + ' m vs 1.7204 m)');
ok(Math.abs(ymin) < 0.003, 'Emma feet planted at Y=0 (' + ymin.toFixed(4) + ' m)');
ok(emma.j.skins[0].joints.length === 118, 'Emma keeps all 118 skeleton joints');

for (const cname of ['Emma_Shirt', 'Emma_Pants', 'Emma_Belt', 'Emma_Body']) {
  const entry = meshMap[cname];
  ok(!!entry, cname + ' present');
  ok(!entry.mat.doubleSided, cname + ' has doubleSided=false (backface culling enabled)');
  let zeroW = 0;
  for (let i = 0; i < entry.w0.length; i += 4) {
    const s = entry.w0[i] + entry.w0[i + 1] + entry.w0[i + 2] + entry.w0[i + 3];
    if (s < 0.99 || s > 1.01) zeroW++;
  }
  ok(zeroW === 0, cname + ' all vertex weights normalized to 1.0 (' + zeroW + ' bad)');
}

// Guardrails
ok(/const ATMO_DEFAULT_AGL=46;/.test(html), 'ATMO_DEFAULT_AGL remains 46');
ok(!/THREE\.LineLoop/.test(fs.readFileSync(path.join(ROOT, 'ui/dm-hybrid-shadows.js'), 'utf8')), 'no THREE.LineLoop in dm-hybrid-shadows.js');

console.log('v389-lighting-rig-intro OK (' + n + ' checks)');
