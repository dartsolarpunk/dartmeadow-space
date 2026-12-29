/* dm-travel-reset.js — Wave 4 Global Routing & Travel Polish (Cosmos).
 *
 * DMTravelReset: one guarded coordinator for every major routing boundary
 * (Quick Travel / galaxy jump / system jump, Return Home, Journal marker jump,
 * Bird Temple visit).  Pure JS, no THREE, no DOM requirement.
 *
 *   resetAll(ctx)                 clear transient world / atmosphere / star /
 *                                 celestial / weather / underwater / lighting
 *                                 state left by the place being left.  Every
 *                                 module call is try/catch guarded, so a missing
 *                                 or throwing module never breaks a trip.
 *   resolveMarkerTarget(m, deps)  resolve a Journal marker to {gal, sysName,
 *                                 system, kind, body, ...} uniformly across
 *                                 canonical galaxies (Milky Way / Sol,
 *                                 Lumenreach / Veyra / Solenne) and DMUniverse
 *                                 "vu-" procedural galaxies.  Legacy markers
 *                                 (no gal, no sys) resolve exactly as before.
 *   galaxyLabel(gal, deps)        display name of a galaxy key (never a raw id
 *                                 when a name is known).
 *   begin(reason) / isCurrent(t)  trip tokens so a superseded delayed jump
 *                                 (warp timer) never rebuilds an older target.
 *
 * Backwards compatible: reads existing marker fields (place.gal, place.sys,
 * place.body); never rewrites saved markers.
 */
(function (root) {
  'use strict';

  const R = { version: 1, gen: 0, last: null };

  function safe(fn, log, name) {
    try { const v = fn(); log.push(name); return v; }
    catch (e) { log.push(name + ':err'); return undefined; }
  }

  function resetWeather(W) {
    // DMWeather exposes create() + a lazy "default" instance.  Only touch the
    // default if it already exists (reading the accessor would construct one).
    let inst = null;
    if (W) {
      if (typeof W.set === 'function') inst = W;
      else if (W.instance && typeof W.instance.set === 'function') inst = W.instance;
      else if (W.default && typeof W.default.set === 'function') inst = W.default;
    }
    if (!inst) return false;
    if (typeof inst.reset === 'function') { inst.reset(); return true; }
    if (typeof inst.set === 'function') inst.set('Clear', 0);
    const S = inst.state;
    if (S) {
      S.wet = 0; S.snowCover = 0; S.flash = 0; S.lightning = 0; S.rainMem = 0; S.bow = 0;
      if (S.strike && typeof S.strike === 'object') S.strike.boost = 0;
    }
    return true;
  }

  function resetUnderwater(U, ctx) {
    let did = false;
    if (U) {
      if (typeof U.reset === 'function') { U.reset(); did = true; }
      const pools = [U.bubbles, U.pool, U.silt, ctx && ctx.bubbles];
      for (let i = 0; i < pools.length; i++) { const p = pools[i]; if (p && typeof p.clear === 'function') { p.clear(); did = true; } }
      if (U.state && typeof U.state === 'object') {
        const s = U.state;
        if ('mode' in s) s.mode = 'dry';
        if ('submerge' in s) s.submerge = 0;
        if ('depth' in s) s.depth = 0;
        did = true;
      }
    }
    if (ctx && ctx.water && typeof ctx.water === 'object' && 'immersionDepth' in ctx.water) { ctx.water.immersionDepth = 0; did = true; }
    return did;
  }

  /**
   * ctx (all optional):
   *   win            global object (default window / globalThis)
   *   bodies         flight bodies array (default win.celestialBodies)
   *   body           active world body (default win.PW && PW.body)
   *   handoff        _pwHO-like state (default win._pwHO)
   *   downAlt        value to restore handoff.downAlt to
   *   systemChange   true when the destination is another system / galaxy (clears DMStars sources)
   *   clearArrive    true to drop a stale DM_FAC.arriveAt (default true unless ctx.keepArrive)
   *   reason         label for diagnostics
   */
  function resetAll(ctx) {
    ctx = ctx || {};
    const win = ctx.win || (typeof window !== 'undefined' ? window : root) || {};
    const log = [];
    const out = { reason: ctx.reason || '', done: log, bodies: 0 };

    // 1. outer-atmosphere fade on every flight body that carries a handoff cache
    const SH = win.DMSpaceHandoff;
    const bodies = ctx.bodies || win.celestialBodies;
    const active = ctx.body || (win.PW && win.PW.body) || null;
    if (SH && typeof SH.resetBody === 'function') {
      const seen = [];
      const one = (b) => {
        if (!b || seen.indexOf(b) >= 0) return;
        seen.push(b);
        try { SH.resetBody(b); out.bodies++; } catch (e) { log.push('spaceHandoff:err'); }
      };
      one(active);
      if (bodies && typeof bodies.length === 'number') {
        for (let i = 0; i < bodies.length; i++) {
          const b = bodies[i];
          if (b && (b._dmOuterAtmo || b._dmOuterAtmoMesh || (b._dmOuterAtmoK != null && b._dmOuterAtmoK !== -1))) one(b);
        }
      }
      const faded = ctx.fadedBodies;
      if (faded && typeof faded.length === 'number') for (let i = 0; i < faded.length; i++) one(faded[i]);
      log.push('spaceHandoff');
    }

    // 2. PW surface hand-off state (_pwHO)
    const HO = ctx.handoff || win._pwHO;
    if (HO && typeof HO === 'object') safe(() => {
      HO.body = null; HO.visible = false; HO.reveal = 0; HO.prebuild = false; HO.close = false;
      if (ctx.downAlt != null) HO.downAlt = ctx.downAlt;
      if (win.DMPwHandoff && typeof win.DMPwHandoff.reset === 'function') win.DMPwHandoff.reset(HO);
      HO.body = null;
    }, log, 'pwHandoff');

    // 3. DMStars: only when the system changes (same-system trips keep the live key stars)
    if (ctx.systemChange && win.DMStars && typeof win.DMStars.setSources === 'function') safe(() => win.DMStars.setSources(null), log, 'stars');

    // 4. DMCelestials: drop projected bodies if an instance exposes a reset
    const cel = ctx.celestials || win.DMCelestials;
    if (cel) safe(() => {
      if (typeof cel.reset === 'function') cel.reset();
      const st = cel.state;
      if (st) { if (typeof st.reset === 'function') st.reset(); else if ('count' in st) st.count = 0; }
    }, log, 'celestials');

    // 5. weather
    if (win.DMWeather) safe(() => resetWeather(win.DMWeather), log, 'weather');

    // 6. underwater
    if (win.DMUnderwater || ctx.water || win.JOTS_WATER) safe(() => resetUnderwater(win.DMUnderwater, { bubbles: ctx.bubbles, water: ctx.water || win.JOTS_WATER }), log, 'underwater');

    // 7. transient arrival / interior lighting overrides
    if (!ctx.keepArrive && win.DM_FAC && win.DM_FAC.arriveAt && !(win.PW && (win.PW.active || win.PW.opening))) {
      safe(() => { win.DM_FAC.arriveAt = null; }, log, 'arriveAt');
    }
    if (ctx.templeExited && win.BTI && typeof win.BTI.onExit === 'function') safe(() => win.BTI.onExit(), log, 'templeLights');

    R.last = out;
    return out;
  }

  // ── trip tokens ──
  function begin(reason) { R.gen++; R.reason = reason || ''; return R.gen; }
  function isCurrent(tok) { return tok === R.gen; }

  // ── marker resolution ──
  function str(v) { return typeof v === 'string' && v ? v : null; }

  function galaxyLabel(gal, deps) {
    deps = deps || {};
    const g = str(gal) || 'milkyway';
    if (g === 'milkyway') return 'Milky Way';
    try { if (typeof deps.galName === 'function') { const n = deps.galName(g); if (n && n !== g) return n; } } catch (e) {}
    try { const U = deps.universe; if (U && typeof U.galaxyName === 'function') { const n = U.galaxyName(g); if (n) return n; } } catch (e) {}
    return g;
  }

  function isProc(gal, U) {
    if (!gal) return false;
    try { if (U && typeof U.isProceduralGalaxy === 'function') return !!U.isProceduralGalaxy(gal); } catch (e) {}
    return gal.indexOf('vu-') === 0;
  }

  /**
   * marker: a Journal entry {kind, place} or a bare place.
   * deps: { universe, getGalaxySystems(gal, name), milkyWaySystem(name) -> chart|null, galName(gal) }
   * returns { ok, gal, sysName, system, kind, body, procedural, legacy, fallback, galaxyName, reason }
   *   system: chart to hand to fastTravelToSystem (null = Sol)
   */
  function resolveMarkerTarget(marker, deps) {
    deps = deps || {};
    const U = deps.universe || null;
    const entry = marker && marker.place ? marker : { kind: marker && marker.kind, place: marker || {} };
    const p = entry.place || {};
    const kind = entry.kind || 'space';
    const legacy = !str(p.gal) && !str(p.galaxyId);
    const gal = str(p.galaxyId) || str(p.gal) || 'milkyway';
    const ref = p.sys && typeof p.sys === 'object' ? p.sys : null;
    const sysName = str(p.systemName) || (ref && str(ref.name)) || 'Sol';
    const body = kind === 'space' ? (p.near && str(p.near.name)) || null : str(p.bodyName) || str(p.body) || null;
    const proc = isProc(gal, U);
    const out = { ok: true, gal, sysName, system: null, kind, body, procedural: proc, legacy, fallback: false, reason: '' };
    out.galaxyName = galaxyLabel(gal, deps);

    if (sysName === 'Sol' && !proc) { out.system = null; return out; }
    if (sysName === 'Sol' && proc) {
      // a procedural galaxy has no Sol: land in its first charted system instead of rebuilding Sol under a vu- sky
      let g = null;
      try { g = U && U.getGalaxySystems ? U.getGalaxySystems(gal) : null; } catch (e) { g = null; }
      if (g && g.systems && g.systems.length) { out.system = g.systems[0]; out.sysName = g.systems[0].name; out.fallback = true; out.reason = 'no-system'; return out; }
      out.ok = false; out.fallback = true; out.reason = 'unknown-galaxy'; out.gal = 'milkyway'; out.system = null; out.sysName = 'Sol';
      return out;
    }

    if (gal === 'milkyway') {
      let s = null;
      try { if (typeof deps.milkyWaySystem === 'function') s = deps.milkyWaySystem(sysName) || null; } catch (e) { s = null; }
      out.system = s || stub(ref, sysName);
      if (!s) out.fallback = true;
      return out;
    }

    if (proc) {
      let s = null, g = null;
      try { if (U && typeof U.findSystemByName === 'function') s = U.findSystemByName(gal, sysName) || null; } catch (e) { s = null; }
      if (!s) { try { g = U && U.getGalaxySystems ? U.getGalaxySystems(gal) : null; if (g && g.systems) s = g.systems.find((x) => x && x.name === sysName) || null; } catch (e) { s = null; } }
      if (s) { out.system = s; return out; }
      let known = false;
      try { known = !!(U && U.getGalaxySystems && U.getGalaxySystems(gal)); } catch (e) { known = false; }
      if (!known) {
        // stale / unknown vu- galaxy: never crash, never silently rebuild Sol inside it
        out.fallback = true;
        if (ref && ref.seed != null) { out.system = stub(ref, sysName); out.reason = 'unknown-galaxy-seed'; return out; }
        out.ok = false; out.reason = 'unknown-galaxy'; out.gal = 'milkyway'; out.sysName = 'Sol'; out.system = null;
        return out;
      }
      out.system = stub(ref, sysName); out.fallback = true; out.reason = 'unknown-system';
      return out;
    }

    // other canonical visitable galaxies (Lumenreach / Veyra, ...)
    let s = null;
    try {
      if (typeof deps.getGalaxySystems === 'function') {
        const g = deps.getGalaxySystems(gal, out.galaxyName);
        s = ((g && g.systems) || []).find((x) => x && x.name === sysName) || null;
      }
    } catch (e) { s = null; }
    out.system = s || stub(ref, sysName);
    if (!s) out.fallback = true;
    return out;
  }

  function stub(ref, name) {
    return { name, seed: ref ? ref.seed : undefined, starType: ref ? ref.starType : undefined, bodies: [] };
  }

  R.resetAll = resetAll;
  R.resolveMarkerTarget = resolveMarkerTarget;
  R.galaxyLabel = galaxyLabel;
  R.begin = begin;
  R.isCurrent = isCurrent;

  if (root) root.DMTravelReset = R;
  if (typeof module !== 'undefined' && module.exports) module.exports = R;
})(typeof window !== 'undefined' ? window : globalThis);
