import * as THREE from 'three';

const MAX_FLAME_PARTICLES = 240;
/** Full-strength flame stream length in metres (the plasma cone's scaled length); gameplay uses it as breath range. */
export const BREATH_FLAME_REACH = 5.4;
const MAX_SMOKE_PARTICLES = 120;
const MAX_SCORCH_DECALS = 36;

const FLAME_EMISSION_RATE = 155; // flame particles/sec at full strength
const EMBER_EMISSION_RATE = 52;
const SMOKE_EMISSION_RATE = 46;
const SCORCH_SPAWN_INTERVAL = 0.14;

const WHITE_HOT = new THREE.Color(1.75, 1.25, 0.62); // Bounded by bloom high-pass clamp (2.15)
const PLASMA_AMBER = new THREE.Color(1.48, 0.56, 0.11);
const MOLTEN_GOLD = new THREE.Color(1.12, 0.28, 0.04);
const DEEP_EMBER = new THREE.Color(0.68, 0.09, 0.01);

const SMOKE_WARM = new THREE.Color('#7a5446');
const SMOKE_SOOT = new THREE.Color('#3e3a44');

const KIND_FLAME = 0;
const KIND_EMBER = 1;

const UP_VEC = new THREE.Vector3(0, 1, 0);
const LOCAL_CONE_FWD = new THREE.Vector3(0, 0, 1);

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Generates a soft procedural multi-lobe volumetric cloud/flame sprite texture.
 * Safely returns null in headless Node test environments without `document`.
 */
function createFireCloudTexture() {
  if (typeof document === 'undefined') return null;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, size, size);
  const lobes = [
    [64, 64, 58, 0.95],
    [48, 56, 36, 0.62],
    [80, 58, 34, 0.58],
    [62, 42, 34, 0.54],
    [64, 78, 38, 0.52],
  ];
  for (let i = 0; i < lobes.length; i++) {
    const [cx, cy, r, peak] = lobes[i];
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0.0, `rgba(255, 255, 255, ${peak})`);
    grad.addColorStop(0.32, `rgba(255, 244, 224, ${peak * 0.68})`);
    grad.addColorStop(0.68, `rgba(255, 200, 140, ${peak * 0.22})`);
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generates a soft translucent smoke billow sprite texture.
 */
function createSmokeTexture() {
  if (typeof document === 'undefined') return null;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, size, size);
  const lobes = [
    [64, 64, 56, 0.72],
    [46, 62, 38, 0.5],
    [82, 60, 36, 0.48],
    [64, 44, 34, 0.46],
  ];
  for (let i = 0; i < lobes.length; i++) {
    const [cx, cy, r, peak] = lobes[i];
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0.0, `rgba(255, 255, 255, ${peak})`);
    grad.addColorStop(0.45, `rgba(235, 232, 230, ${peak * 0.56})`);
    grad.addColorStop(0.82, `rgba(200, 196, 194, ${peak * 0.16})`);
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function patchPointsMaterialForSizeAndAlpha(material, cacheKey) {
  material.customProgramCacheKey = () => cacheKey;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader =
      'attribute float aAlpha;\nvarying float vParticleAlpha;\n' +
      shader.vertexShader
        .replace('uniform float size;', 'attribute float size;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vParticleAlpha = aAlpha;');
    shader.fragmentShader =
      'varying float vParticleAlpha;\n' +
      shader.fragmentShader.replace(
        'vec4 diffuseColor = vec4( diffuse, opacity );',
        'vec4 diffuseColor = vec4( diffuse, opacity * vParticleAlpha );',
      );
  };
}

/**
 * Volumetric Dragon Breath FX (Phase 3):
 * 1. Custom GLSL pressurized plasma core cone jet (AdditiveBlending).
 * 2. Terrain-aware billowing flame plume + hot rising embers (AdditiveBlending GPU Points).
 * 3. Separate billowing dark soot smoke plume (NormalBlending GPU Points).
 * 4. Terrain-impingement ground scorch decals (InstancedMesh pool cooling orange -> char over 6-8s).
 * 5. Dual flickering PointLights (throat emission + ground impact bounce illumination).
 */
export function createBreathEffect(scene) {
  const group = new THREE.Group();
  group.name = 'dragonBreathFx';

  const fireTex = createFireCloudTexture();
  const smokeTex = createSmokeTexture();

  // ---------------------------------------------------------------------------
  // 1. Custom GLSL Pressurized Plasma Core Cone Jet
  // ---------------------------------------------------------------------------
  // radiusTop (+Y -> +Z after rotateX(+PI/2)) flares wide to 0.28; radiusBottom sits narrow at throat (0,0,0)
  const coneGeo = new THREE.CylinderGeometry(0.28, 0.04, 1.0, 24, 18, true);
  coneGeo.rotateX(Math.PI * 0.5);
  coneGeo.translate(0, 0, 0.5); // Throat at (0,0,0), flares outward along +Z -> 1.0

  const coneMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uStrength: { value: 0 },
      uReachFrac: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uStrength;
      varying vec2 vUv;
      varying float vAxial;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vAxial = clamp(position.z, 0.0, 1.0);
        vec3 pos = position;
        float sway = (0.04 + 0.16 * vAxial * vAxial) * uStrength;
        float wave1 = sin(vAxial * 11.0 - uTime * 28.0 + position.x * 4.0);
        float wave2 = cos(vAxial * 8.5 - uTime * 22.0 + position.y * 5.0);
        pos.x += wave1 * sway;
        pos.y += wave2 * sway * 0.75;
        vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uStrength;
      uniform float uReachFrac;
      varying vec2 vUv;
      varying float vAxial;
      varying vec3 vNormalView;
      varying vec3 vViewDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      void main() {
        float reach = max(0.18, uReachFrac);
        if (vAxial > reach + 0.08) discard;

        vec2 flowUv = vec2(vUv.x * 16.0, vAxial * 6.5 - uTime * 15.0);
        float n1 = noise2(flowUv);
        float n2 = noise2(flowUv * 2.4 + vec2(2.3, -uTime * 7.5));
        float turb = n1 * 0.6 + n2 * 0.4;

        float entryFade = smoothstep(0.0, 0.08, vAxial);
        float tipFade = 1.0 - smoothstep(reach * 0.32, reach + 0.04, vAxial);
        float fresnel = pow(abs(dot(normalize(vNormalView), normalize(vViewDir))), 1.75);
        float streak = smoothstep(0.32, 0.92, turb + (1.0 - vAxial) * 0.25);

        float alpha = entryFade * tipFade * fresnel * streak * uStrength * 0.88;
        if (alpha < 0.008) discard;

        // Intense jagged fiery plasma filaments: hot gold-white throat -> deep molten orange -> crimson tongue
        vec3 whitePlasma = vec3(1.85, 1.25, 0.48);
        vec3 midAmber = vec3(1.72, 0.46, 0.05);
        vec3 outerFlame = vec3(1.05, 0.12, 0.01);
        vec3 col = mix(whitePlasma, midAmber, smoothstep(0.04, 0.32, vAxial));
        col = mix(col, outerFlame, smoothstep(0.28, 0.86, vAxial));
        col *= (0.85 + 0.55 * fresnel);

        gl_FragColor = vec4(col * alpha, alpha);
      }
    `,
  });

  const plasmaCone = new THREE.Mesh(coneGeo, coneMat);
  plasmaCone.name = 'breathPlasmaCone';
  plasmaCone.visible = false;
  plasmaCone.frustumCulled = false;
  plasmaCone.renderOrder = 4;
  group.add(plasmaCone);

  // ---------------------------------------------------------------------------
  // 2. Volumetric GPU Flame Plume + Rising Hot Embers (AdditiveBlending Points)
  // ---------------------------------------------------------------------------
  const flamePositions = new Float32Array(MAX_FLAME_PARTICLES * 3);
  const flameColors = new Float32Array(MAX_FLAME_PARTICLES * 3);
  const flameSizes = new Float32Array(MAX_FLAME_PARTICLES);
  const flameAlphas = new Float32Array(MAX_FLAME_PARTICLES);

  const flameAges = new Float32Array(MAX_FLAME_PARTICLES);
  const flameLifes = new Float32Array(MAX_FLAME_PARTICLES);
  const flameVels = new Float32Array(MAX_FLAME_PARTICLES * 3);
  const flameBaseSizes = new Float32Array(MAX_FLAME_PARTICLES);
  const flameSeeds = new Float32Array(MAX_FLAME_PARTICLES);
  const flameKinds = new Uint8Array(MAX_FLAME_PARTICLES);

  for (let i = 0; i < MAX_FLAME_PARTICLES; i++) {
    flameAges[i] = 1;
    flameSeeds[i] = (i * 1.61803398875) % 10;
  }

  const flameGeo = new THREE.BufferGeometry();
  const fPosAttr = new THREE.BufferAttribute(flamePositions, 3);
  fPosAttr.setUsage(THREE.DynamicDrawUsage);
  const fColAttr = new THREE.BufferAttribute(flameColors, 3);
  fColAttr.setUsage(THREE.DynamicDrawUsage);
  const fSizeAttr = new THREE.BufferAttribute(flameSizes, 1);
  fSizeAttr.setUsage(THREE.DynamicDrawUsage);
  const fAlphaAttr = new THREE.BufferAttribute(flameAlphas, 1);
  fAlphaAttr.setUsage(THREE.DynamicDrawUsage);

  flameGeo.setAttribute('position', fPosAttr);
  flameGeo.setAttribute('color', fColAttr);
  flameGeo.setAttribute('size', fSizeAttr);
  flameGeo.setAttribute('aAlpha', fAlphaAttr);

  const flameMat = new THREE.PointsMaterial({
    size: 1.0,
    map: fireTex,
    vertexColors: true,
    transparent: true,
    opacity: 0.48,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
    toneMapped: false,
  });
  patchPointsMaterialForSizeAndAlpha(flameMat, 'dragon-breath-flame-v3');

  const flamePoints = new THREE.Points(flameGeo, flameMat);
  flamePoints.name = 'breathParticles';
  flamePoints.frustumCulled = false;
  flamePoints.renderOrder = 5;
  flamePoints.visible = false;
  group.add(flamePoints);

  // ---------------------------------------------------------------------------
  // 3. Separate Alpha-Blended Dark Soot Smoke Plume (NormalBlending Points)
  // ---------------------------------------------------------------------------
  const smokePositions = new Float32Array(MAX_SMOKE_PARTICLES * 3);
  const smokeColors = new Float32Array(MAX_SMOKE_PARTICLES * 3);
  const smokeSizes = new Float32Array(MAX_SMOKE_PARTICLES);
  const smokeAlphas = new Float32Array(MAX_SMOKE_PARTICLES);

  const smokeAges = new Float32Array(MAX_SMOKE_PARTICLES);
  const smokeLifes = new Float32Array(MAX_SMOKE_PARTICLES);
  const smokeVels = new Float32Array(MAX_SMOKE_PARTICLES * 3);
  const smokeBaseSizes = new Float32Array(MAX_SMOKE_PARTICLES);
  const smokeSeeds = new Float32Array(MAX_SMOKE_PARTICLES);

  for (let i = 0; i < MAX_SMOKE_PARTICLES; i++) {
    smokeAges[i] = 1;
    smokeSeeds[i] = (i * 2.2360679775) % 10;
  }

  const smokeGeo = new THREE.BufferGeometry();
  const sPosAttr = new THREE.BufferAttribute(smokePositions, 3);
  sPosAttr.setUsage(THREE.DynamicDrawUsage);
  const sColAttr = new THREE.BufferAttribute(smokeColors, 3);
  sColAttr.setUsage(THREE.DynamicDrawUsage);
  const sSizeAttr = new THREE.BufferAttribute(smokeSizes, 1);
  sSizeAttr.setUsage(THREE.DynamicDrawUsage);
  const sAlphaAttr = new THREE.BufferAttribute(smokeAlphas, 1);
  sAlphaAttr.setUsage(THREE.DynamicDrawUsage);

  smokeGeo.setAttribute('position', sPosAttr);
  smokeGeo.setAttribute('color', sColAttr);
  smokeGeo.setAttribute('size', sSizeAttr);
  smokeGeo.setAttribute('aAlpha', sAlphaAttr);

  const smokeMat = new THREE.PointsMaterial({
    size: 1.0,
    map: smokeTex,
    vertexColors: true,
    transparent: true,
    opacity: 0.88,
    blending: THREE.NormalBlending,
    depthWrite: false,
    sizeAttenuation: true,
    toneMapped: true,
  });
  patchPointsMaterialForSizeAndAlpha(smokeMat, 'dragon-breath-smoke-v3');

  const smokePoints = new THREE.Points(smokeGeo, smokeMat);
  smokePoints.name = 'breathSootSmoke';
  smokePoints.frustumCulled = false;
  smokePoints.renderOrder = 3;
  smokePoints.visible = false;
  group.add(smokePoints);

  // ---------------------------------------------------------------------------
  // 4. InstancedMesh Pool of Ground Molten Scorch Decals (cooling over 6.5-8.0s)
  // ---------------------------------------------------------------------------
  const scorchGeo = new THREE.PlaneGeometry(1.0, 1.0, 1, 1);
  scorchGeo.rotateX(-Math.PI * 0.5); // Flat on XZ aligned with Y+ normal

  const scorchHeatArray = new Float32Array(MAX_SCORCH_DECALS);
  const scorchSeedArray = new Float32Array(MAX_SCORCH_DECALS);
  const scorchAlphaArray = new Float32Array(MAX_SCORCH_DECALS);

  const scorchHeatAttr = new THREE.InstancedBufferAttribute(scorchHeatArray, 1);
  scorchHeatAttr.setUsage(THREE.DynamicDrawUsage);
  const scorchSeedAttr = new THREE.InstancedBufferAttribute(scorchSeedArray, 1);
  scorchSeedAttr.setUsage(THREE.DynamicDrawUsage);
  const scorchAlphaAttr = new THREE.InstancedBufferAttribute(scorchAlphaArray, 1);
  scorchAlphaAttr.setUsage(THREE.DynamicDrawUsage);

  scorchGeo.setAttribute('aHeat', scorchHeatAttr);
  scorchGeo.setAttribute('aSeed', scorchSeedAttr);
  scorchGeo.setAttribute('aAlpha', scorchAlphaAttr);

  const scorchMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    toneMapped: false,
    vertexShader: /* glsl */ `
      attribute float aHeat;
      attribute float aSeed;
      attribute float aAlpha;
      varying vec2 vUv;
      varying float vHeat;
      varying float vSeed;
      varying float vAlpha;
      void main() {
        vUv = uv;
        vHeat = aHeat;
        vSeed = aSeed;
        vAlpha = aAlpha;
        vec4 mvPos = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          mvPos = instanceMatrix * mvPos;
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying float vHeat;
      varying float vSeed;
      varying float vAlpha;

      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      float noise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      void main() {
        if (vAlpha <= 0.005) discard;
        vec2 centered = (vUv - 0.5) * 2.0;
        float r = length(centered);
        float n = noise2(centered * 4.5 + vSeed);
        float edgeDist = r + (n - 0.5) * 0.34;
        if (edgeDist > 1.0) discard;

        float mask = 1.0 - smoothstep(0.45, 0.98, edgeDist);
        // Cracked obsidian magma veins
        float veinSignal = abs(noise2(centered * 7.5 + vSeed * 1.7) - 0.5);
        float crack = (1.0 - smoothstep(0.015, 0.14, veinSignal)) * (1.0 - smoothstep(0.1, 0.85, r));

        vec3 charredAsh = vec3(0.04, 0.035, 0.045);
        vec3 redCoal = vec3(1.15, 0.18, 0.03);
        vec3 moltenCore = vec3(2.55, 0.96, 0.18);

        float heatCore = clamp(vHeat * 1.25 - r * 0.45, 0.0, 1.0);
        vec3 glowCol = mix(redCoal, moltenCore, smoothstep(0.35, 0.95, vHeat));
        vec3 col = mix(charredAsh, glowCol, crack * heatCore * 1.35 + heatCore * 0.25);

        float finalAlpha = mask * vAlpha;
        gl_FragColor = vec4(col, finalAlpha);
      }
    `,
  });

  const scorchMesh = new THREE.InstancedMesh(scorchGeo, scorchMat, MAX_SCORCH_DECALS);
  scorchMesh.name = 'breathScorchDecals';
  scorchMesh.frustumCulled = false;
  scorchMesh.renderOrder = 2;
  scorchMesh.visible = false;
  group.add(scorchMesh);

  const scorchAges = new Float32Array(MAX_SCORCH_DECALS);
  const scorchLifes = new Float32Array(MAX_SCORCH_DECALS);
  const scorchPosX = new Float32Array(MAX_SCORCH_DECALS);
  const scorchPosY = new Float32Array(MAX_SCORCH_DECALS);
  const scorchPosZ = new Float32Array(MAX_SCORCH_DECALS);
  const scorchNormX = new Float32Array(MAX_SCORCH_DECALS);
  const scorchNormY = new Float32Array(MAX_SCORCH_DECALS);
  const scorchNormZ = new Float32Array(MAX_SCORCH_DECALS);
  const scorchYaw = new Float32Array(MAX_SCORCH_DECALS);
  const scorchRadius = new Float32Array(MAX_SCORCH_DECALS);

  for (let i = 0; i < MAX_SCORCH_DECALS; i++) {
    scorchAges[i] = 1;
    scorchLifes[i] = 0;
  }

  // ---------------------------------------------------------------------------
  // 5. Dual Flickering PointLights (Mouth + Ground Impact Bounce)
  // ---------------------------------------------------------------------------
  const light = new THREE.PointLight('#ff7b24', 0, 5.5, 1);
  light.name = 'breathPointLight';
  light.castShadow = false;
  group.add(light);

  const impactLight = new THREE.PointLight('#ff5e18', 0, 9.5, 1.3);
  impactLight.name = 'breathImpactPointLight';
  impactLight.castShadow = false;
  group.add(impactLight);

  if (scene) {
    scene.add(group);
  }

  // ---------------------------------------------------------------------------
  // Pre-allocated Scratch Math Objects (strictly zero per-frame allocations)
  // ---------------------------------------------------------------------------
  const dirNorm = new THREE.Vector3(0, 0, 1);
  const orthoRef = new THREE.Vector3(0, 1, 0);
  const tangentRight = new THREE.Vector3(1, 0, 0);
  const tangentUp = new THREE.Vector3(0, 1, 0);
  const tmpColor = new THREE.Color();
  const impactPos = new THREE.Vector3();
  const scorchNormal = new THREE.Vector3(0, 1, 0);
  const scorchMat4 = new THREE.Matrix4();
  const scorchPos = new THREE.Vector3();
  const scorchQuat = new THREE.Quaternion();
  const scorchYawQuat = new THREE.Quaternion();
  const scorchScale = new THREE.Vector3(1, 1, 1);
  const coneQuat = new THREE.Quaternion();

  let terrainHeightFn = null;
  let emissionMultiplier = 1.0;

  let elapsed = 0;
  let flameAccum = 0;
  let emberAccum = 0;
  let smokeAccum = 0;
  let scorchTimer = 0;

  let flameCursor = 0;
  let smokeCursor = 0;
  let scorchCursor = 0;

  let currentMouthLight = 0;
  let currentImpactLight = 0;
  let currentStrength = 0;
  let hadLiveFlames = false;
  let hadLiveSmoke = false;
  let hadLiveScorches = false;

  const stats = {
    liveFlames: 0,
    liveSmoke: 0,
    liveScorches: 0,
    impactHit: false,
    emissionMultiplier: 1.0,
  };

  function sampleGround(x, z, fn) {
    if (typeof fn === 'function') {
      const y = fn(x, z);
      return Number.isFinite(y) ? y : 0;
    }
    return 0;
  }

  function findFreeFlameSlot() {
    for (let n = 0; n < MAX_FLAME_PARTICLES; n++) {
      const idx = (flameCursor + n) % MAX_FLAME_PARTICLES;
      if (flameLifes[idx] <= 0 || flameAges[idx] >= flameLifes[idx]) {
        flameCursor = (idx + 1) % MAX_FLAME_PARTICLES;
        return idx;
      }
    }
    const idx = flameCursor;
    flameCursor = (flameCursor + 1) % MAX_FLAME_PARTICLES;
    return idx;
  }

  function findFreeSmokeSlot() {
    for (let n = 0; n < MAX_SMOKE_PARTICLES; n++) {
      const idx = (smokeCursor + n) % MAX_SMOKE_PARTICLES;
      if (smokeLifes[idx] <= 0 || smokeAges[idx] >= smokeLifes[idx]) {
        smokeCursor = (idx + 1) % MAX_SMOKE_PARTICLES;
        return idx;
      }
    }
    const idx = smokeCursor;
    smokeCursor = (smokeCursor + 1) % MAX_SMOKE_PARTICLES;
    return idx;
  }

  function findFreeScorchSlot() {
    for (let n = 0; n < MAX_SCORCH_DECALS; n++) {
      const idx = (scorchCursor + n) % MAX_SCORCH_DECALS;
      if (scorchLifes[idx] <= 0 || scorchAges[idx] >= scorchLifes[idx]) {
        scorchCursor = (idx + 1) % MAX_SCORCH_DECALS;
        return idx;
      }
    }
    const idx = scorchCursor;
    scorchCursor = (scorchCursor + 1) % MAX_SCORCH_DECALS;
    return idx;
  }

  function spawnFlameOrEmber(origin, kind, strength) {
    const idx = findFreeFlameSlot();
    const i3 = idx * 3;
    const isEmber = kind === KIND_EMBER;

    const angle = Math.random() * Math.PI * 2;
    const coneSpread = isEmber
      ? 0.08 + Math.random() * 0.34
      : 0.03 + Math.pow(Math.random(), 1.35) * 0.22;
    const radialSin = Math.sin(coneSpread);
    const forwardCos = Math.cos(coneSpread);
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    const speed = isEmber
      ? (4.5 + Math.random() * 6.5) * (0.6 + 0.4 * strength)
      : (7.5 + Math.random() * 6.0) * (0.55 + 0.45 * strength);

    flameVels[i3] = (dirNorm.x * forwardCos + (tangentRight.x * cosA + tangentUp.x * sinA) * radialSin) * speed;
    flameVels[i3 + 1] = (dirNorm.y * forwardCos + (tangentRight.y * cosA + tangentUp.y * sinA) * radialSin) * speed;
    flameVels[i3 + 2] = (dirNorm.z * forwardCos + (tangentRight.z * cosA + tangentUp.z * sinA) * radialSin) * speed;

    const jitter = isEmber ? 0.08 : 0.04;
    flamePositions[i3] = origin.x + (Math.random() - 0.5) * jitter;
    flamePositions[i3 + 1] = origin.y + (Math.random() - 0.5) * jitter;
    flamePositions[i3 + 2] = origin.z + (Math.random() - 0.5) * jitter;

    flameKinds[idx] = kind;
    flameAges[idx] = 0;
    flameLifes[idx] = isEmber ? 0.95 + Math.random() * 0.9 : 0.42 + Math.random() * 0.36;
    flameBaseSizes[idx] = isEmber ? 0.055 + Math.random() * 0.07 : 0.24 + Math.random() * 0.24;
    flameSeeds[idx] = Math.random() * 100;

    flameColors[i3] = WHITE_HOT.r;
    flameColors[i3 + 1] = WHITE_HOT.g;
    flameColors[i3 + 2] = WHITE_HOT.b;
    flameSizes[idx] = flameBaseSizes[idx] * 0.45;
    flameAlphas[idx] = 0.0;
  }

  function spawnSmoke(origin, hasImpact) {
    const idx = findFreeSmokeSlot();
    const i3 = idx * 3;
    const distAlong = hasImpact && Math.random() < 0.65
      ? 1.5 + Math.random() * 3.0
      : 0.9 + Math.random() * 2.8;

    const spreadAngle = Math.random() * Math.PI * 2;
    const radial = 0.14 + Math.random() * 0.48;

    smokePositions[i3] =
      origin.x + dirNorm.x * distAlong + (tangentRight.x * Math.cos(spreadAngle) + tangentUp.x * Math.sin(spreadAngle)) * radial;
    smokePositions[i3 + 1] =
      origin.y + dirNorm.y * distAlong + (tangentRight.y * Math.cos(spreadAngle) + tangentUp.y * Math.sin(spreadAngle)) * radial;
    smokePositions[i3 + 2] =
      origin.z + dirNorm.z * distAlong + (tangentRight.z * Math.cos(spreadAngle) + tangentUp.z * Math.sin(spreadAngle)) * radial;

    const drift = 0.6 + Math.random() * 1.1;
    smokeVels[i3] = dirNorm.x * 1.8 + (Math.random() - 0.5) * drift;
    smokeVels[i3 + 1] = 1.4 + Math.random() * 1.4;
    smokeVels[i3 + 2] = dirNorm.z * 1.8 + (Math.random() - 0.5) * drift;

    smokeAges[idx] = 0;
    smokeLifes[idx] = 1.25 + Math.random() * 0.95;
    smokeBaseSizes[idx] = 0.55 + Math.random() * 0.55;
    smokeSeeds[idx] = Math.random() * 100;
    smokeColors[i3] = SMOKE_WARM.r;
    smokeColors[i3 + 1] = SMOKE_WARM.g;
    smokeColors[i3 + 2] = SMOKE_WARM.b;
    smokeSizes[idx] = smokeBaseSizes[idx] * 0.5;
    smokeAlphas[idx] = 0.0;
  }

  function spawnScorch(px, py, pz, groundFn) {
    const idx = findFreeScorchSlot();
    const eps = 0.35;
    const hx0 = sampleGround(px - eps, pz, groundFn);
    const hx1 = sampleGround(px + eps, pz, groundFn);
    const hz0 = sampleGround(px, pz - eps, groundFn);
    const hz1 = sampleGround(px, pz + eps, groundFn);

    scorchNormal.set((hx0 - hx1) / (2 * eps), 1.0, (hz0 - hz1) / (2 * eps)).normalize();

    scorchAges[idx] = 0;
    scorchLifes[idx] = 6.5 + Math.random() * 1.5; // Cools over 6.5 - 8.0 seconds
    scorchPosX[idx] = px + (Math.random() - 0.5) * 0.28;
    scorchPosY[idx] = py;
    scorchPosZ[idx] = pz + (Math.random() - 0.5) * 0.28;
    scorchNormX[idx] = scorchNormal.x;
    scorchNormY[idx] = scorchNormal.y;
    scorchNormZ[idx] = scorchNormal.z;
    scorchYaw[idx] = Math.random() * Math.PI * 2;
    scorchRadius[idx] = 1.25 + Math.random() * 0.85;
  }

  function update(dt, isActive, originWorldPos, forwardWorldDir, strength = 1.0, getTerrainHeight = null) {
    const clampedDt = Math.min(Math.max(Number.isFinite(dt) ? dt : 0, 0), 0.05);
    elapsed += clampedDt;

    const activeStrength = isActive ? clamp01(Number.isFinite(strength) ? strength : 1.0) : 0;
    currentStrength += (activeStrength - currentStrength) * (1 - Math.exp(-16 * clampedDt));
    if (currentStrength < 0.005) currentStrength = 0;

    const activeTerrainFn = typeof getTerrainHeight === 'function' ? getTerrainHeight : terrainHeightFn;

    if (forwardWorldDir) {
      dirNorm.copy(forwardWorldDir);
      if (dirNorm.lengthSq() > 1e-6 && Number.isFinite(dirNorm.x)) {
        dirNorm.normalize();
      } else {
        dirNorm.set(0, 0, 1);
      }
    }

    orthoRef.set(Math.abs(dirNorm.y) > 0.92 ? 1 : 0, Math.abs(dirNorm.y) > 0.92 ? 0 : 1, 0);
    tangentRight.crossVectors(orthoRef, dirNorm).normalize();
    tangentUp.crossVectors(dirNorm, tangentRight).normalize();

    // Terrain ray march from origin along breath direction (zero alloc)
    const maxJetLen = BREATH_FLAME_REACH;
    let hitFound = false;
    let hitDist = maxJetLen;

    if (originWorldPos) {
      const steps = 14;
      const stepLen = 12.0 / steps;
      for (let s = 1; s <= steps; s++) {
        const d = s * stepLen;
        const sx = originWorldPos.x + dirNorm.x * d;
        const sy = originWorldPos.y + dirNorm.y * d;
        const sz = originWorldPos.z + dirNorm.z * d;
        const gy = sampleGround(sx, sz, activeTerrainFn);
        if (sy <= gy + 0.16) {
          hitFound = true;
          hitDist = Math.max(0.65, d - stepLen * 0.35);
          const hx = originWorldPos.x + dirNorm.x * hitDist;
          const hz = originWorldPos.z + dirNorm.z * hitDist;
          impactPos.set(hx, sampleGround(hx, hz, activeTerrainFn) + 0.04, hz);
          break;
        }
      }
      if (!hitFound) {
        impactPos.set(
          originWorldPos.x + dirNorm.x * 4.2,
          sampleGround(originWorldPos.x + dirNorm.x * 4.2, originWorldPos.z + dirNorm.z * 4.2, activeTerrainFn) + 0.04,
          originWorldPos.z + dirNorm.z * 4.2,
        );
      }
    }
    stats.impactHit = hitFound;

    // Update Custom GLSL Plasma Core Cone
    if (originWorldPos && currentStrength > 0.02) {
      plasmaCone.visible = true;
      plasmaCone.position.copy(originWorldPos);
      coneQuat.setFromUnitVectors(LOCAL_CONE_FWD, dirNorm);
      plasmaCone.quaternion.copy(coneQuat);
      const scaleLen = maxJetLen * (0.45 + 0.55 * currentStrength);
      const scaleRad = 0.72 + 0.35 * currentStrength;
      plasmaCone.scale.set(scaleRad, scaleRad, scaleLen);
      coneMat.uniforms.uTime.value = elapsed;
      coneMat.uniforms.uStrength.value = currentStrength;
      coneMat.uniforms.uReachFrac.value = Math.min(1.0, (hitDist + 0.45) / Math.max(scaleLen, 0.01));
    } else {
      plasmaCone.visible = false;
    }

    // Spawn flames, embers, soot smoke, and ground scorch decals while active
    if (isActive && originWorldPos && activeStrength > 0.05) {
      light.position.set(
        originWorldPos.x + dirNorm.x * 0.55,
        originWorldPos.y + dirNorm.y * 0.55,
        originWorldPos.z + dirNorm.z * 0.55,
      );

      const rateMult = emissionMultiplier * (0.35 + 0.65 * activeStrength);
      flameAccum += FLAME_EMISSION_RATE * rateMult * clampedDt;
      const flamesToSpawn = Math.min(26, Math.floor(flameAccum));
      flameAccum -= flamesToSpawn;
      for (let s = 0; s < flamesToSpawn; s++) {
        spawnFlameOrEmber(originWorldPos, KIND_FLAME, activeStrength);
      }

      emberAccum += EMBER_EMISSION_RATE * rateMult * clampedDt;
      const embersToSpawn = Math.min(10, Math.floor(emberAccum));
      emberAccum -= embersToSpawn;
      for (let s = 0; s < embersToSpawn; s++) {
        spawnFlameOrEmber(originWorldPos, KIND_EMBER, activeStrength);
      }

      smokeAccum += SMOKE_EMISSION_RATE * rateMult * clampedDt;
      const smokeToSpawn = Math.min(8, Math.floor(smokeAccum));
      smokeAccum -= smokeToSpawn;
      for (let s = 0; s < smokeToSpawn; s++) {
        spawnSmoke(originWorldPos, hitFound);
      }

      if ((hitFound || (impactPos.y - sampleGround(impactPos.x, impactPos.z, activeTerrainFn) < 2.0)) && activeStrength > 0.4) {
        scorchTimer -= clampedDt;
        if (scorchTimer <= 0) {
          scorchTimer = SCORCH_SPAWN_INTERVAL;
          const reachD = hitFound ? Math.min(hitDist, 3.2) : 1.35 + Math.random() * 0.85;
          const sx = hitFound ? impactPos.x : originWorldPos.x + dirNorm.x * reachD;
          const sz = hitFound ? impactPos.z : originWorldPos.z + dirNorm.z * reachD;
          spawnScorch(sx, sampleGround(sx, sz, activeTerrainFn) + 0.04, sz, activeTerrainFn);
        }
      }
    } else {
      flameAccum = 0;
      emberAccum = 0;
      smokeAccum = 0;
      scorchTimer = 0;
    }

    // Integrate flames & embers (with terrain surface roll deflection)
    let liveFlames = 0;
    const flameDrag = Math.exp(-1.55 * clampedDt);
    const emberDrag = Math.exp(-0.95 * clampedDt);

    for (let i = 0; i < MAX_FLAME_PARTICLES; i++) {
      const life = flameLifes[i];
      if (life <= 0) continue;

      const age = flameAges[i] + clampedDt;
      flameAges[i] = age;
      const i3 = i * 3;

      if (age >= life) {
        flameLifes[i] = 0;
        flameSizes[i] = 0;
        flameAlphas[i] = 0;
        continue;
      }

      liveFlames += 1;
      const u = clamp01(age / life);
      const isEmber = flameKinds[i] === KIND_EMBER;
      const drag = isEmber ? emberDrag : flameDrag;

      const px = flamePositions[i3];
      const py = flamePositions[i3 + 1];
      const pz = flamePositions[i3 + 2];
      const seed = flameSeeds[i];

      const curlStrength = isEmber ? 2.4 : 4.2;
      const curlX = Math.sin(py * 4.5 + elapsed * 7.8 + seed) * curlStrength;
      const curlY = Math.cos(pz * 4.2 + elapsed * 6.5 + seed * 0.7) * (curlStrength * 0.75);
      const curlZ = Math.sin(px * 4.6 - elapsed * 6.1 + seed * 1.3) * curlStrength;

      const buoyancy = isEmber ? -3.4 : 0.85;
      let vx = (flameVels[i3] + curlX * clampedDt) * drag;
      let vy = (flameVels[i3 + 1] + (buoyancy + curlY) * clampedDt) * drag;
      let vz = (flameVels[i3 + 2] + curlZ * clampedDt) * drag;

      let nx = px + vx * clampedDt;
      let ny = py + vy * clampedDt;
      let nz = pz + vz * clampedDt;

      // Terrain collision: flames billow & roll outward smoothly; heavy embers splatter scorch pools
      const gy = sampleGround(nx, nz, activeTerrainFn);
      const clearance = isEmber ? 0.05 : 0.14;
      if (ny < gy + clearance) {
        ny = gy + clearance;
        if (isEmber && activeStrength > 0.4 && scorchTimer <= 0 && Math.random() < 0.35) {
          scorchTimer = SCORCH_SPAWN_INTERVAL * 1.4;
          spawnScorch(nx, gy + 0.04, nz, activeTerrainFn);
        }
        vy = Math.abs(vy) * 0.22 + (isEmber ? 0.95 : 0.45);
        const rx = nx - impactPos.x;
        const rz = nz - impactPos.z;
        const rLen = Math.hypot(rx, rz);
        const spreadBoost = isEmber ? 1.8 : 2.9;
        if (rLen > 0.04) {
          vx += (rx / rLen) * spreadBoost * clampedDt * 8.0;
          vz += (rz / rLen) * spreadBoost * clampedDt * 8.0;
        } else {
          vx += Math.cos(seed) * spreadBoost;
          vz += Math.sin(seed) * spreadBoost;
        }
      }

      flameVels[i3] = vx;
      flameVels[i3 + 1] = vy;
      flameVels[i3 + 2] = vz;
      flamePositions[i3] = nx;
      flamePositions[i3 + 1] = ny;
      flamePositions[i3 + 2] = nz;

      if (u < 0.2) {
        tmpColor.lerpColors(WHITE_HOT, PLASMA_AMBER, u / 0.2);
      } else if (u < 0.58) {
        tmpColor.lerpColors(PLASMA_AMBER, MOLTEN_GOLD, (u - 0.2) / 0.38);
      } else {
        tmpColor.lerpColors(MOLTEN_GOLD, DEEP_EMBER, (u - 0.58) / 0.42);
      }

      flameColors[i3] = tmpColor.r;
      flameColors[i3 + 1] = tmpColor.g;
      flameColors[i3 + 2] = tmpColor.b;

      const fadeIn = Math.min(1.0, u / 0.1);
      const fadeOut = u > 0.58 ? 1.0 - (u - 0.58) / 0.42 : 1.0;
      const groundSoften = clamp01((ny - gy) / 0.18 + 0.35);
      flameAlphas[i] = fadeIn * fadeOut * (isEmber ? 0.95 : 0.72 * groundSoften);

      const grow = isEmber ? 1.0 - 0.45 * u : 0.65 + 1.45 * Math.pow(u, 0.75);
      flameSizes[i] = flameBaseSizes[i] * grow;
    }

    flamePoints.visible = liveFlames > 0;
    if (liveFlames > 0 || hadLiveFlames) {
      fPosAttr.needsUpdate = true;
      fColAttr.needsUpdate = true;
      fSizeAttr.needsUpdate = true;
      fAlphaAttr.needsUpdate = true;
      hadLiveFlames = liveFlames > 0;
    }

    // Integrate dark soot smoke particles
    let liveSmoke = 0;
    const smokeDrag = Math.exp(-1.1 * clampedDt);
    for (let i = 0; i < MAX_SMOKE_PARTICLES; i++) {
      const life = smokeLifes[i];
      if (life <= 0) continue;

      const age = smokeAges[i] + clampedDt;
      smokeAges[i] = age;
      const i3 = i * 3;
      if (age >= life) {
        smokeLifes[i] = 0;
        smokeSizes[i] = 0;
        smokeAlphas[i] = 0;
        continue;
      }

      liveSmoke += 1;
      const u = clamp01(age / life);
      const seed = smokeSeeds[i];

      const vx = (smokeVels[i3] + Math.sin(elapsed * 2.4 + seed) * 1.1 * clampedDt) * smokeDrag;
      const vy = (smokeVels[i3 + 1] + 1.65 * clampedDt) * smokeDrag;
      const vz = (smokeVels[i3 + 2] + Math.cos(elapsed * 2.1 + seed) * 1.1 * clampedDt) * smokeDrag;

      smokeVels[i3] = vx;
      smokeVels[i3 + 1] = vy;
      smokeVels[i3 + 2] = vz;

      const nx = smokePositions[i3] + vx * clampedDt;
      const ny = Math.max(smokePositions[i3 + 1] + vy * clampedDt, sampleGround(nx, smokePositions[i3 + 2] + vz * clampedDt, activeTerrainFn) + 0.2);
      const nz = smokePositions[i3 + 2] + vz * clampedDt;

      smokePositions[i3] = nx;
      smokePositions[i3 + 1] = ny;
      smokePositions[i3 + 2] = nz;

      tmpColor.lerpColors(SMOKE_WARM, SMOKE_SOOT, Math.min(1, u * 1.8));
      smokeColors[i3] = tmpColor.r;
      smokeColors[i3 + 1] = tmpColor.g;
      smokeColors[i3 + 2] = tmpColor.b;

      const sIn = Math.min(1.0, u / 0.22);
      const sOut = 1.0 - Math.pow(u, 1.35);
      smokeAlphas[i] = sIn * sOut * 0.65;
      smokeSizes[i] = smokeBaseSizes[i] * (0.65 + 2.1 * Math.pow(u, 0.8));
    }

    smokePoints.visible = liveSmoke > 0;
    if (liveSmoke > 0 || hadLiveSmoke) {
      sPosAttr.needsUpdate = true;
      sColAttr.needsUpdate = true;
      sSizeAttr.needsUpdate = true;
      sAlphaAttr.needsUpdate = true;
      hadLiveSmoke = liveSmoke > 0;
    }

    // Update cooling ground scorch decals (InstancedMesh)
    let liveScorches = 0;
    for (let i = 0; i < MAX_SCORCH_DECALS; i++) {
      const life = scorchLifes[i];
      if (life <= 0) continue;

      const age = scorchAges[i] + clampedDt;
      scorchAges[i] = age;
      if (age >= life) {
        scorchLifes[i] = 0;
        scorchHeatArray[i] = 0;
        scorchAlphaArray[i] = 0;
        continue;
      }

      const u = clamp01(age / life);
      const idx = liveScorches;
      liveScorches += 1;

      scorchPos.set(scorchPosX[i], scorchPosY[i], scorchPosZ[i]);
      scorchNormal.set(scorchNormX[i], scorchNormY[i], scorchNormZ[i]);
      scorchQuat.setFromUnitVectors(UP_VEC, scorchNormal);
      scorchYawQuat.setFromAxisAngle(scorchNormal, scorchYaw[i]);
      scorchQuat.premultiply(scorchYawQuat);
      const rad = scorchRadius[i] * (0.85 + 0.15 * Math.min(1, u * 5));
      scorchScale.set(rad, 1, rad);
      scorchMat4.compose(scorchPos, scorchQuat, scorchScale);
      scorchMesh.setMatrixAt(idx, scorchMat4);

      // Exponential thermal cooling from molten white-orange (t=0) -> black ash (t > 2.5s)
      scorchHeatArray[idx] = Math.exp(-age * 1.15);
      scorchSeedArray[idx] = scorchYaw[i] * 7.13;
      const sFadeIn = Math.min(1.0, age / 0.14);
      const sFadeOut = u > 0.72 ? 1.0 - (u - 0.72) / 0.28 : 1.0;
      scorchAlphaArray[idx] = sFadeIn * sFadeOut * 0.92;
    }

    scorchMesh.count = liveScorches;
    scorchMesh.visible = liveScorches > 0;
    if (liveScorches > 0 || hadLiveScorches) {
      scorchMesh.instanceMatrix.needsUpdate = true;
      scorchHeatAttr.needsUpdate = true;
      scorchSeedAttr.needsUpdate = true;
      scorchAlphaAttr.needsUpdate = true;
      hadLiveScorches = liveScorches > 0;
    }

    stats.liveFlames = liveFlames;
    stats.liveSmoke = liveSmoke;
    stats.liveScorches = liveScorches;

    // Flickering dynamic PointLights
    const flicker =
      0.86 +
      0.11 * Math.sin(elapsed * 37.0) +
      0.07 * Math.sin(elapsed * 61.3 + 1.1) +
      0.05 * Math.cos(elapsed * 93.7);
    const targetMouth = isActive
      ? (0.9 + 1.1 * activeStrength) * flicker
      : liveFlames > 0
        ? (liveFlames / MAX_FLAME_PARTICLES) * 0.65 * flicker
        : 0;
    const rampMouth = isActive ? 14 : 7;
    currentMouthLight += (targetMouth - currentMouthLight) * (1 - Math.exp(-rampMouth * clampedDt));
    light.intensity = currentMouthLight < 0.01 ? 0 : currentMouthLight;

    const targetImpact =
      isActive && (hitFound || originWorldPos?.y < 2.5)
        ? 2.6 * activeStrength * flicker
        : liveScorches > 0
          ? 0.42 * flicker
          : 0;
    currentImpactLight += (targetImpact - currentImpactLight) * (1 - Math.exp(-12 * clampedDt));
    impactLight.intensity = currentImpactLight < 0.01 ? 0 : currentImpactLight;
    impactLight.position.copy(impactPos).addScaledVector(UP_VEC, 0.45);
  }

  function setTerrainHeightFn(fn) {
    terrainHeightFn = typeof fn === 'function' ? fn : null;
  }

  function setEmissionMultiplier(scale) {
    const s = Number.isFinite(scale) ? scale : 1.0;
    emissionMultiplier = Math.min(1.5, Math.max(0.2, s));
    stats.emissionMultiplier = emissionMultiplier;
  }

  function dispose() {
    coneGeo.dispose();
    coneMat.dispose();
    flameGeo.dispose();
    flameMat.dispose();
    smokeGeo.dispose();
    smokeMat.dispose();
    scorchGeo.dispose();
    scorchMat.dispose();
    if (fireTex) fireTex.dispose();
    if (smokeTex) smokeTex.dispose();
    if (group.parent) group.parent.remove(group);
  }

  return {
    group,
    light,
    impactLight,
    plasmaCone,
    scorchMesh,
    stats,
    update,
    setTerrainHeightFn,
    setEmissionMultiplier,
    dispose,
  };
}
