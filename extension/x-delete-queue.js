/**
 * extension/x-delete-queue.js
 * Pure sequential queue engine for on-demand X bookmark removal.
 * Handles concurrency = 1, random jitter between requests, automatic rate-limit pauses,
 * immediate abort on auth/endpoint errors, circuit breaker on consecutive errors, and cancellation.
 */

export const DEFAULT_JITTER_MIN_MS = 1500;
export const DEFAULT_JITTER_MAX_MS = 2800;
export const DEFAULT_RATE_LIMIT_FLOOR = 2;
export const MAX_RATE_LIMIT_WAIT_SEC = 900;
export const MIN_RATE_LIMIT_WAIT_SEC = 10;
export const MAX_RATE_LIMIT_RETRIES_PER_ITEM = 2;
export const MAX_CONSECUTIVE_FAILURES = 3;

export function sanitizeTweetIds(ids) {
  if (!Array.isArray(ids)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of ids) {
    const id = String(raw ?? '').trim();
    if (/^\d{1,25}$/.test(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function computeRateLimitWaitSec(rateLimit, nowMs = Date.now(), fallbackSec = 60) {
  const resetSec = Number(rateLimit?.reset);
  if (Number.isFinite(resetSec) && resetSec > 0) {
    const diff = Math.ceil(resetSec - nowMs / 1000) + 2;
    return Math.max(MIN_RATE_LIMIT_WAIT_SEC, Math.min(MAX_RATE_LIMIT_WAIT_SEC, diff));
  }
  return Math.max(MIN_RATE_LIMIT_WAIT_SEC, Math.min(MAX_RATE_LIMIT_WAIT_SEC, fallbackSec));
}

export function randomJitterMs(minMs = DEFAULT_JITTER_MIN_MS, maxMs = DEFAULT_JITTER_MAX_MS, randFn = Math.random) {
  const lo = Math.max(0, Number(minMs) || 0);
  const hi = Math.max(lo, Number(maxMs) || lo);
  return Math.round(lo + randFn() * (hi - lo));
}

export function createCancellableSleeper(sleepImpl) {
  const baseSleep = sleepImpl || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let cancelled = false;
  const waiters = new Set();

  return {
    isCancelled() {
      return cancelled;
    },
    cancel() {
      cancelled = true;
      for (const wake of waiters) wake();
      waiters.clear();
    },
    async sleep(ms) {
      if (cancelled || ms <= 0) return !cancelled;
      return new Promise((resolve) => {
        let settled = false;
        const finish = (completed) => {
          if (settled) return;
          settled = true;
          waiters.delete(onCancel);
          resolve(completed);
        };
        const onCancel = () => finish(false);
        waiters.add(onCancel);
        Promise.resolve(baseSleep(ms)).then(() => finish(!cancelled), () => finish(false));
      });
    }
  };
}

/**
 * Runs a sequential removal queue with full progress reporting.
 *
 * @param {object} opts
 * @param {string[]} opts.ids
 * @param {boolean} [opts.keepLocal=true]
 * @param {function(string): Promise<{ok:boolean, status?:number, code?:string, error?:string, rateLimit?:{remaining:number|null, reset:number|null}}>} opts.deleteOne
 * @param {function(string): Promise<void>} opts.onItemConfirmed
 * @param {function(object): void} [opts.onProgress]
 * @param {object} [opts.sleeper]
 * @param {number} [opts.jitterMinMs]
 * @param {number} [opts.jitterMaxMs]
 * @param {number} [opts.rateLimitFloor]
 * @param {number} [opts.countdownTickMs=1000]
 * @param {function(): number} [opts.nowFn]
 * @param {function(): number} [opts.randFn]
 */
export async function runDeleteQueue({
  ids,
  keepLocal = true,
  deleteOne,
  onItemConfirmed,
  onProgress = () => {},
  sleeper = createCancellableSleeper(),
  jitterMinMs = DEFAULT_JITTER_MIN_MS,
  jitterMaxMs = DEFAULT_JITTER_MAX_MS,
  rateLimitFloor = DEFAULT_RATE_LIMIT_FLOOR,
  countdownTickMs = 1000,
  nowFn = () => Date.now(),
  randFn = Math.random
}) {
  const cleanIds = sanitizeTweetIds(ids);
  const state = {
    phase: 'running', // 'running' | 'rate_limited' | 'done' | 'cancelled' | 'error'
    total: cleanIds.length,
    processed: 0,
    succeeded: 0,
    failed: 0,
    keepLocal: Boolean(keepLocal),
    currentId: null,
    waitSeconds: 0,
    stopReason: null,
    stopError: null,
    succeededIds: [],
    failedItems: []
  };

  const emit = () => {
    try {
      onProgress({
        ...state,
        succeededIds: [...state.succeededIds],
        failedItems: [...state.failedItems]
      });
    } catch {
      // Never break queue on listener errors
    }
  };

  if (cleanIds.length === 0) {
    state.phase = 'done';
    emit();
    return state;
  }

  emit();

  async function waitWithCountdown(waitSec) {
    state.phase = 'rate_limited';
    let remaining = Math.max(1, Math.ceil(waitSec));
    while (remaining > 0 && !sleeper.isCancelled()) {
      state.waitSeconds = remaining;
      emit();
      const ok = await sleeper.sleep(countdownTickMs);
      if (!ok || sleeper.isCancelled()) return false;
      remaining -= 1;
    }
    state.waitSeconds = 0;
    if (sleeper.isCancelled()) return false;
    state.phase = 'running';
    emit();
    return true;
  }

  let consecutiveFailures = 0;

  for (let i = 0; i < cleanIds.length; i++) {
    if (sleeper.isCancelled()) {
      state.phase = 'cancelled';
      state.stopReason = 'CANCELLED';
      break;
    }

    // Jitter delay between requests (skip before the very first item)
    if (i > 0) {
      const delay = randomJitterMs(jitterMinMs, jitterMaxMs, randFn);
      const ok = await sleeper.sleep(delay);
      if (!ok || sleeper.isCancelled()) {
        state.phase = 'cancelled';
        state.stopReason = 'CANCELLED';
        break;
      }
    }

    const tweetId = cleanIds[i];
    state.currentId = tweetId;
    emit();

    let rateLimitAttempts = 0;
    let res = null;

    while (true) {
      if (sleeper.isCancelled()) {
        state.phase = 'cancelled';
        state.stopReason = 'CANCELLED';
        break;
      }

      try {
        res = await deleteOne(tweetId);
      } catch (err) {
        res = { ok: false, status: 0, code: 'NETWORK_ERROR', error: String(err?.message || err) };
      }

      if (res && res.code === 'RATE_LIMITED') {
        if (rateLimitAttempts < MAX_RATE_LIMIT_RETRIES_PER_ITEM) {
          rateLimitAttempts++;
          const waitSec = computeRateLimitWaitSec(res.rateLimit, nowFn(), 60);
          const resumed = await waitWithCountdown(waitSec);
          if (!resumed) {
            state.phase = 'cancelled';
            state.stopReason = 'CANCELLED';
            break;
          }
          continue;
        }
        state.phase = 'error';
        state.stopReason = 'RATE_LIMITED';
        state.stopError = res.error || 'Rate limited by X (HTTP 429)';
        break;
      }

      break;
    }

    if (state.phase === 'cancelled' || state.phase === 'error') {
      break;
    }

    if (res && res.ok) {
      consecutiveFailures = 0;
      await onItemConfirmed(tweetId);
      state.succeeded++;
      state.processed++;
      state.succeededIds.push(tweetId);
      emit();

      // Proactive pause when remaining rate-limit quota is nearly exhausted
      const rem = res.rateLimit?.remaining;
      if (
        i < cleanIds.length - 1 &&
        typeof rem === 'number' &&
        Number.isFinite(rem) &&
        rem <= rateLimitFloor
      ) {
        const waitSec = computeRateLimitWaitSec(res.rateLimit, nowFn(), 45);
        const resumed = await waitWithCountdown(waitSec);
        if (!resumed) {
          state.phase = 'cancelled';
          state.stopReason = 'CANCELLED';
          break;
        }
      }
      continue;
    }

    // Fatal errors that must halt immediately without blind retry
    const fatalCodes = new Set(['AUTH_ERROR', 'NO_SESSION', 'ENDPOINT_NOT_FOUND', 'NO_X_TAB']);
    if (res && fatalCodes.has(res.code)) {
      state.phase = 'error';
      state.stopReason = res.code;
      state.stopError = res.error || res.code;
      break;
    }

    // Per-item recoverable error
    state.failed++;
    state.processed++;
    state.failedItems.push({
      id: tweetId,
      code: res?.code || 'UNKNOWN_ERROR',
      error: res?.error || 'Request failed'
    });
    consecutiveFailures++;
    emit();

    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES && i < cleanIds.length - 1) {
      state.phase = 'error';
      state.stopReason = 'CONSECUTIVE_ERRORS';
      state.stopError = res?.error || 'Too many consecutive errors';
      break;
    }
  }

  state.currentId = null;
  state.waitSeconds = 0;
  if (state.phase === 'running' || state.phase === 'rate_limited') {
    state.phase = sleeper.isCancelled() ? 'cancelled' : 'done';
    if (state.phase === 'cancelled' && !state.stopReason) {
      state.stopReason = 'CANCELLED';
    }
  }
  emit();
  return state;
}
