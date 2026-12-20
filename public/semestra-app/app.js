import { createPlanner } from './planner.js';
import { createJourney } from './journey.js';
import { createSetup, renderSources } from './setup.js';
import { getCourseAccent } from './course-theme.js';
import { createFocusTimer } from './focus-timer.js';
import { createAudioVisualizer } from './waveform.js';
// Client-side UI Controller for UniAI Desktop Capture (Live Audio & STT)

let isRecording = false;
let isPaused = false;
let recordingSeconds = 0;
let timerInterval = null;

// Media & Speech Recognition State
let mediaStream = null;
let mediaRecorder = null;
let recordedChunks = [];
let audioContext = null;
let analyserNode = null;
let animationFrameId = null;
let recordMode = 'lecture'; // 'lecture' | 'note' | 'memo'
const waveformCanvas = document.getElementById('recording-waveform-canvas');
const audioVisualizer = createAudioVisualizer(waveformCanvas, { mode: 'wave' });
let focusTimer = null;

let speechRecognition = null;
let recognitionActive = false;
let transcriptSegments = [];
let detectedSignals = [];

// DOM Elements
const pulseIndicator = document.getElementById('pulse-indicator');
const recordingBadge = document.getElementById('recording-badge');
const recordingTimer = document.getElementById('recording-timer');
const btnStart = document.getElementById('btn-start-record');
const btnStop = document.getElementById('btn-stop-record');
const btnPause = document.getElementById('btn-pause-record');
const transcriptFeed = document.getElementById('transcript-feed');
const signalsFeed = document.getElementById('signals-feed');
const markdownPreview = document.getElementById('markdown-preview');
const chunkStat = document.getElementById('chunk-stat');
const liveInterimBox = document.getElementById('live-interim-box');
const liveInterimText = document.getElementById('live-interim-text');
const audioLevelBar = document.getElementById('audio-level-bar');
const audioLevelText = document.getElementById('audio-level-text');
const micSelect = document.getElementById('mic-select');
const lectureTitleInput = document.getElementById('lecture-title-input');
const liveSttBadge = document.getElementById('live-stt-badge');

const btnCopyMarkdown = document.getElementById('btn-copy-markdown');
const btnDownloadMarkdown = document.getElementById('btn-download-markdown');
const btnDownloadAudio = document.getElementById('btn-download-audio');
const btnExportObsidian = document.getElementById('btn-export-obsidian');

const inputAudioUpload = document.getElementById('input-audio-upload');
const inputPdfUpload = document.getElementById('input-pdf-upload');
const uploadStatus = document.getElementById('upload-status');
let selectedRecordingCourseId = null;
const apiBaseUrl = location.protocol === 'tauri:' || location.hostname === 'tauri.localhost'
  ? 'http://127.0.0.1:3847'
  : '';
let loadedScope;
function apiFetch(path, options) {
  if (loadedScope) {
    const headers = new Headers(options?.headers);
    headers.set('X-Study-Scope', loadedScope);
    options = {...options, headers};
  }
  return window.fetch(`${apiBaseUrl}${path}`, options);
}

function formatTime(totalSeconds) {
  const h = String(Math.floor(totalSeconds / 3600)).padStart(2, '0');
  const m = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0');
  const s = String(totalSeconds % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

// ----------------------------------------------------------------------------
// Audio Level Meter (Visualizer with Suspended Context Auto-Resume & Track Check)
// ----------------------------------------------------------------------------
async function startAudioMeter(stream) {
  try {
    const audioTracks = stream.getAudioTracks();
    if (!audioTracks || audioTracks.length === 0) {
      if (audioLevelBar) audioLevelBar.style.width = '0%';
      if (audioLevelText) {
        audioLevelText.textContent = 'Kein Ton!';
        audioLevelText.style.color = '#ef4444';
      }
      if (liveSttBadge) {
        liveSttBadge.textContent = 'Kein Audio (Haken bei "Audio teilen" setzen!)';
        liveSttBadge.style.background = '#ef4444';
      }
      console.warn('MediaStream has no audio tracks!');
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    audioContext = new AudioCtx();
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    const source = audioContext.createMediaStreamSource(stream);
    analyserNode = audioContext.createAnalyser();
    analyserNode.fftSize = 512;
    analyserNode.smoothingTimeConstant = 0.65;
    source.connect(analyserNode);
    audioVisualizer.start(analyserNode);

    const bufferLength = analyserNode.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    function updateMeter() {
      if (!isRecording) {
        if (audioLevelBar) audioLevelBar.style.width = '0%';
        if (audioLevelText) {
          audioLevelText.textContent = 'Inaktiv';
          audioLevelText.style.color = 'var(--text-muted)';
        }
        return;
      }

      analyserNode.getByteFrequencyData(dataArray);
      let sum = 0;
      for (let i = 0; i < bufferLength; i++) {
        sum += dataArray[i];
      }
      const average = sum / bufferLength;
      // Boost speech frequency sensitivity
      const percentage = Math.min(100, Math.round((average / 64) * 100));

      if (audioLevelBar) {
        audioLevelBar.style.width = `${percentage}%`;
      }
      if (audioLevelText) {
        audioLevelText.textContent = percentage > 3 ? `${percentage}% Pegel` : 'Stille';
        audioLevelText.style.color = percentage > 3 ? '#22c55e' : 'var(--text-muted)';
      }

      animationFrameId = requestAnimationFrame(updateMeter);
    }

    updateMeter();
  } catch (err) {
    console.warn('AudioContext could not be initialized:', err);
  }
}

function stopAudioMeter() {
  if (animationFrameId) cancelAnimationFrame(animationFrameId);
  animationFrameId = null;
  audioVisualizer.stop();
  analyserNode = null;
  if (audioContext && audioContext.state !== 'closed') {
    audioContext.close().catch(() => {});
  }
  if (audioLevelBar) audioLevelBar.style.width = '0%';
  if (audioLevelText) {
    audioLevelText.textContent = 'Inaktiv';
    audioLevelText.style.color = 'var(--text-muted)';
  }
}

// ----------------------------------------------------------------------------
// Professor Signal Extraction (Client-Side Real-Time Regex)
// ----------------------------------------------------------------------------
function detectProfessorSignal(text, timestamp) {
  const t = text.toLowerCase();

  const rules = [
    {
      type: 'EXAM_HINT',
      regex: /(klausur|prüfung|klausurrelevant|prüfungsrelevant|kommt garantiert dran|prüfungsaufgabe|fragen wir ab)/i,
      strength: 0.95,
      label: 'Klausurrelevant',
      color: '#ef4444'
    },
    {
      type: 'MUST_KNOW',
      regex: /(unbedingt merken|im schlaf können|absolut wichtig|grundlegend|elementar wichtig|achten sie genau)/i,
      strength: 0.90,
      label: 'Kernwissen',
      color: '#f59e0b'
    },
    {
      type: 'TYPICAL_QUESTION',
      regex: /(typische aufgabe|musteraufgabe|standardaufgabe|häufig gefragt)/i,
      strength: 0.85,
      label: 'Typische Aufgabe',
      color: '#3b82f6'
    },
    {
      type: 'BONUS_ONLY',
      regex: /(nur zusatzwissen|nicht klausurrelevant|nicht prüfungsrelevant|nur für interessierte|am rande)/i,
      strength: 0.80,
      label: 'Zusatzwissen (Keine Klausur)',
      color: '#64748b'
    }
  ];

  for (const rule of rules) {
    if (rule.regex.test(t)) {
      return {
        type: rule.type,
        label: rule.label,
        strength: rule.strength,
        quote: text.trim(),
        time: timestamp,
        color: rule.color
      };
    }
  }

  return null;
}

// ----------------------------------------------------------------------------
// Live Speech Recognition (Robust Web Speech API with Debounced Safe Auto-Restart)
// ----------------------------------------------------------------------------
function initSpeechRecognition() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    if (liveSttBadge) {
      liveSttBadge.textContent = 'Web Speech: Nicht unterstützt';
      liveSttBadge.style.background = '#64748b';
    }
    return null;
  }

  const rec = new SpeechRec();
  rec.lang = 'de-DE';
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  let restartTimer = null;

  rec.onstart = () => {
    recognitionActive = true;
    if (liveSttBadge) {
      liveSttBadge.textContent = 'Live-STT: Aktiv (Deutsch)';
      liveSttBadge.style.background = '#10b981';
    }
  };

  rec.onresult = (event) => {
    let interimStr = '';

    for (let i = event.resultIndex; i < event.results.length; ++i) {
      const res = event.results[i];
      const text = res[0].transcript;

      if (res.isFinal) {
        const finalTrimmed = text.trim();
        if (finalTrimmed) {
          const timeStr = formatTime(recordingSeconds);
          addFinalTranscriptSegment(timeStr, finalTrimmed);
        }
      } else {
        interimStr += text;
      }
    }

    if (interimStr.trim()) {
      if (liveInterimBox) liveInterimBox.style.display = 'block';
      if (liveInterimText) liveInterimText.textContent = interimStr;
    } else {
      if (liveInterimBox) liveInterimBox.style.display = 'none';
    }
  };

  rec.onerror = (event) => {
    console.warn('Speech recognition warning:', event.error);
    if (event.error === 'not-allowed') {
      if (liveSttBadge) {
        liveSttBadge.textContent = 'Mikrofon-Zugriff verweigert';
        liveSttBadge.style.background = '#ef4444';
      }
    }
    // Note: 'no-speech' or 'network' errors will trigger onend, which auto-restarts cleanly
  };

  rec.onend = () => {
    recognitionActive = false;
    if (restartTimer) clearTimeout(restartTimer);

    // Debounced safe auto-restart (avoids Chrome InvalidStateError)
    if (isRecording && !isPaused) {
      if (liveSttBadge) {
        liveSttBadge.textContent = 'Live-STT: Lauscht...';
        liveSttBadge.style.background = '#3b82f6';
      }
      restartTimer = setTimeout(() => {
        if (isRecording && !isPaused) {
          try {
            rec.start();
          } catch (e) {
            // Already restarted or retrying
          }
        }
      }, 350);
    }
  };

  return rec;
}

function addFinalTranscriptSegment(timeStr, text) {
  transcriptSegments.push({ time: timeStr, text });

  // Update chunk stat
  if (chunkStat) {
    chunkStat.textContent = `${transcriptSegments.length} Sätze erfasst`;
  }

  // Hide interim box
  if (liveInterimBox) liveInterimBox.style.display = 'none';

  // Add line to UI transcript feed
  const line = document.createElement('div');
  line.className = 'transcript-line';
  line.innerHTML = `<span class="line-time">[${timeStr}]</span> <span class="line-text">${escapeHtml(text)}</span>`;
  transcriptFeed.appendChild(line);
  transcriptFeed.scrollTop = transcriptFeed.scrollHeight;

  // Check for professor signals
  const signal = detectProfessorSignal(text, timeStr);
  if (signal) {
    detectedSignals.push(signal);
    addSignalToFeed(signal);
  }

  // Incrementally update Markdown preview
  updateMarkdownPreview();
}

function addSignalToFeed(signal) {
  if (detectedSignals.length === 1 && signalsFeed.querySelector('div[style*="italic"]')) {
    signalsFeed.innerHTML = '';
  }

  const sig = document.createElement('div');
  sig.style.padding = '0.6rem 0.75rem';
  sig.style.marginBottom = '0.5rem';
  sig.style.background = 'rgba(255, 255, 255, 0.03)';
  sig.style.borderLeft = `3px solid ${signal.color}`;
  sig.style.borderRadius = '4px';

  sig.innerHTML = `
    <div style="display:flex; justify-content:space-between; margin-bottom: 0.25rem;">
      <span class="signal-tag" style="background: ${signal.color}; color: #fff;">${signal.label}</span>
      <span style="font-size: 0.75rem; color: var(--accent-amber); font-weight: 600;">Relevanz: ${(signal.strength * 100).toFixed(0)}%</span>
    </div>
    <div style="font-size: 0.88rem; font-style: italic; color: #f1f5f9;">"${escapeHtml(signal.quote)}"</div>
    <div style="font-size: 0.72rem; color: var(--text-muted); margin-top: 0.25rem;">Zeitstempel: ${signal.time}</div>
  `;
  signalsFeed.appendChild(sig);
  signalsFeed.scrollTop = signalsFeed.scrollHeight;
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  if (typeof str !== 'string') return String(str);
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ----------------------------------------------------------------------------
// Toast Notification Engine (Apple / Notion Grade)
// ----------------------------------------------------------------------------
function showToast(message, type = 'info', duration = 3500) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  while (container.children.length >= 4) {
    container.removeChild(container.firstChild);
  }

  const icons = {
    success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
    error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    warning: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
  };

  const titles = {
    success: 'Erfolg',
    error: 'Hinweis',
    warning: 'Achtung',
    info: 'Information',
  };

  const toast = document.createElement('div');
  toast.className = `toast-item toast-${type}`;
  toast.setAttribute('role', 'alert');
  toast.innerHTML = `
    <div class="toast-icon">${icons[type] || icons.info}</div>
    <div class="toast-content">
      <div class="toast-title">${titles[type] || 'Status'}</div>
      <div class="toast-text">${escapeHtml(message)}</div>
    </div>
    <button type="button" class="toast-close" aria-label="Schließen">&times;</button>
  `;

  const closeBtn = toast.querySelector('.toast-close');
  let timer = null;

  const dismiss = () => {
    if (timer) clearTimeout(timer);
    toast.classList.add('toast-leaving');
    toast.addEventListener('animationend', () => {
      toast.remove();
    }, { once: true });
  };

  closeBtn?.addEventListener('click', dismiss);
  timer = setTimeout(dismiss, duration);

  container.appendChild(toast);
}

// ----------------------------------------------------------------------------
// Custom Confirmation Modal Engine (Replaces browser alert/confirm)
// ----------------------------------------------------------------------------
function showConfirmModal({
  title = 'Aktion bestätigen',
  subtitle = 'Bist du sicher?',
  message = 'Möchtest du diese Aktion wirklich ausführen?',
  confirmText = 'Bestätigen',
  cancelText = 'Abbrechen',
  isDanger = false,
} = {}) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('confirm-modal-overlay');
    const titleEl = document.getElementById('confirm-modal-title');
    const subtitleEl = document.getElementById('confirm-modal-subtitle');
    const messageEl = document.getElementById('confirm-modal-message');
    const iconBadgeEl = document.getElementById('confirm-modal-icon-badge');
    const confirmBtn = document.getElementById('confirm-modal-btn-confirm');
    const cancelBtn = document.getElementById('confirm-modal-btn-cancel');
    const backdrop = document.getElementById('confirm-modal-backdrop');

    if (!overlay || !confirmBtn || !cancelBtn) {
      resolve(window.confirm(message));
      return;
    }

    if (titleEl) titleEl.textContent = title;
    if (subtitleEl) subtitleEl.textContent = subtitle;
    if (messageEl) messageEl.textContent = message;
    if (confirmBtn) {
      confirmBtn.textContent = confirmText;
      confirmBtn.className = isDanger ? 'btn btn-danger' : 'btn btn-primary';
    }
    if (cancelBtn) cancelBtn.textContent = cancelText;

    if (iconBadgeEl) {
      iconBadgeEl.className = isDanger ? 'modal-icon-badge danger' : 'modal-icon-badge info';
      iconBadgeEl.innerHTML = isDanger
        ? '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>'
        : '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
    }

    const cleanup = () => {
      overlay.style.display = 'none';
      document.removeEventListener('keydown', handleKey);
      confirmBtn.removeEventListener('click', handleConfirm);
      cancelBtn.removeEventListener('click', handleCancel);
      backdrop?.removeEventListener('click', handleCancel);
    };

    const handleConfirm = () => {
      cleanup();
      resolve(true);
    };

    const handleCancel = () => {
      cleanup();
      resolve(false);
    };

    const handleKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCancel();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        handleConfirm();
      }
    };

    confirmBtn.addEventListener('click', handleConfirm);
    cancelBtn.addEventListener('click', handleCancel);
    backdrop?.addEventListener('click', handleCancel);
    document.addEventListener('keydown', handleKey);

    overlay.style.display = 'flex';
    confirmBtn.focus();
  });
}

// ----------------------------------------------------------------------------
// Obsidian Markdown Generation
// ----------------------------------------------------------------------------
function updateMarkdownPreview() {
  const lectureTitle = lectureTitleInput ? lectureTitleInput.value.trim() : 'Vorlesung';
  const today = new Date().toISOString().split('T')[0];
  const durationMin = Math.max(1, Math.round(recordingSeconds / 60));

  let md = `---
title: "${lectureTitle}"
date: "${today}"
duration_minutes: ${durationMin}
sentences_recorded: ${transcriptSegments.length}
signals_detected: ${detectedSignals.length}
tags:
  - university/capture
  - second-brain
  - exam-prep
---

# ${lectureTitle}

> **Datum:** ${today}  
> **Dauer:** ${formatTime(recordingSeconds)} (${durationMin} Min.)  
> **Erfasste Sätze:** ${transcriptSegments.length}

---

## Prüfungshinweise (Professor Signals)
`;

  if (detectedSignals.length === 0) {
    md += `*Keine expliziten Prüfungs-Trigger in dieser Aufnahme erkannt.*\n\n`;
  } else {
    for (const sig of detectedSignals) {
      md += `> [!${sig.type === 'EXAM_HINT' ? 'IMPORTANT' : sig.type === 'MUST_KNOW' ? 'TIP' : 'NOTE'}] **${sig.label} (${(sig.strength * 100).toFixed(0)}%)** [${sig.time}]\n`;
      md += `> "${sig.quote}"\n\n`;
    }
  }

  md += `## Vollständiges Vorlesungstranskript\n\n`;

  if (transcriptSegments.length === 0) {
    md += `*Noch keine Sprache erfasst.*\n`;
  } else {
    for (const seg of transcriptSegments) {
      md += `- **[${seg.time}]** ${seg.text}\n`;
    }
  }

  md += `\n---\n*Automatisch generiert mit Semestra*\n`;

  if (markdownPreview) {
    markdownPreview.textContent = md;
  }

  return md;
}

// ----------------------------------------------------------------------------
// Recording Lifecycle Controls
// ----------------------------------------------------------------------------
btnStart.addEventListener('click', async () => {
  const consentBox = document.getElementById('record-consent-checkbox');
  if (consentBox && !consentBox.checked) {
    showToast('Bitte bestätige zuerst, dass die Einwilligung der Dozentin / des Dozenten vorliegt.', 'warning');
    consentBox.focus();
    return;
  }
  if (!lectureTitleInput?.value.trim()) {
    showToast('Bitte gib vor der Aufnahme einen Vorlesungstitel ein oder wähle ein Fach.', 'warning');
    lectureTitleInput?.focus();
    return;
  }
  const audioSourceType = micSelect ? micSelect.value : 'mic';

  try {
    if (audioSourceType === 'system') {
      // Screen/Tab Audio Capture (Zoom, Teams, Browser-Tab)
      mediaStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        }
      });
    } else {
      // Standard Microphone Capture
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        }
      });
    }
  } catch (err) {
    showToast(`Audio-Zugriff verweigert oder fehlgeschlagen: ${err.message}`, 'error');
    return;
  }

  // Notify backend
  try {
    const response = await apiFetch('/api/recording/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: lectureTitleInput.value.trim(), courseId: selectedRecordingCourseId })
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (e) {
    mediaStream?.getTracks().forEach((track) => track.stop());
    mediaStream = null;
    showToast(`Aufnahme konnte nicht gestartet werden: Backend nicht erreichbar (${e.message}).`, 'error');
    return;
  }

  // Setup MediaRecorder for saving actual audio
  recordedChunks = [];
  try {
    const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
    mediaRecorder = new MediaRecorder(mediaStream, { mimeType: mime });
    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        recordedChunks.push(e.data);
        if (btnDownloadAudio) btnDownloadAudio.disabled = false;
      }
    };
    mediaRecorder.start(5000); // chunk every 5 seconds
  } catch (e) {
    console.warn('MediaRecorder could not start with selected mime type:', e);
  }

  // UI state (must be set BEFORE startAudioMeter so rAF does not exit on frame 1)
  isRecording = true;
  isPaused = false;
  recordingSeconds = 0;
  transcriptSegments = [];
  detectedSignals = [];

  // Setup Visualizer & Speech Recognition (mode-aware)
  await startAudioMeter(mediaStream);
  if (recordMode !== 'memo') {
    speechRecognition = initSpeechRecognition();
    if (speechRecognition) {
      try {
        speechRecognition.start();
      } catch (e) {
        console.warn('SpeechRecognition start error:', e);
      }
    }
  } else {
    speechRecognition = null;
  }

  pulseIndicator.classList.add('active');
  recordingBadge.textContent = 'AUFNAHME LÄUFT';
  recordingBadge.className = 'status-badge recording';

  btnStart.disabled = true;
  btnStop.disabled = false;
  btnPause.disabled = false;
  if (micSelect) micSelect.disabled = true;

  transcriptFeed.innerHTML = '';
  signalsFeed.innerHTML = '<div style="color: var(--text-muted); font-style: italic;">Prüfungssignale ("Das kommt in der Klausur", "wichtig", etc.) erscheinen hier automatisch...</div>';

  timerInterval = setInterval(() => {
    if (!isPaused) {
      recordingSeconds++;
      recordingTimer.textContent = formatTime(recordingSeconds);
    }
  }, 1000);
});

function updatePauseButtonUI(paused) {
  if (!btnPause) return;
  if (paused) {
    btnPause.innerHTML = `
      <svg viewBox="0 0 24 24" fill="currentColor" style="width: 12px; height: 12px;"><polygon points="5 3 19 12 5 21 5 3"/></svg>
      <span>Fortsetzen</span>
    `;
  } else {
    btnPause.innerHTML = `
      <svg viewBox="0 0 24 24" fill="currentColor" style="width: 12px; height: 12px;"><rect width="4" height="16" x="6" y="4" rx="1"/><rect width="4" height="16" x="14" y="4" rx="1"/></svg>
      <span>Pause</span>
    `;
  }
}

btnPause.addEventListener('click', async () => {
  if (!isRecording) return;

  if (!isPaused) {
    isPaused = true;
    audioVisualizer.setPaused(true);
    recordingBadge.textContent = 'PAUSIERT';
    recordingBadge.className = 'status-badge';
    pulseIndicator.classList.remove('active');
    updatePauseButtonUI(true);

    if (mediaRecorder && mediaRecorder.state === 'recording') {
      mediaRecorder.pause();
    }
    if (speechRecognition && recognitionActive) {
      speechRecognition.stop();
    }
    try {
      await apiFetch('/api/recording/pause', { method: 'POST' });
    } catch (e) {}
  } else {
    isPaused = false;
    audioVisualizer.setPaused(false);
    recordingBadge.textContent = 'AUFNAHME LÄUFT';
    recordingBadge.className = 'status-badge recording';
    pulseIndicator.classList.add('active');
    updatePauseButtonUI(false);

    if (mediaRecorder && mediaRecorder.state === 'paused') {
      mediaRecorder.resume();
    }
    if (speechRecognition && !recognitionActive) {
      try { speechRecognition.start(); } catch (e) {}
    }
    try {
      await apiFetch('/api/recording/resume', { method: 'POST' });
    } catch (e) {}
  }
});

btnStop.addEventListener('click', async () => {
  clearInterval(timerInterval);
  isRecording = false;
  isPaused = false;

  pulseIndicator.classList.remove('active');
  recordingBadge.textContent = 'ABGESCHLOSSEN';
  recordingBadge.className = 'status-badge';

  btnStart.disabled = false;
  btnStop.disabled = true;
  btnPause.disabled = true;
  updatePauseButtonUI(false);
  if (micSelect) micSelect.disabled = false;

  // Stop STT
  if (speechRecognition) {
    try {
      speechRecognition.stop();
    } catch (e) {}
    speechRecognition = null;
  }
  if (liveInterimBox) liveInterimBox.style.display = 'none';

  // Stop Visualizer
  stopAudioMeter();

  // Stop MediaRecorder
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
    if (btnDownloadAudio && recordedChunks.length > 0) {
      btnDownloadAudio.disabled = false;
    }
  }

  // Stop Tracks
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }

  // Finalize Markdown Notes
  updateMarkdownPreview();

  // Notify backend & trigger vault export
  try {
    const stopResponse = await apiFetch('/api/recording/stop', { method: 'POST' });
    if (!stopResponse.ok) throw new Error(`Aufnahme beenden: HTTP ${stopResponse.status}`);
    const exportResponse = await apiFetch('/api/vault/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        basePath: './obsidian_vault',
        universityName: 'Meine Universität'
      })
    });
    if (!exportResponse.ok) throw new Error(`Vault-Export: HTTP ${exportResponse.status}`);
  } catch (e) {
    recordingBadge.textContent = 'NICHT IM VAULT GESICHERT';
    showToast(`Backend-Sicherung fehlgeschlagen: ${e.message}`, 'error');
  }
});

// ----------------------------------------------------------------------------
// Export & Clipboard Handlers
// ----------------------------------------------------------------------------
btnCopyMarkdown.addEventListener('click', async () => {
  const text = markdownPreview.textContent;
  if (!text || text.includes('Noch keine Vorlesung')) {
    showToast('Noch kein Markdown vorhanden. Bitte nimm zuerst eine Vorlesung auf.', 'info');
    return;
  }

  try {
    await navigator.clipboard.writeText(text);
    const orig = btnCopyMarkdown.textContent;
    btnCopyMarkdown.textContent = 'Kopiert!';
    showToast('Markdown in die Zwischenablage kopiert.', 'success');
    setTimeout(() => { btnCopyMarkdown.textContent = orig; }, 2000);
  } catch (e) {
    showToast('Kopieren fehlgeschlagen: ' + e.message, 'error');
  }
});

btnDownloadMarkdown.addEventListener('click', () => {
  const text = markdownPreview.textContent;
  if (!text || text.includes('Noch keine Vorlesung')) {
    showToast('Noch kein Markdown vorhanden. Bitte nimm zuerst eine Vorlesung auf.', 'info');
    return;
  }

  const title = lectureTitleInput ? lectureTitleInput.value.replace(/[^a-zA-Z0-9_-]/g, '_') : 'Vorlesung';
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${title}_${new Date().toISOString().split('T')[0]}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('Markdown-Datei (.md) wird heruntergeladen.', 'success');
});

if (btnDownloadAudio) {
  btnDownloadAudio.addEventListener('click', () => {
    if (recordedChunks.length === 0) {
      showToast('Keine Audiodaten im Speicher vorhanden.', 'warning');
      return;
    }

    const title = lectureTitleInput ? lectureTitleInput.value.replace(/[^a-zA-Z0-9_-]/g, '_') : 'Vorlesung';
    const mime = recordedChunks[0]?.type || 'audio/webm';
    const blob = new Blob(recordedChunks, { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title}_Audio_${new Date().toISOString().split('T')[0]}.webm`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Audioaufnahme (.webm) wird heruntergeladen.', 'success');
  });
}

btnExportObsidian.addEventListener('click', async () => {
  try {
    const res = await apiFetch('/api/vault/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ basePath: './obsidian_vault' })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    showToast(`Erfolgreich in den Obsidian Vault exportiert (${data.exportedFileCount ?? 'Dateien'} gesichert).`, 'success');
  } catch (e) {
    showToast(`Export in den Obsidian Vault fehlgeschlagen: ${e.message}`, 'error');
  }
});

// Show only courses that actually exist; the title remains editable.
async function loadRecordCourses() {
  const container = document.getElementById('record-course-selector');
  if (!container) return;
  try {
    const res = await apiFetch('/api/courses');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const courses = await res.json();
    if (!courses.some((course) => course.id === selectedRecordingCourseId)) selectedRecordingCourseId = null;
    container.replaceChildren();
    courses.forEach((course) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'course-quick-pill';
      button.style.cssText = 'font-size:.75rem;padding:.2rem .55rem;border-radius:4px;cursor:pointer';
      button.textContent = course.name;
      if (course.id === selectedRecordingCourseId) button.classList.add('active-pill');
      button.addEventListener('click', () => {
        selectedRecordingCourseId = course.id;
        lectureTitleInput.value = course.name;
        container.querySelectorAll('button').forEach((pill) => pill.classList.remove('active-pill'));
        button.classList.add('active-pill');
        updateMarkdownPreview();
      });
      container.appendChild(button);
    });
  } catch (error) {
    container.textContent = 'Kurse derzeit nicht verfügbar.';
  }
}

if (lectureTitleInput) {
  lectureTitleInput.addEventListener('input', () => {
    selectedRecordingCourseId = null;
    document.querySelectorAll('#record-course-selector button').forEach((pill) => pill.classList.remove('active-pill'));
    updateMarkdownPreview();
  });
}

// Shortcut from Live-Aufnahme to Material & Übungen
const btnGotoImportFromRecord = document.getElementById('btn-goto-import-from-record');
if (btnGotoImportFromRecord) {
  btnGotoImportFromRecord.addEventListener('click', () => {
    switchToTab('import');
    setImportMode('docs');
  });
}

// ----------------------------------------------------------------------------
// Sidebar Tab Switching
// ----------------------------------------------------------------------------
let activeTab = 'record';
let tabGeneration = 0;
async function switchToTab(tab, options = {}) {
  const generation = ++tabGeneration;
  if (activeTab === 'import' && tab !== 'import') stopJobPolling();
  if (activeTab === 'learning' && tab !== 'learning') {
    ++learningGeneration;
    learningAbort?.abort();
  }
  activeTab = tab;
  document.querySelectorAll('.nav-item, .mobile-tab-btn[data-tab]').forEach((n) => {
    n.classList.remove('active');
    n.removeAttribute('aria-current');
  });
  document.querySelectorAll(`.nav-item[data-tab="${tab}"], .mobile-tab-btn[data-tab="${tab}"]`).forEach((targetNav) => {
    targetNav.classList.add('active');
    targetNav.setAttribute('aria-current', 'page');
  });

  document.querySelectorAll('.content-body').forEach((pane) => (pane.style.display = 'none'));
  const activePane = document.getElementById(`tab-${tab}`);
  if (activePane) activePane.style.display = 'block';
  document.getElementById('mic-select').hidden = tab !== 'record';

  const pageTitle = document.getElementById('page-title');
  if (pageTitle) {
    pageTitle.textContent = ({
      record:'Aufnahme', vault:'Bibliothek', learning:'Lernen', 'ai-settings':'KI-Setup',
      import:'Material', courses:'Meine Fächer', ghostwriter:'Probeklausur', synergy:'Verbindungen',
      timer:'Fokus-Timer', science:'Wissenschaft'
    })[tab] || 'Stundenplan';
    pageTitle.focus();
  }

  if (tab === 'schedule') planner?.show();
  if (tab === 'vault') loadVaultNotes();
  if (tab === 'record') loadRecordCourses();
  if (tab === 'learning') {
    await loadPracticeCourseSelector();
    if (!options.preserveInterleavedSession && generation === tabGeneration && selectedLearningCourse) {
      loadLearningSession();
    }
  }
  if (tab === 'ai-settings') loadAiSettings();
  if (tab === 'import') loadImportScreen();
  if (tab === 'courses') loadCoursesList();
  if (tab === 'ghostwriter' && !ghostwriterTimerInterval) loadGhostwriterScreen();
  if (tab === 'synergy') loadSynergyRadarScreen();
  if (tab === 'timer') focusTimer?.syncContext();

  // First-visit guided overlays (per profile scope)
  maybeShowTabIntro(tab);
}

document.querySelectorAll('.nav-item[data-tab], .mobile-tab-btn[data-tab]').forEach((nav) => {
  nav.addEventListener('click', () => {
    const tab = nav.getAttribute('data-tab');
    if (tab) switchToTab(tab);
  });
});

// ----------------------------------------------------------------------------
// Vault Notes Loader
// ----------------------------------------------------------------------------
// Dedicated Course Library (Obsidian Vault Viewer)
// ----------------------------------------------------------------------------
// Dedicated Course Library (Obsidian Vault Viewer) & Knowledge Graph Engine
// ----------------------------------------------------------------------------
let allVaultNotes = [];
let currentVaultFilter = 'ALL';
let currentSearchQuery = '';
let activeSelectedNote = null;
let currentVaultMode = 'notes'; // 'notes' | 'modules' | 'graph'
let activeModuleLectureIndex = {}; // { [courseName]: number }
let currentModuleFilter = 'ALL';
let currentModuleSearchQuery = '';
let activeReaderModalCourse = null;
let activeReaderModalIndex = 0;

// Knowledge Graph State
let knowledgeGraphData = null;
let graphSimulationNodes = [];
let graphSimulationEdges = [];
let selectedGraphNode = null;
let hoveredGraphNode = null;
let graphFilterCourse = 'ALL';
let graphCrossSubjectOnly = false;
let graphAnimFrameId = null;
let graphCanvasScale = 1.0;
let graphCanvasPanX = 0;
let graphCanvasPanY = 0;
let isDraggingGraphNode = null;
let isPanningGraph = false;
let graphDragStart = { x: 0, y: 0 };

let vaultCourses = [];
async function loadVaultNotes() {
  const listEl = document.getElementById('vault-notes-list');
  const pathLabel = document.getElementById('vault-path-label');
  const syncStatus = document.getElementById('vault-sync-status');
  if (!listEl) return;

  try {
    const res = await apiFetch('/api/vault/notes');
    const data = await res.json();
    allVaultNotes = data.notes || [];
    vaultCourses = await (await apiFetch('/api/courses')).json();
    for (const attr of ['graphCourse','modCourse']) {
      const first = document.querySelector(attr === 'graphCourse' ? '[data-graph-course]' : '[data-mod-course]');
      if (!first) continue;
      const group = first.parentElement;
      group.querySelectorAll('[data-dynamic-course]').forEach(btn=>btn.remove());
      for (const c of vaultCourses) {
        const btn = first.cloneNode(false);
        btn.textContent = c.name;
        btn.dataset.dynamicCourse = 'true';
        btn.dataset[attr] = attr === 'graphCourse' ? c.id : c.name;
        btn.classList.remove('active');
        btn.onclick = () => {
          group.querySelectorAll('button').forEach(el=>el.classList.toggle('active',el===btn));
          if (attr === 'graphCourse') graphFilterCourse = c.id;
          else {currentModuleFilter=c.name; renderVaultModulesView();}
        };
        group.append(btn);
      }
    }

    if (pathLabel && data.vaultPath) {
      pathLabel.textContent = data.vaultPath;
    }
    if (syncStatus) {
      syncStatus.textContent = data.isGoogleDrive ? 'Google Drive Cloud Library' : 'Lokale Bibliothek (Obsidian Vault)';
      syncStatus.style.background = data.isGoogleDrive ? 'rgba(56, 189, 248, 0.15)' : 'rgba(148, 163, 184, 0.15)';
      syncStatus.style.color = data.isGoogleDrive ? '#38bdf8' : '#94a3b8';
    }

    // Update Counts
    const spoCount = allVaultNotes.filter((n) => n.category === 'Prüfungsordnung & SPO').length;
    const conceptsCount = allVaultNotes.filter((n) => n.category === 'Kernkonzept').length;
    const lecsCount = allVaultNotes.filter((n) => n.category === 'Vorlesung').length;
    const examsCount = allVaultNotes.filter((n) => n.category === 'Klausurvorbereitung').length;
    const overviewsCount = allVaultNotes.filter((n) => n.category === 'Kursübersicht' || n.category === 'Bibliothek-Index').length;

    const countAllEl = document.getElementById('count-all');
    const countSpoEl = document.getElementById('count-spo');
    const countConceptsEl = document.getElementById('count-concepts');
    const countLecsEl = document.getElementById('count-lecs');
    const countExamsEl = document.getElementById('count-exams');
    const countOverviewsEl = document.getElementById('count-overviews');

    if (countAllEl) countAllEl.textContent = allVaultNotes.length;
    if (countSpoEl) countSpoEl.textContent = spoCount;
    if (countConceptsEl) countConceptsEl.textContent = conceptsCount;
    if (countLecsEl) countLecsEl.textContent = lecsCount;
    if (countExamsEl) countExamsEl.textContent = examsCount;
    if (countOverviewsEl) countOverviewsEl.textContent = overviewsCount;

    // Attach Search, Filters & Mode Switch
    setupVaultControls();

    renderVaultNotesList();
    if (currentVaultMode === 'modules') {
      renderVaultModulesView();
    } else if (currentVaultMode === 'graph') {
      initOrUpdateKnowledgeGraph();
    }
  } catch (err) {
    if (listEl) listEl.innerHTML = '<div style="color: #ef4444; font-size: 0.85rem;">Fehler beim Laden der Kurs-Bibliothek.</div>';
  }
}

function setupVaultControls() {
  const searchInput = document.getElementById('vault-search-input');
  if (searchInput && !searchInput.dataset.bound) {
    searchInput.dataset.bound = 'true';
    searchInput.addEventListener('input', (e) => {
      currentSearchQuery = e.target.value.toLowerCase().trim();
      renderVaultNotesList();
    });
  }

  // Category Filter Pills
  const filterBtns = document.querySelectorAll('#vault-category-filters button');
  filterBtns.forEach((btn) => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = 'true';
    btn.addEventListener('click', () => {
      filterBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      currentVaultFilter = btn.dataset.vaultFilter || 'ALL';
      renderVaultNotesList();
    });
  });

  // Mode Switcher: Notizen vs. Modul-Karten vs. Wissensgraph
  const btnModeNotes = document.getElementById('btn-vault-mode-notes');
  const btnModeModules = document.getElementById('btn-vault-mode-modules');
  const btnModeGraph = document.getElementById('btn-vault-mode-graph');
  const containerNotes = document.getElementById('vault-notes-container');
  const containerModules = document.getElementById('vault-modules-container');
  const containerGraph = document.getElementById('vault-graph-container');

  if (btnModeNotes && !btnModeNotes.dataset.bound) {
    btnModeNotes.dataset.bound = 'true';
    btnModeNotes.addEventListener('click', () => {
      currentVaultMode = 'notes';
      btnModeNotes.classList.add('active');
      if (btnModeModules) btnModeModules.classList.remove('active');
      if (btnModeGraph) btnModeGraph.classList.remove('active');
      if (containerNotes) containerNotes.style.display = 'flex';
      if (containerModules) containerModules.style.display = 'none';
      if (containerGraph) containerGraph.style.display = 'none';
    });
  }

  if (btnModeModules && !btnModeModules.dataset.bound) {
    btnModeModules.dataset.bound = 'true';
    btnModeModules.addEventListener('click', () => {
      currentVaultMode = 'modules';
      btnModeModules.classList.add('active');
      if (btnModeNotes) btnModeNotes.classList.remove('active');
      if (btnModeGraph) btnModeGraph.classList.remove('active');
      if (containerNotes) containerNotes.style.display = 'none';
      if (containerModules) containerModules.style.display = 'flex';
      if (containerGraph) containerGraph.style.display = 'none';
      renderVaultModulesView();
    });
  }

  if (btnModeGraph && !btnModeGraph.dataset.bound) {
    btnModeGraph.dataset.bound = 'true';
    btnModeGraph.addEventListener('click', () => {
      currentVaultMode = 'graph';
      btnModeGraph.classList.add('active');
      if (btnModeNotes) btnModeNotes.classList.remove('active');
      if (btnModeModules) btnModeModules.classList.remove('active');
      if (containerNotes) containerNotes.style.display = 'none';
      if (containerModules) containerModules.style.display = 'none';
      if (containerGraph) containerGraph.style.display = 'flex';
      initOrUpdateKnowledgeGraph();
    });
  }

  // Module Filter Chips
  const modFilterBtns = document.querySelectorAll('#vault-modules-course-filters button');
  modFilterBtns.forEach((btn) => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = 'true';
    btn.addEventListener('click', () => {
      modFilterBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      currentModuleFilter = btn.dataset.modCourse || 'ALL';
      renderVaultModulesView();
    });
  });

  // Module Search Input
  const modSearchInput = document.getElementById('vault-modules-search');
  if (modSearchInput && !modSearchInput.dataset.bound) {
    modSearchInput.dataset.bound = 'true';
    modSearchInput.addEventListener('input', (e) => {
      currentModuleSearchQuery = e.target.value.toLowerCase().trim();
      renderVaultModulesView();
    });
  }

  // Setup Reader Modal Controls
  setupLectureReaderModalControls();

  // Force Re-sync Button
  const btnResync = document.getElementById('btn-vault-resync');
  if (btnResync && !btnResync.dataset.bound) {
    btnResync.dataset.bound = 'true';
    btnResync.addEventListener('click', async () => {
      btnResync.disabled = true;
      btnResync.textContent = 'Syncing...';
      try {
        const res = await apiFetch('/api/vault/sync', { method: 'POST' });
        if (res.ok) {
          showToast('Markdown-Vault und Wikilinks neu synchronisiert!', 'success');
          await loadVaultNotes();
          if (currentVaultMode === 'graph') {
            await initOrUpdateKnowledgeGraph();
          } else if (currentVaultMode === 'modules') {
            renderVaultModulesView();
          }
        }
      } catch (e) {
        showToast('Sync fehlgeschlagen: ' + e.message, 'error');
      } finally {
        btnResync.disabled = false;
        btnResync.textContent = '↻ Sync';
      }
    });
  }

  // Copy Note Button
  const copyBtn = document.getElementById('btn-copy-vault-note');
  if (copyBtn && !copyBtn.dataset.bound) {
    copyBtn.dataset.bound = 'true';
    copyBtn.addEventListener('click', async () => {
      if (!activeSelectedNote) {
        showToast('Keine Notiz zum Kopieren ausgewählt.', 'info');
        return;
      }
      try {
        await navigator.clipboard.writeText(activeSelectedNote.content);
        showToast(`Notiz „${activeSelectedNote.title}“ in die Zwischenablage kopiert.`, 'success');
      } catch (err) {
        showToast('Kopieren fehlgeschlagen: ' + err.message, 'error');
      }
    });
  }

  // Obsidian Deep Link Button
  const obsidianBtn = document.getElementById('btn-export-obsidian');
  if (obsidianBtn && !obsidianBtn.dataset.bound) {
    obsidianBtn.dataset.bound = 'true';
    obsidianBtn.addEventListener('click', () => {
      if (!activeSelectedNote) {
        showToast('Keine Notiz ausgewählt.', 'info');
        return;
      }
      const vaultName = 'University Library';
      const encodedFile = encodeURIComponent(activeSelectedNote.path);
      const uri = `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodedFile}`;
      window.open(uri, '_blank');
      showToast('Öffne Notiz in deiner Obsidian-App…', 'info');
    });
  }
}

function renderVaultNotesList() {
  const listEl = document.getElementById('vault-notes-list');
  if (!listEl) return;

  const filtered = allVaultNotes.filter((note) => {
    if (currentVaultFilter === 'SPO' && note.category !== 'Prüfungsordnung & SPO') return false;
    if (currentVaultFilter === 'KONZEPT' && note.category !== 'Kernkonzept') return false;
    if (currentVaultFilter === 'VORLESUNG' && note.category !== 'Vorlesung') return false;
    if (currentVaultFilter === 'KLAUSUR' && note.category !== 'Klausurvorbereitung') return false;
    if (currentVaultFilter === 'UEBERSICHT' && note.category !== 'Kursübersicht' && note.category !== 'Bibliothek-Index') return false;

    if (currentSearchQuery) {
      const matchTitle = note.title.toLowerCase().includes(currentSearchQuery);
      const matchPath = note.path.toLowerCase().includes(currentSearchQuery);
      const matchContent = note.content.toLowerCase().includes(currentSearchQuery);
      return matchTitle || matchPath || matchContent;
    }
    return true;
  });

  listEl.innerHTML = '';
  if (filtered.length === 0) {
    listEl.innerHTML = '<div style="color: var(--text-muted); font-size: 0.85rem; padding: 0.75rem;">Keine passenden Kursunterlagen gefunden.</div>';
    return;
  }

  filtered.forEach((note, idx) => {
    const card = document.createElement('div');
    const isSelected = activeSelectedNote ? activeSelectedNote.path === note.path : idx === 0;
    card.className = 'vault-note-item' + (isSelected ? ' active' : '');
    if (isSelected) activeSelectedNote = note;

    const noteAccent = getCourseAccent(note.courseName || note.category || note.title);
    let badgeColor = noteAccent.text;
    let badgeBg = noteAccent.subtle;
    if (note.category === 'Bibliothek-Index') { badgeColor = '#3730a3'; badgeBg = 'rgba(79, 70, 229, 0.10)'; }
    else if (note.category === 'Prüfungsordnung & SPO') { badgeColor = '#b30012'; badgeBg = 'rgba(215, 0, 21, 0.10)'; }
    else if (note.category === 'Kursübersicht') { badgeColor = '#0056b3'; badgeBg = 'rgba(0, 113, 227, 0.10)'; }
    else if (note.category === 'Klausurvorbereitung') { badgeColor = '#8a3e00'; badgeBg = 'rgba(255, 149, 0, 0.14)'; }
    else if (note.category === 'Vorlesung') { badgeColor = '#146630'; badgeBg = 'rgba(27, 135, 63, 0.11)'; }
    else if (note.category === 'Kernkonzept') { badgeColor = '#3730a3'; badgeBg = 'rgba(79, 70, 229, 0.10)'; }

    const subLabel = note.courseName
      ? `<span class="vault-course-dot" style="--course-accent:${noteAccent.color};"></span>${escapeHtml(note.courseName)}`
      : escapeHtml(note.path);

    card.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.45rem;">
        <strong style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0;">${escapeHtml(note.title)}</strong>
        <span style="font-size: 0.68rem; padding: 0.12rem 0.45rem; border-radius: 6px; background: ${badgeBg}; color: ${badgeColor}; font-weight: 600; white-space: nowrap; flex-shrink: 0;">${escapeHtml(note.category)}</span>
      </div>
      <div style="font-size: 0.74rem; color: var(--text-muted); margin-top: 0.25rem; display: flex; align-items: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${subLabel}</div>
    `;

    card.addEventListener('click', () => {
      activeSelectedNote = note;
      renderVaultNotesList();
      displayNoteInViewer(note);
    });

    listEl.appendChild(card);
  });

  if (activeSelectedNote && filtered.some((n) => n.path === activeSelectedNote.path)) {
    displayNoteInViewer(activeSelectedNote);
  } else if (filtered.length > 0) {
    activeSelectedNote = filtered[0];
    displayNoteInViewer(filtered[0]);
  } else {
    activeSelectedNote = null;
    displayNoteInViewer({
      title: 'Keine Notizen gefunden',
      path: '',
      content: 'Für diesen Filter oder Suchbegriff wurden keine Notizen in der Kurs-Bibliothek gefunden.'
    });
  }
}

/**
 * Parses markdown note content into clean HTML with clickable [[Wikilinks]]
 */
function renderMarkdownNoteToHtml(content) {
  if (!content) return '<p style="color: var(--text-secondary);">Leere Notiz.</p>';

  // 1. Strip YAML Frontmatter for clean display
  let body = content;
  if (body.startsWith('---')) {
    const endFm = body.indexOf('---', 3);
    if (endFm !== -1) {
      body = body.slice(endFm + 3).trim();
    }
  }

  const lines = body.split('\n');
  const out = [];
  let inList = false;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    // Math block $$ ... $$
    if (line.trim().startsWith('$$') && line.trim().endsWith('$$') && line.trim().length > 4) {
      if (inList) { out.push('</ul>'); inList = false; }
      const math = line.trim().slice(2, -2).trim();
      out.push(`<div class="math-display">$$ ${escapeHtml(math)} $$</div>`);
      continue;
    }

    // Callouts: > [!NOTE], > [!IMPORTANT], > [!TIP]
    if (line.trim().startsWith('> [!NOTE]')) {
      if (inList) { out.push('</ul>'); inList = false; }
      const text = line.replace(/^>\s*\[!NOTE\]\s*/, '');
      out.push(`<div class="note-callout note-callout-note"><strong>Hinweis:</strong> ${formatInlineMarkdown(text)}`);
      // Collect continuation lines
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith('>')) {
        i++;
        out.push(`<br>${formatInlineMarkdown(lines[i].replace(/^>\s*/, ''))}`);
      }
      out.push('</div>');
      continue;
    }
    if (line.trim().startsWith('> [!IMPORTANT]')) {
      if (inList) { out.push('</ul>'); inList = false; }
      const text = line.replace(/^>\s*\[!IMPORTANT\]\s*/, '');
      out.push(`<div class="note-callout note-callout-important"><strong>Wichtig:</strong> ${formatInlineMarkdown(text)}`);
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith('>')) {
        i++;
        out.push(`<br>${formatInlineMarkdown(lines[i].replace(/^>\s*/, ''))}`);
      }
      out.push('</div>');
      continue;
    }
    if (line.trim().startsWith('> [!TIP]')) {
      if (inList) { out.push('</ul>'); inList = false; }
      const text = line.replace(/^>\s*\[!TIP\]\s*/, '');
      out.push(`<div class="note-callout note-callout-tip"><strong>Klausur-Tipp:</strong> ${formatInlineMarkdown(text)}`);
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith('>')) {
        i++;
        out.push(`<br>${formatInlineMarkdown(lines[i].replace(/^>\s*/, ''))}`);
      }
      out.push('</div>');
      continue;
    }

    // Standard blockquote
    if (line.trim().startsWith('>')) {
      if (inList) { out.push('</ul>'); inList = false; }
      out.push(`<blockquote>${formatInlineMarkdown(line.replace(/^>\s*/, ''))}</blockquote>`);
      continue;
    }

    // Horizontal Rule
    if (/^---|^___|^\*\*\*/.test(line.trim())) {
      if (inList) { out.push('</ul>'); inList = false; }
      out.push('<hr>');
      continue;
    }

    // Headers
    if (line.startsWith('# ')) {
      if (inList) { out.push('</ul>'); inList = false; }
      out.push(`<h1>${formatInlineMarkdown(line.slice(2))}</h1>`);
      continue;
    }
    if (line.startsWith('## ')) {
      if (inList) { out.push('</ul>'); inList = false; }
      out.push(`<h2>${formatInlineMarkdown(line.slice(3))}</h2>`);
      continue;
    }
    if (line.startsWith('### ')) {
      if (inList) { out.push('</ul>'); inList = false; }
      out.push(`<h3>${formatInlineMarkdown(line.slice(4))}</h3>`);
      continue;
    }

    // Lists (- or - [ ])
    if (line.trim().startsWith('- ') || line.trim().startsWith('* ')) {
      if (!inList) { out.push('<ul>'); inList = true; }
      const item = line.trim().replace(/^[-*]\s+/, '');
      out.push(`<li>${formatInlineMarkdown(item)}</li>`);
      continue;
    } else if (inList) {
      out.push('</ul>');
      inList = false;
    }

    // Empty line
    if (!line.trim()) {
      continue;
    }

    // Regular paragraph
    out.push(`<p>${formatInlineMarkdown(line)}</p>`);
  }

  if (inList) out.push('</ul>');
  return out.join('\n');
}

/**
 * Replaces bold, italics, code, and interactive [[Wikilinks]] inside a line
 */
function formatInlineMarkdown(text) {
  let s = escapeHtml(text);

  // [[Target|Alias]] or [[Target]]
  s = s.replace(/\[\[(.*?)(?:\|(.*?))?\]\]/g, (match, target, alias) => {
    const cleanTarget = target.trim();
    const label = (alias || cleanTarget).replace(/^(\.\.\/)+/, '').replace(/^([^\/]+\/)+/, '');
    return `<a class="wikilink-pill" data-wikilink="${escapeHtml(cleanTarget)}" title="Zu Notiz: ${escapeHtml(cleanTarget)}">🔗 ${escapeHtml(label)}</a>`;
  });

  // Bold: **text**
  s = s.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');

  // Italic: *text*
  s = s.replace(/(^|[^*])\*(.*?)\*(?=[^*]|$)/g, '$1<em>$2</em>');

  // Inline code: `code`
  s = s.replace(/`([^`]+)`/g, '<code style="font-family: \'JetBrains Mono\', monospace; background: rgba(255,255,255,0.06); padding: 0.1rem 0.35rem; border-radius: 4px; color: #64D2FF;">$1</code>');

  return s;
}

/**
 * Displays a note and fetches its bidirectional Zettelkasten backlinks
 */
async function displayNoteInViewer(note) {
  const viewerPre = document.getElementById('vault-note-viewer');
  const renderedEl = document.getElementById('vault-rendered-viewer');
  const titleEl = document.getElementById('vault-viewer-title');
  const pathEl = document.getElementById('vault-viewer-path');
  const inspectorEl = document.getElementById('vault-zettelkasten-inspector');

  if (titleEl) titleEl.textContent = note.title;
  if (pathEl) pathEl.textContent = note.path;
  if (viewerPre) viewerPre.textContent = note.content;

  if (renderedEl) {
    renderedEl.innerHTML = renderMarkdownNoteToHtml(note.content);

    // Bind click events on all [[Wikilinks]] rendered inside note
    renderedEl.querySelectorAll('.wikilink-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        const link = pill.dataset.wikilink;
        if (link) jumpToWikilink(link);
      });
    });
  }

  // Load and display Zettelkasten Inspector (Backlinks, Outlinks, Cross-Subject Bridges)
  if (inspectorEl && note.path) {
    inspectorEl.style.display = 'flex';
    inspectorEl.innerHTML = '<div style="color: var(--text-secondary); font-size: 0.78rem;">Lade Zettelkasten-Verknüpfungen…</div>';

    try {
      const res = await apiFetch(`/api/vault/backlinks?path=${encodeURIComponent(note.path)}`);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();

      let html = `
        <div class="zettelkasten-header">
          <div style="font-weight: 600; font-size: 0.85rem; color: #fff; display: flex; align-items: center; gap: 6px;">
            <span>🧠 Zettelkasten-Inspektor</span>
          </div>
          <span style="font-size: 0.72rem; color: var(--text-secondary); font-family: 'JetBrains Mono', monospace;">
            ${(data.backlinks || []).length} Backlinks · ${(data.outlinks || []).length} Outlinks
          </span>
        </div>
      `;

      // 1. Cross-Subject Bridges
      if (data.crossSubjectBridges && data.crossSubjectBridges.length > 0) {
        html += `
          <div>
            <div class="zettelkasten-section-title" style="color: var(--accent-green);">
              ⚡ Fachübergreifende Brücken (${data.crossSubjectBridges.length})
            </div>
            <div style="display: flex; flex-direction: column; gap: 0.5rem;">
        `;
        data.crossSubjectBridges.forEach((b) => {
          html += `
            <div class="cross-subject-bridge-card">
              <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.75rem;">
                <div>
                  <span style="color: ${b.sourceColor}; font-weight: 600;">${escapeHtml(b.sourceCourseName)}</span>
                  <span style="color: var(--text-muted); margin: 0 4px;">↔</span>
                  <span style="color: ${b.targetColor}; font-weight: 600;">${escapeHtml(b.targetCourseName)}</span>
                </div>
                <span style="font-size: 0.7rem; color: var(--accent-green); font-weight: 600;">${escapeHtml(b.label)}</span>
              </div>
              <div style="font-size: 0.78rem; color: var(--text-secondary); line-height: 1.45;">
                ${escapeHtml(b.explanation)}
              </div>
            </div>
          `;
        });
        html += '</div></div>';
      }

      // 2. Backlinks (Notes referencing this note)
      if (data.backlinks && data.backlinks.length > 0) {
        html += `
          <div>
            <div class="zettelkasten-section-title">
              ↩️ Erwähnt in (${data.backlinks.length} Backlinks)
            </div>
            <div class="zettelkasten-pills-row">
        `;
        data.backlinks.forEach((bl) => {
          html += `
            <a class="wikilink-pill" data-wikilink="${escapeHtml(bl.path)}" title="${escapeHtml(bl.snippet || bl.path)}">
              ↩ ${escapeHtml(bl.title)}
            </a>
          `;
        });
        html += '</div></div>';
      }

      // 3. Outlinks (Notes referenced by this note)
      if (data.outlinks && data.outlinks.length > 0) {
        html += `
          <div>
            <div class="zettelkasten-section-title">
              🔗 Ausgehende Links (${data.outlinks.length})
            </div>
            <div class="zettelkasten-pills-row">
        `;
        data.outlinks.forEach((ol) => {
          html += `
            <a class="wikilink-pill" data-wikilink="${escapeHtml(ol.path)}">
              → ${escapeHtml(ol.title)}
            </a>
          `;
        });
        html += '</div></div>';
      }

      inspectorEl.innerHTML = html;

      // Attach jump listener to all inspector pills
      inspectorEl.querySelectorAll('.wikilink-pill').forEach((pill) => {
        pill.addEventListener('click', () => {
          const target = pill.dataset.wikilink;
          if (target) jumpToWikilink(target);
        });
      });
    } catch (e) {
      inspectorEl.innerHTML = `<div style="font-size: 0.74rem; color: var(--text-secondary);">Zettelkasten-Index bereit.</div>`;
    }
  }
}

/**
 * Navigates to a note by target path or title
 */
function jumpToWikilink(target) {
  const normTarget = target.replace(/\\/g, '/');
  const targetTitle = normTarget.split('/').pop().replace(/\.md$/, '');

  const found = allVaultNotes.find((n) => {
    const normPath = n.path.replace(/\\/g, '/');
    if (normPath === normTarget || normPath.endsWith(normTarget) || normPath.endsWith(normTarget + '.md')) return true;
    if (n.title.toLowerCase() === targetTitle.toLowerCase()) return true;
    return false;
  });

  if (found) {
    activeSelectedNote = found;
    renderVaultNotesList();
    displayNoteInViewer(found);
    showToast(`Navigiert zu „${found.title}“`, 'info');
  } else {
    showToast(`Zielnotiz „${targetTitle}“ noch nicht erfasst.`, 'info');
  }
}

// ----------------------------------------------------------------------------
// MODULE CARDS & LECTURE STEPPER VIEW (Noten- & Vorlesungsansicht)
// ----------------------------------------------------------------------------

/**
 * Parses frontmatter and markdown structure of a lecture note into a rich object
 */
function parseLectureNote(note) {
  // Title can be extracted from H1: # Vorlesung 1: Einführung & Empirische Forschungsmethoden (2026-10-06)
  const h1Match = note.content.match(/^#\s+(Vorlesung\s+(\d+):\s*([^\n\r]+?))(?:\s*\(([\d-]+)\))?$/m);
  let lectureNumber = 1;
  let fullTitle = note.title;
  let shortTitle = note.title;
  let date = '';

  if (h1Match) {
    lectureNumber = parseInt(h1Match[2], 10) || 1;
    fullTitle = h1Match[1].trim();
    shortTitle = h1Match[3].trim();
    date = h1Match[4] || '';
  } else {
    const numMatch = note.content.match(/Vorlesung\s+(\d+)/i);
    if (numMatch && numMatch[1]) {
      lectureNumber = parseInt(numMatch[1], 10) || 1;
    }
  }

  // Extract date from YAML frontmatter if available
  const dateMatch = note.content.match(/^date:\s*["']?([\d-]+)["']?/m);
  if (dateMatch) {
    date = dateMatch[1];
  }

  // Extract professor
  const profMatch = note.content.match(/^professor:\s*["']?([^"'\n]+)["']?/m);
  const professor = profMatch ? profMatch[1].trim() : '';

  // Extract signals / exam hints
  const signals = [];
  const hintMatches = [...note.content.matchAll(/>\s*\[!(TIP|WARNING|IMPORTANT|CAUTION)\]\s*\*\*([^*]+)\*\*(.*?)(?=\n>|\n\n|\n##|$)/gs)];
  for (const m of hintMatches) {
    const rawType = m[1];
    const rawTag = m[2].trim();
    const rawText = m[3].replace(/^>\s*/gm, '').trim();
    signals.push({
      type: rawType,
      tag: rawTag,
      text: rawText,
    });
  }

  // Extract concepts (wikilinks to Concepts or Konzepte)
  const conceptMatches = [...note.content.matchAll(/\[\[(?:\.\.\/)?(?:Concepts|Konzepte)\/([^|\]]+)(?:\|([^\]]+))?\]\]/g)];
  let concepts = conceptMatches.map((m) => (m[2] || m[1]).trim());
  if (concepts.length === 0) {
    const generalMatches = [...note.content.matchAll(/\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g)];
    concepts = generalMatches
      .map((m) => (m[2] || m[1]).trim())
      .filter((c) => !c.includes('overview') && !c.includes('..') && !c.includes('Semester'));
  }
  concepts = [...new Set(concepts)];

  // Extract summary excerpt
  let summary = '';
  const sumMatch = note.content.match(/###\s*Zusammenfassung\s*(?:&\s*Auszug)?\s*\n+([\s\S]*?)(?=\n\n\n|\n##|$)/i) ||
                    note.content.match(/##\s*📌\s*Zusammenfassung\s*\n+([\s\S]*?)(?=\n##|$)/i) ||
                    note.content.match(/##\s*📝\s*Mitschrift & Transkript\s*\n+([\s\S]*?)(?=\n##|$)/i);
  if (sumMatch) {
    summary = sumMatch[1]
      .replace(/###\s*[^\n]+/g, '')
      .replace(/\[\[.*?\|(.*?)\]\]/g, '$1')
      .replace(/\[\[(.*?)\]\]/g, '$1')
      .replace(/[*_#`>]/g, '')
      .trim();
    const lines = summary.split('\n').map((l) => l.trim()).filter(Boolean);
    summary = lines.slice(0, 3).join(' ');
    if (summary.length > 210) summary = summary.slice(0, 207) + '...';
  }

  return {
    ...note,
    lectureNumber,
    fullTitle,
    shortTitle,
    date,
    professor,
    signals,
    concepts: concepts.slice(0, 6),
    summary,
  };
}

/**
 * Returns parsed, chronologically sorted lectures for a given course
 */
function getParsedLecturesForCourse(courseName) {
  const rawNotes = allVaultNotes.filter((n) => n.category === 'Vorlesung' && n.courseName === courseName);
  const parsed = rawNotes.map(parseLectureNote);
  parsed.sort((a, b) => {
    if (a.date && b.date && a.date !== b.date) {
      return a.date.localeCompare(b.date);
    }
    return (a.lectureNumber || 0) - (b.lectureNumber || 0);
  });
  return parsed;
}

/**
 * Renders the Module Cards grid with clickable sequential lecture steppers
 */
function renderVaultModulesView() {
  const container = document.getElementById('vault-modules-cards-grid');
  if (!container) return;

  // Get all unique courses from lecture notes
  const lectureNotes = allVaultNotes.filter((n) => n.category === 'Vorlesung');
  const courseNames = [...new Set(lectureNotes.map((n) => n.courseName).filter(Boolean))];

  const allCoursesList = courseNames;
  // Filter courses by selected course filter chip
  const filteredCourses = allCoursesList.filter((cName) => {
    if (currentModuleFilter !== 'ALL' && cName !== currentModuleFilter) return false;
    return true;
  });

  if (filteredCourses.length === 0) {
    container.innerHTML = `<div style="grid-column: 1 / -1; padding: 2.5rem; text-align: center; color: var(--text-secondary); background: var(--bg-surface); border-radius: var(--radius-card); border: 1px solid var(--border);">Noch keine Vorlesungsnotizen vorhanden.</div>`;
    return;
  }

  let html = '';

  filteredCourses.forEach((cName) => {
    const lectures = getParsedLecturesForCourse(cName);
    const metadata = vaultCourses.find(c => c.name === cName);
    const preset = {code:metadata?.code || cName,color:'#151515',icon:'',professor:metadata?.professor || '',semester:metadata?.semester || ''};

    if (lectures.length === 0) return;

    // Filter by search query if set
    if (currentModuleSearchQuery) {
      const matchCourse = cName.toLowerCase().includes(currentModuleSearchQuery);
      const matchLectures = lectures.some((l) =>
        l.fullTitle.toLowerCase().includes(currentModuleSearchQuery) ||
        l.content.toLowerCase().includes(currentModuleSearchQuery)
      );
      if (!matchCourse && !matchLectures) return;
    }

    // Active lecture index for this course
    if (activeModuleLectureIndex[cName] === undefined || activeModuleLectureIndex[cName] >= lectures.length) {
      activeModuleLectureIndex[cName] = 0;
    }
    const currentIdx = activeModuleLectureIndex[cName];
    const currentLec = lectures[currentIdx] || lectures[0];

    // Build pills HTML
    const pillsHtml = lectures.map((lec, idx) => {
      const isActive = idx === currentIdx;
      return `
        <button type="button" 
          class="lecture-step-pill ${isActive ? 'active' : ''}" 
          data-module-action="select-step" 
          data-course="${escapeHtml(cName)}" 
          data-idx="${idx}"
          style="${isActive ? `background: ${preset.color}; color: #ffffff;` : ''}"
          title="${escapeHtml(lec.fullTitle)}">
          VL ${lec.lectureNumber || (idx + 1)}
        </button>
      `;
    }).join('');

    // Format Date
    let dateStr = currentLec.date;
    if (dateStr && dateStr.includes('-')) {
      const parts = dateStr.split('-');
      if (parts.length === 3) dateStr = `${parts[2]}.${parts[1]}.${parts[0]}`;
    }

    // Signals HTML
    let signalsHtml = '';
    if (currentLec.signals && currentLec.signals.length > 0) {
      signalsHtml = currentLec.signals.slice(0, 2).map((sig) => {
        const isAlert = sig.type === 'WARNING' || sig.type === 'CAUTION' || sig.tag.includes('MUST');
        return `
          <div class="lecture-signal-alert ${isAlert ? 'must-know' : 'hint'}">
            <span>${isAlert ? '⚠️' : '💡'}</span>
            <div>
              <strong>${escapeHtml(sig.tag)}:</strong> ${escapeHtml(sig.text || 'Prüfungsrelevanter Hinweis')}
            </div>
          </div>
        `;
      }).join('');
    }

    // Concepts HTML
    let conceptsHtml = '';
    if (currentLec.concepts && currentLec.concepts.length > 0) {
      conceptsHtml = `
        <div class="lecture-concepts-row">
          <span style="font-size: 0.72rem; color: var(--text-tertiary);">Konzepte:</span>
          ${currentLec.concepts.map((c) => `<span class="lecture-concept-pill">🔗 ${escapeHtml(c)}</span>`).join('')}
        </div>
      `;
    }

    html += `
      <div class="module-card-apple" data-course-card="${escapeHtml(cName)}">
        <div class="module-card-accent-bar" style="background: ${preset.color};"></div>
        
        <!-- Module Header -->
        <div class="module-card-top-bar">
          <div class="module-card-title-group">
            <div class="module-card-name">
              <span>${preset.icon}</span>
              <span>${escapeHtml(cName)}</span>
            </div>
            <div class="module-card-sub">
              ${escapeHtml(currentLec.professor || preset.professor)} · ${escapeHtml(preset.semester)}
            </div>
          </div>
          <div class="module-badge-row">
            <span class="signal-tag" style="background: ${preset.color}20; color: ${preset.color}; border-color: ${preset.color}40; font-weight: 600;">
              ${escapeHtml(preset.code)}
            </span>
            <span class="signal-tag" style="background: rgba(255, 255, 255, 0.05); color: var(--text-secondary);">
              ${lectures.length} Vorlesungen
            </span>
          </div>
        </div>

        <!-- Lecture Stepper Track (VL 1, VL 2, VL 3...) -->
        <div>
          <div style="font-size: 0.72rem; color: var(--text-secondary); margin-bottom: 0.35rem; display: flex; justify-content: space-between;">
            <span>Vorlesungs-Ablauf:</span>
            <span>Klicke auf eine Vorlesung</span>
          </div>
          <div class="lecture-stepper-track">
            ${pillsHtml}
          </div>
        </div>

        <!-- Active Lecture Display Box -->
        <div class="module-active-lecture-box">
          <div class="module-lecture-meta">
            <span class="signal-tag" style="background: rgba(255,255,255,0.08); color: var(--text-primary); font-weight: 600;">
              Vorlesung ${currentLec.lectureNumber || (currentIdx + 1)} von ${lectures.length}
            </span>
            ${dateStr ? `<span>📅 ${escapeHtml(dateStr)}</span>` : ''}
          </div>

          <h4 class="module-active-lecture-title">
            ${escapeHtml(currentLec.fullTitle || currentLec.title)}
          </h4>

          ${signalsHtml}

          <p style="font-size: 0.81rem; color: var(--text-secondary); line-height: 1.5; margin: 0; flex: 1;">
            ${escapeHtml(currentLec.summary || 'Klicke auf „Notiz lesen“, um die vollständige Vorlesung mit Formeln und Beispielen zu öffnen.')}
          </p>

          ${conceptsHtml}

          <!-- Stepper Buttons inside Card: Prev & Next -->
          <div class="module-lecture-stepper-nav">
            <button type="button" class="btn btn-secondary" 
              data-module-action="prev-lecture" 
              data-course="${escapeHtml(cName)}"
              style="font-size: 0.76rem; padding: 0.3rem 0.65rem;"
              ${currentIdx === 0 ? 'disabled style="opacity: 0.4; cursor: not-allowed;"' : ''}>
              ◀ Vorherige
            </button>
            <span style="font-size: 0.74rem; color: var(--text-secondary); font-weight: 600;">
              ${currentIdx + 1} / ${lectures.length}
            </span>
            <button type="button" class="btn btn-secondary" 
              data-module-action="next-lecture" 
              data-course="${escapeHtml(cName)}"
              style="font-size: 0.76rem; padding: 0.3rem 0.65rem;"
              ${currentIdx >= lectures.length - 1 ? 'disabled style="opacity: 0.4; cursor: not-allowed;"' : ''}>
              Nächste ▶
            </button>
          </div>
        </div>

        <!-- Card Footer Actions -->
        <div style="display: flex; gap: 0.45rem; align-items: center; justify-content: space-between; border-top: 1px solid var(--border-subtle); padding-top: 0.75rem;">
          <div style="display: flex; gap: 0.4rem;">
            <button type="button" class="btn btn-primary" 
              data-module-action="open-modal-reader" 
              data-course="${escapeHtml(cName)}" 
              data-idx="${currentIdx}"
              style="font-size: 0.78rem; padding: 0.4rem 0.85rem; font-weight: 600;">
              📖 Notiz lesen
            </button>
            <button type="button" class="btn btn-secondary" 
              data-module-action="jump-to-notes" 
              data-path="${escapeHtml(currentLec.path)}"
              style="font-size: 0.78rem; padding: 0.4rem 0.75rem;" title="In Obsidian / Notiz-Editor bearbeiten">
              📝 In Notizen
            </button>
          </div>
          <button type="button" class="btn btn-secondary" 
            data-module-action="practice-course" 
            data-course="${escapeHtml(cName)}"
            style="font-size: 0.78rem; padding: 0.4rem 0.75rem; color: var(--accent-blue);" title="Fragen zu diesem Fach üben">
            🎯 Üben
          </button>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;

  // Bind interactive events on all cards
  container.querySelectorAll('[data-module-action]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const action = el.dataset.moduleAction;
      const course = el.dataset.course;
      const idx = parseInt(el.dataset.idx, 10);
      const path = el.dataset.path;

      if (action === 'select-step') {
        activeModuleLectureIndex[course] = idx;
        renderVaultModulesView();
      } else if (action === 'prev-lecture') {
        if (activeModuleLectureIndex[course] > 0) {
          activeModuleLectureIndex[course]--;
          renderVaultModulesView();
        }
      } else if (action === 'next-lecture') {
        const lecs = getParsedLecturesForCourse(course);
        if (activeModuleLectureIndex[course] < lecs.length - 1) {
          activeModuleLectureIndex[course]++;
          renderVaultModulesView();
        }
      } else if (action === 'open-modal-reader') {
        openLectureReaderModal(course, idx);
      } else if (action === 'jump-to-notes') {
        document.getElementById('btn-vault-mode-notes')?.click();
        jumpToWikilink(path);
      } else if (action === 'practice-course') {
        switchToTab('learning');
        showToast(`Lernmodus für ${course} gestartet!`, 'info');
      }
    });
  });
}

/**
 * Opens fullscreen reader modal for a lecture with sequential navigation
 */
function openLectureReaderModal(courseName, lectureIdx) {
  const modal = document.getElementById('vault-lecture-reader-modal');
  if (!modal) return;

  const lectures = getParsedLecturesForCourse(courseName);
  if (!lectures || lectures.length === 0) return;

  const idx = Math.max(0, Math.min(lectureIdx, lectures.length - 1));
  activeReaderModalCourse = courseName;
  activeReaderModalIndex = idx;
  const currentNote = lectures[idx];

  const preset = {code:vaultCourses.find(c=>c.name === courseName)?.code || '',color:'#151515',icon:''};

  // Update Header
  const badgeEl = document.getElementById('reader-course-badge');
  const titleEl = document.getElementById('reader-lecture-title');
  const metaEl = document.getElementById('reader-lecture-meta');
  const stepIndicatorEl = document.getElementById('reader-step-indicator');
  const btnPrev = document.getElementById('btn-reader-prev');
  const btnNext = document.getElementById('btn-reader-next');
  const bodyEl = document.getElementById('reader-rendered-content');

  if (badgeEl) {
    badgeEl.textContent = `${preset.icon} ${courseName} · ${preset.code}`;
    badgeEl.style.background = `${preset.color}22`;
    badgeEl.style.color = preset.color;
  }

  if (titleEl) {
    titleEl.textContent = currentNote.fullTitle || currentNote.title;
  }

  if (metaEl) {
    let dateStr = currentNote.date;
    if (dateStr && dateStr.includes('-')) {
      const parts = dateStr.split('-');
      if (parts.length === 3) dateStr = `${parts[2]}.${parts[1]}.${parts[0]}`;
    }
    metaEl.textContent = `Vorlesung ${currentNote.lectureNumber || (idx + 1)} von ${lectures.length} · 📅 ${dateStr || 'Datum'} · 👨‍🏫 ${currentNote.professor || 'Dozent'}`;
  }

  if (stepIndicatorEl) {
    stepIndicatorEl.textContent = `${idx + 1} / ${lectures.length}`;
  }

  if (btnPrev) {
    btnPrev.disabled = idx === 0;
    btnPrev.style.opacity = idx === 0 ? '0.4' : '1';
    btnPrev.style.cursor = idx === 0 ? 'not-allowed' : 'pointer';
  }

  if (btnNext) {
    btnNext.disabled = idx >= lectures.length - 1;
    btnNext.style.opacity = idx >= lectures.length - 1 ? '0.4' : '1';
    btnNext.style.cursor = idx >= lectures.length - 1 ? 'not-allowed' : 'pointer';
  }

  if (bodyEl) {
    bodyEl.innerHTML = renderMarkdownNoteToHtml(currentNote.content);

    // Bind wikilinks inside reader modal
    bodyEl.querySelectorAll('.wikilink-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        const link = pill.dataset.wikilink;
        if (link) {
          closeLectureReaderModal();
          document.getElementById('btn-vault-mode-notes')?.click();
          jumpToWikilink(link);
        }
      });
    });
  }

  modal.style.display = 'flex';
}

function closeLectureReaderModal() {
  const modal = document.getElementById('vault-lecture-reader-modal');
  if (modal) modal.style.display = 'none';
}

function setupLectureReaderModalControls() {
  const modal = document.getElementById('vault-lecture-reader-modal');
  if (!modal || modal.dataset.bound) return;
  modal.dataset.bound = 'true';

  const btnPrev = document.getElementById('btn-reader-prev');
  const btnNext = document.getElementById('btn-reader-next');
  const btnClose = document.getElementById('btn-reader-close');
  const btnCloseBottom = document.getElementById('btn-reader-close-bottom');
  const btnCopy = document.getElementById('btn-reader-copy');
  const btnJumpNotes = document.getElementById('btn-reader-jump-notes');
  const btnPractice = document.getElementById('btn-reader-practice');

  btnClose?.addEventListener('click', closeLectureReaderModal);
  btnCloseBottom?.addEventListener('click', closeLectureReaderModal);

  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      closeLectureReaderModal();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.style.display !== 'none') {
      closeLectureReaderModal();
    }
  });

  btnPrev?.addEventListener('click', () => {
    if (!activeReaderModalCourse) return;
    if (activeReaderModalIndex > 0) {
      openLectureReaderModal(activeReaderModalCourse, activeReaderModalIndex - 1);
    }
  });

  btnNext?.addEventListener('click', () => {
    if (!activeReaderModalCourse) return;
    const lecs = getParsedLecturesForCourse(activeReaderModalCourse);
    if (activeReaderModalIndex < lecs.length - 1) {
      openLectureReaderModal(activeReaderModalCourse, activeReaderModalIndex + 1);
    }
  });

  btnCopy?.addEventListener('click', async () => {
    if (!activeReaderModalCourse) return;
    const lecs = getParsedLecturesForCourse(activeReaderModalCourse);
    const note = lecs[activeReaderModalIndex];
    if (note && note.content) {
      try {
        await navigator.clipboard.writeText(note.content);
        showToast('Vorlesungsnotiz in die Zwischenablage kopiert!', 'success');
      } catch (e) {
        showToast('Kopieren fehlgeschlagen: ' + e.message, 'error');
      }
    }
  });

  btnJumpNotes?.addEventListener('click', () => {
    if (!activeReaderModalCourse) return;
    const lecs = getParsedLecturesForCourse(activeReaderModalCourse);
    const note = lecs[activeReaderModalIndex];
    closeLectureReaderModal();
    if (note) {
      document.getElementById('btn-vault-mode-notes')?.click();
      jumpToWikilink(note.path);
    }
  });

  btnPractice?.addEventListener('click', () => {
    closeLectureReaderModal();
    switchToTab('learning');
    showToast(`Lernmodus für ${activeReaderModalCourse} gestartet!`, 'info');
  });
}

// ----------------------------------------------------------------------------
// INTERACTIVE KNOWLEDGE GRAPH (Canvas Force Simulation)
// ----------------------------------------------------------------------------
async function initOrUpdateKnowledgeGraph() {
  const canvas = document.getElementById('knowledge-graph-canvas');
  if (!canvas) return;

  try {
    const res = await apiFetch('/api/knowledge/graph');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    knowledgeGraphData = await res.json();

    // Update HUD Stats
    const m = knowledgeGraphData.metrics || {};
    const statNodes = document.getElementById('graph-stat-nodes');
    const statEdges = document.getElementById('graph-stat-edges');
    const statCross = document.getElementById('graph-stat-cross');
    const statDensity = document.getElementById('graph-stat-density');

    if (statNodes) statNodes.textContent = m.totalNodes ?? 0;
    if (statEdges) statEdges.textContent = m.totalEdges ?? 0;
    if (statCross) statCross.textContent = m.crossSubjectBridgesCount ?? 0;
    if (statDensity) statDensity.textContent = m.backlinkDensity ?? '0%';

    // Initialize Simulation Positions
    buildGraphSimulationState(canvas);

    // Setup Canvas Event Listeners
    setupGraphInteractions(canvas);

    // Start Animation Loop
    startGraphSimulation(canvas);
  } catch (err) {
    showToast('Fehler beim Laden des Wissensgraphen: ' + err.message, 'error');
  }
}

function buildGraphSimulationState(canvas) {
  if (!knowledgeGraphData) return;

  const width = canvas.clientWidth || 800;
  const height = canvas.clientHeight || 580;
  const cx = width / 2;
  const cy = height / 2;

  // Position Course Hubs in an elegant orbital polygon
  const courseNodes = knowledgeGraphData.nodes.filter((n) => n.type === 'course');
  const courseAngleStep = (Math.PI * 2) / Math.max(1, courseNodes.length);
  const orbitRadius = Math.min(width, height) * 0.35;

  const coursePosMap = new Map();
  courseNodes.forEach((c, idx) => {
    const angle = idx * courseAngleStep - Math.PI / 2;
    const x = cx + Math.cos(angle) * orbitRadius;
    const y = cy + Math.sin(angle) * orbitRadius;
    coursePosMap.set(c.id, { x, y, angle });
  });

  graphSimulationNodes = knowledgeGraphData.nodes.map((n, idx) => {
    let x, y, radius;
    if (n.type === 'course') {
      const pos = coursePosMap.get(n.id) || { x: cx, y: cy };
      x = pos.x;
      y = pos.y;
      radius = 24;
    } else {
      // Satellites cluster around their parent course hub
      const parentPos = coursePosMap.get(n.courseId) || { x: cx, y: cy };
      const satAngle = (idx * 1.3) % (Math.PI * 2);
      const satDist = 65 + (idx % 3) * 25;
      x = parentPos.x + Math.cos(satAngle) * satDist;
      y = parentPos.y + Math.sin(satAngle) * satDist;
      radius = 14;
    }

    return {
      ...n,
      x,
      y,
      vx: (Math.random() - 0.5) * 2,
      vy: (Math.random() - 0.5) * 2,
      radius,
      fixed: false,
    };
  });

  const nodeMap = new Map();
  graphSimulationNodes.forEach((n) => nodeMap.set(n.id, n));

  graphSimulationEdges = knowledgeGraphData.edges
    .map((e) => {
      const s = nodeMap.get(e.source);
      const t = nodeMap.get(e.target);
      if (!s || !t) return null;
      return {
        ...e,
        sourceNode: s,
        targetNode: t,
        targetLength: e.isCrossSubject ? 160 : 75,
      };
    })
    .filter(Boolean);
}

function setupGraphInteractions(canvas) {
  if (canvas.dataset.bound) return;
  canvas.dataset.bound = 'true';

  // Support Retina Displays
  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
  }
  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);

  function getCanvasCoords(e) {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const clientX = e.clientX - rect.left;
    const clientY = e.clientY - rect.top;
    return {
      x: (clientX * dpr - graphCanvasPanX) / graphCanvasScale,
      y: (clientY * dpr - graphCanvasPanY) / graphCanvasScale,
    };
  }

  function findNodeAt(coords) {
    for (let i = graphSimulationNodes.length - 1; i >= 0; i--) {
      const n = graphSimulationNodes[i];
      if (graphFilterCourse !== 'ALL' && n.courseId !== graphFilterCourse) continue;
      const dx = coords.x - n.x;
      const dy = coords.y - n.y;
      if (Math.hypot(dx, dy) <= n.radius + 6) return n;
    }
    return null;
  }

  canvas.addEventListener('mousemove', (e) => {
    const coords = getCanvasCoords(e);
    if (isDraggingGraphNode) {
      isDraggingGraphNode.x = coords.x;
      isDraggingGraphNode.y = coords.y;
      isDraggingGraphNode.vx = 0;
      isDraggingGraphNode.vy = 0;
      return;
    }
    if (isPanningGraph) {
      graphCanvasPanX += e.clientX - graphDragStart.x;
      graphCanvasPanY += e.clientY - graphDragStart.y;
      graphDragStart = { x: e.clientX, y: e.clientY };
      return;
    }

    const hit = findNodeAt(coords);
    if (hit !== hoveredGraphNode) {
      hoveredGraphNode = hit;
      canvas.style.cursor = hit ? 'pointer' : 'grab';
    }
  });

  canvas.addEventListener('mousedown', (e) => {
    const coords = getCanvasCoords(e);
    const hit = findNodeAt(coords);
    if (hit) {
      isDraggingGraphNode = hit;
      hit.fixed = true;
      selectGraphNode(hit);
    } else {
      isPanningGraph = true;
      graphDragStart = { x: e.clientX, y: e.clientY };
      canvas.style.cursor = 'grabbing';
    }
  });

  window.addEventListener('mouseup', () => {
    if (isDraggingGraphNode) {
      isDraggingGraphNode.fixed = false;
      isDraggingGraphNode = null;
    }
    isPanningGraph = false;
    canvas.style.cursor = hoveredGraphNode ? 'pointer' : 'grab';
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
    graphCanvasScale = Math.max(0.4, Math.min(2.5, graphCanvasScale * zoomFactor));
  }, { passive: false });

  // Zoom Controls
  document.getElementById('btn-graph-zoom-in')?.addEventListener('click', () => {
    graphCanvasScale = Math.min(2.5, graphCanvasScale * 1.2);
  });
  document.getElementById('btn-graph-zoom-out')?.addEventListener('click', () => {
    graphCanvasScale = Math.max(0.4, graphCanvasScale / 1.2);
  });
  document.getElementById('btn-graph-reset')?.addEventListener('click', () => {
    graphCanvasScale = 1.0;
    graphCanvasPanX = 0;
    graphCanvasPanY = 0;
  });

  // Course Filters
  const filterBtns = document.querySelectorAll('#graph-course-filters button');
  filterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      filterBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      graphFilterCourse = btn.dataset.graphCourse || 'ALL';
    });
  });

  // Toggle Cross-Subject Only
  const btnCrossToggle = document.getElementById('btn-toggle-cross-subject-only');
  btnCrossToggle?.addEventListener('click', () => {
    graphCrossSubjectOnly = !graphCrossSubjectOnly;
    btnCrossToggle.classList.toggle('active', graphCrossSubjectOnly);
    btnCrossToggle.style.background = graphCrossSubjectOnly ? 'rgba(48, 209, 88, 0.2)' : '';
    btnCrossToggle.style.borderColor = graphCrossSubjectOnly ? 'var(--accent-green)' : '';
  });

  // Side Drawer "In Notiz-Bibliothek öffnen"
  document.getElementById('btn-side-open-note')?.addEventListener('click', () => {
    if (selectedGraphNode && selectedGraphNode.notePath) {
      // Switch back to Notes mode
      document.getElementById('btn-vault-mode-notes')?.click();
      jumpToWikilink(selectedGraphNode.notePath);
    }
  });
}

function selectGraphNode(node) {
  selectedGraphNode = node;
  const emptyEl = document.getElementById('graph-side-empty');
  const contentEl = document.getElementById('graph-node-content');
  const badgeEl = document.getElementById('side-node-course-badge');
  const titleEl = document.getElementById('side-node-title');
  const relevanceEl = document.getElementById('side-node-relevance');
  const summaryEl = document.getElementById('side-node-summary');
  const crossContainer = document.getElementById('side-node-cross-container');
  const crossContent = document.getElementById('side-node-cross-content');
  const pillsRow = document.getElementById('side-node-connected-pills');

  if (emptyEl) emptyEl.style.display = 'none';
  if (contentEl) contentEl.style.display = 'flex';

  if (badgeEl) {
    badgeEl.textContent = node.courseName || 'Fach';
    badgeEl.style.color = node.color || '#2997FF';
    badgeEl.style.background = `${node.color || '#2997FF'}22`;
  }
  if (titleEl) titleEl.textContent = node.label;
  if (relevanceEl) {
    relevanceEl.textContent = node.examRelevance
      ? `Prüfungsrelevanz: ${Math.round(node.examRelevance * 100)}%`
      : 'Modul-Knotenpunkt';
  }
  if (summaryEl) summaryEl.textContent = node.summary || 'Keine Zusammenfassung hinterlegt.';

  // Find Cross-Subject Bridges involving this node
  if (crossContainer && crossContent && knowledgeGraphData) {
    const bridges = knowledgeGraphData.crossSubjectBridges.filter(
      (b) => b.sourceConceptId === node.id || b.targetConceptId === node.id
    );

    if (bridges.length > 0) {
      crossContainer.style.display = 'block';
      crossContent.innerHTML = bridges.map((b) => `
        <div class="cross-subject-bridge-card">
          <div style="font-size: 0.78rem; font-weight: 600; color: #14532d;">
            ⚡ ${escapeHtml(b.label)}
          </div>
          <div style="font-size: 0.74rem; color: #1d1d1f; line-height: 1.45;">
            ${escapeHtml(b.explanation)}
          </div>
        </div>
      `).join('');
    } else {
      crossContainer.style.display = 'none';
    }
  }

  // Find connected node pills
  if (pillsRow && knowledgeGraphData) {
    const connectedEdges = knowledgeGraphData.edges.filter(
      (e) => e.source === node.id || e.target === node.id
    );
    const connectedNodeIds = new Set(
      connectedEdges.map((e) => (e.source === node.id ? e.target : e.source))
    );

    const connectedNodes = graphSimulationNodes.filter((n) => connectedNodeIds.has(n.id));
    pillsRow.innerHTML = connectedNodes.map((cn) => `
      <span class="wikilink-pill" data-node-id="${cn.id}" style="border-left: 3px solid ${cn.color};">
        ${escapeHtml(cn.label)}
      </span>
    `).join('');

    pillsRow.querySelectorAll('.wikilink-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        const id = pill.dataset.nodeId;
        const targetNode = graphSimulationNodes.find((n) => n.id === id);
        if (targetNode) selectGraphNode(targetNode);
      });
    });
  }
}

function startGraphSimulation(canvas) {
  if (graphAnimFrameId) cancelAnimationFrame(graphAnimFrameId);

  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  // Re-measure canvas every time Graph mode becomes visible (was 0x0 while hidden)
  const rect = canvas.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    buildGraphSimulationState(canvas);
  }

  function tick() {
    if (currentVaultMode !== 'graph') {
      return; // pause simulation when not active
    }

    const width = canvas.width / dpr;
    const height = canvas.height / dpr;
    const cx = width / 2;
    const cy = height / 2;

    // Physics step
    const nodes = graphSimulationNodes;
    const edges = graphSimulationEdges;

    // 1. Repulsion between nodes (slightly stronger horizontal spread to keep labels readable)
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        const repRadius = (a.type === 'course' || b.type === 'course') ? 225 : 195;
        if (dist < repRadius) {
          const force = (repRadius - dist) / dist * 0.075;
          const xBoost = Math.abs(dy) < 38 ? 1.45 : 1.0;
          if (!a.fixed) { a.vx -= dx * force * xBoost; a.vy -= dy * force; }
          if (!b.fixed) { b.vx += dx * force * xBoost; b.vy += dy * force; }
        }
      }
    }

    // 2. Spring attraction along edges
    for (const e of edges) {
      if (graphCrossSubjectOnly && !e.isCrossSubject) continue;
      const s = e.sourceNode;
      const t = e.targetNode;
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const dist = Math.hypot(dx, dy) || 1;
      const targetDist = Math.min(e.targetLength || 110, 115);
      const force = (dist - targetDist) * 0.025 * (e.weight || 1);

      if (!s.fixed) { s.vx += (dx / dist) * force; s.vy += (dy / dist) * force; }
      if (!t.fixed) { t.vx -= (dx / dist) * force; t.vy -= (dy / dist) * force; }
    }

    // 3. Gravity towards center, velocity damping & soft viewport bounds
    const marginX = Math.min(82, width * 0.14);
    const marginTop = 66;
    const marginBottom = 46;
    for (const n of nodes) {
      if (!n.fixed) {
        const dx = cx - n.x;
        const dy = cy - n.y;
        n.vx += dx * 0.0028;
        n.vy += dy * 0.0028;

        n.vx *= 0.86;
        n.vy *= 0.86;

        n.x += n.vx;
        n.y += n.vy;

        const r = n.radius || 14;
        if (n.x < marginX + r) { n.x = marginX + r; n.vx = Math.abs(n.vx) * 0.35; }
        if (n.x > width - marginX - r) { n.x = width - marginX - r; n.vx = -Math.abs(n.vx) * 0.35; }
        if (n.y < marginTop + r) { n.y = marginTop + r; n.vy = Math.abs(n.vy) * 0.35; }
        if (n.y > height - marginBottom - r) { n.y = height - marginBottom - r; n.vy = -Math.abs(n.vy) * 0.35; }
      }
    }

    // Draw frame
    ctx.save();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(dpr, dpr);
    ctx.translate(graphCanvasPanX, graphCanvasPanY);
    ctx.scale(graphCanvasScale, graphCanvasScale);

    // Draw Edges
    for (const e of edges) {
      if (graphCrossSubjectOnly && !e.isCrossSubject) continue;

      const s = e.sourceNode;
      const t = e.targetNode;

      const isConnectedToHovered = hoveredGraphNode && (s.id === hoveredGraphNode.id || t.id === hoveredGraphNode.id);
      const isConnectedToSelected = selectedGraphNode && (s.id === selectedGraphNode.id || t.id === selectedGraphNode.id);
      const highlight = isConnectedToHovered || isConnectedToSelected;

      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(t.x, t.y);

      if (e.isCrossSubject) {
        ctx.strokeStyle = highlight ? '#1b873f' : 'rgba(27, 135, 63, 0.55)';
        ctx.lineWidth = highlight ? 2.6 : 1.7;
        ctx.setLineDash([5, 4]);
      } else {
        ctx.strokeStyle = highlight ? '#0071e3' : 'rgba(29, 29, 31, 0.16)';
        ctx.lineWidth = highlight ? 2.0 : 1.2;
        ctx.setLineDash([]);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Draw label pill at midpoint for cross-subject bridges
      if (e.isCrossSubject && (highlight || graphCrossSubjectOnly)) {
        const mx = (s.x + t.x) / 2;
        const my = (s.y + t.y) / 2;
        ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
        const txt = e.label;
        const textWidth = ctx.measureText(txt).width;

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(mx - textWidth / 2 - 6, my - 9, textWidth + 12, 18);
        ctx.strokeStyle = 'rgba(27, 135, 63, 0.55)';
        ctx.lineWidth = 1;
        ctx.strokeRect(mx - textWidth / 2 - 6, my - 9, textWidth + 12, 18);

        ctx.fillStyle = '#146630';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, mx, my);
      }
    }

    // Draw Nodes
    for (const n of nodes) {
      const isFilteredOut = graphFilterCourse !== 'ALL' && n.courseId !== graphFilterCourse;
      const isHovered = hoveredGraphNode && hoveredGraphNode.id === n.id;
      const isSelected = selectedGraphNode && selectedGraphNode.id === n.id;

      ctx.save();
      if (isFilteredOut) {
        ctx.globalAlpha = 0.18;
      } else if (hoveredGraphNode && !isHovered) {
        // Check if neighbor
        const isNeighbor = edges.some(
          (e) => (e.sourceNode.id === hoveredGraphNode.id && e.targetNode.id === n.id) ||
                 (e.targetNode.id === hoveredGraphNode.id && e.sourceNode.id === n.id)
        );
        ctx.globalAlpha = isNeighbor ? 0.9 : 0.3;
      }

      // Outer glow for hubs or hovered
      if (n.type === 'course' || isHovered || isSelected) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius + 6, 0, Math.PI * 2);
        ctx.fillStyle = `${n.color || '#2997FF'}33`;
        ctx.fill();
      }

      // Node Body (Apple Light Mode)
      const nodeAccent = getCourseAccent(n.courseName || n.label).color;
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
      ctx.fillStyle = n.type === 'course' ? nodeAccent : '#ffffff';
      ctx.fill();
      ctx.lineWidth = n.type === 'course' ? 2.5 : 2.2;
      ctx.strokeStyle = nodeAccent;
      ctx.stroke();

      // Node Label (collect for collision-avoiding second pass)
      if (!tick._labelQueue) tick._labelQueue = [];
      const isCourse = n.type === 'course';
      const labelTxt = isCourse
        ? (n.label.length > 22 ? n.label.slice(0, 20) + '…' : n.label)
        : (n.label.length > 16 ? n.label.slice(0, 14) + '…' : n.label);
      tick._labelQueue.push({
        text: labelTxt,
        x: n.x,
        y: n.y + n.radius + (isCourse ? 6 : 4),
        isCourse,
        alpha: ctx.globalAlpha,
        priority: isCourse || isHovered || isSelected ? 2 : 1,
      });

      ctx.restore();
    }

    // Second pass: draw labels with greedy bounding-box dodge + soft white halo
    const labelQueue = (tick._labelQueue || []).sort((a, b) => b.priority - a.priority);
    tick._labelQueue = [];
    const placedBoxes = [];
    for (const lbl of labelQueue) {
      ctx.save();
      ctx.globalAlpha = lbl.alpha;
      ctx.font = lbl.isCourse
        ? '700 11.5px -apple-system, BlinkMacSystemFont, "Inter", sans-serif'
        : '500 10.5px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      const w = ctx.measureText(lbl.text).width + 6;
      const h = lbl.isCourse ? 15 : 13;
      let ly = lbl.y;
      for (let attempt = 0; attempt < 5; attempt++) {
        const box = { x1: lbl.x - w / 2, x2: lbl.x + w / 2, y1: ly, y2: ly + h };
        const collides = placedBoxes.some(
          (p) => box.x1 < p.x2 + 2 && box.x2 > p.x1 - 2 && box.y1 < p.y2 + 1 && box.y2 > p.y1 - 1
        );
        if (!collides) break;
        ly += h + 2;
      }
      placedBoxes.push({ x1: lbl.x - w / 2, x2: lbl.x + w / 2, y1: ly, y2: ly + h });

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.lineWidth = 3.5;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.strokeText(lbl.text, lbl.x, ly);
      ctx.fillStyle = lbl.isCourse ? '#1d1d1f' : '#3a3a3c';
      ctx.fillText(lbl.text, lbl.x, ly);
      ctx.restore();
    }

    ctx.restore();
    graphAnimFrameId = requestAnimationFrame(tick);
  }

  graphAnimFrameId = requestAnimationFrame(tick);
}

// ----------------------------------------------------------------------------
// Duolingo Quiz Runner & Adaptive Learning Loop

// ----------------------------------------------------------------------------
let selectedLearningCourse = null;
let firstQuestionId = null;
let currentQuizSession = null;
let currentQuestionIndex = 0;
let userTotalXp = 0;
let questionStartTime = Date.now();
let sessionAttemptsLog = [];
let learningGeneration = 0;
let learningAbort = null;
let practiceSelectorGeneration = 0;
let readinessGeneration = 0;
let attemptPending = false;
let currentAttemptKey = null;
let currentAttemptAnswer = null;
let practiceSoundEnabled = true;
try {
  const stored = localStorage.getItem('practiceSoundEnabled');
  practiceSoundEnabled = stored !== null ? stored === 'true' : true;
} catch (_) {}
const practiceSoundToggle = document.getElementById('duo-sound-toggle');
function updatePracticeSoundToggle() {
  if (!practiceSoundToggle) return;
  practiceSoundToggle.setAttribute('aria-pressed', String(practiceSoundEnabled));
  practiceSoundToggle.setAttribute('aria-label', practiceSoundEnabled ? 'Antworttöne ausschalten' : 'Antworttöne einschalten');
  practiceSoundToggle.innerHTML = practiceSoundEnabled
    ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align: -2px; margin-right: 4px;"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>Ton an'
    : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align: -2px; margin-right: 4px;"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>Ton aus';
}
practiceSoundToggle?.addEventListener('click', () => {
  practiceSoundEnabled = !practiceSoundEnabled;
  try { localStorage.setItem('practiceSoundEnabled', String(practiceSoundEnabled)); } catch (_) {}
  updatePracticeSoundToggle();
});
updatePracticeSoundToggle();

// Web Audio API Synthesizers (Feedback & Celebratory Fanfare)
function playPracticeFeedbackSound(correct) {
  if (!practiceSoundEnabled) return;
  try {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    const context = new Context();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = correct ? 660 : 250;
    gain.gain.setValueAtTime(0.06, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.15);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.16);
    oscillator.onended = () => { void context.close(); };
  } catch (error) {
    console.warn('Feedback sound unavailable:', error);
  }
}

function playFanfareSound() {
  if (!practiceSoundEnabled) return;
  try {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    const ctx = new Context();
    // Celebratory ascending major chord: C5 (523Hz), E5 (659Hz), G5 (784Hz), C6 (1046Hz)
    const notes = [523.25, 659.25, 783.99, 1046.50];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const startTime = ctx.currentTime + idx * 0.11;
      const duration = idx === notes.length - 1 ? 0.45 : 0.14;
      gain.gain.setValueAtTime(0.09, startTime);
      gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
      osc.connect(gain).connect(ctx.destination);
      osc.start(startTime);
      osc.stop(startTime + duration + 0.05);
    });
    setTimeout(() => { ctx.close().catch(() => {}); }, 1200);
  } catch (e) {
    console.warn('Fanfare audio error:', e);
  }
}

// Fullscreen Physics Confetti Cannon
function triggerConfetti() {
  const canvas = document.getElementById('confetti-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  canvas.style.display = 'block';

  const colors = ['#38bdf8', '#34d399', '#fbbf24', '#f43f5e', '#a855f7', '#60a5fa', '#ec4899'];
  const particles = [];
  const count = 90;
  for (let i = 0; i < count; i++) {
    particles.push({
      x: canvas.width / 2 + (Math.random() - 0.5) * 160,
      y: canvas.height * 0.45 + (Math.random() - 0.5) * 80,
      vx: (Math.random() - 0.5) * 18,
      vy: (Math.random() - 0.7) * 20 - 5,
      size: Math.random() * 8 + 5,
      color: colors[Math.floor(Math.random() * colors.length)],
      rotation: Math.random() * 360,
      vRot: (Math.random() - 0.5) * 14,
      alpha: 1,
    });
  }

  let startTime = performance.now();
  function render(time) {
    const elapsed = time - startTime;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    let alive = 0;

    particles.forEach((p) => {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.42; // subtle gravity
      p.vx *= 0.985;
      p.rotation += p.vRot;
      if (elapsed > 1600) {
        p.alpha = Math.max(0, 1 - (elapsed - 1600) / 1000);
      }
      if (p.alpha > 0 && p.y < canvas.height + 60) {
        alive++;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate((p.rotation * Math.PI) / 180);
        ctx.fillStyle = p.color;
        ctx.globalAlpha = p.alpha;
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.65);
        ctx.restore();
      }
    });

    if (alive > 0 && elapsed < 2800) {
      requestAnimationFrame(render);
    } else {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.style.display = 'none';
    }
  }
  requestAnimationFrame(render);
}

// ----------------------------------------------------------------------------
// Duolingo Gamification Engine (Streaks, XP, Hearts, Badges)
// ----------------------------------------------------------------------------
let studyScope = '';
const GAMIFY_STORAGE_KEY = 'uniai_student_gamify_v1';
function getGamifyState() {
  try {
    const raw = localStorage.getItem(studyScope + GAMIFY_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return {
    totalXp: 0,
    streak: 0,
    lastActiveDate: null,
    hearts: 3,
    maxHearts: 3,
  };
}

function saveGamifyState(state) {
  try {
    localStorage.setItem(studyScope + GAMIFY_STORAGE_KEY, JSON.stringify(state));
  } catch (_) {}
  updateGamifyBarUI();
}

function addGamifyXp(points) {
  const state = getGamifyState();
  state.totalXp = Math.max(0, (state.totalXp || 0) + points);
  // Check streak
  const today = new Date().toISOString().slice(0, 10);
  if (state.lastActiveDate !== today) {
    state.streak = (state.streak || 0) + 1;
    state.lastActiveDate = today;
  }
  saveGamifyState(state);
}

function deductGamifyHeart() {
  const state = getGamifyState();
  if (state.hearts > 0) {
    state.hearts -= 1;
    saveGamifyState(state);
  }
  return state.hearts;
}

function refillGamifyHearts() {
  const state = getGamifyState();
  state.hearts = 3;
  saveGamifyState(state);
}

function getLevelInfo(totalXp) {
  if (totalXp < 120) return { level: 1, title: 'Basis' };
  if (totalXp < 350) return { level: 2, title: 'Aufbau' };
  if (totalXp < 750) return { level: 3, title: 'Sicher' };
  if (totalXp < 1500) return { level: 4, title: 'Routine' };
  return { level: 5, title: 'Meister' };
}

function updateGamifyBarUI() {
  const state = getGamifyState();
  const streakEl = document.getElementById('duo-streak-count');
  const xpEl = document.getElementById('duo-total-xp-display');
  const heartsEl = document.getElementById('duo-hearts-display');
  const levelEl = document.getElementById('duo-level-badge');
  const sideLevelEl = document.getElementById('sidebar-profile-level-badge');

  if (streakEl) streakEl.textContent = state.streak || 0;
  if (xpEl) xpEl.textContent = state.totalXp || 0;
  if (heartsEl) {
    const hearts = Math.max(0, state.hearts !== undefined ? state.hearts : 3);
    heartsEl.textContent = `${hearts}/3`;
  }
  if (levelEl) {
    const lvl = getLevelInfo(state.totalXp || 0);
    levelEl.textContent = `Stufe ${lvl.level}`;
  }
  if (sideLevelEl) {
    const lvl = getLevelInfo(state.totalXp || 0);
    sideLevelEl.textContent = `Stufe ${lvl.level}`;
  }
}
updateGamifyBarUI();

// Wire Course Selection Buttons in Learning Tab dynamically
async function loadPracticeCourseSelector() {
  const container = document.getElementById('duo-course-selector');
  if (!container) return;
  const generation = ++practiceSelectorGeneration;

  try {
    const res = await apiFetch('/api/courses');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const courses = await res.json();
    if (generation !== practiceSelectorGeneration || activeTab !== 'learning') return;

    if(!courses.length) document.getElementById('welcome').hidden=false;
    if(!selectedLearningCourse) {
      const next = timetableEvents.find(e=> Date.parse(e.dtend)>Date.now());
      const nextWithContent = courses.find(c=>c.name===next?.summary && (c.conceptsCount || 0) > 0);
      const firstWithContent = courses.find(c=>(c.conceptsCount || 0) > 0);
      const timetableMatch = courses.find(c=>timetableEvents.some(e=>e.summary===c.name) && (c.conceptsCount || 0) > 0);
      selectedLearningCourse = nextWithContent?.id || firstWithContent?.id || timetableMatch?.id || courses[0]?.id || null;
    }
    document.getElementById('topbar-course-pill').style.display = courses.length ? 'flex' : 'none';
    if (courses.length === 0) {
      document.getElementById('topbar-subtitle').textContent = '';
      selectedLearningCourse = null;
      container.textContent = 'Keine Kurse vorhanden';
      currentQuizSession = { questions: [] };
      renderCurrentQuizQuestion();
      return;
    }

    if (!selectedLearningCourse || !courses.some((c) => c.id === selectedLearningCourse)) {
      selectedLearningCourse = courses[0].id;
    }

    container.replaceChildren();
    courses.forEach((course) => {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = `duo-course-pill-btn ${course.id === selectedLearningCourse ? 'active' : ''}`;
      pill.innerHTML = `<span style="width: 8px; height: 8px; border-radius: 50%; background: ${course.color || '#2997FF'};"></span><span>${escapeHtml(course.name)}</span>`;
      pill.setAttribute('aria-pressed', String(course.id === selectedLearningCourse));
      pill.addEventListener('click', () => {
        if (course.id === selectedLearningCourse) return;
        selectedLearningCourse = course.id;
        loadPracticeCourseSelector();
        loadLearningSession();
      });
      container.appendChild(pill);
    });

    // Populate Topbar Popover Menu for In-Place Instant Switching
    const popover = document.getElementById('topbar-course-popover');
    if (popover) {
      popover.replaceChildren();
      courses.forEach((course) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `topbar-popover-item ${course.id === selectedLearningCourse ? 'active' : ''}`;
        item.innerHTML = `
          <div style="display: flex; align-items: center; gap: 0.5rem;">
            <span style="width: 8px; height: 8px; border-radius: 50%; background: ${course.color || '#2997FF'};"></span>
            <span>${escapeHtml(course.name)}</span>
          </div>
          ${course.id === selectedLearningCourse ? '<span style="color: var(--accent-blue);">✓</span>' : ''}
        `;
        item.addEventListener('click', (e) => {
          e.stopPropagation();
          selectedLearningCourse = course.id;
          popover.style.display = 'none';
          loadPracticeCourseSelector();
          loadLearningSession();
        });
        popover.appendChild(item);
      });
    }

    const activeCourse = courses.find((c) => c.id === selectedLearningCourse);
    const activePill = document.getElementById('duo-active-course-pill');
    if (activePill && activeCourse) {
      activePill.textContent = activeCourse.name || activeCourse.code;
    }
    const topbarSub = document.getElementById('topbar-subtitle');
    if (topbarSub && activeCourse) {
      topbarSub.textContent = `${activeCourse.name} · ${activeCourse.semester || ''}`;
    }

  } catch (err) {
    console.error('loadPracticeCourseSelector error:', err);
    if (generation === practiceSelectorGeneration) container.textContent = 'Kurse konnten nicht geladen werden. Tab erneut öffnen.';
  }
}

// Source Provenance Toggle
const btnToggleSource = document.getElementById('btn-toggle-source');
const duoSourceBox = document.getElementById('duo-source-box');
if (btnToggleSource && duoSourceBox) {
  btnToggleSource.addEventListener('click', () => {
    if (duoSourceBox.style.display === 'none') {
      duoSourceBox.style.display = 'flex';
      btnToggleSource.textContent = 'Quelle verbergen';
    } else {
      duoSourceBox.style.display = 'none';
      btnToggleSource.textContent = 'Quelle anzeigen';
    }
  });
}

async function loadCourseReadiness(courseId = selectedLearningCourse) {
  if (!courseId) return;
  const generation = ++readinessGeneration;
  try {
    const res = await apiFetch(`/api/learning/readiness?courseId=${encodeURIComponent(courseId)}`);
    if (!res.ok) return;
    const data = await res.json();
    if (generation !== readinessGeneration || courseId !== selectedLearningCourse || activeTab !== 'learning') return;

    const scoreEl = document.getElementById('readiness-score');
    const gradeEl = document.getElementById('readiness-grade');
    const covEl = document.getElementById('readiness-coverage');
    const circleEl = document.getElementById('readiness-circle-progress');

    const pct = Math.max(0, Math.min(100, data.projectedScorePercentage ?? Math.round((data.overallReadiness ?? 0) * 100)));

    if (scoreEl) {
      scoreEl.textContent = `${pct}%`;
    }
    if (circleEl) {
      const circumference = 2 * Math.PI * 32; // ~201.06
      circleEl.style.strokeDasharray = `${circumference}`;
      circleEl.style.strokeDashoffset = `${circumference * (1 - pct / 100)}`;
      circleEl.style.stroke = pct >= 70 ? 'var(--accent-green)' : pct >= 40 ? 'var(--accent-blue)' : 'var(--accent-orange)';
    }
    if (gradeEl) {
      const formatted = data.coveredConceptsCount > 0 ? (data.predictedGradeFormatted || String(data.predictedGrade ?? '–')) : '–';
      gradeEl.textContent = formatted;
      const numericGrade = Number(data.predictedGrade);
      if (data.coveredConceptsCount <= 0 || formatted === '–') {
        gradeEl.style.color = 'var(--text-secondary)';
      } else if (/nicht bestanden/i.test(formatted) || (Number.isFinite(numericGrade) && numericGrade >= 4.0)) {
        gradeEl.style.color = '#dc2626';
      } else if (Number.isFinite(numericGrade) && numericGrade >= 2.7) {
        gradeEl.style.color = '#d97706';
      } else {
        gradeEl.style.color = '#059669';
      }
    }
    if (covEl) {
      covEl.textContent = `${data.coveragePercentage ?? 0}% (${data.coveredConceptsCount ?? 0}/${data.totalConcepts ?? 0})`;
    }
  } catch (err) {
    console.warn('Could not load course readiness:', err);
  }
}

async function loadLearningSession(mode = 'normal') {
  if (!selectedLearningCourse) return;
  const generation = ++learningGeneration;
  const courseId = selectedLearningCourse;
  learningAbort?.abort();
  learningAbort = new AbortController();
  const promptEl = document.getElementById('duo-question-prompt');
  const optionsEl = document.getElementById('duo-options-grid');
  const feedbackEl = document.getElementById('duo-feedback-box');
  const btnNext = document.getElementById('btn-duo-next');

  if (promptEl) promptEl.textContent = 'Lade Fragen aus deinem Fach …';
  if (optionsEl) optionsEl.innerHTML = '';
  if (feedbackEl) feedbackEl.style.display = 'none';
  if (btnNext) btnNext.style.display = 'none';
  if (duoSourceBox) duoSourceBox.style.display = 'none';
  if (btnToggleSource) btnToggleSource.style.display = 'none';

  loadCourseReadiness(courseId);

  try {
    const res = await apiFetch(`/api/learning/session?courseId=${encodeURIComponent(courseId)}&durationMinutes=5&first=${encodeURIComponent(firstQuestionId || '')}${mode === 'weak' ? '&mode=weak' : ''}`, { signal: learningAbort.signal });
    if (!res.ok) {
      throw new Error(`Server antwortete mit Status ${res.status}`);
    }
    const session = await res.json();
    if (generation !== learningGeneration || courseId !== selectedLearningCourse || activeTab !== 'learning') return;
    if (session.weakFallback) showToast('Keine offenen Fehler. Du übst mit deinen übrigen Fragen.', 'info');
    firstQuestionId=null;
    currentQuizSession = session;
    fullLoadedQuestions = Array.isArray(session.questions) ? [...session.questions] : [];
    currentQuestionIndex = 0;
    sessionAttemptsLog = [];
    userTotalXp = 0;
    attemptPending = false;
    const xpEl = document.getElementById('duo-xp');
    if (xpEl) xpEl.textContent = '0 Pkt. Session';

    syncLearningStarterVisibility();
    renderCurrentQuizQuestion();
  } catch (err) {
    if (err.name === 'AbortError' || generation !== learningGeneration || activeTab !== 'learning') return;
    console.error('Fehler beim Laden der Lerneinheit:', err);
    if (promptEl) {
      promptEl.textContent = `Fehler beim Laden der Lerneinheit: ${err.message || String(err)}`;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn btn-primary';
      retry.style.marginTop = '1rem';
      retry.textContent = 'Erneut versuchen';
      retry.addEventListener('click', loadLearningSession);
      promptEl.appendChild(document.createElement('br'));
      promptEl.appendChild(retry);
    }
  }
}

let learningSessionActive = false;
let learningMethodFilter = 'ALL';
let fullLoadedQuestions = [];

function syncLearningStarterVisibility() {
  const starter = document.getElementById('learning-starter-card');
  const quiz = document.getElementById('learning-quiz-section');
  const sub = document.getElementById('learning-starter-sub');
  const hasQuestions = fullLoadedQuestions.length > 0 || (currentQuizSession?.questions?.length || 0) > 0;
  if (!hasQuestions) {
    if (starter) starter.hidden = true;
    if (quiz) quiz.hidden = true;
    return;
  }
  if (starter) starter.hidden = learningSessionActive;
  if (quiz) quiz.hidden = !learningSessionActive;
  if (sub) {
    const n = fullLoadedQuestions.length || currentQuizSession.questions.length;
    sub.textContent = `${n} Fragen bereit — wähle deine Lernmethode für eine kurze, fokussierte Einheit.`;
  }
}

function startLearningWithMethod(method = 'ALL') {
  learningMethodFilter = method;
  const sourceQs = fullLoadedQuestions.length ? fullLoadedQuestions : (currentQuizSession?.questions || []);
  let chosen = sourceQs;
  if (method !== 'ALL') {
    const filtered = sourceQs.filter((q) => {
      const t = String(q.type || q.questionType || '').toUpperCase();
      if (method === 'CONCEPTUAL') return ['CONCEPTUAL', 'APPLICATION', 'TRANSFER', 'ERROR_ANALYSIS'].includes(t);
      return t === method;
    });
    if (filtered.length > 0) {
      chosen = filtered;
    } else {
      showToast('Für diese Methode sind in diesem Fach noch keine eigenen Fragen da — wir starten gemischt.', 'info');
    }
  }
  currentQuizSession = { ...(currentQuizSession || {}), questions: chosen };
  currentQuestionIndex = 0;
  learningSessionActive = true;
  const ov = document.getElementById('learning-method-overlay');
  if (ov) ov.style.display = 'none';
  syncLearningStarterVisibility();
  renderCurrentQuizQuestion();
}

function renderCurrentQuizQuestion() {
  const promptEl = document.getElementById('duo-question-prompt');
  const optionsEl = document.getElementById('duo-options-grid');
  const feedbackEl = document.getElementById('duo-feedback-box');
  const btnNext = document.getElementById('btn-duo-next');
  const phaseEl = document.getElementById('duo-phase-badge');
  const typeEl = document.getElementById('duo-type-badge');
  const progressEl = document.getElementById('duo-progress-bar');
  const xpEl = document.getElementById('duo-xp');
  const progressNode = document.getElementById('duo-progress');
  currentAttemptKey = crypto.randomUUID();
  currentAttemptAnswer = null;
  attemptPending = false;

  if (!currentQuizSession || !currentQuizSession.questions || currentQuizSession.questions.length === 0) {
    if (progressEl) progressEl.style.width = '0%';
    if (progressNode) progressNode.setAttribute('aria-valuenow', '0');
    document.getElementById('welcome').hidden=false;
    if (promptEl) promptEl.textContent='';
    if (optionsEl) optionsEl.innerHTML = '';
    if (feedbackEl) feedbackEl.style.display = 'none';
    if (btnNext) btnNext.style.display = 'none';
    if (phaseEl) phaseEl.textContent = 'LEER';
    if (typeEl) typeEl.textContent = 'KEINE FRAGEN';
    return;
  }

  document.getElementById('welcome').hidden=true;
  // Session Completed Screen
  if (currentQuestionIndex >= currentQuizSession.questions.length) {
    if (phaseEl) phaseEl.textContent = 'GESCHAFFT!';
    if (typeEl) typeEl.textContent = 'SESSION COMPLETE';
    if (progressEl) progressEl.style.width = '100%';
    if (progressNode) progressNode.setAttribute('aria-valuenow', '100');
    if (feedbackEl) feedbackEl.style.display = 'none';
    if (btnNext) btnNext.style.display = 'none';
    if (btnToggleSource) btnToggleSource.style.display = 'none';
    if (duoSourceBox) duoSourceBox.style.display = 'none';

    loadCourseReadiness(selectedLearningCourse);
    addGamifyXp(25);
    refillGamifyHearts();
    playFanfareSound();
    triggerConfetti();

    const correctCount = sessionAttemptsLog.filter((a) => a.score >= 0.75).length;
    const partialCount = sessionAttemptsLog.filter((a) => a.score >= 0.25 && a.score < 0.75).length;
    const totalCount = sessionAttemptsLog.length;

    if (promptEl) {
      promptEl.innerHTML = `
        <div style="text-align: center; padding: 1rem 0;">
          <div style="display: flex; justify-content: center; margin-bottom: 0.75rem;">
            <div style="width: 56px; height: 56px; border-radius: 14px; background: rgba(234, 179, 8, 0.1); border: 1px solid rgba(234, 179, 8, 0.3); display: flex; align-items: center; justify-content: center; color: #eab308;">
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.45 1-1 1H7v4h10v-4h-2c-.55 0-1-.45-1-1v-2.34"/><path d="M6 4h12v7a6 6 0 0 1-12 0V4z"/></svg>
            </div>
          </div>
          <div style="font-size: 1.35rem; font-weight: 700; color: #f8fafc; margin-bottom: 0.25rem;">
            Lerneinheit abgeschlossen
          </div>
          <div style="font-size: 0.95rem; color: #22c55e; margin-bottom: 1.25rem;">
            +${userTotalXp} XP in dieser Session gesammelt
          </div>
          <div style="display: flex; gap: 0.75rem; justify-content: center; flex-wrap: wrap; margin-bottom: 1.5rem;">
            <div style="background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; padding: 0.75rem 1.25rem; min-width: 110px;">
              <div style="font-size: 0.75rem; color: var(--text-muted);">Korrekt (bewertet):</div>
              <div style="font-size: 1.2rem; font-weight: 700; color: #22c55e;">${correctCount}/${totalCount}</div>
            </div>
            <div style="background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; padding: 0.75rem 1.25rem; min-width: 110px;">
              <div style="font-size: 0.75rem; color: var(--text-muted);">Teilerfolge:</div>
              <div style="font-size: 1.2rem; font-weight: 700; color: #f59e0b;">${partialCount}</div>
            </div>
            <div style="background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; padding: 0.75rem 1.25rem; min-width: 110px;">
              <div style="font-size: 0.75rem; color: var(--text-muted);">Ohne Bewertung:</div>
              <div style="font-size: 1.2rem; font-weight: 700; color: #cbd5e1;">${currentQuizSession.questions.length - totalCount}</div>
            </div>
            <div style="background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; padding: 0.75rem 1.25rem; min-width: 110px;">
              <div style="font-size: 0.75rem; color: var(--text-muted);">XP gesamt:</div>
              <div style="font-size: 1.2rem; font-weight: 700; color: #eab308;">${userTotalXp} XP</div>
            </div>
          </div>
        </div>
      `;
    }

    if (optionsEl) {
      optionsEl.innerHTML = `
        <div style="display: flex; gap: 0.75rem; justify-content: center; flex-wrap: wrap;">
          <button class="btn btn-primary" id="btn-new-learning-session" style="padding: 0.7rem 1.5rem; font-size: 1rem;">
            Nächste 5-Minuten-Session starten
          </button>
        </div>
      `;
      optionsEl.querySelector('#btn-new-learning-session')?.addEventListener('click', loadLearningSession);
    }
    return;
  }

  const item = currentQuizSession.questions[currentQuestionIndex];
  const q = item.question || item;
  questionStartTime = Date.now();
  currentHintLevel = 0;

  const hintBox = document.getElementById('duo-hint-box');
  if (hintBox) hintBox.style.display = 'none';
  const hintBtn = document.getElementById('btn-duo-hint');
  if (hintBtn) hintBtn.textContent = '💡 Tipp (1/3)';
  const tutorBox = document.getElementById('duo-tutor-box');
  if (tutorBox) tutorBox.style.display = 'none';
  const feynmanBox = document.getElementById('duo-feynman-box');
  if (feynmanBox) feynmanBox.style.display = 'none';
  const feynmanInput = document.getElementById('duo-feynman-textarea');
  if (feynmanInput) feynmanInput.value = '';

  const numEl = document.getElementById('duo-question-num');
  const totalEl = document.getElementById('duo-question-total');
  if (numEl) numEl.textContent = String(currentQuestionIndex + 1);
  if (totalEl) totalEl.textContent = String(currentQuizSession.questions.length);

  if (phaseEl) phaseEl.textContent = item.phase || 'CORE_CHALLENGE';

  // Human-friendly question type label
  if (typeEl) {
    const typeLabels = {
      'CALCULATION': '🧮 Rechenaufgabe (±5% Rechentoleranz)',
      'APPLICATION': '🏢 Fallstudie & Praxis',
      'ERROR_ANALYSIS': '🔍 Methoden-Fehleranalyse',
      'TRANSFER': '🔄 Transferleistung',
      'ACTIVE_RECALL': '🧠 Active Recall',
      'MULTIPLE_CHOICE': '📝 Multiple Choice',
      'CONCEPTUAL': '💡 Konzept & Definition'
    };
    typeEl.textContent = typeLabels[q.type] || q.type || 'Übungsaufgabe';
  }

  if (promptEl) promptEl.textContent = q.prompt;
  if (promptEl && activeTab === 'learning') promptEl.focus();
  if (feedbackEl) feedbackEl.style.display = 'none';
  if (btnNext) btnNext.style.display = 'none';

  const progress = Math.round(((currentQuestionIndex + 1) / currentQuizSession.questions.length) * 100);
  if (progressEl) progressEl.style.width = `${progress}%`;
  if (progressNode) progressNode.setAttribute('aria-valuenow', String(progress));

  const questionNumEl = document.getElementById('duo-question-num');
  const questionTotalEl = document.getElementById('duo-question-total');
  if (questionNumEl) questionNumEl.textContent = String(currentQuestionIndex + 1);
  if (questionTotalEl) questionTotalEl.textContent = String(currentQuizSession.questions.length);

  // Source provenance setup
  if (btnToggleSource && duoSourceBox) {
    if (q.sourceReferences && q.sourceReferences.length > 0) {
      const src = q.sourceReferences[0];
      const titleEl = document.getElementById('duo-source-title');
      const snippetEl = document.getElementById('duo-source-snippet');
      if (titleEl) titleEl.textContent = `Quelle: ${src.title || 'Vorlesungsmaterial'} (${src.location || ''})`;
      if (snippetEl) snippetEl.textContent = src.quoteSnippet ? `"${src.quoteSnippet}"` : 'Prüfungsrelevanter Inhalt aus den Vorlesungsunterlagen.';
      btnToggleSource.style.display = 'inline-block';
      btnToggleSource.textContent = 'Quelle anzeigen';
      duoSourceBox.style.display = 'none';
    } else {
      btnToggleSource.style.display = 'none';
      duoSourceBox.style.display = 'none';
    }
  }

  if (!optionsEl) return;
  optionsEl.innerHTML = '';

  // 1. Multiple Choice
  if (q.type === 'MULTIPLE_CHOICE' && Array.isArray(q.options)) {
    q.options.forEach((opt, optIdx) => {
      const optText = typeof opt === 'string' ? opt : (opt.text || opt.title || '');
      const btn = document.createElement('button');
      btn.className = 'btn quiz-option';
      btn.setAttribute('aria-label', `Option ${optIdx + 1}: ${optText}`);
      btn.innerHTML = `<span class="quiz-option-letter">${String.fromCharCode(65 + optIdx)}</span> <span style="flex: 1;">${escapeHtml(optText)}</span>`;

      btn.addEventListener('click', async () => {
        if (attemptPending) return;
        optionsEl.querySelectorAll('button').forEach((b) => (b.disabled = true));
        btn.dataset.state = 'submitting';
        await submitUserAttempt(opt.id || optText, btn);
      });

      optionsEl.appendChild(btn);
    });
  } else if (q.type === 'CALCULATION') {
    // Numeric Calculation Question
    const container = document.createElement('div');
    container.style.display = 'flex';
    container.style.flexDirection = 'column';
    container.style.gap = '0.75rem';
    container.style.width = '100%';

    const inputWrap = document.createElement('div');
    inputWrap.style.display = 'flex';
    inputWrap.style.alignItems = 'center';
    inputWrap.style.gap = '0.5rem';

    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('aria-label', 'Rechenergebnis');
    input.placeholder = 'Ergebnis eingeben (z.B. 42 oder 0.05)...';
    input.style.flex = '1';
    input.style.padding = '0.75rem 1rem';
    input.style.background = 'var(--bg-tertiary)';
    input.style.color = '#f8fafc';
    input.style.border = '1px solid var(--border)';
    input.style.borderRadius = '8px';
    input.style.fontSize = '1.1rem';
    input.style.fontWeight = '600';

    inputWrap.appendChild(input);

    const submitBtn = document.createElement('button');
    submitBtn.className = 'btn btn-primary';
    submitBtn.classList.add('submit-answer');
    submitBtn.textContent = 'Rechenergebnis prüfen';

    submitBtn.addEventListener('click', async () => {
      if (!input.value.trim()) return;
      if (attemptPending) return;
      input.disabled = true;
      submitBtn.disabled = true;
      await submitUserAttempt(input.value.trim(), null);
    });

    container.appendChild(inputWrap);
    container.appendChild(submitBtn);
    optionsEl.appendChild(container);
  } else {
    // Active Recall, Conceptual, Application, Transfer, Error Analysis
    const container = document.createElement('div');
    container.style.display = 'flex';
    container.style.flexDirection = 'column';
    container.style.gap = '0.75rem';
    container.style.width = '100%';

    if (q.gradingCriteria && q.gradingCriteria.length > 0) {
      const criteriaBox = document.createElement('div');
      criteriaBox.style.padding = '0.6rem 0.85rem';
      criteriaBox.style.background = 'rgba(56, 189, 248, 0.08)';
      criteriaBox.style.border = '1px solid rgba(56, 189, 248, 0.25)';
      criteriaBox.style.borderRadius = '8px';
      criteriaBox.style.fontSize = '0.82rem';
      criteriaBox.style.color = '#bae6fd';
      criteriaBox.innerHTML = `<strong>Kriterien:</strong><ul style="margin: 0.2rem 0 0 1.2rem; padding: 0;">${q.gradingCriteria.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul>`;
      container.appendChild(criteriaBox);
    }

    const input = document.createElement('textarea');
    input.setAttribute('aria-label', 'Antwort in eigenen Worten');
    input.placeholder = q.type === 'ERROR_ANALYSIS'
      ? 'Finde den Fehler und formuliere die korrekte Aussage...'
      : q.type === 'TRANSFER'
      ? 'Übertrage das Konzept auf das neue Szenario...'
      : 'Formuliere deine Erklärung in eigenen Worten...';
    input.rows = 3;
    input.style.width = '100%';
    input.style.padding = '0.75rem 1rem';
    input.style.background = 'var(--bg-tertiary)';
    input.style.color = '#f8fafc';
    input.style.border = '1px solid var(--border)';
    input.style.borderRadius = '8px';
    input.style.fontSize = '0.95rem';
    input.style.fontFamily = 'inherit';
    input.style.resize = 'vertical';

    const actionsDiv = document.createElement('div');
    actionsDiv.style.display = 'flex';
    actionsDiv.style.gap = '0.75rem';

    const checkBtn = document.createElement('button');
    checkBtn.className = 'btn btn-primary';
    checkBtn.classList.add('submit-answer');
    checkBtn.textContent = 'Antwort einreichen & prüfen';

    const revealBtn = document.createElement('button');
    revealBtn.className = 'btn';
    revealBtn.style.background = 'var(--bg-tertiary)';
    revealBtn.style.color = '#cbd5e1';
    revealBtn.textContent = 'Lösung vergleichen';

    checkBtn.addEventListener('click', async () => {
      if (!input.value.trim() || attemptPending) return;
      input.disabled = true;
      checkBtn.disabled = true;
      revealBtn.disabled = true;
      await submitUserAttempt(input.value.trim(), null);
    });

    revealBtn.addEventListener('click', () => {
      input.disabled = true;
      checkBtn.disabled = true;
      revealBtn.disabled = true;
      const feedback = document.getElementById('duo-feedback-box');
      if (feedback) {
        feedback.textContent = q.explanation || q.correctAnswer
          ? `Musterlösung: ${q.explanation || q.correctAnswer}`
          : 'Für diese Frage ist keine Musterlösung hinterlegt.';
        feedback.style.display = 'block';
      }
      const next = document.getElementById('btn-duo-next');
      if (next) next.style.display = 'inline-block';
    });

    actionsDiv.appendChild(checkBtn);
    actionsDiv.appendChild(revealBtn);
    container.appendChild(input);
    container.appendChild(actionsDiv);
    optionsEl.appendChild(container);
  }
}

async function submitUserAttempt(userAnswer, triggeredElement) {
  if (attemptPending) return;
  attemptPending = true;
  const generation = learningGeneration;
  const courseId = selectedLearningCourse;
  const questionIndex = currentQuestionIndex;
  const session = currentQuizSession;
  if (currentAttemptAnswer === null) currentAttemptAnswer = String(userAnswer);
  const item = currentQuizSession.questions[currentQuestionIndex];
  const q = item.question || item;
  const feedbackEl = document.getElementById('duo-feedback-box');
  const btnNext = document.getElementById('btn-duo-next');
  const xpEl = document.getElementById('duo-xp');
  const responseTimeMs = Date.now() - questionStartTime;

  if (feedbackEl) {
    feedbackEl.style.display = 'block';
    feedbackEl.style.background = 'rgba(56, 189, 248, 0.1)';
    feedbackEl.style.border = '1px solid #38bdf8';
    feedbackEl.style.color = '#38bdf8';
    feedbackEl.textContent = 'Antwort wird geprüft…';
  }

  try {
    const res = await apiFetch('/api/learning/attempt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: session.id,
        attemptKey: currentAttemptKey,
        questionId: q.id,
        conceptId: q.conceptId,
        courseId: q.courseId || courseId,
        userId: 'user_default',
        userAnswer: currentAttemptAnswer,
        responseTimeMs,
        confidenceLevel: currentConfidenceLevel || 'confident'
      })
    });

    if (!res.ok) {
      throw new Error(`Server antwortete mit Status ${res.status}`);
    }

    const data = await res.json();
    if (generation !== learningGeneration || questionIndex !== currentQuestionIndex || session !== currentQuizSession || activeTab !== 'learning') return;
    const evaluation = data.evaluation;
    const conceptState = data.conceptState;
    const masteryDelta = data.masteryDelta ?? 0;
    const xpGain = data.xpAwarded ?? 10;

    if (data.metacognitiveStatus === 'BLINDSPOT_DETECTED') {
      detectedBlindspotsCount = (detectedBlindspotsCount || 0) + 1;
      localStorage.setItem(studyScope + 'oth_ai_blindspots_count', String(detectedBlindspotsCount));
      const bsCountEl = document.getElementById('compass-blindspot-count');
      if (bsCountEl) bsCountEl.textContent = String(detectedBlindspotsCount);
    }

    userTotalXp += xpGain;
    if (xpEl) xpEl.textContent = `${userTotalXp} XP in dieser Session`;

    sessionAttemptsLog.push({
      questionId: q.id,
      score: evaluation.score,
      conceptId: q.conceptId,
      masteryDelta
    });

    // Color button if Multiple Choice
    if (triggeredElement) {
      if (evaluation.isCorrect || evaluation.score >= 0.75) {
        triggeredElement.dataset.state = 'correct';
      } else {
        triggeredElement.dataset.state = 'incorrect';
        // Didaktisch fundiert: Zeige die richtige Lösung in Grün an, um Feedback-Diskrepanz sofort aufzulösen
        if (q.options && Array.isArray(q.options)) {
          const optBtns = document.querySelectorAll('.duo-option-btn');
          const correctOpt = q.options.find((o) => o.isCorrect);
          if (correctOpt) {
            optBtns.forEach((btn) => {
              const optText = btn.querySelector('.duo-option-text')?.textContent || '';
              if (btn.dataset.optionId === correctOpt.id || optText.trim() === correctOpt.text.trim()) {
                btn.dataset.state = 'correct';
              }
            });
          }
        }
      }
    }

    if (evaluation.score >= 0.75) {
      addGamifyXp(xpGain);
      playPracticeFeedbackSound(true);
    } else {
      if (evaluation.score < 0.25) {
        deductGamifyHeart();
      }
      playPracticeFeedbackSound(false);
    }

    // Render detailed semantic feedback
    if (feedbackEl) {
      const isFull = evaluation.score >= 0.75;
      const isPartial = evaluation.score >= 0.25 && evaluation.score < 0.75;

      const bgColor = isFull ? 'rgba(16, 185, 129, 0.15)' : isPartial ? 'rgba(245, 158, 11, 0.15)' : 'rgba(239, 68, 68, 0.15)';
      const borderColor = isFull ? '#10b981' : isPartial ? '#f59e0b' : '#ef4444';
      const textColor = isFull ? '#34d399' : isPartial ? '#fbbf24' : '#f87171';

      const scorePercent = Math.round(evaluation.score * 100);
      const masteryPercent = Math.round((conceptState?.mastery || 0) * 100);
      const deltaSign = masteryDelta >= 0 ? '+' : '';
      const deltaDisplay = `${deltaSign}${Math.round(masteryDelta * 100)}%`;
      const deltaExplanation = data.replayed
        ? 'Diese Antwort war bereits gespeichert; es wurde kein zweiter Versuch angelegt.'
        : masteryDelta > 0
        ? (masteryDelta >= 0.15 ? 'Großer Wissenszuwachs (Streak- & Fragentyp-Bonus)' : 'Wissenszuwachs verbucht')
        : (masteryDelta === 0 ? 'Wissensstand unverändert' : 'Wiederholungsbedarf im FSRS-Scheduler vermerkt');

      let feedbackHtml = `
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.25rem;">
          <strong style="color: ${textColor}; font-size: 1.05rem;">
            ${isFull ? 'Richtig!' : isPartial ? 'Teilerfolg' : 'Nicht ganz'} (${scorePercent}% Punktzahl • +${xpGain} XP)
          </strong>
          <span style="font-size: 0.8rem; background: var(--bg-primary); padding: 0.2rem 0.6rem; border-radius: 4px; color: #cbd5e1;">
            Mastery: <strong>${masteryPercent}%</strong> (${deltaDisplay})
          </span>
        </div>
        <div style="font-size: 0.75rem; color: var(--text-muted); margin-bottom: 0.4rem;">
          ${escapeHtml(deltaExplanation)}
        </div>
      `;

      if (data.metacognitiveMessage) {
        const isBlindspot = data.metacognitiveStatus === 'BLINDSPOT_DETECTED';
        const metaBg = isBlindspot ? 'rgba(255, 69, 58, 0.18)' : 'rgba(48, 209, 88, 0.12)';
        const metaBorder = isBlindspot ? '#FF453A' : '#30D158';
        feedbackHtml += `
          <div style="margin: 0.45rem 0; padding: 0.55rem 0.75rem; background: ${metaBg}; border-left: 3px solid ${metaBorder}; border-radius: 6px; font-size: 0.82rem; color: #f8fafc; line-height: 1.45;">
            ${escapeHtml(data.metacognitiveMessage)}
          </div>
        `;
      }

      if (evaluation.strengths && evaluation.strengths.length > 0) {
        feedbackHtml += `
          <div style="margin-bottom: 0.4rem; font-size: 0.85rem; color: #86efac;">
            <strong>Stärken:</strong> ${escapeHtml(evaluation.strengths.join('; '))}
          </div>
        `;
      }

      if (evaluation.missingPoints && evaluation.missingPoints.length > 0) {
        feedbackHtml += `
          <div style="margin-bottom: 0.4rem; font-size: 0.85rem; color: #fde047;">
            <strong>Fehlende Punkte:</strong> ${escapeHtml(evaluation.missingPoints.join('; '))}
          </div>
        `;
      }

      const explanation = evaluation.feedback || q.explanation || q.correctAnswer || '';
      if (explanation) {
        feedbackHtml += `
          <div style="margin-top: 0.5rem; font-size: 0.92rem; color: #f1f5f9; line-height: 1.5; border-top: 1px solid rgba(255, 255, 255, 0.1); padding-top: 0.5rem;">
            <strong>Erklärung:</strong> ${escapeHtml(explanation)}
          </div>
        `;
      }

      if (!isFull) {
        feedbackHtml += `
          <div style="margin-top: 0.65rem; display: flex; gap: 0.5rem; flex-wrap: wrap;">
            <button type="button" class="btn btn-secondary" id="btn-feedback-open-tutor" style="font-size: 0.76rem; padding: 0.3rem 0.75rem; border-color: rgba(191, 90, 242, 0.5); color: #BF5AF2;">
              🧠 Warum war das falsch? Mit meiner Lern-DNA erklären
            </button>
            <button type="button" class="btn btn-secondary" id="btn-feedback-open-feynman" style="font-size: 0.76rem; padding: 0.3rem 0.75rem; border-color: rgba(48, 209, 88, 0.5); color: #30D158;">
              🎙️ Jetzt per Feynman-Methode festigen (+50 XP)
            </button>
          </div>
        `;
      }

      feedbackEl.style.background = bgColor;
      feedbackEl.style.border = `1px solid ${borderColor}`;
      feedbackEl.innerHTML = feedbackHtml;
      feedbackEl.classList.remove('quiz-feedback-enter');
      void feedbackEl.offsetWidth;
      feedbackEl.classList.add('quiz-feedback-enter');

      feedbackEl.querySelector('#btn-feedback-open-tutor')?.addEventListener('click', () => {
        triggerSocraticTutor('Erkläre mir bitte anschaulich, warum meine Antwort nicht ganz richtig war und worauf es in der Klausur ankommt.');
      });
      feedbackEl.querySelector('#btn-feedback-open-feynman')?.addEventListener('click', () => {
        const fb = document.getElementById('duo-feynman-box');
        if (fb) {
          fb.style.display = 'block';
          document.getElementById('duo-feynman-textarea')?.focus();
        }
      });
    }

    // Refresh exam readiness widget
    loadCourseReadiness(courseId);

    if (btnNext) btnNext.style.display = 'inline-block';
  } catch (err) {
    if (generation !== learningGeneration || session !== currentQuizSession || activeTab !== 'learning') return;
    console.error('Error submitting attempt:', err);
    if (feedbackEl) {
      feedbackEl.style.background = 'rgba(239, 68, 68, 0.15)';
      feedbackEl.style.border = '1px solid #ef4444';
      feedbackEl.style.color = '#f87171';
      feedbackEl.textContent = `Verbindung zur Auswertung fehlgeschlagen: ${err.message || String(err)}. Deine Antwort bleibt erhalten.`;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn btn-primary';
      retry.textContent = 'Erneut versuchen';
      retry.style.marginTop = '.75rem';
      retry.addEventListener('click', () => submitUserAttempt(currentAttemptAnswer, triggeredElement));
      feedbackEl.appendChild(document.createElement('br'));
      feedbackEl.appendChild(retry);
    }
    if (btnNext) btnNext.style.display = 'none';
  } finally {
    if (generation === learningGeneration) attemptPending = false;
  }
}

const btnDuoNext = document.getElementById('btn-duo-next');
if (btnDuoNext) {
  btnDuoNext.addEventListener('click', () => {
    currentQuestionIndex++;
    renderCurrentQuizQuestion();
  });
}

document.addEventListener('keydown', (event) => {
  if (activeTab !== 'learning' || attemptPending) return;
  const target = event.target;
  if (target instanceof HTMLElement && target.closest('button')) return;
  const typing = target instanceof HTMLElement &&
    (target.matches('input, textarea, select') || target.isContentEditable);
  if (typing) {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      document.querySelector('#duo-options-grid .submit-answer:not(:disabled)')?.click();
    }
    return;
  }
  if (/^[1-4]$/.test(event.key) && btnDuoNext?.style.display === 'none') {
    document.querySelectorAll('#duo-options-grid .quiz-option:not(:disabled)')[Number(event.key) - 1]?.click();
  } else if (event.key === 'Enter' && btnDuoNext?.style.display !== 'none') {
    btnDuoNext.click();
  }
});

// ----------------------------------------------------------------------------
// AI Settings & Provider Management Controller
// ----------------------------------------------------------------------------
let confirmedProvider = 'google';
let aiStatusGeneration = 0;
let providerSwitchPending = false;

async function loadAiSettings() {
  const generation = ++aiStatusGeneration;
  const statusBadge = document.getElementById('ai-active-status-badge');
  const statusText = document.getElementById('ai-health-status-text');
  const fastEl = document.getElementById('ai-model-fast');
  const stdEl = document.getElementById('ai-model-standard');
  const deepEl = document.getElementById('ai-model-deep');

  const reqEl = document.getElementById('ai-usage-requests');
  const inTokEl = document.getElementById('ai-usage-input-tokens');
  const outTokEl = document.getElementById('ai-usage-output-tokens');
  const costEl = document.getElementById('ai-usage-cost');

  try {
    const res = await apiFetch('/api/ai/status');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (generation !== aiStatusGeneration) return;

    const provider = data.activeProvider || 'google';
    confirmedProvider = provider;
    const importNotice = document.getElementById('import-provider-notice');
    if (importNotice) {
      importNotice.textContent = provider === 'google'
        ? 'Google Gemini ist gewählt: Material wird zur Cloud-Analyse übertragen; API-Kosten können entstehen.'
        : 'Ollama ist gewählt: Die Analyse läuft lokal auf diesem Gerät.';
    }
    const health = data.health || {};
    const usage = data.usage || {};
    const profiles = data.profiles || {};

    // Update Radio Selection
    const radio = [...document.querySelectorAll('input[name="ai-provider-radio"]')]
      .find((input) => input.value === provider);
    if (radio) radio.checked = true;

    // Update Profiles
    if (fastEl) fastEl.textContent = profiles.FAST || '--';
    if (stdEl) stdEl.textContent = profiles.STANDARD || '--';
    if (deepEl) deepEl.textContent = profiles.DEEP || '--';

    // Update Gemini Key Status Card
    const geminiKeyBadge = document.getElementById('gemini-key-status-badge');
    const geminiMaskedDisplay = document.getElementById('gemini-masked-key-display');
    const geminiModelSelect = document.getElementById('select-gemini-model');

    if (geminiMaskedDisplay) {
      geminiMaskedDisplay.textContent = data.googleKeyMasked || 'NOT_CONFIGURED';
      geminiMaskedDisplay.style.color = data.googleKeyConfigured ? '#34d399' : '#94a3b8';
    }
    if (geminiKeyBadge) {
      if (data.googleKeyConfigured) {
        geminiKeyBadge.textContent = 'Aktiv & Gespeichert (.env)';
        geminiKeyBadge.style.background = 'rgba(48, 209, 88, 0.12)';
        geminiKeyBadge.style.color = '#34d399';
      } else {
        geminiKeyBadge.textContent = 'Kein Schlüssel hinterlegt';
        geminiKeyBadge.style.background = 'rgba(255, 159, 10, 0.12)';
        geminiKeyBadge.style.color = '#fbbf24';
      }
    }
    if (geminiModelSelect && data.preferredModel) {
      if (![...geminiModelSelect.options].some(o => o.value === data.preferredModel)) {
        geminiModelSelect.add(new Option(data.preferredModel,data.preferredModel));
      }
      geminiModelSelect.value = data.preferredModel;
    }

    // Update Status Badge
    if (statusBadge) {
      if (health.ok) {
        statusBadge.textContent = `${provider.toUpperCase()}: Verbunden`;
        statusBadge.style.background = 'rgba(16, 185, 129, 0.2)';
        statusBadge.style.color = '#34d399';
      } else if (health.error && health.error.includes('API Key')) {
        statusBadge.textContent = 'Kein API Key (GEMINI_API_KEY)';
        statusBadge.style.background = 'rgba(245, 158, 11, 0.2)';
        statusBadge.style.color = '#fbbf24';
      } else {
        statusBadge.textContent = `Offline (${health.error ? health.error.slice(0, 30) : 'Fehler'})`;
        statusBadge.style.background = 'rgba(239, 68, 68, 0.2)';
        statusBadge.style.color = '#f87171';
      }
    }

    if (statusText) {
      statusText.textContent = health.ok
        ? `Aktiv (${health.latencyMs ?? 0}ms Latenz)`
        : (health.error || 'Verbindung fehlgeschlagen');
      statusText.style.color = health.ok ? '#22c55e' : '#f87171';
    }

    // Update Topbar Indicator
    const topbarProviderName = document.getElementById('topbar-provider-name');
    const topbarHealthDot = document.getElementById('topbar-health-dot');
    if (topbarProviderName) {
      topbarProviderName.textContent = health.ok ? provider.toUpperCase() : 'KI einrichten';
    }
    if (topbarHealthDot) {
      topbarHealthDot.style.background = health.ok ? '#10b981' : (health.error && health.error.includes('API Key') ? '#f59e0b' : '#ef4444');
    }

    // Update Usage
    if (reqEl) reqEl.textContent = usage.totalRequests ?? 0;
    if (inTokEl) inTokEl.textContent = (usage.totalInputTokens ?? 0).toLocaleString();
    if (outTokEl) outTokEl.textContent = (usage.totalOutputTokens ?? 0).toLocaleString();
    if (costEl) costEl.textContent = usage.formattedCost || `$${(usage.totalEstimatedCostUsd ?? 0).toFixed(2)}`;
    loadMoodleStatus().catch(() => {});
  } catch (err) {
    if (generation !== aiStatusGeneration) return;
    if (statusBadge) {
      statusBadge.textContent = 'API Server unerreichbar';
      statusBadge.style.background = 'rgba(239, 68, 68, 0.2)';
      statusBadge.style.color = '#f87171';
    }
    if (statusText) statusText.textContent = 'Backend nicht erreichbar. Status aktualisieren, sobald die Verbindung wiederhergestellt ist.';
    if (reqEl) reqEl.textContent = '–';
    if (inTokEl) inTokEl.textContent = '–';
    if (outTokEl) outTokEl.textContent = '–';
    if (costEl) costEl.textContent = '–';
    const importNotice = document.getElementById('import-provider-notice');
    if (importNotice) importNotice.textContent = 'KI-Status nicht verfügbar. Bitte Backend-Verbindung prüfen.';
  }
}

// Diagnostics Export Button
const btnExportDiagnostics = document.getElementById('btn-export-diagnostics');
if (btnExportDiagnostics) {
  btnExportDiagnostics.addEventListener('click', async () => {
    try {
      btnExportDiagnostics.disabled = true;
      btnExportDiagnostics.textContent = 'Exportiere Diagnose...';
      const res = await apiFetch('/api/diagnostics/export');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `university-ai-diagnostics-${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('Systemdiagnose erfolgreich exportiert.', 'success');
    } catch (err) {
      showToast(`Fehler beim Exportieren der Diagnose: ${err.message}`, 'error');
    } finally {
      btnExportDiagnostics.disabled = false;
      btnExportDiagnostics.textContent = 'Diagnose exportieren (JSON)';
    }
  });
}

// Provider radio buttons change listener
document.querySelectorAll('input[name="ai-provider-radio"]').forEach((radio) => {
  radio.addEventListener('change', async (e) => {
    if (providerSwitchPending) return;
    providerSwitchPending = true;
    ++aiStatusGeneration;
    const selectedProvider = e.target.value;
    const radios = [...document.querySelectorAll('input[name="ai-provider-radio"]')];
    radios.forEach((input) => { input.disabled = true; });
    const statusText = document.getElementById('ai-health-status-text');
    if (statusText) statusText.textContent = `Wechsle zu ${selectedProvider}…`;
    try {
      const res = await apiFetch('/api/ai/provider', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: selectedProvider }),
      });
      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        throw new Error(error.error || `HTTP ${res.status}`);
      }
      const result = await res.json();
      confirmedProvider = result.activeProvider;
      await loadAiSettings();
    } catch (err) {
      console.error('Failed to change provider:', err);
      const previous = radios.find((input) => input.value === confirmedProvider);
      if (previous) previous.checked = true;
      if (statusText) statusText.textContent = `Provider-Wechsel fehlgeschlagen: ${err.message}`;
    } finally {
      radios.forEach((input) => { input.disabled = false; });
      providerSwitchPending = false;
    }
  });
});

const btnRefreshAi = document.getElementById('btn-refresh-ai-status');
if (btnRefreshAi) {
  btnRefreshAi.addEventListener('click', () => {
    if (providerSwitchPending) return;
    loadAiSettings();
  });
}

// ----------------------------------------------------------------------------
// Google Gemini API Key Management
// ----------------------------------------------------------------------------
const btnToggleKeyVis = document.getElementById('btn-toggle-key-visibility');
const inputGeminiKey = document.getElementById('input-gemini-key');
if (btnToggleKeyVis && inputGeminiKey) {
  btnToggleKeyVis.addEventListener('click', () => {
    const isPassword = inputGeminiKey.type === 'password';
    inputGeminiKey.type = isPassword ? 'text' : 'password';
    btnToggleKeyVis.innerHTML = isPassword
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-.722-3.25"/><path d="M2 8a10.645 10.645 0 0 0 20 0"/><path d="m20 15-1.726-2.05"/><path d="m4 15 1.726-2.05"/><path d="m9 18 .722-3.25"/></svg>'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
  });
}

const btnSaveGeminiKey = document.getElementById('btn-save-gemini-key');
const geminiFeedback = document.getElementById('gemini-key-feedback');
if (btnSaveGeminiKey) {
  btnSaveGeminiKey.addEventListener('click', async () => {
    const apiKey = inputGeminiKey ? inputGeminiKey.value.trim() : '';
    const preferredModel = document.getElementById('select-gemini-model')?.value || 'gemini-helium';

    if (!apiKey) {
      if (geminiFeedback) {
        geminiFeedback.style.display = 'block';
        geminiFeedback.style.background = 'rgba(255, 69, 58, 0.12)';
        geminiFeedback.style.color = '#ff5247';
        geminiFeedback.style.border = '1px solid rgba(255, 69, 58, 0.35)';
        geminiFeedback.textContent = 'Bitte gib deinen Google Gemini API-Schlüssel ein (z. B. AIzaSy...).';
      }
      showToast('Bitte gib einen API-Schlüssel ein.', 'warning');
      return;
    }

    try {
      btnSaveGeminiKey.disabled = true;
      btnSaveGeminiKey.textContent = 'Validiere Verbindung mit Google...';
      if (geminiFeedback) geminiFeedback.style.display = 'none';

      const res = await apiFetch('/api/ai/key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey, preferredModel }),
      });

      const result = await res.json().catch(() => ({}));

      if (!res.ok) {
        throw new Error(result.error || `HTTP ${res.status}`);
      }

      if (inputGeminiKey) inputGeminiKey.value = '';
      if (geminiFeedback) {
        geminiFeedback.style.display = 'block';
        geminiFeedback.style.background = 'rgba(48, 209, 88, 0.12)';
        geminiFeedback.style.color = '#34d399';
        geminiFeedback.style.border = '1px solid rgba(48, 209, 88, 0.35)';
        geminiFeedback.textContent = `Schlüssel erfolgreich validiert (${result.latencyMs ?? 0}ms Latenz) & gespeichert! Modell: ${result.preferredModel}`;
      }

      showToast(`Google API-Schlüssel erfolgreich validiert (${result.latencyMs ?? 0}ms) & gespeichert.`, 'success');
      await loadAiSettings();
    } catch (err) {
      console.error('Failed to save Gemini API key:', err);
      if (geminiFeedback) {
        geminiFeedback.style.display = 'block';
        geminiFeedback.style.background = 'rgba(255, 69, 58, 0.12)';
        geminiFeedback.style.color = '#ff5247';
        geminiFeedback.style.border = '1px solid rgba(255, 69, 58, 0.35)';
        geminiFeedback.textContent = `Validierung fehlgeschlagen: ${err.message}`;
      }
      showToast(`Validierung fehlgeschlagen: ${err.message}`, 'error');
    } finally {
      btnSaveGeminiKey.disabled = false;
      btnSaveGeminiKey.textContent = 'Schlüssel speichern & Verbindung testen';
    }
  });
}

const btnDeleteGeminiKey = document.getElementById('btn-delete-gemini-key');
if (btnDeleteGeminiKey) {
  btnDeleteGeminiKey.addEventListener('click', async () => {
    const confirmed = await showConfirmModal({
      title: 'Google API-Schlüssel entfernen',
      subtitle: 'Lokale Konfiguration (.env)',
      message: 'Möchtest du den gespeicherten Google API-Key wirklich aus der lokalen .env-Datei entfernen? Ohne Schlüssel können keine Vorlesungsanalysen über Google ausgeführt werden.',
      confirmText: 'Schlüssel löschen',
      cancelText: 'Abbrechen',
      isDanger: true,
    });
    if (!confirmed) return;

    try {
      btnDeleteGeminiKey.disabled = true;
      const res = await apiFetch('/api/ai/key', { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      if (geminiFeedback) {
        geminiFeedback.style.display = 'block';
        geminiFeedback.style.background = 'rgba(255, 159, 10, 0.12)';
        geminiFeedback.style.color = '#fbbf24';
        geminiFeedback.style.border = '1px solid rgba(255, 159, 10, 0.35)';
        geminiFeedback.textContent = 'Google API-Schlüssel wurde sicher entfernt.';
      }

      showToast('Google API-Schlüssel wurde entfernt.', 'info');
      await loadAiSettings();
    } catch (err) {
      showToast(`Fehler beim Entfernen des Schlüssels: ${err.message}`, 'error');
    } finally {
      btnDeleteGeminiKey.disabled = false;
    }
  });
}

// ----------------------------------------------------------------------------
// Courses Overview Loader
// ----------------------------------------------------------------------------
async function loadCoursesList() {
  const container = document.querySelector('#tab-courses .courses-grid-view') || document.querySelector('#tab-courses .card > div:last-child');
  if (!container) return;

  container.innerHTML = `
    <div class="skeleton-card"><div class="skeleton skeleton-title"></div><div class="skeleton skeleton-text"></div><div class="skeleton skeleton-text" style="width: 75%;"></div></div>
    <div class="skeleton-card"><div class="skeleton skeleton-title"></div><div class="skeleton skeleton-text"></div><div class="skeleton skeleton-text" style="width: 75%;"></div></div>
  `;

  try {
    const res = await apiFetch('/api/courses');
    if (!res.ok) {
      container.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 2rem; color: #ff5247;">
          <p>Fächer konnten nicht vom Server geladen werden (HTTP ${res.status}).</p>
        </div>
      `;
      showToast('Fächer konnten nicht geladen werden.', 'error');
      return;
    }
    const courses = await res.json();

    if (courses.length === 0) {
      container.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 2rem;">
          <p style="color: var(--text-muted); margin-bottom: 1rem;">Noch keine Fächer angelegt.</p>
          <button class="btn btn-primary" id="btn-empty-course-import">Jetzt erstes Fach anlegen & Material importieren</button>
        </div>
      `;
      container.querySelector('#btn-empty-course-import')?.addEventListener('click', () => switchToTab('import'));
      return;
    }

    const cardsHtml = courses
      .map((c, index) => {
        const examDate = c.exam?.examDate || 'Offen';
        const targetGrade = c.exam?.targetGrade ? `Ziel ${c.exam.targetGrade}` : 'Ziel offen';
        const readinessPct = c.readinessPercentage ?? 0;
        const coveragePct = c.coveragePercentage ?? 0;
        const readinessOffset = Math.round(113 * (1 - readinessPct / 100));
        const coverageOffset = Math.round(113 * (1 - coveragePct / 100));
        const accent = getCourseAccent(`${c.code || ''} ${c.name || ''}`);
        const initials = (c.name || c.code || 'F')
          .split(/\s+/)
          .filter((w) => w.length > 1)
          .slice(0, 2)
          .map((w) => w[0].toUpperCase())
          .join('');
        return `
          <article class="course-tile" style="--course-accent:${accent.color}; --course-end:${accent.end || accent.color}; --course-subtle:${accent.subtle}; --course-border:${accent.border}; --course-text:${accent.text};">
            <div class="course-tile-banner">
              <div class="course-tile-banner-top">
                <span class="course-tile-code">${escapeHtml(c.code)}</span>
                <span class="course-tile-exam">${escapeHtml(examDate)}</span>
              </div>
              <div class="course-tile-banner-body">
                <div class="course-tile-monogram">${escapeHtml(initials)}</div>
                <div style="min-width:0; flex:1;">
                  <h3 class="course-tile-name">${escapeHtml(c.name)}</h3>
                  <p class="course-tile-prof">${escapeHtml(c.professor || 'Kursleitung optional')}</p>
                </div>
              </div>
            </div>
            <div class="course-tile-body">
              <div class="course-tile-metrics">
                <div class="course-tile-metric">
                  <div class="course-mini-ring">
                    <svg viewBox="0 0 44 44">
                      <circle cx="22" cy="22" r="18" fill="none" stroke="rgba(0,0,0,0.08)" stroke-width="4.5"/>
                      <circle cx="22" cy="22" r="18" fill="none" stroke="${accent.color}" stroke-width="4.5" stroke-dasharray="113" stroke-dashoffset="${readinessOffset}" stroke-linecap="round"/>
                    </svg>
                    <span>${readinessPct}%</span>
                  </div>
                  <div>
                    <div class="metric-k">Readiness</div>
                    <div class="metric-v">${escapeHtml(targetGrade)}</div>
                  </div>
                </div>
                <div class="course-tile-metric">
                  <div class="course-mini-ring">
                    <svg viewBox="0 0 44 44">
                      <circle cx="22" cy="22" r="18" fill="none" stroke="rgba(0,0,0,0.08)" stroke-width="4.5"/>
                      <circle cx="22" cy="22" r="18" fill="none" stroke="${accent.end || accent.color}" stroke-width="4.5" stroke-dasharray="113" stroke-dashoffset="${coverageOffset}" stroke-linecap="round"/>
                    </svg>
                    <span>${coveragePct}%</span>
                  </div>
                  <div>
                    <div class="metric-k">Stoff</div>
                    <div class="metric-v">${c.conceptsCount ?? 0} Konzepte</div>
                  </div>
                </div>
              </div>
              <div class="course-tile-actions">
                <button class="course-tile-cta" data-course-index="${index}" data-action="learn">Jetzt lernen →</button>
                <button class="btn btn-secondary" data-course-index="${index}" data-action="import" style="font-size: 0.8rem; padding: 0.5rem 0.85rem;">Material</button>
              </div>
            </div>
          </article>
        `;
      })
      .join('');

    const addCardHtml = `
      <div class="course-tile course-tile-add" id="btn-add-course-card">
        <div class="course-tile-add-plus">+</div>
        <div style="font-size: 0.96rem; font-weight: 700; color: var(--text-primary);">Neues Fach anlegen</div>
        <div style="font-size: 0.78rem; color: var(--text-secondary); margin-top: 0.2rem;">Modul &amp; Folien hinzufügen</div>
      </div>
    `;

    container.innerHTML = cardsHtml + addCardHtml;
    container.querySelector('#btn-add-course-card')?.addEventListener('click', () => {
      switchToTab('import');
      const form = document.getElementById('new-course-form-card');
      if (form) form.style.display = 'block';
    });
    container.querySelectorAll('button[data-action]').forEach((button) => {
      const course = courses[Number(button.dataset.courseIndex)];
      if (!course) return;
      button.addEventListener('click', () => {
        if (button.dataset.action === 'learn') startLearningForCourse(course.id);
        else openImportForCourse(course.id);
      });
    });
  } catch (err) {
    console.error('loadCoursesList error:', err);
    container.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 2rem; color: #ff5247;">
        <p>Verbindungsfehler beim Laden der Fächer: ${escapeHtml(err.message)}</p>
      </div>
    `;
    showToast(`Verbindungsfehler: ${err.message}`, 'error');
  }
}

function startLearningForCourse(courseId) {
  selectedLearningCourse = courseId;
  switchToTab('learning');
}

function openImportForCourse(courseId) {
  currentImportCourseId = courseId;
  switchToTab('import');
}

// ----------------------------------------------------------------------------
// Kursmaterial Import & Pipeline Controller
// ----------------------------------------------------------------------------
let currentImportCourseId = null;
let activeImportJobId = null;
let importJobPollTimer = null;
let importPollGeneration = 0;
let importDocumentsGeneration = 0;
let importCoursesGeneration = 0;
let importStatsGeneration = 0;
let importCanAnalyze = false;

async function loadImportScreen() {
  hideImportJobViews();
  await loadImportCourses();
}

async function loadImportCourses() {
  const selectEl = document.getElementById('import-course-select');
  if (!selectEl) return;
  const generation = ++importCoursesGeneration;

  try {
    const res = await apiFetch('/api/courses');
    if (!res.ok) throw new Error('Fehler beim Laden der Kurse');
    const courses = await res.json();
    if (generation !== importCoursesGeneration || activeTab !== 'import') return;

    selectEl.innerHTML = '';
    if (courses.length === 0) {
      selectEl.innerHTML = '<option value="">Keine Kurse vorhanden - Bitte erstelle einen Kurs</option>';
      currentImportCourseId = null;
      updateImportCourseStats(null);
      loadImportDocuments(null);
      hideImportJobViews();
      return;
    }

    courses.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = `${c.name} (${c.code})${c.professor ? ` - ${c.professor}` : ''}`;
      selectEl.appendChild(opt);
    });

    if (!currentImportCourseId || !courses.some((c) => c.id === currentImportCourseId)) {
      currentImportCourseId = courses[0].id;
    }
    selectEl.value = currentImportCourseId;

    const activeCourse = courses.find((c) => c.id === currentImportCourseId);
    updateImportCourseStats(activeCourse);
    await loadImportDocuments(currentImportCourseId);
    if (generation === importCoursesGeneration) await loadLatestImportJob(currentImportCourseId);
  } catch (err) {
    if (generation !== importCoursesGeneration) return;
    console.error('loadImportCourses error:', err);
    selectEl.innerHTML = '<option value="">Fehler beim Laden der Kurse</option>';
  }
}

async function updateImportCourseStats(course) {
  const generation = ++importStatsGeneration;
  const docEl = document.getElementById('stat-doc-count');
  const conEl = document.getElementById('stat-concept-count');
  const queEl = document.getElementById('stat-question-count');

  if (docEl) docEl.textContent = `${course?.documentsCount ?? 0} Dokumente`;
  if (conEl) conEl.textContent = `${course?.conceptsCount ?? 0} Konzepte`;
  if (queEl) queEl.textContent = `${course?.questionsCount ?? 0} Fragen`;

  if (course?.id) {
    try {
      const res = await apiFetch(`/api/courses/${encodeURIComponent(course.id)}/quality-report`);
      if (res.ok) {
        const report = await res.json();
        if (generation !== importStatsGeneration || course.id !== currentImportCourseId || activeTab !== 'import') return;
        const verdictBox = document.getElementById('import-quality-verdict-box');
        const verdictBadge = document.getElementById('quality-verdict-badge');
        const verdictRec = document.getElementById('quality-verdict-recommendation');
        const statCoverage = document.getElementById('quality-stat-coverage');
        const statScore = document.getElementById('quality-stat-score');
        if (report && verdictBadge) {
          if (report.recommendedNextAction === 'READY_TO_LEARN') {
            verdictBadge.textContent = 'Bereit zum Lernen';
            verdictBadge.style.color = '#10b981';
            if (verdictBox) verdictBox.style.borderColor = 'rgba(16, 185, 129, 0.4)';
            verdictRec.textContent = 'Alle Qualitätsprüfungen bestanden. Fragen sind mit dem Vorlesungsmaterial verankert.';
          } else if (report.recommendedNextAction === 'NEED_MORE_MATERIAL') {
            verdictBadge.textContent = 'Mehr Material empfohlen';
            verdictBadge.style.color = '#f59e0b';
            if (verdictBox) verdictBox.style.borderColor = 'rgba(245, 158, 11, 0.4)';
            verdictRec.textContent = 'Wenige Fragen oder lückenhafte Quellenbelege. Lade weitere Unterlagen hoch.';
          } else {
            verdictBadge.textContent = 'Import unbrauchbar';
            verdictBadge.style.color = '#ef4444';
            if (verdictBox) verdictBox.style.borderColor = 'rgba(239, 68, 68, 0.4)';
            verdictRec.textContent = 'Keine verwertbaren Konzepte extrahiert oder Analyse fehlgeschlagen.';
          }

          if (statCoverage) statCoverage.textContent = `${Math.round((report.sourceCoverage || 0) * 100)}%`;
          if (statScore) statScore.textContent = `${Math.round((report.averageQuestionQuality || 0) * 100)}/100`;
        }
      }
    } catch (_) {}
  }
}

// Course Select Change
const importCourseSelect = document.getElementById('import-course-select');
if (importCourseSelect) {
  importCourseSelect.addEventListener('change', async (e) => {
    currentImportCourseId = e.target.value;
    ++importCoursesGeneration;
    stopJobPolling();
    hideImportJobViews();
    if (currentImportCourseId) {
      const courseId = currentImportCourseId;
      try {
        const res = await apiFetch('/api/courses');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const courses = await res.json();
        if (courseId !== currentImportCourseId) return;
        updateImportCourseStats(courses.find((c) => c.id === courseId));
        await loadImportDocuments(courseId);
        if (courseId === currentImportCourseId) await loadLatestImportJob(courseId);
      } catch (error) {
        console.error('Course switch failed:', error);
      }
    }
  });
}

// New Course Toggle & Submit
const btnToggleNewCourse = document.getElementById('btn-toggle-new-course');
const newCourseFormCard = document.getElementById('new-course-form-card');
const btnCancelNewCourse = document.getElementById('btn-cancel-new-course');
const btnSubmitNewCourse = document.getElementById('btn-submit-new-course');

if (btnToggleNewCourse && newCourseFormCard) {
  btnToggleNewCourse.addEventListener('click', () => {
    const isHidden = newCourseFormCard.style.display === 'none';
    newCourseFormCard.style.display = isHidden ? 'block' : 'none';
    if (isHidden) {
      document.getElementById('new-course-name')?.focus();
    }
  });
}

if (btnCancelNewCourse && newCourseFormCard) {
  btnCancelNewCourse.addEventListener('click', () => {
    newCourseFormCard.style.display = 'none';
  });
}

if (btnSubmitNewCourse) {
  btnSubmitNewCourse.addEventListener('click', async () => {
    const name = document.getElementById('new-course-name')?.value.trim();
    const code = document.getElementById('new-course-code')?.value.trim();
    const professor = document.getElementById('new-course-prof')?.value.trim();
    const semester = document.getElementById('new-course-sem')?.value.trim() || String(new Date().getFullYear());

    if (!name) {
      showToast('Bitte gib einen Kursnamen ein.', 'warning');
      return;
    }

    try {
      btnSubmitNewCourse.disabled = true;
      btnSubmitNewCourse.textContent = 'Erstelle...';

      const res = await apiFetch('/api/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, code, professor, semester }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Fehler ${res.status}`);
      }

      const created = await res.json();
      stopJobPolling();
      hideImportJobViews();
      currentImportCourseId = created.id;

      document.getElementById('new-course-name').value = '';
      document.getElementById('new-course-code').value = '';
      document.getElementById('new-course-prof').value = '';
      newCourseFormCard.style.display = 'none';

      await loadImportCourses();
      showToast(`Kurs „${created.name}“ erfolgreich angelegt.`, 'success');
    } catch (err) {
      showToast(`Fehler beim Erstellen des Kurses: ${err.message}`, 'error');
    } finally {
      btnSubmitNewCourse.disabled = false;
      btnSubmitNewCourse.textContent = 'Kurs speichern';
    }
  });
}

// Load Documents for selected course
async function loadImportDocuments(courseId) {
  const container = document.getElementById('import-documents-container');
  if (!container) return;
  const generation = ++importDocumentsGeneration;
  const badgeDoc = document.getElementById('badge-doc-count');

  if (!courseId) {
    importCanAnalyze = false;
    if (btnTriggerImportJob) btnTriggerImportJob.disabled = true;
    if (badgeDoc) badgeDoc.textContent = '0 Dateien';
    container.innerHTML = '<div style="font-size: 0.85rem; color: var(--text-muted); font-style: italic; padding: 0.5rem;">Kein Kurs ausgewählt.</div>';
    loadCourseQuestionsList(null);
    return;
  }

  try {
    const res = await apiFetch(`/api/courses/${encodeURIComponent(courseId)}/documents`);
    if (!res.ok) throw new Error('Fehler beim Laden der Dokumente');
    const data = await res.json();
    if (generation !== importDocumentsGeneration || courseId !== currentImportCourseId || activeTab !== 'import') return;
    const docs = Array.isArray(data) ? data : (data.documents || []);
    importCanAnalyze = docs.some((doc) => doc.status === 'EXTRACTED');
    if (btnTriggerImportJob) btnTriggerImportJob.disabled = !importCanAnalyze;

    if (badgeDoc) badgeDoc.textContent = `${docs.length} ${docs.length === 1 ? 'Datei' : 'Dateien'}`;

    if (docs.length === 0) {
      container.innerHTML = '<div style="font-size: 0.85rem; color: var(--text-muted); font-style: italic; padding: 0.5rem;">Noch keine Dokumente hochgeladen. Ziehe Dateien in das Feld oben oder gib eine Übung ein.</div>';
    } else {
      container.innerHTML = docs
        .map((d) => {
          const isPdf = (d.mimeType || '').includes('pdf') || d.filename.toLowerCase().endsWith('.pdf');
          const isJson = (d.mimeType || '').includes('json') || d.filename.toLowerCase().endsWith('.json');
          const isExercise = d.filename.startsWith('Uebung_');
          const icon = isExercise ? 'Übung' : isPdf ? 'PDF' : isJson ? 'Transkript' : 'Notizen';

          const statusColor =
            d.status === 'EXTRACTED' ? '#10b981' : d.status === 'WARNING' ? '#f59e0b' : '#ef4444';
          const statusLabel =
            d.status === 'EXTRACTED' ? 'Bereit zur Analyse' : d.status === 'WARNING' ? 'Prüfen' : 'Fehler';

          const warningHtml = d.warning
            ? `<div style="font-size: 0.78rem; color: #f59e0b; margin-top: 0.3rem;">Hinweis: ${escapeHtml(d.warning)}</div>`
            : '';

          const metaInfo = [
            d.pageCount ? `${d.pageCount} Seiten` : null,
            d.textExtracted ? `${d.textExtracted.length.toLocaleString()} Zeichen` : null,
            d.importedAt ? new Date(d.importedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null,
          ].filter(Boolean).join(' • ');

          return `
            <div style="background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; padding: 0.85rem 1rem;">
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.75rem;">
                <div style="display: flex; align-items: center; gap: 0.75rem; min-width: 0;">
                  <span class="signal-tag" style="background: rgba(59, 130, 246, 0.15); color: #60a5fa; padding: 0.2rem 0.5rem; font-size: 0.75rem;">
                    ${icon}
                  </span>
                  <div style="min-width: 0;">
                    <div style="font-weight: 600; color: #f8fafc; font-size: 0.9rem; word-break: break-all;">
                      ${escapeHtml(d.filename)}
                    </div>
                    <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 0.15rem;">
                      ${escapeHtml(metaInfo)}
                    </div>
                  </div>
                </div>
                <span class="status-badge" style="background: rgba(255,255,255,0.05); color: ${statusColor}; font-size: 0.75rem; padding: 0.2rem 0.5rem; border: 1px solid ${statusColor}40;">
                  ${statusLabel}
                </span>
              </div>
              ${warningHtml}
            </div>
          `;
        })
        .join('');
    }

    // Always load questions list concurrently
    await loadCourseQuestionsList(courseId);
  } catch (err) {
    if (generation !== importDocumentsGeneration || courseId !== currentImportCourseId) return;
    console.error('loadImportDocuments error:', err);
    importCanAnalyze = false;
    if (btnTriggerImportJob) btnTriggerImportJob.disabled = true;
    container.innerHTML = '<div style="color: #ef4444; font-size: 0.85rem;">Fehler beim Laden der Dokumentenliste.</div>';
  }
}

// Load Questions List for course
async function loadCourseQuestionsList(courseId) {
  const container = document.getElementById('course-questions-container');
  const badgeEl = document.getElementById('badge-question-count');
  if (!container) return;

  if (!courseId) {
    if (badgeEl) badgeEl.textContent = '0 Fragen';
    container.innerHTML = '<div style="font-size: 0.82rem; color: var(--text-muted); font-style: italic; padding: 0.5rem;">Kein Kurs ausgewählt.</div>';
    return;
  }

  try {
    const res = await apiFetch(`/api/courses/${encodeURIComponent(courseId)}/questions`);
    if (!res.ok) throw new Error('Fehler beim Laden der Fragen');
    const data = await res.json();
    const questions = Array.isArray(data) ? data : (data.questions || []);

    if (badgeEl) badgeEl.textContent = `${questions.length} ${questions.length === 1 ? 'Frage' : 'Fragen'}`;

    if (questions.length === 0) {
      container.innerHTML = `
        <div style="font-size: 0.82rem; color: var(--text-muted); font-style: italic; padding: 0.5rem;">
          Noch keine Prüfungsfragen für diesen Kurs vorhanden. Tippe oben eine Übungsaufgabe ein oder klicke auf „Kurs analysieren“.
        </div>
      `;
      return;
    }

    container.innerHTML = questions
      .map((q, idx) => {
        const isCalc = q.type === 'CALCULATION';
        const isMc = q.type === 'MULTIPLE_CHOICE';
        const typeLabel = isCalc ? 'Berechnung' : isMc ? 'Multiple-Choice' : 'Active Recall';
        const typeColor = isCalc ? '#38bdf8' : isMc ? '#34d399' : '#c084fc';
        const relevance = Math.round((q.examRelevance || 0.85) * 100);
        const solutionText = q.explanation || q.correctAnswer || 'Keine Musterlösung hinterlegt.';
        const solId = `q-sol-preview-${idx}-${(q.id || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)}`;

        return `
          <div style="background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; padding: 0.85rem 1rem;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.45rem; flex-wrap: wrap; gap: 0.4rem;">
              <div style="display: flex; gap: 0.4rem; align-items: center;">
                <span class="signal-tag" style="background: ${typeColor}15; color: ${typeColor}; border: 1px solid ${typeColor}35; font-size: 0.72rem; padding: 0.15rem 0.45rem;">
                  ${typeLabel}
                </span>
                <span style="font-size: 0.72rem; color: var(--text-muted);">
                  ${relevance}% Relevanz
                </span>
              </div>
              <button type="button" class="btn btn-secondary btn-action-practice" data-course-id="${escapeHtml(courseId)}" style="font-size: 0.72rem; padding: 0.2rem 0.6rem; border-color: rgba(56, 189, 248, 0.4); color: #38bdf8; cursor: pointer; display: inline-flex; align-items: center; gap: 0.35rem;">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>
                Im Duolingo-Modus üben
              </button>
            </div>

            <div style="font-size: 0.88rem; font-weight: 600; color: #f8fafc; line-height: 1.45; margin-bottom: 0.45rem; word-break: break-word;">
              ${escapeHtml(q.prompt)}
            </div>

            <div style="border-top: 1px solid rgba(255, 255, 255, 0.05); padding-top: 0.4rem;">
              <button type="button" class="btn btn-toggle-sol" data-target="${solId}" style="background: transparent; border: none; padding: 0; font-size: 0.75rem; color: #38bdf8; cursor: pointer; text-decoration: underline; display: inline-flex; align-items: center; gap: 0.3rem;">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                Musterlösung anzeigen
              </button>
              <div id="${solId}" style="display: none; margin-top: 0.45rem; padding: 0.65rem 0.85rem; background: rgba(56, 189, 248, 0.06); border: 1px solid rgba(56, 189, 248, 0.2); border-radius: 6px; font-size: 0.82rem; color: #e2e8f0; line-height: 1.45; white-space: pre-wrap;"><strong>Musterlösung:</strong>
${escapeHtml(solutionText)}</div>
            </div>
          </div>
        `;
      })
      .join('');
  } catch (err) {
    console.error('loadCourseQuestionsList error:', err);
    container.innerHTML = '<div style="color: #ef4444; font-size: 0.82rem;">Fragen konnten nicht geladen werden.</div>';
  }
}

// Event delegation for course questions container
const courseQuestionsContainerEl = document.getElementById('course-questions-container');
if (courseQuestionsContainerEl) {
  courseQuestionsContainerEl.addEventListener('click', (e) => {
    const practiceBtn = e.target.closest('.btn-action-practice');
    if (practiceBtn) {
      const cId = practiceBtn.getAttribute('data-course-id');
      if (cId) selectedLearningCourse = cId;
      switchToTab('learning');
      return;
    }
    const toggleBtn = e.target.closest('.btn-toggle-sol');
    if (toggleBtn) {
      const targetId = toggleBtn.getAttribute('data-target');
      const targetEl = document.getElementById(targetId);
      if (targetEl) {
        const isHidden = targetEl.style.display === 'none';
        targetEl.style.display = isHidden ? 'block' : 'none';
        toggleBtn.innerHTML = isHidden
          ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg> Musterlösung verbergen'
          : '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg> Musterlösung anzeigen';
      }
    }
  });
}

window.toggleQuestionSolution = function(id, btn) {
  const el = document.getElementById(id);
  if (!el) return;
  const isHidden = el.style.display === 'none';
  el.style.display = isHidden ? 'block' : 'none';
  if (btn) btn.textContent = isHidden ? 'Musterlösung verbergen' : 'Musterlösung anzeigen';
};

window.practiceSpecificCourse = function(courseId) {
  if (courseId) {
    selectedLearningCourse = courseId;
  }
  switchToTab('learning');
};

// Drag & Drop and File Input Upload Handlers
const importDropZone = document.getElementById('import-drop-zone');
const importFileInput = document.getElementById('import-file-input');
const importUploadSpinner = document.getElementById('import-upload-spinner');

if (importDropZone && importFileInput) {
  importDropZone.addEventListener('click', () => importFileInput.click());
  importDropZone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      importFileInput.click();
    }
  });

  ['dragenter', 'dragover'].forEach((eventName) => {
    importDropZone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      importDropZone.style.borderColor = '#3b82f6';
      importDropZone.style.background = 'rgba(59, 130, 246, 0.08)';
    });
  });

  ['dragleave', 'drop'].forEach((eventName) => {
    importDropZone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      importDropZone.style.borderColor = 'var(--border)';
      importDropZone.style.background = 'var(--bg-primary)';
    });
  });

  importDropZone.addEventListener('drop', (e) => {
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      handleFilesUpload(Array.from(files));
    }
  });

  importFileInput.addEventListener('change', (e) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      handleFilesUpload(Array.from(files));
    }
  });
}

async function handleFilesUpload(files) {
  if (!currentImportCourseId) {
    showToast('Bitte wähle zuerst einen Zielkurs aus oder erstelle einen neuen Kurs.', 'warning');
    return;
  }
  const setJourneyStep = (activeStep) => {
    document.querySelectorAll('#import-journey-strip .journey-step').forEach((el) => {
      const n = Number(el.dataset.jstep);
      el.classList.toggle('done', n < activeStep);
      el.classList.toggle('active', n === activeStep);
    });
  };
  setJourneyStep(2);
  showToast(`${files.length} Datei(en) erkannt — Text wird geprüft…`, 'info');
  const courseId = currentImportCourseId;
  const maxFileBytes = 3.5 * 1024 * 1024;
  const tooLarge = files.find((file) => file.size > maxFileBytes);
  if (tooLarge) {
    showToast(`${tooLarge.name} ist für den Upload zu groß (maximal 3,5 MiB).`, 'warning');
    return;
  }

  if (importUploadSpinner) importUploadSpinner.style.display = 'block';

  try {
    for (const [index, file] of files.entries()) {
      if (importUploadSpinner) importUploadSpinner.textContent = `Lade ${index + 1}/${files.length} hoch: ${file.name}`;
      const base64Content = await readFileAsDataURL(file);
      const response = await apiFetch(`/api/courses/${encodeURIComponent(courseId)}/documents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          mimeType: file.type || undefined,
          content: base64Content,
        }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(`${file.name}: ${error.error || `HTTP ${response.status}`}`);
      }
    }

    if (importFileInput) importFileInput.value = '';
    showToast(`${files.length === 1 ? 'Datei' : `${files.length} Dateien`} erfolgreich hochgeladen.`, 'success');
    if (courseId !== currentImportCourseId) return;
    await loadImportDocuments(courseId);

    // Refresh course stats
    const res = await apiFetch('/api/courses');
    const courses = await res.json();
    if (courseId === currentImportCourseId) {
      const activeCourse = courses.find((c) => c.id === courseId);
      updateImportCourseStats(activeCourse);
    }
  } catch (err) {
    console.error('File upload failed:', err);
    if (courseId === currentImportCourseId) {
      await loadImportDocuments(courseId).catch((refreshError) => {
        console.error('Could not refresh partially uploaded documents:', refreshError);
      });
    }
    showToast(`Fehler beim Hochladen der Dateien: ${err.message}`, 'error');
  } finally {
    if (importUploadSpinner) {
      importUploadSpinner.style.display = 'none';
      importUploadSpinner.textContent = 'Dateien werden verarbeitet und hochgeladen...';
    }
  }
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// Trigger Import Job & Progress Polling
const btnTriggerImportJob = document.getElementById('btn-trigger-import-job');
if (btnTriggerImportJob) {
  btnTriggerImportJob.addEventListener('click', async () => {
    if (!currentImportCourseId) {
      showToast('Bitte wähle zuerst einen Zielkurs aus.', 'warning');
      return;
    }
    const courseId = currentImportCourseId;

    try {
      btnTriggerImportJob.disabled = true;
      btnTriggerImportJob.textContent = 'Import wird gestartet...';

      const res = await apiFetch(`/api/courses/${encodeURIComponent(courseId)}/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Fehler ${res.status}`);
      }

      const jobData = await res.json();
      if (courseId !== currentImportCourseId || activeTab !== 'import') return;
      activeImportJobId = jobData.jobId;

      // Show Job Progress Card & Reset
      const jobCard = document.getElementById('import-job-card');
      const summaryCard = document.getElementById('import-summary-card');
      const errorBox = document.getElementById('job-error-box');

      if (jobCard) jobCard.style.display = 'block';
      if (summaryCard) summaryCard.style.display = 'none';
      if (errorBox) errorBox.style.display = 'none';

      startLiveProgress({
        title: 'Kursmaterial analysieren & Fragen generieren',
        subtitle: 'Dokumentenextraktion & Wissenssynthese',
        initialDetail: '1. Dokumente werden geladen und Text zerlegt...',
      });

      startJobPolling(activeImportJobId, courseId);
    } catch (err) {
      showToast(`Import konnte nicht gestartet werden: ${err.message}`, 'error');
      btnTriggerImportJob.disabled = !importCanAnalyze;
      btnTriggerImportJob.textContent = 'Kurs analysieren & Fragen generieren';
    }
  });
}

const PHASES_LIST = [
  { key: 'READING_DOCUMENTS', label: '1. Dokumente' },
  { key: 'EXTRACTING_TEXT', label: '2. Text' },
  { key: 'CHUNKING', label: '3. Chunks' },
  { key: 'ANALYZING_WITH_GEMINI', label: '4. KI-Analyse' },
  { key: 'MERGING_CONCEPTS', label: '5. Begriffe bündeln' },
  { key: 'SAVING_KNOWLEDGE', label: '6. Wissen' },
  { key: 'GENERATING_QUESTIONS', label: '7. Fragen' },
  { key: 'INDEXING', label: '8. Vault' },
  { key: 'COMPLETED', label: 'Fertig' },
];

function stopJobPolling() {
  ++importPollGeneration;
  clearTimeout(importJobPollTimer);
  importJobPollTimer = null;
}

function hideImportJobViews() {
  activeImportJobId = null;
  importCanAnalyze = false;
  document.getElementById('import-job-card').style.display = 'none';
  document.getElementById('import-summary-card').style.display = 'none';
  document.getElementById('job-error-box').style.display = 'none';
  if (btnTriggerImportJob) {
    btnTriggerImportJob.disabled = true;
    btnTriggerImportJob.textContent = 'Kurs analysieren & Fragen generieren';
  }
}

async function loadLatestImportJob(courseId) {
  if (!courseId) return;
  try {
    const res = await apiFetch(`/api/courses/${encodeURIComponent(courseId)}/import-job`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { job } = await res.json();
    if (courseId !== currentImportCourseId || activeTab !== 'import' || !job) return;
    // Only display job progress if a job is actively running or pending
    if (job.status === 'PENDING' || job.status === 'RUNNING') {
      activeImportJobId = job.id;
      const jobCard = document.getElementById('import-job-card');
      if (jobCard) jobCard.style.display = 'block';
      updateJobProgressUI(job);
      if (btnTriggerImportJob) {
        btnTriggerImportJob.disabled = true;
        btnTriggerImportJob.textContent = 'Analyse läuft…';
      }
      startJobPolling(job.id, courseId);
    }
  } catch (error) {
    if (courseId === currentImportCourseId) console.warn('Import status unavailable:', error);
  }
}

function startJobPolling(jobId, courseId) {
  stopJobPolling();
  const generation = importPollGeneration;
  let failures = 0;
  const poll = async () => {
    if (generation !== importPollGeneration || activeTab !== 'import') return;
    try {
      const res = await apiFetch(`/api/import-jobs/${encodeURIComponent(jobId)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const job = await res.json();
      if (generation !== importPollGeneration || courseId !== currentImportCourseId || activeTab !== 'import') return;
      failures = 0;
      document.getElementById('job-error-box').style.display = 'none';
      updateJobProgressUI(job);
      if (job.status === 'COMPLETED') {
        btnTriggerImportJob.disabled = !importCanAnalyze;
        btnTriggerImportJob.textContent = 'Kurs analysieren & Fragen generieren';
        await onImportJobCompleted(job, courseId);
        return;
      }
      if (job.status === 'FAILED') {
        btnTriggerImportJob.disabled = !importCanAnalyze;
        btnTriggerImportJob.textContent = 'Erneut analysieren';
        onImportJobFailed(job);
        return;
      }
    } catch (error) {
      if (generation !== importPollGeneration) return;
      failures++;
      const box = document.getElementById('job-error-box');
      box.style.display = 'block';
      box.textContent = 'Verbindung unterbrochen. Der Import läuft möglicherweise weiter; Status wird erneut geprüft.';
    }
    importJobPollTimer = setTimeout(poll, Math.min(900 * 2 ** failures, 10000));
  };
  void poll();
}

function updateJobProgressUI(job) {
  const statusBadge = document.getElementById('job-status-badge');
  const phaseBadge = document.getElementById('job-phase-badge');
  const progressBar = document.getElementById('job-progress-bar');
  const stepper = document.getElementById('job-phases-stepper');

  const statDocs = document.getElementById('job-stat-docs');
  const statChunks = document.getElementById('job-stat-chunks');
  const statConcepts = document.getElementById('job-stat-concepts');
  const statQuestions = document.getElementById('job-stat-questions');
  const statAiCalls = document.getElementById('job-stat-aicalls');

  const progressPct = Math.max(0, Math.min(100, Math.round((Number(job.progress) || 0) * 100)));

  if (statusBadge) {
    statusBadge.textContent = job.status;
    statusBadge.style.color =
      job.status === 'COMPLETED' ? '#10b981' : job.status === 'FAILED' ? '#ef4444' : '#60a5fa';
    statusBadge.style.background =
      job.status === 'COMPLETED'
        ? 'rgba(16, 185, 129, 0.2)'
        : job.status === 'FAILED'
        ? 'rgba(239, 68, 68, 0.2)'
        : 'rgba(59, 130, 246, 0.2)';
  }

  if (phaseBadge) {
    const phaseLabel = PHASES_LIST.find((phase) => phase.key === job.phase)?.label
      || (job.phase === 'FAILED' ? 'Fehlgeschlagen' : 'Wartet');
    phaseBadge.textContent = `${phaseLabel} (${progressPct} %)`;
  }

  if (progressBar) {
    progressBar.style.width = `${progressPct}%`;
  }
  document.getElementById('job-progress')?.setAttribute('aria-valuenow', String(progressPct));

  if (statDocs) statDocs.textContent = job.documentsProcessed ?? 0;
  if (statChunks) statChunks.textContent = job.chunksCreated ?? 0;
  if (statConcepts) statConcepts.textContent = job.conceptsCreated ?? 0;
  if (statQuestions) statQuestions.textContent = job.questionsCreated ?? 0;
  if (statAiCalls) {
    statAiCalls.textContent = `${job.aiCalls ?? 0} ($${(job.estimatedCostUsd ?? 0).toFixed(4)})`;
  }

  // Render Stepper
  if (stepper) {
    const currentPhaseIdx = PHASES_LIST.findIndex((p) => p.key === job.phase);
    stepper.innerHTML = PHASES_LIST.map((p, idx) => {
      const isPast = currentPhaseIdx > idx || job.status === 'COMPLETED';
      const isCurrent = p.key === job.phase;
      const color = isPast ? '#10b981' : isCurrent ? '#38bdf8' : 'var(--text-muted)';
      const fontWeight = isCurrent ? '700' : '500';
      return `<span style="color: ${color}; font-weight: ${fontWeight};">${p.label}</span>`;
    }).join(' <span style="color: var(--border);">&rarr;</span> ');
  }

  // Also sync with Universal Live Progress Card if it is active
  const card = document.getElementById('universal-live-progress-card');
  if (card && card.style.display !== 'none') {
    const phaseIndex = PHASES_LIST.findIndex((p) => p.key === job.phase);
    const stepNumber = phaseIndex <= 1 ? 1 : phaseIndex <= 2 ? 2 : phaseIndex <= 4 ? 3 : phaseIndex <= 6 ? 4 : 5;
    const phaseLabel = PHASES_LIST.find((phase) => phase.key === job.phase)?.label || 'Analyse läuft';
    updateLiveProgress(stepNumber, progressPct, `${phaseLabel} (${progressPct}%)...`);
  }
}

async function onImportJobCompleted(job, courseId = job.courseId) {
  if (courseId !== currentImportCourseId || activeTab !== 'import') return;
  const summaryCard = document.getElementById('import-summary-card');
  if (summaryCard) summaryCard.style.display = 'block';
  const practiceButton = document.getElementById('btn-go-to-practice');
  if (practiceButton) practiceButton.disabled = false;

  const card = document.getElementById('universal-live-progress-card');
  if (card && card.style.display !== 'none') {
    finishLiveProgress({
      title: 'Kursanalyse erfolgreich abgeschlossen!',
      details: `${job.questionsCreated || 0} neue Prüfungsfragen und ${job.conceptsCreated || 0} Kernkonzepte wurden generiert! <strong>+50 XP gutgeschrieben</strong>`,
      courseId,
    });
  }

  // Render Quality Report Verdict & Metrics
  const report = job.qualityReport;
  const verdictBox = document.getElementById('import-quality-verdict-box');
  const verdictBadge = document.getElementById('quality-verdict-badge');
  const verdictRec = document.getElementById('quality-verdict-recommendation');
  const statCoverage = document.getElementById('quality-stat-coverage');
  const statScore = document.getElementById('quality-stat-score');
  const warningsBox = document.getElementById('import-quality-warnings-box');

  if (report && verdictBadge) {
    if (report.recommendedNextAction === 'READY_TO_LEARN') {
      verdictBadge.textContent = 'Bereit zum Lernen';
      verdictBadge.style.color = '#10b981';
      if (verdictBox) verdictBox.style.borderColor = 'rgba(16, 185, 129, 0.4)';
      verdictRec.textContent = 'Alle Qualitätsprüfungen bestanden. Fragen sind mit dem Vorlesungsmaterial verankert.';
    } else if (report.recommendedNextAction === 'NEED_MORE_MATERIAL') {
      verdictBadge.textContent = 'Mehr Material empfohlen';
      verdictBadge.style.color = '#f59e0b';
      if (verdictBox) verdictBox.style.borderColor = 'rgba(245, 158, 11, 0.4)';
      verdictRec.textContent = 'Wenige Fragen oder lückenhafte Quellenbelege. Lade weitere Unterlagen hoch.';
    } else {
      verdictBadge.textContent = 'Import unbrauchbar';
      verdictBadge.style.color = '#ef4444';
      if (verdictBox) verdictBox.style.borderColor = 'rgba(239, 68, 68, 0.4)';
      verdictRec.textContent = 'Keine verwertbaren Konzepte extrahiert oder Analyse fehlgeschlagen.';
    }

    if (statCoverage) statCoverage.textContent = `${Math.round((report.sourceCoverage || 0) * 100)}%`;
    if (statScore) statScore.textContent = `${Math.round((report.averageQuestionQuality || 0) * 100)}/100`;

    if (warningsBox) {
      if (report.warnings && report.warnings.length > 0) {
        warningsBox.style.display = 'block';
        warningsBox.innerHTML = `<strong>Qualitäts-Hinweise:</strong><ul style="margin: 0.3rem 0 0 1.2rem; padding: 0;">${report.warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`;
      } else {
        warningsBox.style.display = 'none';
      }
    }
  }

  // Fetch updated stats & reload courses list
  try {
    const res = await apiFetch('/api/courses');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const courses = await res.json();
    if (courseId !== currentImportCourseId || activeTab !== 'import') return;
    updateImportCourseStats(courses.find((c) => c.id === courseId));
  } catch (error) {
    const box = document.getElementById('job-error-box');
    box.style.display = 'block';
    box.textContent = 'Die Analyse ist abgeschlossen, aber die aktualisierten Kursdaten konnten nicht geladen werden. Bitte öffne den Import-Tab erneut.';
  }

  // Load and render concepts
  try {
    const conceptsRes = await apiFetch(`/api/courses/${encodeURIComponent(courseId)}/concepts`);
    if (!conceptsRes.ok) throw new Error(`HTTP ${conceptsRes.status}`);
    const conceptsData = await conceptsRes.json();
    if (courseId !== currentImportCourseId || activeTab !== 'import') return;
    const concepts = Array.isArray(conceptsData) ? conceptsData : (conceptsData.concepts || []);
    const conceptsListEl = document.getElementById('import-summary-concepts');

    if (conceptsListEl) {
      if (concepts.length === 0) {
        conceptsListEl.innerHTML = '<div style="font-size: 0.85rem; color: var(--text-muted);">Keine expliziten Konzepte gefunden.</div>';
      } else {
        conceptsListEl.innerHTML = concepts
          .map((c) => `
            <div style="background: var(--bg-secondary); border: 1px solid var(--border); border-radius: 6px; padding: 0.6rem 0.8rem;">
              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.25rem;">
                <strong style="color: #f1f5f9; font-size: 0.9rem;">${escapeHtml(c.name)}</strong>
                <span class="signal-tag" style="font-size: 0.72rem; padding: 0.15rem 0.4rem;">${Math.round(Math.max(0, Math.min(1, Number(c.examRelevance) || 0)) * 100)}% Klausurrelevanz</span>
              </div>
              <div style="font-size: 0.8rem; color: var(--text-muted); line-height: 1.4;">${escapeHtml(c.summary || 'Keine Zusammenfassung')}</div>
              ${
                c.definitions && c.definitions.length > 0
                  ? `<div style="font-size: 0.76rem; color: #38bdf8; margin-top: 0.35rem; font-style: italic;">Def: "${escapeHtml(c.definitions[0].definitionText)}"</div>`
                  : ''
              }
            </div>
          `)
          .join('');
      }
    }
  } catch (err) {
    console.error('Failed to load extracted concepts:', err);
  }

  // Load and render sample questions
  try {
    const questionsRes = await apiFetch(`/api/courses/${encodeURIComponent(courseId)}/questions`);
    if (!questionsRes.ok) throw new Error(`HTTP ${questionsRes.status}`);
    const questionsData = await questionsRes.json();
    if (courseId !== currentImportCourseId || activeTab !== 'import') return;
    const questions = Array.isArray(questionsData) ? questionsData : (questionsData.questions || []);
    const questionsListEl = document.getElementById('import-summary-questions');

    if (questionsListEl) {
      if (questions.length === 0) {
        questionsListEl.innerHTML = '<div style="font-size: 0.85rem; color: var(--text-muted);">Keine Fragen generiert.</div>';
      } else {
        questionsListEl.innerHTML = questions
          .slice(0, 3)
          .map((q) => {
            const sourceSnippet = q.sourceReferences?.[0]?.sourceSnippet
              ? `"${escapeHtml(q.sourceReferences[0].sourceSnippet.slice(0, 80))}..."`
              : 'Verankert im Vorlesungsmaterial';
            return `
              <div style="background: var(--bg-secondary); border: 1px solid var(--border); border-radius: 6px; padding: 0.6rem 0.8rem;">
                <div style="display: flex; justify-content: space-between; margin-bottom: 0.25rem;">
                  <span class="signal-tag" style="background: rgba(168, 85, 247, 0.2); color: #c084fc; font-size: 0.72rem; padding: 0.15rem 0.4rem;">${escapeHtml(q.type)}</span>
                  <span style="font-size: 0.72rem; color: var(--text-muted);">Schwierigkeit: ${escapeHtml(q.difficulty)}</span>
                </div>
                <div style="font-size: 0.85rem; font-weight: 600; color: #f8fafc; margin-bottom: 0.3rem;">${escapeHtml(q.prompt)}</div>
                <div style="font-size: 0.75rem; color: #38bdf8; font-style: italic;">${escapeHtml(sourceSnippet)}</div>
              </div>
            `;
          })
          .join('');
      }
    }
  } catch (err) {
    console.error('Failed to load generated questions:', err);
  }

  // Live reload the unified course materials & questions list
  try {
    await loadImportDocuments(courseId);
    await loadCourseQuestionsList(courseId);
  } catch (_) {}
}

function onImportJobFailed(job) {
  const errorBox = document.getElementById('job-error-box');
  if (errorBox) {
    errorBox.style.display = 'block';
    errorBox.innerHTML = `<strong>Fehler beim Import:</strong> ${escapeHtml(job.error || 'Unbekannter Fehler.')}`;
  }
}

// "Jetzt lernen" CTA button
const btnGoToPractice = document.getElementById('btn-go-to-practice');
if (btnGoToPractice) {
  btnGoToPractice.addEventListener('click', () => {
    if (currentImportCourseId) {
      selectedLearningCourse = currentImportCourseId;
    }
    switchToTab('learning');
  });
}

const btnQuickPracticeCourse = document.getElementById('btn-quick-practice-course');
if (btnQuickPracticeCourse) {
  btnQuickPracticeCourse.addEventListener('click', () => {
    if (currentImportCourseId) {
      selectedLearningCourse = currentImportCourseId;
    }
    switchToTab('learning');
  });
}

const btnRefreshCourseMaterials = document.getElementById('btn-refresh-course-materials');
if (btnRefreshCourseMaterials) {
  btnRefreshCourseMaterials.addEventListener('click', async () => {
    if (currentImportCourseId) {
      btnRefreshCourseMaterials.disabled = true;
      btnRefreshCourseMaterials.textContent = 'Lädt...';
      try {
        await loadImportDocuments(currentImportCourseId);
        await loadCourseQuestionsList(currentImportCourseId);
      } finally {
        btnRefreshCourseMaterials.disabled = false;
        btnRefreshCourseMaterials.textContent = 'Aktualisieren';
      }
    }
  });
}

// ----------------------------------------------------------------------------
// Universal Live Analysis Progress Controller
// ----------------------------------------------------------------------------
let liveProgressTimerInterval = null;
let liveProgressStartTimestamp = 0;

function startLiveProgress({ title, subtitle, initialDetail } = {}) {
  const card = document.getElementById('universal-live-progress-card');
  const fill = document.getElementById('live-progress-bar-fill');
  const percentEl = document.getElementById('live-progress-percent');
  const timerEl = document.getElementById('live-progress-timer');
  const titleEl = document.getElementById('live-progress-title');
  const subtitleEl = document.getElementById('live-progress-subtitle');
  const detailEl = document.getElementById('live-progress-detail-text');
  const celebBox = document.getElementById('live-progress-celebration-box');
  const spinner = document.getElementById('live-progress-spinner');

  if (card) {
    card.style.display = 'block';
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  if (celebBox) celebBox.style.display = 'none';
  if (spinner) spinner.style.display = 'inline-block';
  if (titleEl) titleEl.textContent = title || 'Analyse läuft...';
  if (subtitleEl) subtitleEl.textContent = subtitle || 'Verarbeitung durch KI-Pipeline';
  if (detailEl) detailEl.textContent = initialDetail || 'Verbindung zum System wird aufgebaut...';
  if (fill) fill.style.width = '6%';
  if (percentEl) percentEl.textContent = '6%';

  // Reset stepper nodes
  for (let i = 1; i <= 5; i++) {
    const node = document.getElementById(`step-node-${i}`);
    if (node) {
      node.classList.remove('active', 'completed');
    }
  }
  const firstNode = document.getElementById(`step-node-1`);
  if (firstNode) firstNode.classList.add('active');

  // Start live elapsed timer
  if (liveProgressTimerInterval) clearInterval(liveProgressTimerInterval);
  liveProgressStartTimestamp = Date.now();
  liveProgressTimerInterval = setInterval(() => {
    const elapsedSec = Math.floor((Date.now() - liveProgressStartTimestamp) / 1000);
    const m = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
    const s = String(elapsedSec % 60).padStart(2, '0');
    if (timerEl) timerEl.textContent = `${m}:${s} s`;
  }, 400);
}

function updateLiveProgress(stepNumber, percent, detailText) {
  const fill = document.getElementById('live-progress-bar-fill');
  const percentEl = document.getElementById('live-progress-percent');
  const detailEl = document.getElementById('live-progress-detail-text');

  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  if (fill) fill.style.width = `${clamped}%`;
  if (percentEl) percentEl.textContent = `${clamped}%`;
  if (detailEl && detailText) detailEl.textContent = detailText;

  for (let i = 1; i <= 5; i++) {
    const node = document.getElementById(`step-node-${i}`);
    if (!node) continue;
    if (i < stepNumber) {
      node.classList.remove('active');
      node.classList.add('completed');
    } else if (i === stepNumber) {
      node.classList.remove('completed');
      node.classList.add('active');
    } else {
      node.classList.remove('active', 'completed');
    }
  }
}

function finishLiveProgress({ title, details, courseId } = {}) {
  if (liveProgressTimerInterval) {
    clearInterval(liveProgressTimerInterval);
    liveProgressTimerInterval = null;
  }

  const fill = document.getElementById('live-progress-bar-fill');
  const percentEl = document.getElementById('live-progress-percent');
  const detailEl = document.getElementById('live-progress-detail-text');
  const celebBox = document.getElementById('live-progress-celebration-box');
  const celebTitle = document.getElementById('live-celebration-title');
  const celebDetails = document.getElementById('live-celebration-details');
  const spinner = document.getElementById('live-progress-spinner');
  const btnPractice = document.getElementById('btn-live-start-practice');
  const btnDismiss = document.getElementById('btn-live-dismiss');

  if (fill) fill.style.width = '100%';
  if (percentEl) percentEl.textContent = '100%';
  if (spinner) spinner.style.display = 'none';

  for (let i = 1; i <= 5; i++) {
    const node = document.getElementById(`step-node-${i}`);
    if (node) {
      node.classList.remove('active');
      node.classList.add('completed');
    }
  }

  if (detailEl) detailEl.textContent = 'Analyse erfolgreich abgeschlossen!';
  if (celebTitle) celebTitle.textContent = title || 'Erfolgreich analysiert & gespeichert!';
  if (celebDetails) celebDetails.innerHTML = details || 'Dein Kursstoff ist vollständig verarbeitet. Es stehen neue interaktive Prüfungsfragen bereit! <strong>+50 XP gesammelt</strong>';
  if (celebBox) {
    celebBox.style.display = 'block';
    celebBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // Award XP + Celebrate
  addGamifyXp(50);
  playFanfareSound();
  triggerConfetti();

  if (btnPractice) {
    btnPractice.onclick = () => {
      if (courseId) {
        selectedLearningCourse = courseId;
      }
      switchToTab('learning');
    };
  }

  if (btnDismiss) {
    btnDismiss.onclick = () => {
      const card = document.getElementById('universal-live-progress-card');
      if (card) card.style.display = 'none';
    };
  }
}

function failLiveProgress(errorMessage) {
  if (liveProgressTimerInterval) {
    clearInterval(liveProgressTimerInterval);
    liveProgressTimerInterval = null;
  }
  const detailEl = document.getElementById('live-progress-detail-text');
  const percentEl = document.getElementById('live-progress-percent');
  const spinner = document.getElementById('live-progress-spinner');
  if (spinner) spinner.style.display = 'none';
  if (percentEl) {
    percentEl.textContent = 'Fehler';
    percentEl.style.color = '#ef4444';
  }
  if (detailEl) {
    detailEl.innerHTML = `<span style="color: #ef4444; font-weight: 600;">Fehler: ${escapeHtml(errorMessage)}</span>`;
  }
}

// ----------------------------------------------------------------------------
// Segmented Mode Switcher (Exercise Text, BBB Link, PDF Docs)
// ----------------------------------------------------------------------------
const btnModeExercise = document.getElementById('btn-mode-exercise');
const btnModeBbb = document.getElementById('btn-mode-bbb');
const btnModeDocs = document.getElementById('btn-mode-docs');
const btnModeMoodle = document.getElementById('btn-mode-moodle');

const sectionModeExercise = document.getElementById('section-mode-exercise');
const sectionModeBbb = document.getElementById('section-mode-bbb');
const sectionModeDocs = document.getElementById('section-mode-docs');
const sectionModeMoodle = document.getElementById('section-mode-moodle');

function setImportMode(mode) {
  [btnModeExercise, btnModeBbb, btnModeDocs, btnModeMoodle].forEach((btn) => {
    if (btn) {
      if (btn.dataset.mode === mode) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    }
  });

  if (sectionModeExercise) sectionModeExercise.style.display = mode === 'exercise' ? 'block' : 'none';
  if (sectionModeBbb) sectionModeBbb.style.display = mode === 'bbb' ? 'block' : 'none';
  if (sectionModeDocs) sectionModeDocs.style.display = mode === 'docs' ? 'block' : 'none';
  if (sectionModeMoodle) {
    sectionModeMoodle.style.display = mode === 'moodle' ? 'block' : 'none';
    if (mode === 'moodle') {
      loadMoodleStatus();
    }
  }
}
window.setImportMode = setImportMode;
window.switchImportMode = setImportMode;

if (btnModeExercise) btnModeExercise.addEventListener('click', () => setImportMode('exercise'));
if (btnModeBbb) btnModeBbb.addEventListener('click', () => setImportMode('bbb'));
if (btnModeDocs) btnModeDocs.addEventListener('click', () => setImportMode('docs'));
if (btnModeMoodle) btnModeMoodle.addEventListener('click', () => setImportMode('moodle'));

// ----------------------------------------------------------------------------
// Mode 1: Direct Text Exercise Input & Live Synthesis
// ----------------------------------------------------------------------------
const exerciseTitleInput = document.getElementById('exercise-title-input');
const exerciseTaskInput = document.getElementById('exercise-task-input');
const exerciseSolutionInput = document.getElementById('exercise-solution-input');
const btnSaveTextExercise = document.getElementById('btn-save-text-exercise');
const exerciseStatusHint = document.getElementById('exercise-status-hint');

if (btnSaveTextExercise) {
  btnSaveTextExercise.addEventListener('click', async () => {
    const courseId = currentImportCourseId;
    if (!courseId) {
      showToast('Bitte wähle zuerst einen Zielkurs oben aus oder erstelle einen neuen Kurs.', 'warning');
      return;
    }

    const title = exerciseTitleInput?.value?.trim() || 'Übungsaufgabe';
    const taskText = exerciseTaskInput?.value?.trim() || '';
    const solutionText = exerciseSolutionInput?.value?.trim() || '';

    if (!taskText) {
      showToast('Bitte gib eine Aufgabenstellung ein.', 'warning');
      exerciseTaskInput?.focus();
      return;
    }

    btnSaveTextExercise.disabled = true;
    btnSaveTextExercise.textContent = 'Wird gespeichert...';

    startLiveProgress({
      title: `Übung „${title}“ analysieren`,
      subtitle: 'Direkte Texteingabe & Formelextraktion',
      initialDetail: '1. Daten werden formatiert und als Kursdokument gespeichert...',
    });

    try {
      updateLiveProgress(1, 20, '1. Formatiere Übungsblatt & binde an aktiven Kurs an...');

      const res = await apiFetch(`/api/courses/${encodeURIComponent(courseId)}/exercises`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          taskText,
          solutionText,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Fehler beim Speichern der Übung.');
      }

      updateLiveProgress(2, 45, '2. Text zerlegt, mathematische Formeln und Kernbegriffe werden extrahiert...');

      const jobId = data.jobId;
      if (jobId) {
        // Poll job with live progress feedback
        let completed = false;
        let attempts = 0;
        while (!completed && attempts < 40) {
          await new Promise((r) => setTimeout(r, 800));
          attempts++;
          try {
            const jobRes = await apiFetch(`/api/import-jobs/${encodeURIComponent(jobId)}`);
            if (jobRes.ok) {
              const job = await jobRes.json();
              if (job.phase === 'CHUNKING' || job.phase === 'EXTRACTING_TEXT') {
                updateLiveProgress(2, 50, '2. Chunks werden indiziert & Textblöcke aufbereitet...');
              } else if (job.phase === 'ANALYZING_WITH_GEMINI' || job.phase === 'MERGING_CONCEPTS') {
                updateLiveProgress(3, 75, '3. Gemini 3.1 Pro synthetisiert Klausurrelevanz & Konzepte...');
              } else if (job.phase === 'SAVING_KNOWLEDGE' || job.phase === 'GENERATING_QUESTIONS') {
                updateLiveProgress(4, 90, '4. Prüfungsfragen, FSRS-Karten und Multiple-Choice-Optionen werden generiert...');
              } else if (job.status === 'COMPLETED') {
                completed = true;
                break;
              } else if (job.status === 'FAILED') {
                throw new Error(job.error || 'KI-Job fehlgeschlagen.');
              }
            }
          } catch (pollErr) {
            console.warn('Poll step:', pollErr);
          }
        }
      }

      finishLiveProgress({
        title: 'Übung gespeichert',
        details: escapeHtml(data.message),
        courseId,
      });

      // Clear input fields
      if (exerciseTitleInput) exerciseTitleInput.value = '';
      if (exerciseTaskInput) exerciseTaskInput.value = '';
      if (exerciseSolutionInput) exerciseSolutionInput.value = '';
      if (exerciseStatusHint) {
        exerciseStatusHint.textContent = `Erfolgreich gespeichert um ${new Date().toLocaleTimeString()}!`;
        exerciseStatusHint.style.color = '#34d399';
      }

      // Refresh course documents & stats
      await loadImportDocuments(courseId);
      const coursesRes = await apiFetch('/api/courses');
      if (coursesRes.ok) {
        const courses = await coursesRes.json();
        updateImportCourseStats(courses.find((c) => c.id === courseId));
      }
    } catch (err) {
      console.error('Save exercise error:', err);
      failLiveProgress(err.message);
      showToast(`Fehler beim Speichern der Übung: ${err.message}`, 'error');
    } finally {
      btnSaveTextExercise.disabled = false;
      btnSaveTextExercise.textContent = 'Übung speichern & KI-Fragen generieren';
    }
  });
}

// ----------------------------------------------------------------------------
// Mode 2: BigBlueButton / OTH Lecture Importer with Live Progress
// ----------------------------------------------------------------------------
let currentBbbInspection = null;

const btnInspectBbb = document.getElementById('btn-inspect-bbb');
const bbbUrlInput = document.getElementById('bbb-url-input');
const bbbInspectSpinner = document.getElementById('bbb-inspect-spinner');
const bbbInspectionResult = document.getElementById('bbb-inspection-result');
const btnStartBbbImport = document.getElementById('btn-start-bbb-import');
const bbbImportProgressBox = document.getElementById('bbb-import-progress-box');
const bbbImportProgressMsg = document.getElementById('bbb-import-progress-msg');
const bbbImportStatusText = document.getElementById('bbb-import-status-text');
const bbbDuplicateCallout = document.getElementById('bbb-duplicate-callout');
const bbbDuplicateText = document.getElementById('bbb-duplicate-text');
const btnBbbGoToCourse = document.getElementById('btn-bbb-go-to-course');
const btnBbbForceReimport = document.getElementById('btn-bbb-force-reimport');

if (btnInspectBbb && bbbUrlInput) {
  btnInspectBbb.addEventListener('click', async () => {
    const url = bbbUrlInput.value.trim();
    if (!url) {
      showToast('Bitte gib eine BigBlueButton Playback-URL ein.', 'warning');
      return;
    }

    if (bbbInspectSpinner) bbbInspectSpinner.style.display = 'block';
    if (bbbInspectionResult) bbbInspectionResult.style.display = 'none';
    if (bbbDuplicateCallout) bbbDuplicateCallout.style.display = 'none';
    btnInspectBbb.disabled = true;

    try {
      const res = await apiFetch('/api/bbb/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Inspektion fehlgeschlagen.');
      }

      currentBbbInspection = data.inspection;

      const titleEl = document.getElementById('bbb-res-title');
      const profEl = document.getElementById('bbb-res-prof');
      const durationEl = document.getElementById('bbb-res-duration');
      const slidesEl = document.getElementById('bbb-res-slides');

      if (titleEl) titleEl.textContent = currentBbbInspection.meetingName;
      if (profEl) profEl.textContent = currentBbbInspection.professor ? `Dozent: ${currentBbbInspection.professor}` : 'Dozent aus Metadaten';
      if (durationEl) durationEl.textContent = currentBbbInspection.durationFormatted;
      if (slidesEl) slidesEl.textContent = `${currentBbbInspection.slideCount} Folien`;

      if (bbbInspectionResult) bbbInspectionResult.style.display = 'block';

      // Check if already imported
      if (data.alreadyImported && data.existingRecord) {
        if (bbbDuplicateCallout) {
          bbbDuplicateCallout.style.display = 'flex';
          const dateStr = data.existingRecord.importedAt
            ? new Date(data.existingRecord.importedAt).toLocaleString('de-DE')
            : 'bereits früher';
          if (bbbDuplicateText) {
            bbbDuplicateText.innerHTML = `Diese Vorlesung (<strong>${escapeHtml(data.inspection.meetingName)}</strong>) wurde bereits für das Fach <strong>${escapeHtml(data.existingRecord.courseName || data.inspection.courseName)}</strong> analysiert (${escapeHtml(dateStr)}). Duplikate werden automatisch verhindert.`;
          }
        }

        if (btnBbbGoToCourse) {
          btnBbbGoToCourse.onclick = () => {
            if (data.existingRecord.courseId) {
              selectedLearningCourse = data.existingRecord.courseId;
              currentImportCourseId = data.existingRecord.courseId;
            }
            switchToTab('learning');
          };
        }

        if (btnBbbForceReimport) {
          btnBbbForceReimport.onclick = async () => {
            const confirmed = await showConfirmModal({
              title: 'Vorlesung erneut analysieren?',
              subtitle: 'Bereits vorhandene Daten aktualisieren',
              message: 'Möchtest du diese Vorlesung wirklich erneut analysieren? Die bisherigen Daten dieser Vorlesung werden dabei sauber aktualisiert.',
              confirmText: 'Erneut analysieren',
              cancelText: 'Abbrechen',
              isDanger: false,
            });
            if (confirmed) {
              executeBbbImport({ force: true });
            }
          };
        }

        if (bbbImportStatusText) {
          bbbImportStatusText.textContent = 'Vorlesung bereits im System gespeichert.';
        }
        if (btnStartBbbImport) {
          btnStartBbbImport.style.display = 'none';
        }
      } else {
        if (bbbDuplicateCallout) bbbDuplicateCallout.style.display = 'none';
        if (btnStartBbbImport) {
          btnStartBbbImport.style.display = 'inline-flex';
          btnStartBbbImport.disabled = false;
        }
        if (bbbImportStatusText) {
          bbbImportStatusText.textContent = `Bereit zum Importieren in den Kurs "${currentBbbInspection.courseName}".`;
        }
      }
    } catch (err) {
      showToast(`Fehler bei der Inspektion: ${err.message}`, 'error');
    } finally {
      if (bbbInspectSpinner) bbbInspectSpinner.style.display = 'none';
      btnInspectBbb.disabled = false;
    }
  });
}

async function executeBbbImport({ force = false } = {}) {
  const url = bbbUrlInput?.value?.trim();
  if (!url) {
    showToast('Bitte gib eine gültige URL ein.', 'warning');
    return;
  }

  const durationSelect = document.getElementById('bbb-duration-select');
  const checkAudio = document.getElementById('bbb-check-audio');
  const checkSlides = document.getElementById('bbb-check-slides');

  const maxDurationSeconds = durationSelect ? parseInt(durationSelect.value, 10) : 0;
  const extractAudio = checkAudio ? checkAudio.checked : true;
  const extractSlides = checkSlides ? checkSlides.checked : true;

  if (btnStartBbbImport) btnStartBbbImport.disabled = true;
  if (bbbImportProgressBox) bbbImportProgressBox.style.display = 'block';
  if (bbbImportProgressMsg) bbbImportProgressMsg.textContent = force
    ? 'Vorlesung wird erneut analysiert (Audio-Stream & Folien)...'
    : 'Vorlesung wird analysiert und extrahiert...';

  // Trigger Universal Live Progress Card
  startLiveProgress({
    title: 'BigBlueButton Vorlesung extrahieren & analysieren',
    subtitle: currentBbbInspection?.meetingName || 'Onlinevorlesung',
    initialDetail: '1. Metadaten und Folien-Assets werden vom BBB-Server abgerufen...',
  });
  updateLiveProgress(1, 20, '1. Audio- und Foliendaten werden vorbereitet...');

  try {
    updateLiveProgress(2, 40, '2. Audio-Stream wird extrahiert & Folientexte indiziert...');

    const res = await apiFetch('/api/bbb/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        courseId: currentImportCourseId,
        extractAudio,
        extractSlides,
        maxDurationSeconds,
        force,
      }),
    });

    updateLiveProgress(3, 70, '3. Transkription & Chunks werden mit Prüfungshinweise verknüpft...');

    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Import fehlgeschlagen.');
    }

    updateLiveProgress(4, 90, '4. Kursbibliothek und Obsidian-Dokumente werden finalisiert...');

    if (bbbImportProgressMsg) {
      if (data.alreadyExisted) {
        bbbImportProgressMsg.innerHTML = `
          <strong>Bereits vorhanden:</strong> ${escapeHtml(data.message)}<br/>
          Kurs: <em>${escapeHtml(data.course?.name || '')}</em> (${escapeHtml(data.course?.code || '')})
        `;
      } else {
        bbbImportProgressMsg.innerHTML = `
          <strong>Erfolgreich importiert:</strong><br/>
          Kurs: <em>${escapeHtml(data.course.name)}</em> (${escapeHtml(data.course.code)})<br/>
          Audio: <em>${data.audioRecord ? formatTime(data.audioRecord.durationSeconds) : 'übersprungen'}</em> | Transkript: <em>${data.transcript ? data.transcript.wordCount + ' Wörter' : 'keines'}</em><br/>
          Folien: <em>${data.slideDocument ? data.slideDocument.filename : 'übersprungen'}</em>
        `;
      }
    }

    if (data.course && data.course.id) {
      currentImportCourseId = data.course.id;
    }
    await loadImportCourses();
    await loadRecordCourses();

    if (bbbImportStatusText) {
      bbbImportStatusText.textContent = `Abgeschlossen um ${new Date().toLocaleTimeString()}!`;
    }

    // Complete universal live progress
    finishLiveProgress({
      title: `Vorlesung „${data.course?.name || 'Vorlesung'}“ importiert!`,
      details: `Audio, Folien und Transkription wurden erfolgreich extrahiert und in deinen Kurs eingebunden! <strong>+50 XP gutgeschrieben</strong>`,
      courseId: data.course?.id || currentImportCourseId,
    });
  } catch (err) {
    if (bbbImportProgressMsg) {
      bbbImportProgressMsg.innerHTML = `Fehler: ${escapeHtml(err.message)}`;
    }
    failLiveProgress(err.message);
    showToast(`Import-Fehler: ${err.message}`, 'error');
  } finally {
    if (btnStartBbbImport) btnStartBbbImport.disabled = false;
  }
}

if (btnStartBbbImport) {
  btnStartBbbImport.addEventListener('click', () => {
    executeBbbImport({ force: false });
  });
}

// ----------------------------------------------------------------------------
// Mode 4: OTH Amberg-Weiden Moodle Campus Sync
// ----------------------------------------------------------------------------
let moodleConfigCache = null;
let moodleIsSyncing = false;

async function loadMoodleStatus() {
  const headerBadge = document.getElementById('moodle-header-status-badge');
  const settingsBadge = document.getElementById('settings-moodle-status-badge');
  const settingsUser = document.getElementById('settings-moodle-user-text');
  const settingsDetails = document.getElementById('settings-moodle-details-text');
  const disconnectedCard = document.getElementById('moodle-disconnected-card');
  const connectedCard = document.getElementById('moodle-connected-card');

  try {
    const res = await apiFetch('/api/moodle/status');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    moodleConfigCache = data;

    const isConnected = Boolean(data.configured);

    // Update Header Badge in Tab 2
    if (headerBadge) {
      if (isConnected) {
        headerBadge.textContent = `Verbunden (${data.user?.fullname || 'Moodle-Konto'})`;
        headerBadge.style.background = 'var(--accent-green-subtle)';
        headerBadge.style.color = 'var(--accent-green)';
        headerBadge.style.borderColor = 'var(--accent-green-border)';
      } else {
        headerBadge.textContent = 'Nicht verbunden';
        headerBadge.style.background = 'rgba(255, 69, 58, 0.12)';
        headerBadge.style.color = 'var(--accent-red)';
        headerBadge.style.borderColor = 'rgba(255, 69, 58, 0.3)';
      }
    }

    // Update Settings Tab 7 Badge & Info
    if (settingsBadge) {
      settingsBadge.textContent = isConnected ? 'Verbunden' : 'Nicht verbunden';
      settingsBadge.style.background = isConnected ? 'var(--accent-green-subtle)' : 'rgba(255, 255, 255, 0.05)';
      settingsBadge.style.color = isConnected ? 'var(--accent-green)' : 'var(--text-secondary)';
      settingsBadge.style.borderColor = isConnected ? 'var(--accent-green-border)' : 'var(--border)';
    }
    if (settingsUser) {
      settingsUser.textContent = isConnected
        ? `Moodle aktiv · ${data.user?.fullname || 'Student'} (${data.user?.username || 'SSO'})`
        : 'Nicht verbunden';
    }
    if (settingsDetails) {
      const syncStr = data.lastSyncAt ? new Date(data.lastSyncAt).toLocaleString('de-DE') : 'Noch nicht synchronisiert';
      settingsDetails.textContent = isConnected
        ? `Server: ${data.baseUrl || ''} · Letzter Sync: ${syncStr}`
        : 'Verbinde deinen Moodle-Account im Reiter „Material & Übungen“ für automatischen Folien- und BBB-Sync.';
    }

    // Toggle Disconnected vs Connected Views
    if (disconnectedCard && connectedCard) {
      if (isConnected) {
        disconnectedCard.style.display = 'none';
        connectedCard.style.display = 'block';

        const nameEl = document.getElementById('moodle-user-fullname');
        const urlEl = document.getElementById('moodle-server-url');
        const syncEl = document.getElementById('moodle-last-sync-time');
        const avatarEl = document.getElementById('moodle-user-avatar');

        if (nameEl) nameEl.textContent = data.user?.fullname || 'Studierende';
        if (urlEl) urlEl.textContent = data.baseUrl || '';
        if (syncEl) syncEl.textContent = data.lastSyncAt ? new Date(data.lastSyncAt).toLocaleString('de-DE') : 'Noch nicht synchronisiert';
        if (avatarEl && data.user?.fullname) {
          const initials = data.user.fullname.split(' ').map((n) => n[0]).join('').substring(0, 2).toUpperCase();
          avatarEl.textContent = initials || 'OT';
        }

        renderMoodleCourses(data.cachedCourses || []);
      } else {
        disconnectedCard.style.display = 'block';
        connectedCard.style.display = 'none';
      }
    }
  } catch (err) {
    console.warn('loadMoodleStatus error:', err);
    if (headerBadge) headerBadge.textContent = 'Status-Fehler';
  }
}

function renderMoodleCourses(courses) {
  const container = document.getElementById('moodle-courses-container');
  const statCourses = document.getElementById('moodle-stat-courses-count');
  const statFiles = document.getElementById('moodle-stat-files-count');
  const statBbb = document.getElementById('moodle-stat-bbb-count');

  if (statCourses) statCourses.textContent = String(courses.length);

  let totalFiles = 0;
  let totalBbb = 0;

  courses.forEach((c) => {
    (c.sections || []).forEach((sec) => {
      (sec.modules || []).forEach((m) => {
        if (m.contents && m.contents.length > 0) totalFiles += m.contents.length;
        if (m.isBbb) totalBbb += 1;
      });
    });
  });

  if (statFiles) statFiles.textContent = String(totalFiles);
  if (statBbb) statBbb.textContent = String(totalBbb);

  if (!container) return;
  container.innerHTML = '';

  if (courses.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 2.5rem 1.5rem; color: var(--text-secondary); font-size: 0.88rem; background: rgba(0,0,0,0.2); border: 1px dashed var(--border); border-radius: 12px;">
        <div style="font-size: 2.2rem; margin-bottom: 0.5rem;">📚</div>
        <div style="font-weight: 600; color: var(--text-primary); margin-bottom: 0.35rem;">Bisher keine Kurse synchronisiert</div>
        <p style="margin: 0 0 1rem 0; font-size: 0.82rem;">Klicke oben auf „Kurse jetzt synchronisieren“, um deine Vorlesungen und Materialien direkt aus Moodle zu laden.</p>
        <button type="button" class="btn btn-primary" id="btn-moodle-empty-sync" style="font-size: 0.82rem; padding: 0.45rem 1.15rem;">
          Kurse jetzt abrufen
        </button>
      </div>
    `;
    document.getElementById('btn-moodle-empty-sync')?.addEventListener('click', syncMoodle);
    return;
  }

  // Known subjects mapping dictionary for labels & colors
  courses.forEach((c) => {
    const card = document.createElement('div');
    card.style.cssText = 'background: rgba(0, 0, 0, 0.25); border: 1px solid var(--border); border-radius: 12px; padding: 1.15rem;';

    const mappedBadgeHtml = `<span class="signal-tag">${escapeHtml(c.shortname || '')}</span>`;
    let cFiles = 0;
    let cBbb = 0;
    (c.sections || []).forEach((s) => {
      (s.modules || []).forEach((m) => {
        if (m.contents) cFiles += m.contents.length;
        if (m.isBbb) cBbb += 1;
      });
    });

    let sectionsHtml = '';
    const sections = c.sections || [];
    if (sections.length === 0) {
      sectionsHtml = `
        <div style="font-size: 0.78rem; color: var(--text-secondary); font-style: italic; padding: 0.5rem 0;">
          Keine Unterlagen oder Abschnitte im Kurscache gefunden. Klicke oben auf „Kurse jetzt synchronisieren“.
        </div>
      `;
    } else {
      sectionsHtml = sections
        .map((sec) => {
          const modules = sec.modules || [];
          const fileModules = modules.filter((m) => (m.contents && m.contents.length > 0) || m.isBbb);
          if (fileModules.length === 0) return '';

          const moduleItemsHtml = fileModules
            .map((mod) => {
              if (mod.isBbb) {
                return `
                  <div style="display: flex; justify-content: space-between; align-items: center; padding: 0.5rem 0.65rem; background: rgba(0,0,0,0.18); border: 1px solid rgba(191, 90, 242, 0.25); border-radius: 8px; margin-top: 0.35rem; gap: 0.5rem; flex-wrap: wrap;">
                    <div style="display: flex; align-items: center; gap: 0.5rem;">
                      <span style="font-size: 1.1rem;">🎥</span>
                      <div>
                        <strong style="font-size: 0.82rem; color: var(--text-primary);">${escapeHtml(mod.name)}</strong>
                        <div style="font-size: 0.72rem; color: var(--accent-purple);">BigBlueButton Live-Aufzeichnung</div>
                      </div>
                    </div>
                    <button type="button" class="btn btn-secondary btn-open-moodle-bbb" data-bbb-url="${escapeHtml(mod.url || '')}" style="font-size: 0.75rem; padding: 0.25rem 0.65rem;">
                      Online-Vorlesung öffnen
                    </button>
                  </div>
                `;
              }

              return (mod.contents || [])
                .map((file) => {
                  const ext = (file.filename || '').split('.').pop().toUpperCase();
                  const isPdf = ext === 'PDF';
                  const targetCourseId = currentImportCourseId || '';

                  return `
                    <div style="display: flex; justify-content: space-between; align-items: center; padding: 0.5rem 0.65rem; background: rgba(0,0,0,0.18); border: 1px solid var(--border); border-radius: 8px; margin-top: 0.35rem; gap: 0.5rem; flex-wrap: wrap;">
                      <div style="display: flex; align-items: center; gap: 0.55rem; min-width: 0; flex: 1;">
                        <span style="font-size: 1.05rem;">${isPdf ? '📄' : '📎'}</span>
                        <div style="min-width: 0;">
                          <div style="font-size: 0.82rem; font-weight: 500; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(file.filename)}">
                            ${escapeHtml(file.filename)}
                          </div>
                          <div style="font-size: 0.7rem; color: var(--text-secondary);">
                            ${file.filesize ? (file.filesize / 1024 / 1024).toFixed(2) + ' MB · ' : ''}${ext}
                          </div>
                        </div>
                      </div>
                      <button type="button" class="btn btn-primary btn-import-moodle-file" data-file-url="${escapeHtml(file.fileurl)}" data-target-course-id="${escapeHtml(targetCourseId)}" data-filename="${escapeHtml(file.filename)}" style="font-size: 0.75rem; padding: 0.3rem 0.75rem; white-space: nowrap;">
                        In Fach importieren
                      </button>
                    </div>
                  `;
                })
                .join('');
            })
            .join('');

          if (!moduleItemsHtml) return '';

          return `
            <div style="margin-top: 0.75rem;">
              <div style="font-size: 0.76rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-secondary); margin-bottom: 0.25rem;">
                ${escapeHtml(sec.name || 'Abschnitt')}
              </div>
              ${moduleItemsHtml}
            </div>
          `;
        })
        .filter(Boolean)
        .join('');
    }

    card.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 0.75rem;">
        <div>
          <h4 style="font-size: 0.96rem; font-weight: 600; color: var(--text-primary); margin: 0 0 0.2rem 0;">${escapeHtml(c.fullname)}</h4>
          <div style="font-size: 0.76rem; color: var(--text-secondary);">Moodle-ID: ${c.id} · ${escapeHtml(c.shortname || '')}</div>
        </div>
        <div style="display: flex; gap: 0.4rem; align-items: center; flex-wrap: wrap;">
          ${mappedBadgeHtml}
          <span class="signal-tag">${cFiles} PDFs/Folien</span>
          ${cBbb > 0 ? `<span class="signal-tag" style="background: var(--accent-purple-subtle); color: var(--accent-purple); border-color: var(--accent-purple-border);">${cBbb} BBB</span>` : ''}
        </div>
      </div>
      <div style="border-top: 1px solid var(--border); padding-top: 0.65rem;">
        ${sectionsHtml}
      </div>
    `;

    container.appendChild(card);
  });

  // Attach event listeners to newly created buttons
  container.querySelectorAll('.btn-open-moodle-bbb').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const url = e.currentTarget.dataset.bbbUrl;
      if (url) openMoodleBbb(url);
    });
  });

  container.querySelectorAll('.btn-import-moodle-file').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const targetBtn = e.currentTarget;
      const fileUrl = targetBtn.dataset.fileUrl;
      const targetCourseId = targetBtn.dataset.targetCourseId;
      const filename = targetBtn.dataset.filename;
      importMoodleResource(fileUrl, targetCourseId, filename, targetBtn);
    });
  });
}

async function connectMoodle() {
  const tokenInput = document.getElementById('moodle-token-input');
  const cookieInput = document.getElementById('moodle-cookie-input');
  const connectBtn = document.getElementById('btn-moodle-connect');
  const feedbackEl = document.getElementById('moodle-connect-feedback');

  const token = tokenInput?.value?.trim() || '';
  const sessionCookie = cookieInput?.value?.trim() || '';

  if (!token && !sessionCookie) {
    if (feedbackEl) {
      feedbackEl.textContent = 'Bitte trage dein Moodle-Token oder dein MoodleSession-Cookie ein.';
      feedbackEl.style.display = 'block';
    }
    showToast('Bitte Token oder Cookie eingeben.', 'warning');
    return;
  }

  if (feedbackEl) feedbackEl.style.display = 'none';
  if (connectBtn) {
    connectBtn.disabled = true;
    connectBtn.textContent = 'Verbindung wird geprüft...';
  }

  try {
    const res = await apiFetch('/api/moodle/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseUrl: document.getElementById('campus-moodle').value.trim(),
        token,
        sessionCookie,
      }),
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Verbindung fehlgeschlagen.');
    }

    if (tokenInput) tokenInput.value = '';
    if (cookieInput) cookieInput.value = '';

    showToast(`Erfolgreich verbunden mit Moodle (${data.user?.fullname || 'Moodle-Konto'})!`, 'success');
    await loadMoodleStatus();
  } catch (err) {
    if (feedbackEl) {
      feedbackEl.textContent = err.message || 'Moodle-Verbindung fehlgeschlagen.';
      feedbackEl.style.display = 'block';
    }
    showToast(`Verbindungsfehler: ${err.message}`, 'error');
  } finally {
    if (connectBtn) {
      connectBtn.disabled = false;
      connectBtn.textContent = 'Mit Moodle verbinden';
    }
  }
}

async function disconnectMoodle() {
  const confirmed = await showConfirmModal({
    title: 'Moodle-Verbindung trennen?',
    subtitle: 'Zugangsdaten & Kurscache entfernen',
    message: 'Möchtest du die Verbindung zum Moodle wirklich trennen? Deine bereits importierten Dokumente und Prüfungsfragen bleiben erhalten.',
    confirmText: 'Verbindung trennen',
    cancelText: 'Abbrechen',
    isDanger: true,
  });

  if (!confirmed) return;

  try {
    const res = await apiFetch('/api/moodle/disconnect', { method: 'POST' });
    if (!res.ok) throw new Error('Fehler beim Trennen.');
    showToast('Moodle-Verbindung erfolgreich getrennt.', 'info');
    await loadMoodleStatus();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function syncMoodle() {
  if (moodleIsSyncing) return;
  moodleIsSyncing = true;

  const syncBtn = document.getElementById('btn-moodle-sync');
  const spinner = document.getElementById('moodle-sync-spinner');

  if (syncBtn) syncBtn.disabled = true;
  if (spinner) spinner.style.display = 'inline-block';

  showToast('Synchronisiere Fächer, Vorlesungsfolien & BBB-Links mit Moodle...', 'info');

  try {
    const res = await apiFetch('/api/moodle/sync', { method: 'POST' });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Moodle-Sync fehlgeschlagen.');
    }

    showToast(`Moodle-Sync abgeschlossen: ${data.coursesCount} Kurse, ${data.totalFilesDiscovered} Folien & ${data.totalBbbDiscovered} BBB-Vorlesungen gefunden!`, 'success');
    await loadMoodleStatus();
  } catch (err) {
    showToast(`Sync-Fehler: ${err.message}`, 'error');
  } finally {
    moodleIsSyncing = false;
    if (syncBtn) syncBtn.disabled = false;
    if (spinner) spinner.style.display = 'none';
  }
}

async function importMoodleResource(fileUrl, targetCourseId, filename, buttonEl) {
  if (!fileUrl) {
    showToast('Keine Download-URL vorhanden.', 'warning');
    return;
  }

  const courseId = currentImportCourseId;
  if (!courseId) return showToast('Wähle zuerst ein Fach.', 'warning');

  if (buttonEl) {
    buttonEl.disabled = true;
    buttonEl.textContent = 'Importiere...';
  }

  startLiveProgress({
    title: `Moodle-Dokument „${filename}“ importieren`,
    subtitle: `Download aus Moodle & KI-Vollanalyse`,
    initialDetail: '1. Dokument wird sicher über die Moodle Web-Service API geladen...',
  });
  updateLiveProgress(1, 25, '1. PDF wird aus Moodle heruntergeladen...');

  try {
    updateLiveProgress(2, 45, '2. Dokumentenstruktur wird aufgebaut & Inhaltsverzeichnis indiziert...');

    const res = await apiFetch('/api/moodle/import-resource', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileUrl,
        targetCourseId: courseId,
        filename,
      }),
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Import fehlgeschlagen.');
    }

    updateLiveProgress(3, 75, '3. Gemini synthetisiert Kernkonzepte & Formeln aus den Folien...');

    const jobId = data.jobId;
    if (jobId) {
      let completed = false;
      let attempts = 0;
      while (!completed && attempts < 30) {
        await new Promise((r) => setTimeout(r, 800));
        attempts++;
        try {
          const jobRes = await apiFetch(`/api/import-jobs/${encodeURIComponent(jobId)}`);
          if (jobRes.ok) {
            const job = await jobRes.json();
            if (job.phase === 'CHUNKING' || job.phase === 'EXTRACTING_TEXT') {
              updateLiveProgress(2, 50, '2. Chunks werden extrahiert...');
            } else if (job.phase === 'ANALYZING_WITH_GEMINI' || job.phase === 'MERGING_CONCEPTS') {
              updateLiveProgress(3, 75, '3. Klausurrelevanz & Konzepte werden analysiert...');
            } else if (job.phase === 'SAVING_KNOWLEDGE' || job.phase === 'GENERATING_QUESTIONS') {
              updateLiveProgress(4, 90, '4. Prüfungsfragen werden generiert...');
            } else if (job.status === 'COMPLETED') {
              completed = true;
              break;
            } else if (job.status === 'FAILED') {
              throw new Error(job.error || 'KI-Job fehlgeschlagen.');
            }
          }
        } catch (pollErr) {
          console.warn('Poll step:', pollErr);
        }
      }
    } else {
      await new Promise((r) => setTimeout(r, 600));
      updateLiveProgress(4, 90, '4. Generiere Prüfungsfragen...');
      await new Promise((r) => setTimeout(r, 400));
    }

    finishLiveProgress({
      title: `Folien „${filename}“ erfolgreich importiert!`,
      details: `Das Dokument aus Moodle wurde vollständig analysiert. Neue Prüfungsfragen und FSRS-Karten stehen bereit! <strong>+50 XP gutgeschrieben</strong>`,
      courseId,
    });

    showToast(`„${filename}“ erfolgreich importiert!`, 'success');

    if (buttonEl) {
      buttonEl.textContent = '✓ Importiert';
      buttonEl.classList.remove('btn-primary');
      buttonEl.classList.add('btn-secondary');
      buttonEl.disabled = true;
    }

    if (courseId === currentImportCourseId) {
      await loadImportDocuments(courseId);
    }
  } catch (err) {
    failLiveProgress(err.message);
    showToast(`Moodle-Import fehlgeschlagen: ${err.message}`, 'error');
    if (buttonEl) {
      buttonEl.disabled = false;
      buttonEl.textContent = 'In Fach importieren';
    }
  }
}

function openMoodleBbb(bbbUrl) {
  if (!bbbUrl) return;
  setImportMode('bbb');
  const input = document.getElementById('bbb-url-input');
  if (input) {
    input.value = bbbUrl;
    document.getElementById('btn-inspect-bbb')?.click();
  }
}

window.syncMoodle = syncMoodle;
window.importMoodleResource = importMoodleResource;
window.openMoodleBbb = openMoodleBbb;
window.loadMoodleStatus = loadMoodleStatus;

// Moodle Event Listeners
document.getElementById('btn-moodle-connect')?.addEventListener('click', connectMoodle);
document.getElementById('btn-moodle-sync')?.addEventListener('click', syncMoodle);
document.getElementById('btn-moodle-disconnect')?.addEventListener('click', disconnectMoodle);
document.getElementById('btn-moodle-refresh-status')?.addEventListener('click', () => {
  loadMoodleStatus();
  showToast('Moodle-Status aktualisiert.', 'info');
});
document.getElementById('btn-settings-go-moodle')?.addEventListener('click', () => {
  switchToTab('import');
  setImportMode('moodle');
});

// Wire Next Action Cards
document.getElementById('btn-action-continue-learning')?.addEventListener('click', () => {
  loadLearningSession();
});
document.getElementById('btn-action-weak-topics')?.addEventListener('click', () => {
  loadLearningSession('weak');
});
document.getElementById('btn-action-exam-simulation')?.addEventListener('click', () => {
  activeGhostwriterCourse = selectedLearningCourse;
  switchToTab('ghostwriter');
});

// Topbar course pill shortcut: In-place popover dropdown
document.getElementById('topbar-course-pill')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const popover = document.getElementById('topbar-course-popover');
  if (popover) {
    popover.style.display = popover.style.display === 'none' ? 'flex' : 'none';
  }
});

document.addEventListener('click', (e) => {
  const popover = document.getElementById('topbar-course-popover');
  if (popover && !e.target.closest('#topbar-course-pill') && !e.target.closest('#topbar-course-popover')) {
    popover.style.display = 'none';
  }
});


// Courses view switchers & Add Course top button
document.getElementById('btn-add-course-top')?.addEventListener('click', () => {
  switchToTab('import');
  const form = document.getElementById('new-course-form-card');
  if (form) form.style.display = 'block';
});

document.getElementById('btn-courses-view-grid')?.addEventListener('click', (e) => {
  document.getElementById('btn-courses-view-list')?.classList.remove('active');
  e.currentTarget.classList.add('active');
  const grid = document.querySelector('#tab-courses .courses-grid-view');
  if (grid) {
    grid.classList.remove('is-list-view');
    grid.style.display = 'grid';
    grid.style.flexDirection = '';
  }
});

document.getElementById('btn-courses-view-list')?.addEventListener('click', (e) => {
  document.getElementById('btn-courses-view-grid')?.classList.remove('active');
  e.currentTarget.classList.add('active');
  const grid = document.querySelector('#tab-courses .courses-grid-view');
  if (grid) {
    grid.classList.add('is-list-view');
    grid.style.display = 'flex';
    grid.style.flexDirection = 'column';
  }
});

// ============================================================================
// EVIDENZBASIERTES KOGNITIVES LERNER-PROFILING (Diagnostic Assessment)
// ============================================================================
let userCognitiveProfile = null;
let diagnosticQuestions = [];
let diagnosticCurrentStep = 0;
let diagnosticAnswers = {};

async function loadCognitiveProfile() {
  try {
    const res = await apiFetch('/api/user/cognitive-profile');
    if (res.ok) {
      userCognitiveProfile = await res.json();
      updateCognitiveProfileUI();
    }
  } catch (e) {
    console.warn('[CognitiveProfile] Could not load profile:', e);
  }
}

function updateCognitiveProfileUI() {
  const labelEl = document.getElementById('topbar-profile-label');
  if (labelEl && userCognitiveProfile) {
    labelEl.textContent = 'Lernprofil';
  }
}

function setupDiagnosticAssessment() {
  const openBtn = document.getElementById('btn-open-diagnostic-assessment');
  const modal = document.getElementById('diagnostic-assessment-modal');
  const closeBtn = document.getElementById('btn-close-diagnostic-modal');
  const prevBtn = document.getElementById('btn-diag-prev');
  const nextBtn = document.getElementById('btn-diag-next');
  const retakeBtn = document.getElementById('btn-diag-retake');
  const saveCloseBtn = document.getElementById('btn-diag-save-close');

  if (openBtn && !openBtn.dataset.bound) {
    openBtn.dataset.bound = 'true';
    openBtn.addEventListener('click', openDiagnosticAssessmentModal);
  }

  if (closeBtn && !closeBtn.dataset.bound) {
    closeBtn.dataset.bound = 'true';
    closeBtn.addEventListener('click', closeDiagnosticModal);
  }

  modal?.addEventListener('click', (e) => {
    if (e.target === modal) closeDiagnosticModal();
  });

  if (prevBtn && !prevBtn.dataset.bound) {
    prevBtn.dataset.bound = 'true';
    prevBtn.addEventListener('click', () => {
      if (diagnosticCurrentStep > 0) {
        diagnosticCurrentStep--;
        renderDiagnosticStep();
      }
    });
  }

  if (nextBtn && !nextBtn.dataset.bound) {
    nextBtn.dataset.bound = 'true';
    nextBtn.addEventListener('click', async () => {
      const currentQ = diagnosticQuestions[diagnosticCurrentStep];
      if (!diagnosticAnswers[currentQ?.id]) {
        showToast('Bitte wähle eine Option aus, um fortzufahren.', 'info');
        return;
      }
      if (diagnosticCurrentStep < diagnosticQuestions.length - 1) {
        diagnosticCurrentStep++;
        renderDiagnosticStep();
      } else {
        await submitDiagnosticAnswers();
      }
    });
  }

  if (retakeBtn && !retakeBtn.dataset.bound) {
    retakeBtn.dataset.bound = 'true';
    retakeBtn.addEventListener('click', () => {
      diagnosticCurrentStep = 0;
      diagnosticAnswers = {};
      document.getElementById('diagnostic-quiz-step-view').style.display = 'block';
      document.getElementById('diagnostic-result-view').style.display = 'none';
      renderDiagnosticStep();
    });
  }

  if (saveCloseBtn && !saveCloseBtn.dataset.bound) {
    saveCloseBtn.dataset.bound = 'true';
    saveCloseBtn.addEventListener('click', () => {
      closeDiagnosticModal();
      showToast('Kognitive Lern-DNA erfolgreich angewendet & gespeichert!', 'success');
    });
  }
}

async function openDiagnosticAssessmentModal() {
  const modal = document.getElementById('diagnostic-assessment-modal');
  if (!modal) return;

  try {
    const res = await apiFetch('/api/assessment/questions');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    diagnosticQuestions = data.questions || [];

    diagnosticCurrentStep = 0;
    document.getElementById('diagnostic-quiz-step-view').style.display = 'block';
    document.getElementById('diagnostic-result-view').style.display = 'none';

    renderDiagnosticStep();
    modal.style.display = 'flex';
  } catch (err) {
    showToast('Fehler beim Laden des Profiling-Tests: ' + err.message, 'error');
  }
}

function closeDiagnosticModal() {
  const modal = document.getElementById('diagnostic-assessment-modal');
  if (modal) modal.style.display = 'none';
}

function renderDiagnosticStep() {
  if (diagnosticQuestions.length === 0) return;
  const q = diagnosticQuestions[diagnosticCurrentStep];
  const stepCounter = document.getElementById('diagnostic-step-counter');
  const dimTag = document.getElementById('diagnostic-dimension-tag');
  const refText = document.getElementById('diagnostic-scientific-ref');
  const titleEl = document.getElementById('diagnostic-question-title');
  const scenarioEl = document.getElementById('diagnostic-scenario-text');
  const optionsList = document.getElementById('diagnostic-options-list');
  const prevBtn = document.getElementById('btn-diag-prev');
  const nextBtn = document.getElementById('btn-diag-next');

  if (stepCounter) stepCounter.textContent = `Frage ${diagnosticCurrentStep + 1} von ${diagnosticQuestions.length}`;
  if (dimTag) dimTag.textContent = q.dimensionTitle.split('.')[1]?.trim() || 'Kognitives Profiling';
  if (refText) refText.textContent = `📚 Evidenz: ${q.scientificReference}`;
  if (titleEl) titleEl.textContent = q.question;
  if (scenarioEl) scenarioEl.textContent = q.scenario ? `Szenario: ${q.scenario}` : '';

  if (prevBtn) {
    prevBtn.disabled = diagnosticCurrentStep === 0;
    prevBtn.style.opacity = diagnosticCurrentStep === 0 ? '0.4' : '1';
  }

  if (nextBtn) {
    nextBtn.textContent = diagnosticCurrentStep === diagnosticQuestions.length - 1 ? 'Auswerten & Kalibrieren ✨' : 'Weiter ▶';
  }

  if (optionsList) {
    optionsList.innerHTML = q.options.map((opt) => {
      const isSelected = diagnosticAnswers[q.id] === opt.id;
      return `
        <div class="diagnostic-option-card ${isSelected ? 'selected' : ''}" data-opt-id="${opt.id}">
          ${escapeHtml(opt.text)}
        </div>
      `;
    }).join('');

    optionsList.querySelectorAll('.diagnostic-option-card').forEach((card) => {
      card.addEventListener('click', () => {
        optionsList.querySelectorAll('.diagnostic-option-card').forEach((c) => c.classList.remove('selected'));
        card.classList.add('selected');
        diagnosticAnswers[q.id] = card.dataset.optId;
      });
    });
  }
}

async function submitDiagnosticAnswers() {
  const nextBtn = document.getElementById('btn-diag-next');
  if (nextBtn) {
    nextBtn.disabled = true;
    nextBtn.textContent = 'Berechne Lern-DNA...';
  }

  try {
    const res = await apiFetch('/api/assessment/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: diagnosticAnswers }),
    });

    if (!res.ok) throw new Error('HTTP ' + res.status);
    userCognitiveProfile = await res.json();
    updateCognitiveProfileUI();

    // Render result screen
    document.getElementById('diagnostic-quiz-step-view').style.display = 'none';
    const resultView = document.getElementById('diagnostic-result-view');
    resultView.style.display = 'flex';

    document.getElementById('diag-res-profile-title').textContent = userCognitiveProfile.profileName;
    document.getElementById('diag-res-recommendation').textContent = `${userCognitiveProfile.primaryStrength} ${userCognitiveProfile.recommendation}`;
    document.getElementById('diag-res-scaffolding').textContent = userCognitiveProfile.scaffoldingLevel;
    document.getElementById('diag-res-explanation').textContent = userCognitiveProfile.explanationStyle;
    document.getElementById('diag-res-hint').textContent = userCognitiveProfile.hintStrategy;
    document.getElementById('diag-res-retention').textContent = `${(userCognitiveProfile.targetRetentionRate * 100).toFixed(0)}%`;

    const citationsList = document.getElementById('diag-res-citations');
    if (citationsList) {
      citationsList.innerHTML = userCognitiveProfile.scientificCitations.map((c) => `<li>${escapeHtml(c)}</li>`).join('');
    }
  } catch (err) {
    showToast('Auswertung fehlgeschlagen: ' + err.message, 'error');
  } finally {
    if (nextBtn) nextBtn.disabled = false;
  }
}

// ============================================================================
// FEATURE 2: PREDICTIVE KLAUSUR-GHOSTWRITER (Dozenten-DNA Engine)
// ============================================================================
let activeGhostwriterCourse = null;
let currentPredictiveExam = null;
let ghostwriterTimerInterval = null;
let ghostwriterSecondsLeft = 0;

async function loadGhostwriterScreen() {
  const submitExamBtn = document.getElementById('btn-ghostwriter-submit-exam');
  if (submitExamBtn && !submitExamBtn.dataset.bound) {
    submitExamBtn.dataset.bound = 'true';
    submitExamBtn.addEventListener('click', submitGhostwriterExam);
  }

  const resClose = document.getElementById('btn-close-ghostwriter-res-modal');
  const resCloseBottom = document.getElementById('btn-ghostwriter-res-close-bottom');
  if (resClose && !resClose.dataset.bound) {
    resClose.dataset.bound = 'true';
    resClose.addEventListener('click', () => {
      document.getElementById('ghostwriter-result-modal').style.display = 'none';
    });
  }
  if (resCloseBottom && !resCloseBottom.dataset.bound) {
    resCloseBottom.dataset.bound = 'true';
    resCloseBottom.addEventListener('click', () => {
      document.getElementById('ghostwriter-result-modal').style.display = 'none';
    });
  }
  const retryErrorsBtn = document.getElementById('btn-ghostwriter-retry-errors');
  if (retryErrorsBtn && !retryErrorsBtn.dataset.bound) {
    retryErrorsBtn.dataset.bound = 'true';
    retryErrorsBtn.addEventListener('click', () => {
      document.getElementById('ghostwriter-result-modal').style.display = 'none';
      if (currentPredictiveExam?.courseId) {
        selectedLearningCourse = currentPredictiveExam.courseId;
      }
      switchToTab('learning');
    });
  }

  await fetchAndRenderPredictiveExam();
}

async function fetchAndRenderPredictiveExam(forceRegenerate = false) {
  const heroEl = document.getElementById('ghostwriter-exam-hero');
  if (heroEl) {
    heroEl.innerHTML = '<div style="padding: 1.5rem; text-align: center; color: var(--text-secondary);">Lade Probeklausur …</div>';
  }

  try {
    const coursesRes = await apiFetch('/api/courses');
    const courses = await coursesRes.json();
    const filters = document.getElementById('ghostwriter-course-filters');
    const course =
      courses.find(c => c.id === activeGhostwriterCourse) ||
      courses.find(c => c.id === selectedLearningCourse && (c.conceptsCount || 0) > 0) ||
      courses.find(c => (c.conceptsCount || 0) > 0) ||
      courses[0];
    filters.replaceChildren();
    if (!course) {
      currentPredictiveExam = null;
      heroEl.textContent = 'Lege zuerst ein Fach an, um eine Probeklausur zu öffnen.';
      document.getElementById('ghostwriter-tasks-container').replaceChildren();
      document.getElementById('ghostwriter-history-card').style.display = 'none';
      return;
    }
    activeGhostwriterCourse = course.id;
    for (const item of courses) {
      const button = document.createElement('button');
      button.className = 'btn ' + (item.id === course.id ? 'btn-primary' : 'btn-secondary');
      button.textContent = item.name;
      button.onclick = () => { activeGhostwriterCourse = item.id; fetchAndRenderPredictiveExam(); };
      filters.append(button);
    }

    let examRes;
    if (forceRegenerate) {
      examRes = await apiFetch('/api/exams/predictive/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: course.id }),
      });
    } else {
      examRes = await apiFetch(`/api/exams/predictive/${encodeURIComponent(course.id)}`);
    }

    if (!examRes.ok) throw new Error('HTTP ' + examRes.status);
    currentPredictiveExam = await examRes.json();
    if (!currentPredictiveExam.tasks.length) {
      currentPredictiveExam = null;
      heroEl.textContent = 'Für dieses Fach fehlen noch belegte Aufgaben mit Lösungen. Analysiere deine Unterlagen oder gib eine Übung mit Lösung ein.';
      document.getElementById('ghostwriter-tasks-container').replaceChildren();
    } else renderPredictiveExam(currentPredictiveExam);
    loadGhostwriterSubmissionsHistory(course.id);
  } catch (err) {
    if (heroEl) heroEl.innerHTML = `<div style="color: var(--accent-red); padding: 1rem;">Fehler beim Laden der Klausur: ${err.message}</div>`;
  }
}

function renderPredictiveExam(exam) {
  const heroEl = document.getElementById('ghostwriter-exam-hero');
  const tasksContainer = document.getElementById('ghostwriter-tasks-container');
  if (!heroEl || !tasksContainer) return;

  const examArchiveKey = () => `semestra_exam_archive_v1:${loadedScope || 'default'}`;
  const loadExamArchive = () => {
    try { return JSON.parse(localStorage.getItem(examArchiveKey()) || '[]'); } catch (_) { return []; }
  };
  const archiveItems = loadExamArchive();

  let selectedPresetMinutes = 15;
  let selectedTargetCount = Math.min(12, exam.tasks.length);
  let examPhase = 'setup'; // 'setup' | 'quiz'
  let currentStepIndex = 0;
  let selectedRefFileName = '';

  heroEl.innerHTML = `
    <!-- PHASE 1: SIMPLE GUIDED SETUP -->
    <div id="exam-setup-view" class="exam-journey-view">
      <div class="exam-journey-head">
        <div>
          <span class="exam-journey-eyebrow">Schritt 1 · Einrichten</span>
          <h3>Probeklausur · ${escapeHtml(exam.courseName || exam.examTitle)}</h3>
          <p>Wähle den Stoff aus, lade optional eine Beispielklausur hoch und starte dann Frage für Frage.</p>
        </div>
        <span class="signal-tag">${exam.tasks.length} Aufgaben im Fach</span>
      </div>

      <div class="exam-journey-grid">
        <div class="exam-journey-field">
          <label for="exam-source-scope">1. Vorlesungen / Stoff auswählen</label>
          <select id="exam-source-scope">
            <option value="all">Alle Vorlesungen &amp; Folien</option>
            <option value="range-1-3">Vorlesung 1 bis 3</option>
            <option value="range-1-5">Vorlesung 1 bis 5</option>
          </select>
        </div>

        <div class="exam-journey-field">
          <label for="exam-target-count">2. Anzahl Fragen</label>
          <select id="exam-target-count">
            <option value="12" selected>12 Fragen (Kurz-Check)</option>
            <option value="20">20 Fragen (Standard)</option>
            <option value="32">32 Fragen (Voll-Training)</option>
          </select>
        </div>

        <div class="exam-journey-field">
          <label for="exam-preset-select">3. Zeitlimit</label>
          <select id="exam-preset-select">
            <option value="15" selected>15 Minuten (Kurz-Check)</option>
            <option value="45">45 Minuten (Halbe Klausur)</option>
            <option value="90">90 Minuten (Voll-Klausur)</option>
          </select>
        </div>

        <div class="exam-journey-field">
          <label for="exam-sample-upload">4. Beispielklausur (optional)</label>
          <input type="file" id="exam-sample-upload" accept=".pdf,.txt,.md" style="padding: 6px 8px;" />
          <small id="exam-sample-hint" style="display:block; margin-top:4px; font-size:0.72rem; color:var(--text-secondary);">Orientiert sich am Stil deiner Altklausur (KI-Erzeugung benötigt API-Key in KI-Setup).</small>
        </div>
      </div>

      <div class="exam-journey-actions">
        <button type="button" class="btn btn-secondary" id="btn-regen-exam" style="font-size:0.84rem;">↻ Fragen neu mischen</button>
        <button type="button" class="btn btn-primary exam-journey-start" id="btn-start-exam-simulation">
          Probeklausur starten →
        </button>
      </div>

      <div class="exam-archive-card" id="exam-archive-summary" style="margin-top:1rem; margin-bottom:0;">
        <div style="font-size:0.82rem;"><strong>Archiv:</strong> ${archiveItems.length} absolvierte Probeklausur(en)</div>
        <div class="exam-archive-list">
          ${archiveItems.length
            ? archiveItems.slice(0, 5).map((it) => `<span class="exam-archive-pill">${escapeHtml(it.course)} · ${escapeHtml(it.score)} (${escapeHtml(it.date)})</span>`).join('')
            : '<span style="font-size:0.78rem; color:var(--text-muted);">Noch kein Durchlauf abgeschlossen — starte deine erste Runde.</span>'}
        </div>
      </div>
    </div>

    <!-- PHASE 2: CALM QUESTION-BY-QUESTION PROGRESS -->
    <div id="exam-quiz-header" style="display:none;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:0.75rem; flex-wrap:wrap; margin-bottom:0.65rem;">
        <button type="button" class="btn btn-secondary" id="btn-exam-back-setup" style="font-size:0.78rem; padding:0.35rem 0.75rem;">← Einrichtung</button>
        <strong id="exam-step-label" style="font-size:0.9rem; color:var(--text-primary);">Frage 1 von ${exam.tasks.length}</strong>
        <button type="button" class="btn btn-primary" id="btn-exam-finish-top" style="font-size:0.78rem; padding:0.38rem 0.85rem;">Abgeben &amp; auswerten</button>
      </div>
      <div class="exam-progress-track"><div class="exam-progress-fill" id="exam-progress-fill" style="width:${Math.round(100 / Math.max(1, exam.tasks.length))}%;"></div></div>
      <div class="exam-step-bar" id="exam-step-bar" style="margin-top:0.75rem; margin-bottom:0;">
        <div class="exam-step-dots" id="exam-step-dots">
          ${exam.tasks.map((t, i) => `<button type="button" class="exam-step-dot${i === 0 ? ' current' : ''}" data-step-idx="${i}">${t.taskNumber}</button>`).join('')}
        </div>
        <div class="exam-step-nav" style="margin-top:0;">
          <button type="button" class="btn btn-secondary" id="btn-exam-prev" style="font-size:0.8rem; padding:0.38rem 0.8rem;">← Zurück</button>
          <button type="button" class="btn btn-primary" id="btn-exam-next" style="font-size:0.8rem; padding:0.38rem 0.9rem;">Weiter →</button>
        </div>
      </div>
    </div>
  `;

  // Populate real course documents into Folien selector
  if (exam.courseId) {
    apiFetch(`/api/courses/${encodeURIComponent(exam.courseId)}/documents`)
      .then((r) => (r.ok ? r.json() : { documents: [] }))
      .then((payload) => {
        const docs = Array.isArray(payload) ? payload : (payload.documents || []);
        const sel = document.getElementById('exam-source-scope');
        if (!sel || !Array.isArray(docs)) return;
        docs.forEach((d) => {
          const opt = document.createElement('option');
          opt.value = d.id || d.filename;
          opt.textContent = d.filename || 'Dokument';
          sel.append(opt);
        });
      })
      .catch(() => {});
  }

  document.getElementById('exam-sample-upload')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    const hint = document.getElementById('exam-sample-hint');
    if (file) {
      selectedRefFileName = file.name;
      if (hint) hint.textContent = `Ausgewählt: „${file.name}“ — für KI-Fragen aus dieser Datei hinterlege deinen Gemini API-Key unter KI-Setup.`;
      showToast(`Beispielklausur „${file.name}“ vorgemerkt.`, 'success');
    }
  });
  document.getElementById('exam-target-count')?.addEventListener('change', (e) => {
    selectedTargetCount = Number(e.target.value) || 12;
  });
  document.getElementById('exam-preset-select')?.addEventListener('change', (e) => {
    selectedPresetMinutes = Number(e.target.value) || 15;
  });

  function applyExamView() {
    const setupView = document.getElementById('exam-setup-view');
    const quizHeader = document.getElementById('exam-quiz-header');
    const cards = Array.from(tasksContainer.querySelectorAll('.ghostwriter-task-card'));
    const total = cards.length;
    if (setupView) setupView.style.display = examPhase === 'setup' ? 'block' : 'none';
    if (quizHeader) quizHeader.style.display = examPhase === 'quiz' ? 'block' : 'none';
    tasksContainer.style.display = examPhase === 'quiz' ? 'block' : 'none';

    cards.forEach((card, idx) => {
      card.hidden = examPhase !== 'quiz' || idx !== currentStepIndex;
    });
    const label = document.getElementById('exam-step-label');
    if (label) label.textContent = `Frage ${currentStepIndex + 1} von ${total}`;
    const fill = document.getElementById('exam-progress-fill');
    if (fill) fill.style.width = `${Math.round(((currentStepIndex + 1) / Math.max(1, total)) * 100)}%`;

    const prevBtn = document.getElementById('btn-exam-prev');
    const nextBtn = document.getElementById('btn-exam-next');
    if (prevBtn) prevBtn.disabled = currentStepIndex === 0;
    if (nextBtn) {
      nextBtn.textContent = currentStepIndex >= total - 1 ? 'Auswerten →' : 'Weiter →';
    }
    heroEl.querySelectorAll('.exam-step-dot').forEach((dot, idx) => {
      dot.classList.toggle('current', idx === currentStepIndex);
      const ans = document.getElementById(`student-answer-${exam.tasks[idx]?.taskNumber}`);
      dot.classList.toggle('answered', Boolean(ans && ans.value.trim()));
    });
  }

  heroEl.querySelectorAll('[data-step-idx]').forEach((dot) => {
    dot.addEventListener('click', () => {
      currentStepIndex = Number(dot.dataset.stepIdx) || 0;
      applyExamView();
    });
  });

  document.getElementById('btn-exam-back-setup')?.addEventListener('click', () => {
    examPhase = 'setup';
    applyExamView();
  });
  document.getElementById('btn-exam-finish-top')?.addEventListener('click', () => {
    submitGhostwriterExam();
  });
  document.getElementById('btn-exam-prev')?.addEventListener('click', () => {
    if (currentStepIndex > 0) {
      currentStepIndex--;
      applyExamView();
    }
  });
  document.getElementById('btn-exam-next')?.addEventListener('click', () => {
    if (currentStepIndex < exam.tasks.length - 1) {
      currentStepIndex++;
      applyExamView();
    } else {
      submitGhostwriterExam();
    }
  });

  document.getElementById('btn-start-exam-simulation')?.addEventListener('click', () => {
    examPhase = 'quiz';
    currentStepIndex = 0;
    startGhostwriterSimulation(selectedPresetMinutes);
    applyExamView();
  });
  document.getElementById('btn-regen-exam')?.addEventListener('click', () => {
    fetchAndRenderPredictiveExam(true);
  });

  tasksContainer.innerHTML = exam.tasks.map((task) => {
    let subtasksHtml = '';
    if (task.subTasks && task.subTasks.length > 0) {
      subtasksHtml = `
        <div style="display: flex; flex-direction: column; gap: 0.45rem; margin-top: 0.5rem;">
          ${task.subTasks.map((st) => `
            <div class="ghostwriter-subtask-box">
              <strong style="color: var(--accent-blue);">${escapeHtml(st.label)}</strong> ${escapeHtml(st.text)}
              <span class="signal-tag" style="float: right; font-size: 0.7rem;">${st.points} Pkt.</span>
            </div>
          `).join('')}
        </div>
      `;
    }

    return `
      <div class="ghostwriter-task-card" id="task-card-${task.taskNumber}">
        <div class="ghostwriter-task-header">
          <div>
            <div style="display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.25rem;">
              <span class="signal-tag" style="background: var(--accent-blue); color: #fff; font-weight: 700;">
                Aufgabe ${task.taskNumber}
              </span>
              <span class="signal-tag">${task.questionType}</span>
              ${task.examSignalOrigin ? `<span class="signal-tag" style="background: rgba(48, 209, 88, 0.15); color: #30D158;">🎙️ ${escapeHtml(task.examSignalOrigin)}</span>` : ''}
            </div>
            <h4 style="margin: 0; font-size: 1.05rem; font-weight: 600; color: var(--text-primary);">
              ${escapeHtml(task.title)}
            </h4>
          </div>

          <div style="text-align: right; white-space: nowrap;">
            <div style="font-weight: 700; font-size: 1.1rem; color: var(--accent-blue);">${task.points} Punkte</div>
            <div style="font-size: 0.74rem; color: var(--text-secondary);">Richtzeit: ~${task.timeEstimateMinutes} Min</div>
          </div>
        </div>

        <div style="font-size: 0.88rem; color: var(--text-primary); line-height: 1.55;">
          ${escapeHtml(task.prompt)}
        </div>

        ${subtasksHtml}

        ${task.options?.length ? `
          <input type="hidden" id="student-answer-${task.taskNumber}" value="" />
          <div class="exam-mc-options" data-mc-task="${task.taskNumber}">
            ${task.options.map((o, idx) => `
              <button type="button" class="exam-mc-btn" data-mc-task="${task.taskNumber}" data-mc-value="${escapeHtml(o.id)}">
                <span class="quiz-option-letter">${String.fromCharCode(65 + idx)}</span>
                <span>${escapeHtml(o.text)}</span>
              </button>
            `).join('')}
          </div>
        ` : `<textarea class="ghostwriter-answer-textarea" id="student-answer-${task.taskNumber}" placeholder="Deine Antwort"></textarea>`}

        <div style="display: flex; justify-content: flex-end; margin-top: 0.25rem;">
          <button type="button" class="btn btn-secondary" data-toggle-rubric="${task.taskNumber}" style="font-size: 0.76rem; padding: 0.35rem 0.75rem;">
            📑 Erwartungshorizont & Musterlösung
          </button>
        </div>

        <div class="ghostwriter-rubric-box" id="rubric-box-${task.taskNumber}" style="display: none;">
          <div style="font-weight: 700; color: var(--accent-green); margin-bottom: 0.4rem; font-size: 0.86rem;">
            Lösung aus deinen Kursunterlagen
          </div>
          <div style="margin-bottom: 0.5rem; color: var(--text-primary); font-weight: 600;">
            Endergebnis: ${escapeHtml(task.solution.finalAnswer)}
          </div>
          <div style="font-size: 0.8rem; color: var(--text-secondary); margin-bottom: 0.5rem;">
            <strong>Musterherleitung:</strong>
            <ul style="margin: 0.2rem 0 0 1.2rem; padding: 0;">
              ${task.solution.stepByStepDerivation.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}
            </ul>
          </div>
          <div style="font-size: 0.78rem; border-top: 1px solid rgba(48, 209, 88, 0.2); padding-top: 0.4rem;">
            <strong>Punkte-Raster:</strong>
            <ul style="margin: 0.2rem 0 0 1.2rem; padding: 0;">
              ${task.solution.gradingRubric.map((r) => `<li>${escapeHtml(r.step)} <strong>(+${r.points} Pkt)</strong></li>`).join('')}
            </ul>
          </div>
        </div>
      </div>
    `;
  }).join('');

  tasksContainer.querySelectorAll('[data-toggle-rubric]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const taskNum = btn.dataset.toggleRubric;
      const box = document.getElementById(`rubric-box-${taskNum}`);
      if (box) {
        const isHidden = box.style.display === 'none';
        box.style.display = isHidden ? 'block' : 'none';
        btn.textContent = isHidden ? '✕ Erwartungshorizont verbergen' : '📑 Erwartungshorizont & Musterlösung';
      }
    });
  });

  tasksContainer.querySelectorAll('.exam-mc-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const taskNum = btn.dataset.mcTask;
      const val = btn.dataset.mcValue || '';
      const hidden = document.getElementById(`student-answer-${taskNum}`);
      if (hidden) hidden.value = val;
      tasksContainer.querySelectorAll(`.exam-mc-btn[data-mc-task="${taskNum}"]`).forEach((b) => {
        b.classList.toggle('selected', b === btn);
      });
      applyExamView();
    });
  });

  tasksContainer.querySelectorAll('textarea').forEach((ta) => {
    ta.addEventListener('input', applyExamView);
  });
  applyExamView();
}

function startGhostwriterSimulation(durationMinutes = 90) {
  const timerBar = document.getElementById('ghostwriter-timer-bar');
  const timerDisplay = document.getElementById('ghostwriter-countdown-display');
  if (ghostwriterTimerInterval) clearInterval(ghostwriterTimerInterval);

  ghostwriterSecondsLeft = durationMinutes * 60;
  if (timerBar) timerBar.style.display = 'flex';

  function updateDisplay() {
    const m = Math.floor(ghostwriterSecondsLeft / 60);
    const s = ghostwriterSecondsLeft % 60;
    if (timerDisplay) timerDisplay.textContent = `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }

  updateDisplay();
  ghostwriterTimerInterval = setInterval(() => {
    ghostwriterSecondsLeft--;
    if (ghostwriterSecondsLeft <= 0) {
      clearInterval(ghostwriterTimerInterval);
      showToast('Die Prüfungszeit ist abgelaufen! Klausur wird automatisch abgegeben.', 'warning');
      submitGhostwriterExam();
    } else {
      updateDisplay();
    }
  }, 1000);

  showToast(`Klausur-Simulation gestartet! Du hast ${durationMinutes} Minuten Zeit.`, 'info');
  window.scrollTo({ top: 380, behavior: 'smooth' });
}

async function submitGhostwriterExam() {
  if (ghostwriterTimerInterval) clearInterval(ghostwriterTimerInterval);
  const timerBar = document.getElementById('ghostwriter-timer-bar');
  if (timerBar) timerBar.style.display = 'none';

  ghostwriterTimerInterval = null;
  if (!currentPredictiveExam) return;

  const taskAnswers = {};
  currentPredictiveExam.tasks.forEach((t) => {
    const el = document.getElementById(`student-answer-${t.taskNumber}`);
    if (el) taskAnswers[t.taskNumber] = el.value;
  });

  try {
    const res = await apiFetch('/api/exams/predictive/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        examId: currentPredictiveExam.id,
        courseId: currentPredictiveExam.courseId,
        taskAnswers,
      }),
    });

    if (!res.ok) throw new Error('HTTP ' + res.status);
    const result = await res.json();

    // Save completed exam run to local archive
    try {
      const key = `semestra_exam_archive_v1:${loadedScope || 'default'}`;
      const existing = JSON.parse(localStorage.getItem(key) || '[]');
      existing.unshift({
        course: result.courseName || currentPredictiveExam.courseCode || 'Kurs',
        score: `${result.percentage ?? 0}%`,
        points: `${result.earnedPoints ?? 0}/${result.totalPoints ?? 0}`,
        date: new Date().toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }),
      });
      localStorage.setItem(key, JSON.stringify(existing.slice(0, 20)));
    } catch (_) {}

    const modal = document.getElementById('ghostwriter-result-modal');
    const scorePct = Number(result.percentage ?? 0);
    const scoreColor = scorePct >= 80 ? '#059669' : scorePct >= 50 ? '#d97706' : '#dc2626';
    const scoreBg = scorePct >= 80 ? 'rgba(5,150,105,0.12)' : scorePct >= 50 ? 'rgba(217,119,6,0.14)' : 'rgba(220,38,38,0.12)';
    document.getElementById('ghostwriter-res-course-title').textContent = `${result.courseName}: Prüfungsauswertung`;
    const resGradeEl = document.getElementById('ghostwriter-res-grade');
    resGradeEl.textContent = result.grade;
    resGradeEl.style.color = scoreColor;
    document.getElementById('ghostwriter-res-grade-note').textContent = result.gradeNote;
    document.getElementById('ghostwriter-res-points').textContent = result.earnedPoints;
    document.getElementById('ghostwriter-res-total-points').textContent = result.totalPoints;
    const resPctEl = document.getElementById('ghostwriter-res-percentage');
    resPctEl.textContent = `${scorePct}%`;
    resPctEl.style.color = scoreColor;
    resPctEl.style.background = scoreBg;

    const tasksList = document.getElementById('ghostwriter-res-tasks-list');
    if (tasksList) {
      const weak = result.taskResults.filter((tr) => tr.earnedPoints < tr.maxPoints);
      const uniqueWeakTitles = [...new Set(weak.map((w) => w.title).filter(Boolean))];
      const correctCount = result.taskResults.length - weak.length;
      const weakHtml = uniqueWeakTitles.length
        ? `<div class="exam-weak-summary">
             <strong>Was du noch lernen solltest (${uniqueWeakTitles.length} ${uniqueWeakTitles.length === 1 ? 'Thema' : 'Themen'}):</strong>
             <div class="exam-weak-chips">${uniqueWeakTitles.map((t) => `<span>${escapeHtml(t)}</span>`).join('')}</div>
           </div>`
        : `<div class="exam-weak-summary is-good"><strong>Alle ${correctCount} Aufgaben vollständig richtig gelöst!</strong></div>`;

      tasksList.innerHTML = weakHtml + result.taskResults.map((tr) => {
        const isRight = tr.earnedPoints >= tr.maxPoints;
        const rubricHtml = Array.isArray(tr.rubricResults) && tr.rubricResults.length > 0
          ? `<div style="margin: 0.4rem 0; padding: 0.45rem 0.65rem; background: #f5f5f7; border-radius: 6px; font-size: 0.74rem; color: var(--text-secondary);">
               ${tr.rubricResults.map(r => `<div>${escapeHtml(r)}</div>`).join('')}
             </div>`
          : '';
        return `
          <div style="background: var(--bg-surface); border: 1px solid ${isRight ? 'rgba(5,150,105,0.28)' : 'rgba(220,38,38,0.26)'}; border-radius: 11px; padding: 0.85rem;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.35rem; gap:0.5rem;">
              <strong>${isRight ? '✓' : '✗'} Aufgabe ${tr.taskNumber}: ${escapeHtml(tr.title)}</strong>
              <span class="signal-tag" style="background: ${isRight ? 'rgba(5,150,105,0.12)' : 'rgba(220,38,38,0.10)'}; color: ${isRight ? '#047857' : '#b91c1c'}; font-weight: 700;">
                ${tr.earnedPoints} / ${tr.maxPoints} Pkt.
              </span>
            </div>
            <div style="font-size: 0.8rem; color: var(--text-secondary); margin-bottom: 0.35rem;">
              ${escapeHtml(tr.feedback)}
            </div>
            ${rubricHtml}
            <div style="font-size: 0.76rem; color: var(--accent-green);">
              <strong>Richtige Lösung:</strong> ${escapeHtml(tr.solution)}
            </div>
          </div>
        `;
      }).join('');
    }

    if (modal) {
      document.querySelectorAll('#toast-container .toast-item.toast-info').forEach((el) => el.remove());
      modal.style.display = 'flex';
    }
    if (result.passed) {
      addGamifyXp(200);
      triggerConfetti();
      showToast(`Klausur bestanden mit Note ${result.grade}! (+200 XP)`, 'success');
    }
    loadGhostwriterSubmissionsHistory(currentPredictiveExam.courseId);
  } catch (err) {
    showToast('Auswertung fehlgeschlagen: ' + err.message, 'error');
  }
}

async function loadGhostwriterSubmissionsHistory(courseId) {
  const card = document.getElementById('ghostwriter-history-card');
  const listEl = document.getElementById('ghostwriter-history-list');
  const summaryEl = document.getElementById('ghostwriter-history-summary');
  if (!card || !listEl) return;

  try {
    const url = courseId ? `/api/exams/submissions?courseId=${encodeURIComponent(courseId)}` : '/api/exams/submissions';
    const res = await apiFetch(url);
    if (!res.ok) return;
    const data = await res.json();
    const subs = data.submissions || [];
    if (subs.length === 0) {
      card.style.display = 'none';
      return;
    }

    card.style.display = 'block';
    summaryEl.textContent = `${subs.length} Versuche · Bestes Ergebnis ${Math.max(...subs.map(s=>s.percentage))} %`;

    listEl.innerHTML = subs.slice(0, 6).map((s, idx) => {
      const dateStr = s.submittedAt ? new Date(s.submittedAt).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
      return `
        <div style="min-width: 195px; padding: 0.6rem 0.85rem; background: var(--bg-surface); border: 1px solid var(--border); border-radius: 9px; flex-shrink: 0;">
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <span style="font-size: 0.72rem; color: var(--text-tertiary);">Simulation #${subs.length - idx}</span>
            <strong style="font-size: 0.88rem; color: var(--accent-green);">${s.percentage} %</strong>
          </div>
          <div style="font-size: 0.78rem; color: var(--text-primary); margin-top: 0.2rem;">
            ${s.pointsAwarded} / ${s.maxPoints} Pkt. (${s.percentage}%)
          </div>
          <div style="font-size: 0.68rem; color: var(--text-secondary); margin-top: 0.15rem;">${escapeHtml(dateStr)}</div>
        </div>
      `;
    }).join('');
  } catch (e) {
    console.warn('[GhostwriterHistory] Could not load submissions:', e);
  }
}

// ============================================================================
// FEATURE 3: SYNERGIE-RADAR (Cross-Subject Arbitrage Engine)
// ============================================================================
async function loadSynergyRadarScreen() {
  const gridEl = document.getElementById('synergy-hubs-grid');
  if (!gridEl) return;

  gridEl.innerHTML = '<div style="grid-column: 1 / -1; padding: 2rem; text-align: center; color: var(--text-secondary);">Berechne fachübergreifende Synergie-Matrix...</div>';

  try {
    const res = await apiFetch('/api/synergy/radar');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();

    if (!data.hubs.length) {
      gridEl.innerHTML = `
        <div class="synergy-example-banner">
          <span><strong>Beispiel-Ansicht:</strong> Sobald Materialien in mindestens zwei Fächern importiert sind, erkennt Semestra echte Querverbindungen automatisch.</span>
          <button type="button" class="btn btn-primary" id="btn-synergy-go-import" style="font-size:0.78rem; padding:0.35rem 0.8rem;">Material hinzufügen</button>
        </div>
        <section class="synergy-example-card" style="--synergy-color:#4f46e5;">
          <div class="synergy-bridge-chips"><span class="synergy-chip">Statistik</span><span>↔</span><span class="synergy-chip">Allgemeine Psychologie</span></div>
          <h3 style="margin:0; font-size:1.05rem;">Hypothesentest &amp; p-Wert</h3>
          <p style="margin:0; font-size:0.85rem; color:var(--text-secondary);">In <strong>Statistik</strong> rechnest du den Test — in <strong>Psychologie</strong> interpretierst du, was Signifikanz für Experimente bedeutet.</p>
          <span class="signal-tag" style="align-self:flex-start;">Beispiel</span>
        </section>
        <section class="synergy-example-card" style="--synergy-color:#b25000;">
          <div class="synergy-bridge-chips"><span class="synergy-chip">Wirtschaftsmathematik</span><span>↔</span><span class="synergy-chip">Statistik</span></div>
          <h3 style="margin:0; font-size:1.05rem;">Funktionen &amp; Verteilungsdichte</h3>
          <p style="margin:0; font-size:0.85rem; color:var(--text-secondary);">Ableitungen und Integrale aus <strong>Wirtschaftsmathematik</strong> erklären direkt Erwartungswert und Normalverteilung.</p>
          <span class="signal-tag" style="align-self:flex-start;">Beispiel</span>
        </section>
        <section class="synergy-example-card" style="--synergy-color:#0071e3;">
          <div class="synergy-bridge-chips"><span class="synergy-chip">Digitale Werkzeuge</span><span>↔</span><span class="synergy-chip">Informationsmanagement</span></div>
          <h3 style="margin:0; font-size:1.05rem;">Datenmodelle &amp; Analyse-Pipelines</h3>
          <p style="margin:0; font-size:0.85rem; color:var(--text-secondary);">Tabellen, Python/Excel-Strukturen und Datenqualität greifen in beiden Modulen direkt ineinander.</p>
          <span class="signal-tag" style="align-self:flex-start;">Beispiel</span>
        </section>
      `;
      gridEl.querySelector('#btn-synergy-go-import')?.addEventListener('click', () => switchToTab('import'));
      return;
    }
    gridEl.innerHTML = data.hubs.map(hub=>`
      <section class="card">
        <h3>${escapeHtml(hub.title)}</h3>
        <p>${hub.courseNames.map(escapeHtml).join(' · ')}</p>
        <p>Vergleiche, wie die beiden Fächer diesen Begriff verwenden.</p>
        ${hub.ready ? `<button class="btn btn-primary" data-start-synergy="${escapeHtml(hub.id)}">Gemeinsam üben</button>` : '<p>Für die gemeinsame Übung fehlen noch Fragen mit Quellen in einem der Fächer.</p>'}
      </section>`).join('');

    gridEl.querySelectorAll('[data-start-synergy]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const hubId = btn.getAttribute('data-start-synergy');
        await startRealInterleavedSession(hubId);
      });
    });
  } catch (err) {
    gridEl.innerHTML = `<div style="color: var(--accent-red); padding: 1rem;">Fehler beim Laden des Synergie-Radars: ${err.message}</div>`;
  }
}

// ============================================================================
// REAL INTERLEAVED SYNERGIE-SESSION ENGINE (Rohrer & Taylor 2007)
// ============================================================================
async function startRealInterleavedSession(hubId) {
  try {
    showToast('Lade fachübergreifende Interleaved Session...', 'info');
    const res = await apiFetch('/api/learning/session/interleaved', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hubId, count: 9 })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!data.questions || data.questions.length === 0) {
      showToast('Keine Fragen für diese Synergie-Gruppe gefunden.', 'warning');
      return;
    }

    currentQuizSession = {
      id: data.id || crypto.randomUUID(),
      questions: data.questions,
      isInterleaved: true,
      hubId: data.hubId,
      hubTitle: data.hubTitle
    };
    currentQuestionIndex = 0;
    sessionAttemptsLog = [];
    userTotalXp = 0;
    attemptPending = false;

    await switchToTab('learning', { preserveInterleavedSession: true });
    const xpEl = document.getElementById('duo-xp');
    if (xpEl) xpEl.textContent = `${userTotalXp} XP in dieser Session`;

    renderCurrentQuizQuestion();

    triggerConfetti();
    showToast(`Gemeinsame Übung gestartet.`, 'success');
  } catch (err) {
    console.error('Fehler beim Starten der Interleaved Session:', err);
    showToast('Konnte Interleaved Session nicht laden: ' + err.message, 'error');
  }
}

// ============================================================================
// ACTIVE RECALL COACHING TOOLS: 3-TIER HINTS, SOCRATIC TUTOR, FEYNMAN & CONFIDENCE
// ============================================================================
let currentHintLevel = 0;
let currentConfidenceLevel = 'confident';
let detectedBlindspotsCount = 0;

async function triggerSocraticTutor(customQuestion = '') {
  const tutorBox = document.getElementById('duo-tutor-box');
  const responseEl = document.getElementById('duo-tutor-response');
  const headerEl = document.getElementById('duo-tutor-header');
  if (!tutorBox || !responseEl) return;

  tutorBox.style.display = 'block';
  responseEl.textContent = '🧠 KI-Tutor analysiert das Konzept mit deiner persönlichen Lern-DNA…';

  const item = currentQuizSession?.questions?.[currentQuestionIndex];
  const q = item?.question || item;

  try {
    const res = await apiFetch('/api/tutor/explain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conceptId: q?.conceptId,
        conceptName: q?.conceptName || q?.prompt?.slice(0, 60),
        courseId: q?.courseId || selectedLearningCourse,
        userQuestion: customQuestion || `Erkläre mir dieses Prüfungsthema (${q?.prompt || ''}) kompakt und anschaulich nach meinem kognitiven Lernprofil.`
      })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (headerEl && data.profileApplied) {
      headerEl.textContent = `🧠 Sokratischer KI-Tutor (${data.profileApplied})`;
    }
    responseEl.textContent = data.explanation || 'Keine Erklärung verfügbar.';
  } catch (err) {
    responseEl.textContent = 'Fehler beim Abrufen des KI-Tutors: ' + err.message;
  }
}

function setupActiveRecallCoachingTools() {
  const bsCountEl = document.getElementById('compass-blindspot-count');
  if (bsCountEl) bsCountEl.textContent = String(detectedBlindspotsCount);

  // 1. Confidence Calibration Bar (Dunlosky & Rawson 2012)
  const confContainer = document.getElementById('duo-confidence-buttons');
  confContainer?.querySelectorAll('[data-confidence]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentConfidenceLevel = btn.getAttribute('data-confidence') || 'confident';
      confContainer.querySelectorAll('[data-confidence]').forEach((b) => {
        b.classList.remove('active');
        b.style.background = '';
        b.style.borderColor = '';
        b.style.color = '';
      });
      btn.classList.add('active');
      if (currentConfidenceLevel === 'confident') {
        btn.style.background = 'rgba(48, 209, 88, 0.14)';
        btn.style.borderColor = 'rgba(48, 209, 88, 0.45)';
        btn.style.color = '#30D158';
      } else if (currentConfidenceLevel === 'unsure') {
        btn.style.background = 'rgba(255, 159, 10, 0.14)';
        btn.style.borderColor = 'rgba(255, 159, 10, 0.45)';
        btn.style.color = '#FF9F0A';
      } else {
        btn.style.background = 'rgba(191, 90, 242, 0.14)';
        btn.style.borderColor = 'rgba(191, 90, 242, 0.45)';
        btn.style.color = '#BF5AF2';
      }
    });
  });

  // 2. Progressive 3-Tier Hint Button (Sweller 1988 Scaffolding)
  const hintBtn = document.getElementById('btn-duo-hint');
  const nextTierBtn = document.getElementById('btn-duo-hint-next-tier');
  const hintBox = document.getElementById('duo-hint-box');
  const hintTitle = document.getElementById('duo-hint-title');
  const hintContent = document.getElementById('duo-hint-content');

  async function requestNextHint() {
    const item = currentQuizSession?.questions?.[currentQuestionIndex];
    const q = item?.question || item;
    if (!q) return;

    currentHintLevel = Math.min(3, (currentHintLevel || 0) + 1);
    if (hintBox) hintBox.style.display = 'block';
    if (hintTitle) hintTitle.textContent = `💡 Kognitives Lösungsgerüst (Stufe ${currentHintLevel}/3)`;
    if (hintBtn) hintBtn.textContent = `💡 Tipp (${currentHintLevel}/3)`;
    if (nextTierBtn) nextTierBtn.style.display = currentHintLevel < 3 ? 'inline-flex' : 'none';
    if (hintContent) hintContent.textContent = 'Generiere gestuften Hinweis…';

    try {
      const res = await apiFetch('/api/learning/hint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: q.id, hintLevel: currentHintLevel })
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (hintContent) hintContent.textContent = data.hint;
    } catch (e) {
      if (hintContent) hintContent.textContent = q.explanation || 'Zerlege die Aufgabe Schritt für Schritt nach den Vorlesungsdefinitionen.';
    }
  }

  hintBtn?.addEventListener('click', requestNextHint);
  nextTierBtn?.addEventListener('click', requestNextHint);

  // 3. Socratic AI Tutor Button & Follow-up Input
  const tutorBtn = document.getElementById('btn-duo-tutor');
  const closeTutorBtn = document.getElementById('btn-close-duo-tutor');
  const tutorAskBtn = document.getElementById('btn-duo-tutor-ask');
  const tutorInput = document.getElementById('duo-tutor-question-input');

  tutorBtn?.addEventListener('click', () => triggerSocraticTutor());
  closeTutorBtn?.addEventListener('click', () => {
    const box = document.getElementById('duo-tutor-box');
    if (box) box.style.display = 'none';
  });
  tutorAskBtn?.addEventListener('click', () => {
    const val = tutorInput?.value?.trim();
    if (val) triggerSocraticTutor(val);
  });
  tutorInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const val = tutorInput?.value?.trim();
      if (val) triggerSocraticTutor(val);
    }
  });

  // 4. Feynman Self-Explanation Check (Chi 2014 Constructive Mode)
  const feynmanBtn = document.getElementById('btn-duo-feynman');
  const closeFeynmanBtn = document.getElementById('btn-close-duo-feynman');
  const submitFeynmanBtn = document.getElementById('btn-duo-feynman-submit');
  const feynmanTextarea = document.getElementById('duo-feynman-textarea');
  const feynmanFeedback = document.getElementById('duo-feynman-feedback');

  feynmanBtn?.addEventListener('click', () => {
    const box = document.getElementById('duo-feynman-box');
    if (box) {
      const isHidden = box.style.display === 'none' || !box.style.display;
      box.style.display = isHidden ? 'block' : 'none';
      if (isHidden) feynmanTextarea?.focus();
    }
  });
  closeFeynmanBtn?.addEventListener('click', () => {
    const box = document.getElementById('duo-feynman-box');
    if (box) box.style.display = 'none';
  });
  submitFeynmanBtn?.addEventListener('click', async () => {
    const text = feynmanTextarea?.value?.trim() || '';
    if (text.length < 15) {
      showToast('Bitte formuliere mindestens 1–2 vollständige Sätze in eigenen Worten.', 'warning');
      return;
    }
    const item = currentQuizSession?.questions?.[currentQuestionIndex];
    const q = item?.question || item;
    if (feynmanFeedback) feynmanFeedback.textContent = 'Prüfe deine Feynman-Erklärung…';

    try {
      const res = await apiFetch('/api/tutor/feynman', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conceptId: q?.conceptId,
          conceptName: q?.conceptName,
          questionPrompt: q?.explanation || q?.prompt,
          studentExplanation: text
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
      if (feynmanFeedback) {
        feynmanFeedback.innerHTML = `<strong style="color: #30D158;">${data.percentage}% Begriffsübereinstimmung (+${data.bonusXp} XP):</strong> ${escapeHtml(data.feedback)}`;
      }
      addGamifyXp(data.bonusXp || 30);
      userTotalXp += (data.bonusXp || 30);
      const xpEl = document.getElementById('duo-xp');
      if (xpEl) xpEl.textContent = `${userTotalXp} XP in dieser Session`;
      if (data.score >= 0.7) triggerConfetti();
      showToast(`🎙️ Feynman-Check erfolgreich! +${data.bonusXp} XP gutgeschrieben.`, 'success');
    } catch (err) {
      if (feynmanFeedback) feynmanFeedback.textContent = 'Fehler: ' + err.message;
    }
  });

  // 5. Daily Compass Quick Actions
  document.getElementById('btn-compass-synergy-sprint')?.addEventListener('click', () => {
    switchToTab('synergy');
  });
  document.getElementById('btn-compass-ghostwriter')?.addEventListener('click', () => {
    switchToTab('ghostwriter');
  });
}

// ============================================================================
// DIGITALER KLAUSUR-SCHMIERZETTEL (Persistent Formula & Calculation Draft)
// ============================================================================
function setupGhostwriterScratchpad() {
  const toggleBtn = document.getElementById('btn-toggle-ghostwriter-scratchpad');
  const closeBtn = document.getElementById('btn-close-scratchpad');
  const drawer = document.getElementById('ghostwriter-scratchpad-drawer');
  const textarea = document.getElementById('ghostwriter-scratchpad-textarea');

  if (!toggleBtn || !drawer || !textarea) return;

  const savedNotes = localStorage.getItem(studyScope + 'ghostwriter_scratchpad_notes');
  if (savedNotes) {
    textarea.value = savedNotes;
  }

  toggleBtn.addEventListener('click', () => {
    const isHidden = drawer.style.display === 'none' || !drawer.style.display;
    drawer.style.display = isHidden ? 'block' : 'none';
    if (isHidden) textarea.focus();
  });

  closeBtn?.addEventListener('click', () => {
    drawer.style.display = 'none';
  });

  textarea.addEventListener('input', () => {
    localStorage.setItem(studyScope + 'ghostwriter_scratchpad_notes', textarea.value);
  });
}

// ============================================================================
// STUNDENPLAN ICS-IMPORT & LIVE-VORLESUNGS-ERKENNUNG
// ============================================================================
let timetableEvents=[];
function updateWelcome() {
  const name=activeUserProfileData?.fullName?.trim().split(/\s+/)[0];
  document.getElementById('start-title').textContent=name ? 'Willkommen, '+name+'.' : 'Deine erste Lernrunde';
  document.getElementById('start-copy').textContent='Wähle ein Fach und lade dein Skript hoch. Oder starte ohne KI mit einer eigenen Frage und Lösung.';
  const upcoming=timetableEvents.find(e=>Date.parse(e.dtend)>Date.now());
  const open=document.getElementById('start-plan');
  open.hidden=!timetableEvents.length;
  open.textContent=upcoming ? new Date(upcoming.dtstart).toLocaleString('de-DE',{weekday:'short',hour:'2-digit',minute:'2-digit'})+' · '+upcoming.summary+' →' : 'Stundenplan ansehen →';
  open.onclick=()=>switchToTab('schedule');
}
let refreshPlan, planner;
async function setupScheduleIcsImport() {
  const byId=id=>document.getElementById(id);
  const input=byId('schedule-ics-file-input');
  const calendar=studyScope+'schedule_imported_ics_events';
  planner=createPlanner({
    api:apiFetch, profile:()=>activeUserProfileData, manual:studyScope+'tutor_agenda_manual',
    notify:showToast, refresh:()=>refreshPlan(),
    record:event=>{switchToTab('record');lectureTitleInput.value=event.summary;},
    setup:()=>loadUserProfile(true)
  });
  byId('btn-schedule-import-ics').onclick = () => input.click();
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      if(file.size>2*1024*1024)throw Error('Die Kalenderdatei darf höchstens 2 MB groß sein.');
      const text = await file.text();
      const post=path=>apiFetch('/api/schedule/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({icsContent:text})});
      const preview=await post('preview');
      const data=await preview.json();
      if(!preview.ok) throw Error(data.error);
      if(!confirm(data.events.length+' Termine übernehmen? '+(data.limited?'Maximal 400 Termine pro Serie. ':'')+'Der bisherige Import wird ersetzt. Eigene Termine bleiben erhalten.'))return;
      const res=await post('calendar');
      if(!res.ok)throw Error('Kalender konnte nicht gespeichert werden.');
      await refreshPlan();
      showToast(timetableEvents.length+' Termine importiert.','success');
    } catch (error) { showToast(error.message,'error'); }
    finally { input.value = ''; }
  };
  refreshPlan=async()=>{
    const res=await apiFetch('/api/schedule/calendar');
    if(!res.ok) throw Error('Stundenplan konnte nicht geladen werden.');
    const {events,blocks=[]}=await res.json();
    timetableEvents=planner.set(events ?? JSON.parse(localStorage.getItem(calendar)||'[]'),blocks);
    updateWelcome();
  };
  await refreshPlan().catch(()=>{planner.set([],[]);updateWelcome();showToast('Stundenplan konnte nicht geladen werden.','warning');});
}

// ============================================================================
// UNIVERSAL USER PROFILE & ONBOARDING WIZARD ENGINE
// ============================================================================
let activeUserProfileData = null;
const journey=createJourney({api:apiFetch,go:switchToTab,readFile:readFileAsDataURL,profile:()=>activeUserProfileData,
  learn:(id,q)=>{firstQuestionId=q;startLearningForCourse(id);},
  material:id=>{openImportForCourse(id);setImportMode('docs');}
});
const openSetup = createSetup(apiFetch, async saved => {
  if(saved.scope!==loadedScope) {location.reload();return;}
  selectedLearningCourse=null;
  await loadUserProfile(false,true);
  await switchToTab('learning');
  loadAiSettings();
  loadRecordCourses();
  document.querySelector('.app-container').classList.add('landing');
  setTimeout(()=>document.querySelector('.app-container').classList.remove('landing'),900);
});

async function loadUserProfile(edit = false, refresh = false) {
  try {
    const res = await apiFetch('/api/user/profile');
    if (!res.ok) throw new Error();
    const data = await res.json();
    activeUserProfileData = data.profile;
    const profile = data.profile;
    document.getElementById('study-label').textContent = [profile.universityCode, profile.degreeProgram].filter(Boolean).join(' · ');
    loadedScope = data.scope;
    studyScope = data.scope === 'primary' ? '' : data.scope + ':';
    if(refresh) await refreshPlan();
    else if (!edit) {
      detectedBlindspotsCount = Number(localStorage.getItem(studyScope + 'oth_ai_blindspots_count')) || 0;
      await setupScheduleIcsImport();
      setupGhostwriterScratchpad();
    }
    updateGamifyBarUI();
    const name = profile.fullName || 'Mein Profil';
    document.getElementById('sidebar-user-fullname').textContent = name;
    document.getElementById('sidebar-user-avatar').textContent = profile.fullName ? name.split(/\s+/).slice(0,2).map(p=>p[0]).join('').toUpperCase() : 'T';
    document.getElementById('sidebar-user-university').textContent = profile.universityCode || 'Hochschule wählen';
    document.getElementById('sidebar-profile-level-badge').textContent = 'Profil bearbeiten';
    const notes = document.getElementById('campus-notes');
    notes.hidden = !data.notes?.length;
    notes.replaceChildren();
    if (data.notes?.length) {
      const summary = document.createElement('summary');
      summary.textContent = profile.universityName + ' · Hochschulinfos';
      notes.append(summary);
      renderSources(notes, data.notes);
    }
    const greeting = document.getElementById('compass-greeting-title');
    if (greeting) greeting.textContent = profile.fullName ? 'Dein Lernplan, ' + name.split(' ')[0] : 'Dein Lernplan';
    const moodle = document.getElementById('campus-moodle');
    if (moodle && !moodleConfigCache?.configured) {
      moodle.value = data.university?.lmsType === 'moodle' ? data.university.defaultLmsUrl : '';
    }
    const term = document.getElementById('new-course-sem');
    if (term && profile.currentSemester) term.value = profile.currentSemester;
    const replay = new URLSearchParams(location.search).get('intro') === '1';
    const requested = new URLSearchParams(location.search).get('stundenplan');
    const semester = requested && /^\d{1,2}$/.test(requested) && +requested>0 && +requested<=30 ? requested : '';
    if (!refresh && (edit || replay || semester || !profile.onboardingCompleted)) openSetup(data, replay,semester);
    if(requested){
      const current=new URL(location.href);
      current.searchParams.delete('stundenplan');
      history.replaceState(null,'',current);
    }
    if (replay) {
      const current = new URL(location.href);
      current.searchParams.delete('intro');
      history.replaceState(null, '', current);
    }
  } catch (error) {
    console.error(error);
    showToast('Profil konnte nicht geladen werden. Bitte öffne dein Profil erneut.', 'error');
  } finally {
    document.body.classList.remove('booting');
  }
}
document.getElementById('topbar-debug-indicator').onclick = () => switchToTab('ai-settings');
const profileButton = document.getElementById('sidebar-user-card');
profileButton.onclick = () => loadUserProfile(true);
document.getElementById('schedule-discover').onclick=()=>loadUserProfile(true);
profileButton.onkeydown = e => {
  if (['Enter',' '].includes(e.key)) { e.preventDefault(); profileButton.click(); }
};
document.getElementById('btn-mobile-open-onboarding').onclick = () => loadUserProfile(true);
document.getElementById('start-course').onclick=()=>journey.start();
document.getElementById('guide-material').onclick=()=>journey.start(currentImportCourseId);
for(const id of ['guide-open','start-tour']) document.getElementById(id).onclick=()=>journey.intro();

// Recording mode & visualizer controls
document.querySelectorAll('#record-mode-control [data-record-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (isRecording) return;
    recordMode = btn.dataset.recordMode || 'lecture';
    document.querySelectorAll('#record-mode-control [data-record-mode]').forEach((b) => b.classList.toggle('active', b === btn));
    if (liveSttBadge) {
      liveSttBadge.textContent = recordMode === 'memo' ? 'Reines Audio-Memo' : recordMode === 'note' ? 'Kurznotiz (STT)' : 'Whisper Live-STT';
    }
  });
});
document.querySelectorAll('#viz-mode-control [data-viz-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.vizMode || 'wave';
    audioVisualizer.setMode(mode);
    document.querySelectorAll('#viz-mode-control [data-viz-mode]').forEach((b) => b.classList.toggle('active', b === btn));
  });
});
let vizDemoOn = false;
document.getElementById('btn-viz-demo')?.addEventListener('click', (e) => {
  vizDemoOn = !vizDemoOn;
  audioVisualizer.setDemo(vizDemoOn);
  const badge = document.getElementById('viz-demo-badge');
  if (badge) badge.hidden = !vizDemoOn;
  e.currentTarget.textContent = vizDemoOn ? 'Vorschau stoppen' : 'Demo-Vorschau';
});

// ----------------------------------------------------------------------------
// First-visit blurred consent & tab intro guides + Impressum/Datenschutz modal
// ----------------------------------------------------------------------------
const introKey = (name) => `semestra_seen_${name}_v1:${loadedScope || 'default'}`;

function maybeShowTabIntro(tab) {
  const overlays = [
    { tab: 'record', id: 'record-consent-overlay' },
    { tab: 'vault', id: 'vault-intro-overlay' },
    { tab: 'import', id: 'import-intro-overlay' },
    { tab: 'ghostwriter', id: 'ghostwriter-result-modal' },
    { tab: 'learning', id: 'learning-method-overlay' },
  ];
  for (const item of overlays) {
    if (item.tab !== tab) {
      const other = document.getElementById(item.id);
      if (other) other.style.display = 'none';
    }
  }
  if (activeTab !== tab) return;
  if (tab === 'record' && localStorage.getItem(introKey('record_consent')) !== '1') {
    const ov = document.getElementById('record-consent-overlay');
    const cb = document.getElementById('record-gate-checkbox');
    const btn = document.getElementById('btn-record-gate-approve');
    if (cb) cb.checked = false;
    if (btn) btn.disabled = true;
    if (ov) ov.style.display = 'flex';
  }
  if (tab === 'vault' && localStorage.getItem(introKey('vault_intro')) !== '1') {
    const ov = document.getElementById('vault-intro-overlay');
    if (ov) ov.style.display = 'flex';
  }
  if (tab === 'import' && localStorage.getItem(introKey('import_intro')) !== '1') {
    const ov = document.getElementById('import-intro-overlay');
    if (ov) ov.style.display = 'flex';
  }
}

document.getElementById('record-gate-checkbox')?.addEventListener('change', (e) => {
  const btn = document.getElementById('btn-record-gate-approve');
  if (btn) btn.disabled = !e.target.checked;
});
document.getElementById('btn-record-gate-back')?.addEventListener('click', () => {
  document.getElementById('record-consent-overlay').style.display = 'none';
  switchToTab('learning');
});
document.getElementById('btn-record-gate-approve')?.addEventListener('click', () => {
  localStorage.setItem(introKey('record_consent'), '1');
  const inlineCb = document.getElementById('record-consent-checkbox');
  if (inlineCb) inlineCb.checked = true;
  document.getElementById('record-consent-overlay').style.display = 'none';
  showToast('Einwilligung bestätigt. Aufnahme ist freigeschaltet.', 'success');
});
document.getElementById('btn-vault-intro-ok')?.addEventListener('click', () => {
  localStorage.setItem(introKey('vault_intro'), '1');
  document.getElementById('vault-intro-overlay').style.display = 'none';
});
document.getElementById('btn-import-intro-ok')?.addEventListener('click', () => {
  localStorage.setItem(introKey('import_intro'), '1');
  document.getElementById('import-intro-overlay').style.display = 'none';
});

// Impressum & Datenschutzerklärung Modal
function openLegalModal(section = 'impressum') {
  const modal = document.getElementById('legal-modal');
  const impPanel = document.getElementById('legal-panel-impressum');
  const dsPanel = document.getElementById('legal-panel-datenschutz');
  const impBtn = document.getElementById('btn-legal-tab-impressum');
  const dsBtn = document.getElementById('btn-legal-tab-datenschutz');
  if (!modal) return;
  const isImp = section === 'impressum';
  if (impPanel) impPanel.style.display = isImp ? 'block' : 'none';
  if (dsPanel) dsPanel.style.display = isImp ? 'none' : 'block';
  impBtn?.classList.toggle('active', isImp);
  dsBtn?.classList.toggle('active', !isImp);
  modal.style.display = 'flex';
}
document.getElementById('btn-open-impressum')?.addEventListener('click', () => openLegalModal('impressum'));
document.getElementById('btn-open-datenschutz')?.addEventListener('click', () => openLegalModal('datenschutz'));
document.getElementById('btn-open-impressum-mobile')?.addEventListener('click', () => openLegalModal('impressum'));
document.getElementById('btn-open-datenschutz-mobile')?.addEventListener('click', () => openLegalModal('datenschutz'));
document.getElementById('btn-legal-tab-impressum')?.addEventListener('click', () => openLegalModal('impressum'));
document.getElementById('btn-legal-tab-datenschutz')?.addEventListener('click', () => openLegalModal('datenschutz'));
document.getElementById('btn-close-legal-modal')?.addEventListener('click', () => {
  document.getElementById('legal-modal').style.display = 'none';
});
document.getElementById('btn-legal-modal-ok')?.addEventListener('click', () => {
  document.getElementById('legal-modal').style.display = 'none';
});
document.getElementById('legal-modal')?.addEventListener('click', (e) => {
  if (e.target.id === 'legal-modal') e.target.style.display = 'none';
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const legal = document.getElementById('legal-modal');
  if (legal && legal.style.display !== 'none') legal.style.display = 'none';
});
document.getElementById('btn-open-learning-methods')?.addEventListener('click', () => {
  const ov = document.getElementById('learning-method-overlay');
  if (ov) ov.style.display = 'flex';
});
document.getElementById('btn-close-learning-methods')?.addEventListener('click', () => {
  const ov = document.getElementById('learning-method-overlay');
  if (ov) ov.style.display = 'none';
});
document.getElementById('learning-method-overlay')?.addEventListener('click', (e) => {
  if (e.target === e.currentTarget) e.currentTarget.style.display = 'none';
});
document.querySelectorAll('[data-learning-method]').forEach((btn) => {
  btn.addEventListener('click', () => startLearningWithMethod(btn.dataset.learningMethod || 'ALL'));
});
document.getElementById('btn-learning-back-starter')?.addEventListener('click', () => {
  learningSessionActive = false;
  syncLearningStarterVisibility();
});

document.getElementById('btn-science-upload-paper')?.addEventListener('click', () => {
  switchToTab('import');
  showToast('Wähle ein Fach und ziehe dein Paper als PDF oder Markdown hinein.', 'info');
});

// Daily focus stats helper (stored per profile scope)
const focusStatsKey = () => `semestra_focus_stats_v1:${loadedScope || 'default'}:${new Date().toISOString().slice(0, 10)}`;
function loadFocusStats() {
  try { return JSON.parse(localStorage.getItem(focusStatsKey()) || '{"sessions":0,"minutes":0}'); } catch (_) { return { sessions: 0, minutes: 0 }; }
}
function saveFocusStats(stats) {
  try { localStorage.setItem(focusStatsKey(), JSON.stringify(stats)); } catch (_) {}
}
function renderFocusStats() {
  const s = loadFocusStats();
  const sEl = document.getElementById('timer-sessions-today');
  const mEl = document.getElementById('timer-minutes-today');
  if (sEl) sEl.textContent = String(s.sessions || 0);
  if (mEl) mEl.textContent = `${s.minutes || 0} Min`;
}

// Persistent compact Focus Timer in sidebar footer → opens dedicated animated Timer tab
const TIMER_CIRC = 2 * Math.PI * 118;
focusTimer = createFocusTimer(document.getElementById('sidebar-focus-timer'), {
  getScope: () => loadedScope || 'default',
  getActiveCourseLabel: () => document.getElementById('duo-active-course-pill')?.textContent?.trim() || '',
  getActiveAccent: () => {
    const label = document.getElementById('duo-active-course-pill')?.textContent?.trim() || '';
    return getCourseAccent(label).color;
  },
  isMuted: () => isRecording,
  onOpenTab: () => switchToTab('timer'),
  onStateChange: ({ status, modeMinutes, progressPct, formatted, courseLabel, accent }) => {
    const timeEl = document.getElementById('timer-stage-time');
    const statusEl = document.getElementById('timer-stage-status');
    const ringEl = document.getElementById('timer-ring-progress');
    const glowEl = document.getElementById('timer-ring-glow');
    const toggleBtn = document.getElementById('btn-timer-stage-toggle');
    const courseEl = document.getElementById('timer-stage-course-pill');
    const gStart = document.getElementById('timer-grad-start');
    const gEnd = document.getElementById('timer-grad-end');
    const accentObj = getCourseAccent(courseLabel || '');
    if (timeEl) timeEl.textContent = formatted;
    if (courseEl) courseEl.textContent = courseLabel || 'Freier Fokus';
    if (gStart) gStart.setAttribute('stop-color', accent || accentObj.color);
    if (gEnd) gEnd.setAttribute('stop-color', accentObj.end || accentObj.color);
    if (ringEl) {
      ringEl.style.strokeDasharray = `${TIMER_CIRC}`;
      // Full gradient ring at start, smoothly depleting as time counts down
      const remainingFrac = status === 'idle' && progressPct === 0 ? 1 : Math.max(0, 1 - progressPct / 100);
      ringEl.style.strokeDashoffset = `${TIMER_CIRC * (1 - remainingFrac)}`;
    }
    if (glowEl) {
      glowEl.classList.toggle('is-running', status === 'running');
      glowEl.style.setProperty('--glow-color', accent || accentObj.color);
    }
    if (statusEl) {
      statusEl.textContent = status === 'running' ? 'Konzentration läuft …' : status === 'paused' ? 'Pausiert' : 'Bereit zum Start';
    }
    if (toggleBtn) {
      toggleBtn.textContent = status === 'running' ? '⏸ Pause' : status === 'paused' ? '▶ Weiter' : '▶ Fokus starten';
    }
    document.querySelectorAll('#timer-stage-presets [data-timer-min]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.timerMin) === modeMinutes);
    });
    renderFocusStats();
  },
  onComplete: ({ modeMinutes, muted }) => {
    const s = loadFocusStats();
    s.sessions = (s.sessions || 0) + 1;
    s.minutes = (s.minutes || 0) + Number(modeMinutes || 0);
    saveFocusStats(s);
    renderFocusStats();
    if (!muted) showToast(`Fokus-Phase (${modeMinutes} Min) abgeschlossen.`, 'success');
  },
});

document.getElementById('btn-timer-stage-toggle')?.addEventListener('click', () => focusTimer?.toggle());
document.getElementById('btn-timer-stage-reset')?.addEventListener('click', () => focusTimer?.reset());
document.querySelectorAll('#timer-stage-presets [data-timer-min]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const min = Number(btn.dataset.timerMin) || 25;
    const lbl = document.getElementById('timer-stage-mode-label');
    if (lbl) lbl.textContent = btn.dataset.timerLabel || 'Fokus-Session';
    const customInput = document.getElementById('timer-custom-min');
    if (customInput) customInput.value = String(min);
    focusTimer?.setMinutes(min);
  });
});
document.getElementById('timer-custom-min')?.addEventListener('change', (e) => {
  const val = Math.max(1, Math.min(180, Number(e.target.value) || 25));
  e.target.value = String(val);
  focusTimer?.setMinutes(val);
});

// Live clock + real exam countdown on Lernen tab
function updateLearningClockAndCountdown() {
  const clockEl = document.getElementById('learning-live-clock');
  const dateEl = document.getElementById('learning-live-date');
  const now = new Date();
  if (clockEl) {
    clockEl.textContent = now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }
  if (dateEl) {
    dateEl.textContent = now.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short' });
  }
}
async function refreshLearningCountdown() {
  const chip = document.getElementById('learning-exam-countdown');
  if (!chip) return;
  try {
    const res = await apiFetch('/api/courses');
    if (!res.ok) return;
    const courses = await res.json();
    const upcoming = courses
      .filter((c) => c.exam?.examDate && !Number.isNaN(Date.parse(c.exam.examDate)))
      .map((c) => ({ name: c.name, days: Math.ceil((Date.parse(c.exam.examDate) - Date.now()) / 86400000) }))
      .filter((x) => x.days >= 0)
      .sort((a, b) => a.days - b.days)[0];
    if (upcoming) {
      chip.hidden = false;
      chip.textContent = upcoming.days === 0
        ? `Klausur heute: ${upcoming.name}`
        : `Nächste Klausur: ${upcoming.name} in ${upcoming.days} Tagen`;
    } else {
      chip.hidden = true;
    }
  } catch (_) {}
}
updateLearningClockAndCountdown();
const learningClockTimer = setInterval(updateLearningClockAndCountdown, 30000);
refreshLearningCountdown();

// Initial boot
loadAiSettings();
loadMoodleStatus();
loadRecordCourses();
loadCognitiveProfile();
loadUserProfile().then(() => {
  focusTimer?.syncContext();
  switchToTab(location.hash === '#plan' ? 'schedule' : 'learning');
});

setupActiveRecallCoachingTools();
setupDiagnosticAssessment();
updateGamifyBarUI();

window.addEventListener('pagehide', () => {
  stopJobPolling();
  learningAbort?.abort();
  if (liveProgressTimerInterval) clearInterval(liveProgressTimerInterval);
  if (ghostwriterTimerInterval) clearInterval(ghostwriterTimerInterval);
  focusTimer?.destroy();
  clearInterval(learningClockTimer);
  audioVisualizer.destroy();
  clearInterval(timerInterval);
  isRecording = false;
  try { speechRecognition?.stop(); } catch (_) {}
  mediaStream?.getTracks().forEach((track) => track.stop());
  stopAudioMeter();
});





