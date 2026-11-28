import * as THREE from 'three';

const MAX_PARTICLES = 180;
const EMISSION_RATE = 135; // particles per second while active

const WHITE_HOT = new THREE.Color('#fff4d6');
const MOLTEN_GOLD = new THREE.Color('#ff9c2a');
const DEEP_EMBER = new THREE.Color('#a82008');

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Generates a soft procedural radial glow texture for molten spark particles.
 * Safely returns null in headless Node environments where `document` is undefined.
 */
function createGlowSpriteTexture() {
  if (typeof document === 'undefined') {
    return null;
  }

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.22, 'rgba(255, 240, 200, 0.92)');
  grad.addColorStop(0.5, 'rgba(255, 160, 56, 0.42)');
  grad.addColorStop(0.78, 'rgba(180, 40, 8, 0.12)');
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Creates the molten spark/ember particle breath effect and dynamic flickering PointLight.
 */
export function createBreathEffect(scene) {
  const group = new THREE.Group();
  group.name = 'dragonBreathFx';

  const positions = new Float32Array(MAX_PARTICLES * 3);
  const colors = new Float32Array(MAX_PARTICLES * 3);
  const sizes = new Float32Array(MAX_PARTICLES);

  const ages = new Float32Array(MAX_PARTICLES);
  const lifetimes = new Float32Array(MAX_PARTICLES);
  const velocities = new Float32Array(MAX_PARTICLES * 3);
  const baseSizes = new Float32Array(MAX_PARTICLES);
  const seeds = new Float32Array(MAX_PARTICLES);

  for (let i = 0; i < MAX_PARTICLES; i++) {
    ages[i] = 1;
    lifetimes[i] = 0;
    sizes[i] = 0;
    seeds[i] = (i * 1.61803398875) % 10;
  }

  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const colorAttr = new THREE.BufferAttribute(colors, 3);
  colorAttr.setUsage(THREE.DynamicDrawUsage);
  const sizeAttr = new THREE.BufferAttribute(sizes, 1);
  sizeAttr.setUsage(THREE.DynamicDrawUsage);

  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('color', colorAttr);
  geometry.setAttribute('size', sizeAttr);

  const glowTexture = createGlowSpriteTexture();

  const material = new THREE.PointsMaterial({
    size: 1.0,
    map: glowTexture,
    vertexColors: true,
    transparent: true,
    opacity: 0.52,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
    toneMapped: false,
  });

  // Bind the per-particle `size` BufferAttribute into PointsMaterial's vertex shader
  material.customProgramCacheKey = () => 'dragon-breath-particle-size';
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      'uniform float size;',
      'attribute float size;',
    );
  };

  const points = new THREE.Points(geometry, material);
  points.name = 'breathParticles';
  points.frustumCulled = false;
  group.add(points);

  const light = new THREE.PointLight('#ff7b24', 0, 5.0, 1);
  light.name = 'breathPointLight';
  light.castShadow = false;
  group.add(light);

  if (scene) {
    scene.add(group);
  }

  // Scratch vectors to avoid per-frame allocations
  const dirNorm = new THREE.Vector3(0, 0, 1);
  const orthoRef = new THREE.Vector3(0, 1, 0);
  const tangentRight = new THREE.Vector3(1, 0, 0);
  const tangentUp = new THREE.Vector3(0, 1, 0);
  const tmpColor = new THREE.Color();

  let elapsed = 0;
  let emitAccumulator = 0;
  let cursor = 0;
  let currentLightIntensity = 0;
  let hadLiveParticles = false;

  function findFreeSlot() {
    for (let n = 0; n < MAX_PARTICLES; n++) {
      const idx = (cursor + n) % MAX_PARTICLES;
      if (lifetimes[idx] <= 0 || ages[idx] >= lifetimes[idx]) {
        cursor = (idx + 1) % MAX_PARTICLES;
        return idx;
      }
    }
    // Overwrite oldest rotating slot if pool is saturated
    const idx = cursor;
    cursor = (cursor + 1) % MAX_PARTICLES;
    return idx;
  }

  function spawnParticle(origin) {
    const idx = findFreeSlot();
    const i3 = idx * 3;

    // Orthonormal cone spread around forwardWorldDir
    const angle = Math.random() * Math.PI * 2;
    const coneSpread = 0.04 + Math.pow(Math.random(), 1.35) * 0.24;
    const radialSin = Math.sin(coneSpread);
    const forwardCos = Math.cos(coneSpread);
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    const speed = 5.4 + Math.random() * 5.2;
    const vx =
      (dirNorm.x * forwardCos + (tangentRight.x * cosA + tangentUp.x * sinA) * radialSin) * speed;
    const vy =
      (dirNorm.y * forwardCos + (tangentRight.y * cosA + tangentUp.y * sinA) * radialSin) * speed;
    const vz =
      (dirNorm.z * forwardCos + (tangentRight.z * cosA + tangentUp.z * sinA) * radialSin) * speed;

    const jitter = 0.025;
    positions[i3] = origin.x + (Math.random() - 0.5) * jitter;
    positions[i3 + 1] = origin.y + (Math.random() - 0.5) * jitter;
    positions[i3 + 2] = origin.z + (Math.random() - 0.5) * jitter;

    velocities[i3] = vx;
    velocities[i3 + 1] = vy;
    velocities[i3 + 2] = vz;

    ages[idx] = 0;
    lifetimes[idx] = 0.42 + Math.random() * 0.48;
    baseSizes[idx] = 0.055 + Math.random() * 0.085;
    seeds[idx] = Math.random() * 100;

    colors[i3] = WHITE_HOT.r;
    colors[i3 + 1] = WHITE_HOT.g;
    colors[i3 + 2] = WHITE_HOT.b;
    sizes[idx] = baseSizes[idx] * 0.7;
  }

  function update(dt, isActive, originWorldPos, forwardWorldDir) {
    const clampedDt = Math.min(Math.max(dt || 0, 0), 0.05);
    elapsed += clampedDt;

    if (forwardWorldDir) {
      dirNorm.copy(forwardWorldDir);
      if (dirNorm.lengthSq() > 1e-6) {
        dirNorm.normalize();
      } else {
        dirNorm.set(0, 0, 1);
      }
    }

    if (Math.abs(dirNorm.y) > 0.92) {
      orthoRef.set(1, 0, 0);
    } else {
      orthoRef.set(0, 1, 0);
    }
    tangentRight.crossVectors(orthoRef, dirNorm).normalize();
    tangentUp.crossVectors(dirNorm, tangentRight).normalize();

    if (isActive && originWorldPos) {
      light.position.set(
        originWorldPos.x + dirNorm.x * 0.55,
        originWorldPos.y + dirNorm.y * 0.55,
        originWorldPos.z + dirNorm.z * 0.55,
      );

      emitAccumulator += EMISSION_RATE * clampedDt;
      const toSpawn = Math.min(24, Math.floor(emitAccumulator));
      emitAccumulator -= toSpawn;
      for (let s = 0; s < toSpawn; s++) {
        spawnParticle(originWorldPos);
      }
    } else {
      emitAccumulator = 0;
    }

    let liveCount = 0;
    const drag = Math.exp(-1.45 * clampedDt);

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const life = lifetimes[i];
      if (life <= 0) continue;

      const age = ages[i] + clampedDt;
      ages[i] = age;
      const i3 = i * 3;

      if (age >= life) {
        lifetimes[i] = 0;
        sizes[i] = 0;
        colors[i3] = 0;
        colors[i3 + 1] = 0;
        colors[i3 + 2] = 0;
        continue;
      }

      liveCount += 1;
      const u = clamp01(age / life);

      // Turbulent curl-like drift + upward heat buoyancy + aerodynamic drag
      const px = positions[i3];
      const py = positions[i3 + 1];
      const pz = positions[i3 + 2];
      const seed = seeds[i];

      const curlX = Math.sin(py * 5.2 + elapsed * 7.1 + seed) * 3.4;
      const curlY = Math.cos(pz * 4.7 + elapsed * 6.4 + seed * 0.7) * 2.6;
      const curlZ = Math.sin(px * 5.1 - elapsed * 5.9 + seed * 1.3) * 3.4;

      velocities[i3] = (velocities[i3] + curlX * clampedDt) * drag;
      velocities[i3 + 1] = (velocities[i3 + 1] + (1.85 + curlY) * clampedDt) * drag;
      velocities[i3 + 2] = (velocities[i3 + 2] + curlZ * clampedDt) * drag;

      positions[i3] = px + velocities[i3] * clampedDt;
      positions[i3 + 1] = py + velocities[i3 + 1] * clampedDt;
      positions[i3 + 2] = pz + velocities[i3 + 2] * clampedDt;

      // Color cooling: white-hot (#fff4d6) -> molten gold (#ff9c2a) -> deep ember (#a82008) -> fade out
      if (u < 0.24) {
        tmpColor.lerpColors(WHITE_HOT, MOLTEN_GOLD, u / 0.24);
      } else if (u < 0.72) {
        tmpColor.lerpColors(MOLTEN_GOLD, DEEP_EMBER, (u - 0.24) / 0.48);
      } else {
        const fade = 1 - (u - 0.72) / 0.28;
        tmpColor.copy(DEEP_EMBER).multiplyScalar(Math.max(0, fade));
      }

      colors[i3] = tmpColor.r;
      colors[i3 + 1] = tmpColor.g;
      colors[i3 + 2] = tmpColor.b;

      // Rapid bloom at mouth exit followed by ember contraction
      const envelope = Math.sin(u * Math.PI);
      sizes[i] = baseSizes[i] * (0.55 + 0.95 * envelope) * (1 - 0.45 * u);
    }

    if (liveCount > 0 || hadLiveParticles) {
      posAttr.needsUpdate = true;
      colorAttr.needsUpdate = true;
      sizeAttr.needsUpdate = true;
      hadLiveParticles = liveCount > 0;
    }

    // Dynamic flickering molten point light
    const flicker =
      0.86 +
      0.1 * Math.sin(elapsed * 37.0) +
      0.07 * Math.sin(elapsed * 61.3 + 1.1) +
      0.05 * Math.cos(elapsed * 93.7);
    const targetIntensity = isActive
      ? 1.65 * flicker
      : liveCount > 0
        ? (liveCount / MAX_PARTICLES) * 0.65 * flicker
        : 0;
    const rampRate = isActive ? 14 : 7;
    const alpha = 1 - Math.exp(-rampRate * clampedDt);
    currentLightIntensity += (targetIntensity - currentLightIntensity) * alpha;
    light.intensity = currentLightIntensity < 0.01 ? 0 : currentLightIntensity;
  }

  function dispose() {
    geometry.dispose();
    material.dispose();
    if (glowTexture) {
      glowTexture.dispose();
    }
    if (group.parent) {
      group.parent.remove(group);
    }
  }

  return {
    group,
    light,
    update,
    dispose,
  };
}
