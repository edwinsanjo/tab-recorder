/**
 * Antigravity Recorder — Offscreen Recording Engine
 *
 * Runs in an offscreen document. Records tab + mic audio using
 * Web Audio API, stores 10s chunks to IndexedDB. Save/download
 * logic is handled by the separate download page.
 */

// ─── IndexedDB Helpers ──────────────────────────────────────────────────────

const DB_NAME = 'AntigravityRecorderDB';
const DB_VERSION = 2;
const CHUNKS_STORE = 'chunks';
const META_STORE = 'meta';
const HISTORY_STORE = 'history';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
        const store = db.createObjectStore(CHUNKS_STORE, { autoIncrement: true });
        store.createIndex('sessionId', 'sessionId', { unique: false });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE);
      }
      if (!db.objectStoreNames.contains(HISTORY_STORE)) {
        db.createObjectStore(HISTORY_STORE, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function clearChunks(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CHUNKS_STORE, 'readwrite');
    tx.objectStore(CHUNKS_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function clearMeta(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(META_STORE, 'readwrite');
    tx.objectStore(META_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function storeChunk(db, sessionId, index, data) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CHUNKS_STORE, 'readwrite');
    tx.objectStore(CHUNKS_STORE).add({ sessionId, index, data });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** Keep only the last 5 sessions in chunks store to save space */
async function cleanupOldRecordings(db) {
  const tx = db.transaction([HISTORY_STORE, CHUNKS_STORE], 'readwrite');
  const historyStore = tx.objectStore(HISTORY_STORE);
  const chunkStore = tx.objectStore(CHUNKS_STORE);

  return new Promise((resolve) => {
    const req = historyStore.getAll();
    req.onsuccess = () => {
      const items = req.result;
      if (items.length <= 5) { resolve(); return; }
      
      // Sort and find IDs to delete
      const sorted = items.sort((a, b) => b.timestamp - a.timestamp);
      const toDelete = sorted.slice(5);
      
      toDelete.forEach(item => {
        historyStore.delete(item.id);
        // Delete all chunks for this session
        // This is slow if many chunks, but standard in IndexedDB
        const index = chunkStore.index('sessionId');
        const range = IDBKeyRange.only(item.sessionId);
        index.openCursor(range).onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            cursor.delete();
            cursor.continue();
          }
        };
      });
      resolve();
    };
    req.onerror = () => resolve();
  });
}

async function storeMeta(db, key, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(META_STORE, 'readwrite');
    tx.objectStore(META_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function addHistoryEntry(db, entry) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HISTORY_STORE, 'readwrite');
    tx.objectStore(HISTORY_STORE).add({
      ...entry,
      timestamp: Date.now()
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ─── Recording Engine ────────────────────────────────────────────────────────

let currentSessionId = 0;

async function startRecording(streamId, enableMic) {
  db = await openDB();
  await cleanupOldRecordings(db); // Clear space
  chunkCount = 0;
  totalBytes = 0;
  currentSessionId = Date.now();

  // Get tab audio+video stream from the browser
  // Note: The 'mandatory' syntax is required for chromeMediaSourceId in MV3 tabCapture
  let tabStream;
  try {
    tabStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      },
      video: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      }
    });
  } catch (err) {
    console.error('tabCapture getUserMedia failed:', err);
    throw new Error('Failed to capture tab. Make sure the tab is active and not an internal page.');
  }

  // Verify we actually have a video track
  if (tabStream.getVideoTracks().length === 0) {
    console.error('No video tracks found in tabStream!');
    // This happens if the tab is not renderable or permission was restricted
  }

  let finalStream;

  if (enableMic) {
    try {
      // Mic permission was pre-granted by the popup setup window
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });

      // Merge tab audio + mic audio via Web Audio API
      const audioCtx = new AudioContext();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      const destination = audioCtx.createMediaStreamDestination();

      // Tab Audio (Participants)
      if (tabStream.getAudioTracks().length > 0) {
        const tabSource = audioCtx.createMediaStreamSource(tabStream);
        const tabGain = audioCtx.createGain();
        tabGain.gain.value = 1.0;
        tabSource.connect(tabGain).connect(destination);
      }

      // Mic Audio (User)
      const micSource = audioCtx.createMediaStreamSource(micStream);
      const micGain = audioCtx.createGain();
      micGain.gain.value = 1.2; // Slightly boosted for clarity
      micSource.connect(micGain).connect(destination);

      const mergedAudioTrack = destination.stream.getAudioTracks()[0];
      const videoTrack = tabStream.getVideoTracks()[0];

      // CRITICAL: Ensure we have both tracks and they are active
      if (!videoTrack || videoTrack.readyState === 'ended') {
        throw new Error('Tab video capture failed. Please ensure the Google Meet tab is active and sharing.');
      }

      const tracks = [videoTrack];
      if (mergedAudioTrack) tracks.push(mergedAudioTrack);
      
      finalStream = new MediaStream(tracks);
    } catch (micError) {
      console.warn('Mic access failed in offscreen, using tab audio only:', micError);
      finalStream = tabStream;
    }
  } else {
    finalStream = tabStream;
  }

  // Choose best available codec
  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
    ? 'video/webm;codecs=vp9,opus'
    : MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
      ? 'video/webm;codecs=vp8,opus'
      : 'video/webm';

  mediaRecorder = new MediaRecorder(finalStream, {
    mimeType,
    videoBitsPerSecond: 3_000_000
  });

  mediaRecorder.ondataavailable = async (event) => {
    if (event.data && event.data.size > 0) {
      try {
        await storeChunk(db, currentSessionId, chunkCount, event.data);
        chunkCount++;
        totalBytes += event.data.size;
        
        // Meta is session-bound too
        await storeMeta(db, `meta_${currentSessionId}`, {
          chunkCount,
          totalBytes,
          sessionId: currentSessionId,
          mimeType
        });

        chrome.runtime.sendMessage({
          action: 'recordingProgress',
          chunkCount,
          totalBytes,
          sessionId: currentSessionId
        }).catch(() => {});
      } catch (err) {
        console.error('Failed to store chunk:', err);
      }
    }
  };

  mediaRecorder.onstop = async () => {
    await storeMeta(db, `meta_${currentSessionId}`, {
      duration: durationMs,
      mimeType,
      totalBytes,
      chunkCount,
      sessionId: currentSessionId
    });

    // Save to history
    try {
      await addHistoryEntry(db, {
        sessionId: currentSessionId,
        duration: durationMs,
        size: totalBytes,
        format: mimeType,
        chunks: chunkCount
      });
    } catch (historyErr) {
      console.error('Failed to save history:', historyErr);
    }

    // Notify background — it will open the download page
    chrome.runtime.sendMessage({ 
      action: 'savingComplete', 
      sessionId: currentSessionId 
    }).catch(() => {});
  };

  recordingStartTime = Date.now();
  await storeMeta(db, 'startTime', recordingStartTime);
  await storeMeta(db, 'mimeType', mimeType);

  // 10-second chunks to keep memory bounded
  mediaRecorder.start(10_000);

  chrome.runtime.sendMessage({ action: 'recordingStarted' }).catch(() => {});
}

function stopRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
    mediaRecorder.stream.getTracks().forEach(t => t.stop());
  }
}

// ─── Message Listener ────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'startCapture') {
    startRecording(message.streamId, message.enableMic)
      .then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'stopCapture') {
    stopRecording();
    sendResponse({ success: true });
  }

  if (message.action === 'getStatus') {
    sendResponse({
      recording: mediaRecorder && mediaRecorder.state === 'recording',
      chunkCount,
      totalBytes,
      startTime: recordingStartTime
    });
  }
});
