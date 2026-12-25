/**
 * extension/main-hook.js
 * Runs in Chromium MV3 "world": "MAIN" at document_start.
 * Passively observes X GraphQL Bookmark responses without violating CSP,
 * without sending any extra requests, and without reading cookies or auth headers.
 */
(() => {
  'use strict';

  const GUARD = '__xbh_main_hook_v1__';
  if (window[GUARD]) return;
  try {
    Object.defineProperty(window, GUARD, { value: true, enumerable: false, configurable: false });
  } catch {
    window[GUARD] = true;
  }

  const BOOKMARK_URL_RE = /(?:\/i\/api\/graphql\/[^/]+\/[^?]*bookmark|bookmark[^?]*timeline)/i;

  function isBookmarkEndpoint(url) {
    if (!url || typeof url !== 'string') return false;
    return BOOKMARK_URL_RE.test(url);
  }

  const MAX_BODY_CHARS = 15_000_000;

  function emitBody(bodyText) {
    if (!bodyText || typeof bodyText !== 'string' || bodyText.length > MAX_BODY_CHARS) return;
    const trimmed = bodyText.trimStart();
    if (!trimmed.startsWith('{')) return;
    try {
      window.postMessage(
        {
          __xbh: 'v1',
          type: 'GRAPHQL_BOOKMARKS',
          body: bodyText
        },
        window.location.origin
      );
    } catch {
      // Never interfere with host page execution
    }
  }

  // 1) Passive fetch observer
  if (typeof window.fetch === 'function') {
    const nativeFetch = window.fetch;
    window.fetch = function xbhFetch(...args) {
      const promise = nativeFetch.apply(this, args);
      try {
        const input = args[0];
        const reqUrl = typeof input === 'string'
          ? input
          : (input && typeof input.url === 'string' ? input.url : '');

        if (isBookmarkEndpoint(reqUrl)) {
          promise
            .then((res) => {
              if (!res || !res.ok) return;
              try {
                return res.clone().text().then(emitBody).catch(() => {});
              } catch {
                // Ignore clone failures on opaque/consumed responses
              }
            })
            .catch(() => {});
        }
      } catch {
        // Never break host fetch
      }
      return promise;
    };
  }

  // 2) Passive XMLHttpRequest observer
  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
    const nativeOpen = XMLHttpRequest.prototype.open;
    const nativeSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function xbhOpen(method, url, ...rest) {
      try {
        this.__xbh_watch = typeof url === 'string' && isBookmarkEndpoint(url);
      } catch {
        this.__xbh_watch = false;
      }
      return nativeOpen.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.send = function xbhSend(...args) {
      try {
        if (this.__xbh_watch && !this.__xbh_bound) {
          this.__xbh_bound = true;
          this.addEventListener(
            'load',
            () => {
              try {
                if (this.status === 200 && (this.responseType === '' || this.responseType === 'text')) {
                  emitBody(this.responseText);
                }
              } catch {
                // Ignore read failures
              }
            },
            { passive: true }
          );
        }
      } catch {
        // Never break host XHR
      }
      return nativeSend.apply(this, args);
    };
  }
})();
