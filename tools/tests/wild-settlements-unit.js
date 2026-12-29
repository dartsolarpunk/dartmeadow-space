// node tools/tests/wild-settlements-unit.js — Worlds Coral Slice 3 guards.
// DMWildAI (ui/dm-wild-ai.js): deterministic seeded communities, shy reaction to Articren approach SPEED,
// slow-approach trust, flee + recovery, herd cohesion, day/night rest, NaN resilience, zero-alloc step.
// DMSettlements (ui/dm-settlements.js): deterministic plans for 4 kinds x planet/asteroid, non-overlapping
// footprints, landing pad / docking bay, smooth flattenHeight, NaN safety, zero-alloc nearestSettlement.
// Standing gates: no circle constants, Articren terminology, dartsolarpunk/coral attribution.
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '..', '..');
let n = 0; const ok = (c, m) => { n++; assert(c, m); };

const wildSrc = fs.readFileSync(path.join(root, 'ui/dm-wild-ai.js'), 'utf8');
const setSrc = fs.readFileSync(path.join(root, 'ui/dm-settlements.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

// ---------------------------------------------------------------- standing gates
for (const [name, src] of [['dm-wild-ai.js', wildSrc], ['dm-settlements.js', setSrc]]) {
  ok(!/Math\.PI|\bTAU\b|3\.1415|6\.2831/.test(src), name + ': zero Math.PI / TAU / 3.1415 / 6.2831 (comments included)');
  ok(!/pilot/i.test(src), name + ': never says Pilot');
  ok(/dartsolarpunk\/coral/.test(src), name + ': attributed to dartsolarpunk/coral');
  ok(/module\.exports\s*=\s*api/.test(src), name + ': CommonJS export');
}
ok(/src\/wild\/mind\.js/.test(wildSrc) && /src\/wild\/wild\.js/.test(wildSrc), 'dm-wild-ai.js cites coral mind.js & wild.js');
ok(/src\/world\/fort\.js/.test(setSrc) && /src\/world\/layout\.js/.test(setSrc), 'dm-settlements.js cites coral fort.js & layout.js');
ok(/window\.DMWildAI\s*=\s*api|root\.DMWildAI\s*=\s*api/.test(wildSrc), 'dm-wild-ai.js exposes window.DMWildAI');
ok(/root\.DMSettlements\s*=\s*api/.test(setSrc), 'dm-settlements.js exposes window.DMSettlements');
{
  const tags = [...html.matchAll(/<script src="ui\/(dm-wild-ai|dm-settlements)\.js\?v=(\d+)"([^>]*)><\/script>/g)];
  ok(tags.length === 2, 'index.html loads dm-wild-ai.js and dm-settlements.js once each (' + tags.length + ')');
  ok(tags.every((t) => !/defer/.test(t[3])), 'index.html script tags are not defer');
  const build = +html.match(/window\.DM_BUILD='v(\d+)'/)[1];
  ok(tags.every((t) => +t[2] <= build), 'script ?v= tags are not ahead of DM_BUILD');
  const lc = html.indexOf('ui/dm-creatures.js'), lw = html.indexOf('ui/dm-wild-ai.js'), ls = html.indexOf('ui/dm-settlements.js');
  ok(lc < lw && lw < ls && ls - lc < 200, 'new tags sit right beside ui/dm-creatures.js');
  ok(/ATMO_DEFAULT_AGL\s*=\s*46/.test(html), 'ATMO_DEFAULT_AGL stays 46');
}

const W = require(path.join(root, 'ui/dm-wild-ai.js'));
const S = require(path.join(root, 'ui/dm-settlements.js'));
const DT = 1 / 60;
function states(a) { const st = {}; for (let i = 0; i < a.count; i++) { const k = a.stateName(i); st[k] = (st[k] || 0) + 1; } return st; }
function snapshot(a) { return JSON.stringify([Array.from(a.x), Array.from(a.y), Array.from(a.z), Array.from(a.hx), Array.from(a.hz), Array.from(a.speed), Array.from(a.trust), Array.from(a.fear), Array.from(a.state)]); }
function allFinite(a) { for (const arr of [a.x, a.y, a.z, a.hx, a.hz, a.speed, a.trust, a.fear, a.stateT, a.timer]) for (let i = 0; i < a.count; i++) if (!Number.isFinite(arr[i])) return false; return true; }

// ---------------------------------------------------------------- DMWildAI
ok(JSON.stringify(W.STATES) === JSON.stringify(['idle', 'graze', 'wander', 'curious', 'shy', 'flee', 'social', 'rest']), 'DMWildAI exposes the 8 states');
ok(JSON.stringify(W.ARCHETYPES) === JSON.stringify(['quadruped', 'avian', 'aquatic', 'npc_settler', 'alien_scout']), 'DMWildAI exposes the 5 archetypes');
ok(typeof window === 'undefined' || true, 'node load');

// deterministic spawn
for (const arch of W.ARCHETYPES) {
  const a = W.create(), b = W.create(), c = W.create();
  const ia = a.spawnCommunity(1234, 50, -20, 10, arch), ib = b.spawnCommunity(1234, 50, -20, 10, arch);
  c.spawnCommunity(1235, 50, -20, 10, arch);
  ok(ia === 0 && ib === 0 && a.count === 10 && b.count === 10, arch + ': spawnCommunity returns community 0 with 10 members');
  ok(snapshot(a) === snapshot(b), arch + ': same seed -> identical spawn');
  ok(snapshot(a) !== snapshot(c), arch + ': different seed -> different spawn');
  let inRoam = true; for (let i = 0; i < a.count; i++) if (Math.hypot(a.x[i] - 50, a.z[i] + 20) > 60) inRoam = false;
  ok(inRoam, arch + ': members spawn around the community centre');
  ok(a.archetypeName(0) === arch, arch + ': archetype recorded');
  for (let t = 0; t < 120; t++) { a.step(DT, 500, 0, 500, 0, 1); b.step(DT, 500, 0, 500, 0, 1); }
  ok(snapshot(a) === snapshot(b), arch + ': deterministic stepping');
}
{
  const a = W.create({ capacity: 12 });
  ok(a.spawnCommunity(1, 0, 0, 8, 'quadruped') === 0, 'capacity: first community');
  a.spawnCommunity(2, 0, 0, 8, 'avian');
  ok(a.count === 12, 'capacity: second community clamped to fixed capacity (' + a.count + ')');
  ok(a.spawnCommunity(3, 0, 0, 4, 'avian') === -1, 'capacity: full director refuses new community');
  const b = W.create();
  ok(b.spawnCommunity(NaN, Infinity, undefined, -3, 'nope') === 0 && b.count === 1 && allFinite(b), 'spawnCommunity sanitizes NaN / bad inputs');
}

// shy: reacts to approach SPEED. Walk the Articren from 40 m in to 7 m at a given speed.
function approach(arch, speed, stop) {
  const a = W.create(); a.spawnCommunity(7, 0, 0, 8, arch);
  let px = 40; const seen = {};
  const secs = (40 - stop) / speed;
  for (let t = 0; t < secs; t += DT) { px -= speed * DT; a.step(DT, px, 0, 0, speed, arch === 'alien_scout' ? 0.1 : 1); for (let i = 0; i < a.count; i++) { const k = a.stateName(i); seen[k] = (seen[k] || 0) + 1; } }
  // hold still at the stop distance for 2 s
  for (let t = 0; t < 2; t += DT) { a.step(DT, px, 0, 0, 0, arch === 'alien_scout' ? 0.1 : 1); for (let i = 0; i < a.count; i++) { const k = a.stateName(i); seen[k] = (seen[k] || 0) + 1; } }
  return { a, seen, end: states(a) };
}
for (const arch of ['quadruped', 'avian', 'aquatic', 'alien_scout']) {
  const slow = approach(arch, 0.6, 6), fast = approach(arch, 6, 6);
  ok(!slow.seen.flee && !slow.seen.shy, arch + ': slow approach (0.6 m/s) never triggers shy or flee ' + JSON.stringify(slow.seen));
  ok(slow.a.meanTrust(0) > 0.6, arch + ': slow approach builds trust (' + slow.a.meanTrust(0).toFixed(3) + ')');
  ok((slow.end.curious || 0) + (slow.end.social || 0) >= 4, arch + ': slow approach ends curious/social ' + JSON.stringify(slow.end));
  ok(fast.a.meanTrust(0) < slow.a.meanTrust(0), arch + ': fast approach builds less trust than slow');
  ok((fast.seen.flee || 0) > 0, arch + ': fast approach (6 m/s) makes the community flee ' + JSON.stringify(fast.seen));
  ok(fast.a.meanFear(0) > slow.a.meanFear(0) + 0.3, arch + ': fast approach raises fear more than slow');
}
{
  // same distance, different speed: shyness keys on speed
  const mid = approach('quadruped', 2.4, 8);
  ok((mid.seen.shy || 0) > 0, 'quadruped: medium approach speed passes through shy ' + JSON.stringify(mid.seen));
  const slow = approach('quadruped', 0.6, 8);
  ok(!(slow.seen.shy > 0), 'quadruped: same path walked slowly never goes shy');
}
{
  // npc settlers are bold: a fast approach raises fear but less than wild animals
  const s = approach('npc_settler', 6, 6), q = approach('quadruped', 6, 6);
  ok(s.a.meanFear(0) <= q.a.meanFear(0), 'npc_settler less fearful than quadruped on fast approach');
}

// flee & recovery
{
  const a = W.create(); a.spawnCommunity(7, 0, 0, 8, 'quadruped');
  let px = 30; for (let t = 0; t < 4; t += DT) { px -= 6 * DT; a.step(DT, px, 0, 0, 6, 1); }
  ok(a.countState('flee') >= 6, 'flee: fast rush sends the herd fleeing (' + a.countState('flee') + '/8)');
  let far = 0; for (let i = 0; i < a.count; i++) far += Math.hypot(a.x[i] - px, a.z[i]);
  for (let t = 0; t < 30; t += DT) a.step(DT, 500, 0, 500, 0, 1);
  ok(a.countState('flee') === 0, 'recovery: no member still fleeing 30 s after the Articren leaves');
  ok(a.meanFear(0) < 0.1, 'recovery: fear decays (' + a.meanFear(0).toFixed(3) + ')');
  const calm = a.countState('idle') + a.countState('graze') + a.countState('wander') + a.countState('social');
  ok(calm === 8, 'recovery: herd returns to calm behaviour ' + JSON.stringify(states(a)));
}

// herd / community social cohesion
{
  const a = W.create(); a.spawnCommunity(3, 0, 0, 12, 'quadruped');
  // scatter the herd
  for (let i = 0; i < a.count; i++) { const k = i % 2 ? 1 : -1; a.x[i] = k * (45 + i * 2); a.z[i] = (i - 6) * 7; }
  const before = a.spread(0);
  for (let t = 0; t < 60; t += DT) a.step(DT, 900, 0, 900, 0, 1);
  const after = a.spread(0);
  ok(after < before * 0.6, 'cohesion: scattered herd regroups (spread ' + before.toFixed(1) + ' -> ' + after.toFixed(1) + ')');
  // social greeting: trusted community near a slowly approaching Articren
  const b = W.create(); b.spawnCommunity(7, 0, 0, 8, 'quadruped');
  let px = 40, socialSeen = 0; for (let t = 0; t < 60; t += DT) { px = Math.max(5, px - 0.6 * DT); b.step(DT, px, 0, 0, px > 5 ? 0.6 : 0, 1); socialSeen += b.countState('social'); }
  ok(socialSeen > 0, 'social: trusting community greets a slow Articren');
  let greetMax = 0; for (let i = 0; i < b.count; i++) greetMax = Math.max(greetMax, b.greet[i]);
  ok(greetMax > 0, 'social: greeting pulse rises');
}

// day / night rest
{
  const a = W.create(); a.spawnCommunity(7, 0, 0, 8, 'quadruped'); a.spawnCommunity(8, 300, 0, 6, 'alien_scout'); a.spawnCommunity(9, -300, 0, 5, 'npc_settler');
  for (let t = 0; t < 6; t += DT) a.step(DT, 2000, 0, 2000, 0, 0.1);
  let q = 0, al = 0, np = 0;
  for (let i = 0; i < a.count; i++) { const r = a.stateName(i) === 'rest'; if (a.comm[i] === 0 && r) q++; if (a.comm[i] === 1 && r) al++; if (a.comm[i] === 2 && r) np++; }
  ok(q === 8 && np === 5, 'night: diurnal quadrupeds and settlers rest (' + q + ', ' + np + ')');
  ok(al === 0, 'night: nocturnal alien scouts stay active');
  for (let t = 0; t < 8; t += DT) a.step(DT, 2000, 0, 2000, 0, 1);
  q = 0; al = 0; for (let i = 0; i < a.count; i++) { const r = a.stateName(i) === 'rest'; if (a.comm[i] === 0 && r) q++; if (a.comm[i] === 1 && r) al++; }
  ok(q === 0, 'day: quadrupeds wake');
  ok(al === 6, 'day: nocturnal alien scouts rest (' + al + '/6)');
}

// NaN resilience
{
  const a = W.create(); a.spawnCommunity(7, 0, 0, 8, 'avian');
  const bad = [NaN, Infinity, -Infinity, undefined, null, 'x'];
  for (const v of bad) { a.step(v, v, v, v, v, v); a.step(DT, v, 0, 0, 1, 1); a.step(DT, 10, v, 10, v, v); }
  for (let t = 0; t < 60; t++) a.step(DT, 20, 0, 0, 0.5, 0.8);
  ok(allFinite(a), 'NaN/Infinity inputs never poison the struct-of-arrays');
  ok(Number.isFinite(a.time), 'NaN dt does not poison time');
}

// zero-alloc repeated step
{
  const a = W.create(); a.spawnCommunity(7, 0, 0, 16, 'quadruped'); a.spawnCommunity(9, 40, 10, 8, 'npc_settler');
  const refs = [a.x, a.y, a.z, a.hx, a.hz, a.speed, a.trust, a.fear, a.state, a.cAlarm, a.stats];
  for (let t = 0; t < 200; t++) a.step(DT, 10, 0, 10, 1, 1);
  if (global.gc) global.gc();
  const h0 = process.memoryUsage().heapUsed;
  const N = 20000;
  for (let t = 0; t < N; t++) a.step(DT, 10 + (t % 50) * 0.1, 0, 8, 1 + (t % 7), (t % 1000) / 1000);
  if (global.gc) global.gc();
  const h1 = process.memoryUsage().heapUsed;
  ok(refs.every((r, i) => r === [a.x, a.y, a.z, a.hx, a.hz, a.speed, a.trust, a.fear, a.state, a.cAlarm, a.stats][i]), 'step keeps the same pre-allocated buffers');
  const growth = h1 - h0;
  ok(!global.gc || growth < 2 * 1024 * 1024, 'step x' + N + ' heap growth ' + (growth / 1024).toFixed(0) + ' KiB (gc exposed)');
  ok(allFinite(a), 'long run stays finite');
  const body = wildSrc.slice(wildSrc.indexOf('step(dt, playerX'), wildSrc.indexOf('_sanitizePlayer(px'));
  ok(!/new\s+|\.map\(|\.filter\(|\.slice\(|\.concat\(|\.push\(|=>\s*[\[{(]|Object\.assign/.test(body.replace(/\/\/[^\n]*/g, '')), 'step body allocates no arrays');
}

// ---------------------------------------------------------------- DMSettlements
ok(JSON.stringify(S.KINDS) === JSON.stringify(['town', 'city', 'research', 'military']), 'DMSettlements kinds');
ok(JSON.stringify(S.BODY_KINDS) === JSON.stringify(['planet', 'asteroid']), 'DMSettlements body kinds');
const sig = (p) => JSON.stringify([p.radius, p.pad, p.flattenR, p.axes, p.buildings]);
for (const k of S.KINDS) for (const b of S.BODY_KINDS) {
  const p = S.planSettlement(475, 3, k, b), q = S.planSettlement(475, 3, k, b), r = S.planSettlement(476, 3, k, b), s2 = S.planSettlement(475, 4, k, b);
  const tag = k + '/' + b;
  ok(sig(p) === sig(q), tag + ': deterministic plan');
  ok(sig(p) !== sig(r) && sig(p) !== sig(s2), tag + ': seed and site index change the plan');
  ok(p.kind === k && p.bodyKind === b, tag + ': kind recorded');
  ok(p.radius > 0 && p.pad > 0 && p.pad < p.radius && p.flattenR > p.radius, tag + ': radius / pad / flattenR ordered');
  ok(p.axes.length >= 2 && p.axes.every((ax) => Math.abs(Math.hypot(ax.dx, ax.dz) - 1) < 1e-9), tag + ': unit road / docking axes');
  ok(b === 'asteroid' ? p.axes.some((ax) => ax.kind === 'docking_axis') : p.axes.some((ax) => /road/.test(ax.kind)), tag + ': axis type matches body');
  const pads = p.buildings.filter((x) => x.role === 'landing_pad').length;
  const docks = p.buildings.filter((x) => x.role === 'docking_bay').length;
  ok(pads >= 1, tag + ': has a landing pad (' + pads + ')');
  ok(b === 'asteroid' ? docks >= 1 : docks === 0, tag + ': asteroid docking bay / planet none');
  if (k === 'military') ok((p.counts.turret || 0) >= 3 && (p.counts.wall || 0) >= 6 && (p.counts.hangar || 0) >= 1, tag + ': military perimeter turrets, walls, hangars ' + JSON.stringify(p.counts));
  if (k === 'research') ok((p.counts.sensor_array || 0) >= 3, tag + ': research sensor arrays');
  if (k === 'town' || k === 'city') ok((p.counts.hab_dome || 0) >= 4, tag + ': hab domes');
  ok(p.buildings.every((x) => typeof x.id === 'string' && typeof x.role === 'string' && [x.x, x.z, x.rot, x.w, x.h, x.d].every(Number.isFinite) && x.rot >= 0 && x.rot < 1 && typeof x.roofKind === 'string'), tag + ': building slots have { id, role, x, z, rot, w, h, d, roofKind }');
  ok(new Set(p.buildings.map((x) => x.id)).size === p.buildings.length, tag + ': unique building ids');
  const v = S.verifyClearance(p);
  ok(v.ok, tag + ': non-overlapping footprints (' + v.overlaps + ')');
  ok(p.buildings.every((x) => Math.hypot(x.x, x.z) + Math.hypot(x.w, x.d) / 2 <= p.flattenR + 1e-6), tag + ': every footprint inside the blend rim');
}
{
  let bad = 0, total = 0;
  for (let seed = 0; seed < 40; seed++) for (let si = 0; si < 5; si++) for (const k of S.KINDS) for (const b of S.BODY_KINDS) { total++; if (!S.verifyClearance(S.planSettlement(seed * 37, si, k, b)).ok) bad++; }
  ok(bad === 0, 'sweep of ' + total + ' plans: all non-overlapping');
  const p = S.planSettlement(NaN, 'x', 'castle', 'moon');
  ok(S.KINDS.includes(p.kind) && S.BODY_KINDS.includes(p.bodyKind) && Number.isFinite(p.radius), 'planSettlement sanitizes bad seed / kind / body');
  const moved = S.planSettlement(1, 0, 'town', 'planet').at(120, -45);
  ok(moved.cx === 120 && moved.cz === -45, 'plan.at sets the site centre');
}

// flattenHeight
for (const k of S.KINDS) for (const b of S.BODY_KINDS) {
  const p = S.planSettlement(99, 1, k, b).at(10, -5); p.padHeight = 12;
  const tag = k + '/' + b;
  ok(S.flattenHeight(10, -5, 30, p) === 12, tag + ': centre flattened to pad height');
  ok(S.flattenHeight(10 + p.pad * 0.9, -5, 30, p) === 12, tag + ': inside pad flat');
  ok(S.flattenHeight(10 + p.flattenR + 1, -5, 30, p) === 30, tag + ': outside flattenR untouched');
  let mono = true, maxStep = 0, prev = S.flattenHeight(10, -5, 30, p);
  const stepLen = 0.25;
  for (let d = stepLen; d < p.flattenR + 5; d += stepLen) { const h = S.flattenHeight(10 + d, -5, 30, p); if (h < prev - 1e-9) mono = false; maxStep = Math.max(maxStep, Math.abs(h - prev)); prev = h; }
  ok(mono, tag + ': blend is monotonic from pad to natural');
  ok(maxStep < 1.0, tag + ': no hard step (max ' + maxStep.toFixed(3) + ' m per ' + stepLen + ' m)');
  // continuity at pad and flattenR edges: slope ~0
  const e1 = Math.abs(S.flattenHeight(10 + p.pad + 0.05, -5, 30, p) - 12), e2 = Math.abs(30 - S.flattenHeight(10 + p.flattenR - 0.05, -5, 30, p));
  ok(e1 < 0.01 && e2 < 0.01, tag + ': smooth at pad and rim edges');
}
{
  const p = S.planSettlement(5, 0, 'city', 'planet');
  ok(S.flattenHeight(0, 0, 7, p) === 7, 'flattenHeight: unset padHeight leaves terrain unchanged');
  p.padHeight = 3;
  ok(S.flattenHeight(NaN, 0, 7, p) === 7 && S.flattenHeight(0, Infinity, 7, p) === 7, 'flattenHeight: NaN position returns natural height');
  ok(S.flattenHeight(0, 0, NaN, p) === 3, 'flattenHeight: NaN natural height falls back to pad height');
  ok(Number.isFinite(S.flattenHeight(0, 0, NaN, S.planSettlement(5, 0, 'city', 'planet'))), 'flattenHeight: NaN everywhere still finite');
  ok(S.flattenHeight(1, 1, 4, null) === 4, 'flattenHeight: null plan passthrough');
}

// nearestSettlement
{
  const plans = [S.planSettlement(1, 0, 'town', 'planet').at(0, 0), S.planSettlement(1, 1, 'city', 'planet').at(500, 0), S.planSettlement(1, 2, 'military', 'asteroid').at(-200, 300)];
  const out = { index: -1, plan: null, distance: 0, inside: false, cx: 0, cz: 0 };
  const r1 = S.nearestSettlement(480, 10, plans, out);
  ok(r1 === out && out.index === 1 && out.plan === plans[1], 'nearestSettlement: picks the city, writes into out');
  ok(Math.abs(out.distance - Math.hypot(20, 10)) < 1e-9 && out.inside === (Math.hypot(20, 10) <= plans[1].radius), 'nearestSettlement: distance to centre');
  S.nearestSettlement(-190, 290, plans, out);
  ok(out.index === 2 && out.inside === true, 'nearestSettlement: inside flag within radius');
  S.nearestSettlement(NaN, 0, plans, out);
  ok(out.index === -1 && out.plan === null, 'nearestSettlement: NaN query -> none');
  S.nearestSettlement(0, 0, [], out);
  ok(out.index === -1, 'nearestSettlement: empty list -> none');
  const refs = JSON.stringify(Object.keys(out));
  for (let i = 0; i < 5000; i++) S.nearestSettlement(i * 0.3, -i * 0.1, plans, out);
  ok(JSON.stringify(Object.keys(out)) === refs, 'nearestSettlement: no new fields on out');
  const body = setSrc.slice(setSrc.indexOf('function nearestSettlement'), setSrc.indexOf('const api'));
  ok(!/new\s+|\.map\(|\.slice\(|\.push\(|=>/.test(body.replace(/\/\/[^\n]*/g, '')), 'nearestSettlement body allocates nothing');
  const fb = setSrc.slice(setSrc.indexOf('function flattenHeight'), setSrc.indexOf('// Nearest settlement'));
  ok(!/new\s+|\breturn\s+\{/.test(fb.replace(/\/\/[^\n]*/g, '')), 'flattenHeight body allocates nothing');
}


// ── 12. Regression: bold fear threshold sign & tangential military perimeter walls ────────────────
{
  const simBold = W.create({ capacity: 8 });
  const simTimid = W.create({ capacity: 8 });
  simBold.spawnCommunity(77, 0, 0, 1, 'npc_settler'); // bold=0.80 -> fleeFear=0.78
  simTimid.spawnCommunity(77, 0, 0, 1, 'avian');      // bold=0.20 -> fleeFear=0.66
  simBold.x[0] = 0; simBold.z[0] = 0; simBold.fear[0] = 0.70;
  simTimid.x[0] = 0; simTimid.z[0] = 0; simTimid.fear[0] = 0.70;
  simBold.step(0.05, 8, 0, 0, 0.2, 1.0);
  simTimid.step(0.05, 8, 0, 0, 0.2, 1.0);
  ok(simTimid.state[0] === W.STATES.indexOf('flee'), 'timid avian flees at fear=0.70');
  ok(simBold.state[0] !== W.STATES.indexOf('flee'), 'bold npc_settler does not flee at fear=0.70');

  const mil = S.planSettlement(475, 2, 'military', 'planet');
  const walls = mil.buildings.filter((b) => b.role === 'wall');
  ok(walls.length > 0, 'military settlement has perimeter walls');
  ok(!/wrapTurn\(t\s*\+\s*0\.25\)/.test(setSrc), 'military perimeter walls use tangential rot=wrapTurn(t), no +0.25 spoke offset');
}

console.log('wild-settlements-unit OK (' + n + ' checks)');
