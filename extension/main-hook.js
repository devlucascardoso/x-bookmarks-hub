/**
 * extension/main-hook.js
 * Runs in Chromium MV3 "world": "MAIN" at document_start.
 * 1) Passively observes X GraphQL Bookmark responses across all client layers:
 *    - window.fetch (including api.x.com/graphql/* & x.com/i/api/graphql/*)
 *    - Response.prototype.json / .text (resilient to third-party fetch proxies/scriptlets)
 *    - XMLHttpRequest (classic web fallback, text & json responseTypes)
 *    - JSON.parse SSR hydration (captures initial 20 bookmarks streamed in x-web HTML before scroll)
 * 2) On explicit user-confirmed request from the extension Hub (via content-bridge.js),
 *    executes same-origin DeleteBookmark / BookmarksAllDelete mutations using volatile
 *    in-RAM session headers (ct0 CSRF cookie + public web Bearer), never persisted to disk.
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
  const BOOKMARK_MUTATION_RE = /\/(?:i\/api\/)?graphql\/[^/]+\/(?:DeleteBookmark|CreateBookmark|BookmarksAllDelete)(?:\?|$)/i;
  const GRAPHQL_URL_RE = /\/(?:i\/api\/)?graphql(?:\/|\?|$)/i;
  const GRAPHQL_OP_RE = /\/(?:i\/api\/)?graphql\/([A-Za-z0-9_-]{8,})\/([A-Za-z0-9_]+)/;
  const SSR_BOOKMARK_KEY_RE = /"(?:bookmark_timeline_v2|bookmark_timeline|bookmark_collection_timeline|bookmarks?_search_timeline)"/;

  // Public X web client bearer token (fallback if not passively observed in RAM yet)
  const PUBLIC_WEB_BEARER =
    'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';

  const FALLBACK_QUERY_IDS = {
    DeleteBookmark: 'Wlmlj2-xzyS1GN3a6cj-mQ',
    BookmarksAllDelete: 'skiACZKC1GDYli-M8RzEPQ'
  };

  const emittedResponses = typeof WeakSet === 'function' ? new WeakSet() : null;
  const recentFingerprints = new Map();
  const DEDUP_WINDOW_MS = 5000;

  // Volatile RAM-only observations (never persisted, never exposed on window)
  const observedQueryIds = new Map();
  let observedAuthHeader = '';
  let observedClientTxId = '';
  let observedClientLang = '';
  let nativeFetchRef = typeof window.fetch === 'function' ? window.fetch : null;

  function isBookmarkEndpoint(url) {
    if (!url || typeof url !== 'string') return false;
    if (BOOKMARK_MUTATION_RE.test(url)) return false;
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

  function observeHeaderPair(key, val) {
    if (!key || typeof val !== 'string' || !val) return;
    const k = String(key).toLowerCase();
    if (k === 'authorization' && val.startsWith('Bearer ')) {
      observedAuthHeader = val;
    } else if (k === 'x-client-transaction-id') {
      observedClientTxId = val;
    } else if (k === 'x-twitter-client-language') {
      observedClientLang = val;
    }
  }

  function observeHeadersObject(headers) {
    if (!headers) return;
    try {
      if (typeof headers.get === 'function') {
        observeHeaderPair('authorization', headers.get('authorization'));
        observeHeaderPair('x-client-transaction-id', headers.get('x-client-transaction-id'));
        observeHeaderPair('x-twitter-client-language', headers.get('x-twitter-client-language'));
      } else if (Array.isArray(headers)) {
        for (let i = 0; i < headers.length; i++) {
          const entry = headers[i];
          if (Array.isArray(entry) && entry.length >= 2) {
            observeHeaderPair(entry[0], entry[1]);
          }
        }
      } else if (typeof headers === 'object') {
        const keys = Object.keys(headers);
        for (let i = 0; i < keys.length; i++) {
          observeHeaderPair(keys[i], headers[keys[i]]);
        }
      }
    } catch {
      // Never break host page
    }
  }

  function observeGraphqlRequest(url, reqInput, reqInit) {
    try {
      if (url && typeof url === 'string') {
        const m = GRAPHQL_OP_RE.exec(url);
        if (m && m[1] && m[2]) {
          observedQueryIds.set(m[2], m[1]);
        }
      }
      if (reqInput && typeof reqInput === 'object' && reqInput.headers) {
        observeHeadersObject(reqInput.headers);
      }
      if (reqInit && typeof reqInit === 'object' && reqInit.headers) {
        observeHeadersObject(reqInit.headers);
      }
    } catch {
      // Never break host page
    }
  }

  function readCsrfCookie() {
    try {
      const raw = typeof document !== 'undefined' && typeof document.cookie === 'string' ? document.cookie : '';
      const m = /(?:^|;\s*)ct0=([^;]+)/.exec(raw);
      return m ? decodeURIComponent(m[1]) : '';
    } catch {
      return '';
    }
  }

  function scanWebpackForQueryId(operationName) {
    try {
      const chunks = window.webpackChunk_twitter_responsive_web;
      if (!Array.isArray(chunks)) return '';
      const safeOp = String(operationName).replace(/[^A-Za-z0-9_]/g, '');
      if (!safeOp) return '';
      const re1 = new RegExp('queryId\\s*:\\s*["\']([A-Za-z0-9_-]{10,})["\'][^}]{0,140}operationName\\s*:\\s*["\']' + safeOp + '["\']');
      const re2 = new RegExp('operationName\\s*:\\s*["\']' + safeOp + '["\'][^}]{0,140}queryId\\s*:\\s*["\']([A-Za-z0-9_-]{10,})["\']');
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const modules = Array.isArray(chunk) ? chunk[1] : null;
        if (!modules || typeof modules !== 'object') continue;
        const keys = Object.keys(modules);
        for (let j = 0; j < keys.length; j++) {
          const mod = modules[keys[j]];
          if (typeof mod !== 'function') continue;
          const src = Function.prototype.toString.call(mod);
          if (src.indexOf(safeOp) === -1) continue;
          const match = re1.exec(src) || re2.exec(src);
          if (match && match[1]) {
            observedQueryIds.set(safeOp, match[1]);
            return match[1];
          }
        }
      }
    } catch {
      // Ignore webpack shape changes cleanly
    }
    return '';
  }

  function resolveQueryId(operationName, forceWebpack = false) {
    if (!forceWebpack && observedQueryIds.has(operationName)) {
      return observedQueryIds.get(operationName);
    }
    const discovered = scanWebpackForQueryId(operationName);
    if (discovered) return discovered;
    return FALLBACK_QUERY_IDS[operationName] || '';
  }

  function parseRateLimitHeaders(res) {
    const out = { remaining: null, reset: null, limit: null };
    try {
      if (!res || !res.headers || typeof res.headers.get !== 'function') return out;
      const rem = parseInt(res.headers.get('x-rate-limit-remaining'), 10);
      const reset = parseInt(res.headers.get('x-rate-limit-reset'), 10);
      const limit = parseInt(res.headers.get('x-rate-limit-limit'), 10);
      if (Number.isFinite(rem)) out.remaining = rem;
      if (Number.isFinite(reset)) out.reset = reset;
      if (Number.isFinite(limit)) out.limit = limit;
    } catch {
      // Ignore header read failures
    }
    return out;
  }

  async function executeGraphqlMutation(operationName, variables) {
    const ct0 = readCsrfCookie();
    if (!ct0) {
      return {
        ok: false,
        status: 401,
        code: 'NO_SESSION',
        error: 'Not signed in on X (missing ct0 CSRF cookie).'
      };
    }

    const fetchFn = nativeFetchRef || (typeof window.fetch === 'function' ? window.fetch : null);
    if (!fetchFn) {
      return { ok: false, status: 0, code: 'NETWORK_ERROR', error: 'window.fetch is unavailable.' };
    }

    let queryId = resolveQueryId(operationName, false);
    if (!queryId) {
      return {
        ok: false,
        status: 404,
        code: 'ENDPOINT_NOT_FOUND',
        error: 'Could not resolve GraphQL queryId for ' + operationName
      };
    }

    const runOnce = async (qid) => {
      const url = window.location.origin + '/i/api/graphql/' + encodeURIComponent(qid) + '/' + operationName;
      const headers = {
        'content-type': 'application/json',
        authorization: observedAuthHeader || PUBLIC_WEB_BEARER,
        'x-csrf-token': ct0,
        'x-twitter-auth-type': 'OAuth2Session',
        'x-twitter-active-user': 'yes',
        'x-twitter-client-language': observedClientLang || (typeof document !== 'undefined' && document.documentElement?.lang) || 'en'
      };
      if (observedClientTxId) {
        headers['x-client-transaction-id'] = observedClientTxId;
      }

      const res = await Reflect.apply(fetchFn, window, [
        url,
        {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({ variables: variables || {}, queryId: qid })
        }
      ]);
      const rateLimit = parseRateLimitHeaders(res);
      return { res, rateLimit };
    };

    try {
      let { res, rateLimit } = await runOnce(queryId);

      // If X rotated queryId (404), force a fresh webpack scan once and retry if a new ID is found
      if (res && res.status === 404) {
        observedQueryIds.delete(operationName);
        const freshId = scanWebpackForQueryId(operationName);
        if (freshId && freshId !== queryId) {
          queryId = freshId;
          ({ res, rateLimit } = await runOnce(queryId));
        }
      }

      if (!res) {
        return { ok: false, status: 0, code: 'NETWORK_ERROR', error: 'Empty fetch response.' };
      }

      if (res.status === 429) {
        return {
          ok: false,
          status: 429,
          code: 'RATE_LIMITED',
          rateLimit,
          error: 'Rate limited by X (HTTP 429).'
        };
      }

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: res.status,
          code: 'AUTH_ERROR',
          rateLimit,
          error: 'X session expired or challenged (HTTP ' + res.status + ').'
        };
      }

      if (res.status === 404) {
        return {
          ok: false,
          status: 404,
          code: 'ENDPOINT_NOT_FOUND',
          rateLimit,
          error: 'GraphQL endpoint returned 404 — X may have rotated queryId.'
        };
      }

      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          code: 'HTTP_ERROR',
          rateLimit,
          error: 'X returned HTTP ' + res.status
        };
      }

      let json = null;
      try {
        json = await res.json();
      } catch {
        return {
          ok: false,
          status: res.status,
          code: 'INVALID_RESPONSE',
          rateLimit,
          error: 'Invalid JSON response from X.'
        };
      }

      if (Array.isArray(json?.errors) && json.errors.length > 0) {
        const firstMsg = json.errors[0]?.message || 'X GraphQL returned an error.';
        return {
          ok: false,
          status: res.status,
          code: 'GRAPHQL_ERROR',
          rateLimit,
          error: String(firstMsg)
        };
      }

      const data = json?.data;
      if (!data || typeof data !== 'object') {
        return {
          ok: false,
          status: res.status,
          code: 'INVALID_RESPONSE',
          rateLimit,
          error: 'Missing data field in X GraphQL response.'
        };
      }

      if (operationName === 'DeleteBookmark') {
        const val = data.tweet_bookmark_delete;
        if (val !== 'Done' && val !== true) {
          return {
            ok: false,
            status: res.status,
            code: 'UNEXPECTED_RESULT',
            rateLimit,
            error: 'Unexpected DeleteBookmark response: ' + String(val)
          };
        }
      }

      return { ok: true, status: res.status, rateLimit, queryId };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        code: 'NETWORK_ERROR',
        error: String(err?.message || err)
      };
    }
  }

  function postExecResult(requestId, result) {
    try {
      window.postMessage(
        {
          __xbh: 'v1',
          type: 'EXEC_RESULT',
          requestId,
          result
        },
        window.location.origin
      );
    } catch {
      // Never break host page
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

  // Local handshake & on-demand command channel from content-bridge.js
  try {
    window.addEventListener(
      'message',
      (event) => {
        if (event.source !== window || event.origin !== window.location.origin) return;
        const data = event.data;
        if (!data || data.__xbh !== 'v1') return;

        if (data.type === 'BRIDGE_PING') {
          sendHookReady();
          return;
        }

        const requestId = typeof data.requestId === 'string' && data.requestId ? data.requestId : '';
        if (!requestId) return;

        if (data.type === 'CHECK_X_SESSION') {
          postExecResult(requestId, {
            ok: true,
            alive: true,
            signedIn: Boolean(readCsrfCookie()),
            origin: window.location.origin
          });
          return;
        }

        if (data.type === 'EXEC_DELETE_BOOKMARK') {
          const tweetId = String(data.tweetId || '').trim();
          if (!/^\d{1,25}$/.test(tweetId)) {
            postExecResult(requestId, { ok: false, status: 400, code: 'INVALID_ID', error: 'Invalid tweet ID.' });
            return;
          }
          executeGraphqlMutation('DeleteBookmark', { tweet_id: tweetId }).then((result) => {
            postExecResult(requestId, result);
          });
          return;
        }

        if (data.type === 'EXEC_DELETE_ALL_BOOKMARKS') {
          executeGraphqlMutation('BookmarksAllDelete', {}).then((result) => {
            postExecResult(requestId, result);
          });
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
      nativeFetchRef = nativeFetch;
      window.fetch = function xbhFetch(...args) {
        try {
          const reqUrl = extractUrlString(args[0]);
          if (isGraphqlEndpoint(reqUrl)) {
            observeGraphqlRequest(reqUrl, args[0], args[1]);
          }
        } catch {
          // Never break host fetch
        }

        const promise = Reflect.apply(nativeFetch, this || window, args);
        try {
          const reqUrl = extractUrlString(args[0]);
          const initBody = args[1] && typeof args[1].body === 'string' ? args[1].body : '';
          const shouldWatch =
            isBookmarkEndpoint(reqUrl) ||
            (isGraphqlEndpoint(reqUrl) && !BOOKMARK_MUTATION_RE.test(reqUrl) && /bookmark/i.test(initBody));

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
          const checkGraphql = !checkBookmark && isGraphqlEndpoint(url) && !BOOKMARK_MUTATION_RE.test(url);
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
          const checkGraphql = !checkBookmark && isGraphqlEndpoint(url) && !BOOKMARK_MUTATION_RE.test(url);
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
      const nativeSetHeader = XMLHttpRequest.prototype.setRequestHeader;

      XMLHttpRequest.prototype.open = function xbhOpen(method, url, ...rest) {
        try {
          const urlStr = extractUrlString(url);
          this.__xbh_watch = isBookmarkEndpoint(urlStr);
          this.__xbh_graphql = isGraphqlEndpoint(urlStr);
          if (this.__xbh_graphql) {
            observeGraphqlRequest(urlStr, null, null);
          }
        } catch {
          this.__xbh_watch = false;
          this.__xbh_graphql = false;
        }
        return nativeOpen.call(this, method, url, ...rest);
      };

      if (typeof nativeSetHeader === 'function') {
        XMLHttpRequest.prototype.setRequestHeader = function xbhSetHeader(name, value) {
          try {
            if (this.__xbh_graphql) {
              observeHeaderPair(name, value);
            }
          } catch {
            // Never break host XHR
          }
          return nativeSetHeader.call(this, name, value);
        };
      }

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
