// Compact persistent Pomodoro / Focus Timer widget for Semestra sidebar footer
// Uses Date.now() deltas, studyScope-scoped localStorage, storage-event multi-tab sync,
// and idempotent notification deduplication.

export function createFocusTimer(container, {
  getScope = () => 'default',
  getActiveCourseLabel = () => '',
  getActiveAccent = () => '#0066ff',
  isMuted = () => false,
  onComplete = () => {},
  onOpenTab = () => {},
  onStateChange = () => {},
} = {}) {
  if (!container) return { destroy() {}, syncContext() {}, toggle() {}, reset() {}, setMinutes() {} };

  const PRESETS = [
    { minutes: 25, label: 'Fokus' },
    { minutes: 5, label: 'Pause' },
    { minutes: 50, label: 'Tief' },
  ];

  const storageKey = () => `semestra_focus_timer_v1:${getScope() || 'default'}`;

  let state = {
    status: 'idle', // 'idle' | 'running' | 'paused'
    modeMinutes: 25,
    endAt: null,
    remainingMs: 25 * 60 * 1000,
    notifiedForEndAt: null,
  };
  let intervalId = null;
  let popoverOpen = false;

  function loadState() {
    try {
      const raw = localStorage.getItem(storageKey());
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.modeMinutes === 'number' && parsed.modeMinutes > 0) {
        state = {
          status: ['idle', 'running', 'paused'].includes(parsed.status) ? parsed.status : 'idle',
          modeMinutes: parsed.modeMinutes,
          endAt: typeof parsed.endAt === 'number' ? parsed.endAt : null,
          remainingMs: typeof parsed.remainingMs === 'number'
            ? Math.max(0, Math.min(parsed.modeMinutes * 60 * 1000, parsed.remainingMs))
            : parsed.modeMinutes * 60 * 1000,
          notifiedForEndAt: typeof parsed.notifiedForEndAt === 'number' ? parsed.notifiedForEndAt : null,
        };
      }
    } catch (_) {}
  }

  function saveState() {
    try {
      localStorage.setItem(storageKey(), JSON.stringify(state));
    } catch (_) {}
  }

  function computeRemainingMs() {
    if (state.status === 'running' && state.endAt) {
      return Math.max(0, Math.min(state.modeMinutes * 60 * 1000, state.endAt - Date.now()));
    }
    return Math.max(0, Math.min(state.modeMinutes * 60 * 1000, state.remainingMs));
  }

  function formatMmSs(ms) {
    const totalSec = Math.ceil(ms / 1000);
    const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const s = String(totalSec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  container.className = 'focus-timer-widget';
  container.innerHTML = `
    <div class="focus-popover" hidden role="dialog" aria-label="Fokus-Timer Einstellungen">
      <div class="focus-popover-head">
        <strong>Fokus-Timer</strong>
        <span class="focus-course-label"></span>
      </div>
      <div class="focus-preset-row">
        ${PRESETS.map((p) => `<button type="button" class="focus-preset-btn" data-min="${p.minutes}">${p.minutes} Min<small>${p.label}</small></button>`).join('')}
      </div>
      <div class="focus-popover-actions">
        <button type="button" class="focus-reset-btn">Zurücksetzen</button>
      </div>
    </div>
    <div class="focus-chip">
      <div class="focus-chip-progress"><div class="focus-chip-progress-fill"></div></div>
      <button type="button" class="focus-toggle-panel" aria-expanded="false" title="Fokus-Timer anpassen">
        <span class="focus-dot"></span>
        <span class="focus-time">25:00</span>
        <span class="focus-mode-tag">Fokus</span>
      </button>
      <button type="button" class="focus-play-btn" aria-label="Timer starten" title="Start / Pause">▶</button>
    </div>
  `;

  const popover = container.querySelector('.focus-popover');
  const toggleBtn = container.querySelector('.focus-toggle-panel');
  const playBtn = container.querySelector('.focus-play-btn');
  const resetBtn = container.querySelector('.focus-reset-btn');
  const timeEl = container.querySelector('.focus-time');
  const modeTagEl = container.querySelector('.focus-mode-tag');
  const courseEl = container.querySelector('.focus-course-label');
  const fillEl = container.querySelector('.focus-chip-progress-fill');
  const dotEl = container.querySelector('.focus-dot');

  function render() {
    const rem = computeRemainingMs();
    const total = state.modeMinutes * 60 * 1000;
    const pct = total > 0 ? Math.max(0, Math.min(100, ((total - rem) / total) * 100)) : 0;
    const accent = getActiveAccent() || '#0071e3';
    const preset = PRESETS.find((p) => p.minutes === state.modeMinutes);
    const label = getActiveCourseLabel() || 'Freier Fokus';

    container.style.setProperty('--focus-accent', accent);
    timeEl.textContent = formatMmSs(rem);
    modeTagEl.textContent = state.status === 'running' ? 'läuft' : (preset?.label || `${state.modeMinutes}m`);
    courseEl.textContent = label;
    fillEl.style.width = `${pct.toFixed(1)}%`;
    dotEl.classList.toggle('is-running', state.status === 'running');
    playBtn.textContent = state.status === 'running' ? '⏸' : '▶';
    playBtn.setAttribute('aria-label', state.status === 'running' ? 'Timer pausieren' : 'Timer starten');
    popover.hidden = !popoverOpen;
    toggleBtn.setAttribute('aria-expanded', String(popoverOpen));

    container.querySelectorAll('.focus-preset-btn').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.min) === state.modeMinutes);
    });

    onStateChange({
      status: state.status,
      modeMinutes: state.modeMinutes,
      remainingMs: rem,
      totalMs: total,
      progressPct: pct,
      formatted: formatMmSs(rem),
      courseLabel: label,
      accent,
    });
  }

  function finishTimer(endedAt) {
    state.status = 'idle';
    state.remainingMs = 0;
    state.endAt = null;
    if (state.notifiedForEndAt !== endedAt) {
      state.notifiedForEndAt = endedAt;
      saveState();
      onComplete({ modeMinutes: state.modeMinutes, muted: Boolean(isMuted()), courseLabel: getActiveCourseLabel() });
    } else {
      saveState();
    }
    stopTick();
    render();
  }

  function tick() {
    if (state.status !== 'running' || !state.endAt) return;
    if (Date.now() >= state.endAt) {
      finishTimer(state.endAt);
      return;
    }
    render();
  }

  function startTick() {
    if (intervalId) return;
    intervalId = setInterval(tick, 500);
  }

  function stopTick() {
    if (!intervalId) return;
    clearInterval(intervalId);
    intervalId = null;
  }

  function togglePlay() {
    if (state.status === 'running') {
      state.remainingMs = computeRemainingMs();
      state.endAt = null;
      state.status = 'paused';
      stopTick();
    } else {
      const base = computeRemainingMs();
      const duration = base > 0 ? base : state.modeMinutes * 60 * 1000;
      state.remainingMs = duration;
      state.endAt = Date.now() + duration;
      state.status = 'running';
      startTick();
    }
    saveState();
    render();
  }

  function reset() {
    stopTick();
    state.status = 'idle';
    state.endAt = null;
    state.remainingMs = state.modeMinutes * 60 * 1000;
    saveState();
    render();
  }

  function selectPreset(minutes) {
    stopTick();
    state.modeMinutes = minutes;
    state.status = 'idle';
    state.endAt = null;
    state.remainingMs = minutes * 60 * 1000;
    popoverOpen = false;
    saveState();
    render();
  }

  function handleDocClick(e) {
    if (popoverOpen && !container.contains(e.target)) {
      popoverOpen = false;
      render();
    }
  }

  function handleStorage(e) {
    if (e.key === storageKey()) {
      loadState();
      if (state.status === 'running' && state.endAt && state.endAt > Date.now()) startTick();
      else stopTick();
      render();
    }
  }

  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    popoverOpen = false;
    render();
    onOpenTab();
  });
  playBtn.addEventListener('click', togglePlay);
  resetBtn.addEventListener('click', reset);
  container.querySelectorAll('.focus-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectPreset(Number(btn.dataset.min)));
  });
  document.addEventListener('click', handleDocClick);
  window.addEventListener('storage', handleStorage);

  loadState();
  // Settle silently if timer expired while the app was closed
  if (state.status === 'running' && state.endAt) {
    if (Date.now() >= state.endAt) {
      state.status = 'idle';
      state.remainingMs = state.modeMinutes * 60 * 1000;
      state.endAt = null;
      saveState();
    } else {
      startTick();
    }
  }
  render();

  return {
    syncContext() {
      render();
    },
    toggle() {
      togglePlay();
    },
    reset() {
      reset();
    },
    setMinutes(minutes) {
      const m = Math.max(1, Math.min(180, Math.round(Number(minutes) || 25)));
      selectPreset(m);
    },
    destroy() {
      stopTick();
      document.removeEventListener('click', handleDocClick);
      window.removeEventListener('storage', handleStorage);
    },
  };
}
