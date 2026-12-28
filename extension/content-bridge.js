/**
 * extension/content-bridge.js
 * Runs in Chromium MV3 "world": "ISOLATED".
 * Bidirectional bridge between main-hook.js (x.com MAIN world) and background.js (Service Worker):
 *  - X -> Extension: validates and forwards passive GraphQL bookmark payloads & hook-ready signals.
 *  - Extension -> X: forwards user-confirmed on-demand DeleteBookmark / BookmarksAllDelete commands
 *    with requestId correlation and strict timeouts.
 */
(() => {
  'use strict';

  const MAX_BODY_CHARS = 15_000_000;
  const MUTATION_TIMEOUT_MS = 15_000;
  const PING_TIMEOUT_MS = 3_000;
  const ALLOWED_ORIGINS = new Set([
    'https://x.com',
    'https://twitter.com',
    'https://mobile.x.com',
    'https://mobile.twitter.com'
  ]);

  let hookReadySent = false;
  let reqSeq = 0;
  const pendingRequests = new Map();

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

  function sendMainCommand(type, payload = {}, timeoutMs = MUTATION_TIMEOUT_MS) {
    if (!ALLOWED_ORIGINS.has(window.location.origin)) {
      return Promise.resolve({ ok: false, code: 'INVALID_ORIGIN', error: 'Unsupported page origin.' });
    }
    return new Promise((resolve) => {
      const requestId = `xbh-${Date.now()}-${++reqSeq}-${Math.random().toString(36).slice(2, 8)}`;
      const timer = setTimeout(() => {
        pendingRequests.delete(requestId);
        resolve({
          ok: false,
          code: 'TIMEOUT',
          error: 'Timed out waiting for x.com page hook (reload x.com tab if recently updated).'
        });
      }, timeoutMs);

      pendingRequests.set(requestId, { resolve, timer });
      try {
        window.postMessage(
          {
            __xbh: 'v1',
            type,
            requestId,
            ...payload
          },
          window.location.origin
        );
      } catch (err) {
        clearTimeout(timer);
        pendingRequests.delete(requestId);
        resolve({ ok: false, code: 'POST_FAILED', error: String(err?.message || err) });
      }
    });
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

      if (data.type === 'EXEC_RESULT') {
        const reqId = typeof data.requestId === 'string' ? data.requestId : '';
        const pending = reqId ? pendingRequests.get(reqId) : null;
        if (pending) {
          clearTimeout(pending.timer);
          pendingRequests.delete(reqId);
          pending.resolve(data.result || { ok: false, code: 'EMPTY_RESULT', error: 'Empty result from page hook.' });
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

  // Extension -> X command listener (only accepts messages from our own service worker)
  try {
    if (chrome?.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (!msg || typeof msg !== 'object') return false;
        if (!sender || sender.id !== chrome.runtime.id) return false;
        if (!ALLOWED_ORIGINS.has(window.location.origin)) {
          sendResponse({ ok: false, code: 'INVALID_ORIGIN', error: 'Not on an X origin.' });
          return false;
        }

        if (msg.type === 'PING_X_TAB') {
          sendMainCommand('CHECK_X_SESSION', {}, PING_TIMEOUT_MS).then((res) => {
            if (res && res.ok && res.alive) {
              sendResponse({
                ok: true,
                alive: true,
                signedIn: Boolean(res.signedIn),
                origin: res.origin || window.location.origin
              });
            } else {
              sendResponse({
                ok: false,
                alive: false,
                code: res?.code || 'HOOK_UNREACHABLE',
                error: res?.error || 'Main hook did not respond.'
              });
            }
          });
          return true;
        }

        if (msg.type === 'DELETE_BOOKMARK_ON_X') {
          const tweetId = String(msg.tweetId || '').trim();
          if (!/^\d{1,25}$/.test(tweetId)) {
            sendResponse({ ok: false, status: 400, code: 'INVALID_ID', error: 'Invalid tweet ID.' });
            return false;
          }
          sendMainCommand('EXEC_DELETE_BOOKMARK', { tweetId }, MUTATION_TIMEOUT_MS).then(sendResponse);
          return true;
        }

        if (msg.type === 'DELETE_ALL_BOOKMARKS_ON_X') {
          sendMainCommand('EXEC_DELETE_ALL_BOOKMARKS', {}, MUTATION_TIMEOUT_MS).then(sendResponse);
          return true;
        }

        return false;
      });
    }
  } catch {
    // Ignore if runtime is unavailable
  }

  // Ping main-hook in case it already booted before this isolated listener attached
  try {
    if (ALLOWED_ORIGINS.has(window.location.origin)) {
      window.postMessage({ __xbh: 'v1', type: 'BRIDGE_PING' }, window.location.origin);
    }
  } catch {
    // Ignore on restricted frames
  }
})();
