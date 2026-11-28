import { LOG_CATEGORIES } from './worldLogger.js';

const BEST_KEY = 'yddraig.best';
const FLOAT_POOL = 6;

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function button(className, text, action) {
  const b = el('button', className, text);
  b.type = 'button';
  if (action) b.dataset.action = action;
  return b;
}

/**
 * DOM for the Hollow Night game: title screen, compact HUD, banners, floating score text,
 * dread vignette, pause overlay and end screens. Built once; per-frame calls only write the DOM
 * when a displayed value actually changed.
 */
export function createGameHud(root, config = {}) {
  const cb = config;
  const logger = cb.logger || null;
  const coarse = Boolean(cb.coarse);

  function warn(event, err) {
    if (logger) logger.log(LOG_CATEGORIES.SYSTEM, event, { message: err && err.message ? err.message : String(err) }, 'warn');
  }

  let best = 0;
  try {
    best = Number(window.localStorage.getItem(BEST_KEY)) || 0;
  } catch (err) {
    warn('best.read_failed', err);
  }

  function saveBest(score) {
    if (score <= best) return false;
    best = score;
    try {
      window.localStorage.setItem(BEST_KEY, String(score));
    } catch (err) {
      warn('best.write_failed', err);
    }
    return true;
  }

  const wrap = el('div', 'gh-root');

  // ---- dread vignette + fade ----
  const dread = el('div', 'gh-dread');
  const fade = el('div', 'gh-fade');
  wrap.appendChild(dread);
  wrap.appendChild(fade);

  // ---- compact in-game HUD ----
  const hudEl = el('div', 'game-hud');
  const waveEl = el('span', 'gh-chip gh-wave', 'Wave 0/6');
  const scoreEl = el('span', 'gh-chip gh-score', 'Score 0');
  const roarEl = el('span', 'gh-chip gh-roar is-ready', 'Roar ready');
  const logsBtn = button('gh-icon-btn', 'Logs', 'logs');
  const pauseBtn = button('gh-icon-btn', 'Menu', 'pause');
  const warmthRow = el('div', 'gh-warmth');
  const warmthLabel = el('span', 'gh-warmth-label', 'Egg');
  const warmthTrack = el('div', 'gh-warmth-track');
  const warmthFill = el('div', 'gh-warmth-fill');
  warmthTrack.appendChild(warmthFill);
  warmthRow.appendChild(warmthLabel);
  warmthRow.appendChild(warmthTrack);
  hudEl.appendChild(waveEl);
  hudEl.appendChild(scoreEl);
  hudEl.appendChild(roarEl);
  hudEl.appendChild(logsBtn);
  hudEl.appendChild(pauseBtn);
  hudEl.appendChild(warmthRow);
  wrap.appendChild(hudEl);

  const banner = el('div', 'gh-banner');
  wrap.appendChild(banner);

  const floats = [];
  for (let i = 0; i < FLOAT_POOL; i++) {
    const f = el('div', 'gh-float');
    floats.push(f);
    wrap.appendChild(f);
  }
  let floatNext = 0;

  // ---- title ----
  const title = el('section', 'gh-screen gh-title is-on');
  title.setAttribute('aria-label', 'Y Ddraig: Hollow Night');
  title.appendChild(el('h1', 'gh-logo', 'Y DDRAIG'));
  title.appendChild(el('h2', 'gh-sub', 'HOLLOW NIGHT'));
  title.appendChild(el('p', 'gh-tag', 'Guard the ember egg until dawn.'));
  const titleBtns = el('div', 'gh-btn-row');
  titleBtns.appendChild(button('gh-btn is-primary', 'Begin the Night', 'begin'));
  titleBtns.appendChild(button('gh-btn', 'Dragon Studio', 'studio'));
  title.appendChild(titleBtns);
  const bestEl = el('p', 'gh-best', '');
  title.appendChild(bestEl);
  title.appendChild(
    el(
      'p',
      'gh-hint',
      coarse
        ? 'Stick: fly (push hard to boost). CLIMB / DIVE: height. FLAME: burn the Hollow. ROAR: shove them back.'
        : 'WASD fly, Space / C climb and dive, Shift boost, hold F or click to breathe fire, R roars, P pauses.',
    ),
  );
  wrap.appendChild(title);

  // ---- end screen ----
  const end = el('section', 'gh-screen gh-end');
  const endTitle = el('h2', 'gh-end-title', '');
  const endScore = el('p', 'gh-end-score', '');
  const endBest = el('p', 'gh-best', '');
  const endBtns = el('div', 'gh-btn-row');
  endBtns.appendChild(button('gh-btn is-primary', 'Play again', 'again'));
  endBtns.appendChild(button('gh-btn', 'Studio', 'studio'));
  end.appendChild(endTitle);
  end.appendChild(endScore);
  end.appendChild(endBest);
  end.appendChild(endBtns);
  wrap.appendChild(end);

  // ---- pause ----
  const pauseScr = el('section', 'gh-screen gh-pause');
  pauseScr.appendChild(el('h2', 'gh-end-title', 'Paused — tap to resume'));
  const pauseBtns = el('div', 'gh-btn-row');
  pauseBtns.appendChild(button('gh-btn', 'Leave to Studio', 'studio'));
  pauseScr.appendChild(pauseBtns);
  wrap.appendChild(pauseScr);

  root.appendChild(wrap);

  function refreshBest() {
    bestEl.textContent = best > 0 ? `Best: ${best}` : 'No best score yet';
  }
  refreshBest();

  wrap.addEventListener('click', (e) => {
    const target = e.target.closest ? e.target.closest('[data-action]') : null;
    if (target) {
      const a = target.dataset.action;
      if (a === 'begin' || a === 'again') cb.onBegin && cb.onBegin();
      else if (a === 'studio') cb.onStudio && cb.onStudio();
      else if (a === 'logs') cb.onLogs && cb.onLogs();
      else if (a === 'pause') cb.onPause && cb.onPause();
      return;
    }
    if (pauseScr.classList.contains('is-on')) cb.onResume && cb.onResume();
  });

  // ---- per-frame state (only writes on change) ----
  const shown = { wave: '', score: '', roar: '', warmth: -1, low: null, ready: null, dread: -1 };

  function update(s) {
    if (!s) return;
    const waveText = `Wave ${s.wave}/${s.totalWaves}`;
    if (shown.wave !== waveText) {
      shown.wave = waveText;
      waveEl.textContent = waveText;
    }
    const scoreText = `Score ${s.score}`;
    if (shown.score !== scoreText) {
      shown.score = scoreText;
      scoreEl.textContent = scoreText;
    }
    const ready = s.roarReady;
    const roarText = ready ? 'Roar ready' : `Roar ${Math.ceil(s.roarCd)}s`;
    if (shown.roar !== roarText) {
      shown.roar = roarText;
      roarEl.textContent = roarText;
    }
    if (shown.ready !== ready) {
      shown.ready = ready;
      roarEl.classList.toggle('is-ready', ready);
    }
    const pct = Math.max(0, Math.min(100, Math.round(s.warmth)));
    if (shown.warmth !== pct) {
      shown.warmth = pct;
      warmthFill.style.width = `${pct}%`;
    }
    const low = pct < 30;
    if (shown.low !== low) {
      shown.low = low;
      warmthRow.classList.toggle('is-low', low);
    }
  }

  function setDread(v) {
    const q = Math.round(Math.max(0, Math.min(1, v)) * 100) / 100;
    if (shown.dread === q) return;
    shown.dread = q;
    dread.style.opacity = String(q);
  }

  let bannerTimer = 0;
  function showBanner(text, ms) {
    banner.textContent = text;
    banner.classList.add('is-on');
    window.clearTimeout(bannerTimer);
    bannerTimer = window.setTimeout(() => banner.classList.remove('is-on'), Math.max(600, ms || 2400));
  }

  function floatScore(gain, combo, ndcX, ndcY) {
    const f = floats[floatNext];
    floatNext = (floatNext + 1) % FLOAT_POOL;
    f.textContent = `+${gain} x${combo}`;
    f.style.left = `${((ndcX + 1) / 2) * 100}%`;
    f.style.top = `${((1 - ndcY) / 2) * 100}%`;
    f.classList.remove('is-on');
    void f.offsetWidth; // restart the CSS animation
    f.classList.add('is-on');
  }

  function setMode(on) {
    document.body.classList.toggle('is-game', Boolean(on));
    hudEl.classList.toggle('is-on', Boolean(on));
  }

  function showTitle() {
    refreshBest();
    title.classList.add('is-on');
    end.classList.remove('is-on');
    pauseScr.classList.remove('is-on');
    fade.classList.remove('is-on');
    setMode(false);
  }

  function hideTitle() {
    title.classList.remove('is-on');
  }

  function showEnd(result) {
    const isNew = saveBest(result.score);
    endTitle.textContent = result.won ? 'DAWN — the ember egg survives' : 'THE HOLLOW TAKE THE EGG';
    endTitle.classList.toggle('is-won', Boolean(result.won));
    endScore.textContent = result.won
      ? `Score ${result.score} (${result.kills} from kills + ${result.warmth} warmth x 20)`
      : `Score ${result.score}, fell on wave ${result.wave}/6`;
    endBest.textContent = isNew ? `New best: ${best}` : `Best: ${best}`;
    fade.classList.toggle('is-on', !result.won);
    end.classList.add('is-on');
  }

  function hideEnd() {
    end.classList.remove('is-on');
    fade.classList.remove('is-on');
    banner.classList.remove('is-on');
  }

  function showPause(on) {
    pauseScr.classList.toggle('is-on', Boolean(on));
  }

  function dispose() {
    window.clearTimeout(bannerTimer);
    wrap.remove();
    document.body.classList.remove('is-game');
  }

  return {
    update,
    setDread,
    banner: showBanner,
    floatScore,
    setMode,
    showTitle,
    hideTitle,
    showEnd,
    hideEnd,
    showPause,
    getBest: () => best,
    dispose,
    root: wrap,
  };
}
