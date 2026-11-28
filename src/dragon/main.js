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

  function applyTier(idx) {
    const clamped = Math.max(0, Math.min(ADAPTIVE_TIERS.length - 1, idx));
    tierIndex = clamped;
    const cfg = ADAPTIVE_TIERS[tierIndex];
    if (callbacks.onApplyTier) callbacks.onApplyTier(cfg);
    return cfg;
  }

  function update(dt, rollingFps) {
    const safeDt = Math.min(Math.max(Number.isFinite(dt) ? dt : 0, 0), 0.1);
    if (tierIndex >= ADAPTIVE_TIERS.length - 1) return ADAPTIVE_TIERS[tierIndex];

    if (rollingFps < 35) {
      lowFpsSeconds += safeDt;
      if (lowFpsSeconds > 3.0) {
        lowFpsSeconds = 0;
        applyTier(tierIndex + 1);
      }
    } else {
      lowFpsSeconds = Math.max(0, lowFpsSeconds - safeDt * 0.5);
    }
    return ADAPTIVE_TIERS[tierIndex];
  }

  function reset() {
    lowFpsSeconds = 0;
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

function boot() {
  const canvas = document.getElementById('dragon-canvas');
  const hudContainer = document.getElementById('dragon-hud');
  const loader = document.getElementById('dragon-loader');
  if (!canvas || !hudContainer) return;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.04, 180);
  camera.position.copy(HOME_CAMERA);

  const dr = createDragonRenderer(canvas, scene, camera);
  const renderer = dr.renderer;
  const textures = createProceduralTextures(renderer.capabilities.getMaxAnisotropy());
  const materials = createDragonMaterials(textures, 'damascusGunmetal');
  const rig = createDragonRig(materials);
  let syncScales = optimizeDragonShadowCasters(rig.root);
  scene.add(rig.root);

  const breath = createBreathEffect(scene);
  breath.setTerrainHeightFn(getTerrainHeight);
  const audio = createDragonAudio();
  const lighting = createDarkFantasyEnvironment(renderer, scene);
  const controller = createDragonController(rig, breath, materials, audio, lighting);

  let blenderLoadReport = null;
  loadBlenderAttachments(rig, materials).then((rep) => {
    blenderLoadReport = rep;
    syncScales = optimizeDragonShadowCasters(rig.root);
    if (window.__DRAGON_APP__) window.__DRAGON_APP__.blenderLoadReport = rep;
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
  let turntableAngle = 0;

  const qualityScaler = createAdaptiveQualityScaler({
    onApplyTier: (cfg) => {
      if (quality === 'auto') {
        dr.setMaxDpr(cfg.maxDpr);
        lighting.setShadowResolution(cfg.shadowSize);
      }
      breath.setEmissionMultiplier(cfg.emissionScale);
    },
  });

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
  }

  function cycleCameraMode() {
    const idx = CAMERA_CYCLE_ORDER.indexOf(cameraMode);
    const next = CAMERA_CYCLE_ORDER[(idx + 1) % CAMERA_CYCLE_ORDER.length];
    setCameraMode(next);
  }

  const hud = createDragonHud(hudContainer, {
    alloyPresets: ALLOY_PRESETS,
    lightingPresets: LIGHTING_PRESETS,
    qualityModes: QUALITY_MODES,
    stats: rig.stats,
    onAction: (a) => {
      if (a === 'reset') {
        controller.reset();
        rig.root.position.set(0, getTerrainHeight(0, 0), 0);
        controls.target.set(0, 0.72, 0.15);
        camera.position.copy(HOME_CAMERA);
        controls.update();
      } else if (a === 'cycleCamera') {
        cycleCameraMode();
      } else {
        controller.triggerAction(a);
      }
    },
    onVirtualControl: (name, pressed) => controller.setVirtualControl(name, pressed),
    onPointerBreath: (pressed) => controller.setPointerBreath(pressed),
    onManualPose: (pose) => controller.setManualPose(pose),
    onAlloyChange: (k) => applyAlloyPreset(materials, k),
    onMaterialParam: (p) => updateMaterialParams(materials, p),
    onLightingChange: (id) => lighting.setPreset(id),
    onCameraMode: (id) => setCameraMode(id),
    onQualityChange: (id) => {
      quality = id;
      dr.setQuality(id);
      const tierCfg = qualityScaler.getTier();
      lighting.setShadowResolution(id === 'uhd4k' ? 4096 : tierCfg.shadowSize);
      if (id !== 'uhd4k') resize();
    },
    onOpticsParam: (p) => {
      if (p.exposure != null) dr.setExposure(p.exposure);
      if (p.sharpness != null) dr.setSharpness(p.sharpness);
    },
    onCapture4K: async () => {
      camera.clearViewOffset();
      try {
        await dr.capture4KSnapshot('metal-dragon-4k.png');
      } finally {
        resize();
      }
    },
  });

  function onKeyDown(e) {
    audio.unlock();
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.code === 'Space' || e.code.indexOf('Arrow') === 0) e.preventDefault();
    if (e.code === 'Digit1') setCameraMode('orbit');
    else if (e.code === 'Digit2') setCameraMode('chase');
    else if (e.code === 'Digit3') setCameraMode('macro');
    else if (e.code === 'Digit4') setCameraMode('turntable');
    else if (e.code === 'KeyV') cycleCameraMode();
    else if (e.code === 'KeyH') hud.toggleVisible();
    else if (e.code === 'KeyM') audio.toggleMute();
    else controller.setKey(e.code, true);
  }
  function onKeyUp(e) {
    controller.setKey(e.code, false);
  }
  function onPointerDown(e) {
    audio.unlock();
    if (e.target !== renderer.domElement) return;
    if (e.button === 0 && (cameraMode === 'chase' || cameraMode === 'turntable')) {
      controller.setPointerBreath(true);
    }
  }
  function onPointerUp(e) {
    if (e.button === 0) controller.setPointerBreath(false);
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
    if (quality === 'uhd4k') return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    if (w > 900) camera.setViewOffset(w, h, w * 0.14, 0, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    dr.setSize(w, h);
  }
  function onContextLost(e) {
    e.preventDefault();
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('blur', () => controller.setPointerBreath(false));
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('resize', resize);
  renderer.domElement.addEventListener('webglcontextlost', onContextLost);

  resize();

  // Gamepad polling state (zero allocation edge triggers)
  const gpPrev = { a: false, b: false, y: false, rb: false, lb: false, r3: false };
  function pollGamepad() {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
    const pads = navigator.getGamepads();
    const gp = pads && (pads[0] || pads[1] || pads[2] || pads[3]);
    if (!gp || !gp.axes || !gp.buttons) return;

    const deadzone = 0.24;
    const ax0 = Math.abs(gp.axes[0] || 0) > deadzone ? gp.axes[0] : 0;
    const ax1 = Math.abs(gp.axes[1] || 0) > deadzone ? gp.axes[1] : 0;
    controller.setVirtualControl('forward', ax1 < -deadzone);
    controller.setVirtualControl('backward', ax1 > deadzone);
    controller.setVirtualControl('left', ax0 < -deadzone);
    controller.setVirtualControl('right', ax0 > deadzone);

    const btnA = Boolean(gp.buttons[0] && gp.buttons[0].pressed);
    const btnB = Boolean(gp.buttons[1] && gp.buttons[1].pressed);
    const btnX = Boolean(gp.buttons[2] && gp.buttons[2].pressed);
    const btnY = Boolean(gp.buttons[3] && gp.buttons[3].pressed);
    const btnLB = Boolean(gp.buttons[4] && gp.buttons[4].pressed);
    const btnRB = Boolean(gp.buttons[5] && gp.buttons[5].pressed);
    const ltVal = gp.buttons[6] ? gp.buttons[6].value : 0;
    const rtVal = gp.buttons[7] ? gp.buttons[7].value : 0;

    controller.setVirtualControl('up', btnA);
    controller.setVirtualControl('down', btnB);
    controller.setKey('ShiftLeft', ltVal > 0.35);
    controller.setPointerBreath(rtVal > 0.35 || btnX);

    if (btnY && !gpPrev.y) controller.triggerAction('roar');
    if (btnRB && !gpPrev.rb) controller.triggerAction('bite');
    if (btnLB && !gpPrev.lb) controller.triggerAction('tailWhip');
    gpPrev.a = btnA;
    gpPrev.b = btnB;
    gpPrev.y = btnY;
    gpPrev.rb = btnRB;
    gpPrev.lb = btnLB;
  }

  function updateCamera(dt) {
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
      _desired.set(_root.x - Math.sin(yaw) * 3.1, _root.y + 1.65, _root.z - Math.cos(yaw) * 3.1);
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

    const minCamY = getTerrainHeight(camera.position.x, camera.position.z) + 1.2;
    if (camera.position.y < minCamY) {
      camera.position.y = minCamY;
    }
  }

  let last = performance.now();
  let fps = 60;
  let firstFrame = true;
  let frameCount = 0;

  function loop(now) {
    const dt = Math.min(0.05, (now - last) / 1000) || 0.016;
    last = now;
    fps = fps * 0.9 + (1 / Math.max(dt, 0.001)) * 0.1;
    frameCount += 1;

    pollGamepad();
    // Skip adaptive downgrade during the first ~90 cold shader warmup frames
    const activeTier = frameCount > 90 ? qualityScaler.update(dt, fps) : qualityScaler.getTier();

    const tele = controller.update(dt);
    syncScales();
    updateCamera(dt);
    lighting.update(dt, _root);
    dr.render();
    const rStats = dr.getRenderStats();
    hud.updateTelemetry({
      fps,
      calls: rStats.calls,
      tier: activeTier.id,
      triangles: rStats.triangles,
      width: dr.getResolutionInfo().width,
      height: dr.getResolutionInfo().height,
      mode: tele.mode,
      altitude: tele.altitude,
      speed: tele.speed,
      isWingFolded: controller.state.isWingFolded,
      isBreathing: controller.state.breathStage === 'charge' || controller.state.breathStage === 'stream',
    });
    if (firstFrame) {
      firstFrame = false;
      if (loader) loader.classList.add('is-ready');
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
    scene,
    camera,
    controls,
    setCameraMode,
    cycleCameraMode,
    capture4KSnapshot: dr.capture4KSnapshot,
    blenderLoadReport,
  };
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
}
