/* dm-graphics.js — JOTS HUD: Coral-adapted graphics menus.
 *
 * Layout adapted from dartsolarpunk/coral (src/game/hud.js settings sheet + src/game/hud.css.js
 * ".sheet / .row / .seg / .sw" rules, and the src/core/ctx.js TIERS quality ladder):
 *   - a right-edge sheet with a header + close button, cyan section headings (Picture, Lighting,
 *     Scene, Advanced), label/control rows, and segmented button groups (aria-pressed) for
 *     Graphics (Auto / Low / Medium / High / Ultra) and Resolution;
 *   - Coral persists its sheet in one localStorage record; JOTS keeps its own device record
 *     (dm_gfx_v2, via saveGfxChoice) — no new storage key is written here.
 *
 * Two views over ONE state (window.GFX + STATE.settings):
 *   - #dmg-quick     Quick Graphics / Resolution sheet, opened from the main menu's GRAPHICS button
 *                    (and from a small GRAPHICS entry that appears only where that button is hidden:
 *                    portrait phones and short landscape phones). Applies immediately.
 *   - #settings-modal  the existing Advanced "Graphics & Render" settings, regrouped into the same
 *                    Coral sections with segmented Graphics / Resolution controls. Its selects and
 *                    checkboxes keep their ids, so openSettings() / applySettings() are unchanged;
 *                    changes still apply on APPLY & CLOSE, as before.
 * Every control drives an existing JOTS knob (preset, resScale, dynamicRes, sharp, shadows,
 * envReflections, caustics, fakeGI, STATE.settings.*). Nothing new is invented.
 *
 * Hook for other lanes (Perf / Engine / Watcher):
 *   window.DMGraphics = {
 *     version, presets, resolutions,
 *     get()                       -> {preset, resolved, resScale, autoBalance, sharp, shadows, reflections, caustics, gi, particles}
 *     setPreset(name)             -> applies + saves + live-applies (same path as the graphics setup screen)
 *     setResolution(scale)        -> applies + saves + live-applies (same path as Settings > Resolution Scale)
 *     setAutoBalance(bool), setSharp(bool)
 *     openQuick(), closeQuick(), toggleQuick(), openAdvanced()
 *   }
 *   window event 'dmgraphics'  detail = get() + {source}. Fired only when a value changes, never per frame.
 * Event-driven only: no requestAnimationFrame, no setInterval, no per-frame DOM writes.
 * Flat DOM only. Does not touch sticks, fly-in, seeds, saves, anchoring or sign-in.
 */
(function () {
  'use strict';
  if (window.DMGraphics) return;

  var PRESETS = [['auto', 'Auto'], ['low', 'Low'], ['medium', 'Mid'], ['high', 'High'], ['ultra', 'Ultra']];
  var RES = [[0.5, '50%'], [0.65, '65%'], [0.8, '80%'], [1, '100%']];
  var quick = null, quickBuilt = false, lastSig = '';

  function G() { return window.GFX || null; }
  function S() { try { return (typeof STATE !== 'undefined' && STATE && STATE.settings) || null; } catch (e) { return null; } }
  function resolved() { try { return typeof resolvePreset === 'function' ? resolvePreset() : (G() && G().preset); } catch (e) { return G() ? G().preset : ''; } }
  function pct(v) { return Math.round(v * 100) + '%'; }
  // The scale the renderer actually uses. Native / Sharp holds Low's 0.7 default at 0.85 (same as Mid),
  // so the menu must not advertise 70% when the frame is drawn at 85%.
  function shownScale() {
    var g = G(); if (!g) return 1;
    var rs = +g.resScale || 1;
    if (g.sharp !== false && g.preset !== 'custom' && Math.abs(rs - 0.7) < 1e-6) {
      var lo = false; try { lo = resolved() === 'low'; } catch (e) {}
      if (lo) rs = 0.85;
    }
    return rs;
  }
  function tierNote(d) {
    var t = d.preset === 'auto' ? d.resolved : d.preset;
    if (t === 'low') return 'LIGHT SHADOWS · BASIC TEXTURES';
    if (t === 'medium') return 'BALANCED SHADOWS · REFLECTIONS';
    if (t === 'high' || t === 'ultra') return 'FULL FOLIAGE SHADOWS · HIGHEST TEXTURES';
    return '';
  }

  function get() {
    var g = G() || {}, s = S() || {};
    return {
      preset: g.preset || 'auto', resolved: resolved(), resScale: +g.resScale || 1,
      autoBalance: g.preset === 'auto' || g.dynamicRes !== false, sharp: g.sharp !== false,
      shadows: !!g.shadows, reflections: !!g.envReflections, caustics: !!g.caustics, gi: !!g.fakeGI,
      particles: s.particles
    };
  }
  function sig(d) { return [d.preset, d.resolved, d.resScale, d.autoBalance, d.sharp, d.shadows, d.reflections, d.caustics, d.gi, d.particles].join('|'); }

  function live() {
    try { if (typeof applyGraphicsLive === 'function') applyGraphicsLive(); } catch (e) { console.warn('graphics live:', e); }
  }
  function save() { try { if (typeof saveGfxChoice === 'function') saveGfxChoice(); } catch (e) {} }
  function mirror() {
    var g = G(), s = S(); if (!g || !s) return;
    s.gfxQuality = g.preset; s.resScale = g.resScale; s.shadows = g.shadows; s.reflections = g.envReflections; s.caustics = g.caustics; s.gi = g.fakeGI;
  }

  // ── setters: each mirrors the matching branch of applySettings() / applyGfxScreen() ──
  function setPreset(name) {
    var g = G(); if (!g) return get();
    name = String(name || 'auto');
    if (name !== 'custom' && !PRESETS.some(function (p) { return p[0] === name; })) return get();
    if (g.preset !== name) {
      g.preset = name; g.runtimeTier = null;
      if (name !== 'custom') { try { applyPreset(name); } catch (e) { console.warn('preset:', e); } }
      mirror(); save(); live();
    }
    changed('preset');
    return get();
  }
  function setResolution(scale) {
    var g = G(); if (!g) return get();
    var rs = parseFloat(scale);
    if (!(rs > 0) || rs > 2) return get();
    if (g.resScale !== rs) {
      g.resScale = rs;
      // same live path as Settings > Resolution Scale: reset the dynamic-resolution state, then a real setSize()
      try {
        var r = (typeof flightRenderer !== 'undefined') ? flightRenderer : null;
        if (r) { r._dr = null; r.setPixelRatio(effectivePixelRatio()); r.setSize(window.innerWidth, window.innerHeight); }
      } catch (e) {}
      mirror(); save(); live();
    }
    changed('resolution');
    return get();
  }
  function setAutoBalance(on) {
    var g = G(); if (!g) return get();
    if (g.preset !== 'auto') {
      var v = !!on;
      if ((g.dynamicRes !== false) !== v) {
        g.dynamicRes = v;
        try { var r = (typeof flightRenderer !== 'undefined') ? flightRenderer : null; if (r) r._dr = null; } catch (e) {}
        save(); live();
      }
    }
    changed('autobalance');
    return get();
  }
  function setSharp(on) {
    var g = G(); if (!g) return get();
    var v = !!on;
    if ((g.sharp !== false) !== v) {
      g.sharp = v;
      try { var r = (typeof flightRenderer !== 'undefined') ? flightRenderer : null; if (r) { r._dr = null; r.setPixelRatio(effectivePixelRatio()); r.setSize(window.innerWidth, window.innerHeight); } } catch (e) {}
      save(); live();
    }
    changed('sharp');
    return get();
  }

  // ── change notification (event-driven) ──
  function changed(source) {
    var d = get(), s = sig(d);
    paintQuick();
    paintAdvanced();
    if (s === lastSig) return;
    lastSig = s;
    d.source = source || 'sync';
    try { window.dispatchEvent(new CustomEvent('dmgraphics', { detail: d })); } catch (e) {}
  }
  function syncFromState(source) { changed(source); }

  // ── small DOM helpers ──
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function seg(name, opts, onPick) {
    var s = el('div', 'dmg-seg'); s.setAttribute('role', 'group'); s.setAttribute('aria-label', name); s.dataset.dmg = name;
    opts.forEach(function (o) {
      var b = el('button', '', o[1]); b.type = 'button'; b.dataset.v = String(o[0]); b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', function () { onPick(o[0]); });
      s.appendChild(b);
    });
    return s;
  }
  function paintSeg(s, value, numeric) {
    if (!s) return;
    var kids = s.children, hit = false;
    for (var i = 0; i < kids.length; i++) {
      var v = kids[i].dataset.v, on = numeric ? Math.abs(parseFloat(v) - value) < 1e-6 : v === String(value);
      if (on) hit = true;
      kids[i].classList.toggle('on', on); kids[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    // a preset-driven scale (Low 70 %, Medium 85 %) or the 125 % super-sample: show it as its own lit chip
    var extra = s.querySelector('.dmg-extra');
    if (numeric && !hit && value > 0) {
      if (!extra) { extra = el('button', 'dmg-extra', ''); extra.type = 'button'; extra.disabled = true; s.appendChild(extra); }
      extra.textContent = pct(value); extra.dataset.v = String(value); extra.classList.add('on'); extra.setAttribute('aria-pressed', 'true');
    } else if (extra) extra.remove();
  }
  function row(label, sub, control) {
    var r = el('div', 'dmg-row'), t = el('div', 'dmg-txt', '<span class="dmg-lbl">' + label + '</span>' + (sub ? '<span class="dmg-sub">' + sub + '</span>' : ''));
    r.appendChild(t); if (control) r.appendChild(control); return r;
  }
  function sw(label, onChange) {
    var b = el('button', 'dmg-sw', '<span class="dmg-knob"></span>'); b.type = 'button'; b.setAttribute('role', 'switch'); b.setAttribute('aria-label', label); b.setAttribute('aria-checked', 'false');
    b.addEventListener('click', function () { if (!b.disabled) onChange(b.getAttribute('aria-checked') !== 'true'); });
    return b;
  }
  function paintSw(b, on, disabled) { if (!b) return; b.setAttribute('aria-checked', on ? 'true' : 'false'); b.disabled = !!disabled; }

  // ── Quick Graphics sheet ──
  function buildQuick() {
    if (quickBuilt) return;
    quickBuilt = true;
    quick = el('div', 'dmg-sheet'); quick.id = 'dmg-quick'; quick.hidden = true;
    quick.setAttribute('role', 'dialog'); quick.setAttribute('aria-modal', 'false'); quick.setAttribute('aria-label', 'Quick graphics and resolution');
    var head = el('header', 'dmg-head', '<h2>QUICK GRAPHICS</h2>');
    var x = el('button', 'dmg-close', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Close quick graphics'); x.addEventListener('click', closeQuick);
    head.appendChild(x); quick.appendChild(head);
    quick.appendChild(el('p', 'dmg-now', ''));
    quick.appendChild(el('h3', '', 'Picture'));
    quick.appendChild(row('Graphics', 'Auto picks for this device and keeps 30 fps', seg('Graphics', PRESETS, function (v) { setPreset(v); })));
    quick.appendChild(row('Resolution', 'Lower = faster', seg('Resolution', RES, function (v) { setResolution(v); })));
    var ab = sw('Auto balance', function (v) { setAutoBalance(v); }); ab.dataset.dmg = 'autobal';
    quick.appendChild(row('Auto balance', 'Eases resolution only when frames run slow', ab));
    var sh = sw('Native / Sharp', function (v) { setSharp(v); }); sh.dataset.dmg = 'sharp';
    quick.appendChild(row('Native / Sharp', 'Full device resolution', sh));
    var adv = el('button', 'dmg-wide', 'ADVANCED GRAPHICS ⚙'); adv.type = 'button';
    adv.addEventListener('click', function () { closeQuick(); openAdvanced(); });
    var full = el('button', 'dmg-wide dmg-quiet', 'GRAPHICS SETUP (PRESETS)'); full.type = 'button';
    full.addEventListener('click', function () { closeQuick(); try { showGfxScreen(true); } catch (e) {} });
    var done = el('button', 'dmg-wide dmg-done', 'DONE'); done.type = 'button'; done.addEventListener('click', closeQuick);
    quick.appendChild(adv); quick.appendChild(full); quick.appendChild(done);
    document.body.appendChild(quick);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && quick && !quick.hidden) closeQuick(); });
  }
  function paintQuick() {
    if (!quickBuilt || !quick) return;
    var d = get();
    paintSeg(quick.querySelector('.dmg-seg[data-dmg="Graphics"]'), d.preset, false);
    paintSeg(quick.querySelector('.dmg-seg[data-dmg="Resolution"]'), shownScale(), true);
    paintSw(quick.querySelector('[data-dmg="autobal"]'), d.autoBalance, d.preset === 'auto');
    paintSw(quick.querySelector('[data-dmg="sharp"]'), d.sharp, false);
    var now = quick.querySelector('.dmg-now');
    var label = d.preset === 'medium' ? 'MID' : String(d.preset).toUpperCase();
    var resolvedLabel = d.resolved === 'medium' ? 'MID' : String(d.resolved).toUpperCase();
    var txt = (d.preset === 'auto' ? 'AUTO → ' + resolvedLabel : label) + ' · RESOLUTION ' + pct(shownScale());
    if (d.preset === 'custom') txt = 'CUSTOM · RESOLUTION ' + pct(shownScale());
    var note = tierNote(d);
    if (note) txt += ' · ' + note;
    if (now && now.textContent !== txt) now.textContent = txt;
  }
  function openQuick() {
    buildQuick();
    try { if (typeof releaseMouseLook === 'function') releaseMouseLook(); } catch (e) {}
    try { var sm = document.getElementById('settings-modal'); if (sm) sm.classList.remove('open'); } catch (e) {}
    quick.hidden = false;
    // next frame-free reveal: class added synchronously, CSS handles the slide
    quick.classList.add('open');
    document.body.classList.add('dmg-quick-open');
    paintQuick();
    var f = quick.querySelector('.dmg-close'); if (f) try { f.focus({ preventScroll: true }); } catch (e) {}
  }
  function closeQuick() {
    if (!quick) return;
    quick.classList.remove('open'); quick.hidden = true;
    document.body.classList.remove('dmg-quick-open');
  }
  function toggleQuick() { if (quick && !quick.hidden) closeQuick(); else openQuick(); }
  function openAdvanced() { try { if (typeof openSettings === 'function') openSettings(); } catch (e) {} }

  // ── Advanced settings (#settings-modal): Coral sections + segmented controls, same ids underneath ──
  var SECTIONS = [
    ['Picture', ['set-quality', 'set-detect-sub', 'set-autobal', 'set-sharp', 'set-resscale']],
    ['Lighting', ['set-shadows', 'set-reflections', 'set-caustics', 'set-gi', 'set-bloom', 'set-bloom-intensity']],
    ['Scene', ['set-stars', 'set-dust', 'set-galaxyband', 'set-particles', 'set-fov', 'set-textures', 'set-motion']],
    ['Advanced', ['set-trueatmo', 'set-mctest', 'set-dart-speed', 'set-chardebug']]
  ];
  function rowOf(id) { var e = document.getElementById(id); return e ? e.closest('.setting-row') : null; }
  function adaptAdvanced() {
    var modal = document.getElementById('settings-modal'); if (!modal || modal.dataset.dmg === '1') return;
    var box = modal.querySelector('.modal-box'); if (!box) return;
    modal.dataset.dmg = '1'; modal.classList.add('dmg-adv');
    SECTIONS.forEach(function (sec) {
      var first = null;
      for (var i = 0; i < sec[1].length && !first; i++) first = rowOf(sec[1][i]);
      if (!first) return;
      var h = el('h3', 'dmg-h3', sec[0]); h.dataset.dmgSection = sec[0];
      first.parentNode.insertBefore(h, first);
    });
    // segmented Graphics / Resolution in front of the original selects (kept, visually hidden, still the value applySettings reads)
    [['set-quality', 'Graphics', PRESETS, false], ['set-resscale', 'Resolution', RES, true]].forEach(function (c) {
      var sel = document.getElementById(c[0]); if (!sel) return;
      sel.classList.add('dmg-native'); sel.setAttribute('tabindex', '-1'); sel.setAttribute('aria-hidden', 'true');
      var opts = c[2].slice();
      if (!c[3]) opts.push(['custom', 'Custom']);
      var s = seg(c[1], opts, function (v) {
        sel.value = String(v);
        if (sel.value !== String(v)) { var o = document.createElement('option'); o.value = String(v); o.textContent = c[3] ? pct(v) : String(v); sel.appendChild(o); sel.value = String(v); }
        try { sel.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
        paintAdvanced();
      });
      s.classList.add('dmg-adv-seg'); s.dataset.for = c[0];
      sel.parentNode.insertBefore(s, sel);
    });
    // keep the segments in step when something else changes the selects (DETECT NOW, syncSettingsUIFromState)
    modal.addEventListener('change', function () { paintAdvanced(); });
    var foot = box.querySelector('.modal-footer');
    if (foot && !foot.querySelector('.dmg-toquick')) {
      var q = el('button', 'btn dmg-toquick', 'QUICK GRAPHICS'); q.type = 'button';
      q.addEventListener('click', function () { openQuick(); });
      foot.appendChild(q);
    }
  }
  function paintAdvanced() {
    var modal = document.getElementById('settings-modal'); if (!modal || modal.dataset.dmg !== '1') return;
    var q = document.getElementById('set-quality'), r = document.getElementById('set-resscale');
    if (q) paintSeg(modal.querySelector('.dmg-seg[data-for="set-quality"]'), q.value, false);
    if (r) { var rv = parseFloat(r.value); if (Math.abs(rv - 0.7) < 1e-6) rv = shownScale(); paintSeg(modal.querySelector('.dmg-seg[data-for="set-resscale"]'), rv, true); }
    // Custom chip only shown when relevant
    var cs = modal.querySelector('.dmg-seg[data-for="set-quality"] button[data-v="custom"]');
    if (cs) cs.hidden = !(q && q.value === 'custom');
  }

  // ── main-menu entry where the GRAPHICS mini button is hidden by the phone layouts ──
  function addMenuEntry() {
    var stack = document.querySelector('#mm-left .mm-stack'); if (!stack || document.getElementById('mm-quick-gfx')) return;
    var b = el('button', 'menu-btn dmg-menu-entry', '<span class="mb-ico">🖥</span>GRAPHICS'); b.type = 'button'; b.id = 'mm-quick-gfx';
    b.title = 'Quick graphics & resolution';
    b.addEventListener('click', openQuick);
    var settings = stack.querySelector('.menu-btn[onclick="openSettings()"]');
    if (settings && settings.nextSibling) stack.insertBefore(b, settings.nextSibling); else stack.appendChild(b);
  }

  function wrap(name, source) {
    var f = window[name]; if (typeof f !== 'function' || f._dmg) return;
    var w = function () { var out = f.apply(this, arguments); try { syncFromState(source); } catch (e) {} return out; };
    w._dmg = true; window[name] = w;
  }

  // Map-level / temple / journal audit: leaving the flight screen (MENU, Articren, Builder) closes the in-game
  // dialogs that live on <body>, so their timers stop (the Bird Temple hub map refreshes every 300 ms while open) and
  // RESUME GAME never comes back under a stale dialog. The CSS above hides them meanwhile. Event-driven: one
  // MutationObserver on the attribute goScreen() stamps; nothing runs per frame.
  function watchScreen() {
    if (!window.MutationObserver || !document.body) return;
    var last = document.body.getAttribute('data-dm-screen');
    new MutationObserver(function () {
      var now = document.body.getAttribute('data-dm-screen');
      if (now === last) return;
      var wasFlight = last === 'flight'; last = now;
      if (!wasFlight || now === 'flight') return;
      try { var th = document.getElementById('temple-hub-modal'); if (th && th.classList.contains('open') && typeof closeTempleHub === 'function') closeTempleHub(); } catch (e) {}
      try { var ag = document.getElementById('altar-game-modal'); if (ag && ag.classList.contains('open') && typeof closeAltarGame === 'function') closeAltarGame(); } catch (e) {}
      try { if (window.DMJournal && DMJournal.isOpen && DMJournal.isOpen()) DMJournal.close(); } catch (e) {}
      try { var sm = document.getElementById('settings-modal'); if (sm) sm.classList.remove('open'); } catch (e) {}
      try { closeQuick(); } catch (e) {}
    }).observe(document.body, { attributes: true, attributeFilter: ['data-dm-screen'] });
  }


  // High / Ultra: foliage and grass both cast and receive shadows, and textures use the highest filtering.
  // Runs only when graphics change (dm:gfx) or a world scene is first seen — never per frame.
  function fullDetail() {
    var t = resolved();
    if (t === 'high' || t === 'ultra') return true;
    var g = G();
    return t === 'custom' && !!g && (g.shadowSize || 0) >= 2048;
  }
  function birdTemple(o) {
    for (var n = o; n; n = n.parent) {
      var nm = n.name || '';
      if (/bird.?temple|^BT[_I]/i.test(nm)) return true;
    }
    return false;
  }
  function markFoliage(o, full) {
    if (!o || birdTemple(o)) return;
    var col = o.userData && o.userData.col;
    var foliage = col && (col.mat === 'foliage' || col.mat === 'wood');
    var canopy = o.name === 'JOTS_FarCanopy';
    var scatter = typeof o.name === 'string' && o.name.indexOf('scatter:') === 0;
    if (!foliage && !canopy && !scatter) return;
    if (o.userData._dmgCast0 === undefined) { o.userData._dmgCast0 = !!o.castShadow; o.userData._dmgRecv0 = !!o.receiveShadow; }
    if (full) {
      if (!canopy) o.castShadow = true;          // far canopy stays a non-caster (distance impostor)
      o.receiveShadow = true;
      if (o.userData._cs0 !== undefined && !canopy) o.userData._cs0 = true;
    } else {
      o.castShadow = o.userData._dmgCast0;
      o.receiveShadow = o.userData._dmgRecv0;
      if (o.userData._cs0 !== undefined) o.userData._cs0 = o.userData._dmgCast0;
    }
  }
  function markTextures(o, full) {
    if (!o || !o.isMesh || !o.material || birdTemple(o)) return;
    var mats = Array.isArray(o.material) ? o.material : [o.material];
    var want = 1;
    try {
      var cap = (typeof flightRenderer !== 'undefined' && flightRenderer && flightRenderer.capabilities) ? flightRenderer.capabilities.getMaxAnisotropy() : 8;
      var g = G();
      want = full ? cap : Math.max(1, (g && g.aniso) || 1);
    } catch (e) { want = full ? 8 : 1; }
    for (var i = 0; i < mats.length; i++) {
      var m = mats[i]; if (!m) continue;
      var keys = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap'];
      for (var k = 0; k < keys.length; k++) {
        var t = m[keys[k]];
        if (!t || !t.isTexture) continue;
        if (t.userData._dmgAniso0 === undefined) t.userData._dmgAniso0 = t.anisotropy || 1;
        var next = full ? Math.max(t.userData._dmgAniso0, want) : t.userData._dmgAniso0;
        if (t.anisotropy !== next) { t.anisotropy = next; t.needsUpdate = true; }
      }
    }
  }
  function syncDetail() {
    var full = fullDetail();
    var scenes = [];
    try { if (typeof flightScene !== 'undefined' && flightScene) scenes.push(flightScene); } catch (e) {}
    try { if (typeof PW !== 'undefined' && PW && PW.scene && scenes.indexOf(PW.scene) < 0) scenes.push(PW.scene); } catch (e) {}
    try { if (typeof surfScene !== 'undefined' && surfScene && scenes.indexOf(surfScene) < 0) scenes.push(surfScene); } catch (e) {}
    for (var i = 0; i < scenes.length; i++) {
      scenes[i].traverse(function (o) { markFoliage(o, full); markTextures(o, full); });
    }
  }
  function init() {
    adaptAdvanced();
    addMenuEntry();
    // the menu GRAPHICS button opens the quick sheet; the full preset setup stays reachable from inside it
    var mini = document.querySelector('#mm-right .mm-mini[onclick="showGfxScreen(true)"]');
    if (mini) { mini.setAttribute('onclick', 'DMGraphics.openQuick()'); mini.title = 'Quick graphics & resolution'; }
    wrap('applySettings', 'advanced');
    wrap('applyGfxScreen', 'setup');
    wrap('openSettings', 'open');
    wrap('loadGfxChoice', 'load');
    lastSig = sig(get());
    paintAdvanced();
    watchScreen();
    // graphics changed elsewhere (account sync across devices fires dm:gfx through applyGraphicsLive)
    window.addEventListener('dm:gfx', function () { syncFromState('dm:gfx'); try { syncDetail(); } catch (e) {} });
    try { syncDetail(); } catch (e) {}
  }

  window.DMGraphics = {
    version: 1, presets: PRESETS.map(function (p) { return p[0]; }), resolutions: RES.map(function (r) { return r[0]; }),
    get: get, setPreset: setPreset, setResolution: setResolution, setAutoBalance: setAutoBalance, setSharp: setSharp,
    openQuick: openQuick, closeQuick: closeQuick, toggleQuick: toggleQuick, openAdvanced: openAdvanced
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
