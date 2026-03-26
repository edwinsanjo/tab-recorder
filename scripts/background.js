/**
 * Antigravity Recorder — Background Service Worker (Refined)
 *
 * Orchestrates recording, badge blinking, and URL validation.
 * Specifically blocks chrome://, about:, and new tab pages.
 */

// ─── State ───────────────────────────────────────────────────────────────────

let isRecording = false;
let isSaving = false;
let badgeBlinkInterval = null;
let supportedPageBlinkInterval = null;

// ─── URL Validation ──────────────────────────────────────────────────────────

function isRecordableUrl(url) {
  if (!url) return false;
  // Allow Google Meet OR Zoom
  return url.startsWith('https://meet.google.com/') || url.includes('zoom.us/');
}

// ─── On Install: Open Welcome Page ───────────────────────────────────────────

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('pages/welcome.html') });
  }
});

// ─── Heartbeat Keep-Alive ────────────────────────────────────────────────────

chrome.alarms.create('heartbeat', { periodInMinutes: 0.4 });

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'heartbeat' && isRecording) {
    chrome.storage.session.set({ heartbeat: Date.now() });
  }
});

// ─── Badge Blinking: Supported Pages (Meet/Zoom) ────────────────────────────

const SUPPORTED_HOSTS = ['meet.google.com', 'zoom.us'];

function isSupportedUrl(url) {
  try {
    const hostname = new URL(url).hostname;
    return SUPPORTED_HOSTS.some(h => hostname === h || hostname.endsWith('.' + h));
  } catch { return false; }
}

function startSupportedPageBlink() {
  stopSupportedPageBlink();
  let visible = true;
  chrome.action.setBadgeBackgroundColor({ color: '#7C3AED' });
  chrome.action.setBadgeText({ text: 'REC' });
  supportedPageBlinkInterval = setInterval(() => {
    visible = !visible;
    chrome.action.setBadgeText({ text: visible ? 'REC' : '' });
  }, 1000);
}

function stopSupportedPageBlink() {
  if (supportedPageBlinkInterval) {
    clearInterval(supportedPageBlinkInterval);
    supportedPageBlinkInterval = null;
  }
  if (!isRecording) {
    chrome.action.setBadgeText({ text: '' });
  }
}

function checkActiveTabForBlink() {
  if (isRecording) return;
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (chrome.runtime.lastError) return;
    if (tabs && tabs[0] && tabs[0].url && isSupportedUrl(tabs[0].url)) {
      startSupportedPageBlink();
    } else {
      stopSupportedPageBlink();
    }
  });
}

chrome.tabs.onActivated.addListener(() => checkActiveTabForBlink());
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    checkActiveTabForBlink();
  }
});

// ─── Badge Blinking: Recording Active ────────────────────────────────────────

function startRecordingBlink() {
  stopSupportedPageBlink();
  stopRecordingBlink();
  let visible = true;
  chrome.action.setBadgeBackgroundColor({ color: '#DA3633' });
  badgeBlinkInterval = setInterval(() => {
    visible = !visible;
    chrome.action.setBadgeText({ text: visible ? '⏺' : '' });
  }, 800);
}

function stopRecordingBlink() {
  if (badgeBlinkInterval) {
    clearInterval(badgeBlinkInterval);
    badgeBlinkInterval = null;
  }
  if (!isSaving) {
    chrome.action.setBadgeText({ text: '' });
  }
}

// ─── Offscreen Document Management ──────────────────────────────────────────

async function ensureOffscreenDocument() {
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT']
    });
    if (contexts.length === 0) {
      await chrome.offscreen.createDocument({
        url: 'pages/offscreen.html',
        reasons: ['USER_MEDIA'],
        justification: 'Recording tab audio/video with microphone mixing'
      });
    }
  } catch (err) {
    console.error('Failed to create offscreen document:', err);
    throw err;
  }
}

async function closeOffscreenDocument() {
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT']
    });
    if (contexts.length > 0) {
      await chrome.offscreen.closeDocument();
    }
  } catch (e) {}
}

// ─── Recording Control ──────────────────────────────────────────────────────

async function startRecording(tabId, enableMic) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!isRecordableUrl(tab.url)) {
      return { success: false, error: 'Cannot record internal pages like New Tab or Settings.' };
    }
  } catch (err) {
    return { success: false, error: 'Could not access the current tab.' };
  }

  try {
    // Sequentially ask for the tab capture (Screen 2)
    const streamId = await chrome.tabCapture.getMediaStreamId({
      targetTabId: tabId
    });

    await ensureOffscreenDocument();
    await new Promise(r => setTimeout(r, 300));

    const response = await chrome.runtime.sendMessage({
      action: 'startCapture',
      streamId,
      enableMic: enableMic !== false
    });

    if (response && response.success) {
      isRecording = true;
      const recordingStartTime = Date.now();

      await chrome.storage.session.set({
        isRecording: true,
        recordingStartTime,
        recordingTabId: tabId
      });

      startRecordingBlink();
      chrome.tabs.sendMessage(tabId, { action: 'recordingStarted' }).catch(() => {});
      return { success: true };
    } else {
      return { success: false, error: response?.error || 'Failed to start capture engine.' };
    }
  } catch (err) {
    console.error('Failed to start recording:', err);
    return { success: false, error: err.message };
  }
}

async function stopRecording() {
  try {
    await chrome.runtime.sendMessage({ action: 'stopCapture' });

    isRecording = false;
    stopRecordingBlink();

    chrome.action.setBadgeBackgroundColor({ color: '#D29922' });
    chrome.action.setBadgeText({ text: '💾' });

    await chrome.storage.session.set({ isRecording: false, isSaving: true });
    isSaving = true;

    return { success: true };
  } catch (err) {
    console.error('Failed to stop recording:', err);
    return { success: false, error: err.message };
  }
}

// ─── Message Handlers ────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Page Detection
  if (message.action === 'onSupportedPage') {
    if (!isRecording) startSupportedPageBlink();
    return;
  }

  // Mic Success from Permissions Page
  if (message.action === 'micPermissionGranted') {
    chrome.storage.local.set({ micPermGranted: true });
    return;
  }

  // Start Sequence
  if (message.action === 'startRecording') {
    (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) {
        sendResponse({ success: false, error: 'No active tab found' });
        return;
      }
      const result = await startRecording(tab.id, message.enableMic);
      sendResponse(result);
    })();
    return true;
  }

  // Stop Sequence
  if (message.action === 'stopRecording') {
    stopRecording().then(sendResponse);
    return true;
  }

  // Get state
  if (message.action === 'getState') {
    chrome.storage.session.get(
      ['isRecording', 'recordingStartTime', 'isSaving'],
      (data) => {
        sendResponse({
          isRecording: data.isRecording || false,
          recordingStartTime: data.recordingStartTime || 0,
          isSaving: data.isSaving || false
        });
      }
    );
    return true;
  }

  // Finalization Complete
  if (message.action === 'savingComplete') {
    chrome.action.setBadgeText({ text: '' });
    chrome.storage.session.set({ isSaving: false });
    isSaving = false;
    chrome.tabs.create({ url: chrome.runtime.getURL(`pages/download.html#${message.sessionId || ''}`) });
    closeOffscreenDocument().catch(() => {});
  }
});
