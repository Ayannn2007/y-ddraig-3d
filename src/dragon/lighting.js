import * as THREE from 'three';

export const LIGHTING_PRESETS = [
  { id: 'forgeStudio', label: 'Forge Studio' },
  { id: 'obsidianGallery', label: 'Obsidian Gallery' },
  { id: 'daylightSky', label: 'Daylight Sky' },
];

function panel(w, h, color, intensity, pos, rot) {
  const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity) });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  mesh.position.set(pos[0], pos[1], pos[2]);
  if (rot) mesh.rotation.set(rot[0], rot[1], rot[2]);
  return mesh;
}

function buildEnvScene(presetId) {
  const env = new THREE.Scene();
  let key = '#ffd9a0';
  let rim = '#bcd6ff';
  let sky = '#2a303c';
  let ground = '#14100d';
  let keyI = 0.88;
  let rimI = 0.74;

  if (presetId === 'obsidianGallery') {
    key = '#e8eef8';
    rim = '#bfd2f5';
    sky = '#1c2028';
    ground = '#090b0f';
    keyI = 0.92;
    rimI = 0.78;
  } else if (presetId === 'daylightSky') {
    key = '#fff4e4';
    rim = '#cfe4ff';
    sky = '#84a2d8';
    ground = '#3a322c';
    keyI = 0.86;
    rimI = 0.72;
  }

  env.background = new THREE.Color(sky).multiplyScalar(0.32);

  // Overhead precision strip softboxes (kept <= 1.05 linear luminance to avoid bloom blowout)
  env.add(panel(8.5, 2.6, key, keyI, [0, 5.2, 0.5], [Math.PI * 0.5, 0, 0]));
  env.add(panel(6.0, 0.7, '#eef3ff', keyI * 1.05, [0, 5.0, -2.2], [Math.PI * 0.5 + 0.25, 0, 0]));

  // Crisp side rim bars + pinpoint specular catchlights for beveled scale edges
  env.add(panel(0.55, 6.2, rim, rimI, [4.6, 1.6, -1.0], [0, -Math.PI * 0.5, 0]));
  env.add(panel(0.55, 6.2, key, keyI * 0.78, [-4.6, 1.6, 1.0], [0, Math.PI * 0.5, 0]));
  env.add(panel(0.32, 4.4, '#eef3ff', rimI * 1.08, [2.6, 3.1, 3.1], [0, -0.6, 0]));
  env.add(panel(0.32, 4.4, '#eef3ff', rimI * 1.08, [-2.6, 3.1, 3.1], [0, 0.6, 0]));

  // Dark negative-fill baffles to carve deep metallic contrast
  env.add(panel(7.0, 3.0, '#040508', 1.0, [0, 1.4, -5.2], [0, 0, 0]));
  env.add(panel(5.0, 2.5, '#040508', 1.0, [3.8, 1.0, 2.8], [0, -2.2, 0]));

  // Warm forge floor bounce reflector
  env.add(panel(10, 10, ground, 1.15, [0, -4, 0], [-Math.PI * 0.5, 0, 0]));
  return env;
}

export function createStudioEnvironment(renderer, scene, presetId = 'forgeStudio') {
  const envScene = buildEnvScene(presetId);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(envScene, 0.01);
  scene.environment = rt.texture;
  envScene.traverse((o) => {
    if (o.isMesh) {
      o.geometry.dispose();
      o.material.dispose();
    }
  });
  pmrem.dispose();
  return rt;
}

export function createLightingAndStage(renderer, scene) {
  let envRT = null;
  const group = new THREE.Group();
  group.name = 'stageGroup';
  scene.add(group);

  const key = new THREE.DirectionalLight('#fff2e0', 0.72);
  key.position.set(-5.2, 8.2, 5.0);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -4.2;
  key.shadow.camera.right = 4.2;
  key.shadow.camera.top = 4.2;
  key.shadow.camera.bottom = -4.2;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 24;
  key.shadow.bias = -0.00022;
  key.shadow.normalBias = 0.015;
  key.shadow.radius = 2;
  group.add(key);
  group.add(key.target);

  const rim = new THREE.DirectionalLight('#bcd6ff', 0.54);
  rim.position.set(5.4, 4.4, -5.4);
  group.add(rim);

  const underBounce = new THREE.PointLight('#ff8a3a', 0.22, 9.0, 1);
  underBounce.position.set(0, -1.8, 0);
  group.add(underBounce);

  const hemi = new THREE.HemisphereLight('#8899bb', '#0c0e14', 0.36);
  group.add(hemi);

  // Engraved horological display pedestal
  const pedestal = new THREE.Mesh(
    new THREE.CylinderGeometry(3.8, 4.02, 0.16, 72),
    new THREE.MeshStandardMaterial({ color: '#14171d', metalness: 0.9, roughness: 0.32 }),
  );
  pedestal.position.y = -0.08;
  pedestal.receiveShadow = true;
  group.add(pedestal);

  const rimRing = new THREE.Mesh(
    new THREE.TorusGeometry(3.82, 0.052, 14, 112),
    new THREE.MeshStandardMaterial({ color: '#cfa357', metalness: 1.0, roughness: 0.24 }),
  );
  rimRing.rotation.x = Math.PI * 0.5;
  rimRing.position.y = 0.0;
  group.add(rimRing);

  for (let i = 1; i <= 3; i++) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(3.8 * (i / 4), 0.012, 8, 96),
      new THREE.MeshStandardMaterial({ color: '#3c4250', metalness: 0.92, roughness: 0.36 }),
    );
    ring.rotation.x = Math.PI * 0.5;
    ring.position.y = 0.005;
    group.add(ring);
  }

  // 72 precision vernier radial tick marks emphasizing the dragon's minute handcrafted scale
  const tickGeom = new THREE.BoxGeometry(0.014, 0.006, 0.11);
  const tickMat = new THREE.MeshStandardMaterial({ color: '#cfa357', metalness: 0.96, roughness: 0.26 });
  const ticks = new THREE.InstancedMesh(tickGeom, tickMat, 72);
  const _tm = new THREE.Matrix4();
  const _tq = new THREE.Quaternion();
  const _te = new THREE.Euler();
  const _tp = new THREE.Vector3();
  const _ts = new THREE.Vector3();
  for (let i = 0; i < 72; i++) {
    const ang = (i / 72) * Math.PI * 2;
    const isMajor = i % 6 === 0;
    const r = isMajor ? 3.58 : 3.63;
    _tp.set(Math.sin(ang) * r, 0.004, Math.cos(ang) * r);
    _te.set(0, ang, 0);
    _tq.setFromEuler(_te);
    _ts.set(isMajor ? 1.5 : 0.85, 1, isMajor ? 1.65 : 0.9);
    _tm.compose(_tp, _tq, _ts);
    ticks.setMatrixAt(i, _tm);
  }
  ticks.instanceMatrix.needsUpdate = true;
  ticks.receiveShadow = true;
  group.add(ticks);

  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(36, 64),
    new THREE.MeshStandardMaterial({ color: '#0a0c11', metalness: 0.2, roughness: 0.9 }),
  );
  floor.rotation.x = -Math.PI * 0.5;
  floor.position.y = -0.16;
  floor.receiveShadow = true;
  group.add(floor);

  function applyPreset(presetId) {
    if (envRT) {
      envRT.dispose();
      envRT = null;
    }
    envRT = createStudioEnvironment(renderer, scene, presetId);
    const sky = presetId === 'daylightSky' ? '#9fc0ff' : presetId === 'obsidianGallery' ? '#050608' : '#0a0c10';
    scene.background = new THREE.Color(sky);
    scene.fog = new THREE.FogExp2(sky, 0.026);
    underBounce.intensity = presetId === 'daylightSky' ? 0.18 : presetId === 'obsidianGallery' ? 0.22 : 0.28;
  }
  applyPreset('forgeStudio');

  function setShadowResolution(size) {
    const s = size || 2048;
    key.shadow.mapSize.set(s, s);
    if (key.shadow.map) {
      key.shadow.map.dispose();
      key.shadow.map = null;
    }
  }

  function trackTarget(worldPos) {
    if (!worldPos) return;
    key.target.position.copy(worldPos);
    key.position.set(worldPos.x - 5.2, worldPos.y + 8.2, worldPos.z + 5.0);
    underBounce.position.set(worldPos.x, worldPos.y - 1.8, worldPos.z);
    key.target.updateMatrixWorld();
  }

  function dispose() {
    if (envRT) envRT.dispose();
    group.traverse((o) => {
      if (o.isMesh) {
        o.geometry.dispose();
        o.material.dispose();
      }
    });
    scene.remove(group);
  }

  return { setPreset: applyPreset, setShadowResolution, trackTarget, dispose, key, rim, hemi, underBounce };
}
