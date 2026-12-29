// ui/dm-boot-fit.js — Staged shader pre-warm & stretch-free mobile canvas sizing.
// Ported from dartsolarpunk/coral (src/main.js, src/core/pipeline.js, commit f9e25ee)
// with WebGPURenderer + WebGL2/Safari fallback guards for Journey of the Skyboard.
(function (W) {
  'use strict';

  /** Yield one macrotask so the splash/title screen can paint between heavy boot stages. */
  function breathe() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function nextFrames(n) {
    let count = Math.max(0, n | 0);
    if (count === 0) return Promise.resolve();
    const raf = typeof W.requestAnimationFrame === 'function'
      ? W.requestAnimationFrame.bind(W)
      : (cb) => setTimeout(cb, 16);
    return new Promise((resolve) => {
      const step = () => {
        if (--count <= 0) resolve();
        else raf(step);
      };
      raf(step);
    });
  }

  /**
   * Safe shader/pipeline pre-warm across WebGPURenderer and WebGL2/Safari fallback.
   * Ported from dartsolarpunk/coral (src/main.js compileAsync + 2-frame pre-warm).
   * - Never hangs boot: races compileAsync against opts.timeoutMs (default 1500 ms).
   * - Never throws on Safari/WebGL2 where compileAsync may be absent or return non-thenable.
   * - Optional targetScene (3-arg compileAsync) and post-compile rAF frames.
   */
  function prewarm(renderer, sceneOrObj, camera, opts) {
    const o = opts || {};
    const timeoutMs = typeof o.timeoutMs === 'number' ? o.timeoutMs : 1500;
    const frames = typeof o.frames === 'number' ? o.frames : 0;
    const targetScene = o.targetScene || null;
    if (!renderer || !sceneOrObj || !camera) return Promise.resolve(false);

    let p = null;
    try {
      if (typeof renderer.compileAsync === 'function') {
        p = targetScene
          ? renderer.compileAsync(sceneOrObj, camera, targetScene)
          : renderer.compileAsync(sceneOrObj, camera);
      } else if (typeof renderer.compile === 'function') {
        // WebGL2 / Safari fallback when compileAsync is unavailable
        if (targetScene) renderer.compile(sceneOrObj, camera, targetScene);
        else renderer.compile(sceneOrObj, camera);
        p = Promise.resolve();
      }
    } catch (_) {
      p = null;
    }

    const work = Promise.resolve(p).catch(() => {});
    const raced = timeoutMs > 0
      ? Promise.race([work, new Promise((r) => setTimeout(r, timeoutMs))])
      : work;

    return frames > 0 ? raced.then(() => nextFrames(frames)).then(() => true) : raced.then(() => true);
  }

  /**
   * Stretch-free canvas fit helper (zero allocations when unchanged).
   * Ported from dartsolarpunk/coral (src/core/pipeline.js fit(), commit f9e25ee).
   */
  function fit(renderer, camera, state, maxDpr) {
    if (!renderer || !renderer.domElement) return false;
    const c = renderer.domElement;
    const w0 = c.clientWidth || W.innerWidth || 0;
    const h0 = c.clientHeight || W.innerHeight || 0;
    if (w0 < 2 || h0 < 2) return false;
    const dpr = W.devicePixelRatio || 1;
    const cap = maxDpr > 0 ? Math.min(dpr, maxDpr) : dpr;
    if (state && state.w === w0 && state.h === h0 && state.dpr === cap) return false;
    if (state) { state.w = w0; state.h = h0; state.dpr = cap; }
    try {
      renderer.setPixelRatio(cap);
      renderer.setSize(w0, h0, false);
      if (camera && 'aspect' in camera) {
        camera.aspect = w0 / h0;
        camera.updateProjectionMatrix();
      }
    } catch (_) {
      return false;
    }
    return true;
  }

  /**
   * Watch a canvas for genuine layout/orientation/DPR changes without per-frame layout reads.
   * Ported from dartsolarpunk/coral (commit f9e25ee) + Android Chrome toolbar jitter guard:
   * - ResizeObserver catches late iOS home-screen PWA orientation settles with zero rAF layout reads.
   * - Ignores tiny <= jitterPx height-only perturbations from Android Chrome's dynamic toolbar
   *   unless orientation or DPR changed.
   */
  function watchCanvas(canvas, onChange, opts) {
    if (!canvas || typeof onChange !== 'function') return () => {};
    const o = opts || {};
    const jitterPx = typeof o.jitterPx === 'number' ? o.jitterPx : 2;
    let lastW = 0, lastH = 0, lastDpr = 0, lastPortrait = null;
    let settleTimers = [];

    const check = (force) => {
      const w = canvas.clientWidth || W.innerWidth || 0;
      const h = canvas.clientHeight || W.innerHeight || 0;
      if (w < 10 || h < 10) return;
      const dpr = W.devicePixelRatio || 1;
      const portrait = h >= w;
      if (!force && lastW > 0 && lastH > 0) {
        const dw = Math.abs(w - lastW);
        const dh = Math.abs(h - lastH);
        if (dpr === lastDpr && portrait === lastPortrait && dw <= jitterPx && dh <= jitterPx) return;
      }
      lastW = w; lastH = h; lastDpr = dpr; lastPortrait = portrait;
      onChange(w, h, dpr);
    };

    const scheduleSettle = () => {
      for (let i = 0; i < settleTimers.length; i++) clearTimeout(settleTimers[i]);
      settleTimers = [140, 420, 900].map((ms) => setTimeout(() => check(false), ms));
    };

    let ro = null;
    if (typeof W.ResizeObserver === 'function') {
      try {
        ro = new W.ResizeObserver(() => check(false));
        ro.observe(canvas);
      } catch (_) { ro = null; }
    }
    const onOrient = () => { check(false); scheduleSettle(); };
    W.addEventListener('orientationchange', onOrient);
    if (W.visualViewport) {
      try { W.visualViewport.addEventListener('resize', onOrient); } catch (_) {}
    }

    return function dispose() {
      for (let i = 0; i < settleTimers.length; i++) clearTimeout(settleTimers[i]);
      settleTimers.length = 0;
      if (ro) { try { ro.disconnect(); } catch (_) {} ro = null; }
      W.removeEventListener('orientationchange', onOrient);
      if (W.visualViewport) {
        try { W.visualViewport.removeEventListener('resize', onOrient); } catch (_) {}
      }
    };
  }

  W.DMBootFit = { breathe, prewarm, fit, watchCanvas };
})(typeof window !== 'undefined' ? window : globalThis);
