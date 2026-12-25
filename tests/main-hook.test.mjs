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
