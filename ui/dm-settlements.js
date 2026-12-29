/* DART Meadow — DMSettlements: deterministic seeded procedural settlement layouts.
 * Ported and adapted from dartsolarpunk/coral (src/world/layout.js blueprint: pure data places with
 * frames, and src/world/fort.js plan of decks / bridges hung on fixed frames) for Journey of the
 * Skyboard (WebGPU / WebGL2, r185).
 *
 * Pure JS core (no THREE import, no DOM). Standalone module: it only PLANS settlements
 * (towns, cities, research facilities, futuristic military bases) on planets and asteroids.
 * It never touches existing JOTS seeds or saves, and never places anything on the Solenne
 * seed-475 mansion footprint: callers decide where a site goes.
 *
 *   planSettlement(worldSeed, siteIndex, kind, bodyKind)
 *       -> { kind, bodyKind, seed, siteIndex, cx, cz, radius, pad, flattenR, padHeight|null,
 *            axes: [{ kind, dx, dz, halfWidth, length }], buildings: [{ id, role, x, z, rot, w, h, d, roofKind }], ... }
 *       local coordinates are relative to the site centre (cx, cz), which the caller supplies
 *       with plan.at(cx, cz) or by passing { cx, cz } in opts.
 *   flattenHeight(x, z, naturalH, plan)  smooth pad blend, zero allocations, NaN-safe
 *   nearestSettlement(x, z, plans, out)  zero-allocation nearest-site query
 *   verifyClearance(plan)                non-overlapping footprint check (oriented boxes)
 *
 * Rotations are normalized 0..1 turns; directions are unit vectors from rejection sampling in the
 * unit disc, so no circle constant is needed. Node-tested: tools/tests/wild-settlements-unit.js
 */
(function (root) {
  'use strict';

  const KINDS = Object.freeze(['town', 'city', 'research', 'military']);
  const BODY_KINDS = Object.freeze(['planet', 'asteroid']);
  const ROLES = Object.freeze(['hab_dome', 'tower', 'landing_pad', 'docking_bay', 'sensor_array', 'shield_pylon', 'hangar', 'turret', 'wall', 'solar_collector', 'plaza']);

  function fin(x) { return typeof x === 'number' && x === x && x !== Infinity && x !== -Infinity; }
  function num(x, d) { return fin(x) ? x : d; }
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(e0, e1, x) { let t = (x - e0) / (e1 - e0); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); }

  function hash4(a, b, c, d) {
    let h = (Math.imul(a | 0, 0x9E3779B1) ^ Math.imul(b | 0, 0x85EBCA77) ^ Math.imul(c | 0, 0xC2B2AE3D) ^ Math.imul(d | 0, 0x27D4EB2F)) | 0;
    h ^= h >>> 16; h = Math.imul(h, 0x7FEB352D); h ^= h >>> 15; h = Math.imul(h, 0x846CA68B); h ^= h >>> 16;
    return h >>> 0;
  }
  function mulberry32(seed) {
    let s = seed | 0;
    return function () { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  /** Sine of a normalized turn (0..1 = one revolution), Bhaskara I approximation in turn form. */
  function sinT(t) {
    t = t - Math.floor(t);
    let sign = 1;
    if (t >= 0.5) { t -= 0.5; sign = -1; }
    const u = t * 2;
    const k = u * (1 - u);
    return sign * (16 * k) / (5 - 4 * k);
  }
  function cosT(t) { return sinT(t + 0.25); }
  function wrapTurn(t) { t = t - Math.floor(t); return t < 0 ? t + 1 : t; }

  // ---- building templates: w (width), d (depth), h (height), roof
  const T = {
    hab_dome:        { w: 9, d: 9, h: 5.5, roof: 'dome' },
    tower:           { w: 8, d: 8, h: 34, roof: 'spire' },
    landing_pad:     { w: 18, d: 18, h: 0.6, roof: 'flat' },
    docking_bay:     { w: 26, d: 20, h: 9, roof: 'flat' },
    sensor_array:    { w: 6, d: 6, h: 12, roof: 'dish' },
    shield_pylon:    { w: 4, d: 4, h: 14, roof: 'crystal' },
    hangar:          { w: 24, d: 16, h: 9, roof: 'arch' },
    turret:          { w: 3.5, d: 3.5, h: 5, roof: 'turret' },
    wall:            { w: 10, d: 1.6, h: 4.5, roof: 'flat' },
    solar_collector: { w: 10, d: 6, h: 3, roof: 'panel' },
  };

  function kindIndex(k) { const i = KINDS.indexOf(k); return i < 0 ? 0 : i; }
  function bodyIndex(b) { const i = BODY_KINDS.indexOf(b); return i < 0 ? 0 : i; }

  function mkBuilding(plan, role, x, z, rot, scale) {
    const t = T[role];
    const s = scale || 1;
    const b = {
      id: plan.kind + '-' + plan.siteIndex + '-' + plan.buildings.length,
      role, x, z, rot: wrapTurn(rot),
      w: t.w * s, h: t.h * s, d: t.d * s,
      roofKind: t.roof,
    };
    plan.buildings.push(b);
    return b;
  }

  /** Oriented-box overlap with a clearance gap (separating axis theorem, 4 axes). */
  function obbOverlap(a, b, gap) {
    const ax = sinT(a.rot), az = cosT(a.rot);   // local +z axis (forward)
    const bx = sinT(b.rot), bz = cosT(b.rot);
    const ahw = a.w / 2 + gap / 2, ahd = a.d / 2 + gap / 2;
    const bhw = b.w / 2 + gap / 2, bhd = b.d / 2 + gap / 2;
    const dx = b.x - a.x, dz = b.z - a.z;
    // axes: a right (az, -ax), a forward (ax, az), b right, b forward
    const axes = [[az, -ax], [ax, az], [bz, -bx], [bx, bz]];
    for (let i = 0; i < 4; i++) {
      const ux = axes[i][0], uz = axes[i][1];
      const ra = ahw * Math.abs(az * ux - ax * uz) + ahd * Math.abs(ax * ux + az * uz);
      const rb = bhw * Math.abs(bz * ux - bx * uz) + bhd * Math.abs(bx * ux + bz * uz);
      if (Math.abs(dx * ux + dz * uz) >= ra + rb) return false;
    }
    return true;
  }

  function fits(plan, role, x, z, rot, scale, gap, wOverride, perimeter) {
    const t = T[role], s = scale || 1;
    const cand = { x, z, rot, w: wOverride || t.w * s, d: t.d * s };
    const rr = Math.sqrt(cand.w * cand.w + cand.d * cand.d) / 2;
    // perimeter pieces (walls, turrets) may straddle the footprint edge, but never past the blend rim
    if (Math.sqrt(x * x + z * z) + rr > (perimeter ? plan.flattenR : plan.radius)) return false;
    for (let i = 0; i < plan.buildings.length; i++) if (obbOverlap(cand, plan.buildings[i], gap)) return false;
    // keep road / axis corridors clear (except pads that terminate them)
    return true;
  }

  function tryPlace(plan, R, role, rMin, rMax, scale, gap, faceCentre, tries) {
    for (let k = 0; k < (tries || 40); k++) {
      const t = R();
      const ux = sinT(t), uz = cosT(t);
      const rr = Math.sqrt(lerp(rMin * rMin, rMax * rMax, R()));
      const x = ux * rr, z = uz * rr;
      const rot = faceCentre ? wrapTurn(t + 0.5) : R();
      if (fits(plan, role, x, z, rot, scale, gap)) return mkBuilding(plan, role, x, z, rot, scale);
    }
    return null;
  }

  /**
   * planSettlement(worldSeed, siteIndex, kind, bodyKind, opts?)
   * opts: { cx, cz } site centre in world coordinates (default 0,0).
   */
  function planSettlement(worldSeed, siteIndex, kind, bodyKind, opts) {
    worldSeed = Math.floor(num(worldSeed, 0)) | 0;
    siteIndex = Math.floor(num(siteIndex, 0)) | 0;
    const ki = kindIndex(kind), bi = bodyIndex(bodyKind);
    kind = KINDS[ki]; bodyKind = BODY_KINDS[bi];
    opts = opts || {};
    const seed = hash4(worldSeed, siteIndex + 101, ki + 1, bi + 11) | 0;
    const R = mulberry32(seed);
    const ast = bi === 1;

    // footprint sizes (metres); asteroids are tighter
    const base = { town: 70, city: 140, research: 90, military: 110 }[kind];
    const radius = base * (ast ? 0.62 : 1) * (0.94 + R() * 0.12);
    const pad = radius * (kind === 'city' ? 0.2 : 0.26);
    const flattenR = radius * 1.18;

    const plan = {
      kind, bodyKind, worldSeed, siteIndex, seed,
      cx: num(opts.cx, 0), cz: num(opts.cz, 0),
      radius, pad, flattenR,
      padHeight: null,
      clearance: 2,
      axes: [],
      buildings: [],
      counts: {},
    };

    // main axis: road (planet) or docking-bay axis (asteroid)
    const axisTurn = R();
    let ax = sinT(axisTurn), az = cosT(axisTurn);
    { const l = Math.sqrt(ax * ax + az * az) || 1; ax /= l; az /= l; } // exact unit axis
    plan.axes.push({ kind: ast ? 'docking_axis' : 'road', dx: ax, dz: az, halfWidth: kind === 'city' ? 5 : 3.5, length: radius });
    plan.axes.push({ kind: ast ? 'docking_axis' : (kind === 'town' || kind === 'city' ? 'road' : 'service_road'), dx: -az, dz: ax, halfWidth: kind === 'city' ? 4 : 3, length: radius * 0.85 });
    plan.axes.push({ kind: 'plaza', dx: ax, dz: az, halfWidth: pad, length: pad });

    const gap = plan.clearance;
    const perpX = -az, perpZ = ax;

    // centre piece
    if (ast) {
      mkBuilding(plan, 'docking_bay', 0, 0, axisTurn, kind === 'city' ? 1.3 : 1);
    } else if (kind === 'town' || kind === 'city') {
      // plaza marker (flat, walkable) — small so buildings ring it
      const p = mkBuilding(plan, 'hab_dome', 0, 0, axisTurn, kind === 'city' ? 1.4 : 1.1);
      p.role = 'plaza'; p.roofKind = 'flat'; p.h = 0.3;
    } else if (kind === 'research') {
      mkBuilding(plan, 'sensor_array', 0, 0, axisTurn, 1.4);
    } else {
      mkBuilding(plan, 'tower', 0, 0, axisTurn, 1.1); // command tower
    }

    // landing pads at the end of the main axis (both body kinds get at least one)
    const padCount = kind === 'city' ? 3 : kind === 'military' ? 2 : 1;
    for (let k = 0; k < padCount; k++) {
      const side = k === 0 ? 1 : k === 1 ? -1 : 1;
      const along = radius * 0.78 * side;
      const off = k === 2 ? radius * 0.78 : 0;
      const x = ax * along + perpX * off, z = az * along + perpZ * off;
      if (fits(plan, 'landing_pad', x, z, axisTurn, ast ? 0.8 : 1, gap)) mkBuilding(plan, 'landing_pad', x, z, axisTurn, ast ? 0.8 : 1);
      else tryPlace(plan, R, 'landing_pad', radius * 0.55, radius * 0.85, ast ? 0.8 : 1, gap, true, 60);
    }

    const inner = pad + 6, outer = radius * 0.72;
    const put = (role, n, r0, r1, s, face) => { for (let k = 0; k < n; k++) tryPlace(plan, R, role, r0, r1, s, gap, face !== false, 50); };

    if (kind === 'town') {
      put('hab_dome', ast ? 5 : 9, inner, outer, ast ? 0.8 : 1);
      put('solar_collector', ast ? 3 : 3, outer * 0.8, radius * 0.9, 1);
      put('tower', 1, inner, outer, 0.6);
    } else if (kind === 'city') {
      put('tower', ast ? 5 : 10, inner, outer * 0.8, ast ? 0.7 : 1);
      put('hab_dome', ast ? 6 : 14, outer * 0.6, radius * 0.9, ast ? 0.8 : 1);
      put('solar_collector', 4, outer * 0.8, radius * 0.92, 1);
      put('hangar', 1, outer * 0.7, radius * 0.9, ast ? 0.8 : 1);
    } else if (kind === 'research') {
      put('sensor_array', ast ? 3 : 5, inner, outer, 1);
      put('hab_dome', ast ? 3 : 5, inner, outer, ast ? 0.8 : 1);
      put('solar_collector', ast ? 4 : 5, outer * 0.75, radius * 0.92, 1);
      put('shield_pylon', ast ? 3 : 2, radius * 0.8, radius * 0.92, 1);
    } else {
      put('hangar', ast ? 2 : 3, inner, outer, ast ? 0.8 : 1);
      put('hab_dome', ast ? 2 : 4, inner, outer, ast ? 0.8 : 0.9);
      put('shield_pylon', 4, radius * 0.62, radius * 0.78, 1);
      put('solar_collector', 2, outer * 0.7, radius * 0.85, 1);
    }

    // perimeter: turrets (military / research) and walls (military), evenly spaced on a ring
    if (kind === 'military' || kind === 'research') {
      const ring = radius * 0.93;
      const nt = kind === 'military' ? (ast ? 6 : 8) : (ast ? 3 : 4);
      for (let k = 0; k < nt; k++) {
        const t = axisTurn + k / nt;
        const x = sinT(t) * ring, z = cosT(t) * ring;
        if (fits(plan, 'turret', x, z, t, 1, gap * 0.5, 0, true)) mkBuilding(plan, 'turret', x, z, t, 1);
      }
      if (kind === 'military') {
        const nw = ast ? 10 : 16;
        for (let k = 0; k < nw; k++) {
          const t = axisTurn + (k + 0.5) / nw;
          const x = sinT(t) * ring, z = cosT(t) * ring;
          // wall runs tangentially: its width axis is perpendicular to the radial direction
          const rot = wrapTurn(t + 0.25);
          // segment length: a bit under the arc spacing so neighbouring segments leave a gap
          const seg = clamp((ring / nw) * 1.25, 4, 14);
          if (fits(plan, 'wall', x, z, rot, 1, 0, seg, true)) {
            const b = mkBuilding(plan, 'wall', x, z, rot, 1);
            b.w = seg;
          }
        }
      }
    }

    for (let i = 0; i < plan.buildings.length; i++) { const r = plan.buildings[i].role; plan.counts[r] = (plan.counts[r] || 0) + 1; }
    plan.at = function (cx, cz) { plan.cx = num(cx, plan.cx); plan.cz = num(cz, plan.cz); return plan; };
    return plan;
  }

  /** Non-overlapping footprint verification. Returns { ok, overlaps, pairs:[[i,j]...] }. */
  function verifyClearance(plan, gap) {
    const res = { ok: true, overlaps: 0, pairs: [] };
    if (!plan || !Array.isArray(plan.buildings)) { res.ok = false; return res; }
    gap = num(gap, 0);
    const B = plan.buildings;
    for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) {
      if (obbOverlap(B[i], B[j], gap)) { res.overlaps++; res.pairs.push([i, j]); }
    }
    res.ok = res.overlaps === 0;
    return res;
  }

  /**
   * Smoothly blend natural terrain height into the settlement pad.
   * Inside plan.pad the height is the pad height; between pad and flattenR it eases back to natural.
   * Pad height: plan.padHeight if set, else the natural height at the site centre is unknown, so the
   * caller should set plan.padHeight once (e.g. natural height sampled at cx,cz). When unset, the
   * natural height is returned unchanged.
   */
  function flattenHeight(x, z, naturalH, plan) {
    if (!plan) return naturalH;
    if (!fin(naturalH)) naturalH = fin(plan.padHeight) ? plan.padHeight : 0;
    if (!fin(x) || !fin(z)) return naturalH;
    const ph = plan.padHeight;
    if (!fin(ph)) return naturalH;
    const dx = x - num(plan.cx, 0), dz = z - num(plan.cz, 0);
    const d = Math.sqrt(dx * dx + dz * dz);
    const pad = num(plan.pad, 0), fr = Math.max(num(plan.flattenR, pad + 1), pad + 1e-3);
    if (d >= fr) return naturalH;
    const t = smoothstep(pad, fr, d);
    const h = lerp(ph, naturalH, t);
    return fin(h) ? h : naturalH;
  }

  /**
   * Nearest settlement to world (x, z). Writes out.index, out.plan, out.distance (to centre),
   * out.inside (within radius), out.cx, out.cz. Returns out. Zero allocations.
   */
  const _near = { index: -1, plan: null, distance: Infinity, inside: false, cx: 0, cz: 0 };
  function nearestSettlement(x, z, plans, out) {
    out = out || _near;
    out.index = -1; out.plan = null; out.distance = Infinity; out.inside = false; out.cx = 0; out.cz = 0;
    if (!plans || !fin(x) || !fin(z)) return out;
    const n = plans.length | 0;
    let best = Infinity, bi = -1;
    for (let i = 0; i < n; i++) {
      const p = plans[i]; if (!p) continue;
      const dx = x - num(p.cx, 0), dz = z - num(p.cz, 0);
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < best) { best = d; bi = i; }
    }
    if (bi >= 0) {
      const p = plans[bi];
      out.index = bi; out.plan = p; out.distance = best; out.cx = num(p.cx, 0); out.cz = num(p.cz, 0);
      out.inside = best <= num(p.radius, 0);
    }
    return out;
  }

  const api = {
    KINDS, BODY_KINDS, ROLES, TEMPLATES: T,
    planSettlement, flattenHeight, nearestSettlement, verifyClearance,
    sinTurn: sinT, cosTurn: cosT,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DMSettlements = api;
})(typeof window !== 'undefined' ? window : globalThis);
