// node tools/tests/glasses-flash.js — t1472 glasses flashlight (ui/dm-flash.js) with REAL three.js (r185 core) and the REAL character GLB data:
// the glasses frame ('Mesh 1', skinned 100 % to 'Head') and the Head bone's inverse bind matrix are read from
// characterassests/Meshy_AI_Autumn_biped_Character_output.glb (not edited). Asserts: the LED bar is a runtime mesh parented to the Head bone, sits on
// the top rim of the glasses over the bridge, ~1/3 of the frame width and only a few mm tall (black casing + white LED strip); it is NOT a collision
// solid (DMCollide count unchanged, raycast ignores it); toggle on/off; discrete lumen steps 750 / 1250 / 2000 / 3000 / 4000 with clamping; the beam
// is a shadow-casting spot created once (kept at intensity 0 when off; the shadow details are tools/tests/flash-light.js), carried in her top-level scene along the glasses' forward axis; tick allocates
// nothing; session only (no storage). UI placement is tools/tests/sys-strip.py (Chromium).
// three.js: THREE_CORE=/path/to/three.core.js, else /workspace/three185/three.core.js or node_modules/three; SKIP (exit 0) if none.
'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
const cands = [process.env.THREE_CORE, '/workspace/three185/three.core.js', path.join(root, 'node_modules/three/build/three.core.js')].filter(Boolean);
const tp = cands.find(p => fs.existsSync(p));
if (!tp) { console.log('glasses-flash: SKIP (no three.core.js; set THREE_CORE)'); process.exit(0); }
let fails = 0, n = 0; const ok = (c, m) => { n++; if (!c) { fails++; console.log('  FAIL ' + m); } else if (process.env.VERBOSE) console.log('  ok   ' + m); };
(async () => {
  const THREE = await import(tp);
  globalThis.window = globalThis; globalThis.location = { search: '' }; globalThis.THREE = THREE;
  require('../../ui/dm-collide.js'); require('../../ui/dm-collide-game.js'); const W = globalThis.DMCollide;
  // ── the real GLB: Mesh 1 bind-pose positions + Head inverse bind matrix
  const b = fs.readFileSync(path.join(root, 'characterassests/Meshy_AI_Autumn_biped_Character_output.glb')), jl = b.readUInt32LE(12), J = JSON.parse(b.slice(20, 20 + jl).toString()), bo = 20 + jl + 8;
  const acc = i => { const a = J.accessors[i], v = J.bufferViews[a.bufferView], nc = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type]; if (![5126, 5122, 5123, 5121, 5120].includes(a.componentType)) throw new Error('unsupported component type ' + a.componentType); const qsz = { 5126: 4, 5122: 2, 5123: 2, 5121: 1, 5120: 1 }[a.componentType]; const qrd = { 5126: (o) => b.readFloatLE(o), 5122: (o) => b.readInt16LE(o), 5123: (o) => b.readUInt16LE(o), 5121: (o) => b.readUInt8(o), 5120: (o) => b.readInt8(o) }[a.componentType]; const qden = a.normalized ? ({ 5122: 32767, 5123: 65535, 5121: 255, 5120: 127 }[a.componentType] || 1) : 1; const st = v.byteStride || nc * qsz, out = new Float32Array(a.count * nc); for (let k = 0; k < a.count; k++) for (let c = 0; c < nc; c++) { let q = qrd(bo + (v.byteOffset || 0) + (a.byteOffset || 0) + k * st + c * qsz); if (qden !== 1) q = Math.max(q / qden, -1); out[k * nc + c] = q; } return out; };
  const ni = J.nodes.findIndex(x => x.name === 'Mesh 1'); ok(ni >= 0 && J.nodes[ni].skin != null, "GLB: glasses frame node 'Mesh 1' (skinned)");
  const prim = J.meshes[J.nodes[ni].mesh].primitives[0], pos = require('./lib/glb-bindpose.js').isQuantized(J, prim) ? require('./lib/glb-bindpose.js').bindPositions(J, acc, ni) : acc(prim.attributes.POSITION);   // (v390) quantized GLB: bind-pose metres
  const skin = J.skins[J.nodes[ni].skin], hj = skin.joints.findIndex(j => J.nodes[j].name === 'Head'); ok(hj >= 0, 'GLB: Head joint');
  const ibm = acc(skin.inverseBindMatrices).slice(hj * 16, hj * 16 + 16);
  // frame metrics straight from the vertices (independent of the module): front face, top over the bridge, front width
  let zf = -1e9; for (let i = 0; i < pos.length; i += 3) zf = Math.max(zf, pos[i + 2]);
  let x0 = 1e9, x1 = -1e9, top = -1e9; for (let i = 0; i < pos.length; i += 3) { if (pos[i + 2] < zf - 0.027) continue; x0 = Math.min(x0, pos[i]); x1 = Math.max(x1, pos[i]); if (Math.abs(pos[i]) < 0.02) top = Math.max(top, pos[i + 1]); }
  const fw = x1 - x0;
  // a rig like GLTFLoader's: CHAR.root > Head bone (bind pose) ; SkinnedMesh 'Mesh_1' bound with the GLB inverse bind matrix
  const rootG = new THREE.Group(), head = new THREE.Bone(); head.name = 'Head';
  new THREE.Matrix4().fromArray(ibm).invert().decompose(head.position, head.quaternion, head.scale); rootG.add(head);
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const cnt = pos.length / 3; geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(cnt * 4), 4)); const sw = new Float32Array(cnt * 4); for (let i = 0; i < cnt; i++) sw[i * 4] = 1; geo.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial()); mesh.name = 'Mesh_1'; rootG.add(mesh);
  rootG.updateMatrixWorld(true); mesh.bind(new THREE.Skeleton([head], [new THREE.Matrix4().fromArray(ibm)]), new THREE.Matrix4());
  const scene = new THREE.Scene(); scene.add(rootG); rootG.scale.setScalar(1.92);   // her terrain size (any scale: the bar rides the bone)
  require('../../ui/dm-flash.js'); const F = globalThis.DMFlash;
  const before = W.count(); const regs = []; const _ro = W.regObject; W.regObject = (...a) => { regs.push(a[0]); return _ro.apply(W, a); };
  ok(F.attach({ root: rootG, bones: { Head: head } }) === true, 'attach() on the real glasses mesh / Head bone');
  ok(F.attach({ root: rootG }) === false, 'attach() is once per character');
  const g = F.S.led; ok(g && g.name === 'jots_glasses_led' && g.parent === head, "LED group 'jots_glasses_led' is a child of the Head bone (the glasses' bone)");
  ok(F.S.casing.name === 'jots_glasses_led_casing' && F.S.strip.name === 'jots_glasses_led_strip', 'casing + strip meshes');
  ok(F.S.casing.material.color.getHex() <= 0x101010 && F.S.strip.material.color.r > 0.1 && F.S.strip.material.toneMapped === false, 'black casing, white (unlit, not tone-mapped) LED strip');
  const D = F.S.dims;
  ok(Math.abs(D.frame.width - fw) < 1e-4 && Math.abs(D.frame.top - top) < 1e-4 && Math.abs(D.frame.front - zf) < 1e-4, 'proportions measured from the GLB frame itself (width ' + fw.toFixed(4) + ' m, top ' + top.toFixed(4) + ', front ' + zf.toFixed(4) + ')');
  ok(Math.abs(D.len - fw / 3) < 1e-6 && D.len > 0.04 && D.len < 0.06, 'bar length ~1/3 of the frame width (' + (D.len * 1000).toFixed(1) + ' mm of ' + (fw * 1000).toFixed(1) + ' mm) — the marked line');
  ok(D.h >= 0.002 && D.h <= 0.004 && D.dep <= 0.007, 'very narrow: ' + (D.h * 1000).toFixed(1) + ' mm tall, ' + (D.dep * 1000).toFixed(1) + ' mm deep (rim band ' + (D.frame.band * 1000).toFixed(1) + ' mm)');
  // in the bind pose the bar sits on the top rim, centred over the bridge, flush with the front face (mesh space = CHAR.root local)
  rootG.scale.setScalar(1); rootG.updateMatrixWorld(true);
  const wp = new THREE.Vector3(); g.getWorldPosition(wp);
  ok(Math.abs(wp.x) < 1e-4 && Math.abs(wp.y - (top + D.h / 2)) < 2e-4 && Math.abs(wp.z - (zf - D.dep / 2 + 0.0006)) < 2e-4, 'on the top rim over the bridge: (' + wp.x.toFixed(4) + ', ' + wp.y.toFixed(4) + ', ' + wp.z.toFixed(4) + ')');
  const bx = new THREE.Box3().setFromObject(g); ok(bx.max.z <= zf + 0.0012 && bx.min.y >= top - 1e-4, 'does not sink into the frame or stick out in front of it');
  // NOT a collision solid
  ok(W.count() === before && regs.length === 0, 'DMCollide: nothing registered (' + before + ' -> ' + W.count() + ')');
  const code = fs.readFileSync(path.join(root, 'ui/dm-flash.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  ok(!/DMCollide|regObject|regChunk|addBox|addStatic/.test(code), 'dm-flash.js code never touches DMCollide');
  ok(g.userData.noCollide && F.S.casing.userData.noCollide && F.S.strip.userData.noCollide, 'userData.noCollide on every part');
  const rc = new THREE.Raycaster(new THREE.Vector3(0, wp.y, 1), new THREE.Vector3(0, 0, -1)); ok(rc.intersectObject(g, true).length === 0, 'raycasts (camera / ground probes) pass through it');
  // toggle + discrete lumen steps
  ok(!F.S.on && F.S.light === null, 'starts off, no light yet (nothing added to any scene)');
  ok(JSON.stringify(F.STEPS) === '[750,1250,2000,3000,4000]', 'lumen steps 750 / 1250 / 2000 / 3000 / 4000');
  ok(F.toggle() === true && F.S.light && F.S.light.isSpotLight, 'tap: on -> one SpotLight');
  const L = F.S.light; ok(L.castShadow === true && L.shadow.autoUpdate === false && !L.shadow.needsUpdate, 'real shadow-casting spot, map only updated on request (zero cost while off)'); ok(Math.abs(L.angle - 40 * Math.PI / 180) < 0.03 && L.penumbra >= 0.5 && L.penumbra <= 0.75, '(t1516) tight LED cone (40 deg window (was 54), ' + (L.angle * 180 / Math.PI).toFixed(0) + ' deg half-angle, penumbra ' + L.penumbra + ')'); ok(L.distance >= 150 && L.distance <= 300, 'reaches 150-300 m on the ground (range ' + L.distance + ')');
  ok(F.lumens() === 3000 && Math.abs(L.intensity - 3000 * F.LM_K) < 1e-9, 'default 3000 lm (v324: brighter default)'); ok(3000 * F.LM_K >= 500, 'strong output (>= 500 cd at the default step)');
  const seen = []; for (let i = 0; i < 5; i++) { F.setStep(i); seen.push([F.lumens(), L.intensity]); }
  ok(seen.map(s => s[0]).join() === '750,1250,2000,3000,4000' && seen.every((s, i) => !i || s[1] > seen[i - 1][1]), 'every step sets its lumens, brighter each step');
  ok(Math.abs(seen[0][1] / seen[4][1] - 750 / 4000) < 1e-9, 'intensity proportional to lumens (750 : 4000)');
  ok(F.setStep(-3) === 750 && F.setStep(99) === 4000 && F.setStep(2.7) === 2000, 'steps clamp / truncate (no in-between values)'); F.setStep(4);
  ok(F.toggle() === false && L.intensity === 0 && F.S.light === L, 'tap: off -> intensity 0, the same light kept (no light-count change = no recompile)');
  ok(F.toggle(true) === true && F.S.light === L && L.intensity === 4000 * F.LM_K, 'on again: same light, last step kept');
  // tick: the beam rides in her top-level scene along the glasses' forward axis
  rootG.rotation.y = 0.9; head.rotation.x += 0.2; scene.updateMatrixWorld(true);
  F.tick('walk'); ok(L.parent === scene && F.S.target.parent === scene, 'beam lives in her top-level scene (first person hides her body, not the beam)');
  const face = new THREE.Vector3(0, 0, D.dep * 0.5 + 0.0002).applyMatrix4(g.matrixWorld);   // (t1516) the centre of the bar's FRONT face, world
  ok(L.position.distanceTo(face) < 1e-6, 'beam origin = the FRONT face of the LED bar (' + (L.position.distanceTo(g.getWorldPosition(wp)) * 1000).toFixed(1) + ' mm ahead of the bar centre)');
  const fwd = new THREE.Vector3(0, 0, 1).transformDirection(g.matrixWorld), dir = F.S.target.position.clone().sub(L.position).normalize();
  { const pit = v => Math.atan2(v.y, Math.hypot(v.x, v.z)), brg = v => Math.atan2(v.x, v.z), tilt = F.S.tilt;   // (v322) on foot the axis is the glasses' forward tilted DOWN by S.tilt (same bearing); S.tilt = 0 -> exactly the forward axis
    ok(Math.abs(brg(dir) - brg(fwd)) < 1e-6 && Math.abs(pit(dir) - (pit(fwd) - tilt)) < 1e-6 && tilt > 0.05 && tilt < 0.1, 'aimed along the glasses forward axis, tilted ' + (tilt * 180 / Math.PI).toFixed(0) + ' deg down (follows the head bone)'); }
  ok(fwd.dot(new THREE.Vector3(0, 0, 1).applyQuaternion(rootG.quaternion)) > 0.8, 'forward = the way her face points');
  ok(F.S.aimHow === 'head', 'no camera hook: the glasses-forward aim (fallback / ?flashaim=head)');
  // (t1516) LOOK aim: with the camera hook the beam follows the CAMERA's view direction (the look stick), not her body / head.  Bird Temple case: her body faces the
  // MOVEMENT heading (rootG yaw 0.9) while the look stick has turned the camera to yaw -1.2 and pitched it 0.25 rad down; third person (camera behind and above her).
  { const cam = new THREE.PerspectiveCamera(60, 1, 0.01, 100); cam.rotation.order = 'YXZ'; cam.rotation.set(-0.25, -1.2, 0); cam.position.set(2, 3, 1); scene.add(cam); scene.updateMatrixWorld(true);
    F.hooks.cam = () => cam; F.tick('walk');
    const cf = new THREE.Vector3(); cam.getWorldDirection(cf); const d2 = F.S.target.position.clone().sub(L.position).normalize();
    ok(d2.distanceTo(cf) < 1e-6 && F.S.aimHow === 'camera', 'aim = the camera look direction (' + d2.toArray().map(v => v.toFixed(3)) + '), not the glasses / body forward (' + fwd.toArray().map(v => v.toFixed(3)) + ')');
    ok(d2.dot(fwd) < 0.9, 'the case that broke on the Bird Temple: body (movement) and look differ, the beam takes the look');
    ok(L.position.distanceTo(face) < 1e-6, 'origin stays on the bar front face with the camera aim');
    const c = F.cone(); ok(Math.abs(c.dir.x - cf.x) + Math.abs(c.dir.y - cf.y) + Math.abs(c.dir.z - cf.z) < 1e-6, 'DMFlash.cone().dir (fog shafts, DMVLight) = the camera look');
    // first person: the camera at her eyes, looking up 0.3 rad: the beam pitches with the look
    cam.position.copy(face); cam.rotation.set(0.3, 0.4, 0); cam.updateMatrixWorld(true); F.tick('walk'); cam.getWorldDirection(cf);
    ok(F.S.target.position.clone().sub(L.position).normalize().distanceTo(cf) < 1e-6, 'first person: follows the eyes (look up = beam up, no tilt added)');
    F.tick('space'); cam.getWorldDirection(cf); ok(F.S.target.position.clone().sub(L.position).normalize().distanceTo(cf) < 1e-6, 'vacuum / space profile: same look aim');
    F.tick('fly'); ok(F.S.target.position.clone().sub(L.position).normalize().distanceTo(cf) < 1e-6, 'atmosphere (fly): same look aim');
    // the beam never lights her own head: the near cutoff (scaled by her size) is zero inside ~0.14 m of the bar and full from ~0.5 m; a forward profile with no 360 glow
    const sc = Math.hypot(...g.matrixWorld.elements.slice(0, 3)), nc = [F.NEAR.lit[0] * sc, F.NEAR.lit[1] * sc];
    ok(F.nearK(0.05 * sc, nc) === 0 && F.nearK(0.12 * sc, nc) === 0 && F.nearK(0.6 * sc, nc) === 1, 'near cutoff: hair / brow / nose (< 0.14 m) get nothing, 0.6 m on gets everything');
    if (F.U) ok(Math.abs(F.U.nc.value.x - nc[0]) < 1e-9 && Math.abs(F.U.nb.value.y - F.NEAR.shaft[1] * sc) < 1e-9, 'near-cutoff uniforms follow her scale');
    const P = F.beamParams(1, 1, 1), cO = Math.cos(F.PROF.ground.angle), cI = Math.cos(F.PROF.ground.angle * (1 - F.PROF.ground.penumbra));
    ok(F.spotFactor(Math.cos(Math.PI / 2), 0.1, P, cO, cI, nc) === 0 && F.spotFactor(Math.cos(Math.PI * 0.8), 2, P, cO, cI, nc) === 0 && F.spotFactor(Math.cos(0.7), 5, P, cO, cI, nc) === 0, 'nothing beside or behind the bar (no spill back over her head, no 360 bloom)');
    ok(F.spotFactor(1, 5, P, cO, cI, nc) > 0 && F.spotFactor(Math.cos(0.3), 5, P, cO, cI, nc) > 0, 'lights ahead along the look');
    F.hooks.cam = null; scene.remove(cam); }
  // tick allocates nothing (counted constructions while ticking)
  const src = fs.readFileSync(path.join(root, 'ui/dm-flash.js'), 'utf8'), tb = src.slice(src.indexOf('F.tick = function'), src.indexOf('// ── UI'));
  ok(!/new\s|\[\s*\]|\{\s*\}|=>/.test(tb.replace(/\/\/.*$/gm, '')), 'tick(): no new / array / object / closure (no per-frame allocation)');
  ok(!/localStorage|sessionStorage|indexedDB|dm_save|SAVE_KEY|setItem/.test(code), 'session only: no storage, no save keys');
  F.toggle(false); F.tick('walk'); ok(L.intensity === 0, 'off: tick leaves it dark');
  // profiles + scene hand-over: pre-adopted scenes get a beam at intensity 0 (no light-set change on toggle), only one lit at a time, space reaches further
  const sc2 = new THREE.Scene(); ok(F.adoptScene(sc2) === true && F.adoptScene(sc2) === true, 'adoptScene: idempotent');
  const lightsIn = sc => { let n = 0; sc.traverse(o => { if (o.isSpotLight) n++; }); return n; };
  ok(lightsIn(sc2) === 1 && lightsIn(scene) === 1, 'one spot per scene, never more (adopted + lazily made)');
  const sc2L = (() => { let l; sc2.traverse(o => { if (o.isSpotLight) l = o; }); return l; })(); ok(sc2L.intensity === 0 && sc2L !== L, 'adopted beam starts dark');
  const n0 = lightsIn(scene) + lightsIn(sc2);
  F.toggle(true); F.setStep(4); F.tick('walk'); ok(L.intensity === 4000 * F.LM_K && L.angle === F.PROF.ground.angle, 'ground profile in walk');
  F.tick('fly'); ok(L.distance === F.PROF.ground.distance, 'fly keeps the ground profile');
  F.tick('space'); ok(L.distance === F.PROF.space.distance && L.distance > 3 * F.PROF.ground.distance && (!F.U || F.U.sp.value === 0) && L.decay > 1 && L.intensity > 0, 'space profile: far reach, flatter fall-off (a passing planet is lit)');
  F.tick('walk'); ok(L.distance === F.PROF.ground.distance, 'back on foot: ground profile again (uniform change only)');
  // she moves into the other scene (a world closes / opens): the beam follows, the old one goes dark, light counts unchanged
  scene.remove(rootG); sc2.add(rootG); sc2.updateMatrixWorld(true); F.tick('walk');
  ok(F.S.light === sc2L && sc2L.intensity > 0 && L.intensity === 0 && sc2L.parent === sc2, 'scene hand-over: new scene lit, old dark');
  ok(lightsIn(scene) + lightsIn(sc2) === n0, 'no light added or removed on the hand-over (no recompile)');
  F.toggle(false); F.tick('space'); ok(sc2L.intensity === 0 && L.intensity === 0, 'off in any mode: nothing left lit (no stuck state)');
  F.toggle(); F.toggle(); ok(F.S.on === false && F.status().intensity === 0, 'two taps = off, dark');
  rootG.removeFromParent(); F.toggle(true); F.tick('space'); ok(true, 'tick with no scene does not throw'); F.toggle(false);
  // index.html hooks
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const sv = (html.match(/<script src="ui\/dm-flash\.js\?v=(\d+)" defer><\/script>/) || [])[1]; ok(!!sv, 'script tag (?v=' + sv + ')'); const cv = (fs.readFileSync(path.join(root, 'sw.js'), 'utf8').match(/const CACHE_NAME = 'dartmeadow-engine-v(\d+)';/) || [])[1]; ok(!!cv && +cv >= +sv, 'sw cache (v' + cv + ') is at / past the script ?v=' + sv + ' (bumped together)');
  ok(/flightScene=new THREE\.Scene\(\);\s*try\{ if\(window\.DMFlash\)\{[^\n]*DMFlash\.adoptScene\(flightScene\)/.test(html) && /DMFlash\.adoptScene\(scene\)/.test(html), 'beam made with the fixed light set in flightScene and in every world scene');
  ok(html.indexOf('DMFlash.attach(CHAR)') > html.indexOf('DMCharm.attach(CHAR)') && html.indexOf('DMFlash.attach(CHAR)') > 0, 'attached right after the charm on character load');
  ok(/DMFlash\.tick\('space'\)/.test(html) && /DMFlash\.tick\(PW\.mode\)/.test(html), 'ticked in open space and in the world (walk / fly / space)');
  ok(F.STICK.space === 'jL' && F.STICK.fly === 'atmo-steer-zone' && F.STICK.walk === 'surf-move-zone', 'docks by the LEFT stick of each HUD');
  // (t1480) the button is available in EVERY mode: shown by data-m alone (no :has() gate), above the globe / floating pads, fixed fallback slot
  const css = src.slice(src.indexOf('const CSS'), src.indexOf('function build'));
  ok(!/body:has\(#screen-flight\.active\)\s*#dm-flash\[data-m\]/.test(css) && /#dm-flash\[data-m\]:not\(\[data-m=""\]\)\{display:block;\}/.test(css), 'shown by data-m alone (no :has() in the show rule: an unsupported :has would invalidate it)');
  ok(/z-index:35[5-9]\d/.test(css), 'z-index above the globe (3550) and the floating pads (3510)');
  ok(F.STICK2.walk === 'surf-look-zone' && /fixed bottom-left slot/.test(src) && /OBST/.test(src), 'second-choice slots + fixed fallback + obstacle test in dock()');
  ok(['space', 'fly', 'walk'].every(m => F.STICK[m]), 'a stick (dock reference) for each of space / fly / walk (on foot, mansion, sky, space)');
  ok(!/>[^<]*[A-Za-z]{3,}[^<]*<\/button>/.test(src.slice(src.indexOf('const ICON'), src.indexOf('const CSS'))), 'icon only (custom SVG, no text label)');
  // no-glasses fallback must be Head-local (y ~ 0.18), not bind-space R.top=1.67
  F.detach();
  {
    const rootN = new THREE.Group(), headN = new THREE.Bone(); headN.name = 'Head'; rootN.add(headN);
    ok(F.attach({ root: rootN, bones: { Head: headN } }) === true, 'attach() with no glasses mesh still builds a Head-local bar');
    const p = F.S.led.position;
    ok(Math.abs(p.y - 0.18) < 0.04 && Math.abs(p.z - 0.044) < 0.02 && p.y < 0.5, 'no-glasses fallback is Head-local (y=' + p.y.toFixed(3) + ', not bind 1.67)');
    ok(F.S.casing && F.S.strip && !F.S.glbLed, 'procedural casing/strip when no authored LED is present');
  }
  // Emma GLB LED: Emma_LED_Light already on the character — no second procedural bar
  F.detach();
  {
    const rootE = new THREE.Group(), headE = new THREE.Bone(); headE.name = 'Head'; rootE.add(headE);
    const geoE = new THREE.BoxGeometry(0.028, 0.005, 0.005); geoE.translate(0, 0.1174, 0.0775);
    const ledE = new THREE.SkinnedMesh(geoE, new THREE.MeshStandardMaterial()); ledE.name = 'Emma_LED_Light'; rootE.add(ledE);
    rootE.updateMatrixWorld(true);
    const ibm = new THREE.Matrix4(); ledE.bind(new THREE.Skeleton([headE], [ibm]), new THREE.Matrix4());
    ok(F.attach({ root: rootE, bones: { Head: headE } }) === true, 'attach() uses the authored Emma_LED_Light');
    ok(F.S.glbLed === true && !F.S.casing && F.S.strip === ledE, 'no doubled LED bar: locator only, strip is the GLB mesh');
    ok(ledE.parent === rootE, 'the GLB LED mesh was not re-parented or disposed');
    ok(Math.abs(F.S.led.position.y - 0.1174) < 0.01 && Math.abs(F.S.led.position.z - 0.0775) < 0.01, 'locator sits at the LED Head-local centroid');
    F.detach();
    ok(ledE.parent === rootE && ledE.geometry, 'detach() does not dispose or remove the GLB LED');
  }

  console.log(fails ? 'glasses-flash: FAILED ' + fails + '/' + n : 'glasses-flash: all ' + n + ' checks passed'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('glasses-flash: ERROR', e); process.exit(1); });
