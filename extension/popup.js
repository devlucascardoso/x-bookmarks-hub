import { SUPPORTED_LANGS, createTranslator, detectDefaultLang } from './core/i18n.js';
import { BookmarksDB } from './core/storage.js';

let currentLang = detectDefaultLang();
let currentTheme = 'light';
let tr = createTranslator(currentLang);

const $ = (id) => document.getElementById(id);

function syncTheme(theme, persist = false) {
  currentTheme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = currentTheme;
  if (persist) {
    try { localStorage.setItem('xbh_theme', currentTheme); } catch {}
  }
}

try {
  syncTheme(localStorage.getItem('xbh_theme') === 'dark' ? 'dark' : 'light', false);
} catch {
  syncTheme('light', false);
}

function formatRelativeTime(iso, lang) {
  if (!iso) return null;
  try {
    const dt = new Date(iso);
    return dt.toLocaleString(lang === 'pt-BR' ? 'pt-BR' : 'en-US', {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return iso;
  }
}

function applyLabels(summary) {
  tr = createTranslator(currentLang);
  document.documentElement.lang = currentLang;
  document.title = tr.t('appTitle');
  $('p-title').textContent = tr.t('appShort');
  $('p-brand-sub').textContent = tr.t('brandSub');
  $('p-total-label').textContent = tr.t('popupTotalLabel');
  $('p-unread-label').textContent = tr.t('popupUnreadLabel');
  $('p-read-label').textContent = tr.t('popupReadLabel');
  $('p-open-hub-lbl').textContent = tr.t('popupOpenHub');
  $('p-open-x-lbl').textContent = tr.t('popupOpenX');
  $('p-import-lbl').textContent = tr.t('popupImport');
  $('p-export-lbl').textContent = tr.t('popupExport');
  $('p-privacy').textContent = tr.t('popupPrivacy');
  $('p-lang-btn').textContent = currentLang === 'pt-BR' ? 'PT' : 'EN';
  $('p-theme-btn')?.setAttribute('title', tr.t('themeToggleTitle'));
  $('p-theme-btn')?.setAttribute('aria-label', tr.t('themeToggleTitle'));

  const needsReloadHint = Boolean(summary && !summary.total && !summary.hookReadyAt);
  const dot = document.querySelector('.status-dot');
  if (dot) dot.classList.toggle('is-idle', needsReloadHint);
  $('p-status').textContent = needsReloadHint
    ? tr.t('popupStatusReload')
    : tr.t('popupStatusActive');

  if (summary) {
    $('p-total-val').textContent = Number(summary.total || 0).toLocaleString(currentLang);
    $('p-unread-val').textContent = Number(summary.unreadCount || 0).toLocaleString(currentLang);
    $('p-read-val').textContent = Number(summary.readCount || 0).toLocaleString(currentLang);
    const formatted = formatRelativeTime(summary.lastCapturedAt, currentLang);
    $('p-last-sync').textContent = formatted
      ? tr.t('popupLastSync', { time: formatted })
      : (needsReloadHint ? tr.t('popupReloadHint') : tr.t('popupNeverSync'));
  }
}

let cachedSummary = { total: 0, unreadCount: 0, readCount: 0, lastCapturedAt: null, hookReadyAt: null };

async function loadSummary() {
  try {
    cachedSummary = await BookmarksDB.getSummary();
  } catch {
    cachedSummary = { total: 0, unreadCount: 0, readCount: 0, lastCapturedAt: null, hookReadyAt: null };
  }
  applyLabels(cachedSummary);
}

$('p-theme-btn')?.addEventListener('click', () => {
  syncTheme(currentTheme === 'dark' ? 'light' : 'dark', true);
});

$('p-lang-btn').addEventListener('click', () => {
  currentLang = currentLang === 'pt-BR' ? 'en' : 'pt-BR';
  try { localStorage.setItem('xbh_lang', currentLang); } catch {}
  applyLabels(cachedSummary);
});

$('p-open-hub').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'OPEN_HUB' }, () => {
    void chrome.runtime.lastError;
    window.close();
  });
});

$('p-import').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'OPEN_HUB', hash: 'import' }, () => {
    void chrome.runtime.lastError;
    window.close();
  });
});

$('p-open-x').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://x.com/i/bookmarks' });
  window.close();
});

$('p-export').addEventListener('click', async () => {
  const bundle = await BookmarksDB.exportBundle({ bookmarksOnly: false });
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `x-bookmarks-hub-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'DB_UPDATED') {
      void loadSummary();
    }
  });
}

window.addEventListener('storage', (e) => {
  if (e.key === 'xbh_theme' && (e.newValue === 'light' || e.newValue === 'dark')) {
    syncTheme(e.newValue, false);
  } else if (e.key === 'xbh_lang' && SUPPORTED_LANGS.includes(e.newValue) && currentLang !== e.newValue) {
    currentLang = e.newValue;
    applyLabels(cachedSummary);
  }
});

void loadSummary();
