import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Usage: node scripts/verify_headless.mjs [url]
// Without a url it starts `vite preview` on :4173 itself (run `npm run build` first).
// Set VERIFY_SHOTS_DIR=<folder> to also save a PNG of every game screenshot point.
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const browserExe = fs.existsSync(CHROME_PATH) ? CHROME_PATH : EDGE_PATH;
const SHOTS_DIR = process.env.VERIFY_SHOTS_DIR || '';

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url) {
  const res = await fetch(url);
  return res.json();
}

/** Launches headless Chrome, attaches over CDP and returns a small session object. */
async function openSession(targetUrl, { w, h, mobile }) {
  const userDataDir = fs.mkdtempSync('C:\\Users\\mdaya\\AppData\\Local\\Temp\\cdp_test_');
  const port = 9300 + Math.floor(Math.random() * 500);

  const browserArgs = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    'about:blank',
  ];

  const browserProc = spawn(browserExe, browserArgs, { stdio: 'ignore' });

  let pageWsUrl = null;
  for (let i = 0; i < 30; i++) {
    await wait(200);
    try {
      const list = await fetchJson(`http://127.0.0.1:${port}/json/list`);
      const pageTarget = list.find((t) => t.type === 'page');
      if (pageTarget && pageTarget.webSocketDebuggerUrl) {
        pageWsUrl = pageTarget.webSocketDebuggerUrl;
        break;
      }
    } catch (err) {
      if (i === 29) console.warn('CDP port never answered:', err.message);
    }
  }

  if (!pageWsUrl) {
    browserProc.kill();
    throw new Error('Failed to connect to browser CDP port ' + port);
  }

  const ws = new WebSocket(pageWsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let idCounter = 1;
  const pendingRequests = new Map();

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = idCounter++;
      pendingRequests.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  const consoleErrors = [];
  const network404s = [];
  const failedRequests = [];
  let mainPageStatus = null;

  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pendingRequests.has(msg.id)) {
      const { resolve, reject } = pendingRequests.get(msg.id);
      pendingRequests.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }

    if (msg.method === 'Runtime.consoleAPICalled') {
      const type = msg.params.type;
      const text = msg.params.args.map((a) => a.value || a.description || '').join(' ');
      if (type === 'error') {
        consoleErrors.push(text);
      }
    } else if (msg.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(msg.params.exceptionDetails.text + ' ' + (msg.params.exceptionDetails.exception?.description || ''));
    } else if (msg.method === 'Network.responseReceived') {
      const resp = msg.params.response;
      if (resp.url.startsWith(targetUrl) && !mainPageStatus) {
        mainPageStatus = resp.status;
      }
      if (resp.status >= 400) {
        network404s.push({ url: resp.url, status: resp.status });
      }
    } else if (msg.method === 'Network.loadingFailed') {
      failedRequests.push({ url: msg.params.errorText });
    }
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
  // Touch emulation makes `(pointer: coarse)` match, so the phone code paths really run.
  if (mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Page.navigate', { url: targetUrl });

  async function evaluate(expression) {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) throw new Error('evaluate failed: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
    return res.result?.value;
  }

  async function shot(name) {
    if (!SHOTS_DIR) return;
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    const res = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS_DIR, `${name}.png`), Buffer.from(res.data, 'base64'));
  }

  function close() {
    ws.close();
    browserProc.kill();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch (err) {
      console.warn('Could not remove temp profile', userDataDir, err.message);
    }
  }

  return {
    send,
    evaluate,
    shot,
    close,
    consoleErrors,
    network404s,
    failedRequests,
    getMainStatus: () => mainPageStatus || 200,
  };
}

/** Waits until the Blender GLB attachments are loaded and merged: the draw-call count only settles after that. */
async function waitForAssets(s) {
  for (let i = 0; i < 80; i++) {
    const ready = await s.evaluate('Boolean(window.__DRAGON_APP__ && window.__DRAGON_APP__.blenderLoadReport)');
    if (ready) break;
    await wait(500);
  }
  await wait(800);
}

/** Original studio checks: the title screen is up, the studio underneath must still render and log cleanly. */
async function verifyPage(targetUrl, isMobile = false) {
  const s = await openSession(targetUrl, isMobile ? { w: 375, h: 667, mobile: true } : { w: 1280, h: 720, mobile: false });
  const { send } = s;

  // Wait for assets & render to settle
  await wait(4500);
  await waitForAssets(s);

  // The draw-call / triangle budget is a property of the steady idle scene, so take the median of 9 frames
  // sampled before any input. A single sample is flaky: startup/ash/dust/flame transients briefly add ~10 calls.
  const idleRenderStats = await s.evaluate(`(async () => {
    const app = window.__DRAGON_APP__;
    const calls = [];
    const tris = [];
    for (let i = 0; i < 9; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const st = app.dr.getRenderStats();
      calls.push(st.calls);
      tris.push(st.triangles);
    }
    const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
    return { calls: med(calls), triangles: med(tris), samples: calls };
  })()`);

  // Exercise real keyboard inputs + toggle World Log overlay via CDP
  await send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyF', key: 'f', windowsVirtualKeyCode: 70 });
  await wait(450);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyF', key: 'f', windowsVirtualKeyCode: 70 });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyR', key: 'r', windowsVirtualKeyCode: 82 });
  await wait(80);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyR', key: 'r', windowsVirtualKeyCode: 82 });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyL', key: 'l', windowsVirtualKeyCode: 76 });
  await wait(80);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyL', key: 'l', windowsVirtualKeyCode: 76 });
  await wait(450);

  // Evaluate canvas, world telemetry logger & overflow
  const canvasResult = await s.evaluate(`(() => {
      const canvas = document.getElementById('dragon-canvas');
      if (!canvas) return { found: false, reason: 'dragon-canvas not found' };
      const rect = canvas.getBoundingClientRect();
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      const hasGl = !!gl;
      let nonZeroPixels = false;
      if (hasGl && gl.drawingBufferWidth > 0 && gl.drawingBufferHeight > 0) {
        const pixels = new Uint8Array(4 * 10 * 10);
        gl.readPixels(
          Math.floor(gl.drawingBufferWidth / 2) - 5,
          Math.floor(gl.drawingBufferHeight / 2) - 5,
          10,
          10,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          pixels
        );
        nonZeroPixels = pixels.some(p => p > 0);
      }
      const scrollWidth = document.documentElement.scrollWidth;
      const innerWidth = window.innerWidth;
      const horizontalOverflow = scrollWidth > innerWidth;
      const app = window.__DRAGON_APP__;
      const worldLog = window.__WORLD_LOG__;
      const logSummary = worldLog ? worldLog.getSummary() : null;
      const logJson = worldLog ? worldLog.exportJSON(false) : '';
      const logDrawer = document.querySelector('.hud-log-drawer');
      const logDrawerRect = logDrawer ? logDrawer.getBoundingClientRect() : null;
      const renderStats = app && app.dr && app.dr.getRenderStats
        ? app.dr.getRenderStats()
        : null;
      const resInfo = app && app.dr && app.dr.getResolutionInfo
        ? app.dr.getResolutionInfo()
        : null;
      const worldLogSummary = logSummary;
      const worldLogErrors = worldLog ? worldLog.getEntries('ERROR') : [];
      return {
        found: true,
        width: rect.width,
        height: rect.height,
        cssFitsViewport: rect.width <= innerWidth + 1 && rect.height <= window.innerHeight + 1,
        bufferWidth: canvas.width,
        bufferHeight: canvas.height,
        hasGl,
        nonZeroPixels,
        scrollWidth,
        innerWidth,
        horizontalOverflow,
        blenderLoadReport: app ? app.blenderLoadReport : null,
        logDrawerOpen: !!(logDrawer && logDrawer.classList.contains('is-open')),
        logDrawerInViewport: !!(logDrawerRect && logDrawerRect.right <= innerWidth + 1 && logDrawerRect.bottom <= window.innerHeight + 1),
        worldLogSummary,
        worldLogErrors,
        worldLogHasNaN: logJson.includes('NaN'),
        renderStats,
        resInfo,
        titleVisible: !!document.querySelector('.gh-title.is-on')
      };
    })()`);

  s.close();

  const counts = canvasResult?.worldLogSummary?.categoryCounts;
  const worldLogOk = Boolean(
    counts &&
    counts.SYSTEM >= 1 &&
    counts.WORLD >= 1 &&
    counts.PERF >= 1 &&
    counts.INPUT >= 1 &&
    counts.ERROR === 0 &&
    !canvasResult?.worldLogHasNaN &&
    canvasResult?.logDrawerOpen &&
    canvasResult?.logDrawerInViewport
  );
  const renderOk = Boolean(idleRenderStats && idleRenderStats.calls <= 90 && idleRenderStats.triangles <= 85000);
  if (canvasResult) canvasResult.idleRenderStats = idleRenderStats;
  return {
    targetUrl,
    isMobile,
    mainPageStatus: s.getMainStatus(),
    canvasResult,
    worldLogOk,
    renderOk,
    consoleErrors: s.consoleErrors,
    network404s: s.network404s,
    failedRequests: s.failedRequests,
    ok: s.consoleErrors.length === 0 &&
        s.network404s.length === 0 &&
        canvasResult?.found &&
        canvasResult?.hasGl &&
        canvasResult?.cssFitsViewport &&
        !canvasResult?.horizontalOverflow &&
        canvasResult?.titleVisible &&
        worldLogOk &&
        renderOk
  };
}

// Runs inside the page: collects every layout fact the game check needs in one round trip.
const PAGE_SNAPSHOT = `(() => {
  const app = window.__DRAGON_APP__;
  const gs = app.game.getState();
  const rect = (el) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    const r = el.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
  };
  const boxes = {};
  const joy = rect(document.querySelector('.hud-touch-joystick'));
  if (joy) boxes.joystick = joy;
  document.querySelectorAll('.hud-touch-btn').forEach((b) => { const r = rect(b); if (r) boxes['btn:' + b.textContent] = r; });
  const hud = rect(document.querySelector('.game-hud'));
  if (hud) boxes.gameHud = hud;
  document.querySelectorAll('.gh-icon-btn').forEach((b) => { const r = rect(b); if (r) boxes['hudbtn:' + b.textContent] = r; });
  const log = window.__WORLD_LOG__;
  const gameLog = log.getEntries('GAME').map((e) => e.event);
  const shown = (sel) => { const e = document.querySelector(sel); return !!e && getComputedStyle(e).display !== 'none'; };
  return {
    coarse: matchMedia('(pointer: coarse)').matches,
    viewport: { w: innerWidth, h: innerHeight },
    overflowX: document.documentElement.scrollWidth > innerWidth,
    bodyIsGame: document.body.classList.contains('is-game'),
    drawerShown: shown('.hud-drawer'),
    keybindsShown: shown('.hud-keybinds'),
    telemetryShown: shown('.hud-telemetry'),
    hudShown: shown('.game-hud'),
    titleOn: !!document.querySelector('.gh-title.is-on'),
    state: { running: gs.running, paused: gs.paused, phase: gs.phase, wave: gs.wave, active: gs.active, warmth: gs.warmth, spawned: gs.spawned },
    input: Object.assign({}, app.controller.state.input),
    breathStage: app.controller.state.breathStage,
    fog: app.scene.fog ? app.scene.fog.density : null,
    exposure: app.renderer.toneMappingExposure,
    gameLog: Array.from(new Set(gameLog)),
    gameLogCount: gameLog.length,
    errorCount: log.getSummary().categoryCounts.ERROR,
    hasNaN: log.exportJSON(false).includes('NaN'),
    renderStats: app.dr.getRenderStats(),
    boxes,
  };
})()`;

function overlaps(a, b) {
  const eps = 0.5;
  return a.l < b.r - eps && a.r > b.l + eps && a.t < b.b - eps && a.b > b.t + eps;
}

async function centerOf(s, selector) {
  return s.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}

async function touch(s, point, holdMs) {
  await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y, id: 1 }] });
  await wait(holdMs);
}

async function touchEnd(s) {
  await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(200);
}

/** Plays the real game through the title button and checks it runs, logs and lays out cleanly. */
async function verifyGame(targetUrl, name, vp) {
  const s = await openSession(targetUrl, vp);
  const problems = [];
  const expect = (cond, msg) => {
    if (!cond) problems.push(msg);
  };

  await wait(4500);
  await waitForAssets(s);
  const before = await s.evaluate(PAGE_SNAPSHOT);
  expect(before.titleOn, 'title screen visible on load');
  expect(!before.state.running, 'game idle before Begin');
  await s.shot(`${name}-title`);

  await s.evaluate(`document.querySelector('.gh-title [data-action="begin"]').click()`);

  // Poll (not a blind sleep): software WebGL can be slow, so wait for wave 1 to put wraiths on the field.
  let snap = null;
  for (let i = 0; i < 100; i++) {
    await wait(500);
    snap = await s.evaluate(PAGE_SNAPSHOT);
    if (snap.state.wave >= 1 && snap.state.active > 0) break;
  }
  await wait(1500);
  snap = await s.evaluate(PAGE_SNAPSHOT);
  await s.shot(`${name}-game`);

  expect(snap.state.running && snap.state.wave >= 1, `a wave started (state ${JSON.stringify(snap.state)})`);
  expect(snap.state.active > 0, 'wraiths are active');
  expect(snap.bodyIsGame && !snap.titleOn, 'body.is-game set and title hidden');
  expect(!snap.drawerShown && !snap.keybindsShown && !snap.telemetryShown, 'studio drawer, key hints and metrics hidden during a game');
  expect(snap.hudShown, 'compact game HUD shown');
  expect(snap.gameLog.includes('game.start') && snap.gameLog.includes('wave.start'), `GAME log has game.start + wave.start (${snap.gameLog.join(',')})`);
  expect(snap.errorCount === 0 && !snap.hasNaN, `no ERROR log entries / NaN (errors=${snap.errorCount})`);
  expect(!snap.overflowX, 'no horizontal overflow');
  expect(snap.renderStats.calls <= 90 && snap.renderStats.triangles <= 85000, `render budget during game (${JSON.stringify(snap.renderStats)})`);
  expect(Math.abs(snap.fog - 0.026) < 0.01, `game fog is heavier than studio (${snap.fog})`);

  // Layout: touch controls and the game HUD must be inside the viewport and never overlap each other.
  const names = Object.keys(snap.boxes);
  for (const n of names) {
    const b = snap.boxes[n];
    expect(b.l >= -0.5 && b.t >= -0.5 && b.r <= snap.viewport.w + 0.5 && b.b <= snap.viewport.h + 0.5, `${n} inside viewport`);
  }
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const a = names[i];
      const b = names[j];
      // the HUD buttons live inside the HUD container by design
      if ((a === 'gameHud' && b.startsWith('hudbtn:')) || (b === 'gameHud' && a.startsWith('hudbtn:'))) continue;
      expect(!overlaps(snap.boxes[a], snap.boxes[b]), `${a} overlaps ${b}`);
    }
  }
  if (vp.mobile) {
    expect(snap.coarse, 'touch emulation makes (pointer: coarse) match');
    for (const need of ['joystick', 'btn:CLIMB', 'btn:DIVE', 'btn:FLAME', 'btn:ROAR', 'btn:FLY', 'gameHud']) {
      expect(Boolean(snap.boxes[need]), `${need} is visible on the phone layout`);
    }

    // Real touches: CLIMB must hold 'up', a canvas tap must NOT breathe, FLAME must.
    const climb = await centerOf(s, '.hud-touch-btn.is-climb');
    await touch(s, climb, 250);
    expect((await s.evaluate(PAGE_SNAPSHOT)).input.up === true, 'CLIMB touch holds the up input');
    await touchEnd(s);
    expect((await s.evaluate(PAGE_SNAPSHOT)).input.up === false, 'CLIMB release clears the up input');

    const dive = await centerOf(s, '.hud-touch-btn.is-dive');
    await touch(s, dive, 250);
    expect((await s.evaluate(PAGE_SNAPSHOT)).input.down === true, 'DIVE touch holds the down input');
    await touchEnd(s);
    expect((await s.evaluate(PAGE_SNAPSHOT)).input.down === false, 'DIVE release clears the down input');

    await touch(s, { x: snap.viewport.w / 2, y: snap.viewport.h * 0.45 }, 500);
    expect((await s.evaluate(PAGE_SNAPSHOT)).breathStage === 'idle', 'tapping the canvas on a phone does not breathe fire');
    await touchEnd(s);

    const flame = await centerOf(s, '.hud-touch-btn.is-flame');
    await touch(s, flame, 700);
    expect((await s.evaluate(PAGE_SNAPSHOT)).breathStage !== 'idle', 'FLAME button breathes fire');
    await touchEnd(s);
  }

  // Pause overlay, then leave to the studio: everything must be back exactly as it was.
  await s.evaluate(`document.querySelector('.game-hud [data-action="pause"]').click()`);
  await wait(300);
  const paused = await s.evaluate(PAGE_SNAPSHOT);
  expect(paused.state.paused, 'menu button pauses the game');
  await wait(700);
  const paused2 = await s.evaluate(PAGE_SNAPSHOT);
  expect(paused2.state.spawned === paused.state.spawned && paused2.state.active === paused.state.active, 'no spawning while paused');
  await s.evaluate(`document.querySelector('.gh-pause [data-action="studio"]').click()`);
  await wait(500);
  const studio = await s.evaluate(PAGE_SNAPSHOT);
  expect(!studio.bodyIsGame && !studio.state.running, 'Studio leaves game mode');
  expect(studio.drawerShown, 'studio drawer is back');
  expect(Math.abs(studio.fog - before.fog) < 1e-9 && Math.abs(studio.exposure - before.exposure) < 1e-9, `fog/exposure restored (fog ${before.fog} -> ${studio.fog}, exposure ${before.exposure} -> ${studio.exposure})`);
  expect(studio.gameLog.includes('game.stop'), 'game.stop logged');

  s.close();
  expect(s.consoleErrors.length === 0, `no console errors (${s.consoleErrors.join(' | ')})`);
  expect(s.network404s.length === 0, 'no 4xx/5xx requests');
  return { name, vp, ok: problems.length === 0, problems, snapshot: { state: snap.state, boxes: snap.boxes, viewport: snap.viewport, coarse: snap.coarse, gameLog: snap.gameLog } };
}

async function main() {
  const target = process.argv[2] || 'http://localhost:4173/';
  let previewProc = null;

  if (target.includes('localhost:4173')) {
    console.log('Spawning vite preview on port 4173...');
    previewProc = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--port', '4173'], {
      stdio: 'pipe'
    });
    await wait(2000);
  }

  try {
    console.log(`Testing Desktop viewport for ${target}...`);
    const desktop = await verifyPage(target, false);
    console.log('Desktop verification:', {
      ok: desktop.ok,
      status: desktop.mainPageStatus,
      consoleErrorsCount: desktop.consoleErrors.length,
      network404sCount: desktop.network404s.length,
      canvas: desktop.canvasResult,
      errors: desktop.consoleErrors,
      notFounds: desktop.network404s
    });

    console.log(`\nTesting Mobile viewport for ${target}...`);
    const mobile = await verifyPage(target, true);
    console.log('Mobile verification:', {
      ok: mobile.ok,
      status: mobile.mainPageStatus,
      consoleErrorsCount: mobile.consoleErrors.length,
      network404sCount: mobile.network404s.length,
      canvas: mobile.canvasResult,
      errors: mobile.consoleErrors,
      notFounds: mobile.network404s
    });

    const games = [];
    for (const [name, vp] of [
      ['desktop-1280x720', { w: 1280, h: 720, mobile: false }],
      ['phone-portrait-375x812', { w: 375, h: 812, mobile: true }],
      ['phone-landscape-812x375', { w: 812, h: 375, mobile: true }],
    ]) {
      console.log(`\nPlaying the game at ${name}...`);
      const g = await verifyGame(target, name, vp);
      games.push(g);
      console.log(`Game ${name}:`, g.ok ? 'OK' : 'FAILED', JSON.stringify(g.snapshot.state), g.problems);
    }

    const gamesOk = games.every((g) => g.ok);
    if (desktop.ok && mobile.ok && gamesOk) {
      console.log('\n[ALL VERIFICATION CHECKS PASSED]');
      console.log(`- HTTP Status: ${desktop.mainPageStatus}`);
      console.log(`- Console Errors: 0`);
      console.log(`- 404 Requests: 0`);
      console.log(`- Canvas WebGL active: ${desktop.canvasResult?.hasGl}`);
      console.log(`- Desktop Canvas CSS/Buffer: ${desktop.canvasResult?.width}x${desktop.canvasResult?.height} / ${desktop.canvasResult?.bufferWidth}x${desktop.canvasResult?.bufferHeight}`);
      console.log(`- Mobile Canvas CSS/Buffer: ${mobile.canvasResult?.width}x${mobile.canvasResult?.height} / ${mobile.canvasResult?.bufferWidth}x${mobile.canvasResult?.bufferHeight}`);
      console.log(`- Mobile Horizontal Overflow: ${mobile.canvasResult?.horizontalOverflow ? 'FAIL' : 'NONE'}`);
      console.log(`- Desktop Render Stats (idle budget sample):`, JSON.stringify(desktop.canvasResult?.idleRenderStats));
      console.log(`- Mobile Render Stats (idle budget sample):`, JSON.stringify(mobile.canvasResult?.idleRenderStats));
      console.log(`- World Logger (Desktop):`, JSON.stringify(desktop.canvasResult?.worldLogSummary?.categoryCounts));
      console.log(`- World Logger (Mobile):`, JSON.stringify(mobile.canvasResult?.worldLogSummary?.categoryCounts));
      for (const g of games) {
        console.log(`- Game ${g.name}: wave ${g.snapshot.state.wave}, active wraiths ${g.snapshot.state.active}, GAME log [${g.snapshot.gameLog.join(', ')}], coarse=${g.snapshot.coarse}`);
      }
      process.exit(0);
    } else {
      console.error('\n[VERIFICATION CHECKS FAILED]', JSON.stringify({
        desktopOk: desktop.ok,
        desktopCanvas: desktop.canvasResult,
        desktop404: desktop.network404s,
        desktopErr: desktop.consoleErrors,
        mobileOk: mobile.ok,
        mobileCanvas: mobile.canvasResult,
        mobile404: mobile.network404s,
        mobileErr: mobile.consoleErrors,
        games: games.map((g) => ({ name: g.name, ok: g.ok, problems: g.problems })),
      }, null, 2));
      process.exit(1);
    }
  } finally {
    if (previewProc) {
      previewProc.kill();
    }
  }
}

main().catch((err) => {
  console.error('Fatal execution error:', err);
  process.exit(1);
});
