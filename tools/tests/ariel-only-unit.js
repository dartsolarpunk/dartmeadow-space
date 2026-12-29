// node tools/tests/ariel-only-unit.js — (t2006u / t2007u) Ariel is the only playable Articren.
//  - DMChars.list() returns only ['ariel']; Emma + Anya stay registered but archived (playable: false)
//  - saved 'emma' / 'anya' profiles migrate to 'ariel' (localStorage + saves), other saved looks kept
//  - characterassests/emma + characterassests/anya files still exist on disk (Tessera Rig Viewer)
//  - ui/dm-menuscene.js does not spawn Emma / Anya companions on boot, and solo Ariel keeps the cargo-bay arrival
//  - solo board spring-damper + DMBootFit bay prewarm + optional DMMotionBricks hooks
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '..', '..'), rd = (p) => fs.readFileSync(path.join(root, p), 'utf8');
let n = 0; const ok = (c, m) => { n++; assert(c, m); };
const mem = () => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } }; };
const C = require('../../ui/dm-chars.js');

ok(JSON.stringify(C.list().map((d) => d.id)) === '["ariel"]', 'DMChars.list() returns only [ariel]');
ok(C.get('emma') && C.get('anya') && C.get('emma').playable === false && C.get('anya').playable === false, 'Emma + Anya archived, still defined');
ok(C.listAll().map((d) => d.id).join(',') === 'ariel,emma,anya', 'listAll() keeps every definition for a later swap-back');
for (const id of ['emma', 'anya']) {
  const st = mem(); st.setItem(C.KEY, JSON.stringify({ v: 1, id, updated: 10, looks: { ariel: { colors: { pants: '#1d2f6b' }, decals: [] } } })); C._reset(st);
  ok(C.selectedId() === 'ariel' && C.selected().id === 'ariel', 'saved ' + id + ' profile -> Ariel');
  ok(JSON.parse(st.getItem(C.KEY)).id === 'ariel', 'saved ' + id + ' migrated in storage');
  ok(C.look('ariel').colors.pants === '#1d2f6b', 'Ariel colours kept through the ' + id + ' migration');
  ok(C.resolveForGame().id === 'ariel', 'game resolves ' + id + ' to Ariel');
  C._reset(mem()); C.importFromSave({ v: 1, id, updated: 99 }); ok(C.selectedId() === 'ariel', 'a save carrying ' + id + ' -> Ariel');
}
for (const f of ['characterassests/emma/Emma_Character.glb', 'characterassests/emma/Emma_Merged_Animations.glb', 'characterassests/anya/Anya_Character.glb', 'characterassests/anya/anya_hair_strands.bin']) ok(fs.existsSync(path.join(root, f)), f + ' still on disk');

const menu = rd('ui/dm-menuscene.js'), html = rd('index.html'), sel = rd('ui/dm-charselect.js');
ok(/const COMPANIONS = false;/.test(menu) && /const DUO_WANT = COMPANIONS &&/.test(menu), 'menuscene: companion loading gated off');
ok(/const pBdef = DUO_WANT \? DMChars\.get\('emma'\) : null;/.test(menu) && /const pCdef = DUO_WANT &&/.test(menu), 'Emma / Anya definitions only fetched when companions are on');
ok(/if \(!DUO_WANT\) setTimeout\(\(\) => \{ if \(!MS\.disposed\) loadClips\(A\); \}, 1500\);/.test(menu), 'solo Ariel loads her own launch clips');
ok(/const soloLaunch = !B;/.test(menu) && /soloLaunch \? \[A\]/.test(menu), 'launch choreography runs with solo Ariel');
ok(/if \(!o\.solo && DUO_READY\(\)\)/.test(menu), 'solo launch (with cargo bay) is the default press path');
ok(/DMBootFit\.prewarm\(renderer, o, bc/.test(menu) && /cargo bay \+ riders compiled/.test(menu), 'cargo bay + rider pre-warmed through DMBootFit.prewarm');
ok(/duoEnterBay\(\)/.test(menu) && /info\('cargo bay arrival'\)/.test(menu), 'cargo-bay arrival kept');
ok(/const sprStep = /.test(menu) && /boardSpring\(DU, b, dt\)/.test(menu) && /DU\.spr = soloLaunch \? new Float32Array\(6\) : null/.test(menu), 'solo board spring-damper (heave / pitch / roll) present');
ok(/DU\.sprFoot = true; S\[1\] -= 0\.55/.test(menu) && /DU\.sprLift = true/.test(menu), 'footfall dip and takeoff impulse kick the spring');
ok(/takeoff impulse into her strand hair/.test(menu), 'takeoff impulse feeds strand-hair wind');
ok(/window\.DMMotionBricks/.test(menu) && /MB\.phaseMatch/.test(menu) && /MB\.residualWeight/.test(menu), 'defensive optional DMMotionBricks hooks');
ok(/carving departure arc off the rock/.test(menu) && /fluid Coral-style sweep/.test(menu), 'banking departure arc + camera sweep');
ok(/solo Ariel: no companion board is built/.test(html), 'index.html builds no companion board for solo Ariel');
ok(/cs-solo/.test(sel) && /list\(\)\.length <= 1/.test(sel), 'character select adapts to a single card');
console.log('ariel-only-unit OK (' + n + ' checks)');
