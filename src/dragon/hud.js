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
  const resVal = makeMetric('RES', '---x---');
  const trisVal = makeMetric('TRIS', String(Math.round((cb.stats && cb.stats.triangleCount) || 0)));
  const scaleVal = makeMetric('SCALES', String((cb.stats && cb.stats.scaleInstanceCount) || 0));
  const speedVal = makeMetric('SPD', '0.0');

  const hideBtn = el('button', { className: 'hud-icon-btn', type: 'button', text: 'Hide HUD (H)' });
  telemetry.appendChild(titleGroup);
  telemetry.appendChild(metrics);
  telemetry.appendChild(hideBtn);
  container.appendChild(telemetry);

  // Collapsible right control drawer
  const drawer = el('aside', { className: 'hud-drawer hud-card' });
  const drawerHeader = el('div', { className: 'hud-drawer-header' });
  drawerHeader.appendChild(el('span', { className: 'hud-drawer-heading', text: 'Forge & Flight Studio' }));
  const collapseBtn = el('button', { className: 'hud-icon-btn', type: 'button', text: 'Collapse' });
  collapseBtn.addEventListener('click', () => {
    const collapsed = drawer.classList.toggle('is-collapsed');
    collapseBtn.textContent = collapsed ? 'Expand' : 'Collapse';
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
        onSelect(item.id);
      });
      buttons[item.id] = b;
      seg.appendChild(b);
    }
    return { seg, buttons };
  }

  // 1. Control & Actions
  const sControl = section('Control & Actions');
  const actionGrid = el('div', { className: 'hud-actions-grid' });
  const actionButtons = {};
  const actionDefs = [
    ['Take Off / Land (F)', 'toggleFlight'],
    ['Roar (R)', 'roar'],
    ['Molten Breath (E)', 'breath'],
    ['Wing Shield (Q)', 'toggleWingFold'],
    ['Tail Whip (T)', 'tailWhip'],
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
      if (cb.onAction) cb.onAction(action);
    });
    actionButtons[action] = b;
    actionGrid.appendChild(b);
  }
  sControl.appendChild(actionGrid);

  const flightPad = el('div', { className: 'hud-flight-pad' });
  const dpad = el('div', { className: 'hud-dpad' });
  const altCol = el('div', { className: 'hud-altitude' });

  function makePadBtn(label, ctrlName) {
    const b = el('button', { className: 'hud-pad-btn', type: 'button', text: label });
    const release = () => {
      b.classList.remove('is-pressed');
      if (cb.onVirtualControl) cb.onVirtualControl(ctrlName, false);
    };
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      b.classList.add('is-pressed');
      if (cb.onVirtualControl) cb.onVirtualControl(ctrlName, true);
    });
    b.addEventListener('pointerup', release);
    b.addEventListener('pointerleave', release);
    b.addEventListener('pointercancel', release);
    return b;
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
    { id: 'orbit', label: 'Orbit 1', title: 'Studio Orbit [1]' },
    { id: 'chase', label: 'Chase 2', title: 'Chase Flight [2]' },
    { id: 'macro', label: 'Macro 3', title: 'Macro Head [3]' },
    { id: 'turntable', label: 'Spin 4', title: 'Turntable [4]' },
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

  // Bottom-left compact keybind strip
  const keybinds = el('div', { className: 'hud-keybinds hud-card' });
  const binds = [
    ['WASD', 'Move'],
    ['Space/C', 'Climb/Dive'],
    ['Shift', 'Boost'],
    ['F', 'Fly/Land'],
    ['R', 'Roar'],
    ['E', 'Breath'],
    ['Q', 'Shield'],
    ['T', 'Whip'],
    ['1-4', 'Camera'],
    ['H', 'HUD'],
  ];
  for (const [k, desc] of binds) {
    const item = el('span', { className: 'hud-keybind' });
    item.appendChild(el('kbd', { text: k }));
    item.appendChild(document.createTextNode(desc));
    keybinds.appendChild(item);
  }
  container.appendChild(keybinds);

  const restore = el('button', { className: 'hud-restore-btn', type: 'button', text: 'Show HUD (H)' });
  restore.addEventListener('click', () => toggleVisible());
  container.appendChild(restore);

  hideBtn.addEventListener('click', () => toggleVisible());

  let visible = true;
  function toggleVisible() {
    visible = !visible;
    container.classList.toggle('hud-hidden', !visible);
  }

  function updateTelemetry(t) {
    if (!t) return;
    if (t.fps != null) fpsVal.textContent = String(Math.round(t.fps));
    if (t.calls != null) callsVal.textContent = String(Math.round(t.calls));
    if (t.triangles != null && t.triangles > 0) trisVal.textContent = String(Math.round(t.triangles));
    if (t.width != null && t.height != null) resVal.textContent = t.width + '×' + t.height;
    if (t.speed != null) speedVal.textContent = Number(t.speed).toFixed(1);
    if (t.mode != null) {
      const isFlight = t.mode === 'flight';
      modeBadge.classList.toggle('is-flight', isFlight);
      modeBadge.textContent = t.mode.toUpperCase() + (t.altitude != null ? ' · ' + t.altitude.toFixed(1) + 'm' : '');
      if (actionButtons.toggleFlight) actionButtons.toggleFlight.classList.toggle('is-active', isFlight);
    }
    if (t.isWingFolded != null && actionButtons.toggleWingFold) {
      actionButtons.toggleWingFold.classList.toggle('is-active', Boolean(t.isWingFolded));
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

  function dispose() {
    if (container) {
      container.innerHTML = '';
      container.classList.remove('hud-hidden');
    }
  }

  return { updateTelemetry, setActiveCameraMode, setActiveMode, toggleVisible, dispose };
}
