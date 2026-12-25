/**
 * extension/content-bridge.js
 * Runs in Chromium MV3 "world": "ISOLATED".
 * Validates window.postMessage from main-hook.js and forwards GraphQL bookmark bodies
 * and local hook-ready signals to the extension service worker (origin chrome-extension://).
 */
(() => {
  'use strict';

  const MAX_BODY_CHARS = 15_000_000;
  const ALLOWED_ORIGINS = new Set([
    'https://x.com',
    'https://twitter.com',
    'https://mobile.x.com',
    'https://mobile.twitter.com'
  ]);

  let hookReadySent = false;

  function forwardToBackground(payload) {
    try {
      if (!chrome?.runtime?.id) return;
      chrome.runtime.sendMessage(payload, () => {
        // Read lastError to avoid unchecked runtime warnings on service worker wake/reload
        void chrome.runtime.lastError;
      });
    } catch {
      // Extension context may be invalidated after an update/reload; ignore cleanly
    }
  }

  window.addEventListener(
    'message',
    (event) => {
      if (event.source !== window) return;
      if (event.origin !== window.location.origin) return;
      if (!ALLOWED_ORIGINS.has(event.origin)) return;

      const data = event.data;
      if (!data || data.__xbh !== 'v1') return;

      if (data.type === 'HOOK_READY') {
        if (!hookReadySent) {
          hookReadySent = true;
          forwardToBackground({ type: 'HOOK_READY' });
        }
        return;
      }

      if (data.type !== 'GRAPHQL_BOOKMARKS') return;
      if (typeof data.body !== 'string' || data.body.length === 0 || data.body.length > MAX_BODY_CHARS) {
        return;
      }

      forwardToBackground({ type: 'CAPTURE_PAYLOAD', body: data.body });
    },
    false
  );

  // Ping main-hook in case it already booted before this isolated listener attached
  try {
    if (ALLOWED_ORIGINS.has(window.location.origin)) {
      window.postMessage({ __xbh: 'v1', type: 'BRIDGE_PING' }, window.location.origin);
    }
  } catch {
    // Ignore on restricted frames
  }
})();
