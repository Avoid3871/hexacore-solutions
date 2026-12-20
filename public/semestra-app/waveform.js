// High-DPI zero-dependency audio visualizer for Semestra Recording Tab
// Modes: 'wave' (oscilloscope), 'bars' (frequency spectrum), 'level' (10s history at ~8 Hz)
// Includes explicit labeled demo preview mode for inspecting visual styles without a mic.

export function createAudioVisualizer(canvas, { mode = 'wave' } = {}) {
  if (!canvas) {
    return { start() {}, stop() {}, setMode() {}, setPaused() {}, setDemo() {}, destroy() {} };
  }

  const ctx = canvas.getContext('2d');
  let currentMode = ['wave', 'bars', 'level'].includes(mode) ? mode : 'wave';
  let analyser = null;
  let rafId = null;
  let active = false;
  let paused = false;
  let demo = false;
  let timeBuf = null;
  let freqBuf = null;
  let levelHistory = new Array(80).fill(0); // 80 samples @ 125ms = 10s history
  let lastLevelSampleAt = 0;
  let demoPhase = 0;

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(rect.width || canvas.clientWidth || 640));
    const h = Math.max(1, Math.round(rect.height || 120));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  function drawGrid(w, h) {
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.05)';
    ctx.lineWidth = 1;
    for (const frac of [0.25, 0.5, 0.75]) {
      const y = Math.round(h * frac) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
  }

  function drawIdle(w, h) {
    drawGrid(w, h);
    ctx.strokeStyle = 'rgba(0, 113, 227, 0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(12, h / 2);
    ctx.lineTo(w - 12, h / 2);
    ctx.stroke();
  }

  function sampleDemoBuffers() {
    demoPhase += 0.06;
    const len = 256;
    const tArr = new Uint8Array(len);
    const fArr = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      const env = Math.sin((i / len) * Math.PI);
      const val =
        Math.sin(i * 0.16 + demoPhase * 2.4) * 0.5 +
        Math.sin(i * 0.07 - demoPhase * 1.1) * 0.32 +
        Math.sin(demoPhase * 3.1 + i * 0.02) * 0.18;
      tArr[i] = Math.max(0, Math.min(255, Math.round(128 + val * 85 * env)));
      const bin = i / len;
      const bar = Math.max(
        0,
        Math.min(1, (1 - bin * 0.75) * (0.4 + 0.38 * Math.sin(demoPhase * 2.2 + i * 0.38) + 0.18 * Math.cos(demoPhase * 1.4 - i * 0.19)))
      );
      fArr[i] = Math.round(bar * 225);
    }
    return { tArr, fArr };
  }

  function drawWave(w, h, data) {
    const mid = h / 2;
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = demo ? '#4f46e5' : '#0071e3';
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    const slice = (w - 24) / (data.length - 1);
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      const x = 12 + i * slice;
      const y = mid + v * (h * 0.42);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  function drawBars(w, h, data) {
    const barCount = Math.max(24, Math.min(64, Math.floor(w / 14)));
    const gap = 4;
    const totalGap = gap * (barCount - 1);
    const barW = Math.max(3, (w - 24 - totalGap) / barCount);
    const grad = ctx.createLinearGradient(0, h, 0, 8);
    if (demo) {
      grad.addColorStop(0, '#4f46e5');
      grad.addColorStop(1, '#0071e3');
    } else {
      grad.addColorStop(0, '#0071e3');
      grad.addColorStop(1, '#34c759');
    }
    ctx.fillStyle = grad;
    const step = Math.max(1, Math.floor(data.length / 2 / barCount));
    for (let i = 0; i < barCount; i++) {
      const val = data[i * step] / 255;
      const bh = Math.max(4, val * (h - 20));
      const x = 12 + i * (barW + gap);
      const y = (h - bh) / 2;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, bh, Math.min(4, barW / 2));
      ctx.fill();
    }
  }

  function drawLevel(w, h, levelPct) {
    const now = performance.now();
    if (now - lastLevelSampleAt >= 125) {
      levelHistory.push(levelPct);
      if (levelHistory.length > 80) levelHistory.shift();
      lastLevelSampleAt = now;
    }
    const padX = 12;
    const padY = 12;
    const plotW = w - padX * 2;
    const plotH = h - padY * 2;
    const stepX = plotW / (levelHistory.length - 1);

    ctx.beginPath();
    ctx.moveTo(padX, h - padY);
    for (let i = 0; i < levelHistory.length; i++) {
      const x = padX + i * stepX;
      const y = h - padY - (Math.min(100, levelHistory[i]) / 100) * plotH;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w - padX, h - padY);
    ctx.closePath();
    ctx.fillStyle = demo ? 'rgba(79, 70, 229, 0.14)' : 'rgba(0, 113, 227, 0.14)';
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < levelHistory.length; i++) {
      const x = padX + i * stepX;
      const y = h - padY - (Math.min(100, levelHistory[i]) / 100) * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = demo ? '#4f46e5' : '#0071e3';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#6e6e73';
    ctx.font = '11px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    ctx.fillText('10 s Verlauf', padX, h - 4);
  }

  function renderFrame() {
    const { w, h } = resize();
    const hidden = document.hidden || canvas.offsetParent === null;

    if ((!active && !demo) || paused) {
      drawIdle(w, h);
      rafId = null;
      return;
    }

    if (!hidden) {
      drawGrid(w, h);
      let tData, fData;
      if (demo && !active) {
        const sim = sampleDemoBuffers();
        tData = sim.tArr;
        fData = sim.fArr;
      } else if (analyser) {
        if (!timeBuf || timeBuf.length !== analyser.fftSize) timeBuf = new Uint8Array(analyser.fftSize);
        if (!freqBuf || freqBuf.length !== analyser.frequencyBinCount) freqBuf = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteTimeDomainData(timeBuf);
        analyser.getByteFrequencyData(freqBuf);
        tData = timeBuf;
        fData = freqBuf;
      } else {
        drawIdle(w, h);
        rafId = null;
        return;
      }

      if (currentMode === 'wave') {
        drawWave(w, h, tData);
      } else if (currentMode === 'bars') {
        drawBars(w, h, fData);
      } else {
        let sum = 0;
        for (let i = 0; i < fData.length; i++) sum += fData[i];
        const avg = fData.length ? sum / fData.length : 0;
        drawLevel(w, h, Math.min(100, (avg / 64) * 100));
      }
    }

    rafId = requestAnimationFrame(renderFrame);
  }

  function ensureLoop() {
    if (!rafId && ((active && analyser) || demo) && !paused) {
      rafId = requestAnimationFrame(renderFrame);
    }
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const { w, h } = resize();
    if ((!active && !demo) || paused) drawIdle(w, h);
  }) : null;
  ro?.observe(canvas);

  const onVisibility = () => {
    if (document.hidden) stopLoop();
    else ensureLoop();
  };
  document.addEventListener('visibilitychange', onVisibility);

  // Initial calm idle baseline
  const init = resize();
  drawIdle(init.w, init.h);

  return {
    start(node) {
      if (!node) return;
      analyser = node;
      active = true;
      paused = false;
      demo = false;
      levelHistory = new Array(80).fill(0);
      lastLevelSampleAt = 0;
      ensureLoop();
    },
    stop() {
      active = false;
      paused = false;
      analyser = null;
      if (!demo) {
        stopLoop();
        const { w, h } = resize();
        drawIdle(w, h);
      }
    },
    setMode(nextMode) {
      if (['wave', 'bars', 'level'].includes(nextMode)) {
        currentMode = nextMode;
        if ((!active && !demo) || paused) {
          const { w, h } = resize();
          drawIdle(w, h);
        }
      }
    },
    setPaused(nextPaused) {
      paused = Boolean(nextPaused);
      if (paused) stopLoop();
      else ensureLoop();
    },
    setDemo(enabled) {
      demo = Boolean(enabled);
      if (demo && !active) {
        levelHistory = new Array(80).fill(0);
        lastLevelSampleAt = 0;
        ensureLoop();
      } else if (!demo && !active) {
        stopLoop();
        const { w, h } = resize();
        drawIdle(w, h);
      }
    },
    destroy() {
      stopLoop();
      ro?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
