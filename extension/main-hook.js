/**
 * extension/main-hook.js
 * Runs in Chromium MV3 "world": "MAIN" at document_start.
 * Passively observes X GraphQL Bookmark responses across all client layers:
 *   1) window.fetch (including api.x.com/graphql/* & x.com/i/api/graphql/*)
 *   2) Response.prototype.json / .text (resilient to third-party fetch proxies/scriptlets)
 *   3) XMLHttpRequest (classic web fallback, text & json responseTypes)
 *   4) JSON.parse SSR hydration (captures initial 20 bookmarks streamed in x-web HTML before scroll)
 * Zero extra requests, zero cookie/header reads, zero DOM or response mutations.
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

  const MAX_BODY_CHARS = 15_000_000;
  const BOOKMARK_URL_RE = /(?:\/(?:i\/api\/)?graphql\/[^/]+\/[^?]*bookmark|bookmark[^?]*timeline)/i;
  const GRAPHQL_URL_RE = /\/(?:i\/api\/)?graphql(?:\/|\?|$)/i;
  const SSR_BOOKMARK_KEY_RE = /"(?:bookmark_timeline_v2|bookmark_timeline|bookmark_collection_timeline|bookmarks?_search_timeline)"/;

  const emittedResponses = typeof WeakSet === 'function' ? new WeakSet() : null;
  const recentFingerprints = new Map();
  const DEDUP_WINDOW_MS = 5000;

  function isBookmarkEndpoint(url) {
    if (!url || typeof url !== 'string') return false;
    return BOOKMARK_URL_RE.test(url);
  }

  function isGraphqlEndpoint(url) {
    if (!url || typeof url !== 'string') return false;
    return GRAPHQL_URL_RE.test(url);
  }

  function extractUrlString(input) {
    if (!input) return '';
    if (typeof input === 'string') return input;
    if (typeof input.url === 'string') return input.url;
    if (typeof input.href === 'string') return input.href;
    try {
      return String(input);
    } catch {
      return '';
    }
  }

  function hasBookmarkTimelineData(obj) {
    if (!obj || typeof obj !== 'object') return false;
    const root = obj.data && typeof obj.data === 'object' ? obj.data : obj;
    return Boolean(
      root.bookmark_timeline_v2 ||
      root.bookmark_timeline ||
      root.bookmark_collection_timeline ||
      root.bookmark_search_timeline ||
      root.bookmarks_search_timeline ||
      root.search_by_raw_query?.bookmarks_search_timeline
    );
  }

  function looksLikeBookmarkTimelineJson(text) {
    if (typeof text !== 'string' || text.length < 200 || text.length > MAX_BODY_CHARS) {
      return false;
    }
    const trimmed = text.trimStart();
    if (!trimmed.startsWith('{')) return false;
    if (text.indexOf('bookmark') === -1) return false;
    if (text.indexOf('"instructions"') === -1) return false;
    return SSR_BOOKMARK_KEY_RE.test(text);
  }

  function makeFingerprint(text) {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
    }
    return text.length + ':' + (h1 >>> 0).toString(16) + ':' + (h2 >>> 0).toString(16);
  }

  function isRecentlyEmitted(text) {
    const now = Date.now();
    if (recentFingerprints.size > 24) {
      for (const [k, ts] of recentFingerprints.entries()) {
        if (now - ts > DEDUP_WINDOW_MS) recentFingerprints.delete(k);
      }
    }
    const fp = makeFingerprint(text);
    const prev = recentFingerprints.get(fp);
    if (prev && now - prev < DEDUP_WINDOW_MS) {
      return true;
    }
    recentFingerprints.set(fp, now);
    return false;
  }

  function emitBody(bodyText) {
    if (!bodyText || typeof bodyText !== 'string' || bodyText.length > MAX_BODY_CHARS) return false;
    const trimmed = bodyText.trimStart();
    if (!trimmed.startsWith('{')) return false;
    if (isRecentlyEmitted(bodyText)) return true;
    try {
      window.postMessage(
        {
          __xbh: 'v1',
          type: 'GRAPHQL_BOOKMARKS',
          body: bodyText
        },
        window.location.origin
      );
      return true;
    } catch {
      // Never interfere with host page execution
      return false;
    }
  }

  function emitObject(obj) {
    if (!obj || typeof obj !== 'object') return false;
    try {
      return emitBody(JSON.stringify(obj));
    } catch {
      return false;
    }
  }

  function sendHookReady() {
    try {
      window.postMessage(
        {
          __xbh: 'v1',
          type: 'HOOK_READY'
        },
        window.location.origin
      );
    } catch {
      // Ignore postMessage issues on sandboxed origins
    }
  }

  // Local handshake so popup can distinguish an active hook from an already-open tab needing F5
  try {
    window.addEventListener(
      'message',
      (event) => {
        if (event.source !== window || event.origin !== window.location.origin) return;
        if (event.data && event.data.__xbh === 'v1' && event.data.type === 'BRIDGE_PING') {
          sendHookReady();
        }
      },
      false
    );
    setTimeout(sendHookReady, 0);
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', sendHookReady, { once: true, passive: true });
    }
  } catch {
    // Never break host page
  }

  // 1) Passive fetch observer
  try {
    if (typeof window.fetch === 'function') {
      const nativeFetch = window.fetch;
      window.fetch = function xbhFetch(...args) {
        const promise = Reflect.apply(nativeFetch, this || window, args);
        try {
          const reqUrl = extractUrlString(args[0]);
          const initBody = args[1] && typeof args[1].body === 'string' ? args[1].body : '';
          const shouldWatch =
            isBookmarkEndpoint(reqUrl) ||
            (isGraphqlEndpoint(reqUrl) && /bookmark/i.test(initBody));

          if (shouldWatch) {
            promise
              .then((res) => {
                if (!res || !res.ok) return;
                try {
                  return res
                    .clone()
                    .text()
                    .then((txt) => {
                      if (emitBody(txt) && emittedResponses) {
                        emittedResponses.add(res);
                      }
                    })
                    .catch(() => {});
                } catch {
                  // Ignore clone failures on disturbed/proxied responses (Layer 2 will still catch .json/.text)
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
  } catch {
    // Ignore if window.fetch is non-writable (Layers 2-4 still run)
  }

  // 2) Passive Response.prototype.json / .text observer (immune to fetch proxies/overrides)
  try {
    if (typeof Response !== 'undefined' && Response.prototype) {
      const nativeJson = Response.prototype.json;
      if (typeof nativeJson === 'function') {
        Response.prototype.json = function xbhResponseJson(...args) {
          const res = this;
          const url = res && typeof res.url === 'string' ? res.url : '';
          const checkBookmark = isBookmarkEndpoint(url);
          const checkGraphql = !checkBookmark && isGraphqlEndpoint(url);
          const promise = nativeJson.apply(res, args);

          if ((checkBookmark || checkGraphql) && !(emittedResponses && emittedResponses.has(res))) {
            promise
              .then((obj) => {
                if (!obj || typeof obj !== 'object') return;
                if (emittedResponses && emittedResponses.has(res)) return;
                if (checkBookmark || hasBookmarkTimelineData(obj)) {
                  if (emittedResponses) emittedResponses.add(res);
                  emitObject(obj);
                }
              })
              .catch(() => {});
          }
          return promise;
        };
      }

      const nativeText = Response.prototype.text;
      if (typeof nativeText === 'function') {
        Response.prototype.text = function xbhResponseText(...args) {
          const res = this;
          const url = res && typeof res.url === 'string' ? res.url : '';
          const checkBookmark = isBookmarkEndpoint(url);
          const checkGraphql = !checkBookmark && isGraphqlEndpoint(url);
          const promise = nativeText.apply(res, args);

          if ((checkBookmark || checkGraphql) && !(emittedResponses && emittedResponses.has(res))) {
            promise
              .then((txt) => {
                if (typeof txt !== 'string') return;
                if (emittedResponses && emittedResponses.has(res)) return;
                if (checkBookmark || looksLikeBookmarkTimelineJson(txt)) {
                  if (emittedResponses) emittedResponses.add(res);
                  emitBody(txt);
                }
              })
              .catch(() => {});
          }
          return promise;
        };
      }
    }
  } catch {
    // Ignore if Response.prototype is frozen
  }

  // 3) Passive XMLHttpRequest observer (classic web fallback)
  try {
    if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
      const nativeOpen = XMLHttpRequest.prototype.open;
      const nativeSend = XMLHttpRequest.prototype.send;

      XMLHttpRequest.prototype.open = function xbhOpen(method, url, ...rest) {
        try {
          const urlStr = extractUrlString(url);
          this.__xbh_watch = isBookmarkEndpoint(urlStr);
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
                  if (this.status !== 200) return;
                  if (this.responseType === '' || this.responseType === 'text') {
                    emitBody(this.responseText);
                  } else if (this.responseType === 'json' && this.response && typeof this.response === 'object') {
                    emitObject(this.response);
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
  } catch {
    // Ignore if XMLHttpRequest is frozen
  }

  // 4) Passive JSON.parse observer for x-web SSR initial page hydration
  // On fresh load of x.com/i/bookmarks -> x.com/i/history, X streams the initial 20 bookmarks
  // inline in the SSR HTML payload and hydrates them via JSON.parse without firing fetch().
  try {
    if (typeof JSON !== 'undefined' && typeof JSON.parse === 'function') {
      const nativeJsonParse = JSON.parse;
      const schedule = typeof queueMicrotask === 'function'
        ? queueMicrotask
        : (fn) => Promise.resolve().then(fn);

      JSON.parse = function xbhJsonParse(text, reviver) {
        const parsed = arguments.length > 1
          ? nativeJsonParse.call(this, text, reviver)
          : nativeJsonParse.call(this, text);
        try {
          if (
            parsed &&
            typeof parsed === 'object' &&
            looksLikeBookmarkTimelineJson(text) &&
            hasBookmarkTimelineData(parsed)
          ) {
            schedule(() => {
              emitBody(text);
            });
          }
        } catch {
          // Never break host JSON.parse
        }
        return parsed;
      };
    }
  } catch {
    // Ignore if JSON.parse is frozen
  }
})();
