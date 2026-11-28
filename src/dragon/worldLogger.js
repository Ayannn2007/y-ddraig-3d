/**
 * Full World Telemetry & Ring-Buffer Logger for Project Y Ddraig.
 * Captures SYSTEM, ERROR, WORLD, PERF, and INPUT events with zero NaN leakage
 * and minimal per-frame allocation overhead via throttling + bounded circular storage.
 */

export const LOG_CATEGORIES = Object.freeze({
  SYSTEM: 'SYSTEM',
  ERROR: 'ERROR',
  WORLD: 'WORLD',
  PERF: 'PERF',
  INPUT: 'INPUT',
  GAME: 'GAME',
});

const DEFAULT_MAX_ENTRIES = 5000;

function round3(n) {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
}

function sanitizeValue(val, depth = 0) {
  if (val === null || val === undefined) return val;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? round3(val) : null;
  }
  if (typeof val === 'string' || typeof val === 'boolean') return val;
  if (depth > 3) return '[max-depth]';

  if (typeof val === 'object') {
    if (typeof val.x === 'number' && typeof val.y === 'number' && typeof val.z === 'number') {
      return {
        x: Number.isFinite(val.x) ? round3(val.x) : 0,
        y: Number.isFinite(val.y) ? round3(val.y) : 0,
        z: Number.isFinite(val.z) ? round3(val.z) : 0,
      };
    }
    if (Array.isArray(val)) {
      return val.slice(0, 24).map((item) => sanitizeValue(item, depth + 1));
    }
    if (val instanceof Error) {
      return { name: val.name || 'Error', message: val.message || String(val) };
    }
    const out = {};
    const keys = Object.keys(val);
    for (let i = 0; i < keys.length && i < 32; i++) {
      const k = keys[i];
      out[k] = sanitizeValue(val[k], depth + 1);
    }
    return out;
  }
  return String(val);
}

/**
 * Creates a bounded ring-buffer world logger plus global error/console interceptors.
 */
export function createWorldLogger(options = {}) {
  const maxEntries = Math.max(10, Math.min(20000, Math.floor(options.maxEntries || DEFAULT_MAX_ENTRIES)));
  const ring = new Array(maxEntries);
  let head = 0;
  let size = 0;
  let seq = 0;
  let totalLogged = 0;
  let droppedCount = 0;
  const startTimeMs = Date.now();

  const categoryCounts = {
    SYSTEM: 0,
    ERROR: 0,
    WORLD: 0,
    PERF: 0,
    INPUT: 0,
    GAME: 0,
  };

  let latestWorld = null;
  let latestPerf = null;
  let uninstallGlobalHooks = null;
  const listeners = new Set();

  function log(category, event, data = null, level = 'info') {
    const cat = LOG_CATEGORIES[category] || LOG_CATEGORIES.SYSTEM;
    const now = Date.now();
    seq += 1;
    totalLogged += 1;

    const cleanData = data ? sanitizeValue(data) : null;
    const entry = {
      seq,
      ts: now,
      tSec: round3((now - startTimeMs) / 1000),
      category: cat,
      level: level === 'error' || level === 'warn' ? level : 'info',
      event: String(event || 'event'),
      data: cleanData,
    };

    if (size < maxEntries) {
      const idx = (head + size) % maxEntries;
      ring[idx] = entry;
      size += 1;
    } else {
      ring[head] = entry;
      head = (head + 1) % maxEntries;
      droppedCount += 1;
    }

    categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
    if (cat === LOG_CATEGORIES.WORLD && entry.event === 'world.telemetry') {
      latestWorld = cleanData;
    } else if (cat === LOG_CATEGORIES.PERF && entry.event === 'render.metrics') {
      latestPerf = cleanData;
    }

    for (const fn of listeners) {
      try {
        fn(entry);
      } catch {
        // Never allow UI listener error to break simulation loop
      }
    }
    return entry;
  }

  function getEntries(filterCategory = null) {
    const filter = filterCategory && filterCategory !== 'ALL' ? filterCategory : null;
    const out = [];
    for (let i = 0; i < size; i++) {
      const e = ring[(head + i) % maxEntries];
      if (!e) continue;
      if (!filter || e.category === filter) out.push(e);
    }
    return out;
  }

  function getSummary() {
    return {
      capacity: maxEntries,
      bufferedCount: size,
      totalLogged,
      droppedCount,
      uptimeSec: round3((Date.now() - startTimeMs) / 1000),
      categoryCounts: { ...categoryCounts },
      latestWorld,
      latestPerf,
    };
  }

  function exportJSON(pretty = true) {
    return JSON.stringify(
      {
        summary: getSummary(),
        entries: getEntries(),
      },
      null,
      pretty ? 2 : 0,
    );
  }

  function clear() {
    head = 0;
    size = 0;
    ring.fill(undefined);
    for (const k of Object.keys(categoryCounts)) {
      categoryCounts[k] = 0;
    }
  }

  function onEntry(fn) {
    if (typeof fn === 'function') listeners.add(fn);
    return () => listeners.delete(fn);
  }

  /**
   * Captures window.onerror, unhandledrejection, and console.warn/error cleanly without swallowing them.
   */
  function installBrowserHooks() {
    if (typeof window === 'undefined' || uninstallGlobalHooks) return () => {};

    const onWindowError = (msgOrEvent, source, lineno, colno, error) => {
      if (msgOrEvent && typeof msgOrEvent === 'object' && 'message' in msgOrEvent) {
        log(
          LOG_CATEGORIES.ERROR,
          'window.error',
          {
            message: msgOrEvent.message || 'Script error',
            filename: msgOrEvent.filename || '',
            lineno: msgOrEvent.lineno || 0,
            colno: msgOrEvent.colno || 0,
          },
          'error',
        );
      } else {
        log(
          LOG_CATEGORIES.ERROR,
          'window.error',
          {
            message: error?.message || String(msgOrEvent),
            filename: source || '',
            lineno: lineno || 0,
            colno: colno || 0,
          },
          'error',
        );
      }
    };

    const onUnhandledRejection = (event) => {
      const reason = event?.reason;
      log(
        LOG_CATEGORIES.ERROR,
        'promise.rejection',
        {
          message: reason?.message || String(reason || 'Unhandled promise rejection'),
        },
        'error',
      );
    };

    const origError = console.error;
    const origWarn = console.warn;

    console.error = (...args) => {
      log(
        LOG_CATEGORIES.ERROR,
        'console.error',
        { message: args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ').slice(0, 600) },
        'error',
      );
      return origError.apply(console, args);
    };

    console.warn = (...args) => {
      log(
        LOG_CATEGORIES.ERROR,
        'console.warn',
        { message: args.map((a) => String(a)).join(' ').slice(0, 600) },
        'warn',
      );
      return origWarn.apply(console, args);
    };

    window.addEventListener('error', onWindowError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);

    uninstallGlobalHooks = () => {
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      console.error = origError;
      console.warn = origWarn;
      uninstallGlobalHooks = null;
    };
    return uninstallGlobalHooks;
  }

  // Per-frame throttled state tracker (zero-allocation state comparison)
  let lastWorldSampleMs = -1000;
  let lastPerfSampleMs = -1000;
  let lastSpikeLogMs = -1000;
  let lastMode = '';
  let lastAnimState = '';
  let lastBreathStage = '';
  let lastWingFold = null;
  let lastCameraMode = '';

  function sampleFrame({
    nowMs,
    dtMs,
    frameCount,
    fps,
    dragonState,
    breathStats,
    envInfo,
    materialState,
    lightingPreset,
    cameraMode,
    cameraPos,
    cameraTarget,
    renderStats,
    resInfo,
    qualityMode,
    adaptiveTier,
  }) {
    if (frameCount > 60 && dtMs > 33.3 && nowMs - lastSpikeLogMs >= 500) {
      lastSpikeLogMs = nowMs;
      log(
        LOG_CATEGORIES.PERF,
        'perf.frame_spike',
        { frameMs: dtMs, fps, adaptiveTier, calls: renderStats?.calls || 0 },
        'warn',
      );
    }

    const discreteWorldChange =
      dragonState &&
      (dragonState.mode !== lastMode ||
        dragonState.animState !== lastAnimState ||
        dragonState.breathStage !== lastBreathStage ||
        dragonState.isWingFolded !== lastWingFold);

    if (dragonState && (discreteWorldChange || nowMs - lastWorldSampleMs >= 333)) {
      lastWorldSampleMs = nowMs;
      lastMode = dragonState.mode;
      lastAnimState = dragonState.animState;
      lastBreathStage = dragonState.breathStage;
      lastWingFold = dragonState.isWingFolded;

      log(LOG_CATEGORIES.WORLD, 'world.telemetry', {
        pos: dragonState.position,
        vel: dragonState.velocity,
        speed: dragonState.speed,
        altitude: dragonState.altitude,
        yaw: dragonState.yaw,
        pitch: dragonState.pitch,
        roll: dragonState.roll,
        mode: dragonState.mode,
        animState: dragonState.animState,
        breathStage: dragonState.breathStage,
        isWingFolded: dragonState.isWingFolded,
        manualPoseEnabled: Boolean(dragonState.manualPose?.enabled),
        breathFlames: breathStats?.liveFlames || 0,
        breathSmoke: breathStats?.liveSmoke || 0,
        breathScorches: breathStats?.liveScorches || 0,
        alloy: materialState?.presetKey || 'damascusGunmetal',
        roughnessScale: materialState?.roughnessScale ?? 1,
        iridescence: materialState?.iridescence ?? 0.2,
        forgeIntensity: materialState?.forgeIntensity ?? 2.2,
        lightingPreset: lightingPreset || 'stormRuins',
        colliderCount: envInfo?.colliderCount || 0,
      });
    }

    if (cameraMode !== lastCameraMode || nowMs - lastPerfSampleMs >= 500) {
      lastPerfSampleMs = nowMs;
      lastCameraMode = cameraMode;

      log(LOG_CATEGORIES.PERF, 'render.metrics', {
        fps,
        frameMs: dtMs,
        cameraMode,
        cameraPos,
        cameraTarget,
        width: resInfo?.width || 0,
        height: resInfo?.height || 0,
        qualityMode,
        adaptiveTier,
        calls: renderStats?.calls || 0,
        triangles: renderStats?.triangles || 0,
        geometries: renderStats?.geometries || 0,
        textures: renderStats?.textures || 0,
      });
    }
  }

  function downloadJSON(filename) {
    if (typeof document === 'undefined' || typeof Blob === 'undefined') return false;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const name = filename || `y-ddraig-world-log-${stamp}.json`;
    const blob = new Blob([exportJSON(true)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }

  function dispose() {
    if (uninstallGlobalHooks) uninstallGlobalHooks();
    listeners.clear();
  }

  return {
    log,
    sampleFrame,
    installBrowserHooks,
    getEntries,
    getSummary,
    exportJSON,
    downloadJSON,
    clear,
    onEntry,
    dispose,
  };
}
