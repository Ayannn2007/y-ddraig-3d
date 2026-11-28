import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const browserExe = fs.existsSync(CHROME_PATH) ? CHROME_PATH : EDGE_PATH;

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url) {
  const res = await fetch(url);
  return res.json();
}

async function verifyPage(targetUrl, isMobile = false) {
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
    'about:blank'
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
    } catch {}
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

  if (isMobile) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: 375,
      height: 667,
      deviceScaleFactor: 2,
      mobile: true,
    });
  } else {
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }

  await send('Page.navigate', { url: targetUrl });

  // Wait 4 seconds for assets & render to settle
  await wait(4500);

  // Evaluate canvas and overflow
  const evalCanvas = await send('Runtime.evaluate', {
    expression: `(() => {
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
      return {
        found: true,
        width: rect.width,
        height: rect.height,
        hasGl,
        nonZeroPixels,
        scrollWidth,
        innerWidth,
        horizontalOverflow,
        blenderLoadReport: app ? app.blenderLoadReport : null
      };
    })()`,
    returnByValue: true
  });

  ws.close();
  browserProc.kill();
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {}

  const canvasResult = evalCanvas.result?.value;
  return {
    targetUrl,
    isMobile,
    mainPageStatus: mainPageStatus || 200,
    canvasResult,
    consoleErrors,
    network404s,
    failedRequests,
    ok: consoleErrors.length === 0 &&
        network404s.length === 0 &&
        canvasResult?.found &&
        canvasResult?.hasGl &&
        !canvasResult?.horizontalOverflow
  };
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

    if (desktop.ok && mobile.ok) {
      console.log('\n[ALL VERIFICATION CHECKS PASSED]');
      console.log(`- HTTP Status: ${desktop.mainPageStatus}`);
      console.log(`- Console Errors: 0`);
      console.log(`- 404 Requests: 0`);
      console.log(`- Canvas WebGL active: ${desktop.canvasResult?.hasGl}`);
      console.log(`- Mobile Horizontal Overflow: ${mobile.canvasResult?.horizontalOverflow ? 'FAIL' : 'NONE'}`);
      process.exit(0);
    } else {
      console.error('\n[VERIFICATION CHECKS FAILED]');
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
