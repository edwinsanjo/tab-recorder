/**
 * Antigravity Recorder — Permissions Script
 *
 * Handles the getUserMedia prompt in a dedicated popup window.
 */
(function () {
  'use strict';

  const btn = document.getElementById('grant-btn');
  const status = document.getElementById('status-text');
  const hint = document.getElementById('denied-hint');

  if (btn) {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Requesting...';
      hint.classList.remove('visible');
      
      try {
        // This triggers the browser prompt
        const stream = await navigator.mediaDevices.getUserMedia({ 
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          } 
        });
        
        // Success! Stop the tracks
        stream.getTracks().forEach(t => t.stop());
        
        status.textContent = '✅ Permission granted! Closing...';
        btn.textContent = 'Granted';
        
        // Save state and notify background
        chrome.storage.local.set({ micPermGranted: true });
        chrome.runtime.sendMessage({ action: 'micPermissionGranted' });
        
        // Auto-close the setup window after a short delay
        setTimeout(() => window.close(), 1000);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = 'Try Again';
        status.textContent = '❌ Access denied or blocked.';
        hint.classList.add('visible');
        console.error('Mic permission error:', err);
      }
    });
  }
})();
