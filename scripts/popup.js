/**
 * Antigravity Recorder — Popup Script (Refined)
 *
 * Implements sequential permission flow:
 * 1. Mic permission (getUserMedia)
 * 2. Tab capture permission (chrome.tabCapture)
 */

(function () {
  'use strict';

  // ─── Elements ────────────────────────────────────────────────────────

  const recordBtn = document.getElementById('record-btn');
  const btnText = document.getElementById('btn-text');
  const btnIcon = document.getElementById('btn-icon');
  const timerEl = document.getElementById('timer');
  const timerSub = document.getElementById('timer-sub');
  const statusBadge = document.getElementById('status-badge');
  const statusLabel = document.getElementById('status-label');
  const errorMsg = document.getElementById('error-msg');

  // ─── State ───────────────────────────────────────────────────────────

  let isRecording = false;
  let isSaving = false;
  let recordingStartTime = 0;
  let timerInterval = null;
  let micPermGranted = false;
  let currentTabRecordable = false;

  // ─── Timer ───────────────────────────────────────────────────────────

  function formatTime(ms) {
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600).toString().padStart(2, '0');
    const m = Math.floor((totalSec % 3600) / 60).toString().padStart(2, '0');
    const s = (totalSec % 60).toString().padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function startTimer() {
    stopTimer();
    timerInterval = setInterval(() => {
      if (recordingStartTime > 0) {
        timerEl.textContent = formatTime(Date.now() - recordingStartTime);
      }
    }, 500);
  }

  function stopTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  // ─── UI Transitions ──────────────────────────────────────────────────

  function showError(msg) {
    errorMsg.textContent = msg;
    errorMsg.classList.add('visible');
    setTimeout(() => errorMsg.classList.remove('visible'), 5000);
  }

  function updateUI() {
    if (isSaving) {
      statusBadge.className = 'badge saving';
      statusLabel.textContent = 'Saving';
      timerSub.textContent = 'Finalizing recording...';
      recordBtn.disabled = true;
      btnText.textContent = 'Saving File...';
      btnIcon.textContent = '💾';
      stopTimer();
    } else if (isRecording) {
      statusBadge.className = 'badge recording';
      statusLabel.textContent = 'Live';
      timerEl.textContent = formatTime(Date.now() - recordingStartTime);
      timerSub.textContent = 'Recording this tab';
      recordBtn.className = 'record-btn stop';
      btnText.textContent = 'Stop Recording';
      btnIcon.textContent = '⏹';
      startTimer();
    } else if (!currentTabRecordable) {
      statusBadge.className = 'badge idle';
      statusLabel.textContent = 'Unavailable';
      timerEl.textContent = '00:00:00';
      timerSub.textContent = 'Only available on Meet or Zoom';
      recordBtn.className = 'record-btn';
      recordBtn.disabled = true;
      btnText.textContent = 'Blocked Page';
      btnIcon.textContent = '🚫';
      stopTimer();
    } else {
      statusBadge.className = 'badge idle';
      statusLabel.textContent = 'Idle';
      timerEl.textContent = '00:00:00';
      timerSub.textContent = 'Ready to capture this tab';
      recordBtn.className = 'record-btn';
      recordBtn.disabled = false;
      btnText.textContent = 'Start Recording';
      btnIcon.textContent = '⏺';
      stopTimer();
    }
  }

  // ─── Permission Sequence ─────────────────────────────────────────────

  async function requestMicPermission() {
    try {
      // Request mic access directly in the popup.
      // Note: This triggers the browser permission bubble.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // Immediately stop tracks—we just need the permission bit
      stream.getTracks().forEach(t => t.stop());
      
      micPermGranted = true;
      await chrome.storage.local.set({ micPermGranted: true });
      return true;
    } catch (err) {
      console.error('Mic permission denied/failed:', err);
      showError('Microphone access is required for recording your voice.');
      return false;
    }
  }

  // ─── Lifecycle ───────────────────────────────────────────────────────

  async function startRecordingSequence() {
    const enableMic = true; // Always attempt mic for meetings

    // Phase 1: Mic Permission (Streamlined)
    const data = await chrome.storage.local.get(['micPermGranted']);
    const alreadyGranted = data.micPermGranted || false;

    if (!alreadyGranted) {
      const granted = await requestMicPermission();
      if (!granted) return;
    }

    // Phase 2: Tab Capture Permission (Sequential Prompt 2 via Background)
    btnText.textContent = 'Initializing...';
    timerSub.textContent = 'Select tab to share...';
    
    chrome.runtime.sendMessage({ action: 'startRecording', enableMic }, (response) => {
      if (response && response.success) {
        isRecording = true;
        recordingStartTime = Date.now();
        updateUI();
      } else {
        showError(response?.error || 'Failed to start recording');
        isRecording = false;
        updateUI();
      }
    });
  }

  // ─── Event Listeners ─────────────────────────────────────────────────

  recordBtn.addEventListener('click', () => {
    if (isRecording) {
      btnText.textContent = 'Stopping...';
      chrome.runtime.sendMessage({ action: 'stopRecording' }, (response) => {
        if (response?.success) {
          isRecording = false;
          isSaving = true;
          updateUI();
        }
      });
    } else {
      startRecordingSequence();
    }
  });

  // ─── Initial Checks ──────────────────────────────────────────────────

  // ─── History ─────────────────────────────────────────────────────────

  const historyList = document.getElementById('history-list');
  const historyCount = document.getElementById('history-count');

  async function loadHistory() {
    const DB_NAME = 'AntigravityRecorderDB';
    const DB_VERSION = 2;
    const HISTORY_STORE = 'history';

    return new Promise((resolve) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('chunks')) {
          db.createObjectStore('chunks', { autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta');
        }
        if (!db.objectStoreNames.contains(HISTORY_STORE)) {
          db.createObjectStore(HISTORY_STORE, { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(HISTORY_STORE)) {
          resolve([]);
          return;
        }
        const tx = db.transaction(HISTORY_STORE, 'readonly');
        const store = tx.objectStore(HISTORY_STORE);
        const getAllReq = store.getAll();
        getAllReq.onsuccess = () => resolve(getAllReq.result);
        getAllReq.onerror = () => resolve([]);
      };
      req.onerror = () => resolve([]);
    });
  }

  function renderHistory(items) {
    if (!items || items.length === 0) {
      historyList.innerHTML = '<div class="no-history">No recordings yet</div>';
      historyCount.textContent = '0';
      return;
    }

    // Sort by timestamp descending
    const sorted = [...items].sort((a, b) => b.timestamp - a.timestamp).slice(0, 10);
    historyCount.textContent = items.length;

    historyList.innerHTML = sorted.map(item => {
      const dateStr = new Date(item.timestamp).toLocaleDateString(undefined, {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      });
      const duration = formatTime(item.duration);
      return `
        <div class="history-item">
          <div class="history-item-icon">📹</div>
          <div class="history-item-info">
            <span class="history-item-date">${dateStr}</span>
            <span class="history-item-meta">${duration} · ${(item.size / (1024 * 1024)).toFixed(1)} MB</span>
          </div>
          <a href="download.html#${item.sessionId}" target="_blank" class="history-download-btn" title="Download Recording">⬇️</a>
        </div>
      `;
    }).join('');
  }

  // ─── Initial Checks ──────────────────────────────────────────────────

  async function init() {
    // 1. Check if tab is recordable (block chrome://, about:, edge://, new tab)
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.url) {
      const url = tab.url;
      // Allow Google Meet OR Zoom
      currentTabRecordable = url.startsWith('https://meet.google.com/') || 
                             url.includes('zoom.us/');
    } else {
      currentTabRecordable = false;
    }

    // 2. Load stored mic permission state
    const data = await chrome.storage.local.get(['micPermGranted']);
    micPermGranted = data.micPermGranted || false;

    // 3. Load History
    const history = await loadHistory();
    renderHistory(history);

    // 4. Sync with background state
    chrome.runtime.sendMessage({ action: 'getState' }, (state) => {
      if (state) {
        isRecording = state.isRecording;
        isSaving = state.isSaving;
        recordingStartTime = state.recordingStartTime;
      }
      updateUI();
    });
  }

  // Handle messages from background (e.g. savingComplete)
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action === 'savingComplete') {
      isSaving = false;
      isRecording = false;
      updateUI();
      // Reload history
      loadHistory().then(renderHistory);
    }
  });

  init();

})();
