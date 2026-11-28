/**
 * Procedural Web Audio Horror Engine for Y Ddraig.
 * Zero external audio assets; routed through DynamicsCompressorNode + master GainNode
 * with smooth exponential ramps to eliminate clipping and clicks.
 */
export function createDragonAudio() {
  const noop = {
    unlock() {},
    isMuted: () => false,
    setMuted() {},
    toggleMute: () => false,
    setIdleRumble() {},
    setBreathActive() {},
    triggerFootstep() {},
    triggerWingFlap() {},
    triggerRoar() {},
    triggerBite() {},
    triggerTailWhip() {},
    dispose() {},
  };

  if (typeof window === 'undefined') return noop;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return noop;

  let ctx = null;
  let master = null;
  let compressor = null;
  let noiseBuffer = null;

  let rumbleOscA = null;
  let rumbleOscB = null;
  let rumbleGain = null;

  let flameNoise = null;
  let flameGain = null;
  let flameFilter = null;

  let muted = false;
  let unlocked = false;

  function buildNoiseBuffer(audioCtx) {
    const length = audioCtx.sampleRate * 2;
    const buffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.1848) * 0.22));
    }
    return buffer;
  }

  function ensureContext() {
    if (ctx) return true;
    try {
      ctx = new AudioCtx();
      compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-14, ctx.currentTime);
      compressor.knee.setValueAtTime(12, ctx.currentTime);
      compressor.ratio.setValueAtTime(8, ctx.currentTime);
      compressor.attack.setValueAtTime(0.003, ctx.currentTime);
      compressor.release.setValueAtTime(0.22, ctx.currentTime);

      master = ctx.createGain();
      master.gain.setValueAtTime(muted ? 0.0001 : 0.72, ctx.currentTime);
      compressor.connect(master);
      master.connect(ctx.destination);

      noiseBuffer = buildNoiseBuffer(ctx);

      // Continuous sub-bass furnace chest rumble (quiet until unlocked)
      rumbleOscA = ctx.createOscillator();
      rumbleOscB = ctx.createOscillator();
      rumbleOscA.type = 'sawtooth';
      rumbleOscB.type = 'triangle';
      rumbleOscA.frequency.setValueAtTime(34, ctx.currentTime);
      rumbleOscB.frequency.setValueAtTime(51, ctx.currentTime);

      const rumbleLp = ctx.createBiquadFilter();
      rumbleLp.type = 'lowpass';
      rumbleLp.frequency.setValueAtTime(110, ctx.currentTime);

      rumbleGain = ctx.createGain();
      rumbleGain.gain.setValueAtTime(0.0001, ctx.currentTime);

      rumbleOscA.connect(rumbleLp);
      rumbleOscB.connect(rumbleLp);
      rumbleLp.connect(rumbleGain);
      rumbleGain.connect(compressor);
      rumbleOscA.start();
      rumbleOscB.start();

      // Continuous pressurized flame jet loop (gated by gain)
      flameNoise = ctx.createBufferSource();
      flameNoise.buffer = noiseBuffer;
      flameNoise.loop = true;

      flameFilter = ctx.createBiquadFilter();
      flameFilter.type = 'bandpass';
      flameFilter.frequency.setValueAtTime(420, ctx.currentTime);
      flameFilter.Q.setValueAtTime(0.85, ctx.currentTime);

      flameGain = ctx.createGain();
      flameGain.gain.setValueAtTime(0.0001, ctx.currentTime);

      flameNoise.connect(flameFilter);
      flameFilter.connect(flameGain);
      flameGain.connect(compressor);
      flameNoise.start();

      return true;
    } catch {
      ctx = null;
      return false;
    }
  }

  function unlock() {
    if (!ensureContext()) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    unlocked = true;
  }

  function setMuted(nextMuted) {
    muted = Boolean(nextMuted);
    if (ctx && master) {
      const t = ctx.currentTime;
      master.gain.cancelScheduledValues(t);
      master.gain.setTargetAtTime(muted ? 0.0001 : 0.72, t, 0.04);
    }
  }

  function toggleMute() {
    setMuted(!muted);
    return muted;
  }

  function setIdleRumble(breathPhase, heatIntensity = 0.2) {
    if (!unlocked || !ctx || !rumbleGain) return;
    const t = ctx.currentTime;
    const level = 0.025 + Math.max(0, breathPhase) * 0.03 + heatIntensity * 0.04;
    rumbleGain.gain.setTargetAtTime(Math.max(0.0001, level), t, 0.08);
    rumbleOscA.frequency.setTargetAtTime(32 + heatIntensity * 10, t, 0.12);
  }

  function setBreathActive(intensity) {
    if (!unlocked || !ctx || !flameGain || !flameFilter) return;
    const t = ctx.currentTime;
    const clamped = Math.max(0, Math.min(1, intensity || 0));
    flameGain.gain.setTargetAtTime(clamped > 0.02 ? 0.05 + clamped * 0.48 : 0.0001, t, 0.05);
    flameFilter.frequency.setTargetAtTime(340 + clamped * 680 + Math.sin(t * 17) * 90, t, 0.04);
  }

  function triggerFootstep(weight = 1.0) {
    if (!unlocked || !ctx || muted) return;
    const t = ctx.currentTime;
    const w = Math.max(0.4, Math.min(1.5, weight));

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(92, t);
    osc.frequency.exponentialRampToValueAtTime(28, t + 0.18);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.32 * w, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);

    osc.connect(g);
    g.connect(compressor);
    osc.start(t);
    osc.stop(t + 0.24);

    // Crunch layer
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(480, t);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.001, t);
    ng.gain.linearRampToValueAtTime(0.14 * w, t + 0.015);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    src.connect(lp);
    lp.connect(ng);
    ng.connect(compressor);
    src.start(t);
    src.stop(t + 0.18);
  }

  function triggerWingFlap(strength = 1.0) {
    if (!unlocked || !ctx || muted) return;
    const t = ctx.currentTime;
    const s = Math.max(0.4, Math.min(1.4, strength));

    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(220, t);
    bp.frequency.exponentialRampToValueAtTime(75, t + 0.34);
    bp.Q.setValueAtTime(1.1, t);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.28 * s, t + 0.06);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.38);

    src.connect(bp);
    bp.connect(g);
    g.connect(compressor);
    src.start(t);
    src.stop(t + 0.4);
  }

  function triggerRoar() {
    if (!unlocked || !ctx || muted) return;
    const t = ctx.currentTime;
    const dur = 1.65;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc2.type = 'sawtooth';
    osc1.frequency.setValueAtTime(72, t);
    osc1.frequency.linearRampToValueAtTime(118, t + 0.25);
    osc1.frequency.exponentialRampToValueAtTime(46, t + dur);
    osc2.frequency.setValueAtTime(108, t);
    osc2.frequency.linearRampToValueAtTime(175, t + 0.25);
    osc2.frequency.exponentialRampToValueAtTime(68, t + dur);

    const f1 = ctx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.setValueAtTime(280, t);
    f1.frequency.linearRampToValueAtTime(140, t + dur);
    f1.Q.setValueAtTime(2.6, t);

    const f2 = ctx.createBiquadFilter();
    f2.type = 'bandpass';
    f2.frequency.setValueAtTime(760, t);
    f2.frequency.linearRampToValueAtTime(410, t + dur);
    f2.Q.setValueAtTime(2.2, t);

    const roarGain = ctx.createGain();
    roarGain.gain.setValueAtTime(0.0001, t);
    roarGain.gain.linearRampToValueAtTime(0.55, t + 0.18);
    roarGain.gain.setTargetAtTime(0.0001, t + 0.85, 0.28);

    osc1.connect(f1);
    osc2.connect(f2);
    f1.connect(roarGain);
    f2.connect(roarGain);
    roarGain.connect(compressor);

    const rasp = ctx.createBufferSource();
    rasp.buffer = noiseBuffer;
    const raspFilter = ctx.createBiquadFilter();
    raspFilter.type = 'bandpass';
    raspFilter.frequency.setValueAtTime(520, t);
    raspFilter.Q.setValueAtTime(1.4, t);
    const raspGain = ctx.createGain();
    raspGain.gain.setValueAtTime(0.0001, t);
    raspGain.gain.linearRampToValueAtTime(0.32, t + 0.16);
    raspGain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    rasp.connect(raspFilter);
    raspFilter.connect(raspGain);
    raspGain.connect(compressor);

    osc1.start(t);
    osc2.start(t);
    rasp.start(t);
    osc1.stop(t + dur + 0.05);
    osc2.stop(t + dur + 0.05);
    rasp.stop(t + dur + 0.05);
  }

  function triggerBite() {
    if (!unlocked || !ctx || muted) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1350, t);
    bp.frequency.exponentialRampToValueAtTime(260, t + 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.4, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    src.connect(bp);
    bp.connect(g);
    g.connect(compressor);
    src.start(t);
    src.stop(t + 0.16);
  }

  function triggerTailWhip() {
    triggerWingFlap(1.25);
  }

  function dispose() {
    if (ctx) {
      try {
        rumbleOscA?.stop();
        rumbleOscB?.stop();
        flameNoise?.stop();
        ctx.close();
      } catch {
        // ignore close errors
      }
      ctx = null;
    }
  }

  return {
    unlock,
    isMuted: () => muted,
    setMuted,
    toggleMute,
    setIdleRumble,
    setBreathActive,
    triggerFootstep,
    triggerWingFlap,
    triggerRoar,
    triggerBite,
    triggerTailWhip,
    dispose,
  };
}
