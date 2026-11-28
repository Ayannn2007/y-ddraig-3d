import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ALLOY_PRESETS, createProceduralTextures, createDragonMaterials, applyAlloyPreset, updateMaterialParams } from './materials.js';
import { createDragonRig } from './dragonRig.js';
import { createBreathEffect } from './breathFx.js';
import { createDragonController } from './dragonController.js';
import { LIGHTING_PRESETS, createDarkFantasyEnvironment, getTerrainHeight, optimizeDragonShadowCasters } from './environment.js';
import { QUALITY_MODES, createDragonRenderer } from './renderer.js';
import { createDragonHud } from './hud.js';
import { createDragonAudio } from './audio.js';
import { loadBlenderAttachments } from './blenderLoader.js';
import { createWorldLogger, LOG_CATEGORIES } from './worldLogger.js';
import { createHollowNightGame } from './game.js';
import { createGameHud } from './gameHud.js';

// L1: the logger exists before boot so module-load and boot failures are captured too.
const worldLogger = createWorldLogger({ maxEntries: 5000 });
worldLogger.installBrowserHooks();
if (typeof window !== 'undefined') window.__WORLD_LOG__ = worldLogger;

// Far enough back that the full wingspan clears the HUD.
const HOME_CAMERA = new THREE.Vector3(3.9, 2.5, 4.9);
const CAMERA_CYCLE_ORDER = ['chase', 'orbit', 'turntable'];

export const ADAPTIVE_TIERS = [
  { id: 'HIGH', maxDpr: 2.0, emissionScale: 1.0, shadowSize: 2048 },
  { id: 'MEDIUM', maxDpr: 1.25, emissionScale: 0.65, shadowSize: 1024 },
  { id: 'LOW', maxDpr: 1.0, emissionScale: 0.4, shadowSize: 512 },
];

/**
 * 3-tier automatic FPS quality scaler: steps HIGH -> MEDIUM -> LOW if rolling FPS stays
 * below 35 for > 3 seconds without requiring a page reload.
 */
export function createAdaptiveQualityScaler(callbacks = {}) {
  let tierIndex = 0;
  let lowFpsSeconds = 0;
  let highFpsSeconds = 0;
  let clockSeconds = 0;
  let lastUpAt = -Infinity;
  let upLocked = false; // a step up that had to be undone quickly is not tried again

  function applyTier(idx) {
    const clamped = Math.max(0, Math.min(ADAPTIVE_TIERS.length - 1, idx));
    tierIndex = clamped;
    const cfg = ADAPTIVE_TIERS[tierIndex];
    if (callbacks.onApplyTier) callbacks.onApplyTier(cfg);
    return cfg;
  }

  function update(dt, rollingFps) {
    const safeDt = Math.min(Math.max(Number.isFinite(dt) ? dt : 0, 0), 0.1);
    clockSeconds += safeDt;

    if (rollingFps < 35) {
      highFpsSeconds = 0;
      if (tierIndex < ADAPTIVE_TIERS.length - 1) {
        lowFpsSeconds += safeDt;
        if (lowFpsSeconds > 3.0) {
          lowFpsSeconds = 0;
          if (clockSeconds - lastUpAt < 30) upLocked = true;
          applyTier(tierIndex + 1);
        }
      }
    } else {
      lowFpsSeconds = Math.max(0, lowFpsSeconds - safeDt * 0.5);
      // Hysteresis: 5 s comfortably above target (55 fps) before spending quality again.
      highFpsSeconds = rollingFps >= 55 ? highFpsSeconds + safeDt : 0;
      if (highFpsSeconds > 5.0 && tierIndex > 0 && !upLocked) {
        highFpsSeconds = 0;
        lastUpAt = clockSeconds;
        applyTier(tierIndex - 1);
      }
    }
    return ADAPTIVE_TIERS[tierIndex];
  }

  function reset() {
    lowFpsSeconds = 0;
    highFpsSeconds = 0;
    upLocked = false;
    return applyTier(0);
  }

  return {
    update,
    setTier: applyTier,
    reset,
    getTier: () => ADAPTIVE_TIERS[tierIndex],
    getLowFpsDuration: () => lowFpsSeconds,
  };
}

function getGpuInfo(renderer) {
  const cap = renderer.capabilities || {};
  let vendor = '';
  let gpuRenderer = '';
  try {
    const gl = renderer.getContext();
    const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      vendor = String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || '');
      gpuRenderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
    }
  } catch (err) {
    worldLogger.log(LOG_CATEGORIES.SYSTEM, 'webgl.debug_info_unavailable', { message: err && err.message }, 'warn');
  }
  return {
    isWebGL2: Boolean(cap.isWebGL2),
    maxTextureSize: cap.maxTextureSize || 4096,
    maxSamples: cap.maxSamples || 0,
    precision: cap.precision || 'highp',
    vendor,
    gpuRenderer,
  };
}

function boot() {
  const canvas = document.getElementById('dragon-canvas');
  const hudContainer = document.getElementById('dragon-hud');
  const loader = document.getElementById('dragon-loader');
  if (!canvas || !hudContainer) return;

  const bootStartMs = performance.now();
  const isCoarse = window.matchMedia('(pointer: coarse)').matches;
  worldLogger.log(LOG_CATEGORIES.SYSTEM, 'boot.start', {
    viewport: { w: window.innerWidth, h: window.innerHeight },
    dpr: window.devicePixelRatio || 1,
    coarsePointer: isCoarse,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
  });

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.04, 180);
  camera.position.copy(HOME_CAMERA);

  // Phones: no MSAA and DPR <= 1.5 (bloom stays: the wraith eyes need it).
  const dr = createDragonRenderer(canvas, scene, camera, { coarse: isCoarse, maxDpr: isCoarse ? 1.5 : 2.0 });
  const renderer = dr.renderer;
  worldLogger.log(LOG_CATEGORIES.SYSTEM, 'webgl.info', getGpuInfo(renderer));

  const textures = createProceduralTextures(renderer.capabilities.getMaxAnisotropy());
  const materials = createDragonMaterials(textures, 'damascusGunmetal');
  const rig = createDragonRig(materials);
  let syncScales = optimizeDragonShadowCasters(rig.root);
  scene.add(rig.root);

  const breath = createBreathEffect(scene);
  breath.setTerrainHeightFn(getTerrainHeight);
  const audio = createDragonAudio({
    onWarn: (event, data) => worldLogger.log(LOG_CATEGORIES.SYSTEM, event, data, 'warn'),
  });
  const lighting = createDarkFantasyEnvironment(renderer, scene);
  const controller = createDragonController(rig, breath, materials, audio, lighting);

  const envInfo = { colliderCount: lighting.colliders.length };
  let activeLightingPreset = LIGHTING_PRESETS[0]?.id || 'stormRuins';

  let blenderLoadReport = null;
  loadBlenderAttachments(rig, materials).then((rep) => {
    blenderLoadReport = rep;
    syncScales = optimizeDragonShadowCasters(rig.root);
    if (window.__DRAGON_APP__) window.__DRAGON_APP__.blenderLoadReport = rep;
    worldLogger.log(
      rep.failed && rep.failed.length > 0 ? LOG_CATEGORIES.ERROR : LOG_CATEGORIES.SYSTEM,
      'blender.attachments_loaded',
      rep,
      rep.failed && rep.failed.length > 0 ? 'warn' : 'info',
    );
  });

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.minDistance = 0.52;
  controls.maxDistance = 24;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.target.set(0, 0.72, 0.15);
  controls.update();

  let cameraMode = 'orbit';
  let quality = 'auto';
  const _head = new THREE.Vector3();
  const _root = new THREE.Vector3();
  const _prevRoot = new THREE.Vector3();
  const _rootDelta = new THREE.Vector3();
  const _desired = new THREE.Vector3();
  const _shakeOffset = new THREE.Vector3();
  let turntableAngle = 0;
  let chaseBack = 3.1;
  let chaseUp = 1.65;
  let breathPointerId = null; // only the pointer that started a canvas flame may end it

  const qualityScaler = createAdaptiveQualityScaler({
    onApplyTier: (cfg) => {
      if (quality === 'auto') {
        dr.setMaxDpr(cfg.maxDpr);
        lighting.setShadowResolution(cfg.shadowSize);
      }
      breath.setEmissionMultiplier(cfg.emissionScale);
      worldLogger.log(LOG_CATEGORIES.PERF, 'perf.tier_change', cfg);
    },
  });
  if (isCoarse) qualityScaler.setTier(1); // phones start at the middle tier and step up if they can

  function setCameraMode(id) {
    cameraMode = id;
    controls.enabled = id === 'orbit';
    hud.setReticleVisible(id === 'chase' || id === 'turntable');
    if (id === 'orbit') {
      rig.root.getWorldPosition(_root);
      controls.target.set(_root.x, _root.y + 0.72, _root.z + 0.15);
      camera.position.copy(_root).add(HOME_CAMERA);
      controls.update();
    }
    hud.setActiveCameraMode(id);
    worldLogger.log(LOG_CATEGORIES.PERF, 'camera.mode', { mode: id });
  }

  function resetDragon() {
    controller.reset();
    rig.root.position.set(0, getTerrainHeight(0, 0), 0);
    controls.target.set(0, 0.72, 0.15);
    camera.position.copy(HOME_CAMERA);
    controls.update();
    rig.root.getWorldPosition(_prevRoot); // D9: no camera jump from a stale previous root
  }

  function snapChaseCamera() {
    rig.root.getWorldPosition(_root);
    _prevRoot.copy(_root);
    rig.headParts.headGroup.getWorldPosition(_head);
    const yaw = controller.state.yaw;
    camera.position.set(_root.x - Math.sin(yaw) * chaseBack, _root.y + chaseUp, _root.z - Math.cos(yaw) * chaseBack);
    camera.lookAt(_head);
  }

  function cycleCameraMode() {
    const idx = CAMERA_CYCLE_ORDER.indexOf(cameraMode);
    const next = CAMERA_CYCLE_ORDER[(idx + 1) % CAMERA_CYCLE_ORDER.length];
    setCameraMode(next);
  }

  let lastSliderLogMs = 0;
  function logSliderThrottled(name, data) {
    const now = performance.now();
    if (now - lastSliderLogMs >= 180) {
      lastSliderLogMs = now;
      worldLogger.log(LOG_CATEGORIES.INPUT, name, data);
    }
  }

  const hud = createDragonHud(hudContainer, {
    alloyPresets: ALLOY_PRESETS,
    lightingPresets: LIGHTING_PRESETS,
    qualityModes: QUALITY_MODES,
    stats: rig.stats,
    onAction: (a) => {
      worldLogger.log(LOG_CATEGORIES.INPUT, 'ui.action', { action: a });
      worldLogger.log(LOG_CATEGORIES.WORLD, `action.${a}`, { mode: controller.state.mode, pos: controller.state.position });
      if (a === 'reset') {
        resetDragon();
      } else if (a === 'cycleCamera') {
        cycleCameraMode();
      } else {
        controller.triggerAction(a);
      }
    },
    onVirtualControl: (name, pressed) => {
      worldLogger.log(LOG_CATEGORIES.INPUT, 'input.virtual', { control: name, pressed });
      controller.setVirtualControl(name, pressed);
    },
    onPointerBreath: (pressed) => {
      worldLogger.log(LOG_CATEGORIES.INPUT, 'input.pointer_breath', { pressed });
      controller.setPointerBreath(pressed);
    },
    onManualPose: (pose) => {
      logSliderThrottled('ui.manual_pose', pose);
      controller.setManualPose(pose);
    },
    onAlloyChange: (k) => {
      applyAlloyPreset(materials, k);
      worldLogger.log(LOG_CATEGORIES.WORLD, 'material.alloy', { preset: k });
    },
    onMaterialParam: (p) => {
      updateMaterialParams(materials, p);
      logSliderThrottled('ui.material_param', p);
    },
    onLightingChange: (id) => {
      activeLightingPreset = id;
      lighting.setPreset(id);
      worldLogger.log(LOG_CATEGORIES.WORLD, 'world.lighting_preset', { preset: id });
    },
    onCameraMode: (id) => setCameraMode(id),
    onQualityChange: (id) => {
      quality = id;
      if (id === 'uhd4k') camera.clearViewOffset();
      dr.setQuality(id);
      const tierCfg = qualityScaler.getTier();
      lighting.setShadowResolution(id === 'uhd4k' ? 4096 : tierCfg.shadowSize);
      if (id !== 'uhd4k') resize();
      worldLogger.log(LOG_CATEGORIES.INPUT, 'ui.quality', { quality: id });
    },
    onOpticsParam: (p) => {
      if (p.exposure != null) dr.setExposure(p.exposure);
      if (p.sharpness != null) dr.setSharpness(p.sharpness);
      logSliderThrottled('ui.optics_param', p);
    },
    onCapture4K: async () => {
      worldLogger.log(LOG_CATEGORIES.INPUT, 'ui.capture_4k', { width: 3840, height: 2160 });
      camera.clearViewOffset();
      try {
        await dr.capture4KSnapshot('metal-dragon-4k.png');
      } finally {
        resize();
      }
    },
    onRefreshLogs: () => hud.renderLogs(worldLogger),
    onDownloadLog: () => {
      worldLogger.log(LOG_CATEGORIES.INPUT, 'ui.log_download');
      worldLogger.downloadJSON();
    },
    onClearLog: () => {
      worldLogger.clear();
      worldLogger.log(LOG_CATEGORIES.SYSTEM, 'log.cleared');
      hud.renderLogs(worldLogger);
    },
  });

  const gameHud = createGameHud(document.getElementById('dragon-app') || document.body, {
    logger: worldLogger,
    coarse: isCoarse,
    onBegin: () => startGame(),
    onStudio: () => enterStudio(),
    onLogs: () => hud.toggleLogs(),
    onPause: () => pauseGame(),
    onResume: () => resumeGame(),
  });
  const game = createHollowNightGame({
    scene,
    camera,
    renderer,
    controller,
    rig,
    env: lighting,
    audio,
    logger: worldLogger,
    hud: gameHud,
  });

  function startGame() {
    audio.unlock();
    if (isCoarse && document.documentElement.requestFullscreen && !document.fullscreenElement) {
      const p = document.documentElement.requestFullscreen();
      if (p && p.catch) {
        p.catch((err) => worldLogger.log(LOG_CATEGORIES.SYSTEM, 'fullscreen.rejected', { message: err && err.message }, 'warn'));
      }
    }
    activeLightingPreset = 'stormRuins';
    lighting.setPreset('stormRuins');
    controller.releaseAllInputs();
    setCameraMode('chase');
    resetDragon();
    snapChaseCamera();
    gameHud.hideTitle();
    gameHud.hideEnd();
    gameHud.showPause(false);
    gameHud.setMode(true);
    game.start();
  }

  function enterStudio() {
    game.stop();
    controller.releaseAllInputs();
    gameHud.hideTitle();
    gameHud.hideEnd();
    gameHud.showPause(false);
    gameHud.setMode(false);
    resetDragon();
    setCameraMode('orbit');
  }

  function pauseGame() {
    if (!game.getState().running) return;
    game.pause();
    controller.releaseAllInputs();
    gameHud.showPause(game.getState().paused);
  }

  function resumeGame() {
    game.resume();
    gameHud.showPause(false);
  }

  function onKeyDown(e) {
    audio.unlock();
    if (game.getState().paused) {
      resumeGame();
      return;
    }
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.code === 'Space' || e.code.indexOf('Arrow') === 0) e.preventDefault();

    if (!e.repeat) {
      worldLogger.log(LOG_CATEGORIES.INPUT, 'key.down', { code: e.code });
    }

    if (e.code === 'Digit1') setCameraMode('orbit');
    else if (e.code === 'Digit2') setCameraMode('chase');
    else if (e.code === 'Digit3') setCameraMode('macro');
    else if (e.code === 'Digit4') setCameraMode('turntable');
    else if (e.code === 'KeyV') cycleCameraMode();
    else if (e.code === 'KeyL') hud.toggleLogs();
    else if (e.code === 'KeyP') pauseGame();
    else if (e.code === 'KeyH') hud.toggleVisible();
    else if (e.code === 'KeyM') {
      const muted = audio.toggleMute();
      worldLogger.log(LOG_CATEGORIES.INPUT, 'input.audio_mute', { muted });
    } else controller.setKey(e.code, true);
  }
  function onKeyUp(e) {
    worldLogger.log(LOG_CATEGORIES.INPUT, 'key.up', { code: e.code });
    controller.setKey(e.code, false);
  }
  function onPointerDown(e) {
    audio.unlock();
    if (e.target !== renderer.domElement) return;
    if (isCoarse) return; // touch: flame only from the FLAME button, so stray taps never burn
    if (e.button === 0 && breathPointerId === null && (cameraMode === 'chase' || cameraMode === 'turntable')) {
      breathPointerId = e.pointerId;
      worldLogger.log(LOG_CATEGORIES.INPUT, 'pointer.breath_down', { x: e.clientX, y: e.clientY });
      controller.setPointerBreath(true);
    }
  }
  function onPointerUp(e) {
    if (breathPointerId === null || e.pointerId !== breathPointerId) return; // another finger/pointer: ignore
    breathPointerId = null;
    controller.setPointerBreath(false);
  }
  function releaseEverything() {
    breathPointerId = null;
    controller.releaseAllInputs();
  }
  function onPointerMove(e) {
    hud.setReticlePosition(e.clientX, e.clientY);
    if (e.target !== renderer.domElement) return;
    if (cameraMode !== 'orbit' && cameraMode !== 'chase' && cameraMode !== 'turntable') return;
    const x = (e.clientX / window.innerWidth) * 2 - 1;
    const y = (e.clientY / window.innerHeight) * 2 - 1;
    controller.setLookTarget(x, y);
  }
  function resize() {
    if (quality === 'uhd4k') {
      camera.clearViewOffset();
      return;
    }
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    const portrait = camera.aspect < 1;
    camera.fov = portrait ? 52 : 38;
    chaseBack = portrait ? 4.6 : 3.1;
    chaseUp = portrait ? 2.2 : 1.65;
    if (w > 900 && !isCoarse) camera.setViewOffset(w, h, w * 0.14, 0, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    dr.setSize(w, h);
  }
  function onContextLost(e) {
    e.preventDefault();
    worldLogger.log(LOG_CATEGORIES.ERROR, 'webgl.context_lost', null, 'error');
  }
  function onContextRestored() {
    worldLogger.log(LOG_CATEGORIES.SYSTEM, 'webgl.context_restored');
    resize();
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('blur', releaseEverything);
  window.addEventListener('touchend', () => audio.unlock(), { passive: true });
  window.addEventListener('click', () => audio.unlock());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      releaseEverything();
      pauseGame();
    } else {
      audio.unlock();
    }
  });
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('resize', resize);
  renderer.domElement.addEventListener('webglcontextlost', onContextLost);
  renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

  resize();

  // D12: remember what the pad last told the controller and only call it on a change, so an
  // idle pad can never overwrite keyboard or touch input every frame.
  const gpPrev = {
    fwd: false, back: false, left: false, right: false,
    a: false, b: false, y: false, rb: false, lb: false, boost: false, flame: false,
  };
  let gpWasLive = false;
  function gpSet(key, value, apply) {
    if (gpPrev[key] === value) return;
    gpPrev[key] = value;
    apply(value);
  }
  function pollGamepad() {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
    const pads = navigator.getGamepads();
    const gp = pads && (pads[0] || pads[1] || pads[2] || pads[3]);
    const live = Boolean(gp && gp.axes && gp.buttons);
    if (!live && !gpWasLive) return; // no pad and nothing to release
    gpWasLive = live;
    const deadzone = 0.24;
    const ax0 = live && Math.abs(gp.axes[0] || 0) > deadzone ? gp.axes[0] : 0;
    const ax1 = live && Math.abs(gp.axes[1] || 0) > deadzone ? gp.axes[1] : 0;
    const pressed = (i) => live && Boolean(gp.buttons[i] && gp.buttons[i].pressed);
    const btnA = pressed(0);
    const btnB = pressed(1);
    const btnX = pressed(2);
    const btnY = pressed(3);
    const btnLB = pressed(4);
    const btnRB = pressed(5);
    const ltVal = live && gp.buttons[6] ? gp.buttons[6].value : 0;
    const rtVal = live && gp.buttons[7] ? gp.buttons[7].value : 0;

    gpSet('fwd', ax1 < -deadzone, (v) => controller.setVirtualControl('forward', v));
    gpSet('back', ax1 > deadzone, (v) => controller.setVirtualControl('backward', v));
    gpSet('left', ax0 < -deadzone, (v) => controller.setVirtualControl('left', v));
    gpSet('right', ax0 > deadzone, (v) => controller.setVirtualControl('right', v));
    gpSet('a', btnA, (v) => controller.setVirtualControl('up', v));
    gpSet('b', btnB, (v) => controller.setVirtualControl('down', v));
    gpSet('boost', ltVal > 0.35, (v) => controller.setKey('ShiftLeft', v));
    gpSet('flame', rtVal > 0.35 || btnX, (v) => controller.setPointerBreath(v));
    gpSet('y', btnY, (v) => v && controller.triggerAction('roar'));
    gpSet('rb', btnRB, (v) => v && controller.triggerAction('bite'));
    gpSet('lb', btnLB, (v) => v && controller.triggerAction('tailWhip'));
  }

  function updateCamera(dt, nowSec) {
    rig.headParts.headGroup.getWorldPosition(_head);
    rig.root.getWorldPosition(_root);
    _rootDelta.subVectors(_root, _prevRoot);
    _prevRoot.copy(_root);

    if (cameraMode === 'orbit') {
      controls.target.add(_rootDelta);
      camera.position.add(_rootDelta);
      controls.update();
    } else if (cameraMode === 'chase') {
      const yaw = controller.state.yaw;
      _desired.set(_root.x - Math.sin(yaw) * chaseBack, _root.y + chaseUp, _root.z - Math.cos(yaw) * chaseBack);
      camera.position.lerp(_desired, Math.min(1, dt * 3));
      camera.lookAt(_head);
    } else if (cameraMode === 'macro') {
      turntableAngle += dt * 0.55;
      _desired.set(_head.x + Math.sin(turntableAngle) * 0.78, _head.y + 0.14, _head.z + Math.cos(turntableAngle) * 0.78);
      camera.position.lerp(_desired, Math.min(1, dt * 3.5));
      camera.lookAt(_head);
    } else if (cameraMode === 'turntable') {
      turntableAngle += dt * 0.35;
      _desired.set(_root.x + Math.sin(turntableAngle) * 3.9, _root.y + 1.65, _root.z + Math.cos(turntableAngle) * 3.9);
      camera.position.lerp(_desired, Math.min(1, dt * 2.5));
      camera.lookAt(_root.x, _root.y + 0.7, _root.z);
    }

    const shake = controller.state.cameraShake || 0;
    if (shake > 0.002) {
      _shakeOffset.set(
        Math.sin(nowSec * 43.0) * shake * 0.06,
        Math.cos(nowSec * 37.0) * shake * 0.045,
        Math.sin(nowSec * 29.0) * shake * 0.05,
      );
      camera.position.add(_shakeOffset);
    }

    const minCamY = getTerrainHeight(camera.position.x, camera.position.z) + 1.2;
    if (camera.position.y < minCamY) {
      camera.position.y = minCamY;
    }
  }

  let last = performance.now();
  let fps = 60;
  let firstFrame = true;
  let frameCount = 0;
  let lastLogRefreshMs = 0;
  let tele = controller.update(0.016);

  function loop(now) {
    const rawFrameMs = Math.max(0.5, now - last);
    const dt = Math.min(0.066, rawFrameMs / 1000) || 0.016; // 0.066 keeps 15-20 fps phones out of slow motion
    last = now;
    fps = fps * 0.9 + (1 / Math.max(dt, 0.001)) * 0.1;
    frameCount += 1;

    pollGamepad();
    const activeTier = frameCount > 90 ? qualityScaler.update(dt, fps) : qualityScaler.getTier();

    const gameState = game.getState();
    const simDt = gameState.paused ? 0 : dt; // paused: nothing in the world moves
    if (!gameState.paused) {
      tele = controller.update(dt);
      syncScales();
    }
    game.update(dt, now * 0.001);
    if (gameState.running) gameHud.update(gameState);
    updateCamera(simDt, now * 0.001);
    lighting.update(simDt, _root);
    dr.render();
    const rStats = dr.getRenderStats();
    const resInfo = dr.getResolutionInfo();

    hud.updateTelemetry({
      fps,
      calls: rStats.calls,
      tier: activeTier.id,
      triangles: rStats.triangles,
      width: resInfo.width,
      height: resInfo.height,
      mode: tele.mode,
      altitude: tele.altitude,
      speed: tele.speed,
      isWingFolded: controller.state.isWingFolded,
      isBreathing: controller.state.breathStage === 'charge' || controller.state.breathStage === 'stream',
    });

    worldLogger.sampleFrame({
      nowMs: now,
      dtMs: rawFrameMs,
      frameCount,
      fps,
      dragonState: controller.state,
      breathStats: breath.stats,
      envInfo,
      materialState: materials._state,
      lightingPreset: activeLightingPreset,
      cameraMode,
      cameraPos: camera.position,
      cameraTarget: controls.target,
      renderStats: rStats,
      resInfo,
      qualityMode: quality,
      adaptiveTier: activeTier.id,
    });

    if (hud.isLogsOpen() && now - lastLogRefreshMs >= 250) {
      lastLogRefreshMs = now;
      hud.renderLogs(worldLogger);
    }

    if (firstFrame) {
      firstFrame = false;
      if (loader) loader.classList.add('is-ready');
      worldLogger.log(LOG_CATEGORIES.SYSTEM, 'boot.ready', {
        loadTimeMs: Math.round(now - bootStartMs),
        calls: rStats.calls,
        triangles: rStats.triangles,
      });
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  window.__DRAGON_APP__ = {
    rig,
    controller,
    audio,
    renderer,
    dr,
    lighting,
    qualityScaler,
    worldLogger,
    scene,
    camera,
    controls,
    setCameraMode,
    cycleCameraMode,
    capture4KSnapshot: dr.capture4KSnapshot,
    blenderLoadReport,
    game,
    gameHud,
    isCoarse,
  };
}

function showBootError(err) {
  const message = (err && err.message) || String(err);
  worldLogger.log(LOG_CATEGORIES.ERROR, 'boot.failed', { message, stack: String((err && err.stack) || '').slice(0, 600) }, 'error');
  const loader = document.getElementById('dragon-loader');
  if (!loader) return;
  loader.classList.remove('is-ready');
  loader.classList.add('is-error');
  loader.textContent = '';
  const title = document.createElement('strong');
  title.textContent = 'Your browser could not start 3D graphics';
  const detail = document.createElement('code');
  detail.textContent = message;
  loader.appendChild(title);
  loader.appendChild(detail);
}

function startApp() {
  try {
    boot();
  } catch (err) {
    showBootError(err);
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startApp);
  else startApp();
}
