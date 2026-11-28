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
  const syncScales = optimizeDragonShadowCasters(rig.root);
  scene.add(rig.root);
  const breath = createBreathEffect(scene);
  breath.setTerrainHeightFn(getTerrainHeight);
  const audio = createDragonAudio();
  const lighting = createDarkFantasyEnvironment(renderer, scene);
  const controller = createDragonController(rig, breath, materials, audio, lighting);
  let blenderLoadReport = null;
  loadBlenderAttachments(rig, materials).then((rep) => {
    blenderLoadReport = rep;
    optimizeDragonShadowCasters(rig.root);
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

  function setCameraMode(id) {
    cameraMode = id;
    controls.enabled = id === 'orbit';
    if (id === 'orbit') {
      rig.root.getWorldPosition(_root);
      controls.target.set(_root.x, _root.y + 0.72, _root.z + 0.15);
      camera.position.copy(_root).add(HOME_CAMERA);
      controls.update();
    }
    hud.setActiveCameraMode(id);
  }

  const hud = createDragonHud(hudContainer, {
    alloyPresets: ALLOY_PRESETS,
    lightingPresets: LIGHTING_PRESETS,
    qualityModes: QUALITY_MODES,
    stats: rig.stats,
    onAction: (a) => {
      if (a === 'reset') {
        controller.reset();
        controls.target.set(0, 0.72, 0.15);
        camera.position.copy(HOME_CAMERA);
        controls.update();
      } else {
        controller.triggerAction(a);
      }
    },
    onVirtualControl: (name, pressed) => controller.setVirtualControl(name, pressed),
    onManualPose: (pose) => controller.setManualPose(pose),
    onAlloyChange: (k) => applyAlloyPreset(materials, k),
    onMaterialParam: (p) => updateMaterialParams(materials, p),
    onLightingChange: (id) => lighting.setPreset(id),
    onCameraMode: (id) => setCameraMode(id),
    onQualityChange: (id) => { quality = id; dr.setQuality(id); lighting.setShadowResolution(id === 'uhd4k' ? 4096 : 2048); if (id !== 'uhd4k') resize(); },
    onOpticsParam: (p) => { if (p.exposure != null) dr.setExposure(p.exposure); if (p.sharpness != null) dr.setSharpness(p.sharpness); },
    onCapture4K: async () => {
      camera.clearViewOffset(); // the exported image has no HUD, so keep it centred
      try { await dr.capture4KSnapshot('metal-dragon-4k.png'); } finally { resize(); }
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
    else if (e.code === 'KeyH') hud.toggleVisible();
    else if (e.code === 'KeyM') audio.toggleMute();
    else controller.setKey(e.code, true);
  }
  function onKeyUp(e) { controller.setKey(e.code, false); }
  function onPointerDown() { audio.unlock(); }
  function onPointerMove(e) {
    if (e.target !== renderer.domElement) return;
    if (cameraMode !== 'orbit' && cameraMode !== 'chase') return;
    const x = (e.clientX / window.innerWidth) * 2 - 1;
    const y = (e.clientY / window.innerHeight) * 2 - 1;
    controller.setLookTarget(x, y);
  }
  function resize() {
    if (quality === 'uhd4k') return;
    const w = window.innerWidth, h = window.innerHeight;
    camera.aspect = w / h;
    // Shift the picture left so the dragon sits beside the right-hand HUD panel, not under it.
    if (w > 900) camera.setViewOffset(w, h, w * 0.14, 0, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    dr.setSize(w, h);
  }
  function onContextLost(e) { e.preventDefault(); }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('resize', resize);
  renderer.domElement.addEventListener('webglcontextlost', onContextLost);

  resize();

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
      _desired.set(_root.x - Math.sin(yaw) * 3.0, _root.y + 1.6, _root.z - Math.cos(yaw) * 3.0);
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
  function loop(now) {
    const dt = Math.min(0.05, (now - last) / 1000) || 0.016;
    last = now;
    fps = fps * 0.9 + (1 / Math.max(dt, 0.001)) * 0.1;
    const tele = controller.update(dt);
    syncScales();
    updateCamera(dt);
    lighting.update(dt, _root);
    dr.render();
    const rStats = dr.getRenderStats();
    hud.updateTelemetry({
      fps,
      width: dr.getResolutionInfo().width,
      height: dr.getResolutionInfo().height,
      calls: rStats.calls,
      triangles: rStats.triangles,
      mode: tele.mode,
      altitude: tele.altitude,
      speed: tele.speed,
      isWingFolded: controller.state.isWingFolded,
    });
    if (firstFrame) {
      firstFrame = false;
      if (loader) loader.classList.add('is-ready');
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  window.__DRAGON_APP__ = { rig, controller, audio, renderer, scene, camera, controls, setCameraMode, capture4KSnapshot: dr.capture4KSnapshot, blenderLoadReport };
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
}
