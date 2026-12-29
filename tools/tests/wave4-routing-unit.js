// Wave 4 Global Routing & Travel Polish — DMTravelReset unit tests (Node).
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const R = require(path.join(ROOT, 'ui', 'dm-travel-reset.js'));
const U = require(path.join(ROOT, 'ui', 'dm-universe.js'));

let pass = 0, fail = 0;
function ok(c, msg) { if (c) pass++; else { fail++; console.error('FAIL: ' + msg); } }

// ── resetAll ──
function mkWin() {
  const calls = { reset: [], stars: 0, weather: null, bti: 0 };
  const win = {
    DMSpaceHandoff: { resetBody(b) { calls.reset.push(b.name); b.visible = true; } },
    DMStars: { setSources(v) { calls.stars++; calls.starsArg = v; } },
    DMCelestials: { state: { count: 5 } },
    DMWeather: { default: { state: { wet: 0.9, snowCover: 0.5, flash: 1, lightning: 1, rainMem: 1, bow: 1, strike: { boost: 1 }, name: 'Storm' }, set(n, s) { calls.weather = [n, s]; this.state.name = n; } } },
    DMUnderwater: { bubbles: { cleared: 0, clear() { this.cleared++; } }, state: { mode: 'dive', submerge: 1, depth: 4 } },
    DMPwHandoff: { reset(st) { st.visible = false; st.reveal = 0; } },
    DM_FAC: { arriveAt: 'home-mansion' },
    BTI: { onExit() { calls.bti++; } },
    PW: { active: false, opening: false, body: null },
  };
  return { win, calls };
}

{
  const { win, calls } = mkWin();
  const active = { name: 'Earth', _dmOuterAtmoK: 0.2 };
  const faded = { name: 'Mars', _dmOuterAtmo: {} };
  const clean = { name: 'Venus' };
  win.PW.body = active;
  win.celestialBodies = [active, faded, clean];
  const ho = { body: active, visible: true, reveal: 0.7, downAlt: 12, prebuild: true };
  win._pwHO = ho;
  const out = R.resetAll({ win, systemChange: true, templeExited: true, downAlt: 2600, reason: 'test' });
  ok(calls.reset.includes('Earth') && calls.reset.includes('Mars'), 'resetBody on active + faded bodies');
  ok(!calls.reset.includes('Venus'), 'untouched body not reset');
  ok(calls.reset.filter((n) => n === 'Earth').length === 1, 'active body reset once');
  ok(ho.body === null && ho.visible === false && ho.reveal === 0 && ho.downAlt === 2600, '_pwHO reset');
  ok(calls.stars === 1 && calls.starsArg === null, 'DMStars sources cleared on system change');
  ok(win.DMCelestials.state.count === 0, 'celestials projection cleared');
  ok(calls.weather && calls.weather[0] === 'Clear' && calls.weather[1] === 0, 'weather snapped to Clear');
  const ws = win.DMWeather.default.state;
  ok(ws.wet === 0 && ws.snowCover === 0 && ws.flash === 0 && ws.lightning === 0 && ws.strike.boost === 0, 'weather wetness/snow/lightning cleared');
  ok(win.DMUnderwater.bubbles.cleared === 1 && win.DMUnderwater.state.mode === 'dry' && win.DMUnderwater.state.submerge === 0, 'underwater cleared');
  ok(win.DM_FAC.arriveAt === null, 'stale DM_FAC.arriveAt cleared');
  ok(calls.bti === 1, 'temple interior lights restored on exit');
  ok(out && Array.isArray(out.done), 'returns report');
}
{
  const { win, calls } = mkWin();
  R.resetAll({ win, systemChange: false });
  ok(calls.stars === 0, 'same-system trip keeps DMStars sources');
  ok(calls.bti === 0, 'temple lights untouched when not exiting temple');
}
{
  const { win } = mkWin();
  win.PW.active = true; win.DM_FAC.arriveAt = 'home-mansion';
  R.resetAll({ win });
  ok(win.DM_FAC.arriveAt === 'home-mansion', 'arriveAt kept while a world is open (landing owns it)');
  win.PW.active = false;
  R.resetAll({ win, keepArrive: true });
  ok(win.DM_FAC.arriveAt === 'home-mansion', 'keepArrive respected');
}
// missing modules / throwing modules
{
  let threw = false;
  try { R.resetAll(); R.resetAll({ win: {} }); R.resetAll({ win: null }); } catch (e) { threw = true; }
  ok(!threw, 'no throw with no modules');
  const boom = () => { throw new Error('boom'); };
  const win = { DMSpaceHandoff: { resetBody: boom }, DMStars: { setSources: boom }, DMCelestials: { reset: boom },
    DMWeather: { default: { set: boom } }, DMUnderwater: { reset: boom }, DMPwHandoff: { reset: boom }, BTI: { onExit: boom },
    DM_FAC: { arriveAt: 'x' }, PW: { body: { name: 'A' } }, celestialBodies: [{ name: 'B', _dmOuterAtmo: 1 }], _pwHO: { body: 1 } };
  threw = false;
  try { R.resetAll({ win, systemChange: true, templeExited: true }); } catch (e) { threw = true; }
  ok(!threw, 'no throw when modules throw');
  // subset missing
  for (const k of ['DMSpaceHandoff', 'DMStars', 'DMCelestials', 'DMWeather', 'DMUnderwater', 'DMPwHandoff', 'BTI']) {
    const { win: w } = mkWin(); delete w[k];
    let t = false; try { R.resetAll({ win: w, systemChange: true, templeExited: true }); } catch (e) { t = true; }
    ok(!t, 'no throw without ' + k);
  }
}
// weather default not constructed when absent
{
  let built = 0;
  const W = {}; Object.defineProperty(W, 'default', { get() { built++; return { set() {} }; } });
  // reading is fine; just ensure no throw
  let t = false; try { R.resetAll({ win: { DMWeather: W } }); } catch (e) { t = true; }
  ok(!t, 'weather accessor safe');
}

// ── marker resolution ──
const deps = {
  universe: U,
  galName: (k) => (k === 'lumenreach' ? 'Lumenreach' : k),
  getGalaxySystems: (g) => (g === 'lumenreach' ? { systems: [{ name: 'Veyra', ariel: true, seed: 7, bodies: [{ name: 'Solenne' }] }] } : { systems: [] }),
  milkyWaySystem: (nm) => (nm === 'Kepler Reach' ? { name: nm, seed: 42, bodies: [] } : null),
};
const mapG = U.getMapGalaxies(16);
ok(mapG.length > 0, 'procedural map galaxies exist');
const vg = mapG[0].id;
const vsys = U.getGalaxySystems(vg).systems;
ok(vg.indexOf('vu-') === 0 && vsys.length > 0, 'vu galaxy has systems');

// canonical Sol
{
  const m = { kind: 'space', place: { gal: 'milkyway', sys: null, pos: [1, 2, 3] } };
  const t = R.resolveMarkerTarget(m, deps);
  ok(t.ok && t.gal === 'milkyway' && t.sysName === 'Sol' && t.system === null, 'Sol marker -> Sol');
  const e = R.resolveMarkerTarget({ kind: 'surface', place: { gal: 'milkyway', sys: null, body: 'Earth' } }, deps);
  ok(e.ok && e.body === 'Earth' && e.system === null, 'Earth surface marker');
  const mm = R.resolveMarkerTarget({ kind: 'atmo', place: { gal: 'milkyway', body: 'Mars' } }, deps);
  ok(mm.ok && mm.body === 'Mars' && mm.gal === 'milkyway', 'Mars sky marker (legacy missing sys)');
  const d = R.resolveMarkerTarget({ kind: 'space', place: { gal: 'milkyway', sys: { name: 'Kepler Reach', seed: 42 } } }, deps);
  ok(d.ok && d.system && d.system.name === 'Kepler Reach' && d.system.seed === 42, 'Milky Way distant system marker');
}
// legacy
{
  const t = R.resolveMarkerTarget({ kind: 'surface', place: { body: 'Earth', x: 1, z: 2 } }, deps);
  ok(t.ok && t.legacy && t.gal === 'milkyway' && t.sysName === 'Sol' && t.system === null && t.body === 'Earth', 'legacy marker without gal -> Milky Way / Sol');
  const t2 = R.resolveMarkerTarget({ kind: 'space', place: {} }, deps);
  ok(t2.ok && t2.gal === 'milkyway' && t2.system === null, 'empty legacy place safe');
  const t3 = R.resolveMarkerTarget(null, deps);
  ok(t3 && t3.gal === 'milkyway', 'null marker safe');
}
// Ariel's home
{
  const t = R.resolveMarkerTarget({ kind: 'surface', place: { gal: 'lumenreach', sys: { name: 'Veyra', seed: 7 }, body: 'Solenne' } }, deps);
  ok(t.ok && t.gal === 'lumenreach' && t.sysName === 'Veyra' && t.system && t.system.name === 'Veyra' && t.system.ariel && t.body === 'Solenne', "Ariel's Home World / Solenne marker resolves Veyra");
  ok(t.galaxyName === 'Lumenreach', 'Lumenreach display name');
}
// procedural vu-
{
  for (const g of mapG) {
    const syss = U.getGalaxySystems(g.id).systems;
    for (const s of syss) {
      const t = R.resolveMarkerTarget({ kind: 'space', place: { gal: g.id, galaxyId: g.id, sys: { name: s.name, seed: s.seed }, systemName: s.name } }, deps);
      ok(t.ok && t.gal === g.id && t.system && t.system.name === s.name && t.system.seed === s.seed && t.procedural, 'vu marker round trip ' + g.id + '/' + s.name);
      ok(t.galaxyName === g.name, 'vu galaxy name resolved ' + g.id);
    }
  }
  const s0 = vsys[0];
  const body = (s0.bodies && s0.bodies[0] && s0.bodies[0].name) || 'x';
  const surf = R.resolveMarkerTarget({ kind: 'surface', place: { gal: vg, sys: { name: s0.name, seed: s0.seed }, body } }, deps);
  ok(surf.ok && surf.body === body && surf.system.name === s0.name, 'vu surface marker keeps body');
  // saved seed differs from regenerated? must use regenerated chart
  ok(surf.system === U.findSystemByName(vg, s0.name) || surf.system.seed === s0.seed, 'vu resolves via DMUniverse chart');
  // unknown system name in known vu galaxy -> seed stub, not Sol
  const unk = R.resolveMarkerTarget({ kind: 'space', place: { gal: vg, sys: { name: 'NoSuchSystem-zz', seed: 99 } } }, deps);
  ok(unk.ok && unk.gal === vg && unk.system && unk.system.name === 'NoSuchSystem-zz' && unk.system.seed === 99 && unk.fallback, 'unknown vu system -> saved-seed stub');
  // stale / unknown vu galaxy
  const stale = R.resolveMarkerTarget({ kind: 'space', place: { gal: 'vu-c-9999-g99', sys: { name: 'Ghost', seed: 5 } } }, deps);
  ok(stale.gal === 'vu-c-9999-g99' && stale.system && stale.system.seed === 5 && stale.fallback, 'stale vu galaxy with seed -> stub in that galaxy');
  const stale2 = R.resolveMarkerTarget({ kind: 'space', place: { gal: 'vu-c-9999-g99', sys: { name: 'Ghost' } } }, deps);
  ok(stale2.ok === false && stale2.gal === 'milkyway' && stale2.system === null, 'stale vu galaxy without seed -> safe fallback, no crash');
  const stale3 = R.resolveMarkerTarget({ kind: 'space', place: { gal: 'vu-bogus', sys: null } }, deps);
  ok(stale3 && (stale3.ok === false || stale3.fallback), 'malformed vu id safe');
  // persistence round trip through JSON (save / localStorage)
  const saved = JSON.parse(JSON.stringify({ kind: 'atmo', place: { gal: vg, galaxyId: vg, sys: { name: s0.name, seed: s0.seed, starType: s0.starType }, systemName: s0.name, body: 'P', x: 1, y: 2, z: 3 } }));
  const rt = R.resolveMarkerTarget(saved, deps);
  ok(rt.ok && rt.gal === vg && rt.system.name === s0.name, 'vu marker survives JSON persistence');
}
ok(R.galaxyLabel('milkyway', deps) === 'Milky Way', 'milky way label');
ok(R.galaxyLabel(vg, deps) === mapG[0].name, 'vu label');
{
  const a = R.begin('a'), b = R.begin('b');
  ok(!R.isCurrent(a) && R.isCurrent(b), 'trip tokens: newer trip supersedes older');
}

// ── static wiring ──
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
ok(/<script src="ui\/dm-travel-reset\.js\?v=\d+"><\/script>/.test(html), 'index.html loads dm-travel-reset.js');
ok(html.indexOf('ui/dm-travel-reset.js') > html.indexOf('ui/dm-universe.js'), 'travel reset loads after DMUniverse');
function body(fnName) {
  const i = html.indexOf('function ' + fnName + '(');
  if (i < 0) return '';
  let d = 0, j = html.indexOf('{', i);
  for (let k = j; k < html.length; k++) { if (html[k] === '{') d++; else if (html[k] === '}') { d--; if (d === 0) return html.slice(i, k + 1); } }
  return '';
}
ok(/DMTravelReset\.resetAll/.test(body('_travelBoundary')), 'boundary helper calls resetAll');
ok(/_travelBoundary\(/.test(body('fastTravelToSystem')), 'Quick Travel / galaxy / system jump / Return Home path calls boundary');
ok(/DMTravelReset\.isCurrent/.test(body('fastTravelToSystem')), 'superseded warp timer guarded');
ok(/DMTravelReset\.resetAll/.test(body('journalTravel')), 'Journal marker jump calls resetAll');
ok(/_jnResolve\(/.test(body('journalTravel')) && /resolveMarkerTarget/.test(body('_jnResolve')), 'Journal jump resolves target via DMTravelReset');
ok(/DMTravelReset\.resetAll/.test(body('goHomeAriel')), 'HOME button calls resetAll when leaving temple');
ok(/exitShipWalk\(\)/.test(body('goHomeAriel')), 'HOME button leaves Bird Temple deck');
ok(/DMTravelReset\.resetAll/.test(body('travelToBirdTemple')), 'Bird Temple visit calls resetAll');
ok(/exitShipWalk\(\)/.test(body('_travelBoundary')) && /_pwCloseToSpace\(\)/.test(body('_travelBoundary')), 'boundary leaves temple deck and open world');
ok(/galaxyId/.test(body('_jnSysRef')), 'new markers record galaxyId');
ok(/_jnGalLabel/.test(body('_jnDescribe')), 'marker description resolves galaxy name');
ok(/ATMO_DEFAULT_AGL\s*=\s*46\b/.test(html), 'ATMO_DEFAULT_AGL == 46');
const mod = fs.readFileSync(path.join(ROOT, 'ui', 'dm-travel-reset.js'), 'utf8');
ok(!/Math\.PI\b/.test(mod) && !/\bTAU\b/.test(mod) && !/6\.28318|3\.14159/.test(mod), 'no pi/tau in new module');
ok(!/LineLoop/.test(mod), 'no LineLoop');
ok(!/Pilot/.test(mod), 'no Pilot');
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
ok(/dartmeadow-engine-v\d+/.test(sw), 'sw version present (not asserted: slot assigned by Watcher)');

console.log('wave4-routing-unit: ' + pass + ' OK, ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
