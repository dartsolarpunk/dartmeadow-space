/* DART Meadow — DMWildAI: seeded NPC & alien creature community AI director.
 * Ported and adapted from dartsolarpunk/coral (src/wild/mind.js needs / memory / fear / troop calls,
 * src/wild/wild.js community troops, src/wild/ground.js react: flee distance grows with the
 * visitor's speed and shrinks when she sneaks) for Journey of the Skyboard (WebGPU / WebGL2, r185).
 *
 * Pure JS core (no THREE import, no DOM). Standalone module: a later wiring slice feeds it the
 * Articren position / speed and the day factor, and reads the struct-of-arrays back for drawing.
 *
 *   states      idle, graze, wander, curious, shy, flee, social, rest
 *   archetypes  quadruped, avian, aquatic, npc_settler, alien_scout
 *   shy         "She is shy. Walk up slowly": fear grows with how fast the Articren CLOSES IN
 *               (approach speed), not only with distance. A slow approach builds trust instead.
 *   social      herd / community cohesion toward the community centre + greeting neighbours
 *   rest        diurnal archetypes rest at night, nocturnal ones (alien_scout) rest by day
 *
 * Headings are unit vectors (hx, hz); spawn directions come from rejection sampling in the unit
 * disc, so no circle constant is needed. Fixed capacity, zero per-frame allocations in step().
 * Node-tested: tools/tests/wild-settlements-unit.js
 */
(function (root) {
  'use strict';

  const STATES = Object.freeze(['idle', 'graze', 'wander', 'curious', 'shy', 'flee', 'social', 'rest']);
  const S_IDLE = 0, S_GRAZE = 1, S_WANDER = 2, S_CURIOUS = 3, S_SHY = 4, S_FLEE = 5, S_SOCIAL = 6, S_REST = 7;
  const ARCHETYPES = Object.freeze(['quadruped', 'avian', 'aquatic', 'npc_settler', 'alien_scout']);

  // Per-archetype tuning. shy: base shyness 0..1. bold: nerve 0..1. notice: sight range (m).
  // personal: distance where a fast approach turns shy into flee. walk/run: m/s. herd: cohesion radius.
  // night: 1 = nocturnal (rests by day). trustRate: trust gained per second of slow approach.
  const ARCH = Object.freeze({
    quadruped:   { shy: 0.70, bold: 0.35, notice: 26, personal: 5.0, walk: 1.2, run: 7.0, herd: 18, sep: 1.6, night: 0, trustRate: 0.16, turn: 3.0, greet: 3.0 },
    avian:       { shy: 0.85, bold: 0.20, notice: 34, personal: 6.0, walk: 1.6, run: 9.0, herd: 22, sep: 1.8, night: 0, trustRate: 0.10, turn: 4.5, greet: 3.2 },
    aquatic:     { shy: 0.55, bold: 0.40, notice: 22, personal: 4.0, walk: 1.4, run: 6.0, herd: 16, sep: 1.5, night: 0, trustRate: 0.18, turn: 3.5, greet: 3.0 },
    npc_settler: { shy: 0.15, bold: 0.80, notice: 24, personal: 2.5, walk: 1.3, run: 4.5, herd: 26, sep: 1.2, night: 0, trustRate: 0.30, turn: 3.0, greet: 2.6 },
    alien_scout: { shy: 0.60, bold: 0.55, notice: 38, personal: 5.5, walk: 1.8, run: 8.0, herd: 30, sep: 2.2, night: 1, trustRate: 0.12, turn: 4.0, greet: 4.0 },
  });

  const SLOW_APPROACH = 1.2;   // m/s closing speed at or below which the Articren counts as "walking up slowly"
  const FAST_APPROACH = 4.0;   // m/s closing speed at or above which shyness is fully provoked
  const NOTICE_PAD = 6;        // shy creatures notice a running Articren this much farther
  const MAX_DT = 0.25;

  function fin(x) { return typeof x === 'number' && x === x && x !== Infinity && x !== -Infinity; }
  function num(x, d) { return fin(x) ? x : d; }
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function smoothstep(e0, e1, x) { let t = (x - e0) / (e1 - e0); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); }

  /** Deterministic 32-bit hash of up to four integers. */
  function hash4(a, b, c, d) {
    let h = (Math.imul(a | 0, 0x9E3779B1) ^ Math.imul(b | 0, 0x85EBCA77) ^ Math.imul(c | 0, 0xC2B2AE3D) ^ Math.imul(d | 0, 0x27D4EB2F)) | 0;
    h ^= h >>> 16; h = Math.imul(h, 0x7FEB352D); h ^= h >>> 15; h = Math.imul(h, 0x846CA68B); h ^= h >>> 16;
    return h >>> 0;
  }
  function mulberry32(seed) {
    let s = seed | 0;
    return function () { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  // Scratch pair for a random unit direction (module-level, spawn only).
  const _dir = new Float64Array(2);
  function randDir(R) {
    for (let k = 0; k < 16; k++) {
      const x = R() * 2 - 1, z = R() * 2 - 1, l2 = x * x + z * z;
      if (l2 > 1e-4 && l2 <= 1) { const l = Math.sqrt(l2); _dir[0] = x / l; _dir[1] = z / l; return; }
    }
    _dir[0] = 1; _dir[1] = 0;
  }

  function archetypeIndex(a) {
    if (typeof a === 'number' && fin(a)) { const i = a | 0; return i >= 0 && i < ARCHETYPES.length ? i : 0; }
    const i = ARCHETYPES.indexOf(a);
    return i < 0 ? 0 : i;
  }

  class WildAI {
    constructor(opts) {
      opts = opts || {};
      let cap = Math.floor(num(opts.capacity, 256));
      cap = clamp(cap, 1, 65536);
      let cc = Math.floor(num(opts.maxCommunities, 64));
      cc = clamp(cc, 1, 4096);
      this.capacity = cap;
      this.maxCommunities = cc;
      this.count = 0;
      this.communityCount = 0;
      this.time = 0;
      // struct-of-arrays, fixed capacity
      this.x = new Float32Array(cap); this.y = new Float32Array(cap); this.z = new Float32Array(cap);
      this.hx = new Float32Array(cap); this.hz = new Float32Array(cap);
      this.speed = new Float32Array(cap);
      this.trust = new Float32Array(cap); this.fear = new Float32Array(cap);
      this.state = new Uint8Array(cap);
      this.stateT = new Float32Array(cap);   // seconds in current state
      this.timer = new Float32Array(cap);    // seconds until the calm behaviour may change
      this.tx = new Float32Array(cap); this.tz = new Float32Array(cap); // wander / graze target
      this.arch = new Uint8Array(cap);
      this.comm = new Int16Array(cap);
      this.scale = new Float32Array(cap);
      this.shyK = new Float32Array(cap);     // per-individual shyness jitter
      this.greet = new Float32Array(cap);    // greeting pulse 0..1 (social)
      // communities
      this.cSeed = new Int32Array(cc); this.cArch = new Uint8Array(cc);
      this.cX = new Float32Array(cc); this.cZ = new Float32Array(cc);
      this.cStart = new Int32Array(cc); this.cCount = new Int32Array(cc);
      this.cAlarm = new Float32Array(cc);    // community alarm spread by calls (troop calls in mind.js)
      this.cAlarmX = new Float32Array(cc); this.cAlarmZ = new Float32Array(cc);
      this.cCx = new Float32Array(cc); this.cCz = new Float32Array(cc); // live centroid
      this.cRoam = new Float32Array(cc);
      // Articren tracking
      this._hasPrev = false; this._ppx = 0; this._ppy = 0; this._ppz = 0;
      this._closing = 0;
      this.stats = { steps: 0, shy: 0, flee: 0, social: 0, rest: 0, curious: 0 };
    }

    reset() {
      this.count = 0; this.communityCount = 0; this.time = 0; this._hasPrev = false;
      this.cAlarm.fill(0);
      const s = this.stats; s.steps = 0; s.shy = 0; s.flee = 0; s.social = 0; s.rest = 0; s.curious = 0;
      return this;
    }

    /** Deterministic community spawn. Returns the community index, or -1 when full / invalid. */
    spawnCommunity(seed, centerX, centerZ, count, archetype) {
      if (this.communityCount >= this.maxCommunities) return -1;
      const room = this.capacity - this.count;
      if (room <= 0) return -1;
      seed = Math.floor(num(seed, 1)) | 0;
      centerX = num(centerX, 0); centerZ = num(centerZ, 0);
      let n = Math.floor(num(count, 6));
      n = clamp(n, 1, room);
      const ai = archetypeIndex(archetype);
      const A = ARCH[ARCHETYPES[ai]];
      const ci = this.communityCount++;
      this.cSeed[ci] = seed; this.cArch[ci] = ai; this.cX[ci] = centerX; this.cZ[ci] = centerZ;
      this.cStart[ci] = this.count; this.cCount[ci] = n; this.cAlarm[ci] = 0;
      this.cCx[ci] = centerX; this.cCz[ci] = centerZ;
      const roam = (ai === 3 ? 22 : 14) + n * 1.2;
      this.cRoam[ci] = roam;
      const R = mulberry32(hash4(seed, ci + 1, ai + 7, n));
      for (let k = 0; k < n; k++) {
        const i = this.count++;
        randDir(R);
        const rr = Math.sqrt(R()) * roam * 0.6;
        this.x[i] = centerX + _dir[0] * rr; this.z[i] = centerZ + _dir[1] * rr;
        this.y[i] = ai === 1 ? 2 + R() * 6 : 0;
        randDir(R); this.hx[i] = _dir[0]; this.hz[i] = _dir[1];
        this.speed[i] = 0;
        this.trust[i] = 0.1 + R() * 0.1; this.fear[i] = 0;
        this.state[i] = R() < 0.5 ? S_IDLE : S_GRAZE;
        this.stateT[i] = 0; this.timer[i] = 1 + R() * 4;
        this.tx[i] = this.x[i]; this.tz[i] = this.z[i];
        this.arch[i] = ai; this.comm[i] = ci;
        this.scale[i] = 0.85 + R() * 0.3;
        this.shyK[i] = clamp01(A.shy + (R() - 0.5) * 0.2);
        this.greet[i] = 0;
      }
      return ci;
    }

    _setState(i, s) { if (this.state[i] !== s) { this.state[i] = s; this.stateT[i] = 0; } }

    /** Fixed-step friendly update. Zero allocations. */
    step(dt, playerX, playerY, playerZ, playerSpeed, dayFactor) {
      dt = num(dt, 0);
      if (dt <= 0) { this._sanitizePlayer(playerX, playerY, playerZ); return this; }
      if (dt > MAX_DT) dt = MAX_DT;
      const px = num(playerX, this._hasPrev ? this._ppx : 1e9);
      const py = num(playerY, this._hasPrev ? this._ppy : 0);
      const pz = num(playerZ, this._hasPrev ? this._ppz : 1e9);
      const psp = Math.max(0, num(playerSpeed, 0));
      const day = clamp01(num(dayFactor, 1));
      this.time += dt;

      // community centroids + alarm decay
      const nC = this.communityCount;
      for (let c = 0; c < nC; c++) {
        const s0 = this.cStart[c], n = this.cCount[c];
        let sx = 0, sz = 0;
        for (let k = 0; k < n; k++) { sx += this.x[s0 + k]; sz += this.z[s0 + k]; }
        if (n > 0) { this.cCx[c] = sx / n; this.cCz[c] = sz / n; }
        this.cAlarm[c] *= Math.exp(-dt / 3.5);
        if (this.cAlarm[c] < 0.01) this.cAlarm[c] = 0;
      }

      const st = this.stats; st.steps++;
      let nShy = 0, nFlee = 0, nSocial = 0, nRest = 0, nCurious = 0;

      for (let i = 0; i < this.count; i++) {
        const ai = this.arch[i], A = ARCH[ARCHETYPES[ai]], c = this.comm[i];
        const x = this.x[i], y = this.y[i], z = this.z[i];
        const dx = px - x, dy = py - y, dz = pz - z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);

        // closing speed of the Articren toward this creature: player speed scaled by how directly
        // the player moves toward it (from the change of distance since last step, blended with speed)
        let closing = 0;
        if (this._hasPrev) {
          const qx = this._ppx - x, qy = this._ppy - y, qz = this._ppz - z;
          const dPrev = Math.sqrt(qx * qx + qy * qy + qz * qz);
          const rate = (dPrev - d) / dt;           // > 0 when the gap shrinks
          closing = rate > 0 ? Math.min(rate, psp > 0 ? psp : rate) : 0;
          if (psp > 0 && rate > 0) closing = Math.min(psp, Math.max(rate, psp * 0.5));
        } else closing = 0;
        if (!fin(closing)) closing = 0;

        const shy = this.shyK[i];
        const fast = smoothstep(SLOW_APPROACH, FAST_APPROACH, closing);
        const slow = closing <= SLOW_APPROACH && psp <= SLOW_APPROACH * 1.5;
        const notice = A.notice + NOTICE_PAD * fast;
        let fear = this.fear[i], trust = this.trust[i];

        if (d < notice) {
          const near = 1 - d / notice;                       // 0 at edge .. 1 at creature
          if (fast > 0) fear += dt * (0.25 + 1.6 * fast * shy) * (0.35 + 0.65 * near);
          else if (slow && d < notice * 0.8) {
            trust += dt * A.trustRate * (0.5 + 0.5 * (1 - near));
            fear -= dt * 0.25;
          }
        }
        fear -= dt * (d > notice ? 0.22 : 0.06);
        // community alarm (calls): a fleeing neighbour raises fear a little
        const alarm = this.cAlarm[c];
        if (alarm > 0 && d < notice * 1.5) fear += dt * alarm * 0.35 * shy;
        fear = clamp01(fear); trust = clamp01(trust);

        // day / night rest
        const restWanted = A.night ? day > 0.55 : day < 0.35;

        const s = this.state[i];
        let ns = s;
        const fleeFear = 0.62 + 0.2 * A.bold;
        const shyFear = 0.22 + 0.08 * A.bold;
        if (s === S_FLEE) {
          if (fear < 0.3 && d > notice * 0.9) ns = S_WANDER;
        } else if (fear >= fleeFear || (d < A.personal && fast > 0.3) || (d < A.personal * 0.6 && shy > 0.5 && s === S_SHY)) {
          ns = S_FLEE;
        } else if (fear >= shyFear && d < notice) {
          ns = S_SHY;
        } else if (restWanted && fear < shyFear) {
          ns = S_REST;
        } else if (d < notice && slow && trust > 0.35 && d > A.personal * 0.5) {
          ns = trust > 0.7 && d < A.greet * 2 ? S_SOCIAL : S_CURIOUS;
        } else if (s === S_SHY || s === S_CURIOUS || s === S_REST || (s === S_SOCIAL && d > notice)) {
          ns = S_IDLE;
        } else if (s === S_SOCIAL && trust <= 0.7) {
          ns = S_CURIOUS;
        }

        this.timer[i] -= dt;
        if ((ns === S_IDLE || ns === S_GRAZE || ns === S_WANDER || ns === S_SOCIAL) && this.timer[i] <= 0 && fear < shyFear && !restWanted) {
          // calm cycle, deterministic per creature and step bucket
          const r = hash4(this.cSeed[c], i, Math.floor(this.time * 2), 17) / 4294967296;
          if (ns !== S_SOCIAL) ns = r < 0.3 ? S_IDLE : r < 0.65 ? S_GRAZE : r < 0.9 ? S_WANDER : S_SOCIAL;
          this.timer[i] = 2.5 + r * 5;
          if (ns === S_WANDER || ns === S_GRAZE) {
            const R1 = hash4(this.cSeed[c], i, Math.floor(this.time * 2), 31) / 4294967296;
            const R2 = hash4(this.cSeed[c], i, Math.floor(this.time * 2), 47) / 4294967296;
            let ux = R1 * 2 - 1, uz = R2 * 2 - 1; const l = Math.sqrt(ux * ux + uz * uz) || 1;
            const rr = Math.sqrt(R1) * this.cRoam[c];
            this.tx[i] = this.cX[c] + (ux / l) * rr; this.tz[i] = this.cZ[c] + (uz / l) * rr;
          }
        }
        if (ns === S_FLEE && s !== S_FLEE) { this.cAlarm[c] = Math.min(1, this.cAlarm[c] + 0.6); this.cAlarmX[c] = px; this.cAlarmZ[c] = pz; }
        this._setState(i, ns);
        this.stateT[i] += dt;

        // ---- steering: desired direction + target speed
        let wx = 0, wz = 0, want = 0, turnK = A.turn;
        const ccx = this.cCx[c], ccz = this.cCz[c];
        switch (ns) {
          case S_IDLE: want = 0; break;
          case S_REST: want = 0; break;
          case S_GRAZE: {
            const gx = this.tx[i] - x, gz = this.tz[i] - z, gd = Math.sqrt(gx * gx + gz * gz);
            if (gd > 0.6) { wx = gx / gd; wz = gz / gd; want = A.walk * 0.35; } else want = 0;
            break;
          }
          case S_WANDER: {
            const gx = this.tx[i] - x, gz = this.tz[i] - z, gd = Math.sqrt(gx * gx + gz * gz);
            if (gd > 0.8) { wx = gx / gd; wz = gz / gd; want = A.walk; } else { want = 0; this.timer[i] = Math.min(this.timer[i], 0.5); }
            break;
          }
          case S_CURIOUS: {
            if (d > 1e-4) { wx = dx / d; wz = dz / d; }
            want = d > A.personal * 1.6 ? A.walk * 0.6 : 0;
            break;
          }
          case S_SHY: {
            // keep a wary distance: back off slowly if the Articren is inside the comfort ring, else stand and watch
            const comfort = A.personal * (1.6 + shy);
            if (d > 1e-4 && d < comfort) { wx = -dx / d; wz = -dz / d; want = A.walk * (0.5 + fast); }
            else if (d > 1e-4) { wx = dx / d; wz = dz / d; want = 0; }   // face the visitor
            turnK = A.turn * 1.2;
            break;
          }
          case S_FLEE: {
            if (d > 1e-4) { wx = -dx / d; wz = -dz / d; }
            // flee toward home side a little so herds stay together
            const hx0 = ccx - x, hz0 = ccz - z, hl = Math.sqrt(hx0 * hx0 + hz0 * hz0);
            if (hl > A.herd) { wx += (hx0 / hl) * 0.35; wz += (hz0 / hl) * 0.35; }
            want = A.run * (0.6 + 0.4 * fear);
            turnK = A.turn * 2;
            break;
          }
          case S_SOCIAL: {
            // cohesion to community centre, greeting when close to the Articren
            const hx0 = ccx - x, hz0 = ccz - z, hl = Math.sqrt(hx0 * hx0 + hz0 * hz0);
            if (hl > A.sep * 2) { wx = hx0 / hl; wz = hz0 / hl; want = A.walk * 0.5; }
            if (d < notice && d > 1e-4 && trust > 0.5) {
              const g = d > A.greet ? 0.6 : 0;
              wx = wx * 0.5 + (dx / d) * g; wz = wz * 0.5 + (dz / d) * g;
              if (d > A.greet) want = Math.max(want, A.walk * 0.5); else want = 0;
              this.greet[i] = Math.min(1, this.greet[i] + dt * 0.8);
            }
            break;
          }
        }
        if (ns !== S_SOCIAL) this.greet[i] = Math.max(0, this.greet[i] - dt * 0.5);

        // separation from community mates
        {
          const s0 = this.cStart[c], n = this.cCount[c];
          for (let k = 0; k < n; k++) {
            const j = s0 + k; if (j === i) continue;
            const sx = x - this.x[j], sz = z - this.z[j], sd = Math.sqrt(sx * sx + sz * sz);
            if (sd < A.sep && sd > 1e-4) { const w = (1 - sd / A.sep) * 0.8; wx += (sx / sd) * w; wz += (sz / sd) * w; if (want < A.walk * 0.3) want = A.walk * 0.3; }
          }
        }
        // cohesion for calm herd animals
        if (ns === S_GRAZE || ns === S_WANDER || ns === S_IDLE) {
          const hx0 = ccx - x, hz0 = ccz - z, hl = Math.sqrt(hx0 * hx0 + hz0 * hz0);
          if (hl > A.herd) { wx += (hx0 / hl) * 0.6; wz += (hz0 / hl) * 0.6; if (want < A.walk * 0.5) want = A.walk * 0.5; }
        }

        // turn heading toward (wx, wz) with limited rate
        let hx = this.hx[i], hz = this.hz[i];
        const wl = Math.sqrt(wx * wx + wz * wz);
        if (wl > 1e-5) {
          wx /= wl; wz /= wl;
          const k = Math.min(1, turnK * dt);
          hx += (wx - hx) * k; hz += (wz - hz) * k;
          let hl = Math.sqrt(hx * hx + hz * hz);
          if (hl < 1e-4) { hx = wx; hz = wz; hl = 1; }
          hx /= hl; hz /= hl;
        }
        this.hx[i] = hx; this.hz[i] = hz;
        // speed damping
        let sp = this.speed[i];
        sp += (want - sp) * Math.min(1, (want > sp ? 3 : 5) * dt);
        if (sp < 1e-4) sp = 0;
        this.speed[i] = sp;
        let nx = x + hx * sp * dt, nz = z + hz * sp * dt;
        if (!fin(nx)) nx = x; if (!fin(nz)) nz = z;
        this.x[i] = nx; this.z[i] = nz;
        this.fear[i] = fear; this.trust[i] = trust;
        if (ns === S_SHY) nShy++; else if (ns === S_FLEE) nFlee++; else if (ns === S_SOCIAL) nSocial++; else if (ns === S_REST) nRest++; else if (ns === S_CURIOUS) nCurious++;
      }
      st.shy = nShy; st.flee = nFlee; st.social = nSocial; st.rest = nRest; st.curious = nCurious;

      this._ppx = px; this._ppy = py; this._ppz = pz; this._hasPrev = true;
      return this;
    }

    _sanitizePlayer(px, py, pz) {
      if (fin(px) && fin(pz)) { this._ppx = px; this._ppy = num(py, 0); this._ppz = pz; this._hasPrev = true; }
    }

    stateName(i) { return STATES[this.state[i]] || 'idle'; }
    archetypeName(i) { return ARCHETYPES[this.arch[i]] || ARCHETYPES[0]; }
    countState(name) { const s = STATES.indexOf(name); if (s < 0) return 0; let n = 0; for (let i = 0; i < this.count; i++) if (this.state[i] === s) n++; return n; }
    /** Mean trust / fear of a community (or all when ci < 0). */
    meanTrust(ci) { let s = 0, n = 0; for (let i = 0; i < this.count; i++) if (ci == null || ci < 0 || this.comm[i] === ci) { s += this.trust[i]; n++; } return n ? s / n : 0; }
    meanFear(ci) { let s = 0, n = 0; for (let i = 0; i < this.count; i++) if (ci == null || ci < 0 || this.comm[i] === ci) { s += this.fear[i]; n++; } return n ? s / n : 0; }
    /** Mean distance of community members from their live centroid (cohesion measure). */
    spread(ci) {
      if (!(ci >= 0 && ci < this.communityCount)) return 0;
      const s0 = this.cStart[ci], n = this.cCount[ci]; let s = 0;
      for (let k = 0; k < n; k++) { const dx = this.x[s0 + k] - this.cCx[ci], dz = this.z[s0 + k] - this.cCz[ci]; s += Math.sqrt(dx * dx + dz * dz); }
      return n ? s / n : 0;
    }
  }

  const defaultInstance = new WildAI();
  const api = {
    STATES, ARCHETYPES, ARCH,
    SLOW_APPROACH, FAST_APPROACH,
    WildAI,
    create: (o) => new WildAI(o),
    instance: defaultInstance,
    reset: () => defaultInstance.reset(),
    spawnCommunity: (seed, cx, cz, n, a) => defaultInstance.spawnCommunity(seed, cx, cz, n, a),
    step: (dt, px, py, pz, ps, df) => defaultInstance.step(dt, px, py, pz, ps, df),
  };
  Object.defineProperty(api, 'count', { get: () => defaultInstance.count });

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DMWildAI = api;
})(typeof window !== 'undefined' ? window : globalThis);
