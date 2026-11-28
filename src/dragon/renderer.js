import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

export const QUALITY_MODES = {
  auto: { id: 'auto', label: 'Auto (HiDPI)' },
  ultra: { id: 'ultra', label: 'Ultra (2x SSAA)' },
  uhd4k: { id: 'uhd4k', label: 'True 4K (3840×2160)' },
};

/**
 * Luminance-preserving unsharp-mask / micro-contrast GLSL shader for ShaderPass.
 * Samples center, 4 cardinal, and 4 diagonal neighbors, computes clamped luminance
 * delta to prevent ringing/halos, and enhances scale edges, rivets, and wing ribs.
 */
export const SharpnessShader = {
  name: 'DragonSharpnessShader',
  uniforms: {
    tDiffuse: { value: null },
    uResolution: { value: new THREE.Vector2(1920, 1080) },
    uStrength: { value: 0.18 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uStrength;
    varying vec2 vUv;

    void main() {
      vec2 texel = 1.0 / max(uResolution, vec2(1.0));
      vec4 texelCenter = texture2D(tDiffuse, vUv);
      vec3 c  = max(texelCenter.rgb, vec3(0.0));
      vec3 n  = max(texture2D(tDiffuse, vUv + vec2(0.0, texel.y)).rgb, vec3(0.0));
      vec3 s  = max(texture2D(tDiffuse, vUv - vec2(0.0, texel.y)).rgb, vec3(0.0));
      vec3 e  = max(texture2D(tDiffuse, vUv + vec2(texel.x, 0.0)).rgb, vec3(0.0));
      vec3 w  = max(texture2D(tDiffuse, vUv - vec2(texel.x, 0.0)).rgb, vec3(0.0));
      vec3 ne = max(texture2D(tDiffuse, vUv + vec2(texel.x, texel.y)).rgb, vec3(0.0));
      vec3 nw = max(texture2D(tDiffuse, vUv + vec2(-texel.x, texel.y)).rgb, vec3(0.0));
      vec3 se = max(texture2D(tDiffuse, vUv + vec2(texel.x, -texel.y)).rgb, vec3(0.0));
      vec3 sw = max(texture2D(tDiffuse, vUv + vec2(-texel.x, -texel.y)).rgb, vec3(0.0));

      vec3 mn = min(c, min(min(n, s), min(e, w)));
      vec3 mx = max(c, max(max(n, s), max(e, w)));
      mn = 0.5 * (mn + min(mn, min(min(ne, nw), min(se, sw))));
      mx = 0.5 * (mx + max(mx, max(max(ne, nw), max(se, sw))));

      vec3 amp = clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0);
      vec3 weight = sqrt(amp) * (-0.18 * uStrength);
      vec3 sharpened = (c + (n + s + e + w) * weight) / (1.0 + 4.0 * weight);
      gl_FragColor = vec4(clamp(sharpened, 0.0, 1.0), texelCenter.a);
    }
  `,
};

/**
 * Creates the 4K-capable WebGLRenderer and MSAA HDR EffectComposer pipeline.
 */
export function createDragonRenderer(canvas, scene, camera, options = {}) {
  const coarse = Boolean(options.coarse); // phones: no MSAA, DPR capped by the caller
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: !coarse,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true,
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const isWebGL2 = renderer.capabilities.isWebGL2;
  const maxTex = renderer.capabilities.maxTextureSize || 4096;
  const maxSamples = coarse ? 0 : Math.min(4, renderer.capabilities.maxSamples || 0);

  let width = 1280;
  let height = 720;
  let lastCssWidth = 1280;
  let lastCssHeight = 720;
  let quality = 'auto';
  const dprCeiling = Number(options.maxDpr) > 0 ? Number(options.maxDpr) : 2.0;
  let adaptiveMaxDpr = dprCeiling;

  const target = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    samples: isWebGL2 ? maxSamples : 0,
  });

  const composer = new EffectComposer(renderer, target);
  const renderPass = new RenderPass(scene, camera);
  const sceneRenderStats = { calls: 0, triangles: 0, lines: 0, points: 0 };
  const origRenderPass = renderPass.render.bind(renderPass);
  renderPass.render = (ren, writeBuffer, readBuffer, deltaTime, maskActive) => {
    origRenderPass(ren, writeBuffer, readBuffer, deltaTime, maskActive);
    sceneRenderStats.calls = renderer.info.render.calls;
    sceneRenderStats.triangles = renderer.info.render.triangles;
    sceneRenderStats.lines = renderer.info.render.lines;
    sceneRenderStats.points = renderer.info.render.points;
  };
  // Threshold > 1.05 stops metallic specular glare from blooming white while igniting emissive/plasma
  // Soft-cap HDR peak inside luminosity high-pass so narrow metallic GGX fireflies cannot wash the screen
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.45, 0.14, 1.56);
  if (bloomPass.materialHighPassFilter && bloomPass.materialHighPassFilter.fragmentShader) {
    bloomPass.materialHighPassFilter.fragmentShader =
      bloomPass.materialHighPassFilter.fragmentShader.replace(
        'vec4 texel = texture2D( tDiffuse, vUv );',
        'vec4 texel = texture2D( tDiffuse, vUv );\n  texel.rgb = min(texel.rgb, vec3(1.66));',
      );
    bloomPass.materialHighPassFilter.needsUpdate = true;
  }
  const outputPass = new OutputPass();
  const sharpnessPass = new ShaderPass(SharpnessShader);

  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(outputPass);
  composer.addPass(sharpnessPass);

  function getUHD4KDimensions() {
    const w = Math.min(3840, maxTex);
    const h = Math.round((w * 9) / 16);
    return { w, h };
  }

  function applyBufferSize(bufferWidth, bufferHeight) {
    width = Math.max(1, Math.round(bufferWidth));
    height = Math.max(1, Math.round(bufferHeight));
    renderer.setPixelRatio(1);
    // Keep canvas CSS box viewport-locked (100% via CSS) even when internal buffer scales by DPR or UHD4K
    renderer.setSize(width, height, false);
    if (canvas && canvas.style) {
      canvas.style.width = '';
      canvas.style.height = '';
    }
    composer.setSize(width, height);
    bloomPass.resolution.set(width, height);
    sharpnessPass.uniforms.uResolution.value.set(width, height);
  }

  function setSize(cssWidth, cssHeight) {
    lastCssWidth = Math.max(1, cssWidth);
    lastCssHeight = Math.max(1, cssHeight);
    if (quality === 'uhd4k') {
      const { w, h } = getUHD4KDimensions();
      applyBufferSize(w, h);
      return;
    }
    const deviceDpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const dpr = quality === 'ultra' ? Math.max(deviceDpr, 2) : Math.min(deviceDpr, adaptiveMaxDpr);
    applyBufferSize(lastCssWidth * dpr, lastCssHeight * dpr);
  }

  function setQuality(mode) {
    quality = QUALITY_MODES[mode] ? mode : 'auto';
    if (quality === 'uhd4k') {
      const { w, h } = getUHD4KDimensions();
      if (camera && camera.isPerspectiveCamera) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
      applyBufferSize(w, h);
    } else {
      if (camera && camera.isPerspectiveCamera && lastCssHeight > 0) {
        camera.aspect = lastCssWidth / lastCssHeight;
        camera.updateProjectionMatrix();
      }
      setSize(lastCssWidth, lastCssHeight);
    }
  }

  function setExposure(value) {
    renderer.toneMappingExposure = value;
  }

  function setSharpness(value) {
    sharpnessPass.uniforms.uStrength.value = Math.min(0.22, Math.max(0, Number(value) || 0));
  }

  function setBloom(value) {
    bloomPass.strength = value;
  }

  function setBloomThreshold(value) {
    bloomPass.threshold = Math.max(1.06, Number(value) || 1.12);
  }

  function setMaxDpr(dpr) {
    adaptiveMaxDpr = Math.min(dprCeiling, Math.max(0.75, Number(dpr) || dprCeiling));
    if (quality === 'auto') {
      setSize(lastCssWidth, lastCssHeight);
    }
  }

  function getRenderStats() {
    const mem = renderer.info.memory;
    return {
      calls: sceneRenderStats.calls,
      triangles: sceneRenderStats.triangles,
      lines: sceneRenderStats.lines,
      points: sceneRenderStats.points,
      geometries: mem ? mem.geometries : 0,
      textures: mem ? mem.textures : 0,
    };
  }

  function getResolutionInfo() {
    return { width, height, quality };
  }

  function capture4KSnapshot(filename = 'metal-dragon-4k.png') {
    const prevWidth = width;
    const prevHeight = height;
    const prevQuality = quality;
    const prevAspect = camera ? camera.aspect : 16 / 9;

    try {
      const { w, h } = getUHD4KDimensions();
      quality = 'uhd4k';
      if (camera && camera.isPerspectiveCamera) {
        camera.aspect = 3840 / 2160;
        camera.updateProjectionMatrix();
      }
      applyBufferSize(w, h, false);
      composer.render();

      const dataUrl = renderer.domElement.toDataURL('image/png');
      if (typeof document !== 'undefined') {
        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }
      return dataUrl;
    } finally {
      quality = prevQuality;
      if (camera && camera.isPerspectiveCamera) {
        camera.aspect = prevAspect;
        camera.updateProjectionMatrix();
      }
      applyBufferSize(prevWidth, prevHeight, prevQuality !== 'uhd4k');
    }
  }

  function render() {
    composer.render();
  }

  function dispose() {
    bloomPass.dispose();
    sharpnessPass.dispose();
    outputPass.dispose();
    composer.dispose();
    target.dispose();
    renderer.dispose();
  }

  return {
    renderer,
    composer,
    bloomPass,
    sharpnessPass,
    setSize,
    setQuality,
    setExposure,
    setSharpness,
    setBloom,
    setBloomThreshold,
    setMaxDpr,
    getResolutionInfo,
    getRenderStats,
    capture4KSnapshot,
    render,
    dispose,
  };
}
