/**
 * extension/background.js
 * MV3 ES Module Service Worker.
 * Owns the canonical extension-origin IndexedDB writes from passive X captures and keeps badge in sync.
 */

import { extractTweetsFromGraphQL } from './core/parser.js';
import { applyClassification } from './core/categorizer.js';
import { BookmarksDB } from './core/storage.js';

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

function broadcastDbUpdated(payload) {
  try {
    chrome.runtime.sendMessage({ type: 'DB_UPDATED', ...payload }, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    // No listeners open
  }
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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (!sender || sender.id !== chrome.runtime.id) return false;

  if (msg.type === 'HOOK_READY') {
    const origin = parseOrigin(sender.origin || sender.url || sender.tab?.url || '');
    if (!ALLOWED_X_ORIGINS.has(origin)) {
      sendResponse({ ok: false, error: 'Invalid sender origin' });
      return false;
    }
    BookmarksDB.setMeta('hook_status', { lastReadyAt: new Date().toISOString() })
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

  return false;
});
