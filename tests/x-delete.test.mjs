import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  computeRateLimitWaitSec,
  createCancellableSleeper,
  runDeleteQueue,
  sanitizeTweetIds
} from '../extension/x-delete-queue.js';
import { MESSAGES } from '../core/i18n.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_SRC = fs.readFileSync(path.join(__dirname, '..', 'extension', 'content-bridge.js'), 'utf8');

test('sanitizeTweetIds deduplicates and rejects non-numeric IDs', () => {
  assert.deepEqual(
    sanitizeTweetIds(['123', ' 456 ', '123', 'abc', '', null, '7890123456789012345', '12;drop']),
    ['123', '456', '7890123456789012345']
  );
});

test('computeRateLimitWaitSec clamps wait time safely', () => {
  assert.equal(computeRateLimitWaitSec({ reset: 1030 }, 1000 * 1000), 32);
  assert.equal(computeRateLimitWaitSec({ reset: 1001 }, 1000 * 1000), 10);
  assert.equal(computeRateLimitWaitSec({ reset: 5000 }, 1000 * 1000), 900);
  assert.equal(computeRateLimitWaitSec(null, 1000 * 1000, 45), 45);
});

test('runDeleteQueue executes sequentially (concurrency=1) with jitter between items', async () => {
  let inFlight = 0;
  let maxConcurrent = 0;
  const sleeps = [];
  const confirmed = [];
  const sleeper = createCancellableSleeper(async (ms) => {
    sleeps.push(ms);
  });

  const finalState = await runDeleteQueue({
    ids: ['101', '102', '103'],
    keepLocal: true,
    sleeper,
    jitterMinMs: 1500,
    jitterMaxMs: 2500,
    randFn: () => 0.5,
    deleteOne: async () => {
      inFlight++;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      await Promise.resolve();
      inFlight--;
      return { ok: true, status: 200, rateLimit: { remaining: 40, reset: null } };
    },
    onItemConfirmed: async (id) => {
      confirmed.push(id);
    }
  });

  assert.equal(maxConcurrent, 1);
  assert.deepEqual(sleeps, [2000, 2000]); // skipped before item 1, applied before items 2 & 3
  assert.deepEqual(confirmed, ['101', '102', '103']);
  assert.equal(finalState.phase, 'done');
  assert.equal(finalState.succeeded, 3);
  assert.equal(finalState.failed, 0);
});

test('runDeleteQueue pauses automatically on rate limit floor and retries HTTP 429', async () => {
  const phases = [];
  const calls = [];
  const sleeper = createCancellableSleeper(async () => {});

  const finalState = await runDeleteQueue({
    ids: ['101', '102'],
    sleeper,
    jitterMinMs: 0,
    jitterMaxMs: 0,
    countdownTickMs: 1,
    nowFn: () => 1_000_000,
    deleteOne: async (id) => {
      calls.push(id);
      if (id === '101') {
        // Low remaining triggers proactive pause before item 2
        return { ok: true, status: 200, rateLimit: { remaining: 1, reset: 1010 } };
      }
      if (calls.filter((x) => x === '102').length === 1) {
        return { ok: false, status: 429, code: 'RATE_LIMITED', rateLimit: { remaining: 0, reset: 1010 } };
      }
      return { ok: true, status: 200, rateLimit: { remaining: 45, reset: 1900 } };
    },
    onItemConfirmed: async () => {},
    onProgress: (snap) => phases.push(snap.phase)
  });

  assert.equal(finalState.phase, 'done');
  assert.equal(finalState.succeeded, 2);
  assert.equal(phases.includes('rate_limited'), true);
  assert.deepEqual(calls, ['101', '102', '102']);
});

test('runDeleteQueue halts immediately on AUTH_ERROR without retrying remaining items', async () => {
  const calls = [];
  const confirmed = [];
  const sleeper = createCancellableSleeper(async () => {});

  const finalState = await runDeleteQueue({
    ids: ['101', '102', '103'],
    sleeper,
    jitterMinMs: 0,
    jitterMaxMs: 0,
    deleteOne: async (id) => {
      calls.push(id);
      if (id === '101') return { ok: true, status: 200 };
      return { ok: false, status: 401, code: 'AUTH_ERROR', error: 'Expired' };
    },
    onItemConfirmed: async (id) => confirmed.push(id)
  });

  assert.deepEqual(calls, ['101', '102']);
  assert.deepEqual(confirmed, ['101']);
  assert.equal(finalState.phase, 'error');
  assert.equal(finalState.stopReason, 'AUTH_ERROR');
  assert.equal(finalState.succeeded, 1);
});

test('runDeleteQueue supports instant cancellation mid-batch preserving processed items', async () => {
  const confirmed = [];
  const sleeper = createCancellableSleeper((ms) => new Promise((r) => setTimeout(r, ms)));

  const runPromise = runDeleteQueue({
    ids: ['101', '102', '103'],
    sleeper,
    jitterMinMs: 5000,
    jitterMaxMs: 5000,
    deleteOne: async () => ({ ok: true, status: 200 }),
    onItemConfirmed: async (id) => {
      confirmed.push(id);
      if (id === '101') {
        // Cancel during jitter wait before item 2
        setTimeout(() => sleeper.cancel(), 5);
      }
    }
  });

  const finalState = await runPromise;
  assert.deepEqual(confirmed, ['101']);
  assert.equal(finalState.phase, 'cancelled');
  assert.equal(finalState.stopReason, 'CANCELLED');
  assert.equal(finalState.succeeded, 1);
});

test('runDeleteQueue stops early after 3 consecutive recoverable failures', async () => {
  const calls = [];
  const sleeper = createCancellableSleeper(async () => {});

  const finalState = await runDeleteQueue({
    ids: ['1', '2', '3', '4', '5'],
    sleeper,
    jitterMinMs: 0,
    jitterMaxMs: 0,
    deleteOne: async (id) => {
      calls.push(id);
      return { ok: false, status: 500, code: 'HTTP_ERROR', error: 'Server error' };
    },
    onItemConfirmed: async () => {}
  });

  assert.deepEqual(calls, ['1', '2', '3']);
  assert.equal(finalState.phase, 'error');
  assert.equal(finalState.stopReason, 'CONSECUTIVE_ERRORS');
  assert.equal(finalState.failed, 3);
});

test('content-bridge routes DELETE_BOOKMARK_ON_X and PING_X_TAB bidirectionally and rejects bad senders/IDs', async () => {
  const runtimeListeners = [];
  const windowListeners = [];
  const postedToWindow = [];
  let vmWindow = null;

  const sandbox = {
    Set,
    Map,
    Promise,
    Date,
    Math,
    String,
    setTimeout,
    clearTimeout,
    location: { origin: 'https://x.com' },
    chrome: {
      runtime: {
        id: 'ext-id-123',
        lastError: null,
        sendMessage: (_payload, cb) => cb && cb(),
        onMessage: {
          addListener: (fn) => runtimeListeners.push(fn)
        }
      }
    },
    addEventListener(type, fn) {
      if (type === 'message') windowListeners.push(fn);
    },
    postMessage(data, origin) {
      postedToWindow.push({ data, origin });
      // Simulate main-hook responding to commands
      if (data?.type === 'CHECK_X_SESSION') {
        for (const fn of windowListeners) {
          fn({
            source: vmWindow || sandbox,
            origin,
            data: { __xbh: 'v1', type: 'EXEC_RESULT', requestId: data.requestId, result: { ok: true, alive: true, signedIn: true, origin } }
          });
        }
      } else if (data?.type === 'EXEC_DELETE_BOOKMARK') {
        for (const fn of windowListeners) {
          fn({
            source: vmWindow || sandbox,
            origin,
            data: { __xbh: 'v1', type: 'EXEC_RESULT', requestId: data.requestId, result: { ok: true, status: 200 } }
          });
        }
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vmWindow = vm.runInContext('window', sandbox);
  vm.runInContext(BRIDGE_SRC, sandbox);

  assert.equal(runtimeListeners.length, 1);
  const onMsg = runtimeListeners[0];

  const callBridge = (msg, senderId = 'ext-id-123') =>
    new Promise((resolve) => {
      let responded = false;
      let keepOpen;
      keepOpen = onMsg(msg, { id: senderId }, (res) => {
        responded = true;
        resolve({ res, keepOpen: false });
      });
      if (!keepOpen && !responded) {
        resolve({ res: null, keepOpen: false });
      }
    });

  const ping = await callBridge({ type: 'PING_X_TAB' });
  assert.equal(ping.res.ok, true);
  assert.equal(ping.res.signedIn, true);

  const delOk = await callBridge({ type: 'DELETE_BOOKMARK_ON_X', tweetId: '123456789' });
  assert.equal(delOk.res.ok, true);

  const delBadId = await callBridge({ type: 'DELETE_BOOKMARK_ON_X', tweetId: 'not-a-number' });
  assert.equal(delBadId.res.ok, false);
  assert.equal(delBadId.res.code, 'INVALID_ID');

  // Unauthorized extension sender must be ignored
  const unauth = await callBridge({ type: 'DELETE_BOOKMARK_ON_X', tweetId: '12345' }, 'evil-ext-id');
  assert.equal(unauth.keepOpen, false);
});

test('i18n EN and PT-BR dictionaries contain identical top-level keys', () => {
  const enKeys = Object.keys(MESSAGES.en).sort();
  const ptKeys = Object.keys(MESSAGES['pt-BR']).sort();
  assert.deepEqual(enKeys, ptKeys);
});
