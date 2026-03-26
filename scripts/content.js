/**
 * Tab Recorder — Content Script
 * 
 * Injects a floating recording indicator and "Start Recording" button
 * directly into the Google Meet UI for a more integrated experience.
 */

(function () {
  'use strict';

  const hostname = window.location.hostname;
  const isSupported = hostname === 'meet.google.com' || hostname.includes('zoom.us');
  if (!isSupported) return;

  // Let background know we're on a supported page
  chrome.runtime.sendMessage({ action: 'onSupportedPage' });

  let recordingStartTime = 0;
  let timerInterval = null;

  // ─── Floating UI Elements ──────────────────────────────────────────────────

  const container = document.createElement('div');
  container.id = 'tab-recorder-floating-ui';
  container.style.cssText = `
    position: fixed;
    bottom: 80px;
    right: 24px;
    z-index: 9999;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 12px;
    font-family: 'Outfit', 'Inter', sans-serif;
    pointer-events: none;
  `;

  const pill = document.createElement('div');
  pill.style.cssText = `
    background: #0f172a;
    color: white;
    padding: 12px 20px;
    border-radius: 100px;
    border: 1px solid #334155;
    box-shadow: 0 10px 25px rgba(0,0,0,0.5);
    display: none;
    align-items: center;
    gap: 12px;
    pointer-events: auto;
    cursor: default;
    user-select: none;
    animation: fadeIn 0.3s ease-out;
  `;

  const dot = document.createElement('div');
  dot.style.cssText = `
    width: 10px;
    height: 10px;
    background: #ef4444;
    border-radius: 50%;
    animation: pulse 1.5s infinite;
  `;

  const timerText = document.createElement('span');
  timerText.textContent = '00:00:00';
  timerText.style.fontWeight = '600';

  const stopBtn = document.createElement('button');
  stopBtn.textContent = 'Stop Recording';
  stopBtn.style.cssText = `
    background: #ef4444;
    color: white;
    border: none;
    padding: 6px 14px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
    transition: 0.2s;
  `;
  stopBtn.onmouseover = () => { stopBtn.style.filter = 'brightness(1.1)'; };
  stopBtn.onmouseout = () => { stopBtn.style.filter = 'none'; };

  pill.appendChild(dot);
  pill.appendChild(timerText);
  pill.appendChild(stopBtn);
  container.appendChild(pill);
  document.body.appendChild(container);

  // ─── Styles ────────────────────────────────────────────────────────────────

  const style = document.createElement('style');
  style.textContent = `
    @keyframes pulse {
      0% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.5; transform: scale(1.2); }
      100% { opacity: 1; transform: scale(1); }
    }
    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(10px); }
      to { opacity: 1; transform: translateY(0); }
    }
  `;
  document.head.appendChild(style);

  // ─── Logic ─────────────────────────────────────────────────────────────────

  // ─── Dragging Logic ────────────────────────────────────────────────────────

  let isDragging = false;
  let offsetX, offsetY;

  pill.onmousedown = (e) => {
    isDragging = true;
    offsetX = e.clientX - container.getBoundingClientRect().left;
    offsetY = e.clientY - container.getBoundingClientRect().top;
    pill.style.cursor = 'grabbing';
  };

  document.onmousemove = (e) => {
    if (!isDragging) return;
    const x = e.clientX - offsetX;
    const y = e.clientY - offsetY;
    
    // Update container position
    container.style.bottom = 'auto';
    container.style.right = 'auto';
    container.style.left = x + 'px';
    container.style.top = y + 'px';
  };

  document.onmouseup = () => {
    isDragging = false;
    pill.style.cursor = 'default';
  };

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
        timerText.textContent = formatTime(Date.now() - recordingStartTime);
      }
    }, 1000);
  }

  function stopTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function updateState(state) {
    if (state.isRecording) {
      pill.style.display = 'flex';
      recordingStartTime = state.recordingStartTime;
      startTimer();
    } else {
      pill.style.display = 'none';
      stopTimer();
    }
  }

  stopBtn.onclick = () => {
    chrome.runtime.sendMessage({ action: 'stopRecording' });
    // Hide immediately for better UX
    pill.style.display = 'none';
  };

  // Sync with background state
  chrome.runtime.sendMessage({ action: 'getState' }, (state) => {
    if (state) updateState(state);
  });

  // Listen for background updates
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action === 'recordingStarted') {
      chrome.runtime.sendMessage({ action: 'getState' }, (state) => {
        if (state) updateState(state);
      });
    }
    if (msg.action === 'savingComplete' || msg.action === 'recordingStopped') {
      updateState({ isRecording: false });
    }
  });

})();
