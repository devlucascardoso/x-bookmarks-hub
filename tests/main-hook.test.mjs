import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOK_SRC = fs.readFileSync(path.join(__dirname, '..', 'extension', 'main-hook.js'), 'utf8');

function makeBookmarkPayload(id) {
  return {
    data: {
      bookmark_timeline_v2: {
        timeline: {
          instructions: [
            {
              entries: [
                {
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: String(id),
                          core: { user_results: { result: { legacy: { screen_name: 'dev', name: 'Dev' } } } },
                          legacy: { id_str: String(id), full_text: 'Bookmark payload #' + id + ' with enough characters to exceed SSR length guard cleanly.' }
                        }
                      }
                    }
                  }
                }
              ]
            }
          ]
        }
      }
    }
  };
}

function createMockEnv() {
  const posted = [];
  const msgListeners = [];

  class MockResponse {
    constructor(bodyText, { url = '', ok = true } = {}) {
      this._bodyText = bodyText;
      this.url = url;
      this.ok = ok;
    }
    clone() {
      return new MockResponse(this._bodyText, { url: this.url, ok: this.ok });
    }
    async text() {
      return this._bodyText;
    }
    async json() {
      return JSON.parse(this._bodyText);
    }
  }

  class MockXHR {
    constructor() {
      this.status = 200;
      this.responseType = '';
      this.responseText = '';
      this.response = null;
      this._listeners = {};
    }
    open(method, url) {
      this._method = method;
      this._url = url;
    }
    addEventListener(type, fn) {
      (this._listeners[type] ||= []).push(fn);
    }
    send() {
      for (const fn of this._listeners.load || []) fn();
    }
  }

  const sandbox = {
    URL,
    WeakSet,
    Map,
    Set,
    Promise,
    Object,
    Reflect,
    Date,
    String,
    JSON: { parse: JSON.parse, stringify: JSON.stringify },
    queueMicrotask,
    setTimeout: (fn) => { fn(); return 1; },
    Response: MockResponse,
    XMLHttpRequest: MockXHR,
    document: {
      readyState: 'complete',
      addEventListener: () => {}
    },
    location: { origin: 'https://x.com' },
    postMessage(data, origin) {
      posted.push({ data, origin });
      for (const fn of msgListeners) {
        fn({ source: sandbox, origin, data });
      }
    },
    addEventListener(type, fn) {
      if (type === 'message') msgListeners.push(fn);
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.fetch = async (input) => {
    const url = typeof input === 'string' ? input : (input?.href || input?.url || '');
    const id = url.toLowerCase().includes('folder') ? '202' : '101';
    return new MockResponse(JSON.stringify(makeBookmarkPayload(id)), { url, ok: true });
  };

  vm.createContext(sandbox);
  vm.runInContext(HOOK_SRC, sandbox);
  return { sandbox, posted, MockResponse, MockXHR };
}

test('main-hook captures api.x.com/graphql/*/Bookmarks, URL objects, and deduplicates fetch + Response.json', async () => {
  const { sandbox, posted } = createMockEnv();
  const res1 = await sandbox.fetch('https://api.x.com/graphql/abc123/Bookmarks?variables=%7B%7D');
  await res1.json();
  const res2 = await sandbox.fetch(new URL('https://api.x.com/graphql/abc123/bookmarkFolderPagesQuery?variables=%7B%7D'));
  await res2.json();
  await new Promise((r) => setTimeout(r, 20));

  const captures = posted.filter((p) => p.data?.type === 'GRAPHQL_BOOKMARKS');
  assert.equal(captures.length, 2);
  assert.equal(captures[0].data.body.includes('101'), true);
  assert.equal(captures[1].data.body.includes('202'), true);
  assert.equal(posted.some((p) => p.data?.type === 'HOOK_READY'), true);
});

test('main-hook Layer 2 (Response.prototype.json) captures even when window.fetch is overwritten or op is renamed', async () => {
  const { sandbox, posted, MockResponse } = createMockEnv();
  // Simulate a third-party scriptlet overwriting window.fetch completely
  const payload = JSON.stringify(makeBookmarkPayload('303'));
  const rawRes = new MockResponse(payload, {
    url: 'https://api.x.com/graphql/xyz999/HistorySavedPostsQuery?variables=%7B%7D',
    ok: true
  });
  await rawRes.json();
  await new Promise((r) => setTimeout(r, 20));

  const captures = posted.filter((p) => p.data?.type === 'GRAPHQL_BOOKMARKS');
  assert.equal(captures.length, 1);
  assert.equal(captures[0].data.body.includes('303'), true);
});

test('main-hook Layer 3 (XMLHttpRequest) captures URL objects and responseType="json"', () => {
  const { sandbox, posted } = createMockEnv();
  const xhr = new sandbox.XMLHttpRequest();
  xhr.responseType = 'json';
  xhr.response = makeBookmarkPayload('404');
  xhr.open('GET', new URL('https://api.x.com/graphql/abc/Bookmarks?variables=%7B%7D'));
  xhr.send();

  const captures = posted.filter((p) => p.data?.type === 'GRAPHQL_BOOKMARKS');
  assert.equal(captures.length, 1);
  assert.equal(captures[0].data.body.includes('404'), true);
});

test('main-hook Layer 4 (JSON.parse) captures x-web SSR hydration without any fetch call', async () => {
  const { sandbox, posted } = createMockEnv();
  const ssrChunk = JSON.stringify(makeBookmarkPayload('505'));
  const parsed = sandbox.JSON.parse(ssrChunk);
  assert.equal(Boolean(parsed.data.bookmark_timeline_v2), true);
  await new Promise((r) => setTimeout(r, 20));

  const captures = posted.filter((p) => p.data?.type === 'GRAPHQL_BOOKMARKS');
  assert.equal(captures.length, 1);
  assert.equal(captures[0].data.body.includes('505'), true);
});

function createActiveMockEnv({ cookie = 'ct0=csrf_test_token_123; lang=en', webpackChunks = null, fetchHandler = null } = {}) {
  const posted = [];
  const msgListeners = [];
  const fetchCalls = [];
  let vmWindow = null;

  class MockHeaders {
    constructor(map = {}) {
      this._map = {};
      for (const [k, v] of Object.entries(map)) this._map[k.toLowerCase()] = String(v);
    }
    get(k) {
      return this._map[String(k).toLowerCase()] ?? null;
    }
  }

  class MockResponse {
    constructor(bodyText, { url = '', ok = true, status = 200, headers = {} } = {}) {
      this._bodyText = bodyText;
      this.url = url;
      this.ok = ok;
      this.status = status;
      this.headers = new MockHeaders(headers);
    }
    clone() {
      return new MockResponse(this._bodyText, { url: this.url, ok: this.ok, status: this.status });
    }
    async text() {
      return this._bodyText;
    }
    async json() {
      return JSON.parse(this._bodyText);
    }
  }

  const sandbox = {
    URL,
    WeakSet,
    Map,
    Set,
    Promise,
    Object,
    Reflect,
    Date,
    String,
    JSON: { parse: JSON.parse, stringify: JSON.stringify },
    queueMicrotask,
    setTimeout: (fn) => { fn(); return 1; },
    Response: MockResponse,
    document: {
      readyState: 'complete',
      cookie,
      documentElement: { lang: 'pt-BR' },
      addEventListener: () => {}
    },
    location: { origin: 'https://x.com' },
    webpackChunk_twitter_responsive_web: webpackChunks,
    postMessage(data, origin) {
      posted.push({ data, origin });
      for (const fn of msgListeners) {
        fn({ source: vmWindow || sandbox, origin, data });
      }
    },
    addEventListener(type, fn) {
      if (type === 'message') msgListeners.push(fn);
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input?.href || input?.url || '');
    fetchCalls.push({ url, init });
    if (fetchHandler) {
      return fetchHandler(url, init, MockResponse);
    }
    return new MockResponse(JSON.stringify({ data: { tweet_bookmark_delete: 'Done' } }), {
      url,
      ok: true,
      status: 200,
      headers: { 'x-rate-limit-remaining': '48', 'x-rate-limit-reset': '1900000000' }
    });
  };

  vm.createContext(sandbox);
  vmWindow = vm.runInContext('window', sandbox);
  vm.runInContext(HOOK_SRC, sandbox);
  return { sandbox, posted, fetchCalls, MockResponse };
}

test('main-hook EXEC_DELETE_BOOKMARK discovers queryId from webpack, reuses RAM headers, and parses rate limits', async () => {
  const fakeWebpack = [
    [
      [1],
      {
        9001: function (e) {
          e.exports = { queryId: 'FreshDeleteQueryId999', operationName: 'DeleteBookmark', operationType: 'mutation' };
        }
      }
    ]
  ];
  const { sandbox, posted, fetchCalls } = createActiveMockEnv({ webpackChunks: fakeWebpack });

  // Passive X GraphQL call so main-hook observes authorization & x-client-transaction-id in RAM
  await sandbox.fetch('https://x.com/i/api/graphql/abc1234567/HomeTimeline', {
    headers: {
      authorization: 'Bearer PASSIVE_OBSERVED_TOKEN',
      'x-client-transaction-id': 'tx-abc-123'
    }
  });

  // Trigger on-demand DeleteBookmark via postMessage
  sandbox.postMessage({ __xbh: 'v1', type: 'EXEC_DELETE_BOOKMARK', requestId: 'req-1', tweetId: '1234567890' }, 'https://x.com');
  await new Promise((r) => setTimeout(r, 20));

  const execRes = posted.find((p) => p.data?.type === 'EXEC_RESULT' && p.data?.requestId === 'req-1');
  assert.ok(execRes, 'Expected EXEC_RESULT message');
  assert.equal(execRes.data.result.ok, true);
  assert.equal(execRes.data.result.status, 200);
  assert.equal(execRes.data.result.rateLimit.remaining, 48);
  assert.equal(execRes.data.result.rateLimit.reset, 1900000000);

  const deleteCall = fetchCalls.find((c) => c.url.includes('/DeleteBookmark'));
  assert.ok(deleteCall, 'Expected DeleteBookmark fetch call');
  assert.equal(deleteCall.url, 'https://x.com/i/api/graphql/FreshDeleteQueryId999/DeleteBookmark');
  assert.equal(deleteCall.init.method, 'POST');
  assert.equal(deleteCall.init.credentials, 'include');
  assert.equal(deleteCall.init.headers['x-csrf-token'], 'csrf_test_token_123');
  assert.equal(deleteCall.init.headers.authorization, 'Bearer PASSIVE_OBSERVED_TOKEN');
  assert.equal(deleteCall.init.headers['x-client-transaction-id'], 'tx-abc-123');
  assert.deepEqual(JSON.parse(deleteCall.init.body), {
    variables: { tweet_id: '1234567890' },
    queryId: 'FreshDeleteQueryId999'
  });

  // Must NOT emit DeleteBookmark response as passive GRAPHQL_BOOKMARKS
  const passiveCaptures = posted.filter((p) => p.data?.type === 'GRAPHQL_BOOKMARKS');
  assert.equal(passiveCaptures.length, 0);
});

test('main-hook EXEC_DELETE_BOOKMARK fails fast with NO_SESSION when ct0 cookie is absent', async () => {
  const { sandbox, posted, fetchCalls } = createActiveMockEnv({ cookie: '' });

  sandbox.postMessage({ __xbh: 'v1', type: 'CHECK_X_SESSION', requestId: 'chk-1' }, 'https://x.com');
  sandbox.postMessage({ __xbh: 'v1', type: 'EXEC_DELETE_BOOKMARK', requestId: 'req-2', tweetId: '987654321' }, 'https://x.com');
  await new Promise((r) => setTimeout(r, 20));

  const chkRes = posted.find((p) => p.data?.type === 'EXEC_RESULT' && p.data?.requestId === 'chk-1');
  assert.equal(chkRes.data.result.alive, true);
  assert.equal(chkRes.data.result.signedIn, false);

  const delRes = posted.find((p) => p.data?.type === 'EXEC_RESULT' && p.data?.requestId === 'req-2');
  assert.equal(delRes.data.result.ok, false);
  assert.equal(delRes.data.result.code, 'NO_SESSION');
  assert.equal(fetchCalls.length, 0);
});

test('main-hook EXEC_DELETE_BOOKMARK retries once on 404 when fresh webpack queryId appears, and reports 429/401', async () => {
  let attempt = 0;
  const fakeWebpack = [[ [1], {} ]];
  const { sandbox, posted } = createActiveMockEnv({
    webpackChunks: fakeWebpack,
    fetchHandler: (url, _init, MockResponse) => {
      attempt++;
      if (attempt === 1) {
        // Simulate webpack chunk loading a rotated queryId after 404
        fakeWebpack[0][1][777] = function (e) {
          e.exports = { operationName: 'DeleteBookmark', queryId: 'RotatedQueryId2026' };
        };
        return new MockResponse('Not Found', { url, ok: false, status: 404 });
      }
      if (attempt === 2) {
        return new MockResponse(JSON.stringify({ data: { tweet_bookmark_delete: 'Done' } }), { url, ok: true, status: 200 });
      }
      if (attempt === 3) {
        return new MockResponse('Too Many Requests', {
          url,
          ok: false,
          status: 429,
          headers: { 'x-rate-limit-remaining': '0', 'x-rate-limit-reset': '1900000123' }
        });
      }
      return new MockResponse('Unauthorized', { url, ok: false, status: 401 });
    }
  });

  sandbox.postMessage({ __xbh: 'v1', type: 'EXEC_DELETE_BOOKMARK', requestId: 'r-404', tweetId: '111' }, 'https://x.com');
  await new Promise((r) => setTimeout(r, 20));
  const res404Retry = posted.find((p) => p.data?.type === 'EXEC_RESULT' && p.data?.requestId === 'r-404');
  assert.equal(res404Retry.data.result.ok, true);
  assert.equal(res404Retry.data.result.queryId, 'RotatedQueryId2026');

  sandbox.postMessage({ __xbh: 'v1', type: 'EXEC_DELETE_BOOKMARK', requestId: 'r-429', tweetId: '222' }, 'https://x.com');
  await new Promise((r) => setTimeout(r, 20));
  const res429 = posted.find((p) => p.data?.type === 'EXEC_RESULT' && p.data?.requestId === 'r-429');
  assert.equal(res429.data.result.ok, false);
  assert.equal(res429.data.result.code, 'RATE_LIMITED');
  assert.equal(res429.data.result.rateLimit.remaining, 0);

  sandbox.postMessage({ __xbh: 'v1', type: 'EXEC_DELETE_BOOKMARK', requestId: 'r-401', tweetId: '333' }, 'https://x.com');
  await new Promise((r) => setTimeout(r, 20));
  const res401 = posted.find((p) => p.data?.type === 'EXEC_RESULT' && p.data?.requestId === 'r-401');
  assert.equal(res401.data.result.ok, false);
  assert.equal(res401.data.result.code, 'AUTH_ERROR');
});

test('main-hook EXEC_DELETE_ALL_BOOKMARKS invokes BookmarksAllDelete with empty variables', async () => {
  const { sandbox, posted, fetchCalls } = createActiveMockEnv({
    fetchHandler: (url, _init, MockResponse) =>
      new MockResponse(JSON.stringify({ data: { bookmark_all_delete: 'Done' } }), { url, ok: true, status: 200 })
  });

  sandbox.postMessage({ __xbh: 'v1', type: 'EXEC_DELETE_ALL_BOOKMARKS', requestId: 'all-1' }, 'https://x.com');
  await new Promise((r) => setTimeout(r, 20));

  const res = posted.find((p) => p.data?.type === 'EXEC_RESULT' && p.data?.requestId === 'all-1');
  assert.equal(res.data.result.ok, true);
  assert.equal(fetchCalls.length, 1);
  assert.ok(fetchCalls[0].url.endsWith('/BookmarksAllDelete'));
  assert.deepEqual(JSON.parse(fetchCalls[0].init.body).variables, {});
});
