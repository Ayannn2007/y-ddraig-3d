import * as THREE from 'three';
import { updateFurnaceAndEyes } from './materials.js';

const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (current, target, lambda, dt) =>
  lerp(current, target, 1 - Math.exp(-lambda * dt));

const ARENA_RADIUS = 18;
const FLIGHT_MIN_ALTITUDE = 1.2;
const FLIGHT_MAX_ALTITUDE = 6.0;
const FLIGHT_DEFAULT_ALTITUDE = 2.4;

const ROAR_DURATION = 1.65;
const BREATH_DURATION = 2.2;
const TAIL_WHIP_DURATION = 0.85;

/**
 * Creates the interactive kinematics, locomotion, flight, and manual pose controller
 * for the articulated metallic dragon rig.
 */
export function createDragonController(rig, breathFx, materials, audio) {
  const state = {
    mode: 'perched',
    position: new THREE.Vector3(0, 0, 0),
    velocity: new THREE.Vector3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    roll: 0,
    speed: 0,
    altitude: 0,
    flightBlend: 0,
    isRoaring: false,
    roarTimer: 0,
    isBreathing: false,
    breathTimer: 0,
    isTailWhipping: false,
    tailWhipTimer: 0,
    isWingFolded: false,
    wingFoldBlend: 0,
    manualPose: {
      enabled: false,
      wingFold: 0,
      jawOpen: 0,
      neckPitch: 0,
      neckYaw: 0,
      tailCurl: 0,
    },
    input: {
      forward: false,
      backward: false,
      left: false,
      right: false,
      up: false,
      down: false,
      boost: false,
    },
    lookTarget: { x: 0, y: 0 },
  };

  let simTime = 0;
  let gaitPhase = 0;
  let wingPhase = 0;
  let targetAltitude = 0;
  let turnVelocity = 0;
  let virtualBreathHeld = false;

  // Smoothed procedural pose channels
  let smoothJawOpen = 0;
  let smoothRoarBlend = 0;
  let smoothNeckPitch = 0;
  let smoothNeckYaw = 0;
  let smoothTailCurl = 0;
  let smoothLookX = 0;
  let smoothLookY = 0;
  let smoothWalkBlend = 0;

  // Capture initial rest transforms of all rig joints into WeakMaps (no mutation of rig.userData needed)
  const restPositions = new WeakMap();
  const restRotations = new WeakMap();
  const ZERO_VEC = new THREE.Vector3(0, 0, 0);
  const ZERO_EULER = new THREE.Euler(0, 0, 0);

  function captureRest(obj) {
    if (!obj) return;
    if (!restPositions.has(obj)) {
      restPositions.set(obj, (obj.userData?.restPosition || obj.position).clone());
    }
    if (!restRotations.has(obj)) {
      restRotations.set(obj, (obj.userData?.restRotation || obj.rotation).clone());
    }
  }

  const getRestPos = (obj) => (obj ? restPositions.get(obj) || obj.position || ZERO_VEC : ZERO_VEC);
  const getRestRot = (obj) => (obj ? restRotations.get(obj) || obj.rotation || ZERO_EULER : ZERO_EULER);

  captureRest(rig.bodyPivot);
  (rig.neckJoints || []).forEach(captureRest);
  (rig.tailJoints || []).forEach(captureRest);
  captureRest(rig.headParts?.headGroup);
  captureRest(rig.headParts?.jawGroup);
  captureRest(rig.headParts?.leftEye);
  captureRest(rig.headParts?.rightEye);

  for (const sideKey of ['left', 'right']) {
    const wing = rig.wings?.[sideKey];
    if (!wing) continue;
    captureRest(wing.shoulder);
    captureRest(wing.upperArm);
    captureRest(wing.forearm);
    captureRest(wing.wrist);
    (wing.fingers || []).forEach((f) => {
      captureRest(f.base);
      captureRest(f.mid);
      captureRest(f.tip);
    });
  }

  for (const legKey of Object.keys(rig.legs || {})) {
    const leg = rig.legs[legKey];
    captureRest(leg.hip);
    captureRest(leg.upper);
    captureRest(leg.lower);
    captureRest(leg.foot);
  }

  // Scratch vectors for world-space telemetry & breath emission
  const breathOriginWorld = new THREE.Vector3();
  const breathDirWorld = new THREE.Vector3(0, 0, 1);
  const headWorldPos = new THREE.Vector3();
  const forwardDir = new THREE.Vector3(0, 0, 1);

  function enterFlightMode() {
    if (state.mode !== 'flight') {
      state.mode = 'flight';
      state.isWingFolded = false;
      if (targetAltitude < FLIGHT_MIN_ALTITUDE) {
        targetAltitude = FLIGHT_DEFAULT_ALTITUDE;
      }
      if (state.velocity.y < 1.2) {
        state.velocity.y = 1.6;
      }
    }
  }

  function enterPerchedMode() {
    state.mode = 'perched';
    targetAltitude = 0;
  }

  function triggerAction(action) {
    switch (action) {
      case 'toggleFlight':
        if (state.mode === 'perched') {
          enterFlightMode();
        } else {
          enterPerchedMode();
        }
        break;
      case 'fly':
        enterFlightMode();
        break;
      case 'land':
      case 'perch':
        enterPerchedMode();
        break;
      case 'roar':
        state.isRoaring = true;
        state.roarTimer = ROAR_DURATION;
        if (audio) audio.triggerRoar();
        break;
      case 'breath':
        state.isBreathing = true;
        state.breathTimer = BREATH_DURATION;
        break;
      case 'tailWhip':
        state.isTailWhipping = true;
        state.tailWhipTimer = TAIL_WHIP_DURATION;
        if (audio) audio.triggerTailWhip();
        break;
      case 'toggleWingFold':
        state.isWingFolded = !state.isWingFolded;
        break;
      default:
        break;
    }
  }

  function setKey(code, pressed) {
    const isDown = Boolean(pressed);
    switch (code) {
      case 'KeyW':
      case 'ArrowUp':
        state.input.forward = isDown;
        break;
      case 'KeyS':
      case 'ArrowDown':
        state.input.backward = isDown;
        break;
      case 'KeyA':
      case 'ArrowLeft':
        state.input.left = isDown;
        break;
      case 'KeyD':
      case 'ArrowRight':
        state.input.right = isDown;
        break;
      case 'Space':
        state.input.up = isDown;
        if (isDown && state.mode === 'perched') {
          enterFlightMode();
        }
        break;
      case 'KeyC':
        state.input.down = isDown;
        break;
      case 'ShiftLeft':
      case 'ShiftRight':
        state.input.boost = isDown;
        break;
      case 'KeyF':
        if (isDown) triggerAction('toggleFlight');
        break;
      case 'KeyR':
        if (isDown) triggerAction('roar');
        break;
      case 'KeyE':
        if (isDown) triggerAction('breath');
        break;
      case 'KeyT':
        if (isDown) triggerAction('tailWhip');
        break;
      case 'KeyQ':
        if (isDown) triggerAction('toggleWingFold');
        break;
      default:
        break;
    }
  }

  function setVirtualControl(name, active) {
    const isDown = Boolean(active);
    if (name in state.input) {
      state.input[name] = isDown;
      if (name === 'up' && isDown && state.mode === 'perched') {
        enterFlightMode();
      }
      return;
    }

    if (name === 'breath') {
      virtualBreathHeld = isDown;
      if (isDown) triggerAction('breath');
      return;
    }

    if (isDown) {
      triggerAction(name);
    }
  }

  function setManualPose(partial = {}) {
    if (typeof partial.enabled === 'boolean') {
      state.manualPose.enabled = partial.enabled;
    }
    if (typeof partial.wingFold === 'number' && Number.isFinite(partial.wingFold)) {
      state.manualPose.wingFold = clamp01(partial.wingFold);
    }
    if (typeof partial.jawOpen === 'number' && Number.isFinite(partial.jawOpen)) {
      state.manualPose.jawOpen = clamp01(partial.jawOpen);
    }
    if (typeof partial.neckPitch === 'number' && Number.isFinite(partial.neckPitch)) {
      state.manualPose.neckPitch = clamp(partial.neckPitch, -1, 1);
    }
    if (typeof partial.neckYaw === 'number' && Number.isFinite(partial.neckYaw)) {
      state.manualPose.neckYaw = clamp(partial.neckYaw, -1, 1);
    }
    if (typeof partial.tailCurl === 'number' && Number.isFinite(partial.tailCurl)) {
      state.manualPose.tailCurl = clamp(partial.tailCurl, -1, 1);
    }
  }

  function setLookTarget(x, y) {
    if (typeof x === 'number' && Number.isFinite(x)) {
      state.lookTarget.x = clamp(x, -1, 1);
    }
    if (typeof y === 'number' && Number.isFinite(y)) {
      state.lookTarget.y = clamp(y, -1, 1);
    }
  }

  function restoreRestPose() {
    const restoreJoint = (obj) => {
      if (!obj) return;
      obj.rotation.copy(getRestRot(obj));
      obj.position.copy(getRestPos(obj));
    };

    restoreJoint(rig.bodyPivot);
    rig.neckJoints.forEach(restoreJoint);
    rig.tailJoints.forEach(restoreJoint);
    restoreJoint(rig.headParts?.headGroup);
    restoreJoint(rig.headParts?.jawGroup);

    for (const sideKey of ['left', 'right']) {
      const wing = rig.wings[sideKey];
      restoreJoint(wing.shoulder);
      restoreJoint(wing.upperArm);
      restoreJoint(wing.forearm);
      restoreJoint(wing.wrist);
      wing.fingers.forEach((f) => {
        restoreJoint(f.base);
        restoreJoint(f.mid);
        restoreJoint(f.tip);
      });
    }

    for (const legKey of Object.keys(rig.legs)) {
      const leg = rig.legs[legKey];
      restoreJoint(leg.hip);
      restoreJoint(leg.upper);
      restoreJoint(leg.lower);
      restoreJoint(leg.foot);
    }
  }

  function reset() {
    state.mode = 'perched';
    state.position.set(0, 0, 0);
    state.velocity.set(0, 0, 0);
    state.yaw = 0;
    state.pitch = 0;
    state.roll = 0;
    state.speed = 0;
    state.altitude = 0;
    state.flightBlend = 0;
    state.isRoaring = false;
    state.roarTimer = 0;
    state.isBreathing = false;
    state.breathTimer = 0;
    state.isTailWhipping = false;
    state.tailWhipTimer = 0;
    state.isWingFolded = false;
    state.wingFoldBlend = 0;
    state.manualPose = {
      enabled: false,
      wingFold: 0,
      jawOpen: 0,
      neckPitch: 0,
      neckYaw: 0,
      tailCurl: 0,
    };
    state.input = {
      forward: false,
      backward: false,
      left: false,
      right: false,
      up: false,
      down: false,
      boost: false,
    };
    state.lookTarget = { x: 0, y: 0 };

    simTime = 0;
    gaitPhase = 0;
    wingPhase = 0;
    targetAltitude = 0;
    turnVelocity = 0;
    virtualBreathHeld = false;
    smoothJawOpen = 0;
    smoothRoarBlend = 0;
    smoothNeckPitch = 0;
    smoothNeckYaw = 0;
    smoothTailCurl = 0;
    smoothLookX = 0;
    smoothLookY = 0;
    smoothWalkBlend = 0;

    rig.root.position.set(0, 0, 0);
    rig.root.rotation.set(0, 0, 0);
    restoreRestPose();
    rig.updateWingMembranes();

    if (breathFx) {
      breathFx.update(0.016, false, null, null);
    }
    if (materials?.forgeGlow && materials?._state) {
      materials.forgeGlow.emissiveIntensity = materials._state.forgeIntensity;
    }
    if (materials?.eyeIris && materials?._state) {
      materials.eyeIris.emissiveIntensity = materials._state.forgeIntensity * 1.4;
    }
  }

  function updateLocomotion(dt) {
    const isFlying = state.mode === 'flight';
    state.flightBlend = damp(state.flightBlend, isFlying ? 1 : 0, isFlying ? 4.2 : 5.0, dt);

    const forwardInput = (state.input.forward ? 1 : 0) - (state.input.backward ? 1 : 0);
    const turnInput = (state.input.left ? 1 : 0) - (state.input.right ? 1 : 0);
    const boostMult = state.input.boost ? 1.65 : 1.0;

    // Smooth yaw turn velocity (positive turns toward +X / dragon's left)
    const maxTurnRate = lerp(1.85, 2.25, state.flightBlend) * (state.input.boost ? 1.12 : 1.0);
    turnVelocity = damp(turnVelocity, turnInput * maxTurnRate, 9.0, dt);
    state.yaw += turnVelocity * dt;

    // Heading unit vector along dragon local +Z
    const fwdX = Math.sin(state.yaw);
    const fwdZ = Math.cos(state.yaw);
    forwardDir.set(fwdX, 0, fwdZ);

    // Horizontal speed & acceleration
    const maxMoveSpeed = isFlying ? 5.2 * boostMult : 1.75 * boostMult;
    const backwardMult = forwardInput < 0 ? 0.55 : 1.0;
    const desiredHorizSpeed = forwardInput * maxMoveSpeed * backwardMult;

    const targetVx = fwdX * desiredHorizSpeed;
    const targetVz = fwdZ * desiredHorizSpeed;
    const accelLambda = isFlying ? 4.2 : 9.5;
    state.velocity.x = damp(state.velocity.x, targetVx, accelLambda, dt);
    state.velocity.z = damp(state.velocity.z, targetVz, accelLambda, dt);

    // Gentle boundary steering within ARENA_RADIUS (18 units)
    const radialDist = Math.hypot(state.position.x, state.position.z);
    if (radialDist > ARENA_RADIUS - 2.2 && radialDist > 1e-4) {
      const nx = state.position.x / radialDist;
      const nz = state.position.z / radialDist;
      const outDot = state.velocity.x * nx + state.velocity.z * nz;
      if (outDot > 0) {
        const pushFactor = clamp01((radialDist - (ARENA_RADIUS - 2.2)) / 2.2);
        state.velocity.x -= nx * outDot * pushFactor * 1.15;
        state.velocity.z -= nz * outDot * pushFactor * 1.15;
      }
    }

    // Altitude / vertical flight control
    if (isFlying) {
      const climbInput = (state.input.up ? 1 : 0) - (state.input.down ? 1 : 0);
      targetAltitude = clamp(
        targetAltitude + climbInput * 2.8 * boostMult * dt,
        FLIGHT_MIN_ALTITUDE,
        FLIGHT_MAX_ALTITUDE,
      );
      const altError = targetAltitude - state.position.y;
      const desiredVy = clamp(altError * 3.4, -3.5, 4.2);
      state.velocity.y = damp(state.velocity.y, desiredVy, 5.5, dt);
    } else {
      targetAltitude = 0;
      const altError = -state.position.y;
      state.velocity.y = damp(state.velocity.y, clamp(altError * 5.0, -4.5, 2.0), 8.0, dt);
    }

    state.position.addScaledVector(state.velocity, dt);

    // Enforce hard arena radius & ground floor
    const postDist = Math.hypot(state.position.x, state.position.z);
    if (postDist > ARENA_RADIUS) {
      const s = ARENA_RADIUS / postDist;
      state.position.x *= s;
      state.position.z *= s;
    }
    if (state.position.y < 0) {
      state.position.y = 0;
      if (state.velocity.y < 0) state.velocity.y = 0;
    }

    const horizSpeed = Math.hypot(state.velocity.x, state.velocity.z);
    state.speed = Math.hypot(horizSpeed, state.velocity.y);
    state.altitude = state.position.y;

    // Flight pitch & bank roll
    const targetPitch = isFlying
      ? clamp(-state.velocity.y * 0.085 + forwardInput * 0.06, -0.42, 0.42)
      : 0;
    const speedFactor = clamp01(horizSpeed / 2.2 + 0.35);
    const targetRoll = isFlying ? clamp(-turnVelocity * 0.24 * speedFactor, -0.58, 0.58) : 0;

    state.pitch = damp(state.pitch, targetPitch, 6.5, dt);
    state.roll = damp(state.roll, targetRoll, 7.0, dt);

    // Advance gait and wingbeat phases
    const groundWalkNorm = (1 - state.flightBlend) * clamp01(horizSpeed / 1.15);
    smoothWalkBlend = damp(smoothWalkBlend, groundWalkNorm, 10.0, dt);
    gaitPhase += (horizSpeed * 4.4 + 0.25) * dt;

    const wingFreq = lerp(1.5, 7.4 + clamp01(horizSpeed / 5.5) * 2.2, state.flightBlend);
    wingPhase += wingFreq * dt;
  }

  function updateTimers(dt) {
    if (virtualBreathHeld && !state.isBreathing) {
      state.isBreathing = true;
      state.breathTimer = 0.25;
    }

    if (state.isRoaring) {
      state.roarTimer = Math.max(0, state.roarTimer - dt);
      if (state.roarTimer <= 0) {
        state.isRoaring = false;
      }
    }

    if (state.isTailWhipping) {
      state.tailWhipTimer = Math.max(0, state.tailWhipTimer - dt);
      if (state.tailWhipTimer <= 0) {
        state.isTailWhipping = false;
      }
    }

    if (state.isBreathing) {
      if (virtualBreathHeld) {
        state.breathTimer = Math.max(state.breathTimer, 0.35);
      } else {
        state.breathTimer = Math.max(0, state.breathTimer - dt);
        if (state.breathTimer <= 0) {
          state.isBreathing = false;
        }
      }
    }

    const targetFold = state.manualPose.enabled
      ? state.manualPose.wingFold
      : state.isWingFolded
        ? 1
        : 0;
    state.wingFoldBlend = damp(state.wingFoldBlend, targetFold, 7.5, dt);
  }

  function applyKinematics(dt) {
    const flight = state.flightBlend;
    const idleBreath = Math.sin(simTime * 2.1);
    const fold = state.wingFoldBlend;

    // Roar envelope: rapid open, sustained peak, smooth settle
    let roarEnv = 0;
    if (state.isRoaring) {
      const p = 1 - state.roarTimer / ROAR_DURATION;
      roarEnv = p < 0.2 ? p / 0.2 : p < 0.72 ? 1 : (1 - p) / 0.28;
      roarEnv = clamp01(roarEnv);
    }
    smoothRoarBlend = damp(smoothRoarBlend, roarEnv, 12.0, dt);

    const breathEnv = state.isBreathing
      ? clamp01(Math.min(1, state.breathTimer * 4.0) * Math.min(1, (BREATH_DURATION - state.breathTimer + 0.22) * 5.0))
      : 0;

    // Root world transform
    rig.root.position.copy(state.position);
    rig.root.rotation.set(0, state.yaw, 0);

    // Body pivot pitch, roll & wingbeat counter-lift bob
    const wingStroke = Math.sin(wingPhase);
    const wingBob = -wingStroke * 0.085 * flight;
    const walkBob = Math.abs(Math.sin(gaitPhase)) * 0.022 * smoothWalkBlend;
    const breathLift = idleBreath * 0.012 * (1 - flight);
    const roarRearUp = smoothRoarBlend * 0.14 * (1 - flight);

    const restBodyPos = getRestPos(rig.bodyPivot);
    rig.bodyPivot.position.set(
      restBodyPos.x,
      restBodyPos.y + wingBob + walkBob + breathLift + roarRearUp * 0.35,
      restBodyPos.z,
    );
    rig.bodyPivot.rotation.set(
      state.pitch - roarRearUp + idleBreath * 0.015 * (1 - flight),
      0,
      state.roll,
    );

    // Manual pose smoothing
    const manualActive = state.manualPose.enabled;
    const targetJaw = manualActive
      ? state.manualPose.jawOpen
      : Math.max(smoothRoarBlend * 0.95, breathEnv * 0.78);
    smoothJawOpen = damp(smoothJawOpen, targetJaw, 14.0, dt);

    const targetNeckPitch = manualActive ? state.manualPose.neckPitch : 0;
    const targetNeckYaw = manualActive ? state.manualPose.neckYaw : 0;
    const targetTailCurl = manualActive ? state.manualPose.tailCurl : 0;

    smoothNeckPitch = damp(smoothNeckPitch, targetNeckPitch, 10.0, dt);
    smoothNeckYaw = damp(smoothNeckYaw, targetNeckYaw, 10.0, dt);
    smoothTailCurl = damp(smoothTailCurl, targetTailCurl, 10.0, dt);

    const orbitLookScale = (1 - flight * 0.7) * (manualActive ? 0.25 : 1.0);
    smoothLookX = damp(smoothLookX, state.lookTarget.x * orbitLookScale, 7.0, dt);
    smoothLookY = damp(smoothLookY, state.lookTarget.y * orbitLookScale, 7.0, dt);

    // Neck & head articulation
    const turnLead = clamp(turnVelocity * 0.26, -0.45, 0.45);
    const neckCount = rig.neckJoints.length;
    for (let i = 0; i < neckCount; i++) {
      const joint = rig.neckJoints[i];
      const rest = getRestRot(joint);
      const frac = (i + 1) / neckCount;
      const wave = Math.sin(simTime * 2.1 - i * 0.35) * 0.022 * (1 - flight * 0.5);
      const roarArch = smoothRoarBlend * (-0.075 * (1 - frac * 0.45));
      const flightExtend = flight * (0.045 - frac * 0.02);
      const manualPitchPerSeg = smoothNeckPitch * -0.11;
      const manualYawPerSeg = smoothNeckYaw * 0.14;

      joint.rotation.set(
        rest.x + wave + roarArch + flightExtend + manualPitchPerSeg - smoothLookY * 0.035,
        rest.y + (turnLead * 0.16 + smoothLookX * 0.065) * frac + manualYawPerSeg,
        rest.z + turnLead * 0.03 * flight,
      );
    }

    const headGroup = rig.headParts.headGroup;
    const headRest = getRestRot(headGroup);
    headGroup.rotation.set(
      headRest.x - smoothRoarBlend * 0.22 - smoothNeckPitch * 0.18 - smoothLookY * 0.18 + breathEnv * -0.06,
      headRest.y + turnLead * 0.24 + smoothLookX * 0.28 + smoothNeckYaw * 0.2,
      headRest.z - state.roll * 0.35,
    );

    // Jaw articulation
    const jawGroup = rig.headParts.jawGroup;
    const jawRest = getRestRot(jawGroup);
    const roarQuiver = smoothRoarBlend * Math.sin(simTime * 28.0) * 0.025;
    jawGroup.rotation.x = jawRest.x + smoothJawOpen * 0.62 + roarQuiver;

    // Subtle eye tracking / gaze offset
    const eyeYawOffset = smoothLookX * 0.14;
    const eyePitchOffset = -smoothLookY * 0.12;
    const leftEyeRest = getRestRot(rig.headParts.leftEye);
    const rightEyeRest = getRestRot(rig.headParts.rightEye);
    rig.headParts.leftEye.rotation.set(leftEyeRest.x + eyePitchOffset, leftEyeRest.y + eyeYawOffset, leftEyeRest.z);
    rig.headParts.rightEye.rotation.set(rightEyeRest.x + eyePitchOffset, rightEyeRest.y + eyeYawOffset, rightEyeRest.z);

    // 14-segment tail S-wave physics + turn lag + manual curl + tail whip strike
    const tailCount = rig.tailJoints.length;
    const tailSpeedScale = clamp01(state.speed / 3.5);
    const tailFreq = lerp(1.9, 5.6, Math.max(flight, tailSpeedScale * 0.6));
    const whipProgress = state.isTailWhipping ? 1 - state.tailWhipTimer / TAIL_WHIP_DURATION : 0;
    const whipEnv = state.isTailWhipping ? Math.sin(whipProgress * Math.PI) : 0;
    for (let i = 0; i < tailCount; i++) {
      const joint = rig.tailJoints[i];
      const rest = getRestRot(joint);
      const t = i / (tailCount - 1);
      const amp = lerp(0.035, 0.11, Math.max(flight, tailSpeedScale * 0.5)) * (0.35 + 0.65 * t);
      const sWaveY = Math.sin(simTime * tailFreq - i * 0.42) * amp;
      const sWaveX = Math.cos(simTime * (tailFreq * 0.7) - i * 0.38) * amp * 0.45;
      const turnTrailY = -turnLead * 0.18 * (0.3 + 0.7 * t);
      const whipSweepY = whipEnv * Math.sin(whipProgress * Math.PI * 2.2 - t * 1.6) * (0.16 + 0.24 * t);
      const flightLevelX = flight * -0.025;
      const manualCurlX = smoothTailCurl * (0.14 * (0.4 + 0.8 * t));

      joint.rotation.set(
        rest.x + sWaveX + flightLevelX + manualCurlX,
        rest.y + sWaveY + turnTrailY + whipSweepY,
        rest.z,
      );
    }

    // Wing kinematics: flight wingbeat with phase-lagged forearm/wrist/fingers + shield fold + roar flare
    const roarFlare = smoothRoarBlend * (1 - fold);
    for (const sideKey of ['left', 'right']) {
      const wing = rig.wings[sideKey];
      const s = wing.side; // +1 left, -1 right

      const shRest = getRestRot(wing.shoulder);
      const faRest = getRestRot(wing.forearm);
      const wrRest = getRestRot(wing.wrist);

      const idleWingBreath = Math.sin(simTime * 2.1 - 0.5) * 0.04;
      const flapShoulder = Math.sin(wingPhase) * 0.64;
      const flapForearm = Math.sin(wingPhase - 0.58) * 0.38;
      const flapWrist = Math.sin(wingPhase - 1.05) * 0.28;

      const flightShoulderSweep = -0.14 + Math.cos(wingPhase) * 0.14;
      const flareShoulderUp = roarFlare * 0.34;
      const flareShoulderSweep = roarFlare * -0.22;

      // Shield fold angles tuck shoulder back/up and fold forearm/wrist tightly along flank
      const foldShoulderUp = fold * 0.42;
      const foldShoulderSweep = fold * 0.58;
      const foldForearmZ = fold * -0.42;
      const foldForearmY = fold * -0.74;
      const foldWristZ = fold * -0.35;
      const foldWristY = fold * 0.58;

      const activeFlightWeight = flight * (1 - fold * 0.85);
      const idleWeight = (1 - flight) * (1 - fold);

      const shoulderZ =
        idleWingBreath * idleWeight +
        flapShoulder * activeFlightWeight +
        flareShoulderUp +
        foldShoulderUp;
      const shoulderY =
        (0.08 * idleWeight) +
        flightShoulderSweep * activeFlightWeight +
        flareShoulderSweep +
        foldShoulderSweep;

      wing.shoulder.rotation.set(
        shRest.x + fold * -0.12,
        shRest.y + s * shoulderY,
        shRest.z + s * shoulderZ,
      );

      wing.forearm.rotation.set(
        faRest.x,
        faRest.y + s * foldForearmY,
        faRest.z + s * (flapForearm * activeFlightWeight + foldForearmZ + roarFlare * 0.15),
      );

      wing.wrist.rotation.set(
        wrRest.x,
        wrRest.y + s * (foldWristY - roarFlare * 0.12),
        wrRest.z + s * (flapWrist * activeFlightWeight + foldWristZ + roarFlare * 0.1),
      );

      // Phase-lagged finger phalanges: outer tips trail shoulder for aerodynamic flex
      for (let f = 0; f < wing.fingers.length; f++) {
        const finger = wing.fingers[f];
        const fFrac = f / Math.max(1, wing.fingers.length - 1);
        const phaseOffset = 1.35 + fFrac * 0.45;
        const baseFlex = Math.sin(wingPhase - phaseOffset) * 0.2 * activeFlightWeight;
        const midFlex = Math.sin(wingPhase - phaseOffset - 0.42) * 0.24 * activeFlightWeight;
        const tipFlex = Math.sin(wingPhase - phaseOffset - 0.82) * 0.28 * activeFlightWeight;

        const foldCurl = fold * (0.28 + fFrac * 0.16);
        const foldFan = fold * ((1.5 - f) * 0.14);

        const bRest = getRestRot(finger.base);
        const mRest = getRestRot(finger.mid);
        const tRest = getRestRot(finger.tip);

        finger.base.rotation.set(
          bRest.x,
          bRest.y + s * foldFan,
          bRest.z + s * (baseFlex - foldCurl * 0.55),
        );
        finger.mid.rotation.set(
          mRest.x,
          mRest.y,
          mRest.z + s * (midFlex - foldCurl * 0.65),
        );
        finger.tip.rotation.set(
          tRest.x,
          tRest.y,
          tRest.z + s * (tipFlex - foldCurl * 0.5),
        );
      }
    }

    // Quadruped diagonal walking gait & flight leg tuck
    const legPairs = [
      { key: 'frontLeft', isFront: true, phase: gaitPhase },
      { key: 'backRight', isFront: false, phase: gaitPhase },
      { key: 'frontRight', isFront: true, phase: gaitPhase + Math.PI },
      { key: 'backLeft', isFront: false, phase: gaitPhase + Math.PI },
    ];

    for (const { key, isFront, phase } of legPairs) {
      const leg = rig.legs[key];
      const hipRest = getRestRot(leg.hip);
      const lowerRest = getRestRot(leg.lower);
      const footRest = getRestRot(leg.foot);

      const stride = Math.sin(phase) * 0.34 * smoothWalkBlend;
      const lift = Math.max(0, Math.cos(phase)) * 0.32 * smoothWalkBlend;

      const groundHipX = stride - (isFront ? lift * 0.22 : lift * 0.18);
      const groundLowerZ = (isFront ? lift * 0.42 : -lift * 0.38) * (leg.side || 1);
      const groundFootX = -groundHipX * 0.75;

      const flightHipX = isFront ? 0.48 : 0.62;
      const flightLowerZ = (isFront ? -0.52 : 0.42) * (leg.side || 1);
      const flightFootX = isFront ? 0.38 : 0.35;

      leg.hip.rotation.set(
        hipRest.x + lerp(groundHipX, flightHipX, flight),
        hipRest.y,
        hipRest.z,
      );
      leg.lower.rotation.set(
        lowerRest.x,
        lowerRest.y,
        lowerRest.z + lerp(groundLowerZ, flightLowerZ, flight),
      );
      leg.foot.rotation.set(
        footRest.x + lerp(groundFootX, flightFootX, flight),
        footRest.y,
        footRest.z,
      );
    }

    // Internal molten furnace glow & predatory slit-pupil dilation
    const idlePulse = 0.15 + 0.12 * (0.5 + 0.5 * Math.sin(simTime * 2.1));
    const heatIntensity = clamp01(Math.max(idlePulse, smoothRoarBlend * 0.78, breathEnv));
    const pupilScale = clamp(1.05 - Math.max(smoothRoarBlend * 0.55, breathEnv * 0.65), 0.32, 1.1);
    updateFurnaceAndEyes(materials, heatIntensity, pupilScale);
    if (rig.headParts?.leftEye?.userData?.pupil) {
      rig.headParts.leftEye.userData.pupil.scale.x = pupilScale;
    }
    if (rig.headParts?.rightEye?.userData?.pupil) {
      rig.headParts.rightEye.userData.pupil.scale.x = pupilScale;
    }
    if (audio) {
      audio.setIdleRumble(idleBreath, heatIntensity);
      audio.setBreathActive(breathEnv);
    }
  }

  function update(rawDt) {
    const dt = clamp(rawDt || 0.016, 0.001, 0.05);
    simTime += dt;

    updateTimers(dt);
    updateLocomotion(dt);
    applyKinematics(dt);

    // Sync world matrices and deform wing foil membranes
    rig.updateWingMembranes();

    // Compute breath origin/direction in world space and step molten particle FX
    rig.headParts.breathOrigin.getWorldPosition(breathOriginWorld);
    rig.headParts.breathOrigin.getWorldDirection(breathDirWorld);
    rig.headParts.headGroup.getWorldPosition(headWorldPos);

    if (breathFx) {
      breathFx.update(dt, state.isBreathing, breathOriginWorld, breathDirWorld);
    }

    return {
      worldPos: state.position.clone(),
      headWorldPos: headWorldPos.clone(),
      forwardDir: forwardDir.clone(),
      speed: state.speed,
      altitude: state.altitude,
      mode: state.mode,
    };
  }

  return {
    state,
    setKey,
    setVirtualControl,
    triggerAction,
    setManualPose,
    setLookTarget,
    update,
    reset,
  };
}
