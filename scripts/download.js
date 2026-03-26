/**
 * Antigravity Recorder — Download Page Script
 *
 * Reads recording metadata from IndexedDB, displays stats,
 * and streams chunks to a file via File System Access API.
 */

(function () {
  'use strict';

  const DB_NAME = 'AntigravityRecorderDB';
  const DB_VERSION = 2;
  const CHUNKS_STORE = 'chunks';
  const META_STORE = 'meta';
  const HISTORY_STORE = 'history';

  // Get Session ID from URL Hash (#12345678)
  let currentSessionId = window.location.hash.substring(1);

  const downloadBtn = document.getElementById('download-btn');
  const downloadBtnText = document.getElementById('download-btn-text');
  const durationVal = document.getElementById('duration-val');
  const sizeVal = document.getElementById('size-val');
  const chunksVal = document.getElementById('chunks-val');
  const statusMsg = document.getElementById('status-msg');
  const progressBar = document.getElementById('progress-bar');
  const progressFill = document.getElementById('progress-fill');
  const newRecordingBtn = document.getElementById('new-recording-btn');
  const formatSelect = document.getElementById('format-select');

  // ─── IndexedDB ─────────────────────────────────────────────────────

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
          db.createObjectStore(CHUNKS_STORE, { autoIncrement: true });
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

  function getMeta(db, key) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(META_STORE, 'readonly');
      const req = tx.objectStore(META_STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function getChunkCount(db) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(CHUNKS_STORE, 'readonly');
      const store = tx.objectStore(CHUNKS_STORE);
      const index = store.index('sessionId');
      const req = index.count(IDBKeyRange.only(Number(currentSessionId)));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function getTotalSize(db) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(CHUNKS_STORE, 'readonly');
      const store = tx.objectStore(CHUNKS_STORE);
      const index = store.index('sessionId');
      const cursorReq = index.openCursor(IDBKeyRange.only(Number(currentSessionId)));
      let total = 0;
      cursorReq.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor) {
          total += cursor.value.data.size || 0;
          cursor.continue();
        } else {
          resolve(total);
        }
      };
      cursorReq.onerror = () => reject(cursorReq.error);
    });
  }

  // ─── WebM Duration Patch ───────────────────────────────────────────

  function patchWebmDuration(buffer, durationMs) {
    const view = new DataView(buffer);
    // EBML ID for Duration: 0x4489
    // EBML ID for TimecodeScale: 0x2AD7B1 (Used to calculate duration)
    
    // 1. Find TimecodeScale (default is 1,000,000ns = 1ms)
    let timecodeScale = 1000000;
    for (let i = 0; i < Math.min(buffer.byteLength, 1024); i++) {
      if (view.getUint8(i) === 0x2A && view.getUint8(i + 1) === 0xD7 && view.getUint8(i + 2) === 0xB1) {
        const size = view.getUint8(i + 3) & 0x7F;
        if (size === 3) timecodeScale = view.getUint24(i + 4);
        else if (size === 4) timecodeScale = view.getUint32(i + 4);
        break;
      }
    }

    // 2. Find and Patch Duration (0x4489)
    for (let i = 0; i < Math.min(buffer.byteLength, 2048); i++) {
      if (view.getUint8(i) === 0x44 && view.getUint8(i + 1) === 0x89) {
        const sizeIndicator = view.getUint8(i + 2);
        const durationInScale = durationMs * (1000000 / timecodeScale);
        
        if (sizeIndicator === 0x88) { // 8-byte float
          view.setFloat64(i + 3, durationInScale);
          return buffer;
        }
        if (sizeIndicator === 0x84) { // 4-byte float
          view.setFloat32(i + 3, durationInScale);
          return buffer;
        }
      }
    }
    return buffer;
  }

  // Helper for DataView
  DataView.prototype.getUint24 = function(pos) {
    return (this.getUint8(pos) << 16) | (this.getUint8(pos + 1) << 8) | this.getUint8(pos + 2);
  };

  // ─── Format Helpers ────────────────────────────────────────────────

  function formatTime(ms) {
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600).toString().padStart(2, '0');
    const m = Math.floor((totalSec % 3600) / 60).toString().padStart(2, '0');
    const s = (totalSec % 60).toString().padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB';
    return (bytes / 1073741824).toFixed(2) + ' GB';
  }

  // ─── Load Stats ────────────────────────────────────────────────────

  let db;
  let totalChunks = 0;
  let durationMs = 0;

  async function loadStats() {
    try {
      db = await openDB();
      // If we don't have currentSessionId yet, get the latest from history
      if (!currentSessionId) {
        const tx = db.transaction(HISTORY_STORE, 'readonly');
        const req = tx.objectStore(HISTORY_STORE).getAll();
        const history = await new Promise((res) => {
          req.onsuccess = () => res(req.result);
          req.onerror = () => res([]);
        });
        if (history.length > 0) {
          const latest = history.sort((a, b) => b.timestamp - a.timestamp)[0];
          currentSessionId = latest.sessionId;
          window.location.hash = currentSessionId;
        }
      }

      const meta = (await getMeta(db, `meta_${currentSessionId}`)) || {};
      durationMs = meta.duration || 0;
      totalChunks = meta.chunkCount || 0;
      const totalBytes = meta.totalBytes || 0;

      durationVal.textContent = formatTime(durationMs);
      chunksVal.textContent = totalChunks.toString();
      sizeVal.textContent = formatBytes(totalBytes);

      if (totalChunks === 0) {
        downloadBtn.disabled = true;
        statusMsg.textContent = 'No recording data found for this session.';
        downloadBtnText.textContent = 'No Data';
      }
    } catch (err) {
      statusMsg.textContent = 'Error loading recording data: ' + err.message;
      console.error('Data load error:', err);
      downloadBtn.disabled = true;
    }
  }

  loadStats();

  // ─── Streaming Download ────────────────────────────────────────────

  downloadBtn.addEventListener('click', async () => {
    if (!db || totalChunks === 0) return;

    const exportFormat = formatSelect.value || 'webm';
    const timestamp = new Date().getTime();
    const fileName = `meet-recording-${timestamp}.${exportFormat}`;

    // Check if the modern File System Access API is supported
    const isFilePickerSupported = typeof window.showSaveFilePicker === 'function';

    try {
      if (isFilePickerSupported) {
        // Modern approach: Stream directly to disk (Zero memory overhead)
        const handle = await window.showSaveFilePicker({
          suggestedName: fileName,
          types: [{
            description: `${exportFormat.toUpperCase()} Video`,
            accept: { [`video/${exportFormat === 'mp4' ? 'mp4' : 'webm'}`]: [`.${exportFormat}`] }
          }]
        });
        const writable = await handle.createWritable();

        downloadBtn.disabled = true;
        downloadBtnText.textContent = `Saving as ${exportFormat.toUpperCase()}...`;
        progressBar.classList.add('active');

        await streamChunksToWritable(writable);
        
        await writable.close();
        onSaveComplete(exportFormat);
      } else {
        // Fallback: Use Blob download
        statusMsg.textContent = `API restricted. Exporting ${exportFormat.toUpperCase()} via legacy method...`;
        downloadBtn.disabled = true;
        downloadBtnText.textContent = 'Preparing...';
        progressBar.classList.add('active');

        const blob = await concatenateChunksToBlob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        a.click();
        
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        onSaveComplete(exportFormat);
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        statusMsg.textContent = 'Save cancelled.';
      } else {
        statusMsg.textContent = 'Save failed: ' + err.message;
        console.error('Save error:', err);
      }
      downloadBtn.disabled = false;
      downloadBtnText.textContent = 'Download Recording';
      progressBar.classList.remove('active');
    }
  });

  async function streamChunksToWritable(writable) {
    let writtenChunks = 0;
    
    const tx = db.transaction(CHUNKS_STORE, 'readonly');
    const store = tx.objectStore(CHUNKS_STORE);
    const index = store.index('sessionId');
    const range = IDBKeyRange.only(Number(currentSessionId));
    const cursorReq = index.openCursor(range);

    await new Promise((resolve, reject) => {
      cursorReq.onsuccess = async (event) => {
        const cursor = event.target.result;
        if (cursor) {
          try {
            let chunk = cursor.value.data;
            // Patch duration only for the FIRST chunk
            if (writtenChunks === 0 && durationMs > 0) {
              const ab = await chunk.arrayBuffer();
              const patched = patchWebmDuration(ab, durationMs);
              chunk = new Blob([patched], { type: 'video/webm' });
            }
            await writable.write(chunk);
            writtenChunks++;
            updateProgress(writtenChunks);
            cursor.continue();
          } catch (e) { reject(e); }
        } else { resolve(); }
      };
      cursorReq.onerror = () => reject(cursorReq.error);
    });
  }

  async function concatenateChunksToBlob() {
    const chunks = [];
    let processed = 0;

    // 1. Get chunks for this session
    const tx = db.transaction(CHUNKS_STORE, 'readonly');
    const store = tx.objectStore(CHUNKS_STORE);
    const index = store.index('sessionId');
    const range = IDBKeyRange.only(Number(currentSessionId));
    const cursorReq = index.openCursor(range);

    await new Promise((resolve, reject) => {
      cursorReq.onsuccess = async (event) => {
        const cursor = event.target.result;
        if (cursor) {
          try {
            let chunk = cursor.value.data;
            // Patch duration only for the FIRST chunk
            if (processed === 0 && durationMs > 0) {
              const ab = await chunk.arrayBuffer();
              const patched = patchWebmDuration(ab, durationMs);
              chunk = new Blob([patched], { type: 'video/webm' });
            }
            chunks.push(chunk);
            processed++;
            updateProgress(processed);
            cursor.continue();
          } catch (e) { reject(e); }
        } else { resolve(); }
      };
      cursorReq.onerror = () => reject(cursorReq.error);
    });
    
    return new Blob(chunks, { type: 'video/webm' });
  }

  function updateProgress(done) {
    const pct = Math.round((done / totalChunks) * 100);
    progressFill.style.width = pct + '%';
    statusMsg.textContent = `Processing data ${pct}%...`;
  }

  function onSaveComplete(format) {
    progressFill.style.width = '100%';
    downloadBtnText.textContent = `✅ ${format ? format.toUpperCase() : ''} Saved!`;
    statusMsg.textContent = 'Recording saved successfully!';
  }

  // ─── New Recording ─────────────────────────────────────────────────

  newRecordingBtn.addEventListener('click', () => {
    window.close();
  });
})();
