/**
 * extension/content-bridge.js
 * Runs in Chromium MV3 "world": "ISOLATED".
 * Validates window.postMessage from main-hook.js and forwards GraphQL bookmark bodies
 * to the extension service worker (origin chrome-extension://) for local IndexedDB storage.
 */
(() => {
  'use strict';

  const MAX_BODY_CHARS = 15_000_000;
  const ALLOWED_ORIGINS = new Set(['https://x.com', 'https://twitter.com']);

  window.addEventListener(
    'message',
    (event) => {
      if (event.source !== window) return;
      if (event.origin !== window.location.origin) return;
      if (!ALLOWED_ORIGINS.has(event.origin)) return;

      const data = event.data;
      if (!data || data.__xbh !== 'v1' || data.type !== 'GRAPHQL_BOOKMARKS') return;
      if (typeof data.body !== 'string' || data.body.length === 0 || data.body.length > MAX_BODY_CHARS) {
        return;
      }

      try {
        if (!chrome?.runtime?.id) return;
        chrome.runtime.sendMessage(
          { type: 'CAPTURE_PAYLOAD', body: data.body },
          () => {
            // Read lastError to avoid unchecked runtime warnings on service worker wake/reload
            void chrome.runtime.lastError;
          }
        );
      } catch {
        // Extension context may be invalidated after an update/reload; ignore cleanly
      }
    },
    false
  );
})();
