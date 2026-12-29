/* DART Meadow — DMCelestials: real-time orbital ephemeris and the planet-surface celestial projector (JOTS Cosmos, Slice 2).
 *
 * Ported from Radical Deepscale Visible Universe Engine (templates/engine/visible-universe/ephemeris.js:
 *   computeStarSystemEphemeris circular-inclined orbits, computePlanetSurfaceSky local horizon frame, moon and sibling-planet
 *   phase = 0.5 * (1 + dot(bodyToStar, bodyToViewer))).  Lunar disc / star occlusion follow dartsolarpunk/coral src/world/sky.js (moon()).
 * Circumference metrics follow Justin Craig Venable's Radical Circumference (ArcEdge): a full turn is FULL_TURN, never pi.
 *
 * Pure: no DOM, no Three.js requirement.  Classic script (window.DMCelestials) + module.exports for node.
 * Everything the hot update() writes lives in buffers allocated once by create().  update() allocates nothing.
 *
 *   const C = DMCelestials.create({ seed, tier })
 *   C.update(inp)   inp (caller-owned, reused):
 *     timeDays        game days (DMTime.days())
 *     lat, lon        observer degrees
 *     sunX,sunY,sunZ  key-star direction in the local drawn sky (DMStars.keyDir, else sky.sunDir)
 *     tier            'low' | 'medium' | 'high' | 'ultra'
 *     live            true when bodies[] holds the active system's flight bodies
 *     bodies          array of { px,py,pz, radius, color, kind, rings, parent }  positions in open space
 *     nBodies
 *     vx,vy,vz        viewer open-space position
 *     qx,qy,qz,qw     space -> local drawn frame rotation (the rotation DMStars uses)
 *     hx,hy,hz        host-star open-space position
 *     hostIndex       index in bodies[] of the world we stand on (-1 none)
 *     seed            system / world seed
 *   Read-only, preallocated:
 *     count, dir[i*3], col[i*3], angR[i], phase[i] (0 new .. 1 full), litDir[i*3], kind[i] ('moon'|'planet'|'ringed'), vis[i]
 *     galaxies[], nebulae[]   seeded backdrop descriptors (direction, colour, size, kind), stable for a seed
 */
(function (root) {
  'use strict';
  // Ported from Radical Deepscale Visible Universe Engine (prng.js radicalCircumference; ephemeris.js FULL_TURN).
  const FULL_TURN = 6.283185307179586;
  const DEG = FULL_TURN / 360;
  const MAX_BODIES = 6;
  const LOW_BODIES = 3;
  const MAX_GAL = 4;
  const MAX_NEB = 4;
  const ANG_MIN = 0.0035, ANG_MAX = 0.075;

  function radicalCircumference(diameter) { return Math.sqrt(Math.pow(diameter * 3, 2)); }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function wrapAngle(a) { const r = a % FULL_TURN; return r < 0 ? r + FULL_TURN : r; }
  function hashStr(s) {
    s = String(s == null ? '' : s);
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function smoothstep(e0, e1, x) {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function create(o) {
    o = o || {};
    const C = {
      MAX_BODIES, LOW_BODIES,
      count: 0,
      slotCap: MAX_BODIES,
      dir: new Float32Array(MAX_BODIES * 3),
      col: new Float32Array(MAX_BODIES * 3),
      angR: new Float32Array(MAX_BODIES),
      phase: new Float32Array(MAX_BODIES),
      litDir: new Float32Array(MAX_BODIES * 3),
      vis: new Float32Array(MAX_BODIES),
      kind: new Array(MAX_BODIES),
      galaxies: [],
      nebulae: [],
      seed: 0,
      backdropSeed: -1,
    };
    for (let i = 0; i < MAX_BODIES; i++) C.kind[i] = 'planet';
    // seeded fallback orbits, allocated once
    const FB = [];
    for (let i = 0; i < MAX_BODIES; i++) FB.push({ a: 1, period: 30, phase0: 0, inc: 0, radius: 1000, cr: 0.7, cg: 0.7, cb: 0.75, kind: 'planet', moon: false });
    let fbN = 0, fbSeed = -1;

    const gal = [], neb = [];
    for (let i = 0; i < MAX_GAL; i++) gal.push({ dx: 0, dy: 1, dz: 0, ax: 1, ay: 0, az: 0, size: 0.08, kind: 'spiral', r: 1, g: 1, b: 1, bright: 1 });
    for (let i = 0; i < MAX_NEB; i++) neb.push({ dx: 0, dy: 1, dz: 0, size: 0.3, r: 0.4, g: 0.5, b: 1, wr: 1, wg: 0.6, wb: 0.4, bright: 1 });
    C.galaxies = gal; C.nebulae = neb;

    function seedBackdrop(seed) {
      seed = seed >>> 0;
      if (seed === C.backdropSeed) return;
      C.backdropSeed = seed;
      const rng = mulberry32(seed ^ 0x9e3779b9);
      for (let i = 0; i < MAX_GAL; i++) {
        const z = rng() * 1.7 - 0.55, a = rng() * FULL_TURN, s = Math.sqrt(Math.max(0, 1 - z * z));
        const G = gal[i];
        G.dx = s * Math.cos(a); G.dy = z; G.dz = s * Math.sin(a);
        const glen = Math.hypot(G.dx, G.dy, G.dz) || 1;
        G.dx /= glen; G.dy /= glen; G.dz /= glen;
        const pa = rng() * FULL_TURN;
        // an in-sky axis perpendicular-ish to the direction
        let ax = Math.cos(pa), ay = (rng() - 0.5) * 0.6, az = Math.sin(pa);
        const d = ax * G.dx + ay * G.dy + az * G.dz;
        ax -= G.dx * d; ay -= G.dy * d; az -= G.dz * d;
        const L = Math.hypot(ax, ay, az) || 1;
        G.ax = ax / L; G.ay = ay / L; G.az = az / L;
        G.kind = rng() < 0.62 ? 'spiral' : 'elliptical';
        G.size = (G.kind === 'spiral' ? 0.055 : 0.038) * (0.75 + rng() * 0.7);
        const warm = rng();
        G.r = 0.72 + warm * 0.28; G.g = 0.78 + warm * 0.12; G.b = 1.0 - warm * 0.25;
        G.bright = (i === 0 ? 1 : 0.45 + rng() * 0.4);
      }
      for (let i = 0; i < MAX_NEB; i++) {
        const z = rng() * 1.5 - 0.35, a = rng() * FULL_TURN, s = Math.sqrt(Math.max(0, 1 - z * z));
        const N = neb[i];
        N.dx = s * Math.cos(a); N.dy = Math.max(0.05, z); N.dz = s * Math.sin(a);
        const L = Math.hypot(N.dx, N.dy, N.dz) || 1;
        N.dx /= L; N.dy /= L; N.dz /= L;
        N.size = 0.22 + rng() * 0.28;
        // blue / violet body with warm dust filaments
        const vio = rng();
        N.r = 0.28 + vio * 0.35; N.g = 0.32 + (1 - vio) * 0.25; N.b = 0.85 + vio * 0.15;
        N.wr = 1.0; N.wg = 0.55 + rng() * 0.2; N.wb = 0.32 + rng() * 0.15;
        N.bright = 0.55 + rng() * 0.45;
      }
    }

    function seedFallback(seed) {
      seed = seed >>> 0;
      if (seed === fbSeed) return;
      fbSeed = seed;
      const rng = mulberry32(seed ^ 0x85ebca6b);
      const moons = 1 + (rng() < 0.55 ? 1 : 0);
      const sibs = 2 + (rng() < 0.5 ? 1 : 0);
      fbN = Math.min(MAX_BODIES, moons + sibs);
      for (let i = 0; i < fbN; i++) {
        const F = FB[i];
        F.moon = i < moons;
        F.phase0 = rng() * FULL_TURN;
        F.inc = (rng() - 0.5) * 0.35;
        if (F.moon) {
          F.period = 6 + rng() * 22;
          F.a = 40 + rng() * 50;
          F.radius = 0.22 + rng() * 0.18; // fraction of distance, turned into angular radius later
          F.cr = 0.78 + rng() * 0.15; F.cg = 0.76 + rng() * 0.12; F.cb = 0.72 + rng() * 0.12;
          F.kind = 'moon';
        } else {
          F.period = 180 + rng() * 900;
          F.a = 0.6 + rng() * 4;
          F.radius = 0.004 + rng() * 0.01;
          const t = rng();
          F.cr = 0.55 + t * 0.4; F.cg = 0.5 + rng() * 0.3; F.cb = 0.45 + (1 - t) * 0.45;
          F.kind = rng() < 0.28 ? 'ringed' : 'planet';
        }
      }
    }

    function put(i, dx, dy, dz, cr, cg, cb, ang, phase, lx, ly, lz, kind, vis) {
      const i3 = i * 3;
      const L = Math.hypot(dx, dy, dz) || 1;
      C.dir[i3] = dx / L; C.dir[i3 + 1] = dy / L; C.dir[i3 + 2] = dz / L;
      C.col[i3] = cr; C.col[i3 + 1] = cg; C.col[i3 + 2] = cb;
      C.angR[i] = clamp(ang, ANG_MIN, ANG_MAX);
      C.phase[i] = clamp(phase, 0, 1);
      const LL = Math.hypot(lx, ly, lz) || 1;
      C.litDir[i3] = lx / LL; C.litDir[i3 + 1] = ly / LL; C.litDir[i3 + 2] = lz / LL;
      C.kind[i] = kind;
      C.vis[i] = vis;
    }

    function horizon(dy, ang) {
      // visible while the disc clears the horizon; fades across it
      return smoothstep(-ang - 0.02, 0.03, dy);
    }

    function rotQ(qx, qy, qz, qw, x, y, z, out) {
      const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
      out[0] = x + qw * tx + (qy * tz - qz * ty);
      out[1] = y + qw * ty + (qz * tx - qx * tz);
      out[2] = z + qw * tz + (qx * ty - qy * tx);
    }
    const _rv = [0, 0, 0];

    function colorOf(b, out) {
      let c = b && (b.color != null ? b.color : b.col);
      if (c && typeof c === 'object') { out[0] = c.r; out[1] = c.g; out[2] = c.b; return; }
      if (typeof c === 'number') { out[0] = ((c >> 16) & 255) / 255; out[1] = ((c >> 8) & 255) / 255; out[2] = (c & 255) / 255; return; }
      out[0] = 0.75; out[1] = 0.74; out[2] = 0.72;
    }
    const _col = [0, 0, 0];

    function update(inp) {
      inp = inp || EMPTY;
      const tier = inp.tier || 'medium';
      const cap = tier === 'low' ? LOW_BODIES : MAX_BODIES;
      C.slotCap = cap;
      const seed = (inp.seed == null ? 1 : inp.seed) >>> 0;
      C.seed = seed;
      seedBackdrop(seed);

      const sx = inp.sunX == null ? 0.3 : inp.sunX;
      const sy = inp.sunY == null ? 0.8 : inp.sunY;
      const sz = inp.sunZ == null ? 0.2 : inp.sunZ;

      let n = 0;
      if (inp.live && inp.bodies && inp.nBodies > 0 && inp.hasQ) {
        const bodies = inp.bodies, nb = inp.nBodies | 0;
        const vx = inp.vx || 0, vy = inp.vy || 0, vz = inp.vz || 0;
        const hx = inp.hx || 0, hy = inp.hy || 0, hz = inp.hz || 0;
        const host = inp.hostIndex == null ? -1 : inp.hostIndex;
        // pass 0: moons of the host, pass 1: sibling planets (skip stars, asteroids, the host, moons of others)
        for (let pass = 0; pass < 2 && n < cap; pass++) {
          for (let i = 0; i < nb && n < cap; i++) {
            const b = bodies[i];
            if (!b || i === host) continue;
            if (b.star || b.skip) continue;
            const isMoon = !!b.moon;
            if (pass === 0) { if (!isMoon || host < 0 || b.parent !== host) continue; }   // unknown host: do not accept every moon
            else { if (isMoon) continue; }
            const dx = b.px - vx, dy = b.py - vy, dz = b.pz - vz;
            const dist = Math.hypot(dx, dy, dz);
            if (!(dist > 1e-6)) continue;
            rotQ(inp.qx, inp.qy, inp.qz, inp.qw, dx / dist, dy / dist, dz / dist, _rv);
            // body -> star, body -> viewer, in open space, then into the drawn frame
            let bx = hx - b.px, by = hy - b.py, bz = hz - b.pz;
            const bl = Math.hypot(bx, by, bz) || 1; bx /= bl; by /= bl; bz /= bl;
            let ox = vx - b.px, oy = vy - b.py, oz = vz - b.pz;
            const ol = Math.hypot(ox, oy, oz) || 1; ox /= ol; oy /= ol; oz /= ol;
            const phase = 0.5 * (1 + clamp(bx * ox + by * oy + bz * oz, -1, 1));
            rotQ(inp.qx, inp.qy, inp.qz, inp.qw, bx, by, bz, _lit);
            const rad = b.radius > 0 ? b.radius : 1;
            const ang = Math.asin(clamp(rad / dist, 0, 0.999));
            colorOf(b, _col);
            const kind = isMoon ? 'moon' : (b.rings ? 'ringed' : 'planet');
            const vis = horizon(_rv[1], ang);
            put(n, _rv[0], _rv[1], _rv[2], _col[0], _col[1], _col[2], ang, phase, _lit[0], _lit[1], _lit[2], kind, vis);
            n++;
          }
        }
      } else {
        seedFallback(seed);
        const days = inp.timeDays || 0;
        const lat = (inp.lat || 0) * DEG, lon = (inp.lon || 0) * DEG;
        // sidereal spin: one turn per game day plus the year, so the sky wheels like the star sphere
        const spin = wrapAngle(days * FULL_TURN + lon);
        const cl = Math.cos(lat), sl = Math.sin(lat);
        for (let i = 0; i < fbN && n < cap; i++) {
          const F = FB[i];
          const ang = wrapAngle(F.phase0 + (days / F.period) * FULL_TURN);
          // ecliptic position relative to the observer's world (fallback: observer at origin of its orbit)
          let ex = Math.cos(ang) * F.a, ey = Math.sin(ang) * F.a * Math.sin(F.inc), ez = Math.sin(ang) * F.a * Math.cos(F.inc);
          if (!F.moon) {
            // sibling seen from a world on a 1 AU orbit: subtract the observer's heliocentric place
            const oa = wrapAngle(days / 365.25 * FULL_TURN + (seed % 628) * 0.01);
            ex -= Math.cos(oa); ez -= Math.sin(oa);
          }
          const dist = Math.hypot(ex, ey, ez) || 1;
          // inertial -> local horizon: rotate by sidereal angle about the pole, then tilt by latitude
          const cs = Math.cos(spin), ss = Math.sin(spin);
          const rx = ex * cs + ez * ss, rz = -ex * ss + ez * cs, ry = ey;
          // +X east, +Y up, +Z south
          const lx = rx;
          const ly = ry * cl + rz * sl;
          const lz = -ry * sl + rz * cl;
          // phase from geometry: body->star vs body->viewer.
          // moon: star is the host's star, roughly opposite the moon's position from the host? Use sun direction in local frame.
          // bodyToViewer local = -dir. bodyToStar: for a moon, toward the star ~ local sun direction if the moon is near the world.
          const inv = 1 / dist;
          const dirx = lx * inv, diry = ly * inv, dirz = lz * inv;
          // bodyToViewer = -dir; bodyToStar approximated by the key-star direction for moons (same illumination as the ground's sun, offset by the moon's own place)
          let phase;
          if (F.moon) {
            // elongation: angle between moon and sun as seen from the world; full when opposite the sun
            const elong = clamp(-(dirx * sx + diry * sy + dirz * sz), -1, 1); // +1 when moon is opposite the sun
            phase = 0.5 * (1 + elong);
          } else {
            // sibling: lit by the star at the origin. body position relative to star is (ex,ey,ez)+observer... use vector from body to star = -heliocentric.
            const hx = -ex, hy = -ey, hz = -ez; // not exact after observer subtraction; recompute
            phase = 0.5; // replaced below
          }
          let ph = phase;
          if (!F.moon) {
            const oa = wrapAngle(days / 365.25 * FULL_TURN + (seed % 628) * 0.01);
            const px = Math.cos(ang) * F.a, py = Math.sin(ang) * F.a * Math.sin(F.inc), pz = Math.sin(ang) * F.a * Math.cos(F.inc);
            const ox = Math.cos(oa), oz = Math.sin(oa);
            // body -> star
            let bsx = -px, bsy = -py, bsz = -pz; const bsl = Math.hypot(bsx, bsy, bsz) || 1; bsx /= bsl; bsy /= bsl; bsz /= bsl;
            // body -> viewer (observer)
            let bvx = ox - px, bvy = -py, bvz = oz - pz; const bvl = Math.hypot(bvx, bvy, bvz) || 1; bvx /= bvl; bvy /= bvl; bvz /= bvl;
            ph = 0.5 * (1 + clamp(bsx * bvx + bsy * bvy + bsz * bvz, -1, 1));
          }
          const angR = F.moon ? clamp(F.radius * 0.08, 0.012, 0.045) : clamp(F.radius * 1.6, 0.004, 0.02);
          const vis = horizon(diry, angR);
          put(n, dirx, diry, dirz, F.cr, F.cg, F.cb, angR, ph, sx, sy, sz, F.kind, vis);
          n++;
        }
      }
      for (let i = n; i < MAX_BODIES; i++) { C.vis[i] = 0; C.angR[i] = 0; }
      C.count = n;
      return C;
    }
    const _lit = [0, 1, 0];
    C.update = update;
    C.seedBackdrop = seedBackdrop;
    seedBackdrop((o.seed == null ? 1 : o.seed) >>> 0);
    return C;
  }
  const EMPTY = {};

  const api = { create, MAX_BODIES, LOW_BODIES, FULL_TURN, radicalCircumference, hashStr };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.DMCelestials = api;
})(typeof window !== 'undefined' ? window : globalThis);
