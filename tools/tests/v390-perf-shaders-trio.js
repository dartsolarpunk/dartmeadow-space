// node tools/tests/v390-perf-shaders-trio.js — v390 source contracts: build tag, single character mount, Anya registry,
// trio menu, permanent Marschner / dual-scattering hair, 3x child strands, Ariel matte jet-black, global environment + all-light shadows.
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
let n = 0, fails = 0;
const ok = (c, m) => { n++; if (!c) { fails++; console.log('FAIL', m); } };
const html = rd('index.html'), hair = rd('hair_strands.js'), menu = rd('ui/dm-menuscene.js'), chars = rd('ui/dm-chars.js');

ok(/DM_BUILD='v\d+'/.test(html), 'DM_BUILD is stamped');
ok(/dartmeadow-engine-v\d+/.test(rd('sw.js')), 'sw.js CACHE_NAME is stamped');

// duplicate character mount
ok(/CHAR\.root\.userData\._dmCharRoot\s*=\s*true/.test(html), 'CHAR.root tagged with _dmCharRoot');
ok(/stale duplicate character group/.test(html), 'mountSkyboard removes stale duplicate character groups');
ok(/CHAR\.root\.traverse\(o=>\{\s*if\(!\(o\.isMesh\|\|o\.isSkinnedMesh\)\|\|!o\.material\) return;/.test(html), 'mountSkyboard sets DoubleSide on every character mesh');
ok(/function buildFlightBoard\(\)\{[\s\S]{0,700}disposeObject3D\(boardFlight\)/.test(html), 'buildFlightBoard cleans up any prior boardFlight and _charShadowLight');

// Anya
ok(/id: 'anya', name: 'Anya'/.test(chars) && /characterassests\/anya\/Anya_Character\.glb/.test(chars), 'Anya registered as an Articren');
ok(/characterassests\/anya\/anya_hair_strands\.bin\?v=39\d+/.test(chars), 'Anya hair groom registered');
for (const f of ['index.html', 'ui/dm-charselect.js', 'ui/dm-chars.js', 'ui/dm-friends.js']) {
  const src = rd(f).replace(/<!--[\s\S]*?-->/g, '');
  const vis = (src.match(/>[^<>]{0,200}\b[Pp]ilots?\b[^<>]{0,200}</g) || []).concat(src.match(/['"`][^'"`\n<>]{0,160}\bPilot\b[^'"`\n<>]{0,160}['"`]/g) || []);
  ok(vis.length === 0, f + ' has no user-facing "Pilot" text' + (vis.length ? ': ' + vis.slice(0, 3).join(' | ') : ''));
}

// trio menu
ok(/C3 = buildCompanion\(gC, pCdef/.test(menu), 'menu builds Anya as the third Articren on the desert rock');
ok(/trio \? \[A, B, C3\] : \[A, B\]/.test(menu) && /boards\.push\(clone/.test(menu), 'launch choreography flies all three on three skyboards when Anya is ready');
ok(/DMSceneLight\.apply\(scene, renderer, THREE\)/.test(menu), 'menu / desert rock / bay get environment + all-light shadows');

// hair
ok(/Dual Scattering Approximation/.test(hair) && /Light Scattering from Human Hair Fibers/.test(hair), 'hair credits Marschner 2003 and Zinke 2008');
ok(/specR/.test(hair) && /specTT/.test(hair) && /specTRT/.test(hair) && /multiTint/.test(hair), 'GPU hair has Marschner R/TT/TRT and dual scattering');
ok(/dm-hair-marschner-dual-v390/.test(hair) && /uHairLDir/.test(hair), 'CPU/WebGL fallback matches the dual-scattering model');
ok(/selfSh/.test(hair), 'volumetric hair self-shadowing present');
ok(/new THREE\.InstancedMesh\(geo, mat, childMul\)/.test(hair), '3x child strands via THREE.InstancedMesh');
ok(/widthRoot <= 0\.002/.test(hair) && /hairchild=1/.test(hair), 'childMultiplier default and ?hairchild=1 override');
ok(/dataStart = rawStart \+/.test(hair), 'DHS1 header padding skipped');
ok(/ARIEL_BLACK/.test(hair) && /mat\.roughness = 0\.84/.test(hair), 'Ariel matte jet-black material');

// lighting
const sl = rd('ui/dm-scene-light.js');
ok(/PMREMGenerator/.test(sl) && /scene\.environment = t/.test(sl), 'dm-scene-light builds a PMREM environment');
ok(/o\.castShadow = true/.test(sl) && /isDirectionalLight \|\| o\.isSpotLight \|\| o\.isPointLight/.test(sl), 'shadows enabled on every directional/spot/point light');
ok(/dm-scene-light\.js\?v=\d+/.test(html) && /DMSceneLight\.apply\(flightScene/.test(html), 'space gameplay applies environment + all-light shadows');
ok(/DMSceneLight\.apply\(S\.X\.scene/.test(rd('ui/dm-charselect.js')), 'Articren selector applies environment + all-light shadows');
ok(!/Controls\.enableDamping\s*=\s*true/.test(html), 'OrbitControls damping stays off');

console.log(fails ? fails + ' FAILED of ' + n : 'v390-perf-shaders-trio OK (' + n + ' checks)');
process.exit(fails ? 1 : 0);
