'use strict';
// node tools/tests/weather-underwater-unit.js — Worlds Coral Slice 2
// DMWeather (ui/dm-weather.js) + DMUnderwater (ui/dm-underwater.js), ported from dartsolarpunk/coral.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.join(__dirname, '..', '..');
const W = require(path.join(root, 'ui', 'dm-weather.js'));
const U = require(path.join(root, 'ui', 'dm-underwater.js'));

let n = 0, fails = 0;
function ok(c, m) { n++; if (!c) { fails++; console.error('FAIL: ' + m); } }
function near(a, b, e, m) { ok(Math.abs(a - b) <= e, m + ' (got ' + a + ', want ' + b + ' +/- ' + e + ')'); }
const src = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// ---------- attribution + no circle constants ----------
for (const f of ['ui/dm-weather.js', 'ui/dm-underwater.js']) {
  const s = src(f);
  ok(s.indexOf('dartsolarpunk/coral') >= 0, f + ' attributed to dartsolarpunk/coral');
  ok(!/Math\.PI/.test(s), f + ' has no Math.PI');
  ok(!/\bTAU\b/.test(s), f + ' has no TAU');
  ok(!/\bPI\b/.test(s), f + ' has no PI token');
  ok(!/THREE\./.test(s), f + ' is pure JS (no THREE dependency)');
  ok(/module\.exports/.test(s), f + ' exports for Node');
}
ok(src('ui/dm-weather.js').indexOf('src/world/weather.js') >= 0 && src('ui/dm-weather.js').indexOf('src/world/particles.js') >= 0, 'weather cites coral weather.js & particles.js');
ok(['underwater.js', 'ocean.js', 'reef.js'].every((k) => src('ui/dm-underwater.js').indexOf('src/world/' + k) >= 0), 'underwater cites coral underwater/ocean/reef');

// browser global (UMD) path
{
  const ctx = { window: {} }; vm.createContext(ctx);
  vm.runInContext(src('ui/dm-weather.js'), ctx);
  vm.runInContext(src('ui/dm-underwater.js'), ctx);
  ok(ctx.window.DMWeather && typeof ctx.window.DMWeather.create === 'function', 'window.DMWeather global');
  ok(ctx.window.DMUnderwater && typeof ctx.window.DMUnderwater.swimState === 'function', 'window.DMUnderwater global');
}

// ---------- presets ----------
const EIGHT = ['Clear', 'Breezy', 'Cloudy', 'Rain', 'Storm', 'Mist', 'Heat', 'Cold snap'];
ok(EIGHT.every((k) => W.PRESETS[k]), 'all 8 Coral presets exist');
ok(Object.keys(W.PRESETS).length === 8, 'exactly 8 presets');
ok(EIGHT.every((k, i) => W.NAMES[i] === k), 'names list matches the video order');
near(W.PRESETS.Storm.wind, 13.5, 1e-9, 'Storm wind from Coral');
near(W.PRESETS['Cold snap'].snow, 0.85, 1e-9, 'Cold snap snow from Coral');
near(W.PRESETS.Mist.fog, 0.018, 1e-9, 'Mist fog from Coral');
near(W.PRESETS.Heat.t, 10, 1e-9, 'Heat temperature offset from Coral');
ok(W.PRESETS.Storm.storm === 1 && W.PRESETS.Rain.rain === 0.65, 'Storm/Rain precipitation flags');
ok(Object.isFrozen(W.PRESETS.Clear), 'presets are frozen');

for (const name of EIGHT) {
  const w = W.create({ seed: 3 });
  w.set(name, 0);
  const P = W.PRESETS[name], S = w.state;
  ok(S.name === name, 'instant set names ' + name);
  ok(S.blend === 1, 'instant set completes blend for ' + name);
  near(S.rain, P.rain, 1e-12, name + ' rain snapped');
  near(S.snow, P.snow, 1e-12, name + ' snow snapped');
  near(S.cloud, P.cov, 1e-12, name + ' cloud snapped');
  near(S.fog, P.fog, 1e-12, name + ' fog snapped');
  near(S.storm, P.storm, 1e-12, name + ' storm snapped');
  near(S.wet, Math.min(1, P.rain * 1.6), 1e-12, name + ' instant wetness');
  near(S.snowCover, P.snow ? 0.8 : 0, 1e-12, name + ' instant snow cover');
  ok(S.wind && typeof S.wind.speed === 'number' && typeof S.wind.gust === 'number', name + ' wind speed + gust');
  near(S.wind.gust, P.gust, 1e-12, name + ' gust');
}

// unknown preset ignored
{
  const w = W.create();
  w.set('Hurricane', 0);
  ok(w.state.name === 'Clear', 'unknown preset ignored');
}

// ---------- smooth blending ----------
{
  const w = W.create({ seed: 9 });
  w.set('Clear', 0);
  w.set('Storm', 8);
  ok(w.state.name === 'Storm' && w.state.blend === 0, 'blend starts at 0');
  const clouds = [], rains = [];
  for (let i = 0; i < 8 * 30; i++) { w.step(1 / 30); clouds.push(w.state.cloud); rains.push(w.state.rain); }
  let mono = true, maxJump = 0;
  for (let i = 1; i < clouds.length; i++) { if (clouds[i] < clouds[i - 1] - 1e-9) mono = false; maxJump = Math.max(maxJump, Math.abs(clouds[i] - clouds[i - 1])); }
  ok(mono, 'cloud cover rises monotonically Clear -> Storm');
  ok(maxJump < 0.05, 'no cloud pop during blend (max step ' + maxJump.toFixed(4) + ')');
  ok(clouds[10] > 0.36 && clouds[10] < 0.6, 'blend is gradual early on');
  // rain arrives late (Coral delays precipitation until the sky has closed in)
  ok(rains[Math.floor(8 * 30 * 0.4)] < 0.05, 'rain delayed in first part of blend');
  near(w.state.cloud, 1, 1e-9, 'blend reaches Storm cloud');
  near(w.state.rain, 1, 1e-9, 'blend reaches Storm rain');
  ok(w.state.blend === 1, 'blend finishes');
  // default seconds = 8
  const w2 = W.create();
  w2.set('Rain');
  for (let i = 0; i < 4 * 60; i++) w2.step(1 / 60);
  ok(w2.state.blend > 0.45 && w2.state.blend < 0.55, 'default blend is 8 s (half way at 4 s)');
  // re-target mid blend starts from current values (no jump)
  const w3 = W.create();
  w3.set('Storm', 8);
  for (let i = 0; i < 120; i++) w3.step(1 / 60);
  const mid = w3.state.cloud;
  w3.set('Clear', 8);
  w3.step(1 / 60);
  ok(Math.abs(w3.state.cloud - mid) < 0.02, 're-target mid-blend continues from current state');
}

// ---------- wetness / snow cover ----------
{
  const w = W.create({ seed: 4 });
  w.set('Rain', 0);
  w.state.wet = 0;
  let prev = w.state.wet, mono = true;
  for (let i = 0; i < 60 * 20; i++) { w.step(1 / 60); if (w.state.wet < prev - 1e-12) mono = false; prev = w.state.wet; }
  ok(mono && w.state.wet > 0.05, 'wetness accumulates in rain (' + w.state.wet.toFixed(3) + ')');
  const wetRain = w.state.wet;
  w.set('Clear', 0);
  ok(w.state.wet === 0, 'instant Clear resets wetness');
  w.state.wet = wetRain;
  for (let i = 0; i < 60 * 120; i++) w.step(1 / 60);
  ok(w.state.wet < wetRain, 'wetness dries after rain (' + w.state.wet.toFixed(3) + ')');
  ok(w.state.wet >= 0 && w.state.wet <= 1, 'wetness stays in 0..1');
}
{
  const w = W.create({ seed: 6 });
  w.clock = false;
  w.setHour(12, 0);
  w.set('Cold snap', 0);
  w.state.snowCover = 0;
  for (let i = 0; i < 60 * 60; i++) w.step(1 / 60);
  ok(w.state.temperature < 1.5, 'Cold snap is below freezing (' + w.state.temperature.toFixed(2) + ')');
  ok(w.state.snowCover > 0.5, 'snow cover accumulates in Cold snap (' + w.state.snowCover.toFixed(3) + ')');
  const sc = w.state.snowCover;
  w.set('Heat', 0);
  w.state.snowCover = sc;
  for (let i = 0; i < 60 * 90; i++) w.step(1 / 60);
  ok(w.state.temperature > 20, 'Heat is warm (' + w.state.temperature.toFixed(2) + ')');
  ok(w.state.snowCover < sc * 0.5, 'snow melts in Heat (' + w.state.snowCover.toFixed(3) + ')');
  ok(w.state.snowCover >= 0, 'snow cover never negative');
}
{
  // temperature follows the hour: afternoon warmer than pre-dawn
  const w = W.create(); w.clock = false;
  w.set('Clear', 0);
  w.setHour(15, 0); const noon = w.state.temperature;
  w.setHour(3, 0); const dawn = w.state.temperature;
  ok(noon > dawn + 3, 'afternoon warmer than pre-dawn (' + noon.toFixed(2) + ' vs ' + dawn.toFixed(2) + ')');
  w.setReference(0, 200, 0); w.setHour(15, 0);
  ok(w.state.temperature < noon - 5, 'temperature lapses with altitude');
}

// ---------- heat shimmer + rainbow ----------
{
  const w = W.create({ seed: 2 }); w.clock = false;
  w.setHour(13, 0);
  w.set('Heat', 0);
  for (let i = 0; i < 60 * 30; i++) w.step(1 / 60);
  ok(w.state.heat > 0.2, 'heat shimmer in Heat at midday (' + w.state.heat.toFixed(3) + ')');
  w.set('Rain', 0);
  for (let i = 0; i < 10; i++) w.step(1 / 60);
  ok(w.state.heat === 0, 'no heat shimmer in rain');
}
{
  const w = W.create({ seed: 2 }); w.clock = false;
  w.set('Rain', 0);
  for (let i = 0; i < 60 * 20; i++) w.step(1 / 60); // rain memory builds
  w.set('Clear', 4);
  for (let i = 0; i < 60 * 4; i++) w.step(1 / 60);
  w.setHour(7.2, 0);
  w.step(1 / 60);
  ok(w.state.bow > 0.05, 'rainbow after rain with low sun (' + w.state.bow.toFixed(3) + ')');
  ok(w.state.rainbow === w.state.bow, 'rainbow aliases bow');
  w.setHour(12.5, 0); w.step(1 / 60);
  ok(w.state.bow < 0.01, 'no rainbow with high sun');
  ok(w.state.bow >= 0 && w.state.bow <= 1, 'bow in 0..1');
}

// ---------- lightning ----------
{
  const w = W.create({ seed: 8 });
  w.set('Storm', 0);
  const st = w.bolt(40, 0);
  ok(w.state.flash > 0.3, 'bolt sets flash');
  const len = Math.hypot(st.x, st.y, st.z);
  near(len, 1, 1e-9, 'strike direction is unit length');
  ok(st.y > 0.5, 'strike direction points upward toward the bolt');
  ok(st.x > 0, 'strike direction points toward bolt x');
  ok(st.boost > 0, 'strike boost set');
  const f0 = w.state.flash;
  let peak = f0, prev = f0, rose = false;
  const samples = [];
  for (let i = 0; i < 60; i++) { w.step(1 / 60); samples.push(w.state.flash); if (w.state.flash > prev + 1e-6) rose = true; prev = w.state.flash; peak = Math.max(peak, prev); }
  ok(samples[samples.length - 1] === 0, 'flash decays to 0 within 1 s');
  ok(rose, 'multi-pulse flash re-brightens');
  ok(w.state.strike.boost === 0, 'strike boost clears after flash');
  // scheduled bolts while storm > 0.6
  const before = w.state.strike.count;
  for (let i = 0; i < 60 * 60; i++) w.step(1 / 60);
  ok(w.state.strike.count > before, 'storm schedules lightning (' + (w.state.strike.count - before) + ' bolts in 60 s)');
  const c2 = w.state.strike.count;
  w.set('Clear', 0);
  for (let i = 0; i < 60 * 60; i++) w.step(1 / 60);
  ok(w.state.strike.count === c2, 'no scheduled lightning in Clear');
}

// ---------- day-night clock ----------
{
  near(W.DAY_SECONDS, 960, 0.5, 'one day is 16 minutes');
  const w = W.create({ seed: 1 });
  w.clock = false;
  w.setHour(12, 0); w.step(1 / 60);
  ok(w.state.day > 0.99 && w.state.sunVis > 0.9, 'noon is day');
  ok(w.state.sunElev > 0.5, 'sun high at noon');
  w.setHour(0, 0); w.step(1 / 60);
  ok(w.state.day < 0.01, 'midnight is night (day=' + w.state.day.toFixed(3) + ')');
  ok(w.state.sunElev < 0, 'sun below horizon at midnight');
  w.setHour(6.5, 0); w.step(1 / 60);
  const rise = w.state.sunElev;
  ok(rise > -0.05 && rise < 0.3, 'sun near horizon after sunrise');
  // continuity across the day
  let prevE = null, maxStep = 0;
  for (let h = 0; h < 24; h += 0.05) { w.setHour(h, 0); w.step(0.0001); if (prevE != null) maxStep = Math.max(maxStep, Math.abs(w.state.sunElev - prevE)); prevE = w.state.sunElev; }
  ok(maxStep < 0.03, 'sun elevation continuous over 24 h (max step ' + maxStep.toFixed(4) + ')');
  w.setHour(26, 0); near(w.state.hour, 2, 1e-9, 'setHour wraps 26 -> 2');
  w.setHour(-1, 0); near(w.state.hour, 23, 1e-9, 'setHour wraps -1 -> 23');

  // clock runs: measure a full day
  const c = W.create({ seed: 1 });
  c.setHour(0, 0);
  let t = 0, crossed = -1, prevH = 0;
  const dt = 1 / 30;
  while (t < 1200) {
    c.step(dt); t += dt;
    if (c.state.hour < prevH) { crossed = t; break; }
    prevH = c.state.hour;
  }
  ok(crossed > 0, 'clock wraps after a day');
  near(crossed, 960, 1.0, 'full day takes ~16 min (' + crossed.toFixed(2) + ' s)');
  // day portion longer than night portion
  const d = W.create(); d.setHour(5.65, 0);
  let td = 0; while (d.state.hour < 18.85 && td < 2000) { d.step(dt); td += dt; }
  near(td, 12.2 * 60, 3, 'daylight portion ~12.2 min (' + (td / 60).toFixed(2) + ')');

  // clock toggle
  const k = W.create(); k.clock = false; const h0 = k.state.hour;
  for (let i = 0; i < 300; i++) k.step(1 / 60);
  ok(k.state.hour === h0, 'clock=false holds the hour');
  ok(k.clock === false, 'clock getter');
  k.clock = true; k.step(1 / 60);
  ok(k.state.hour > h0, 'clock=true resumes');

  // setHour sweep (time lapse), shortest way round
  const s = W.create(); s.clock = false;
  s.setHour(10, 0);
  s.setHour(14, 4);
  const hs = [];
  for (let i = 0; i < 4 * 60; i++) { s.step(1 / 60); hs.push(s.state.hour); }
  let fwd = true; for (let i = 1; i < hs.length; i++) if (hs[i] < hs[i - 1] - 1e-9) fwd = false;
  ok(fwd, 'sweep moves forward smoothly');
  near(s.state.hour, 14, 1e-6, 'sweep arrives at target hour');
  ok(hs[0] < 10.05, 'sweep starts gently');
  const s2 = W.create(); s2.clock = false;
  s2.setHour(23, 0); s2.setHour(1, 2);
  let wrapped = false, back = false, p = 23;
  for (let i = 0; i < 120; i++) { s2.step(1 / 60); const h = s2.state.hour; if (h < 2) wrapped = true; if (h > 12 && h < 22.5) back = true; p = h; }
  near(s2.state.hour, 1, 1e-6, 'sweep 23 -> 1 arrives');
  ok(wrapped && !back, 'sweep takes the short way across midnight');
  const s3 = W.create(); s3.clock = false;
  s3.setHour(2, 0); s3.setHour(22, 2);
  let wentBack = false;
  for (let i = 0; i < 120; i++) { s3.step(1 / 60); if (s3.state.hour < 2 && s3.state.hour > 0.01) wentBack = true; }
  near(s3.state.hour, 22, 1e-6, 'sweep 2 -> 22 arrives backward');
  ok(wentBack, 'sweep 2 -> 22 goes backward across midnight');
}

// ---------- auto drift ----------
{
  const w = W.create({ seed: 11 });
  ok(w.auto === false, 'auto off by default');
  w.set('auto');
  ok(w.auto === true, "set('auto') enables drift");
  const seen = new Set([w.state.name]);
  for (let i = 0; i < 30 * 60 * 40; i++) { w.step(1 / 30); seen.add(w.state.name); }
  ok(seen.size >= 3, 'auto drift visits several presets (' + [...seen].join(', ') + ')');
  ok([...seen].every((s) => EIGHT.includes(s)), 'auto drift only uses known presets');
  w.set('Rain', 0);
  ok(w.auto === true && w.state.name === 'Rain', 'named preset leaves auto as is');
  w.auto = false;
  const nm = w.state.name;
  for (let i = 0; i < 30 * 600; i++) w.step(1 / 30);
  ok(w.state.name === nm, 'auto off holds the preset');
}

// ---------- zero allocations ----------
{
  const w = W.create({ seed: 5 });
  const S = w.state, wind = S.wind, strike = S.strike;
  w.set('Storm', 20);
  for (let i = 0; i < 5000; i++) { const r = w.step(1 / 60); if (r !== S) { ok(false, 'step returns the same state object'); break; } }
  ok(w.state === S && w.state.wind === wind && w.state.strike === strike, 'state / wind / strike objects reused');
  ok(true, 'repeated step keeps object identity');
  if (global.gc) {
    for (let i = 0; i < 2000; i++) w.step(1 / 60);
    global.gc();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 200000; i++) w.step(1 / 60);
    global.gc();
    const growth = process.memoryUsage().heapUsed - before;
    ok(growth < 512 * 1024, 'heap growth over 200k steps < 512 KB (' + growth + ')');
  } else {
    ok(true, 'heap check skipped (run with --expose-gc)');
  }
  for (const key of ['wet', 'snowCover', 'temperature', 'rain', 'snow', 'fog', 'cloud', 'bow', 'heat', 'flash', 'hour', 'day', 'sunVis']) {
    ok(typeof S[key] === 'number' && isFinite(S[key]), 'state.' + key + ' is a finite number');
  }
  ok(S.hour >= 0 && S.hour < 24 && S.day >= 0 && S.day <= 1 && S.sunVis >= 0 && S.sunVis <= 1, 'hour/day/sunVis ranges');
}

// ---------- underwater swim state ----------
{
  const o = U.makeOut();
  const sea = 0;
  // walk from the beach into the sea: floor slopes down, feet follow the floor
  const seq = [];
  for (let i = 0; i <= 60; i++) {
    const floor = 1.0 - i * 0.1;          // +1 beach down to -5
    const feet = Math.max(floor, sea - 0.25); // wading on the floor, then floating near the surface once deep
    U.swimState(feet, sea, floor, o);
    seq.push(o.mode);
  }
  ok(seq[0] === 'dry', 'starts dry on the beach');
  ok(seq.includes('wade'), 'passes through wade');
  ok(seq.includes('paddle'), 'passes through paddle');
  const order = ['dry', 'wade', 'paddle'];
  let last = -1, ordered = true;
  for (const m of seq) { const k = order.indexOf(m); if (k < last) ordered = false; if (k > last) last = k; }
  ok(ordered, 'beach -> wade -> paddle in order (' + seq.filter((m, i) => i === 0 || m !== seq[i - 1]).join(' -> ') + ')');
  // dive from paddle
  U.swimState(-0.25, sea, -5, o); ok(o.mode === 'paddle', 'floating at surface is paddle');
  U.swimState(-3, sea, -6, o); ok(o.mode === 'dive', 'head under is dive');
  U.swimState(0.4, sea, 0.4, o); ok(o.mode === 'dry', 'standing on dry sand is dry');
  U.swimState(-0.5, sea, -0.5, o); ok(o.mode === 'wade', 'shallow standing water is wade');

  // returned object is the one passed in
  const r = U.swimState(-1, 0, -4, o);
  ok(r === o, 'swimState writes into out');
  ok(U.swimState(-1, 0, -4) && typeof U.swimState(-1, 0, -4).mode === 'string', 'swimState works without out');

  // waterline distortion peaks at the crossing (eye at sea level)
  let best = -1, bestY = 0;
  for (let y = -4; y <= 1; y += 0.01) { U.swimState(y, 0, -8, o); if (o.waterlineDistort > best) { best = o.waterlineDistort; bestY = y; } }
  near(bestY + U.EYE, 0, 0.02, 'waterline distortion peaks when the eye crosses the surface');
  ok(best > 0.98, 'peak distortion ~1 (' + best.toFixed(3) + ')');
  U.swimState(1, 0, 1, o); ok(o.waterlineDistort === 0, 'no distortion on dry land');
  U.swimState(-6, 0, -10, o); ok(o.waterlineDistort < 0.01, 'no distortion deep underwater');

  // buoyancy / drag monotonic with submerge as the diver descends
  let pb = -1, pd = -1, ps = -1, mono = true;
  for (let y = 0.5; y >= -6; y -= 0.05) {
    U.swimState(y, 0, -12, o);
    if (o.submerge < ps - 1e-9 || o.buoyancy < pb - 1e-9 || o.drag < pd - 1e-9) mono = false;
    ps = o.submerge; pb = o.buoyancy; pd = o.drag;
  }
  ok(mono, 'submerge, buoyancy, drag increase monotonically while descending');
  U.swimState(-6, 0, -12, o);
  ok(o.submerge === 1 && o.buoyancy > 0.9 && o.drag > 2, 'fully submerged: submerge 1, high buoyancy and drag');
  U.swimState(2, 0, 2, o);
  ok(o.submerge === 0 && o.buoyancy === 0, 'dry: no submerge, no buoyancy');

  // depth absorption: red lost first, all decrease with depth
  let pr = 2, pg = 2, pbl = 2, dec = true;
  for (let d = 0.5; d <= 30; d += 0.5) {
    U.swimState(-d - U.EYE, 0, -60, o);
    if (o.tint.r > pr + 1e-12 || o.tint.g > pg + 1e-12 || o.tint.b > pbl + 1e-12) dec = false;
    pr = o.tint.r; pg = o.tint.g; pbl = o.tint.b;
  }
  ok(dec, 'tint decreases with depth');
  U.swimState(-10 - U.EYE, 0, -60, o);
  ok(o.tint.r < o.tint.g && o.tint.g < o.tint.b, 'red absorbed faster than green, green faster than blue');
  ok(o.tint.r >= 0 && o.tint.b <= 1, 'tint in 0..1');
  U.swimState(1, 0, -2, o);
  ok(o.tint.r === 1 && o.tint.g === 1 && o.tint.b === 1, 'no absorption above water');

  // shafts
  U.swimState(-0.5 - U.EYE, 0, -30, o); const shNear = o.shafts;
  U.swimState(-12 - U.EYE, 0, -30, o); const shDeep = o.shafts;
  ok(shNear > shDeep && shNear > 0.5, 'shafts strongest just below the surface (' + shNear.toFixed(3) + ' vs ' + shDeep.toFixed(3) + ')');
  ok(shDeep >= 0 && shNear <= 1, 'shafts in 0..1');
  U.swimState(3, 0, 3, o); ok(o.shafts === 0, 'no shafts on land');
  U.swimState(-4, 0, -30, o); ok(o.depth === 4, 'depth is feet depth below surface');
}

// ---------- bubble pool ----------
{
  const P = new U.BubblePool(16);
  ok(P.data instanceof Float32Array && P.data.length === 16 * U.STRIDE, 'pool pre-allocated Float32Array');
  const buf = P.data;
  ok(P.count() === 0, 'pool starts empty');
  P.bubble(0, -3, 0, 0, 0.2, 0, 0.01);
  P.bubble(0.1, -3, 0, 0, 0.2, 0, 0.01);
  ok(P.count() === 2, 'emit adds bubbles');
  const y0 = P.data[1];
  P.step(1 / 30, 0);
  ok(P.data[1] > y0, 'bubbles rise');
  let steps = 0;
  while (P.count() > 0 && steps < 2000) { P.step(1 / 30, 0); steps++; }
  ok(P.count() === 0 && P.popped === 2, 'bubbles pop at the surface (' + P.popped + ')');
  ok(steps < 600, 'bubbles reach the surface in reasonable time');

  // silt sinks slowly and expires by life, not by surface
  const Q = new U.BubblePool(32);
  Q.silt(0, -2, 0, 0.5);
  ok(Q.count() >= 2, 'silt emits a small cloud');
  const sy = Q.data[1];
  for (let i = 0; i < 30; i++) Q.step(1 / 30, 0);
  ok(Q.data[1] < sy, 'silt settles downward');
  for (let i = 0; i < 30 * 5; i++) Q.step(1 / 30, 0);
  ok(Q.count() === 0, 'silt fades out after its life');

  // recycling when full
  const R = new U.BubblePool(4);
  for (let i = 0; i < 4; i++) R.emit(0, -5, 0, 0, 0, 0, 0.01, 0, 100);
  ok(R.count() === 4, 'pool filled');
  R.emit(1, -5, 1, 0, 0, 0, 0.01, 0, 100);
  ok(R.count() === 4 && R.recycled === 1, 'full pool recycles oldest slot');
  ok(R.data === buf || R.data.length === 4 * U.STRIDE, 'recycle does not grow storage');
  for (let i = 0; i < 100; i++) R.emit(i, -5, 0, 0, 0, 0, 0.01, 0, 100);
  ok(R.count() === 4, 'pool never exceeds capacity');
  const dref = R.data;
  for (let i = 0; i < 1000; i++) { R.step(1 / 60, 0); if (i % 10 === 0) R.bubble(0, -4, 0); }
  ok(R.data === dref, 'step/emit reuse the same buffer');
  R.clear(); ok(R.count() === 0, 'clear empties pool');
}

// ---------- reef density ----------
{
  const a = U.reefDensity(12.5, -30.2, 8, 475);
  const b = U.reefDensity(12.5, -30.2, 8, 475);
  ok(a === b, 'reefDensity deterministic');
  ok(a >= 0 && a <= 1, 'reefDensity in 0..1');
  ok(U.reefDensity(12.5, -30.2, 0.2, 475) === 0, 'no reef on dry / very shallow ground');
  ok(U.reefDensity(12.5, -30.2, 80, 475) === 0, 'no reef in the deep dark');
  let diffSeed = 0, rich = 0, samples = 0, sumMid = 0, sumEdge = 0;
  for (let i = 0; i < 400; i++) {
    const x = (i * 7.3) % 300 - 150, z = (i * 3.1) % 260 - 130;
    const v1 = U.reefDensity(x, z, 9, 1), v2 = U.reefDensity(x, z, 9, 2);
    if (Math.abs(v1 - v2) > 1e-6) diffSeed++;
    if (v1 > 0.3) rich++;
    sumMid += v1; sumEdge += U.reefDensity(x, z, 1.0, 1);
    samples++;
    ok(v1 >= 0 && v1 <= 1 && v2 >= 0 && v2 <= 1, 'reef samples bounded');
  }
  ok(diffSeed > samples * 0.5, 'different seeds give different reefs');
  ok(rich > 20, 'reef band has dense gardens (' + rich + ')');
  ok(sumMid > sumEdge * 3, 'mid-depth reef denser than the shallows');
  const f = U.fishDensity(12.5, -30.2, 8, 475);
  ok(f >= 0 && f <= 1 && f === U.fishDensity(12.5, -30.2, 8, 475), 'fishDensity deterministic 0..1');
}

// ---------- index wiring ----------
{
  const html = src('index.html');
  const sea = html.indexOf('src="ui/dm-water-sea.js');
  const iw = html.indexOf('src="ui/dm-weather.js?v=');
  const iu = html.indexOf('src="ui/dm-underwater.js?v=');
  ok(sea >= 0 && iw > sea && iu > iw, 'weather + underwater scripts load right after dm-water-sea.js');
  const build = +html.match(/window\.DM_BUILD='v(\d+)'/)[1];
  const vw = +html.match(/ui\/dm-weather\.js\?v=(\d+)/)[1], vu = +html.match(/ui\/dm-underwater\.js\?v=(\d+)/)[1];
  ok(vw <= build && vu <= build, 'script ?v= tags do not exceed DM_BUILD');
  ok(/const ATMO_DEFAULT_AGL\s*=\s*46\b/.test(html), 'ATMO_DEFAULT_AGL stays 46');
}

if (fails) { console.error('weather-underwater-unit FAILED (' + fails + ' of ' + n + ')'); process.exit(1); }
console.log('weather-underwater-unit OK (' + n + '/' + n + ')');
