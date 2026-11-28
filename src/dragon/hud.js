function el(tag, opts, children) {
  const n = document.createElement(tag);
  if (opts) {
    if (opts.className) n.className = opts.className;
    if (opts.text != null) n.textContent = opts.text;
    if (opts.title) n.title = opts.title;
    if (opts.type) n.type = opts.type;
    if (opts.min != null) n.min = String(opts.min);
    if (opts.max != null) n.max = String(opts.max);
    if (opts.step != null) n.step = String(opts.step);
    if (opts.value != null) n.value = String(opts.value);
    if (opts.id) n.id = opts.id;
  }
  if (children) {
    for (const c of children) n.appendChild(c);
  }
  return n;
}

export function createDragonHud(container, config) {
  if (!container) {
    return {
      updateTelemetry() {},
      setActiveCameraMode() {},
      setActiveMode() {},
      setReticleVisible() {},
      setReticlePosition() {},
      toggleVisible() {},
      dispose() {},
    };
  }
  const cb = config || {};
  container.innerHTML = '';
  container.classList.remove('hud-hidden');

  // Top-left telemetry pill
  const telemetry = el('div', { className: 'hud-telemetry hud-card' });
  const titleGroup = el('div', { className: 'hud-title-group' });
  const titleEl = el('h1', { className: 'hud-title', text: 'Metallic 3D Dragon' });
  const modeBadge = el('span', { className: 'hud-badge', text: 'PERCHED' });
  titleGroup.appendChild(titleEl);
  titleGroup.appendChild(modeBadge);

  const metrics = el('div', { className: 'hud-metrics' });
  function makeMetric(label, initial) {
    const wrap = el('span', { className: 'hud-metric' });
    wrap.appendChild(document.createTextNode(label + ' '));
    const val = el('strong', { text: initial });
    wrap.appendChild(val);
    metrics.appendChild(wrap);
    return val;
  }
  const fpsVal = makeMetric('FPS', '--');
  const callsVal = makeMetric('CALLS', '--');
  const tierVal = makeMetric('TIER', 'HIGH');
  const resVal = makeMetric('RES', '---x---');
  const trisVal = makeMetric('TRIS', String(Math.round((cb.stats && cb.stats.triangleCount) || 0)));
  const scaleVal = makeMetric('SCALES', String((cb.stats && cb.stats.scaleInstanceCount) || 0));
  const speedVal = makeMetric('SPD', '0.0');

  const hideBtn = el('button', { className: 'hud-icon-btn', type: 'button', text: 'Hide HUD (H)' });
  const logsBtn = el('button', { className: 'hud-icon-btn', type: 'button', text: 'Logs (L)' });
  telemetry.appendChild(titleGroup);
  telemetry.appendChild(metrics);
  telemetry.appendChild(logsBtn);
  telemetry.appendChild(hideBtn);
  container.appendChild(telemetry);

  // Collapsible right control drawer (starts collapsed on narrow mobile screens to clear touch pad)
  const isCompactViewport =
    typeof window !== 'undefined' && (window.innerWidth <= 720 || window.matchMedia('(pointer: coarse)').matches);
  const drawer = el('aside', { className: 'hud-drawer hud-card' + (isCompactViewport ? ' is-collapsed' : '') });
  const drawerHeader = el('div', { className: 'hud-drawer-header' });
  drawerHeader.appendChild(el('span', { className: 'hud-drawer-heading', text: 'Forge & Flight Studio' }));
  const collapseBtn = el('button', {
    className: 'hud-icon-btn',
    type: 'button',
    text: isCompactViewport ? 'Expand' : 'Collapse',
  });
  collapseBtn.addEventListener('click', () => {
    const collapsed = drawer.classList.toggle('is-collapsed');
    collapseBtn.textContent = collapsed ? 'Expand' : 'Collapse';
    collapseBtn.blur();
  });
  drawerHeader.appendChild(collapseBtn);
  drawer.appendChild(drawerHeader);

  const body = el('div', { className: 'hud-drawer-body' });
  drawer.appendChild(body);
  container.appendChild(drawer);

  function section(label) {
    const s = el('div', { className: 'hud-section' });
    s.appendChild(el('div', { className: 'hud-section-label', text: label }));
    body.appendChild(s);
    return s;
  }

  function slider(label, min, max, step, value, decimals, onInput) {
    const wrap = el('div', { className: 'hud-slider-row' });
    const meta = el('div', { className: 'hud-slider-meta' });
    meta.appendChild(el('span', { text: label }));
    const valEl = el('span', { className: 'hud-slider-value', text: Number(value).toFixed(decimals) });
    meta.appendChild(valEl);
    const inp = el('input', { className: 'hud-slider', type: 'range', min, max, step, value });
    inp.addEventListener('input', () => {
      const v = parseFloat(inp.value);
      valEl.textContent = v.toFixed(decimals);
      onInput(v);
    });
    wrap.appendChild(meta);
    wrap.appendChild(inp);
    return { wrap, inp, valEl };
  }

  function segmentedGroup(items, activeId, onSelect) {
    const seg = el('div', { className: 'hud-segmented' });
    const buttons = {};
    for (const item of items) {
      const b = el('button', {
        className: 'hud-seg-btn' + (item.id === activeId ? ' is-active' : ''),
        type: 'button',
        text: item.label,
        title: item.label,
      });
      b.addEventListener('click', () => {
        for (const k of Object.keys(buttons)) buttons[k].classList.toggle('is-active', k === item.id);
        b.blur();
        onSelect(item.id);
      });
      buttons[item.id] = b;
      seg.appendChild(b);
    }
    return { seg, buttons };
  }

  // 1. Control & Actions (Phase 5 unified control scheme)
  const sControl = section('Control & Actions');
  const actionGrid = el('div', { className: 'hud-actions-grid' });
  const actionButtons = {};
  const actionDefs = [
    ['Flame Breath (F / LMB)', 'breath'],
    ['Roar (R)', 'roar'],
    ['Bite (E)', 'bite'],
    ['Tail Whip (Q)', 'tailWhip'],
    ['Take Off / Land (Space)', 'toggleFlight'],
    ['Wing Shield (G)', 'toggleWingFold'],
    ['Camera Mode (V)', 'cycleCamera'],
    ['Reset Pose', 'reset'],
  ];
  for (const [label, action] of actionDefs) {
    const b = el('button', { className: 'hud-action-btn', type: 'button', text: label });
    b.addEventListener('click', () => {
      if (action === 'reset') {
        for (const s of poseSliders) {
          s.inp.value = '0';
          s.valEl.textContent = '0.00';
        }
      }
      b.blur();
      if (cb.onAction) cb.onAction(action);
    });
    actionButtons[action] = b;
    actionGrid.appendChild(b);
  }
  sControl.appendChild(actionGrid);

  const flightPad = el('div', { className: 'hud-flight-pad' });
  const dpad = el('div', { className: 'hud-dpad' });
  const altCol = el('div', { className: 'hud-altitude' });

  // Press-and-hold button bound to the pointer that pressed it, so another finger can never release it.
  function makeHoldButton(className, label, onChange) {
    const b = el('button', { className, type: 'button', text: label });
    let holdId = null;
    const release = (e) => {
      if (holdId === null || (e && e.pointerId !== holdId)) return;
      holdId = null;
      b.classList.remove('is-pressed');
      onChange(false);
    };
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (holdId !== null) return;
      holdId = e.pointerId;
      if (b.setPointerCapture) b.setPointerCapture(e.pointerId);
      b.classList.add('is-pressed');
      onChange(true);
    });
    b.addEventListener('pointerup', release);
    b.addEventListener('pointerleave', release);
    b.addEventListener('pointercancel', release);
    b.addEventListener('lostpointercapture', release);
    return b;
  }

  function makePadBtn(label, ctrlName) {
    return makeHoldButton('hud-pad-btn', label, (down) => {
      if (cb.onVirtualControl) cb.onVirtualControl(ctrlName, down);
    });
  }

  dpad.appendChild(el('span', { className: 'hud-pad-spacer' }));
  dpad.appendChild(makePadBtn('FWD', 'forward'));
  dpad.appendChild(el('span', { className: 'hud-pad-spacer' }));
  dpad.appendChild(makePadBtn('LEFT', 'left'));
  dpad.appendChild(makePadBtn('BACK', 'backward'));
  dpad.appendChild(makePadBtn('RIGHT', 'right'));

  altCol.appendChild(makePadBtn('UP', 'up'));
  altCol.appendChild(makePadBtn('DN', 'down'));

  flightPad.appendChild(dpad);
  flightPad.appendChild(altCol);
  sControl.appendChild(flightPad);

  // 2. Joint Articulation
  const sJoint = section('Joint Articulation');
  const poseSliders = [
    slider('Wing Fold', 0, 1, 0.01, 0, 2, (v) => cb.onManualPose && cb.onManualPose({ enabled: true, wingFold: v })),
    slider('Jaw Open', 0, 1, 0.01, 0, 2, (v) => cb.onManualPose && cb.onManualPose({ enabled: true, jawOpen: v })),
    slider('Neck Pitch', -1, 1, 0.01, 0, 2, (v) => cb.onManualPose && cb.onManualPose({ enabled: true, neckPitch: v })),
    slider('Neck Yaw', -1, 1, 0.01, 0, 2, (v) => cb.onManualPose && cb.onManualPose({ enabled: true, neckYaw: v })),
    slider('Tail Curl', -1, 1, 0.01, 0, 2, (v) => cb.onManualPose && cb.onManualPose({ enabled: true, tailCurl: v })),
  ];
  for (const s of poseSliders) sJoint.appendChild(s.wrap);
  const releaseBtn = el('button', { className: 'hud-action-btn', type: 'button', text: 'Release to Auto-Animate' });
  releaseBtn.addEventListener('click', () => {
    for (const s of poseSliders) {
      s.inp.value = '0';
      s.valEl.textContent = '0.00';
    }
    if (cb.onManualPose) cb.onManualPose({ enabled: false });
  });
  sJoint.appendChild(releaseBtn);

  // 3. Metal Craft
  const sMetal = section('Metal Craft');
  const alloyItems = cb.alloyPresets
    ? Object.keys(cb.alloyPresets).map((k) => ({ id: k, label: (cb.alloyPresets[k] && cb.alloyPresets[k].label) || k }))
    : [];
  if (alloyItems.length) {
    const alloyGrid = el('div', { className: 'hud-actions-grid' });
    const alloyBtns = {};
    for (const item of alloyItems) {
      const b = el('button', {
        className: 'hud-action-btn' + (item.id === 'damascusGunmetal' ? ' is-active' : ''),
        type: 'button',
        text: item.label,
      });
      b.addEventListener('click', () => {
        for (const k of Object.keys(alloyBtns)) alloyBtns[k].classList.toggle('is-active', k === item.id);
        if (cb.onAlloyChange) cb.onAlloyChange(item.id);
      });
      alloyBtns[item.id] = b;
      alloyGrid.appendChild(b);
    }
    sMetal.appendChild(alloyGrid);
  }
  sMetal.appendChild(slider('Metal Polish', 0.2, 2.5, 0.01, 1.0, 2, (v) => cb.onMaterialParam && cb.onMaterialParam({ roughnessScale: v })).wrap);
  sMetal.appendChild(slider('Heat Iridescence', 0, 1, 0.01, 0.2, 2, (v) => cb.onMaterialParam && cb.onMaterialParam({ iridescence: v })).wrap);
  sMetal.appendChild(slider('Forge Glow', 0, 6, 0.05, 2.2, 2, (v) => cb.onMaterialParam && cb.onMaterialParam({ forgeIntensity: v })).wrap);

  // 4. 4K Optics & Camera
  const sOptics = section('4K Optics & Camera');
  const camItems = [
    { id: 'chase', label: 'Chase', title: 'Chase Action [V / 2]' },
    { id: 'orbit', label: 'Orbit', title: 'Free Orbit [V / 1]' },
    { id: 'turntable', label: 'Cinematic', title: 'Cinematic Showcase [V / 4]' },
    { id: 'macro', label: 'Macro', title: 'Macro Head [3]' },
  ];
  const camSeg = segmentedGroup(camItems, 'orbit', (id) => cb.onCameraMode && cb.onCameraMode(id));
  for (const item of camItems) {
    if (camSeg.buttons[item.id]) camSeg.buttons[item.id].title = item.title;
  }
  sOptics.appendChild(camSeg.seg);

  const shortLightLabel = { stormRuins: 'Storm', forgeStudio: 'Ember', obsidianGallery: 'Moonlit' };
  const lightItems = Array.isArray(cb.lightingPresets) && cb.lightingPresets.length
    ? cb.lightingPresets.map((lp) => ({ id: lp.id, label: shortLightLabel[lp.id] || lp.label, title: lp.label }))
    : [
        { id: 'stormRuins', label: 'Storm', title: 'Storm Ruins' },
        { id: 'forgeStudio', label: 'Ember', title: 'Volcanic Ember' },
        { id: 'obsidianGallery', label: 'Moonlit', title: 'Moonlit Obsidian' },
      ];
  const lightSeg = segmentedGroup(lightItems, lightItems[0].id, (id) => cb.onLightingChange && cb.onLightingChange(id));
  for (const item of lightItems) {
    if (lightSeg.buttons[item.id] && item.title) lightSeg.buttons[item.id].title = item.title;
  }
  sOptics.appendChild(lightSeg.seg);

  sOptics.appendChild(slider('Exposure', 0.4, 2.5, 0.01, 1.05, 2, (v) => cb.onOpticsParam && cb.onOpticsParam({ exposure: v })).wrap);
  sOptics.appendChild(slider('Micro-Sharpness', 0, 0.22, 0.01, 0.18, 2, (v) => cb.onOpticsParam && cb.onOpticsParam({ sharpness: v })).wrap);

  const shortQualityLabel = { auto: 'Auto', ultra: 'Ultra 2x', uhd4k: 'True 4K' };
  const qItems = cb.qualityModes
    ? Object.keys(cb.qualityModes).map((k) => {
        const q = cb.qualityModes[k];
        const id = (q && q.id) || k;
        const full = (q && q.label) || id;
        return { id, label: shortQualityLabel[id] || full, title: full };
      })
    : [
        { id: 'auto', label: 'Auto', title: 'Auto (HiDPI)' },
        { id: 'ultra', label: 'Ultra 2x', title: 'Ultra (2x SSAA)' },
        { id: 'uhd4k', label: 'True 4K', title: 'True 4K (3840×2160)' },
      ];
  const qSeg = segmentedGroup(qItems, qItems[0]?.id || 'auto', (id) => cb.onQualityChange && cb.onQualityChange(id));
  for (const item of qItems) {
    if (qSeg.buttons[item.id] && item.title) qSeg.buttons[item.id].title = item.title;
  }
  sOptics.appendChild(qSeg.seg);

  const capBtn = el('button', { className: 'hud-capture-btn', type: 'button', text: 'Capture 4K PNG (3840×2160)' });
  capBtn.addEventListener('click', () => cb.onCapture4K && cb.onCapture4K());
  sOptics.appendChild(capBtn);

  // Bottom-left compact 5-second learnable keybind strip
  const keybinds = el('div', { className: 'hud-keybinds hud-card' });
  const binds = [
    ['WASD', 'Move'],
    ['Shift', 'Boost'],
    ['Space/C', 'Climb/Dive'],
    ['LMB / F', 'Flame'],
    ['R', 'Roar'],
    ['E', 'Bite'],
    ['Q', 'Whip'],
    ['G', 'Shield'],
    ['V', 'Camera'],
    ['M', 'Audio'],
    ['L', 'Logs'],
    ['H', 'HUD'],
  ];
  for (const [k, desc] of binds) {
    const item = el('span', { className: 'hud-keybind' });
    item.appendChild(el('kbd', { text: k }));
    item.appendChild(document.createTextNode(desc));
    keybinds.appendChild(item);
  }
  container.appendChild(keybinds);

  // Subtle aiming reticle for Chase/Cinematic flame breath aiming
  const reticle = el('div', { className: 'hud-reticle' });
  container.appendChild(reticle);

  // Mobile / Touch Viewport Overlay (Virtual Joystick + Flame / Fly / Roar buttons)
  const touchOverlay = el('div', { className: 'hud-touch-overlay' });
  const joyBase = el('div', { className: 'hud-touch-joystick' });
  const joyKnob = el('div', { className: 'hud-touch-knob' });
  joyBase.appendChild(joyKnob);

  const joyActive = { forward: false, backward: false, left: false, right: false, boost: false };
  const JOY_BOOST_RADIUS = 0.85; // knob pushed past 85% of its travel = boost
  function setJoyDir(fwd, back, left, right, boost) {
    const next = { forward: fwd, backward: back, left, right, boost };
    for (const k of Object.keys(next)) {
      if (joyActive[k] !== next[k]) {
        joyActive[k] = next[k];
        if (cb.onVirtualControl) cb.onVirtualControl(k, next[k]);
      }
    }
  }
  function updateJoyPointer(e) {
    const rect = joyBase.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const maxR = rect.width * 0.4;
    let dx = e.clientX - cx;
    let dy = e.clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR && dist > 1e-4) {
      dx = (dx / dist) * maxR;
      dy = (dy / dist) * maxR;
    }
    joyKnob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
    const nx = dx / maxR;
    const ny = dy / maxR;
    setJoyDir(ny < -0.28, ny > 0.28, nx < -0.28, nx > 0.28, Math.hypot(nx, ny) > JOY_BOOST_RADIUS);
  }
  function resetJoy() {
    joyKnob.style.transform = 'translate(0px, 0px)';
    setJoyDir(false, false, false, false, false);
  }
  joyBase.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (joyBase.setPointerCapture) joyBase.setPointerCapture(e.pointerId);
    updateJoyPointer(e);
  });
  joyBase.addEventListener('pointermove', (e) => {
    if (e.buttons > 0) updateJoyPointer(e);
  });
  joyBase.addEventListener('pointerup', resetJoy);
  joyBase.addEventListener('pointercancel', resetJoy);

  const touchBtns = el('div', { className: 'hud-touch-actions' });
  const tFlame = makeHoldButton('hud-touch-btn is-flame', 'FLAME', (down) => {
    if (cb.onPointerBreath) cb.onPointerBreath(down);
  });
  const tClimb = makeHoldButton('hud-touch-btn is-climb', 'CLIMB', (down) => {
    if (cb.onVirtualControl) cb.onVirtualControl('up', down);
  });
  const tDive = makeHoldButton('hud-touch-btn is-dive', 'DIVE', (down) => {
    if (cb.onVirtualControl) cb.onVirtualControl('down', down);
  });

  const tFly = el('button', { className: 'hud-touch-btn is-fly', type: 'button', text: 'FLY' });
  tFly.addEventListener('click', () => cb.onAction && cb.onAction('toggleFlight'));
  const tRoar = el('button', { className: 'hud-touch-btn is-roar', type: 'button', text: 'ROAR' });
  tRoar.addEventListener('click', () => cb.onAction && cb.onAction('roar'));

  touchBtns.appendChild(tClimb);
  touchBtns.appendChild(tDive);
  touchBtns.appendChild(tRoar);
  touchBtns.appendChild(tFly);
  touchBtns.appendChild(tFlame);
  touchOverlay.appendChild(joyBase);
  touchOverlay.appendChild(touchBtns);
  container.appendChild(touchOverlay);

  const restore = el('button', { className: 'hud-restore-btn', type: 'button', text: 'Show HUD (H)' });
  restore.addEventListener('click', () => {
    restore.blur();
    toggleVisible();
  });
  container.appendChild(restore);

  hideBtn.addEventListener('click', () => {
    hideBtn.blur();
    toggleVisible();
  });

  // Live filterable World Log Overlay (hotkey L or Logs button)
  const logOverlay = el('section', { className: 'hud-log-drawer hud-card' });
  const logHeader = el('div', { className: 'hud-log-header' });
  const logTitle = el('span', { className: 'hud-drawer-heading', text: 'World Event Log' });
  const logSummaryEl = el('span', { className: 'hud-log-summary', text: '0 entries' });
  const logBtnsWrap = el('div', { className: 'hud-log-actions' });
  const dlLogBtn = el('button', { className: 'hud-icon-btn is-accent', type: 'button', text: 'Download JSON' });
  const clrLogBtn = el('button', { className: 'hud-icon-btn', type: 'button', text: 'Clear' });
  const clsLogBtn = el('button', { className: 'hud-icon-btn', type: 'button', text: 'Close (L)' });
  logBtnsWrap.appendChild(dlLogBtn);
  logBtnsWrap.appendChild(clrLogBtn);
  logBtnsWrap.appendChild(clsLogBtn);
  logHeader.appendChild(logTitle);
  logHeader.appendChild(logSummaryEl);
  logHeader.appendChild(logBtnsWrap);

  const filterRow = el('div', { className: 'hud-log-filters' });
  const filterCategories = ['ALL', 'ERROR', 'WORLD', 'GAME', 'INPUT', 'PERF', 'SYSTEM'];
  const filterButtons = {};
  let activeFilter = 'ALL';
  for (const cat of filterCategories) {
    const fb = el('button', {
      className: 'hud-seg-btn' + (cat === 'ALL' ? ' is-active' : ''),
      type: 'button',
      text: cat,
    });
    fb.addEventListener('click', () => {
      activeFilter = cat;
      for (const k of Object.keys(filterButtons)) filterButtons[k].classList.toggle('is-active', k === cat);
      fb.blur();
      if (cb.onRefreshLogs) cb.onRefreshLogs();
    });
    filterButtons[cat] = fb;
    filterRow.appendChild(fb);
  }

  const logList = el('div', { className: 'hud-log-list' });
  logOverlay.appendChild(logHeader);
  logOverlay.appendChild(filterRow);
  logOverlay.appendChild(logList);
  container.appendChild(logOverlay);

  let logsOpen = false;
  function toggleLogs(forceState) {
    logsOpen = typeof forceState === 'boolean' ? forceState : !logsOpen;
    logOverlay.classList.toggle('is-open', logsOpen);
    logsBtn.classList.toggle('is-active', logsOpen);
    if (logsOpen && cb.onRefreshLogs) cb.onRefreshLogs();
    return logsOpen;
  }

  logsBtn.addEventListener('click', () => {
    logsBtn.blur();
    toggleLogs();
  });
  clsLogBtn.addEventListener('click', () => {
    clsLogBtn.blur();
    toggleLogs(false);
  });
  dlLogBtn.addEventListener('click', () => {
    dlLogBtn.blur();
    if (cb.onDownloadLog) cb.onDownloadLog();
  });
  clrLogBtn.addEventListener('click', () => {
    clrLogBtn.blur();
    if (cb.onClearLog) cb.onClearLog();
  });

  function renderLogs(logger) {
    if (!logsOpen || !logger) return;
    const summary = logger.getSummary();
    logSummaryEl.textContent = `${summary.bufferedCount}/${summary.capacity} · err:${summary.categoryCounts.ERROR}`;
    for (const cat of filterCategories) {
      const btn = filterButtons[cat];
      if (!btn) continue;
      if (cat === 'ALL') btn.textContent = `ALL (${summary.bufferedCount})`;
      else btn.textContent = `${cat} (${summary.categoryCounts[cat] || 0})`;
    }
    const items = logger.getEntries(activeFilter);
    const tail = items.slice(-90).reverse();
    const frag = document.createDocumentFragment();
    for (let i = 0; i < tail.length; i++) {
      const e = tail[i];
      const row = el('div', { className: `hud-log-row is-${e.level} is-cat-${e.category.toLowerCase()}` });
      const meta = el('span', { className: 'hud-log-meta', text: `+${e.tSec.toFixed(2)}s [${e.category}] ${e.event}` });
      const detail = el('span', { className: 'hud-log-data', text: e.data ? JSON.stringify(e.data) : '' });
      row.appendChild(meta);
      row.appendChild(detail);
      frag.appendChild(row);
    }
    logList.textContent = '';
    logList.appendChild(frag);
  }

  let visible = true;
  function toggleVisible() {
    visible = !visible;
    container.classList.toggle('hud-hidden', !visible);
  }

  // Telemetry runs every frame: only touch the DOM when a displayed value actually changed.
  const shown = {};
  function setText(node, key, text) {
    if (shown[key] === text) return;
    shown[key] = text;
    node.textContent = text;
  }
  function setFlag(node, key, cls, on) {
    if (shown[key] === on) return;
    shown[key] = on;
    node.classList.toggle(cls, on);
  }

  function updateTelemetry(t) {
    if (!t) return;
    if (t.fps != null) setText(fpsVal, 'fps', String(Math.round(t.fps)));
    if (t.calls != null) setText(callsVal, 'calls', String(Math.round(t.calls)));
    if (t.tier != null) setText(tierVal, 'tier', String(t.tier).toUpperCase());
    if (t.triangles != null && t.triangles > 0) setText(trisVal, 'tris', String(Math.round(t.triangles)));
    if (t.width != null && t.height != null) setText(resVal, 'res', t.width + '×' + t.height);
    if (t.speed != null) setText(speedVal, 'spd', Number(t.speed).toFixed(1));
    if (t.mode != null) {
      const isFlight = t.mode === 'flight';
      setFlag(modeBadge, 'flightBadge', 'is-flight', isFlight);
      setText(modeBadge, 'mode', t.mode.toUpperCase() + (t.altitude != null ? ' · ' + t.altitude.toFixed(1) + 'm' : ''));
      if (actionButtons.toggleFlight) setFlag(actionButtons.toggleFlight, 'btnFlight', 'is-active', isFlight);
    }
    if (t.isWingFolded != null && actionButtons.toggleWingFold) {
      setFlag(actionButtons.toggleWingFold, 'btnFold', 'is-active', Boolean(t.isWingFolded));
    }
    if (t.isBreathing != null && actionButtons.breath) {
      setFlag(actionButtons.breath, 'btnBreath', 'is-active', Boolean(t.isBreathing));
    }
  }

  function setActiveCameraMode(id) {
    for (const k of Object.keys(camSeg.buttons)) {
      camSeg.buttons[k].classList.toggle('is-active', k === id);
    }
  }

  function setActiveMode(mode) {
    modeBadge.classList.toggle('is-flight', mode === 'flight');
    modeBadge.textContent = mode.toUpperCase();
  }

  function setReticleVisible(show) {
    reticle.classList.toggle('is-visible', Boolean(show));
  }

  function setReticlePosition(xPx, yPx) {
    reticle.style.transform = `translate(${xPx}px, ${yPx}px)`;
  }

  function dispose() {
    if (container) {
      container.innerHTML = '';
      container.classList.remove('hud-hidden');
    }
  }

  return {
    updateTelemetry,
    setActiveCameraMode,
    setActiveMode,
    setReticleVisible,
    setReticlePosition,
    toggleLogs,
    isLogsOpen: () => logsOpen,
    renderLogs,
    toggleVisible,
    dispose,
  };
}
