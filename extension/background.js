/**
 * extension/background.js
 * MV3 ES Module Service Worker.
 * Owns canonical extension-origin IndexedDB writes from passive X captures,
 * coordinates on-demand X bookmark removal via open x.com tabs (permissions: []),
 * and keeps the extension badge in sync.
 */

import { extractTweetsFromGraphQL } from './core/parser.js';
import { applyClassification } from './core/categorizer.js';
import { BookmarksDB } from './core/storage.js';
import { createCancellableSleeper, runDeleteQueue, sanitizeTweetIds } from './x-delete-queue.js';

function formatBadgeCount(n) {
  if (!n || n <= 0) return '';
  if (n < 1000) return String(n);
  if (n < 10000) return `${(n / 1000).toFixed(1)}k`;
  return `${Math.floor(n / 1000)}k`;
}

async function updateBadge(explicitCount) {
  try {
    const total = typeof explicitCount === 'number'
      ? explicitCount
      : await BookmarksDB.countBookmarks();
    await chrome.action.setBadgeText({ text: formatBadgeCount(total) });
    await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
    if (chrome.action.setBadgeTextColor) {
      await chrome.action.setBadgeTextColor({ color: '#ffffff' });
    }
  } catch {
    // Ignore badge API issues on unsupported Chromium forks
  }
}

const ALLOWED_HUB_HASHES = new Set(['', 'import']);
const ALLOWED_X_ORIGINS = new Set(['https://x.com', 'https://twitter.com', 'https://mobile.x.com', 'https://mobile.twitter.com']);
const MAX_TRACKED_X_TABS = 12;

let cachedXTabIds = null;
let activeDeleteJob = null;

function parseOrigin(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return '';
  try {
    return new URL(urlStr).origin;
  } catch {
    return '';
  }
}

function isExtensionPageSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  const extBase = chrome.runtime.getURL('');
  return typeof sender.url === 'string' && sender.url.startsWith(extBase);
}

async function loadTrackedXTabIds() {
  if (Array.isArray(cachedXTabIds)) return cachedXTabIds;
  try {
    const saved = await BookmarksDB.getMeta('x_tab_ids', []);
    cachedXTabIds = Array.isArray(saved)
      ? saved.filter((id) => typeof id === 'number' && Number.isInteger(id))
      : [];
  } catch {
    cachedXTabIds = [];
  }
  return cachedXTabIds;
}

async function saveTrackedXTabIds(list) {
  const dedup = [];
  const seen = new Set();
  for (const id of list) {
    if (typeof id === 'number' && Number.isInteger(id) && !seen.has(id)) {
      seen.add(id);
      dedup.push(id);
      if (dedup.length >= MAX_TRACKED_X_TABS) break;
    }
  }
  cachedXTabIds = dedup;
  try {
    await BookmarksDB.setMeta('x_tab_ids', dedup);
  } catch {
    // Non-fatal
  }
  return dedup;
}

async function registerXTabId(tabId) {
  if (typeof tabId !== 'number' || !Number.isInteger(tabId)) return;
  const current = await loadTrackedXTabIds();
  await saveTrackedXTabIds([tabId, ...current.filter((id) => id !== tabId)]);
}

async function unregisterXTabId(tabId) {
  if (typeof tabId !== 'number') return;
  const current = await loadTrackedXTabIds();
  if (!current.includes(tabId)) return;
  await saveTrackedXTabIds(current.filter((id) => id !== tabId));
}

function sendTabMessageSafe(tabId, message) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, unreachable: true, code: 'TAB_UNREACHABLE', error: chrome.runtime.lastError.message });
          return;
        }
        resolve(response || { ok: false, code: 'EMPTY_RESPONSE', error: 'No response from tab.' });
      });
    } catch (err) {
      resolve({ ok: false, unreachable: true, code: 'TAB_UNREACHABLE', error: String(err?.message || err) });
    }
  });
}

async function findAliveXTab() {
  const tracked = await loadTrackedXTabIds();
  const aliveIds = [];
  let signedInTab = null;
  let unsignedTab = null;

  for (const tabId of tracked) {
    const res = await sendTabMessageSafe(tabId, { type: 'PING_X_TAB' });
    if (res && res.ok && res.alive) {
      aliveIds.push(tabId);
      const info = { tabId, signedIn: Boolean(res.signedIn), origin: res.origin || 'https://x.com' };
      if (info.signedIn && !signedInTab) signedInTab = info;
      else if (!unsignedTab) unsignedTab = info;
    } else if (!res?.unreachable) {
      // Keep tab if reachable by content-bridge but hook timed out, only drop unreachable tabs
      aliveIds.push(tabId);
    }
  }

  if (aliveIds.length !== tracked.length) {
    await saveTrackedXTabIds(aliveIds);
  }
  return signedInTab || unsignedTab || null;
}

async function openXTabAndWait({ active = false } = {}) {
  const tab = await chrome.tabs.create({ url: 'https://x.com/i/bookmarks', active: Boolean(active) });
  if (!tab || typeof tab.id !== 'number') {
    return { ok: false, connected: false, signedIn: false, error: 'Could not open x.com tab.' };
  }
  await registerXTabId(tab.id);

  // Poll PING_X_TAB until main-hook boots (up to ~14s)
  const deadline = Date.now() + 14_000;
  let lastRes = null;
  let firstUnsignedAt = null;
  while (Date.now() < deadline) {
    const res = await sendTabMessageSafe(tab.id, { type: 'PING_X_TAB' });
    if (res && res.ok && res.alive) {
      lastRes = res;
      if (res.signedIn) {
        return { ok: true, connected: true, signedIn: true, tabId: tab.id, origin: res.origin || 'https://x.com' };
      }
      // Give X ~2.5s in case cookies/redirect are settling before reporting signed-out
      if (!firstUnsignedAt) firstUnsignedAt = Date.now();
      else if (Date.now() - firstUnsignedAt >= 2500) break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  if (lastRes && lastRes.ok && lastRes.alive) {
    if (!lastRes.signedIn && !active) {
      try {
        await chrome.tabs.update(tab.id, { active: true });
      } catch {
        // Ignore
      }
    }
    return {
      ok: true,
      connected: true,
      signedIn: Boolean(lastRes.signedIn),
      tabId: tab.id,
      origin: lastRes.origin || 'https://x.com'
    };
  }

  return { ok: true, connected: false, signedIn: false, tabId: tab.id };
}

async function openHubTab(hash = '') {
  const cleanHash = ALLOWED_HUB_HASHES.has(String(hash).replace(/^#/, ''))
    ? String(hash).replace(/^#/, '')
    : '';
  const baseUrl = chrome.runtime.getURL('hub.html');
  const targetUrl = cleanHash ? `${baseUrl}#${cleanHash}` : baseUrl;

  try {
    const existing = await chrome.tabs.query({ url: `${baseUrl}*` });
    if (existing && existing.length > 0) {
      const tab = existing[0];
      await chrome.tabs.update(tab.id, { active: true, url: cleanHash ? targetUrl : undefined });
      if (typeof tab.windowId === 'number') {
        await chrome.windows.update(tab.windowId, { focused: true });
      }
      return;
    }
  } catch {
    // Fallback to creating a new tab
  }

  await chrome.tabs.create({ url: targetUrl });
}

function broadcastExtensionMessage(payload) {
  try {
    chrome.runtime.sendMessage(payload, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    // No listeners open
  }
}

function broadcastDbUpdated(payload) {
  broadcastExtensionMessage({ type: 'DB_UPDATED', ...payload });
}

function getPublicJobState() {
  if (!activeDeleteJob) return null;
  return {
    jobId: activeDeleteJob.jobId,
    mode: activeDeleteJob.mode,
    ...activeDeleteJob.snapshot
  };
}

async function startBatchDeleteJob(ids, keepLocal) {
  if (activeDeleteJob && (activeDeleteJob.snapshot.phase === 'running' || activeDeleteJob.snapshot.phase === 'rate_limited')) {
    return { ok: false, code: 'JOB_IN_PROGRESS', job: getPublicJobState() };
  }

  const cleanIds = sanitizeTweetIds(ids);
  if (cleanIds.length === 0) {
    return { ok: false, code: 'EMPTY_IDS', error: 'No valid tweet IDs provided.' };
  }

  const xTab = await findAliveXTab();
  if (!xTab) {
    return { ok: false, code: 'NO_X_TAB', error: 'No active x.com tab detected.' };
  }
  if (!xTab.signedIn) {
    return { ok: false, code: 'NOT_SIGNED_IN', error: 'Sign in on x.com first.' };
  }

  const jobId = `del-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const sleeper = createCancellableSleeper();
  let currentTabId = xTab.tabId;

  activeDeleteJob = {
    jobId,
    mode: cleanIds.length === 1 ? 'single' : 'bulk',
    sleeper,
    snapshot: {
      phase: 'running',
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
    }
  };

  // Run asynchronously after responding so UI receives jobId immediately
  void (async () => {
    try {
      const finalState = await runDeleteQueue({
        ids: cleanIds,
        keepLocal: Boolean(keepLocal),
        sleeper,
        deleteOne: async (tweetId) => {
          let res = await sendTabMessageSafe(currentTabId, { type: 'DELETE_BOOKMARK_ON_X', tweetId });
          if (res?.unreachable) {
            await unregisterXTabId(currentTabId);
            const fallbackTab = await findAliveXTab();
            if (!fallbackTab) {
              return { ok: false, code: 'NO_X_TAB', error: 'The x.com tab was closed during removal.' };
            }
            if (!fallbackTab.signedIn) {
              return { ok: false, code: 'NO_SESSION', error: 'Not signed in on x.com.' };
            }
            currentTabId = fallbackTab.tabId;
            res = await sendTabMessageSafe(currentTabId, { type: 'DELETE_BOOKMARK_ON_X', tweetId });
          }
          return res;
        },
        onItemConfirmed: async (tweetId) => {
          if (keepLocal) {
            await BookmarksDB.patchState(tweetId, {
              removed_from_x: true,
              removed_from_x_at: new Date().toISOString()
            });
          } else {
            await BookmarksDB.deleteBookmarks([tweetId]);
          }
        },
        onProgress: (snap) => {
          if (activeDeleteJob && activeDeleteJob.jobId === jobId) {
            activeDeleteJob.snapshot = snap;
          }
          broadcastExtensionMessage({
            type: 'X_DELETE_PROGRESS',
            jobId,
            mode: cleanIds.length === 1 ? 'single' : 'bulk',
            ...snap
          });
        }
      });

      const total = await BookmarksDB.countBookmarks();
      await updateBadge(total);
      if (finalState.succeeded > 0) {
        broadcastDbUpdated({
          added: 0,
          updated: finalState.succeeded,
          removed: keepLocal ? 0 : finalState.succeeded,
          total,
          source: 'x-delete'
        });
      }
    } catch (err) {
      if (activeDeleteJob && activeDeleteJob.jobId === jobId) {
        activeDeleteJob.snapshot = {
          ...activeDeleteJob.snapshot,
          phase: 'error',
          stopReason: 'UNEXPECTED_ERROR',
          stopError: String(err?.message || err)
        };
        broadcastExtensionMessage({
          type: 'X_DELETE_PROGRESS',
          jobId,
          mode: cleanIds.length === 1 ? 'single' : 'bulk',
          ...activeDeleteJob.snapshot
        });
      }
    }
  })();

  return { ok: true, jobId, total: cleanIds.length, keepLocal: Boolean(keepLocal) };
}

async function handleDeleteAllOnX({ keepLocal = true, confirmToken = '' } = {}) {
  if (confirmToken !== 'CONFIRM_CLEAR_ALL_X') {
    return { ok: false, code: 'CONFIRM_REQUIRED', error: 'Confirmation required.' };
  }
  if (activeDeleteJob && (activeDeleteJob.snapshot.phase === 'running' || activeDeleteJob.snapshot.phase === 'rate_limited')) {
    return { ok: false, code: 'JOB_IN_PROGRESS', error: 'Another X removal task is currently running.' };
  }

  const xTab = await findAliveXTab();
  if (!xTab) {
    return { ok: false, code: 'NO_X_TAB', error: 'No active x.com tab detected.' };
  }
  if (!xTab.signedIn) {
    return { ok: false, code: 'NOT_SIGNED_IN', error: 'Sign in on x.com first.' };
  }

  const res = await sendTabMessageSafe(xTab.tabId, { type: 'DELETE_ALL_BOOKMARKS_ON_X' });
  if (!res || !res.ok) {
    return {
      ok: false,
      status: res?.status || 0,
      code: res?.code || 'DELETE_ALL_FAILED',
      error: res?.error || 'Failed to clear bookmarks on X.'
    };
  }

  const allBookmarks = await BookmarksDB.getAllBookmarks();
  const allIds = allBookmarks.map((b) => b.id);
  const nowIso = new Date().toISOString();

  if (allIds.length > 0) {
    if (keepLocal) {
      await BookmarksDB.bulkPatchState(allIds, {
        removed_from_x: true,
        removed_from_x_at: nowIso
      });
    } else {
      await BookmarksDB.deleteBookmarks(allIds);
    }
  }

  const total = await BookmarksDB.countBookmarks();
  await updateBadge(total);
  broadcastDbUpdated({
    added: 0,
    updated: allIds.length,
    removed: keepLocal ? 0 : allIds.length,
    total,
    source: 'x-delete-all'
  });

  return { ok: true, localAffected: allIds.length, keepLocal: Boolean(keepLocal), total };
}

async function handleCapturePayload(bodyText) {
  if (typeof bodyText !== 'string' || !bodyText.trim().startsWith('{')) {
    return { ok: false, added: 0, total: 0 };
  }

  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { ok: false, added: 0, total: 0 };
  }

  const extracted = extractTweetsFromGraphQL(parsed);
  if (extracted.length === 0) {
    return { ok: true, added: 0, updated: 0, total: await BookmarksDB.countBookmarks() };
  }

  const categories = await BookmarksDB.getCategories();
  const classified = extracted.map((t) => applyClassification(t, categories));
  const res = await BookmarksDB.upsertBookmarks(classified);

  await updateBadge(res.total);
  if (res.added > 0 || res.updated > 0) {
    broadcastDbUpdated(res);
  }
  return { ok: true, ...res };
}

chrome.runtime.onInstalled.addListener(() => {
  void BookmarksDB.setMeta('hook_status', null).catch(() => {});
  void updateBadge();
});

chrome.runtime.onStartup.addListener(() => {
  void updateBadge();
});

if (chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    void unregisterXTabId(tabId);
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (!sender || sender.id !== chrome.runtime.id) return false;

  if (msg.type === 'HOOK_READY') {
    const origin = parseOrigin(sender.origin || sender.url || sender.tab?.url || '');
    if (!ALLOWED_X_ORIGINS.has(origin)) {
      sendResponse({ ok: false, error: 'Invalid sender origin' });
      return false;
    }
    const tasks = [BookmarksDB.setMeta('hook_status', { lastReadyAt: new Date().toISOString() })];
    if (typeof sender.tab?.id === 'number') {
      tasks.push(registerXTabId(sender.tab.id));
    }
    Promise.all(tasks)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'CAPTURE_PAYLOAD') {
    // Only accept captures from x.com / twitter.com content scripts
    const origin = parseOrigin(sender.origin || sender.url || sender.tab?.url || '');
    if (!ALLOWED_X_ORIGINS.has(origin)) {
      sendResponse({ ok: false, error: 'Invalid sender origin' });
      return false;
    }
    if (typeof sender.tab?.id === 'number') {
      void registerXTabId(sender.tab.id);
    }
    handleCapturePayload(msg.body)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  // Internal Hub / Popup messages must originate from extension pages only
  if (!isExtensionPageSender(sender)) {
    sendResponse({ ok: false, error: 'Unauthorized sender' });
    return false;
  }

  if (msg.type === 'GET_SUMMARY') {
    BookmarksDB.getSummary()
      .then((summary) => sendResponse({ ok: true, summary }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  if (msg.type === 'OPEN_HUB') {
    openHubTab(msg.hash || '')
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  if (msg.type === 'REFRESH_BADGE') {
    updateBadge(typeof msg.total === 'number' ? msg.total : undefined)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'CHECK_X_CONNECTION') {
    findAliveXTab()
      .then((tab) =>
        sendResponse({
          ok: true,
          connected: Boolean(tab),
          signedIn: Boolean(tab?.signedIn),
          origin: tab?.origin || null
        })
      )
      .catch((err) => sendResponse({ ok: false, connected: false, signedIn: false, error: String(err?.message || err) }));
    return true;
  }

  if (msg.type === 'OPEN_X_TAB') {
    openXTabAndWait({ active: Boolean(msg.active) })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, connected: false, signedIn: false, error: String(err?.message || err) }));
    return true;
  }

  if (msg.type === 'GET_X_DELETE_STATUS') {
    sendResponse({ ok: true, job: getPublicJobState() });
    return false;
  }

  if (msg.type === 'START_X_DELETE_IDS') {
    startBatchDeleteJob(msg.ids, msg.keepLocal !== false)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  if (msg.type === 'CANCEL_X_DELETE') {
    if (activeDeleteJob && activeDeleteJob.sleeper) {
      activeDeleteJob.sleeper.cancel();
      sendResponse({ ok: true, cancelled: true });
    } else {
      sendResponse({ ok: true, cancelled: false });
    }
    return false;
  }

  if (msg.type === 'START_X_DELETE_ALL') {
    handleDeleteAllOnX({
      keepLocal: msg.keepLocal !== false,
      confirmToken: String(msg.confirmToken || '')
    })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  return false;
});
