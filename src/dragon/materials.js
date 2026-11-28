import * as THREE from 'three';

const HIGH_RES_SIZE = 2048;
const FILIGREE_SIZE = 1024;
const TWO_PI = Math.PI * 2;

/**
 * Five museum-grade forged metal alloy presets.
 * Every preset enforces metalness >= 0.9 for primary armor and scale plates.
 */
export const ALLOY_PRESETS = {
  damascusGunmetal: {
    label: 'Damascus Gunmetal',
    metalness: 0.95,
    roughness: 0.22,
    clearcoat: 0.48,
    clearcoatRoughness: 0.14,
    anisotropy: 0.72,
    iridescence: 0.2,
    iridescenceIOR: 1.48,
    envMapIntensity: 1.25,
    forgeIntensity: 2.2,
    colors: {
      armor: '#3f4754',
      scales: '#2c333e',
      trim: '#cfa357',
      underbelly: '#232830',
      wingFoil: '#614e42',
      horns: '#1e232a',
      claws: '#c6d0dd',
      forgeGlow: '#ff7b1a',
    },
  },
  chromeGold: {
    label: 'Chrome & 24K Gold',
    metalness: 0.98,
    roughness: 0.13,
    clearcoat: 0.6,
    clearcoatRoughness: 0.07,
    anisotropy: 0.82,
    iridescence: 0.14,
    iridescenceIOR: 1.38,
    envMapIntensity: 1.18,
    forgeIntensity: 2.2,
    colors: {
      armor: '#d6dde6',
      scales: '#9faab9',
      trim: '#ebb948',
      underbelly: '#3a414c',
      wingFoil: '#9e865a',
      horns: '#2d333e',
      claws: '#edf2f8',
      forgeGlow: '#2ee6ff',
    },
  },
  temperedBronze: {
    label: 'Tempered Bronze',
    metalness: 0.93,
    roughness: 0.26,
    clearcoat: 0.4,
    clearcoatRoughness: 0.18,
    anisotropy: 0.58,
    iridescence: 0.28,
    iridescenceIOR: 1.54,
    envMapIntensity: 1.22,
    forgeIntensity: 2.2,
    colors: {
      armor: '#845e3d',
      scales: '#5a3d27',
      trim: '#dfc07f',
      underbelly: '#27221f',
      wingFoil: '#526056',
      horns: '#30241b',
      claws: '#d2935e',
      forgeGlow: '#ff5514',
    },
  },
  bluedTitanium: {
    label: 'Blued Titanium',
    metalness: 0.96,
    roughness: 0.18,
    clearcoat: 0.54,
    clearcoatRoughness: 0.11,
    anisotropy: 0.76,
    iridescence: 0.68,
    iridescenceIOR: 1.66,
    envMapIntensity: 1.28,
    forgeIntensity: 2.3,
    colors: {
      armor: '#2e3a4e',
      scales: '#212b3d',
      trim: '#d7e0eb',
      underbelly: '#1b212b',
      wingFoil: '#444866',
      horns: '#161c26',
      claws: '#e0e8f2',
      forgeGlow: '#6bc8ff',
    },
  },
  rosePlatinum: {
    label: 'Rose Gold & Platinum',
    metalness: 0.97,
    roughness: 0.16,
    clearcoat: 0.58,
    clearcoatRoughness: 0.09,
    anisotropy: 0.8,
    iridescence: 0.22,
    iridescenceIOR: 1.44,
    envMapIntensity: 1.22,
    forgeIntensity: 2.2,
    colors: {
      armor: '#c8cfd8',
      scales: '#8d96a3',
      trim: '#df9c84',
      underbelly: '#33363e',
      wingFoil: '#a37568',
      horns: '#24272f',
      claws: '#f0f3f7',
      forgeGlow: '#ff9048',
    },
  },
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function hash2D(ix, iy, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
}

function tileValueNoise(u, v, periodX, periodY, seed) {
  const fx = u * periodX;
  const fy = v * periodY;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const rx = fx - x0;
  const ry = fy - y0;
  const tx = rx * rx * (3 - 2 * rx);
  const ty = ry * ry * (3 - 2 * ry);

  const ix0 = ((x0 % periodX) + periodX) % periodX;
  const iy0 = ((y0 % periodY) + periodY) % periodY;
  const ix1 = ix0 + 1 === periodX ? 0 : ix0 + 1;
  const iy1 = iy0 + 1 === periodY ? 0 : iy0 + 1;

  const n00 = hash2D(ix0, iy0, seed);
  const n10 = hash2D(ix1, iy0, seed);
  const n01 = hash2D(ix0, iy1, seed);
  const n11 = hash2D(ix1, iy1, seed);

  const a = n00 + (n10 - n00) * tx;
  const b = n01 + (n11 - n01) * tx;
  return a + (b - a) * ty;
}

function tileFbm(u, v, basePeriodX, basePeriodY, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = basePeriodX;
  let py = basePeriodY;

  for (let i = 0; i < octaves; i++) {
    sum += amp * tileValueNoise(u, v, px, py, seed + i * 97);
    norm += amp;
    px *= 2;
    py *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

function sampleBrushedGrain(u, v, seed) {
  const streak = tileFbm(u, v, 8, 256, 3, seed);
  const fineStreak = tileValueNoise(u, v, 16, 512, seed + 411);
  const scratchNoise = tileValueNoise(u + v * 0.22, v, 32, 256, seed + 733);
  const microScratch = Math.abs(scratchNoise - 0.5) < 0.012 ? -0.32 : 0;
  return clamp01(streak * 0.62 + fineStreak * 0.38 + microScratch);
}

function createCanvas(size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function configureTexture(canvas, colorSpace, maxAnisotropy) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = Math.min(Math.max(1, maxAnisotropy || 1), 16);
  tex.colorSpace = colorSpace;
  tex.needsUpdate = true;
  return tex;
}

function writeGrayscaleCanvas(field, size, minByte = 0, maxByte = 255) {
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const span = maxByte - minByte;

  for (let i = 0; i < field.length; i++) {
    const byte = Math.round(minByte + clamp01(field[i]) * span);
    const p = i * 4;
    data[p] = byte;
    data[p + 1] = byte;
    data[p + 2] = byte;
    data[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Analytical 3x3 Sobel gradient converter from tileable scalar heightfield
 * to tangent-space RGB normal map (+X right, +Y up in UV space, +Z out).
 */
function heightFieldToNormalCanvas(heightField, size, strength) {
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    const ym = y === 0 ? size - 1 : y - 1;
    const yp = y + 1 === size ? 0 : y + 1;
    const rowM = ym * size;
    const row0 = y * size;
    const rowP = yp * size;

    for (let x = 0; x < size; x++) {
      const xm = x === 0 ? size - 1 : x - 1;
      const xp = x + 1 === size ? 0 : x + 1;

      const tl = heightField[rowM + xm];
      const t = heightField[rowM + x];
      const tr = heightField[rowM + xp];
      const l = heightField[row0 + xm];
      const r = heightField[row0 + xp];
      const bl = heightField[rowP + xm];
      const b = heightField[rowP + x];
      const br = heightField[rowP + xp];

      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);

      const nx = -dx * strength;
      const ny = dy * strength;
      const invLen = 1 / Math.hypot(nx, ny, 1);

      const p = (row0 + x) * 4;
      data[p] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
      data[p + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
      data[p + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      data[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Forged 2K Damascus steel pack: swirl billet layers, directional brushed steel lines,
 * clearcoat micro-scratch normal layer, cavity AO, and organic heat-temper thickness map.
 */
function buildForgedMetalPack(size, maxAnisotropy) {
  const len = size * size;
  const albedoField = new Float32Array(len);
  const heightField = new Float32Array(len);
  const clearcoatHeight = new Float32Array(len);
  const roughField = new Float32Array(len);
  const aoField = new Float32Array(len);
  const iridField = new Float32Array(len);
  const invSize = 1 / size;

  for (let y = 0; y < size; y++) {
    const v = y * invSize;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const u = x * invSize;
      const idx = row + x;

      const warp = tileFbm(u, v, 4, 4, 3, 101);
      const swirlPhase = (u * 5 + v * 2 + warp * 2.95) * TWO_PI;
      const damascus = 0.5 + 0.5 * Math.sin(swirlPhase + Math.sin(swirlPhase * 2.0) * 0.45);
      const brushed = sampleBrushedGrain(u, v, 307);
      const hammer = tileFbm(u, v, 14, 14, 3, 509);
      const dimple = Math.pow(hammer, 1.32);

      albedoField[idx] = clamp01(0.75 + damascus * 0.15 + brushed * 0.08 - (1 - dimple) * 0.07);
      heightField[idx] = clamp01(damascus * 0.25 + brushed * 0.33 + dimple * 0.42);
      clearcoatHeight[idx] = brushed;
      roughField[idx] = clamp01(0.28 + (1 - damascus) * 0.24 + (1 - brushed) * 0.28 + (1 - dimple) * 0.16);
      aoField[idx] = clamp01(0.58 + dimple * 0.28 + damascus * 0.14);
      iridField[idx] = clamp01(0.32 + damascus * 0.46 + (1 - dimple) * 0.22);
    }
  }

  return {
    map: configureTexture(writeGrayscaleCanvas(albedoField, size, 36, 252), THREE.SRGBColorSpace, maxAnisotropy),
    normalMap: configureTexture(heightFieldToNormalCanvas(heightField, size, 2.5), THREE.NoColorSpace, maxAnisotropy),
    clearcoatNormalMap: configureTexture(heightFieldToNormalCanvas(clearcoatHeight, size, 1.25), THREE.NoColorSpace, maxAnisotropy),
    roughnessMap: configureTexture(writeGrayscaleCanvas(roughField, size, 28, 236), THREE.NoColorSpace, maxAnisotropy),
    aoMap: configureTexture(writeGrayscaleCanvas(aoField, size, 70, 255), THREE.NoColorSpace, maxAnisotropy),
    iridescenceThicknessMap: configureTexture(writeGrayscaleCanvas(iridField, size, 40, 255), THREE.NoColorSpace, maxAnisotropy),
  };
}

function evaluateScaleShape(lx, ly, u, v) {
  const absX = Math.abs(lx);
  const widthAtY = ly < 0 ? 0.94 - (-ly) * 0.34 : 0.94 * (1 - ly * 0.72);
  const edgeDist = widthAtY - absX;
  const bottomClip = 0.92 - ly;
  const dist = edgeDist < bottomClip ? edgeDist : bottomClip;
  if (dist <= 0) return null;

  const bevel = clamp01(dist / 0.17);
  const dorsalRidge = Math.max(0, 1 - absX * 2.35) * 0.38 * (1 - Math.abs(ly) * 0.3);
  const domeArg = clamp01(1 - (absX * 0.85) ** 2);
  const dome = Math.sqrt(domeArg) * 0.42;
  const striation = (tileValueNoise(u, v, 128, 32, 811) - 0.5) * 0.06;
  const height = clamp01(bevel * (0.45 + dome + dorsalRidge) + striation);
  const ao = clamp01(0.24 + bevel * 0.64 + dorsalRidge * 0.36 - Math.max(0, -ly) * 0.14);

  return { height, bevel, ao };
}

/**
 * 2K overlapping beveled diamond dragon micro-scales with sharp central keel ridge & crevice AO.
 */
function buildMicroScalePack(size, maxAnisotropy) {
  const len = size * size;
  const heightField = new Float32Array(len);
  const roughField = new Float32Array(len);
  const aoField = new Float32Array(len);
  const invSize = 1 / size;

  const cols = 16;
  const rows = 16;

  for (let y = 0; y < size; y++) {
    const v = y * invSize;
    const row = y * size;
    const baseRow = Math.floor(v * rows);

    for (let x = 0; x < size; x++) {
      const u = x * invSize;
      const idx = row + x;

      let bestHeight = 0.04;
      let bestAo = 0.18;
      let bestBevel = 0;

      for (let dr = -1; dr <= 1; dr++) {
        const rIdx = ((baseRow + dr) % rows + rows) % rows;
        const stagger = (rIdx & 1) ? 0.5 : 0;
        const baseCol = Math.floor(u * cols - stagger);

        for (let dc = 0; dc <= 1; dc++) {
          const cIdx = ((baseCol + dc) % cols + cols) % cols;
          const cx = (cIdx + stagger + 0.5) / cols;
          const cy = (rIdx + 0.5) / rows;

          let dx = u - cx;
          let dy = v - cy;
          if (dx > 0.5) dx -= 1;
          else if (dx < -0.5) dx += 1;
          if (dy > 0.5) dy -= 1;
          else if (dy < -0.5) dy += 1;

          const lx = dx * cols * 1.85;
          const ly = dy * rows * 1.45;
          if (Math.abs(lx) > 1.05 || Math.abs(ly) > 1.05) continue;

          const sample = evaluateScaleShape(lx, ly, u, v);
          if (sample) {
            const layerBias = (dr + 1) * 0.001 + sample.height;
            if (layerBias > bestHeight) {
              bestHeight = clamp01(sample.height);
              bestAo = sample.ao;
              bestBevel = sample.bevel;
            }
          }
        }
      }

      const microGrain = tileValueNoise(u, v, 96, 96, 919) * 0.06;
      heightField[idx] = clamp01(bestHeight + microGrain);
      aoField[idx] = bestAo;
      roughField[idx] = clamp01(0.84 - bestBevel * 0.46 + microGrain);
    }
  }

  return {
    normalMap: configureTexture(heightFieldToNormalCanvas(heightField, size, 4.4), THREE.NoColorSpace, maxAnisotropy),
    roughnessMap: configureTexture(writeGrayscaleCanvas(roughField, size, 32, 238), THREE.NoColorSpace, maxAnisotropy),
    aoMap: configureTexture(writeGrayscaleCanvas(aoField, size, 24, 255), THREE.NoColorSpace, maxAnisotropy),
  };
}

/**
 * Fine geometric armor filigree engraving seams, beveled inset panels, and domed micro-rivets.
 */
function buildFiligreePack(size, maxAnisotropy) {
  const len = size * size;
  const heightField = new Float32Array(len);
  const roughField = new Float32Array(len);
  const aoField = new Float32Array(len);
  const panels = 8;
  const invSize = 1 / size;

  for (let y = 0; y < size; y++) {
    const v = y * invSize;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const u = x * invSize;
      const idx = row + x;

      const px = (u * panels) % 1;
      const py = (v * panels) % 1;
      const ax = Math.abs(px - 0.5) * 2;
      const ay = Math.abs(py - 0.5) * 2;

      const borderDist = Math.min(1 - ax, 1 - ay);
      const seam = borderDist < 0.07 ? -0.48 * (1 - borderDist / 0.07) : 0;
      const diamondDist = Math.abs(ax + ay - 0.92);
      const innerGroove = diamondDist < 0.045 ? -0.36 * (1 - diamondDist / 0.045) : 0;

      const rx = ax - 0.78;
      const ry = ay - 0.78;
      const rivetR2 = rx * rx + ry * ry;
      const rivet = rivetR2 < 0.008 ? 0.55 * Math.sqrt(1 - rivetR2 / 0.008) : 0;

      const brushed = sampleBrushedGrain(u, v, 1201) * 0.14;
      const h = clamp01(0.55 + seam + innerGroove + rivet + brushed);

      heightField[idx] = h;
      roughField[idx] = clamp01(0.32 - rivet * 0.25 + (seam < 0 || innerGroove < 0 ? 0.44 : 0) + brushed * 0.35);
      aoField[idx] = clamp01(0.88 + seam * 0.7 + innerGroove * 0.65 + rivet * 0.12);
    }
  }

  return {
    normalMap: configureTexture(heightFieldToNormalCanvas(heightField, size, 3.4), THREE.NoColorSpace, maxAnisotropy),
    roughnessMap: configureTexture(writeGrayscaleCanvas(roughField, size, 28, 232), THREE.NoColorSpace, maxAnisotropy),
    aoMap: configureTexture(writeGrayscaleCanvas(aoField, size, 48, 255), THREE.NoColorSpace, maxAnisotropy),
  };
}

/**
 * Generates high-resolution tileable procedural PBR texture packs (2048px forged/scales, 1024px filigree).
 * Returns null safely in headless Node environments where `document` is undefined.
 */
export function createProceduralTextures(maxAnisotropy = 16) {
  if (typeof document === 'undefined') {
    return null;
  }

  const forgedMetal = buildForgedMetalPack(HIGH_RES_SIZE, maxAnisotropy);
  const microScale = buildMicroScalePack(HIGH_RES_SIZE, maxAnisotropy);
  const filigree = buildFiligreePack(FILIGREE_SIZE, maxAnisotropy);

  return {
    forgedMetal,
    microScale,
    filigree,
    dispose() {
      forgedMetal.map.dispose();
      forgedMetal.normalMap.dispose();
      forgedMetal.clearcoatNormalMap.dispose();
      forgedMetal.roughnessMap.dispose();
      forgedMetal.aoMap.dispose();
      forgedMetal.iridescenceThicknessMap.dispose();
      microScale.normalMap.dispose();
      microScale.roughnessMap.dispose();
      microScale.aoMap.dispose();
      filigree.normalMap.dispose();
      filigree.roughnessMap.dispose();
      filigree.aoMap.dispose();
    },
  };
}

const MATERIAL_KEYS = [
  'primaryArmor',
  'scalePlate',
  'accentTrim',
  'underbelly',
  'wingMembrane',
  'hornMetal',
  'clawMetal',
  'eyeIris',
  'eyeLens',
  'forgeGlow',
];

function applyMaterialState(materials) {
  const state = materials._state;
  const preset = ALLOY_PRESETS[state.presetKey] || ALLOY_PRESETS.damascusGunmetal;
  const { colors } = preset;
  const rScale = state.roughnessScale;
  const irid = state.iridescence;
  const forge = state.forgeIntensity;

  const {
    primaryArmor,
    scalePlate,
    accentTrim,
    underbelly,
    wingMembrane,
    hornMetal,
    clawMetal,
    eyeIris,
    eyeLens,
    forgeGlow,
  } = materials;

  primaryArmor.color.set(colors.armor);
  primaryArmor.metalness = Math.max(0.9, preset.metalness);
  primaryArmor.roughness = clamp01(preset.roughness * rScale);
  primaryArmor.clearcoat = preset.clearcoat;
  primaryArmor.clearcoatRoughness = preset.clearcoatRoughness;
  primaryArmor.anisotropy = preset.anisotropy;
  primaryArmor.anisotropyRotation = 0.25;
  primaryArmor.iridescence = irid;
  primaryArmor.iridescenceIOR = preset.iridescenceIOR;
  primaryArmor.iridescenceThicknessMinimum = 120;
  primaryArmor.iridescenceThicknessMaximum = 480;
  primaryArmor.envMapIntensity = preset.envMapIntensity;

  scalePlate.color.set(colors.scales);
  scalePlate.metalness = Math.max(0.9, preset.metalness - 0.01);
  scalePlate.roughness = clamp01(preset.roughness * 0.9 * rScale);
  scalePlate.clearcoat = preset.clearcoat * 0.88;
  scalePlate.clearcoatRoughness = preset.clearcoatRoughness;
  scalePlate.anisotropy = preset.anisotropy * 0.72;
  scalePlate.iridescence = clamp01(irid * 0.92);
  scalePlate.iridescenceIOR = preset.iridescenceIOR;
  scalePlate.iridescenceThicknessMinimum = 140;
  scalePlate.iridescenceThicknessMaximum = 520;
  scalePlate.envMapIntensity = preset.envMapIntensity * 1.08;

  accentTrim.color.set(colors.trim);
  accentTrim.metalness = Math.max(0.92, preset.metalness);
  accentTrim.roughness = clamp01(preset.roughness * 0.64 * rScale);
  accentTrim.clearcoat = Math.min(1, preset.clearcoat * 1.25);
  accentTrim.clearcoatRoughness = preset.clearcoatRoughness * 0.75;
  accentTrim.anisotropy = preset.anisotropy;
  accentTrim.iridescence = clamp01(irid * 0.45);
  accentTrim.iridescenceIOR = preset.iridescenceIOR;
  accentTrim.envMapIntensity = preset.envMapIntensity * 1.12;

  underbelly.color.set(colors.underbelly);
  underbelly.metalness = Math.max(0.86, preset.metalness - 0.04);
  underbelly.roughness = clamp01(preset.roughness * 1.18 * rScale);
  underbelly.clearcoat = preset.clearcoat * 0.42;
  underbelly.clearcoatRoughness = Math.min(1, preset.clearcoatRoughness * 1.35);
  underbelly.anisotropy = preset.anisotropy * 0.55;
  underbelly.iridescence = clamp01(irid * 0.4);
  underbelly.envMapIntensity = preset.envMapIntensity * 0.92;

  wingMembrane.color.set(colors.wingFoil);
  wingMembrane.metalness = Math.max(0.85, preset.metalness - 0.05);
  wingMembrane.roughness = clamp01(preset.roughness * 1.02 * rScale);
  wingMembrane.clearcoat = 0.6;
  wingMembrane.clearcoatRoughness = 0.13;
  wingMembrane.sheen = 0.7;
  wingMembrane.sheenRoughness = 0.28;
  wingMembrane.sheenColor.set(colors.trim);
  wingMembrane.iridescence = clamp01(Math.max(0.45, irid * 1.4 + 0.25));
  wingMembrane.iridescenceIOR = Math.max(1.5, preset.iridescenceIOR);
  wingMembrane.iridescenceThicknessMinimum = 150;
  wingMembrane.iridescenceThicknessMaximum = 560;
  wingMembrane.envMapIntensity = preset.envMapIntensity * 1.18;

  hornMetal.color.set(colors.horns);
  hornMetal.metalness = Math.max(0.88, preset.metalness - 0.03);
  hornMetal.roughness = clamp01(preset.roughness * 1.14 * rScale);
  hornMetal.clearcoat = preset.clearcoat * 0.68;
  hornMetal.clearcoatRoughness = preset.clearcoatRoughness * 1.05;
  hornMetal.anisotropy = preset.anisotropy * 0.85;
  hornMetal.iridescence = clamp01(irid * 0.55);
  hornMetal.envMapIntensity = preset.envMapIntensity;

  clawMetal.color.set(colors.claws);
  clawMetal.metalness = 0.98;
  clawMetal.roughness = clamp01(Math.max(0.05, preset.roughness * 0.38 * rScale));
  clawMetal.clearcoat = 0.78;
  clawMetal.clearcoatRoughness = 0.05;
  clawMetal.anisotropy = 0.92;
  clawMetal.iridescence = clamp01(irid * 0.35);
  clawMetal.envMapIntensity = preset.envMapIntensity * 1.25;

  eyeIris.color.set(colors.forgeGlow);
  eyeIris.emissive.set(colors.forgeGlow);
  eyeIris.emissiveIntensity = forge * 1.45;
  eyeIris.metalness = 0.35;
  eyeIris.roughness = 0.14;
  eyeIris.clearcoat = 0.85;

  eyeLens.envMapIntensity = preset.envMapIntensity * 1.3;

  forgeGlow.color.set(colors.forgeGlow);
  forgeGlow.emissive.set(colors.forgeGlow);
  forgeGlow.emissiveIntensity = forge;
  forgeGlow.metalness = 0.55;
  forgeGlow.roughness = 0.22;
}

/**
 * Builds all physical materials for the articulated metallic dragon.
 * Safely accepts `textures = null` for headless tests or fallback rendering.
 */
export function createDragonMaterials(textures, presetKey = 'damascusGunmetal') {
  const resolvedKey = ALLOY_PRESETS[presetKey] ? presetKey : 'damascusGunmetal';
  const preset = ALLOY_PRESETS[resolvedKey];

  const forged = textures?.forgedMetal || null;
  const scales = textures?.microScale || null;
  const filigree = textures?.filigree || null;

  const primaryArmor = new THREE.MeshPhysicalMaterial({
    ...(forged && {
      map: forged.map,
      normalMap: forged.normalMap,
      clearcoatNormalMap: forged.clearcoatNormalMap,
      clearcoatNormalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: forged.roughnessMap,
      aoMap: forged.aoMap,
      aoMapIntensity: 0.75,
      iridescenceThicknessMap: forged.iridescenceThicknessMap,
    }),
    normalScale: new THREE.Vector2(0.95, 0.95),
  });

  const scalePlate = new THREE.MeshPhysicalMaterial({
    ...(forged && {
      map: forged.map,
      clearcoatNormalMap: forged.clearcoatNormalMap,
      clearcoatNormalScale: new THREE.Vector2(0.35, 0.35),
      iridescenceThicknessMap: forged.iridescenceThicknessMap,
    }),
    ...(scales && {
      normalMap: scales.normalMap,
      roughnessMap: scales.roughnessMap,
      aoMap: scales.aoMap,
      aoMapIntensity: 0.92,
    }),
    normalScale: new THREE.Vector2(1.25, 1.25),
  });

  const accentTrim = new THREE.MeshPhysicalMaterial({
    ...(forged && {
      map: forged.map,
      clearcoatNormalMap: forged.clearcoatNormalMap,
      clearcoatNormalScale: new THREE.Vector2(0.3, 0.3),
    }),
    ...(filigree && {
      normalMap: filigree.normalMap,
      roughnessMap: filigree.roughnessMap,
      aoMap: filigree.aoMap,
      aoMapIntensity: 0.85,
    }),
    normalScale: new THREE.Vector2(1.05, 1.05),
  });

  const underbelly = new THREE.MeshPhysicalMaterial({
    ...(forged && {
      map: forged.map,
      normalMap: forged.normalMap,
      roughnessMap: forged.roughnessMap,
      aoMap: forged.aoMap,
      aoMapIntensity: 0.8,
    }),
    normalScale: new THREE.Vector2(0.78, 0.78),
  });

  const wingMembrane = new THREE.MeshPhysicalMaterial({
    side: THREE.DoubleSide,
    ...(forged && {
      normalMap: forged.normalMap,
      clearcoatNormalMap: forged.clearcoatNormalMap,
      clearcoatNormalScale: new THREE.Vector2(0.35, 0.35),
      roughnessMap: forged.roughnessMap,
      iridescenceThicknessMap: forged.iridescenceThicknessMap,
    }),
    normalScale: new THREE.Vector2(0.62, 0.62),
  });

  const hornMetal = new THREE.MeshPhysicalMaterial({
    ...(forged && {
      normalMap: forged.normalMap,
      roughnessMap: forged.roughnessMap,
      aoMap: forged.aoMap,
      aoMapIntensity: 0.72,
    }),
    normalScale: new THREE.Vector2(0.82, 0.82),
  });

  const clawMetal = new THREE.MeshPhysicalMaterial({
    ...(forged && {
      normalMap: forged.normalMap,
      clearcoatNormalMap: forged.clearcoatNormalMap,
      clearcoatNormalScale: new THREE.Vector2(0.25, 0.25),
      roughnessMap: forged.roughnessMap,
    }),
    normalScale: new THREE.Vector2(0.45, 0.45),
  });

  const eyeIris = new THREE.MeshPhysicalMaterial({
    toneMapped: false,
  });

  const eyeLens = new THREE.MeshPhysicalMaterial({
    color: '#ffffff',
    transparent: true,
    opacity: 0.28,
    roughness: 0.02,
    metalness: 0.1,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    ior: 1.5,
    depthWrite: false,
  });

  const forgeGlow = new THREE.MeshPhysicalMaterial({
    toneMapped: false,
  });

  const materials = {
    primaryArmor,
    scalePlate,
    accentTrim,
    underbelly,
    wingMembrane,
    hornMetal,
    clawMetal,
    eyeIris,
    eyeLens,
    forgeGlow,
    _state: {
      presetKey: resolvedKey,
      roughnessScale: 1.0,
      iridescence: preset.iridescence,
      forgeIntensity: preset.forgeIntensity,
    },
    dispose() {
      for (const key of MATERIAL_KEYS) {
        materials[key]?.dispose();
      }
    },
  };

  applyMaterialState(materials);
  return materials;
}

/**
 * Switches the active forged-metal alloy preset across all dragon materials in place.
 */
export function applyAlloyPreset(materials, presetKey) {
  if (!materials?._state) return;
  const resolvedKey = ALLOY_PRESETS[presetKey] ? presetKey : 'damascusGunmetal';
  const preset = ALLOY_PRESETS[resolvedKey];
  materials._state.presetKey = resolvedKey;
  materials._state.iridescence = preset.iridescence;
  materials._state.forgeIntensity = preset.forgeIntensity;
  applyMaterialState(materials);
}

/**
 * Live-updates roughness multiplier, heat-tempered iridescence, and forge emissive glow.
 */
export function updateMaterialParams(materials, params = {}) {
  if (!materials?._state) return;
  const { roughnessScale, iridescence, forgeIntensity } = params;
  if (typeof roughnessScale === 'number' && Number.isFinite(roughnessScale)) {
    materials._state.roughnessScale = Math.max(0.2, Math.min(2.5, roughnessScale));
  }
  if (typeof iridescence === 'number' && Number.isFinite(iridescence)) {
    materials._state.iridescence = clamp01(iridescence);
  }
  if (typeof forgeIntensity === 'number' && Number.isFinite(forgeIntensity)) {
    materials._state.forgeIntensity = Math.max(0, Math.min(6, forgeIntensity));
  }
  applyMaterialState(materials);
}
