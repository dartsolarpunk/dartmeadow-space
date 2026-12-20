// node tools/tests/terrain-water-mars-home.js — verifies:
//  1. Strict sea-level baseline (altitude 0) & boolean contour subtraction in DMWaterBasin, DMWaterCore, DMWater, DMWaterSea, DMPlanet
//  2. Single non-overlapping terrain mesh (MC_HOLE exclusion in SkyGround, no -0.35 m double-stack)
//  3. Mars October look restored (marsH in shapeTSL, no Mars snow patches in DMRock, sandRipples priority in DMGround)
//  4. Crisp Home planet (Solenne) textures (_wmKickHome, flat:false + hillshade, anisotropy, DMRock bumpMask)
'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
let n = 0, fails = 0;
const ok = (c, m) => { n++; if (!c) { fails++; console.log('FAIL ' + m); } };

// 1. DMWaterBasin strict sea-level baseline (altitude 0)
{
  const B = require(path.join(root, 'ui', 'dm-water-basin.js'));
  ok(B.SEA_LEVEL === 0 && B.SEA_MARGIN === 0, 'DMWaterBasin enforces strict sea-level baseline 0');
  const W = 16, H = 8, h = new Float32Array(W * H).fill(10);
  h[4 * W + 4] = 0.25;   // slightly above sea level -> must be LAND
  h[4 * W + 8] = 0.0;    // at sea level -> liquid
  h[4 * W + 9] = -12.0;  // depression -> liquid
  const b = B.fromGrid(h, W, H, 0);
  ok(b.cls[4 * W + 4] === B.LAND, 'altitude +0.25 m is LAND (no water above sea level)');
  ok(b.cls[4 * W + 8] !== B.LAND && b.cls[4 * W + 9] !== B.LAND, 'altitude <= 0 m is liquid basin');
}

// 2. DMWaterCore boolean contour subtraction (packContourIndices)
{
  global.window = undefined;
  const C = require(path.join(root, 'ui', 'dm-water-core.js'));
  ok(C.COVER_LAND === 2.5, 'tight COVER_LAND = 2.5 m');
  ok(C.coverAlpha(0) === 1 && C.coverAlpha(-5) === 1 && C.coverAlpha(2.5) === 0, 'coverAlpha = 1 at/below sea level 0, 0 at COVER_LAND');
  const cm = C.clipmap(32, 2, 2, 8);
  const N = 32, cell = 4, cx = 0, cz = 0;
  // Half-plane coast: x < 0 is ocean (-10 m), x > 0 is dry land (+15 m)
  const mask = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const wx = cx - N * cell * 0.5 + (i + 0.5) * cell;
    mask[j * N + i] = wx <= 0 ? -10 : 15;
  }
  const flags = new Uint8Array(cm.tiles.length);
  C.tilesWet(cm.tiles, [0, 0], mask, N, cell, cx, cz, flags, null);
  let tileOnly = 0;
  for (let k = 0; k < cm.tiles.length; k++) if (flags[k]) tileOnly += cm.tiles[k].count;
  const out = new Uint32Array(cm.index.length);
  const clipped = C.packContourIndices(cm.pos, cm.index, cm.tiles, flags, [0, 0], mask, N, cell, cx, cz, out, 0.25);
  ok(clipped > 0 && clipped < tileOnly, 'packContourIndices boolean-subtracts dry triangles on coastline tiles (' + clipped + ' < ' + tileOnly + ')');
  // Verify no emitted triangle inside the near mask has all 3 vertices strictly > 0.25 m
  let badTris = 0;
  for (let t = 0; t < clipped; t += 3) {
    const a = out[t], b = out[t + 1], c = out[t + 2];
    const hA = C.maskHeightAt(mask, N, cell, cx, cz, cm.pos[a * 2], cm.pos[a * 2 + 1]);
    const hB = C.maskHeightAt(mask, N, cell, cx, cz, cm.pos[b * 2], cm.pos[b * 2 + 1]);
    const hC = C.maskHeightAt(mask, N, cell, cx, cz, cm.pos[c * 2], cm.pos[c * 2 + 1]);
    if (hA !== null && hB !== null && hC !== null && hA > 0.25 && hB > 0.25 && hC > 0.25) badTris++;
  }
  ok(badTris === 0, 'zero dry-land triangles emitted inside near mask (badTris=' + badTris + ')');
}

// 3. Source pins for DMWaterSea, DMWater, DMPlanet, index.html, DMWorldStyle, DMRock, DMGround
{
  const sea = fs.readFileSync(path.join(root, 'ui', 'dm-water-sea.js'), 'utf8');
  const wat = fs.readFileSync(path.join(root, 'ui', 'dm-water.js'), 'utf8');
  const pl = fs.readFileSync(path.join(root, 'ui', 'dm-planet.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const ws = fs.readFileSync(path.join(root, 'ui', 'dm-worldstyle.js'), 'utf8');
  const rk = fs.readFileSync(path.join(root, 'ui', 'dm-rockmat.js'), 'utf8');
  const gl = fs.readFileSync(path.join(root, 'ui', 'dm-groundlib.js'), 'utf8');

  ok(/if \(!o\.depthOK\) opacity = F\(Math\.min\(0\.93, opBase\)\)\.add\(foam\.mul\(0\.07\)\)\.mul\(cover\);/.test(sea), 'dm-water-sea multiplies opacity by cover even when !depthOK');
  ok(/emissive\.mul\(smoothstep\(0\.0, 0\.12, cover\)\)/.test(sea), 'dm-water-sea gates emissive by cover');
  ok(/smoothstep\(U\.swashA\.add\(0\.15\)\.negate\(\), float\(0\.05\), sh\.raw\)/.test(sea), 'dm-water-sea nearCover tightly hugs sea-level contour + swash');
  ok(/const swellK =/.test(sea) && /const swashK =/.test(sea), 'dm-water-sea vertex displacement tapers swell at shoreline and animates swash');
  ok(/packContourIndices\(/.test(wat), 'dm-water cullTick uses packContourIndices');
  ok(/minH <= 0\.0/.test(pl) && /sh\[v0\] <= 0\.0 \|\| sh\[v2\] <= 0\.0 \|\| sh\[v1\] <= 0\.0/.test(pl), 'dm-planet boolean-subtracts dry triangles from curved sea tiles');
  ok(!/F\.heightAt\(/.test(pl) && /sh\[v\] = F\.height\(dir\[0\], dir\[1\], dir\[2\], spacing\)/.test(pl), 'dm-planet sea contour uses PlanetField.height(dx, dy, dz, spacing)');

  ok(/const MC_HOLE=\{c:null,half:null\};/.test(html), 'index.html declares MC_HOLE');
  ok(/PW\.ground\.group\.position\.y=0;/.test(html), 'index.html keeps SkyGround at y=0 (no -0.35 double-stack)');
  ok(/MC_HOLE\.half\.value=Math\.max\(0,\(built\.gridInfo\.half\|\|90\)-2\.0\)/.test(html), 'index.html sets MC_HOLE on GPU MC patch build');
  ok(/b\.name!=='Solenne'&&!b\.habitable/.test(html), 'index.html _wmKickHome pre-bakes Solenne / habitable home worlds');
  ok(/flat:false\}\)\);\s*\n\s*const shade=/.test(html), 'index.html _worldMapTextureGen gives Solenne mottling + hillshade');
  ok(/tex\.anisotropy=Math\.min\(8/.test(html), 'index.html _worldMapTextureGen enables anisotropic mipmapped filtering');

  ok(/October PR #111 Mars look/.test(ws) && /k\.swellF/.test(ws.slice(ws.indexOf('function shapeTSL'))), 'dm-worldstyle shapeTSL mesa uses October PR #111 marsH');
  ok(/mars:\s*\{[^}]*snow:\s*0\b/.test(rk), 'dm-rockmat Mars preset removes snow patches');
  ok(/const bumpMask = pr\.earth \? smoothstep\(0\.0, 0\.28, slope\)\.mul\(0\.65\)\.add\(0\.35\) : rockMask;/.test(rk), 'dm-rockmat gives habitable/Home planet micro-bump detail');
  ok(/mesa:\s*\{[^}]*sandRipples:\s*1\.9/.test(gl), 'dm-groundlib mesa prioritizes Mars wind sandRipples');
}

console.log(fails ? 'terrain-water-mars-home: ' + fails + ' FAILED of ' + n : 'terrain-water-mars-home: all ' + n + ' checks passed');
process.exit(fails ? 1 : 0);
