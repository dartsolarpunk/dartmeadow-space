/* DART Meadow — DMUniverse: deterministic 5-tier procedural universe hierarchy (JOTS Cosmos, Slice 3).
 *
 * Ported from Radical Deepscale Visible Universe Engine (templates/engine/visible-universe/
 * prng.js + hierarchy.js + authoring.js habitable atmosphere tables + globals.js defaults).
 *
 * Tiers:
 *   1. Visible Universe  generateUniverseOverview — volumetric 3D grid, clusters, filaments, voids, dust clouds
 *   2. Quadrant/Cluster  generateQuadrant         — spiral / barred-spiral / elliptical / ring / irregular galaxies
 *   3. Galaxy            generateGalaxy           — spiral-arm star systems (O–M), nebulae, visitable count
 *   4. Star System       generateStarSystem       — 1–3 host stars, 3–9 planets, habitable zone, moons, belts, comets
 *   5. World Profile     generateWorldProfile     — atmosphere composition, worldStyle, sea level, gravity, palette
 *
 * Layers ALONGSIDE JOTS's existing catalog: it never writes GALAXY_DB, localStorage or any
 * canonical seed. Procedural galaxies get ids prefixed "vu-" so they can never collide with
 * VISITABLE_GALAXIES / GS_VISIT_CATALOG keys, and Sol / Home / Mars / Veyra / Solenne /
 * Lumenreach / Bird Temple stay canonical and first.
 *
 * Classic script (window.DMUniverse) + module.exports for Node unit tests.
 * Zero DOM, zero Three.js, no pi constant. Radical Circumference throughout. Lookups are cached.
 */
(function (root) {
  'use strict';

  // Ported from Radical Deepscale Visible Universe Engine (prng.js radicalCircumference; ephemeris.js FULL_TURN).
  function radicalCircumference(diameter) {
    const d = Math.abs(Number(diameter) || 0);
    return Math.sqrt((d * 3) * (d * 3));
  }
  const FULL_TURN = radicalCircumference(1);
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  // Ported from Radical Deepscale Visible Universe Engine (prng.js hashString / parseSeed / mulberry32 / noise).
  function hashString(str, seed) {
    let h = (seed >>> 0) || 0x811c9dc5;
    const s = String(str == null ? '' : str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }
  function parseSeed(seedInput) {
    if (typeof seedInput === 'number' && Number.isFinite(seedInput)) return (Math.floor(seedInput) >>> 0) || 0x9e3779b9;
    const s = String(seedInput == null ? 'VU-7G4K-92LM' : seedInput).trim();
    if (!s) return hashString('VU-7G4K-92LM');
    return hashString(s, 0x9e3779b9) || 1;
  }
  function mulberry32(seed) {
    let a = (seed >>> 0) || 1;
    return function next() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash3(ix, iy, iz, seed) {
    let h = (seed >>> 0);
    h ^= Math.imul(ix | 0, 374761393);
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    h ^= Math.imul(iy | 0, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    h ^= Math.imul(iz | 0, 2147483647);
    h = Math.imul(h ^ (h >>> 16), 2246822519) >>> 0;
    return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
  }
  function fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function valueNoise3D(x, y, z, seed) {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const fx = fade(x - ix), fy = fade(y - iy), fz = fade(z - iz);
    const nx00 = lerp(hash3(ix, iy, iz, seed), hash3(ix + 1, iy, iz, seed), fx);
    const nx10 = lerp(hash3(ix, iy + 1, iz, seed), hash3(ix + 1, iy + 1, iz, seed), fx);
    const nx01 = lerp(hash3(ix, iy, iz + 1, seed), hash3(ix + 1, iy, iz + 1, seed), fx);
    const nx11 = lerp(hash3(ix, iy + 1, iz + 1, seed), hash3(ix + 1, iy + 1, iz + 1, seed), fx);
    return lerp(lerp(nx00, nx10, fy), lerp(nx01, nx11, fy), fz);
  }
  function fbm3D(x, y, z, seed, octaves, lacunarity, gain) {
    octaves = octaves || 4; lacunarity = lacunarity || 2.05; gain = gain || 0.5;
    let sum = 0, amp = 0.5, freq = 1.0, norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += amp * (valueNoise3D(x * freq, y * freq, z * freq, seed + i * 1013) * 2 - 1);
      norm += amp; amp *= gain; freq *= lacunarity;
    }
    return norm > 0 ? sum / norm : 0;
  }
  function ridgedFbm3D(x, y, z, seed, octaves, lacunarity, gain) {
    octaves = octaves || 4; lacunarity = lacunarity || 2.1; gain = gain || 0.5;
    let sum = 0, amp = 0.5, freq = 1.0, norm = 0;
    for (let i = 0; i < octaves; i++) {
      const n = valueNoise3D(x * freq, y * freq, z * freq, seed + i * 2027) * 2 - 1;
      const ridge = 1.0 - Math.abs(n);
      sum += amp * ridge * ridge;
      norm += amp; amp *= gain; freq *= lacunarity;
    }
    return norm > 0 ? sum / norm : 0;
  }

  // Ported from Radical Deepscale Visible Universe Engine (authoring.js HABITABLE_ATMOSPHERE_COMPOSITION).
  const HABITABLE_ATMOSPHERE_COMPOSITION = 'N₂ 77% · O₂ 21% · Ar 1% · H₂O 1%';
  const WORLD_STYLES = Object.freeze(['lush', 'mesa', 'ice', 'crater', 'volcanic']);

  // Ported from Radical Deepscale Visible Universe Engine (hierarchy.js naming, spectral & style tables).
  const SYLLABLES_A = ['Ael', 'Vyr', 'Sol', 'Kor', 'Thal', 'Nyx', 'Ori', 'Cael', 'Zeph', 'Lyra',
    'Drak', 'Vela', 'Kael', 'Syr', 'Taur', 'Arct', 'Meri', 'Cygn', 'Aure', 'Novi',
    'Heli', 'Vega', 'Riga', 'Xan', 'Ophi', 'Erid', 'Cassi', 'Pavo', 'Delph', 'Sera'];
  const SYLLABLES_B = ['ion', 'ara', 'is', 'os', 'en', 'ul', 'ex', 'ia', 'on', 'or',
    'um', 'al', 'eth', 'ir', 'an', 'yx', 'ae', 'us', 'el', 'ok'];
  const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  function proceduralName(rng, suffix) {
    const a = SYLLABLES_A[Math.floor(rng() * SYLLABLES_A.length)];
    const b = SYLLABLES_B[Math.floor(rng() * SYLLABLES_B.length)];
    const c = rng() > 0.62 ? '-' + Math.floor(10 + rng() * 89) : '';
    return a + b + c + (suffix ? ' ' + suffix : '');
  }
  const SPECTRAL_CLASSES = Object.freeze([
    { cls: 'O', weight: 0.03, tempMin: 30000, tempMax: 45000, radiusMin: 6.5, radiusMax: 14.0, color: '#9bb8ff', corona: '#6f9eff' },
    { cls: 'B', weight: 0.07, tempMin: 10500, tempMax: 29000, radiusMin: 2.2, radiusMax: 6.2, color: '#b7ceff', corona: '#88b2ff' },
    { cls: 'A', weight: 0.12, tempMin: 7500, tempMax: 10200, radiusMin: 1.4, radiusMax: 2.2, color: '#dce8ff', corona: '#b6d2ff' },
    { cls: 'F', weight: 0.16, tempMin: 6000, tempMax: 7400, radiusMin: 1.15, radiusMax: 1.45, color: '#f8f4e8', corona: '#ffe8b8' },
    { cls: 'G', weight: 0.22, tempMin: 5200, tempMax: 5950, radiusMin: 0.9, radiusMax: 1.15, color: '#fff1c8', corona: '#ffd17a' },
    { cls: 'K', weight: 0.22, tempMin: 3700, tempMax: 5150, radiusMin: 0.7, radiusMax: 0.92, color: '#ffd099', corona: '#ff9d52' },
    { cls: 'M', weight: 0.18, tempMin: 2600, tempMax: 3650, radiusMin: 0.35, radiusMax: 0.68, color: '#ff9c6e', corona: '#ff6638' }
  ]);
  function pickSpectralClass(rng) {
    let r = rng();
    for (let i = 0; i < SPECTRAL_CLASSES.length; i++) { r -= SPECTRAL_CLASSES[i].weight; if (r <= 0) return SPECTRAL_CLASSES[i]; }
    return SPECTRAL_CLASSES[4];
  }
  const GALAXY_TYPES = ['spiral', 'barred-spiral', 'elliptical', 'ring', 'irregular'];
  const MOON_COLORS = ['#d8dce4', '#c9bea8', '#b9d4ea', '#d8b48c', '#c8a99e', '#e5dec9'];

  // Ported from Radical Deepscale Visible Universe Engine (hierarchy.js STYLE_PALETTES).
  const STYLE_PALETTES = Object.freeze({
    lush: { deepSea: '#0a2a4a', shallowSea: '#167a8a', sand: '#c7b28a', lowland: '#2d6a42', highland: '#4e5d44', peak: '#dce4ea', atmoColor: '#54a8ff', cloudColor: '#eef6ff', flora: 'Temperate Canopy & Coastal Kelp' },
    mesa: { deepSea: '#1c333f', shallowSea: '#3a6970', sand: '#c88652', lowland: '#a85a34', highland: '#7a3b24', peak: '#d6a57a', atmoColor: '#e69c68', cloudColor: '#f2d6bc', flora: 'Arid Scrub & Canyon Moss' },
    ice: { deepSea: '#0a1f38', shallowSea: '#225878', sand: '#9db7c8', lowland: '#cfe3f0', highland: '#a5c8de', peak: '#f4faff', atmoColor: '#7ec8ff', cloudColor: '#e4f3ff', flora: 'Cryo-Lichen & Sub-Glacial Vents' },
    crater: { deepSea: '#181c22', shallowSea: '#2c323b', sand: '#6f747d', lowland: '#575c65', highland: '#7b808a', peak: '#aeb4be', atmoColor: '#607080', cloudColor: '#9aa4b0', flora: 'None (Airless Regolith)' },
    volcanic: { deepSea: '#300d07', shallowSea: '#b83610', sand: '#3d2d29', lowland: '#262223', highland: '#443a38', peak: '#ff6622', atmoColor: '#ff7840', cloudColor: '#634c46', flora: 'Thermophilic Basalt Spores' }
  });
  function styleComposition(style) {
    return style === 'lush' ? 'N₂ 76% · O₂ 22% · Ar 1.5%'
      : style === 'mesa' ? 'CO₂ 82% · N₂ 15% · Dust 3%'
        : style === 'ice' ? 'N₂ 88% · CH₄ 9% · H₂O 3%'
          : style === 'volcanic' ? 'SO₂ 54% · CO₂ 38% · Ash 8%'
            : 'Vacuum (Exosphere)';
  }

  // JOTS procedural seed salt for this layer (independent of WORLD_SEED so canonical charts never move).
  const DEFAULT_SEED = 'JOTS-VU-COSMOS';
  const GRID = 8;
  const CLUSTER_THRESHOLD = 0.66, VOID_THRESHOLD = 0.28;
  const GALAXY_PREFIX = 'vu-';

  // Canonical JOTS destinations that procedural content must never shadow.
  const CANONICAL = Object.freeze(['sol', 'home', 'sun', 'earth', 'mars', 'veyra', 'solenne', 'lumenreach', 'birdtemple', 'bird temple', 'milkyway', 'milky way', 'ariel', 'arielshome']);
  function normName(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z ]/g, '').trim(); }
  function isCanonicalSystem(idOrName) {
    const raw = String(idOrName == null ? '' : idOrName).toLowerCase();
    if (raw.indexOf(GALAXY_PREFIX) === 0) return false;
    const n = normName(raw);
    for (let i = 0; i < CANONICAL.length; i++) if (n === CANONICAL[i] || n.replace(/ /g, '') === CANONICAL[i]) return true;
    return false;
  }
  function safeName(name, id) {
    return isCanonicalSystem(name) ? name + ' ' + String(id).replace(/^.*-/, '') : name;
  }

  let _seed = DEFAULT_SEED;
  // Tiny, naturally bounded catalog cache (overview, quadrants of real cells, cluster catalog, habitable/map lists).
  const _cache = new Map();
  function cached(key, make) {
    const k = _seed + '|' + key;
    if (_cache.has(k)) return _cache.get(k);
    const v = make();
    _cache.set(k, v);
    return v;
  }
  // Bounded LRU caches for charted galaxies / systems / worlds (oldest entry evicted first).
  const LRU_GALAXIES = 16, LRU_SYSTEMS = 64, LRU_WORLDS = 64;
  const _galLRU = new Map(), _chartLRU = new Map(), _sysLRU = new Map(), _worldLRU = new Map();
  function lruGet(map, key) {
    const k = _seed + '|' + key;
    if (!map.has(k)) return undefined;
    const v = map.get(k);
    map.delete(k); map.set(k, v);
    return v;
  }
  function lruSet(map, key, v, max) {
    const k = _seed + '|' + key;
    if (map.has(k)) map.delete(k);
    map.set(k, v);
    while (map.size > max) map.delete(map.keys().next().value);
    return v;
  }
  function lruCached(map, key, max, make) {
    const hit = lruGet(map, key);
    if (hit !== undefined) return hit;
    return lruSet(map, key, make(), max);
  }
  function clearCaches() { _cache.clear(); _galLRU.clear(); _chartLRU.clear(); _sysLRU.clear(); _worldLRU.clear(); }
  function cacheStats() {
    return { catalog: _cache.size, galaxies: _galLRU.size, charts: _chartLRU.size, systems: _sysLRU.size, worlds: _worldLRU.size, limits: { galaxies: LRU_GALAXIES, systems: LRU_SYSTEMS, worlds: LRU_WORLDS } };
  }
  function setSeed(s) { _seed = (s == null || s === '') ? DEFAULT_SEED : s; clearCaches(); return _seed; }
  function baseSeed() { return parseSeed(_seed); }

  function formatCellId(gx, gy, gz, dx, dy) {
    const linear = gz * dx * dy + gy * dx + gx;
    const cellNum = String(linear + 1).padStart(4, '0');
    const quadIdx = (gx >= dx / 2 ? 1 : 0) + (gy >= dy / 2 ? 2 : 0) + 1;
    const subIdx = gz * 4 + (gy % 4) + 1;
    return { id: 'C-' + cellNum, quadrantCode: 'Q' + quadIdx + '-' + String(subIdx).padStart(2, '0') };
  }

  /* ── Tier 1 ── */
  // Ported from Radical Deepscale Visible Universe Engine (hierarchy.js generateUniverseOverview).
  function generateUniverseOverview() {
    return cached('overview', function () {
      const bs = baseSeed(), dims = { x: GRID, y: GRID, z: GRID };
      const cells = [], clusters = [], filaments = [], voids = [], dustClouds = [];
      for (let gz = 0; gz < dims.z; gz++) for (let gy = 0; gy < dims.y; gy++) for (let gx = 0; gx < dims.x; gx++) {
        const nx = (gx + 0.5) / dims.x, ny = (gy + 0.5) / dims.y, nz = (gz + 0.5) / dims.z;
        const web = ridgedFbm3D(nx * 2.8, ny * 2.8, nz * 2.8, bs + 17, 4);
        const cn = (fbm3D(nx * 4.2, ny * 4.2, nz * 4.2, bs + 91, 3) + 1) * 0.5;
        const density = clamp(web * 0.72 + cn * 0.28, 0, 1);
        let regionType = 'GALAXY_FILAMENT';
        if (density >= CLUSTER_THRESHOLD) regionType = 'GALAXY_CLUSTER';
        else if (density <= VOID_THRESHOLD) regionType = 'VOID_REGION';
        const codes = formatCellId(gx, gy, gz, dims.x, dims.y);
        const cellSeed = hashString(_seed + ':' + codes.id, bs);
        const rng = mulberry32(cellSeed);
        const label = proceduralName(rng, regionType === 'VOID_REGION' ? 'Void' : 'Cluster');
        const px = nx * 2 - 1, py = ny * 2 - 1, pz = nz * 2 - 1;
        const cell = {
          id: codes.id, quadrantCode: codes.quadrantCode, name: safeName(label, codes.id),
          grid: { x: gx, y: gy, z: gz }, pos: [px, py, pz], density, regionType,
          depthMly: Math.round(nz * 1000),
          objectCount: regionType === 'GALAXY_CLUSTER' ? Math.round(900 + density * 1400) : regionType === 'GALAXY_FILAMENT' ? Math.round(280 + density * 650) : Math.round(18 + density * 90),
          seed: cellSeed
        };
        cells.push(cell);
        if (regionType === 'GALAXY_CLUSTER') {
          clusters.push({
            id: codes.id + '-cl', cellId: codes.id, name: cell.name,
            pos: [px + (rng() - 0.5) * (1.2 / dims.x), py + (rng() - 0.5) * (1.2 / dims.y), pz + (rng() - 0.5) * (1.2 / dims.z)],
            density, radius: 0.08 + density * 0.14,
            hue: rng() < 0.45 ? 'blue' : rng() < 0.78 ? 'violet' : 'gold'
          });
        } else if (regionType === 'VOID_REGION') {
          voids.push({ id: codes.id + '-vd', cellId: codes.id, pos: [px, py, pz], radius: 0.18 });
        }
      }
      for (let i = 0; i < clusters.length; i++) {
        const a = clusters[i]; let links = 0;
        for (let j = i + 1; j < clusters.length && links < 3; j++) {
          const b = clusters[j];
          const dist = Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]);
          if (dist <= 0.58) { filaments.push({ from: a.id, to: b.id, fromPos: a.pos.slice(), toPos: b.pos.slice(), strength: clamp((a.density + b.density) * 0.5, 0.2, 1.0) }); links++; }
        }
      }
      const dustRng = mulberry32((bs ^ 0x55aa3311) >>> 0);
      for (let i = 0; i < 48; i++) {
        const anchor = clusters.length > 0 ? clusters[i % clusters.length] : { pos: [0, 0, 0] };
        dustClouds.push({
          id: 'dust-' + i,
          pos: [clamp(anchor.pos[0] + (dustRng() - 0.5) * 0.35, -0.95, 0.95), clamp(anchor.pos[1] + (dustRng() - 0.5) * 0.35, -0.95, 0.95), clamp(anchor.pos[2] + (dustRng() - 0.5) * 0.35, -0.95, 0.95)],
          radius: 0.14 + dustRng() * 0.22, opacity: 0.08 + dustRng() * 0.14,
          color: dustRng() > 0.5 ? '#5a7cff' : '#a855f7'
        });
      }
      return { tier: 'overview', seed: _seed, gridDims: dims, cells, clusters, filaments, voids, dustClouds };
    });
  }

  /* ── Tier 2 ── */
  // Ported from Radical Deepscale Visible Universe Engine (hierarchy.js generateQuadrant).
  function normCellId(cellId) {
    const s = String(cellId == null ? '' : cellId).toUpperCase().replace(/-CL$/, '');
    return /^C-\d{4}$/.test(s) ? s : null;
  }
  function findCell(cellId) {
    const id = normCellId(cellId);
    if (!id) return null;
    return generateUniverseOverview().cells.find(function (c) { return c.id === id; }) || null;
  }
  function generateQuadrant(cell) {
    if (cell == null) return null;
    const rawId = typeof cell === 'string' ? cell : cell.id;
    const cellId = normCellId(rawId);
    const cellRec = cellId ? findCell(cellId) : null;
    if (!cellRec) return null; // unknown / arbitrary cell: reject, generate & cache nothing
    return cached('quadrant:' + cellId, function () {
      const rec = typeof cell === 'object' && cell.density != null ? cell : cellRec;
      const qSeed = hashString(_seed + ':quadrant:' + cellId, baseSeed());
      const rng = mulberry32(qSeed);
      const density = rec && rec.density != null ? rec.density : 0.65;
      const galaxyCount = Math.round(14 + density * 22);
      const galaxies = [];
      for (let i = 0; i < galaxyCount; i++) {
        const id = cellId + '-G' + String(i + 1).padStart(2, '0');
        const procName = proceduralName(rng, rng() > 0.72 ? 'Majoris' : '');
        const type = GALAXY_TYPES[Math.floor(rng() * GALAXY_TYPES.length)];
        const arms = type === 'spiral' || type === 'barred-spiral' ? (2 + Math.floor(rng() * 4)) : 0;
        const diameterKly = Math.round(35 + rng() * 165);
        galaxies.push({
          id, travelId: GALAXY_PREFIX + id.toLowerCase(), cellId,
          name: safeName(procName, id), type, arms, diameterKly,
          circumferenceKly: radicalCircumference(diameterKly),
          starCountBillions: Number((15 + rng() * 380).toFixed(1)),
          pos: [(rng() - 0.5) * 1.55, (rng() - 0.5) * 1.35, (rng() - 0.5) * 1.55],
          tilt: [(rng() - 0.5) * 1.4, rng() * (FULL_TURN * 0.5), (rng() - 0.5) * 1.4],
          radiusNorm: 0.08 + (diameterKly / 200) * 0.14,
          coreColor: rng() > 0.35 ? '#ffdca8' : '#c5dcff',
          armColor: rng() < 0.45 ? '#5ea8ff' : rng() < 0.8 ? '#9b72ff' : '#ff9b6a',
          dustDensity: Number((0.25 + rng() * 0.65).toFixed(2)),
          seed: hashString(id, qSeed)
        });
      }
      return { tier: 'quadrant', cellId, name: rec ? rec.name : cellId, galaxies, seed: qSeed };
    });
  }

  /* ── Tier 3 ── */
  function galaxyIdFromTravel(gid) {
    const s = String(gid || '');
    if (s.indexOf(GALAXY_PREFIX) !== 0) return null;
    return s.slice(GALAXY_PREFIX.length).toUpperCase();
  }
  function isProceduralGalaxy(gid) { return typeof gid === 'string' && gid.indexOf(GALAXY_PREFIX) === 0; }
  function findGalaxy(gid) {
    if (gid == null) return null;
    const raw = typeof gid === 'string' ? gid : gid.id;
    if (typeof raw !== 'string') return null;
    const id = isProceduralGalaxy(raw) ? galaxyIdFromTravel(raw) : raw.toUpperCase();
    if (!/^C-\d{4}-G\d{2}$/.test(id)) return null;
    const q = generateQuadrant(id.split('-G')[0]);
    if (!q) return null;
    return q.galaxies.find(function (g) { return g.id === id; }) || null;
  }

  // Ported from Radical Deepscale Visible Universe Engine (hierarchy.js generateGalaxy).
  const GREEK = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota', 'Kappa', 'Lambda', 'Sigma', 'Omega'];
  // Deterministic unique name within one galaxy: on collision append a Greek tag, then a numeral.
  function uniqueName(base, used) {
    let name = base;
    if (used.has(name.toLowerCase())) {
      let found = null;
      for (let i = 0; i < GREEK.length && !found; i++) { const c = base + ' ' + GREEK[i]; if (!used.has(c.toLowerCase())) found = c; }
      let n = 2;
      while (!found) { const c = base + ' ' + n; if (!used.has(c.toLowerCase())) found = c; n++; }
      name = found;
    }
    used.add(name.toLowerCase());
    return name;
  }

  function generateGalaxy(galaxyRef) {
    const known = findGalaxy(galaxyRef);
    if (!known) return null; // unknown / arbitrary galaxy id: reject, generate & cache nothing
    const gId = known.id;
    return lruCached(_galLRU, 'galaxy:' + gId, LRU_GALAXIES, function () {
      const ref = known;
      const gSeed = hashString(_seed + ':galaxy:' + gId, baseSeed());
      const rng = mulberry32(gSeed);
      const type = ref.type || 'spiral';
      const arms = ref.arms || 4;
      const diameterKly = ref.diameterKly || 110;
      const starSystems = [], nebulae = [];
      const usedNames = new Set();
      for (let i = 0; i < 64; i++) {
        const id = gId + '-S' + String(i + 1).padStart(3, '0');
        const procName = uniqueName(safeName(proceduralName(rng), id), usedNames);
        const spec = pickSpectralClass(rng);
        const tempK = Math.round(spec.tempMin + rng() * (spec.tempMax - spec.tempMin));
        const radiusSolar = Number((spec.radiusMin + rng() * (spec.radiusMax - spec.radiusMin)).toFixed(2));
        const radial = 0.08 + Math.pow(rng(), 0.72) * 0.8;
        const armIdx = arms > 0 ? i % arms : 0;
        const baseAngle = arms > 0 ? (armIdx / arms) * FULL_TURN + radial * 4.4 + (rng() - 0.5) * 0.58 : rng() * FULL_TURN;
        const ySpread = type === 'elliptical' ? 0.45 : (0.14 * (1 - radial * 0.65));
        starSystems.push({
          id, galaxyId: gId, name: procName,
          spectralClass: spec.cls, temperatureK: tempK, radiusSolar, color: spec.color, coronaColor: spec.corona,
          planetCount: 3 + Math.floor(rng() * 7),
          hasAsteroidBelt: rng() > 0.25, hasComet: rng() > 0.45,
          pos: [Math.cos(baseAngle) * radial, (rng() - 0.5) * ySpread, Math.sin(baseAngle) * radial],
          distanceFromCoreKly: Number((radial * diameterKly * 0.5).toFixed(2)),
          seed: hashString(id, gSeed)
        });
      }
      for (let i = 0; i < 24; i++) {
        const radial = 0.14 + rng() * 0.68, angle = rng() * FULL_TURN;
        nebulae.push({ id: gId + '-neb-' + i, pos: [Math.cos(angle) * radial, (rng() - 0.5) * 0.12, Math.sin(angle) * radial], radius: 0.12 + rng() * 0.18, color: rng() < 0.4 ? '#3b82f6' : rng() < 0.75 ? '#a855f7' : '#f472b6' });
      }
      return {
        tier: 'galaxy', id: gId, travelId: GALAXY_PREFIX + gId.toLowerCase(), name: ref.name || gId,
        type, arms, diameterKly, circumferenceKly: radicalCircumference(diameterKly),
        coreColor: ref.coreColor || '#ffdca8', armColor: ref.armColor || '#5ea8ff', dustDensity: ref.dustDensity == null ? 0.55 : ref.dustDensity,
        starSystems, nebulae, visitableCount: starSystems.length, seed: gSeed
      };
    });
  }

  /* ── Tier 4 ── */
  function findSystemRef(sId) {
    if (typeof sId !== 'string') return null;
    const id = sId.toUpperCase();
    if (!/^C-\d{4}-G\d{2}-S\d{3}$/.test(id)) return null;
    const g = generateGalaxy(id.split('-S')[0]);
    if (!g) return null;
    return g.starSystems.find(function (s) { return s.id === id; }) || null;
  }
  // Luminosity relative to Sol from radius and temperature (Stefan–Boltzmann ratios).
  function luminosityOf(radiusSolar, tempK) { const t = tempK / 5772; return radiusSolar * radiusSolar * t * t * t * t; }

  // Ported from Radical Deepscale Visible Universe Engine (hierarchy.js generateStarSystem).
  function generateStarSystem(starRef) {
    if (starRef == null) return null;
    const known = findSystemRef(typeof starRef === 'string' ? starRef : starRef.id);
    if (!known) return null; // unknown / arbitrary system id: reject, generate & cache nothing
    const sId = known.id;
    return lruCached(_sysLRU, 'system:' + sId, LRU_SYSTEMS, function () {
      // Always use the galaxy's (unique) system record so names match the chart exactly.
      const ref = known;
      const sSeed = hashString(_seed + ':system:' + sId, baseSeed());
      const rng = mulberry32(sSeed);
      const spec = SPECTRAL_CLASSES.find(function (s) { return s.cls === ref.spectralClass; }) || pickSpectralClass(rng);
      const temperatureK = ref.temperatureK || Math.round(spec.tempMin + rng() * (spec.tempMax - spec.tempMin));
      const radiusSolar = ref.radiusSolar || Number((spec.radiusMin + rng() * (spec.radiusMax - spec.radiusMin)).toFixed(2));
      const starName = ref.name || proceduralName(rng);
      const planetCount = clamp(ref.planetCount || (3 + Math.floor(rng() * 7)), 3, 9);
      const planets = [];
      let orbitAU = 0.45 + rng() * 0.35;
      for (let i = 0; i < planetCount; i++) {
        const id = sId + '-P' + (i + 1);
        const procName = starName + ' ' + (ROMAN[i] || (i + 1));
        const radiusKm = Math.round(2400 + rng() * 11500);
        let worldStyle = WORLD_STYLES[Math.floor(rng() * WORLD_STYLES.length)];
        if (i === 0 && rng() > 0.35) worldStyle = rng() > 0.5 ? 'volcanic' : 'crater';
        else if (i >= 1 && i <= 3 && rng() > 0.45) worldStyle = rng() > 0.4 ? 'lush' : 'mesa';
        else if (i >= planetCount - 2 && rng() > 0.35) worldStyle = 'ice';
        const hasOcean = worldStyle === 'lush' || (worldStyle === 'ice' && rng() > 0.45) || (worldStyle === 'mesa' && rng() > 0.72);
        const gravityMs2 = Number(((radiusKm / 6371) * (8.4 + rng() * 3.2)).toFixed(2));
        const pressureAtm = worldStyle === 'crater' ? 0.0 : Number((0.25 + rng() * 2.1).toFixed(2));
        const extRng = mulberry32(hashString('ext:' + id, sSeed));
        const moonCount = radiusKm > 8500 ? (1 + Math.floor(extRng() * 5)) : radiusKm > 5200 ? (1 + Math.floor(extRng() * 3)) : Math.floor(extRng() * 2);
        const moons = [];
        for (let m = 0; m < moonCount; m++) {
          const mRadiusKm = Math.round(420 + rng() * 1550);
          const distanceKm = Math.round(radiusKm * (10 + m * 8.5 + extRng() * 6.0));
          moons.push({
            id: id + '-M' + (m + 1), name: procName + '-' + String.fromCharCode(97 + m),
            radiusKm: mRadiusKm, distanceKm, orbitRadiusNorm: 1.8 + m * 0.85,
            orbitalPeriodDays: Number(Math.max(1.4, (3.2 + m * 6.8 + extRng() * 5.0) * Math.sqrt(distanceKm / 120000)).toFixed(2)),
            inclinationRad: Number(((extRng() - 0.5) * 0.34).toFixed(3)),
            albedo: Number((0.16 + extRng() * 0.56).toFixed(2)),
            color: MOON_COLORS[Math.floor(extRng() * MOON_COLORS.length)],
            phase: rng() * FULL_TURN, speed: 0.5 + rng() * 0.9
          });
        }
        const axialTilt = Number(((rng() - 0.5) * 0.72).toFixed(3));
        planets.push({
          id, starSystemId: sId, name: procName, worldStyle, radiusKm,
          circumferenceKm: radicalCircumference(radiusKm * 2),
          orbitAU: Number(orbitAU.toFixed(2)),
          orbitalPerimeterAU: Number(radicalCircumference(orbitAU * 2).toFixed(2)),
          orbitalPeriodDays: Number(Math.max(38, 365.25 * Math.pow(orbitAU, 1.5)).toFixed(1)),
          orbitSpeed: Number((0.45 / Math.sqrt(orbitAU)).toFixed(3)),
          orbitPhase: rng() * FULL_TURN,
          orbitTilt: Number(((rng() - 0.5) * 0.14).toFixed(3)),
          axialTilt, axialTiltDeg: Number((Math.abs(axialTilt) * 360 / FULL_TURN).toFixed(1)),
          rotationPeriodHours: Number((11 + extRng() * 28).toFixed(1)),
          rotationPhase: Number((extRng() * FULL_TURN).toFixed(3)),
          gravityMs2, pressureAtm, hasOcean,
          hasRings: i >= 2 && rng() > 0.72,
          moons, seed: hashString(id, sSeed)
        });
        orbitAU += 0.65 + rng() * (0.75 + i * 0.32);
      }

      const asteroidBelts = [];
      const beltCount = ref.hasAsteroidBelt === false ? 0 : 1 + (rng() > 0.55 ? 1 : 0);
      for (let b = 0; b < beltCount; b++) {
        const innerAU = Number((1.8 + b * 2.6 + rng() * 0.8).toFixed(2));
        asteroidBelts.push({ id: sId + '-BELT-' + (b + 1), name: starName + ' Belt ' + (b + 1), innerAU, outerAU: Number((innerAU + 0.55 + rng() * 0.65).toFixed(2)), count: 140 + Math.floor(rng() * 140), inclination: Number(((rng() - 0.5) * 0.12).toFixed(3)), seed: hashString('belt-' + b, sSeed) });
      }
      const comets = [];
      const cometCount = ref.hasComet === false ? 0 : 1 + Math.floor(rng() * 3);
      for (let c = 0; c < cometCount; c++) {
        comets.push({ id: sId + '-COMET-' + (c + 1), name: 'C/' + Math.floor(2000 + rng() * 900) + ' ' + proceduralName(rng), perihelionAU: Number((0.45 + rng() * 0.9).toFixed(2)), aphelionAU: Number((4.5 + rng() * 7.5).toFixed(2)), inclination: Number(((rng() - 0.5) * 0.85).toFixed(3)), phase: rng() * FULL_TURN, tailLength: Number((0.4 + rng() * 0.7).toFixed(2)) });
      }

      const stars = [{ id: sId + '-STAR', name: starName, spectralClass: spec.cls, temperatureK, radiusSolar, color: spec.color, coronaColor: spec.corona, separationAU: 0, orbitPhase: 0, luminosity: 1.0 }];
      // Ported from Radical Deepscale Visible Universe Engine (hierarchy.js multi-star roll: single ~55%, binary ~32%, trinary ~13%).
      const starRng = mulberry32(hashString('stars:' + sId, sSeed));
      const starRoll = starRng();
      const starCount = starRoll < 0.55 ? 1 : starRoll < 0.87 ? 2 : 3;
      const letters = ['B', 'C'];
      for (let si = 1; si < starCount; si++) {
        const cSpec = pickSpectralClass(starRng);
        const cTemp = Math.round(cSpec.tempMin + starRng() * (cSpec.tempMax - cSpec.tempMin));
        const cRad = Number(Math.min(radiusSolar * 0.82, cSpec.radiusMin + starRng() * (cSpec.radiusMax - cSpec.radiusMin)).toFixed(2));
        stars.push({
          id: sId + '-STAR-' + letters[si - 1], name: starName + ' ' + letters[si - 1],
          spectralClass: cSpec.cls, temperatureK: cTemp, radiusSolar: Math.max(0.28, cRad), color: cSpec.color, coronaColor: cSpec.corona,
          separationAU: Number((0.06 + si * 0.08 + starRng() * 0.09).toFixed(3)),
          orbitPhase: Number((starRng() * FULL_TURN).toFixed(3)),
          orbitTilt: Number(((starRng() - 0.5) * 0.28).toFixed(3)),
          orbitalPeriodDays: Number((14 + si * 28 + starRng() * 35).toFixed(1)),
          luminosity: Number((0.35 + starRng() * 0.45).toFixed(2))
        });
      }

      // Habitable zone from total luminosity: inner 0.95·√L, outer 1.67·√L (AU).
      let L = 0;
      for (let k = 0; k < stars.length; k++) L += luminosityOf(stars[k].radiusSolar, stars[k].temperatureK) * (k ? stars[k].luminosity : 1);
      const hzInner = 0.95 * Math.sqrt(L), hzOuter = 1.67 * Math.sqrt(L);
      for (let i = 0; i < planets.length; i++) {
        const p = planets[i];
        p.inHabitableZone = p.orbitAU >= hzInner && p.orbitAU <= hzOuter;
        p.habitable = p.inHabitableZone && p.worldStyle !== 'crater' && p.radiusKm >= 3200 && p.radiusKm <= 12000;
        if (p.habitable) { p.worldStyle = 'lush'; p.hasOcean = true; p.atmosphereComposition = HABITABLE_ATMOSPHERE_COMPOSITION; }
      }

      return {
        tier: 'star-system', id: sId, galaxyId: ref.galaxyId || String(sId).split('-S')[0], name: starName,
        star: stars[0], stars, planets, asteroidBelts, comets,
        habitableZone: { innerAU: Number(hzInner.toFixed(3)), outerAU: Number(hzOuter.toFixed(3)), luminosity: Number(L.toFixed(4)) },
        seed: sSeed
      };
    });
  }

  /* ── Tier 5 ── */
  function findPlanet(worldId) {
    const s = String(worldId);
    const m = s.match(/^(.*-S\d+)-P\d+/);
    if (!m) return null;
    const sys = generateStarSystem(m[1]);
    if (!sys) return null;
    const pid = s.replace(/-M\d+$/, '');
    return sys.planets.find(function (p) { return p.id === pid; }) || null;
  }
  // Ported from Radical Deepscale Visible Universe Engine (hierarchy.js generateWorldDetail + authoring.js habitable tables).
  function generateWorldProfile(planetRef) {
    if (planetRef == null) return null;
    const wId = typeof planetRef === 'string' ? planetRef : planetRef.id;
    if (typeof wId !== 'string') return null;
    const known = findPlanet(wId.toUpperCase());
    if (!known) return null; // unknown world id: reject
    return lruCached(_worldLRU, 'world:' + known.id, LRU_WORLDS, function () {
      const ref = known;
      const wSeed = ref.seed || hashString(_seed + ':world:' + wId, baseSeed());
      const rng = mulberry32(wSeed);
      const worldStyle = WORLD_STYLES.indexOf(ref.worldStyle) >= 0 ? ref.worldStyle : WORLD_STYLES[Math.floor(rng() * WORLD_STYLES.length)];
      const palette = STYLE_PALETTES[worldStyle];
      const radiusKm = ref.radiusKm || Math.round(3200 + rng() * 8200);
      const hasOcean = ref.hasOcean != null ? !!ref.hasOcean : (worldStyle === 'lush' || worldStyle === 'ice');
      const pressureAtm = ref.pressureAtm != null ? ref.pressureAtm : (worldStyle === 'crater' ? 0 : 0.85);
      const habitable = !!ref.habitable || (worldStyle === 'lush' && pressureAtm > 0.5 && hasOcean);
      return {
        tier: 'world', id: wId, name: ref.name || wId, worldStyle, palette: Object.assign({}, palette),
        radiusKm, circumferenceKm: radicalCircumference(radiusKm * 2),
        gravityMs2: ref.gravityMs2 != null ? ref.gravityMs2 : Number(((radiusKm / 6371) * 9.81).toFixed(2)),
        seaLevelNorm: hasOcean ? (worldStyle === 'lush' ? 0.0 : -0.06) : -1.0,
        hasOcean, orbitAU: ref.orbitAU == null ? 1 : ref.orbitAU,
        moons: Array.isArray(ref.moons) ? ref.moons.length : 0,
        atmosphere: {
          enabled: pressureAtm > 0.01 || habitable,
          pressureAtm: habitable && ref.habitable ? 1.0 : pressureAtm,
          composition: habitable ? HABITABLE_ATMOSPHERE_COMPOSITION : styleComposition(worldStyle),
          rayleighColor: habitable ? STYLE_PALETTES.lush.atmoColor : palette.atmoColor,
          cloudColor: palette.cloudColor
        },
        vegetationDensity: habitable ? 0.78 : worldStyle === 'lush' ? 0.65 : worldStyle === 'mesa' ? 0.18 : 0,
        flora: habitable ? STYLE_PALETTES.lush.flora : palette.flora,
        inHabitableZone: !!ref.inHabitableZone,
        habitable, seed: wSeed
      };
    });
  }

  /* ── JOTS chart adapters (GALAXY_DB-compatible, never persisted) ── */
  const STAR_TYPE = { O: 'O blue giant', B: 'B blue giant', A: 'A white', F: 'F white', G: 'G yellow', K: 'K orange', M: 'M red dwarf' };
  const STYLE_BODY = {
    lush: { t: 'Habitable', col: 0x2a7a44, land: true, grav: 1.0 },
    mesa: { t: 'Desert', col: 0xcaa050, land: true, grav: 0.7 },
    ice: { t: 'Ice', col: 0xaaccdd, land: true, grav: 0.5 },
    crater: { t: 'Rocky', col: 0x9c7a5a, land: true, grav: 0.38 },
    volcanic: { t: 'Volcanic', col: 0xaa3322, land: true, grav: 0.9 }
  };
  function toChart(sys, galTravelId) {
    const bodies = sys.planets.map(function (p) {
      const sb = STYLE_BODY[p.worldStyle] || STYLE_BODY.crater;
      return {
        name: p.name, type: p.habitable ? 'Habitable' : sb.t, color: p.habitable ? 0x2a7a44 : sb.col,
        landable: sb.land, gravity: Number((p.gravityMs2 / 9.81).toFixed(2)),
        orbitR: Number((p.orbitAU * 0.18).toFixed(3)), radius: Number(clamp(p.radiusKm / 6371, 0.4, 2.6).toFixed(2)),
        hasRings: !!p.hasRings, moons: p.moons.length, hasAtm: p.pressureAtm > 0.05 || !!p.habitable,
        habitable: !!p.habitable, worldStyle: p.worldStyle, vuId: p.id
      };
    });
    return {
      name: sys.name, starType: STAR_TYPE[sys.star.spectralClass] || 'G yellow', starK: sys.star.temperatureK,
      bodies, seed: sys.seed >>> 0, ang: (sys.seed % 1000) / 1000 * FULL_TURN, rad: 0.2 + ((sys.seed >>> 10) % 750) / 1000,
      vu: true, vuId: sys.id, vuGalaxy: galTravelId, starCount: sys.stars.length
    };
  }

  /* ── Cached lookup helpers ── */
  function getClusterCatalog() {
    return cached('clusterCatalog', function () {
      const ov = generateUniverseOverview();
      return ov.clusters.map(function (cl) {
        const q = generateQuadrant(cl.cellId);
        return { id: cl.id, cellId: cl.cellId, name: cl.name, pos: cl.pos, density: cl.density, radius: cl.radius, hue: cl.hue, galaxyCount: q.galaxies.length };
      });
    });
  }
  function getClusterGalaxies(cellId) { const q = generateQuadrant(cellId); return q ? q.galaxies : []; }
  // GALAXY_DB-compatible: { id, name, systems:[chart], seededFrom }
  function getGalaxySystems(galaxyId) {
    const g = generateGalaxy(galaxyId);
    if (!g) return null;
    return lruCached(_chartLRU, 'chart:' + g.id, LRU_GALAXIES, function () {
      return { id: g.travelId, name: g.name, systems: g.starSystems.map(function (s) { return toChart(generateStarSystem(s), g.travelId); }), seededFrom: _seed, vu: true };
    });
  }
  function getSystemDef(systemId) { return generateStarSystem(systemId); }
  function findSystemByName(galaxyId, name) {
    const g = getGalaxySystems(galaxyId);
    if (!g) return null;
    return g.systems.find(function (s) { return s.name === name; }) || null;
  }
  function galaxyName(galaxyId) {
    if (!isProceduralGalaxy(galaxyId)) return null;
    const g = findGalaxy(galaxyId);
    return g ? g.name : null;
  }
  // Bounded, cached list of habitable worlds across the procedural clusters.
  function getHabitableWorlds(limit) {
    const lim = limit > 0 ? limit : 12;
    return cached('habitable:' + lim, function () {
      const out = [];
      const clusters = getClusterCatalog();
      for (let c = 0; c < clusters.length && out.length < lim; c++) {
        const gals = getClusterGalaxies(clusters[c].cellId);
        for (let gi = 0; gi < gals.length && out.length < lim; gi++) {
          const gal = generateGalaxy(gals[gi]);
          const charts = getGalaxySystems(gal.travelId).systems;
          for (let si = 0; si < gal.starSystems.length && out.length < lim; si++) {
            const sys = generateStarSystem(gal.starSystems[si]);
            for (let pi = 0; pi < sys.planets.length && out.length < lim; pi++) {
              const p = sys.planets[pi];
              if (!p.habitable) continue;
              out.push({ id: p.id, name: p.name, systemId: sys.id, systemName: sys.name, galaxyId: gal.travelId, galaxyName: gal.name, clusterId: clusters[c].id, orbitAU: p.orbitAU, profile: generateWorldProfile(p), chart: charts[si] });
            }
          }
        }
      }
      return out;
    });
  }
  // Galaxy-map placements: one representative galaxy per cluster, parked in the deep field
  // beyond the Local Group (|p| > 90 000 map units) so canonical markers never move.
  function getMapGalaxies(limit) {
    const lim = limit > 0 ? limit : 16;
    return cached('map:' + lim, function () {
      const out = [];
      const clusters = getClusterCatalog();
      for (let c = 0; c < clusters.length && out.length < lim; c++) {
        const gals = getClusterGalaxies(clusters[c].cellId);
        if (!gals.length) continue;
        const g = gals[0];
        const cp = clusters[c].pos;
        let x = cp[0] * 260000, y = cp[1] * 260000, z = cp[2] * 260000;
        const d = Math.hypot(x, y, z);
        if (d < 120000) { const k = 120000 / Math.max(d, 1); x *= k; y *= k; z *= k; if (d < 1) { x = 120000; } }
        const type = g.type === 'elliptical' ? 'elliptical' : g.type === 'irregular' ? 'irregular' : 'spiral';
        const hex = type === 'elliptical' ? (g.coreColor || '#ffe6c0') : type === 'irregular' ? (g.armColor || '#c8d4ff') : (g.armColor || '#9fb6ff');
        const col = parseInt(String(hex).replace('#', ''), 16);
        out.push({ id: g.travelId, name: g.name, clusterId: clusters[c].id, clusterName: clusters[c].name, x, y, z, r: 700 + g.diameterKly * 6, type, arms: g.arms || 2, tilt: g.tilt[0], c: Number.isFinite(col) ? col : 0x9fb6ff, dist: 'Deep field · ' + clusters[c].name });
      }
      return out;
    });
  }

  const API = {
    FULL_TURN, radicalCircumference, HABITABLE_ATMOSPHERE_COMPOSITION, WORLD_STYLES, SPECTRAL_CLASSES, STYLE_PALETTES,
    DEFAULT_SEED, setSeed, getSeed: function () { return _seed; },
    generateUniverseOverview, generateQuadrant, generateGalaxy, generateStarSystem, generateWorldProfile,
    getClusterCatalog, getClusterGalaxies, getGalaxySystems, getSystemDef, getHabitableWorlds, getMapGalaxies, cacheStats,
    findSystemByName, galaxyName, isProceduralGalaxy, isCanonicalSystem
  };
  root.DMUniverse = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
