/**
 * ui/app.js
 * Main Bookmarks Hub controller — runs identically in MV3 Extension (hub.html) and Static Web Demo (index.html).
 * Zero dependencies, strict CSP compliant (no inline scripts/handlers), 100% local IndexedDB persistence.
 */

import {
  UNCATEGORIZED_ID,
  applyClassification,
  getCategoryDisplayName
} from '../core/categorizer.js';
import { SUPPORTED_LANGS, createTranslator, detectDefaultLang } from '../core/i18n.js';
import { normalizeImportedJson } from '../core/parser.js';
import { BookmarksDB } from '../core/storage.js';
import {
  esc,
  formatDateShort,
  formatNumber,
  getInitials,
  highlightText,
  normalizeText,
  safeAvatarSrc,
  safeColor,
  safeHttpUrl
} from './helpers.js';
import { createModalControllers } from './modals.js';

const PAGE_SIZE = 40;
const HUB_MODE = document.documentElement.dataset.hubMode || 'web';

const state = {
  lang: detectDefaultLang(),
  tr: createTranslator(detectDefaultLang()),
  theme: 'light',
  dataSource: HUB_MODE === 'extension' ? 'user' : 'demo',
  demoBannerDismissed: false,

  bookmarks: [],
  stateMap: {},
  categories: [],
  filtered: [],
  renderedCount: PAGE_SIZE,

  filters: {
    status: 'all',
    category: null,
    tags: new Set(),
    customTags: new Set(),
    author: '',
    flags: new Set(),
    lang: 'all',
    year: 'all',
    query: '',
    sort: 'saved_desc'
  },
  randomSeed: Math.random(),
  viewMode: 'cards',
  bulkMode: false,
  selectedIds: new Set(),
  readerId: null,
  focusedIndex: -1
};

let searchIndex = new Map();
let searchDebounceTimer = null;
let noteSaveTimer = null;

const $ = (id) => document.getElementById(id);

const els = {
  sidebar: $('sidebar'),
  sidebarBackdrop: $('sidebar-backdrop'),
  syncStatus: $('sync-status'),
  syncLabel: $('sync-label'),
  progressNumbers: $('progress-numbers'),
  progressBar: $('progress-bar'),
  statusNav: $('status-nav'),
  categoryNav: $('category-nav'),
  clearCategoryBtn: $('clear-category-btn'),
  tagsCloud: $('tags-cloud'),
  clearTagsBtn: $('clear-tags-btn'),
  customTagsSection: $('custom-tags-section'),
  customTagsCloud: $('custom-tags-cloud'),
  authorInput: $('author-input'),
  authorsDatalist: $('authors-datalist'),
  topAuthorsList: $('top-authors-list'),
  clearAuthorBtn: $('clear-author-btn'),
  sidebarMoreBtn: $('sidebar-more-btn'),
  sidebarMoreMenu: $('sidebar-more-menu'),
  langBtnLabel: $('lang-btn-label'),

  demoBanner: $('demo-banner'),
  demoBannerText: $('demo-banner-text'),

  searchInput: $('search-input'),
  searchClearBtn: $('search-clear-btn'),
  sortSelect: $('sort-select'),
  shuffleBtn: $('shuffle-btn'),
  viewCardsBtn: $('view-cards-btn'),
  viewCompactBtn: $('view-compact-btn'),
  bulkToggleBtn: $('bulk-toggle-btn'),
  quickFlags: $('quick-flags'),
  moreFiltersBtn: $('more-filters-btn'),
  moreFiltersBadge: $('more-filters-badge'),
  moreFiltersPopover: $('more-filters-popover'),
  extraFlags: $('extra-flags'),
  langSelect: $('lang-select'),
  yearSelect: $('year-select'),
  resultsCount: $('results-count'),
  activeChips: $('active-chips'),
  resetAllBtn: $('reset-all-btn'),

  loadingState: $('loading-state'),
  feedList: $('feed-list'),
  emptyState: $('empty-state'),
  emptyTitle: $('empty-title'),
  emptyDesc: $('empty-desc'),
  emptyActions: $('empty-actions'),
  loadMoreSentinel: $('load-more-sentinel'),
  loadMoreBtn: $('load-more-btn'),

  bulkBar: $('bulk-bar'),
  bulkCount: $('bulk-count'),
  bulkCategorySelect: $('bulk-category-select'),
  bulkRemoveXBtn: $('bulk-remove-x-btn'),
  bulkClearAllXBtn: $('bulk-clear-all-x-btn'),

  readerBackdrop: $('reader-backdrop'),
  readerDrawer: $('reader-drawer'),
  readerPos: $('reader-position'),
  readerReadBtn: $('reader-read-btn'),
  readerFavBtn: $('reader-fav-btn'),
  readerArchiveBtn: $('reader-archive-btn'),
  readerMoreBtn: $('reader-more-btn'),
  readerMoreMenu: $('reader-more-menu'),
  readerCopyLinkBtn: $('reader-copy-link-btn'),
  readerUnbookmarkBtn: $('reader-unbookmark-btn'),
  readerUnbookmarkLabel: $('reader-unbookmark-label'),
  readerXLink: $('reader-x-link'),
  readerBody: $('reader-body'),

  lightbox: $('lightbox'),
  lightboxImg: $('lightbox-img'),
  lightboxOpen: $('lightbox-open'),
  toastContainer: $('toast-container')
};

// Uniform 1.5px editorial inline SVG icons (zero emojis)
const SVG_HEART = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';
const SVG_BOOKMARK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>';
const SVG_EYE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
const SVG_NOTE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>';
const SVG_IMAGE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>';
const SVG_PLAY = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';

function closeAllPopovers(exceptMenu = null) {
  const pairs = [
    [els.sidebarMoreBtn, els.sidebarMoreMenu],
    [els.moreFiltersBtn, els.moreFiltersPopover],
    [els.readerMoreBtn, els.readerMoreMenu]
  ];
  let closedAny = false;
  for (const [btn, menu] of pairs) {
    if (!menu || menu === exceptMenu) continue;
    if (!menu.classList.contains('hidden')) {
      menu.classList.add('hidden');
      if (btn) btn.setAttribute('aria-expanded', 'false');
      closedAny = true;
    }
  }
  return closedAny;
}

function togglePopover(btn, menu) {
  if (!btn || !menu) return;
  const willOpen = menu.classList.contains('hidden');
  closeAllPopovers(willOpen ? menu : null);
  menu.classList.toggle('hidden', !willOpen);
  btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  if (willOpen && menu === els.moreFiltersPopover) {
    menu.classList.remove('popover-align-right');
    const rect = menu.getBoundingClientRect();
    if (rect.right > window.innerWidth - 12) {
      menu.classList.add('popover-align-right');
    }
  }
}

function updateMoreFiltersBadge() {
  if (!els.moreFiltersBtn || !els.moreFiltersBadge) return;
  let count = 0;
  if (state.filters.flags.has('is_long')) count++;
  if (state.filters.flags.has('has_youtube')) count++;
  if (state.filters.lang !== 'all') count++;
  if (state.filters.year !== 'all') count++;
  els.moreFiltersBadge.textContent = String(count);
  els.moreFiltersBadge.classList.toggle('hidden', count === 0);
  els.moreFiltersBtn.classList.toggle('active', count > 0);
}

function syncFlagPillsActive() {
  document.querySelectorAll('.flag-pill[data-flag]').forEach((btn) => {
    btn.classList.toggle('active', state.filters.flags.has(btn.dataset.flag));
  });
}

function updateFeedFocus() {
  const items = els.feedList.querySelectorAll('[data-id]');
  items.forEach((el, idx) => {
    el.classList.toggle('is-kbd-focus', idx === state.focusedIndex);
  });
  if (state.focusedIndex >= 0 && items[state.focusedIndex]) {
    items[state.focusedIndex].scrollIntoView({ block: 'nearest' });
  }
}

function showToast(message, kind = 'ok') {
  const div = document.createElement('div');
  div.className = `toast ${kind === 'error' ? 'is-error' : 'is-ok'}`;
  div.textContent = message;
  els.toastContainer.appendChild(div);
  setTimeout(() => div.remove(), 3400);
}

function setSyncPill(mode = 'synced') {
  els.syncStatus.classList.remove('is-synced', 'is-saving', 'is-error');
  if (mode === 'saving') {
    els.syncStatus.classList.add('is-saving');
    els.syncLabel.textContent = state.tr.t('syncSaving');
    return;
  }
  if (mode === 'error') {
    els.syncStatus.classList.add('is-error');
    els.syncLabel.textContent = state.tr.t('syncError');
    return;
  }
  els.syncStatus.classList.add('is-synced');
  if (HUB_MODE === 'extension') {
    els.syncLabel.textContent = state.tr.t('syncExtensionActive');
  } else if (state.dataSource === 'demo') {
    els.syncLabel.textContent = state.tr.t('syncDemoMode');
  } else {
    els.syncLabel.textContent = state.tr.t('syncLocalIndexedDB');
  }
}

function notifyExtensionBadge(total) {
  if (HUB_MODE !== 'extension') return;
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'REFRESH_BADGE', total }, () => {
        void chrome.runtime.lastError;
      });
    }
  } catch {}
}

function getEffectiveCategoryId(bookmark) {
  const st = state.stateMap[bookmark.id];
  if (st?.category && state.categories.some((c) => c.id === st.category)) {
    return st.category;
  }
  if (bookmark.auto_category && state.categories.some((c) => c.id === bookmark.auto_category)) {
    return bookmark.auto_category;
  }
  return UNCATEGORIZED_ID;
}

function getCategoryById(id) {
  return state.categories.find((c) => c.id === id) || state.categories.find((c) => c.id === UNCATEGORIZED_ID);
}

function rebuildSearchIndex() {
  searchIndex = new Map();
  for (const b of state.bookmarks) {
    const st = state.stateMap[b.id] || {};
    const parts = [
      b.text || '',
      b.author?.handle || '',
      b.author?.name || '',
      b.article?.title || '',
      b.article?.preview_text || '',
      b.quoted_tweet?.text || '',
      b.quoted_tweet?.author?.handle || '',
      ...(b.links || []).map((l) => `${l.url} ${l.display}`),
      ...(b.auto_tags || []),
      ...(st.tags || []),
      st.note || ''
    ];
    searchIndex.set(b.id, normalizeText(parts.join(' ')));
  }
}

function updateSearchEntry(id) {
  const b = state.bookmarks.find((x) => x.id === id);
  if (!b) return;
  const st = state.stateMap[id] || {};
  const parts = [
    b.text || '',
    b.author?.handle || '',
    b.author?.name || '',
    b.article?.title || '',
    b.article?.preview_text || '',
    b.quoted_tweet?.text || '',
    b.quoted_tweet?.author?.handle || '',
    ...(b.links || []).map((l) => `${l.url} ${l.display}`),
    ...(b.auto_tags || []),
    ...(st.tags || []),
    st.note || ''
  ];
  searchIndex.set(id, normalizeText(parts.join(' ')));
}

function applyStaticI18n() {
  state.tr = createTranslator(state.lang);
  document.documentElement.lang = state.lang;
  document.title = state.tr.t('appTitle');
  els.langBtnLabel.textContent = state.lang === 'pt-BR' ? 'PT' : 'EN';

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    el.textContent = state.tr.t(key);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    el.setAttribute('placeholder', state.tr.t(key));
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    el.setAttribute('title', state.tr.t(key));
  });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    const key = el.getAttribute('data-i18n-aria');
    el.setAttribute('aria-label', state.tr.t(key));
  });

  setSyncPill('synced');
  updateDemoBanner();
}

function updateDemoBanner() {
  if (HUB_MODE === 'web' && state.dataSource === 'demo' && !state.demoBannerDismissed && state.bookmarks.length > 0) {
    els.demoBannerText.textContent = state.tr.t('demoBannerText', { count: state.bookmarks.length });
    els.demoBanner.classList.remove('hidden');
  } else {
    els.demoBanner.classList.add('hidden');
  }
}

function applyTheme(theme, persist = true) {
  state.theme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = state.theme;
  if (persist) {
    try { localStorage.setItem('xbh_theme', state.theme); } catch {}
  }
}

// =========================================================
// FILTERING & SORTING
// =========================================================
function getQueryTerms() {
  const q = normalizeText(state.filters.query).trim();
  if (!q) return [];
  return q.split(/\s+/).filter(Boolean);
}

function computeFiltered() {
  const f = state.filters;
  const terms = getQueryTerms();
  const authorNeedle = normalizeText(f.author.replace(/^@/, '').trim());

  const out = [];
  for (const b of state.bookmarks) {
    const st = state.stateMap[b.id] || {};
    const isRead = Boolean(st.read);
    const isFav = Boolean(st.favorite);
    const isArchived = Boolean(st.archived);
    const hasNote = Boolean(st.note && st.note.trim());

    // Triage status
    if (f.status === 'all' && isArchived) continue;
    if (f.status === 'unread' && (isRead || isArchived)) continue;
    if (f.status === 'read' && (!isRead || isArchived)) continue;
    if (f.status === 'favorites' && !isFav) continue;
    if (f.status === 'notes' && !hasNote) continue;
    if (f.status === 'archived' && !isArchived) continue;
    if (f.status === 'removed_from_x' && !st.removed_from_x) continue;

    // Category
    if (f.category && getEffectiveCategoryId(b) !== f.category) continue;

    // Auto tags
    if (f.tags.size > 0) {
      const bTags = new Set(b.auto_tags || []);
      let ok = true;
      for (const tg of f.tags) {
        if (!bTags.has(tg)) { ok = false; break; }
      }
      if (!ok) continue;
    }

    // Custom tags
    if (f.customTags.size > 0) {
      const cTags = new Set(st.tags || []);
      let ok = true;
      for (const tg of f.customTags) {
        if (!cTags.has(tg)) { ok = false; break; }
      }
      if (!ok) continue;
    }

    // Author
    if (authorNeedle) {
      const h = normalizeText(b.author?.handle || '');
      const n = normalizeText(b.author?.name || '');
      if (!h.includes(authorNeedle) && !n.includes(authorNeedle)) continue;
    }

    // Flags
    if (f.flags.size > 0) {
      let ok = true;
      for (const fl of f.flags) {
        if (!b.flags?.[fl]) { ok = false; break; }
      }
      if (!ok) continue;
    }

    // Language & Year
    if (f.lang !== 'all' && (b.lang || 'und') !== f.lang) continue;
    if (f.year !== 'all' && String(b.created_at || '').slice(0, 4) !== f.year) continue;

    // Multi-term search
    if (terms.length > 0) {
      const hay = searchIndex.get(b.id) || '';
      let ok = true;
      for (const t of terms) {
        if (!hay.includes(t)) { ok = false; break; }
      }
      if (!ok) continue;
    }

    out.push(b);
  }

  // Sort
  const s = f.sort;
  if (s === 'saved_desc') out.sort((a, b) => (a.saved_order || 0) - (b.saved_order || 0));
  else if (s === 'saved_asc') out.sort((a, b) => (b.saved_order || 0) - (a.saved_order || 0));
  else if (s === 'date_desc') out.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  else if (s === 'date_asc') out.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  else if (s === 'likes_desc') out.sort((a, b) => (b.metrics?.likes || 0) - (a.metrics?.likes || 0));
  else if (s === 'bookmarks_desc') out.sort((a, b) => (b.metrics?.bookmarks || 0) - (a.metrics?.bookmarks || 0));
  else if (s === 'views_desc') out.sort((a, b) => (b.metrics?.views || 0) - (a.metrics?.views || 0));
  else if (s === 'random') {
    const hash = (id) => {
      let h = Math.floor(state.randomSeed * 1e9);
      for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 2654435761);
      return h >>> 0;
    };
    out.sort((a, b) => hash(a.id) - hash(b.id));
  }

  state.filtered = out;
}

// =========================================================
// SIDEBAR & TOOLBAR RENDERING
// =========================================================
function renderSidebar() {
  const tr = state.tr;
  let totalActive = 0, unread = 0, read = 0, favs = 0, notes = 0, archived = 0, removedFromX = 0;
  const catCounts = new Map();
  const tagCounts = new Map();
  const customTagCounts = new Map();
  const authorCounts = new Map();
  const langCounts = new Map();
  const years = new Set();

  for (const b of state.bookmarks) {
    const st = state.stateMap[b.id] || {};
    const isArch = Boolean(st.archived);
    if (isArch) archived++;
    else {
      totalActive++;
      if (st.read) read++;
      else unread++;
    }
    if (st.favorite) favs++;
    if (st.note && st.note.trim()) notes++;
    if (st.removed_from_x) removedFromX++;

    if (!isArch) {
      const cid = getEffectiveCategoryId(b);
      catCounts.set(cid, (catCounts.get(cid) || 0) + 1);
      for (const tg of (b.auto_tags || [])) {
        tagCounts.set(tg, (tagCounts.get(tg) || 0) + 1);
      }
    }
    for (const ctg of (st.tags || [])) {
      customTagCounts.set(ctg, (customTagCounts.get(ctg) || 0) + 1);
    }
    if (b.author?.handle) {
      authorCounts.set(b.author.handle, (authorCounts.get(b.author.handle) || 0) + 1);
    }
    if (b.lang && b.lang !== 'und') {
      langCounts.set(b.lang, (langCounts.get(b.lang) || 0) + 1);
    }
    const yr = String(b.created_at || '').slice(0, 4);
    if (/^\d{4}$/.test(yr)) years.add(yr);
  }

  // Progress bar
  const totalForProgress = Math.max(totalActive, 0);
  const pct = totalForProgress > 0 ? Math.round((read / totalForProgress) * 100) : 0;
  els.progressNumbers.textContent = `${read.toLocaleString(state.lang)} / ${totalForProgress.toLocaleString(state.lang)} · ${pct}%`;
  els.progressBar.style.width = `${pct}%`;
  els.progressBar.classList.toggle('is-complete', totalForProgress > 0 && pct === 100);

  // Status nav
  const statuses = [
    ['all', tr.t('statusAll'), totalActive],
    ['unread', tr.t('statusUnread'), unread],
    ['read', tr.t('statusRead'), read],
    ['favorites', tr.t('statusFavorites'), favs],
    ['notes', tr.t('statusNotes'), notes],
    ['archived', tr.t('statusArchived'), archived]
  ];
  if (removedFromX > 0 || state.filters.status === 'removed_from_x') {
    statuses.push(['removed_from_x', tr.t('statusRemovedFromX'), removedFromX]);
  }
  els.statusNav.innerHTML = statuses.map(([key, label, cnt]) => `
    <button type="button" class="nav-item ${state.filters.status === key ? 'active' : ''}" data-status="${key}">
      <span class="nav-item-left"><span class="nav-item-label">${esc(label)}</span></span>
      <span class="nav-count">${cnt}</span>
    </button>
  `).join('');

  // Category nav
  els.clearCategoryBtn.classList.toggle('hidden', !state.filters.category);
  els.categoryNav.innerHTML = state.categories.map((cat) => {
    const label = getCategoryDisplayName(cat, state.lang);
    const cnt = catCounts.get(cat.id) || 0;
    return `
      <button type="button" class="nav-item ${state.filters.category === cat.id ? 'active' : ''}" data-cat="${esc(cat.id)}">
        <span class="nav-item-left">
          <span class="cat-dot" style="background:${safeColor(cat.color)}"></span>
          <span class="nav-item-label">${esc(label)}</span>
        </span>
        <span class="nav-count">${cnt}</span>
      </button>
    `;
  }).join('');

  // Bulk category dropdown
  const curBulkVal = els.bulkCategorySelect.value;
  els.bulkCategorySelect.innerHTML = `<option value="">${esc(tr.t('bulkMoveCategory'))}</option>` +
    state.categories.map((cat) => `<option value="${esc(cat.id)}">${esc(getCategoryDisplayName(cat, state.lang))}</option>`).join('');
  els.bulkCategorySelect.value = curBulkVal;

  // Auto tags cloud
  els.clearTagsBtn.classList.toggle('hidden', state.filters.tags.size === 0);
  const sortedTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]);
  els.tagsCloud.innerHTML = sortedTags.map(([tg, cnt]) => `
    <button type="button" class="tag-chip ${state.filters.tags.has(tg) ? 'active' : ''}" data-tag="${esc(tg)}">
      #${esc(tr.tagLabel(tg))} <span class="tag-cnt">${cnt}</span>
    </button>
  `).join('');

  // Custom tags cloud
  const sortedCustom = [...customTagCounts.entries()].sort((a, b) => b[1] - a[1]);
  els.customTagsSection.classList.toggle('hidden', sortedCustom.length === 0);
  els.customTagsCloud.innerHTML = sortedCustom.map(([tg, cnt]) => `
    <button type="button" class="tag-chip ${state.filters.customTags.has(tg) ? 'active' : ''}" data-custom-tag="${esc(tg)}">
      #${esc(tg)} <span class="tag-cnt">${cnt}</span>
    </button>
  `).join('');

  // Top authors & datalist
  els.clearAuthorBtn.classList.toggle('hidden', !state.filters.author);
  const sortedAuthors = [...authorCounts.entries()].sort((a, b) => b[1] - a[1]);
  els.authorsDatalist.innerHTML = sortedAuthors.slice(0, 120)
    .map(([h]) => `<option value="@${esc(h)}"></option>`).join('');
  els.topAuthorsList.innerHTML = sortedAuthors.slice(0, 8).map(([h, cnt]) => `
    <button type="button" class="nav-item ${normalizeText(state.filters.author.replace(/^@/, '')) === normalizeText(h) ? 'active' : ''}" data-author="${esc(h)}">
      <span class="nav-item-left"><span class="nav-item-label">@${esc(h)}</span></span>
      <span class="nav-count">${cnt}</span>
    </button>
  `).join('');

  // Lang & Year selects
  const prevLang = state.filters.lang;
  const sortedLangs = [...langCounts.entries()].sort((a, b) => b[1] - a[1]);
  els.langSelect.innerHTML = `<option value="all">${esc(tr.t('langAll'))}</option>` +
    sortedLangs.map(([l, c]) => `<option value="${esc(l)}">${esc(l.toUpperCase())} (${c})</option>`).join('');
  els.langSelect.value = prevLang;

  const prevYear = state.filters.year;
  const sortedYears = [...years].sort((a, b) => b.localeCompare(a));
  els.yearSelect.innerHTML = `<option value="all">${esc(tr.t('yearAll'))}</option>` +
    sortedYears.map((y) => `<option value="${esc(y)}">${esc(y)}</option>`).join('');
  els.yearSelect.value = prevYear;
}

function renderActiveChips() {
  const f = state.filters;
  const tr = state.tr;
  const chips = [];

  if (f.category) {
    const cat = getCategoryById(f.category);
    chips.push({ kind: 'category', label: getCategoryDisplayName(cat, state.lang) });
  }
  for (const tg of f.tags) chips.push({ kind: 'tag', val: tg, label: `#${tr.tagLabel(tg)}` });
  for (const tg of f.customTags) chips.push({ kind: 'customTag', val: tg, label: `#${tg}` });
  if (f.author) chips.push({ kind: 'author', label: `@${f.author.replace(/^@/, '')}` });
  for (const fl of f.flags) chips.push({ kind: 'flag', val: fl, label: fl.replace(/^has_|^is_/, '') });
  if (f.lang !== 'all') chips.push({ kind: 'lang', label: f.lang.toUpperCase() });
  if (f.year !== 'all') chips.push({ kind: 'year', label: f.year });
  if (f.query.trim()) chips.push({ kind: 'query', label: `"${f.query.trim()}"` });

  const hasAny = chips.length > 0 || f.status !== 'all';
  els.resetAllBtn.classList.toggle('hidden', !hasAny);

  els.activeChips.innerHTML = chips.map((c) => `
    <span class="active-chip">
      ${esc(c.label)}
      <button type="button" data-chip-kind="${esc(c.kind)}" data-chip-val="${esc(c.val || '')}" aria-label="Remove filter">&times;</button>
    </span>
  `).join('');
}

// =========================================================
// FEED RENDERING
// =========================================================
function renderCardHtml(b, terms, index = -1) {
  const st = state.stateMap[b.id] || {};
  const cat = getCategoryById(getEffectiveCategoryId(b));
  const catName = getCategoryDisplayName(cat, state.lang);
  const avSrc = safeAvatarSrc(b.author?.avatar);
  const snippet = b.text.length > 360 ? b.text.slice(0, 360) + '…' : b.text;
  const isSelected = state.selectedIds.has(b.id);
  const isKbdFocus = index >= 0 && index === state.focusedIndex;

  if (state.viewMode === 'compact') {
    const hasMedia = Array.isArray(b.media) && b.media.length > 0;
    const hasNote = Boolean(st.note && st.note.trim());
    return `
      <article class="bm-compact ${st.read ? 'is-read' : ''} ${st.favorite ? 'is-favorite' : ''} ${state.readerId === b.id ? 'is-focused' : ''} ${isKbdFocus ? 'is-kbd-focus' : ''}" data-id="${esc(b.id)}">
        ${state.bulkMode ? `<input class="bulk-check" type="checkbox" data-bulk-id="${esc(b.id)}" ${isSelected ? 'checked' : ''} />` : `<span class="cat-dot" style="background:${safeColor(cat?.color)}"></span>`}
        <div class="compact-author">
          <span class="compact-author-handle">@${esc(b.author?.handle || 'unknown')}</span>
        </div>
        <div class="compact-snippet">${highlightText(b.article?.title || b.text.slice(0, 160), terms, false)}</div>
        <div class="compact-meta">
          ${hasMedia ? `<span class="compact-icon" title="${esc(state.tr.t('flagPhoto'))}">${SVG_IMAGE}</span>` : ''}
          ${hasNote ? `<span class="compact-icon" title="${esc(state.tr.t('statusNotes'))}">${SVG_NOTE}</span>` : ''}
          ${st.removed_from_x ? `<span class="removed-x-pill">${esc(state.tr.t('badgeRemovedFromX'))}</span>` : ''}
          <span class="cat-pill" style="--cat-color:${safeColor(cat?.color)}">${esc(catName)}</span>
          <span class="compact-date tabular-nums">${esc(formatDateShort(b.created_at, state.lang))}</span>
        </div>
      </article>
    `;
  }

  const firstMedia = (b.media || []).slice(0, 2);
  const topLinks = (b.links || []).slice(0, 2);
  const allCardTags = [
    ...(st.tags || []).map((tg) => ({ label: tg, custom: true })),
    ...(b.auto_tags || []).map((tg) => ({ label: state.tr.tagLabel(tg), custom: false }))
  ];
  const visibleTags = allCardTags.slice(0, 2);
  const overflowTagCount = Math.max(0, allCardTags.length - visibleTags.length);

  return `
    <article class="bm-card ${st.read ? 'is-read' : ''} ${st.favorite ? 'is-favorite' : ''} ${state.readerId === b.id ? 'is-focused' : ''} ${isKbdFocus ? 'is-kbd-focus' : ''}" data-id="${esc(b.id)}">
      <div class="card-top">
        <div class="author-row">
          ${state.bulkMode ? `<input class="bulk-check" type="checkbox" data-bulk-id="${esc(b.id)}" ${isSelected ? 'checked' : ''} />` : ''}
          ${avSrc
            ? `<img class="avatar" src="${esc(avSrc)}" alt="" loading="lazy" />`
            : `<div class="avatar-fallback">${esc(getInitials(b.author?.name, b.author?.handle))}</div>`}
          <div class="author-meta">
            <div class="author-name">${esc(b.author?.name || b.author?.handle || 'Unknown')}</div>
            <div class="author-sub">
              <button type="button" class="author-handle-btn" data-filter-author="${esc(b.author?.handle || '')}">@${esc(b.author?.handle || 'unknown')}</button>
              <span class="tabular-nums">· ${esc(formatDateShort(b.created_at, state.lang))}</span>
            </div>
          </div>
        </div>

        <div class="card-badges-right">
          <span class="cat-pill" style="--cat-color:${safeColor(cat?.color)}">
            <span class="cat-dot" style="background:${safeColor(cat?.color)}"></span>
            ${esc(catName)}
          </span>
          ${st.removed_from_x ? `<span class="removed-x-pill">${esc(state.tr.t('badgeRemovedFromX'))}</span>` : ''}
        </div>
      </div>

      ${b.article?.title ? `
        <div class="card-article-box">
          <div class="card-article-kicker">${esc(state.tr.t('readerXArticle'))}</div>
          <div class="card-article-title">${highlightText(b.article.title, terms, false)}</div>
        </div>
      ` : ''}

      <div class="card-text">${highlightText(snippet, terms, false)}</div>

      ${b.quoted_tweet ? `
        <div class="card-quote">
          <div class="card-quote-author">@${esc(b.quoted_tweet.author?.handle || 'unknown')}</div>
          <div class="card-quote-text">${highlightText((b.quoted_tweet.text || '').slice(0, 180), terms, false)}</div>
        </div>
      ` : ''}

      ${firstMedia.length ? `
        <div class="card-media-grid">
          ${firstMedia.map((m) => {
            const thumb = safeHttpUrl(m.thumb);
            if (!thumb) return '';
            return `
              <div class="media-thumb-wrap">
                <img src="${esc(thumb)}" alt="" loading="lazy" />
                ${m.type !== 'photo' ? `<span class="media-play-badge">${SVG_PLAY}</span>` : ''}
              </div>
            `;
          }).join('')}
        </div>
      ` : ''}

      ${topLinks.length ? `
        <div class="card-links-strip">
          ${topLinks.map((l) => {
            const safe = safeHttpUrl(l.url);
            if (!safe) return '';
            const isGh = l.domain === 'github.com' || l.domain === 'gist.github.com';
            return `<a class="link-badge ${isGh ? 'is-github' : ''}" href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${esc(l.domain)}</a>`;
          }).join('')}
        </div>
      ` : ''}

      ${st.note ? `<div class="card-note-preview">${SVG_NOTE}<span>${highlightText(st.note.slice(0, 120), terms, false)}</span></div>` : ''}

      ${visibleTags.length ? `
        <div class="card-tags-row">
          ${visibleTags.map((tg) => `<span class="mini-tag ${tg.custom ? 'is-custom' : ''}">#${esc(tg.label)}</span>`).join('')}
          ${overflowTagCount > 0 ? `<span class="mini-tag mini-tag-more tabular-nums">+${overflowTagCount}</span>` : ''}
        </div>
      ` : ''}

      <div class="card-footer">
        <div class="card-metrics tabular-nums">
          <span class="metric-item">${SVG_HEART}${formatNumber(b.metrics?.likes, state.lang)}</span>
          <span class="metric-item">${SVG_BOOKMARK}${formatNumber(b.metrics?.bookmarks, state.lang)}</span>
          ${b.metrics?.views ? `<span class="metric-item">${SVG_EYE}${formatNumber(b.metrics.views, state.lang)}</span>` : ''}
        </div>
        <div class="card-actions">
          <button type="button" class="card-act-btn ${st.read ? 'is-read-on' : ''}" data-act="read" data-id="${esc(b.id)}" title="${esc(state.tr.t('readerRead'))}" aria-label="${esc(state.tr.t('readerRead'))}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></button>
          <button type="button" class="card-act-btn ${st.favorite ? 'is-fav-on' : ''}" data-act="favorite" data-id="${esc(b.id)}" title="${esc(state.tr.t('readerFav'))}" aria-label="${esc(state.tr.t('readerFav'))}"><svg width="16" height="16" viewBox="0 0 24 24" fill="${st.favorite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg></button>
          <button type="button" class="card-act-btn ${st.archived ? 'is-arch-on' : ''}" data-act="archive" data-id="${esc(b.id)}" title="${esc(state.tr.t('readerArchive'))}" aria-label="${esc(state.tr.t('readerArchive'))}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg></button>
        </div>
      </div>
    </article>
  `;
}

function renderFeed(resetPage = true) {
  if (resetPage) {
    state.renderedCount = PAGE_SIZE;
    state.focusedIndex = -1;
  }
  els.loadingState.classList.add('hidden');

  const total = state.bookmarks.length;
  const filteredTotal = state.filtered.length;
  const terms = getQueryTerms();

  els.feedList.classList.toggle('view-cards', state.viewMode === 'cards');
  els.feedList.classList.toggle('view-compact', state.viewMode === 'compact');

  if (total === 0) {
    els.feedList.classList.add('hidden');
    els.loadMoreSentinel.classList.add('hidden');
    els.emptyState.classList.remove('hidden');
    els.emptyTitle.textContent = state.tr.t('emptyOnboardingTitle');
    els.emptyDesc.textContent = state.tr.t('emptyOnboardingDesc');
    els.emptyActions.innerHTML = `
      <a class="btn-primary" href="https://x.com/i/bookmarks" target="_blank" rel="noopener noreferrer">${esc(state.tr.t('emptyOpenX'))}</a>
      <button id="empty-import-btn" class="btn-ghost" type="button">${esc(state.tr.t('emptyImportBtn'))}</button>
      ${HUB_MODE === 'web' ? `<button id="empty-demo-btn" class="btn-ghost" type="button">${esc(state.tr.t('loadDemoBtn'))}</button>` : ''}
    `;
    $('empty-import-btn')?.addEventListener('click', () => modals.openImportExportModal());
    $('empty-demo-btn')?.addEventListener('click', () => void loadDemoDataset());
    els.resultsCount.textContent = state.tr.t('resultsShowing', { shown: 0, total: 0 });
    return;
  }

  if (filteredTotal === 0) {
    els.feedList.classList.add('hidden');
    els.loadMoreSentinel.classList.add('hidden');
    els.emptyState.classList.remove('hidden');
    els.emptyTitle.textContent = state.tr.t('emptyTitle');
    els.emptyDesc.textContent = state.tr.t('emptyDesc');
    els.emptyActions.innerHTML = `<button id="empty-reset-btn" class="btn-primary" type="button">${esc(state.tr.t('emptyReset'))}</button>`;
    $('empty-reset-btn')?.addEventListener('click', () => resetAllFilters());
    els.resultsCount.textContent = state.tr.t('resultsFiltered', { filtered: 0, total });
    return;
  }

  els.emptyState.classList.add('hidden');
  els.feedList.classList.remove('hidden');

  const slice = state.filtered.slice(0, state.renderedCount);
  els.feedList.innerHTML = slice.map((b, idx) => renderCardHtml(b, terms, idx)).join('');

  els.resultsCount.textContent = filteredTotal === total
    ? state.tr.t('resultsShowing', { shown: slice.length, total })
    : state.tr.t('resultsFiltered', { filtered: filteredTotal, total });

  const remaining = filteredTotal - slice.length;
  els.loadMoreSentinel.classList.toggle('hidden', remaining <= 0);
  if (remaining > 0) {
    els.loadMoreBtn.textContent = state.tr.t('loadMore', { remaining });
  }
}

function updateBulkBar() {
  els.bulkToggleBtn.classList.toggle('active', state.bulkMode);
  els.bulkBar.classList.toggle('hidden', !state.bulkMode);
  els.bulkCount.textContent = state.tr.t('bulkSelected', { count: state.selectedIds.size });
  if (els.bulkRemoveXBtn) {
    els.bulkRemoveXBtn.disabled = state.selectedIds.size === 0;
  }
}

// =========================================================
// READER DRAWER
// =========================================================
function openReader(id) {
  const b = state.bookmarks.find((x) => x.id === id);
  if (!b) return;
  state.readerId = id;

  const idx = state.filtered.findIndex((x) => x.id === id);
  els.readerPos.textContent = idx >= 0 ? `${idx + 1} / ${state.filtered.length}` : '—';

  const st = state.stateMap[id] || {};
  els.readerReadBtn.classList.toggle('is-active', Boolean(st.read));
  els.readerFavBtn.classList.toggle('is-fav', Boolean(st.favorite));
  els.readerArchiveBtn.classList.toggle('is-active', Boolean(st.archived));
  if (els.readerUnbookmarkBtn) {
    els.readerUnbookmarkBtn.classList.toggle('is-removed-x', Boolean(st.removed_from_x));
    if (els.readerUnbookmarkLabel) {
      els.readerUnbookmarkLabel.textContent = st.removed_from_x
        ? state.tr.t('readerRemovedFromX')
        : state.tr.t('readerRemoveFromX');
    }
  }

  const safeX = safeHttpUrl(b.url);
  els.readerXLink.href = safeX || 'https://x.com';

  const terms = getQueryTerms();
  const avSrc = safeAvatarSrc(b.author?.avatar);
  const effCatId = getEffectiveCategoryId(b);
  const hasManualCat = Boolean(st.category);

  els.readerBody.innerHTML = `
    <div class="reader-content-wrap">
      <div class="reader-author-head">
        ${avSrc
          ? `<img class="avatar" src="${esc(avSrc)}" alt="" />`
          : `<div class="avatar-fallback">${esc(getInitials(b.author?.name, b.author?.handle))}</div>`}
        <div>
          <div class="author-name">${esc(b.author?.name || b.author?.handle || 'Unknown')}</div>
          <div class="reader-date-meta">@${esc(b.author?.handle || 'unknown')} · ${esc(formatDateShort(b.created_at, state.lang))}${b.is_note_tweet ? ` · ${esc(state.tr.t('readerLongPost'))}` : ''}</div>
        </div>
      </div>

      ${st.removed_from_x ? `
        <div class="reader-removed-banner">
          <span>${esc(state.tr.t('badgeRemovedFromX'))}${st.removed_from_x_at ? ` · ${esc(formatDateShort(st.removed_from_x_at, state.lang))}` : ''}</span>
        </div>
      ` : ''}

      ${b.article?.title ? `
        <div class="reader-article-card">
          <div class="card-article-kicker">${esc(state.tr.t('readerXArticle'))}</div>
          <h3>${highlightText(b.article.title, terms, false)}</h3>
          ${b.article.preview_text ? `<p>${highlightText(b.article.preview_text, terms, false)}</p>` : ''}
        </div>
      ` : ''}

      <div class="reader-text">${highlightText(b.text, terms, true)}</div>

      ${(b.media || []).map((m) => {
        if ((m.type === 'video' || m.type === 'gif') && safeHttpUrl(m.video_url)) {
          const vUrl = safeHttpUrl(m.video_url);
          const poster = safeHttpUrl(m.thumb);
          return `<video class="reader-video" controls ${m.type === 'gif' ? 'loop muted playsinline' : ''} ${poster ? `poster="${esc(poster)}"` : ''} src="${esc(vUrl)}"></video>`;
        }
        const imgUrl = safeHttpUrl(m.thumb);
        if (imgUrl) {
          return `<img class="reader-photo" src="${esc(imgUrl)}" alt="" data-lightbox-src="${esc(imgUrl)}" />`;
        }
        return '';
      }).join('')}

      ${b.quoted_tweet ? `
        <div class="reader-quote">
          <div class="reader-quote-head">
            <strong>${esc(b.quoted_tweet.author?.name || '')}</strong>
            <span>@${esc(b.quoted_tweet.author?.handle || 'unknown')}</span>
          </div>
          <div class="reader-quote-text">${highlightText(b.quoted_tweet.text || '', terms, true)}</div>
        </div>
      ` : ''}

      ${(b.links || []).length ? `
        <div class="reader-links-box">
          <div class="reader-section-label">${esc(state.tr.t('readerExternalLinks'))}</div>
          ${b.links.map((l) => {
            const safe = safeHttpUrl(l.url);
            if (!safe) return '';
            return `
              <a class="reader-link-card" href="${esc(safe)}" target="_blank" rel="noopener noreferrer">
                <span>${esc(l.domain)}</span>
                <small>${esc(l.display)}</small>
              </a>
            `;
          }).join('')}
        </div>
      ` : ''}

      <div class="reader-metrics-strip tabular-nums">
        <span class="metric-item">${SVG_HEART}${formatNumber(b.metrics?.likes, state.lang)} ${esc(state.tr.t('readerMetricsLikes'))}</span>
        <span class="metric-item">${SVG_BOOKMARK}${formatNumber(b.metrics?.bookmarks, state.lang)} ${esc(state.tr.t('readerMetricsBookmarks'))}</span>
        ${b.metrics?.views ? `<span class="metric-item">${SVG_EYE}${formatNumber(b.metrics.views, state.lang)} ${esc(state.tr.t('readerMetricsViews'))}</span>` : ''}
      </div>

      <div class="workspace-box">
        <div class="workspace-head">
          <span>${esc(state.tr.t('readerCategoryLabel'))}</span>
          <small>${esc(hasManualCat ? state.tr.t('readerManualCategoryHint') : state.tr.t('readerAutoCategoryHint'))}</small>
        </div>

        <div class="ws-field">
          <div class="reader-cat-row">
            <select id="reader-cat-select">
              ${state.categories.map((c) => `
                <option value="${esc(c.id)}" ${c.id === effCatId ? 'selected' : ''}>${esc(getCategoryDisplayName(c, state.lang))}</option>
              `).join('')}
            </select>
            ${hasManualCat ? `<button id="reader-cat-reset" class="btn-sm" type="button">${esc(state.tr.t('readerResetCategory'))}</button>` : ''}
          </div>
        </div>

        <div class="ws-field">
          <label for="reader-tag-input">${esc(state.tr.t('readerTagsLabel'))}</label>
          <div id="reader-tags-list" class="tags-cloud">
            ${(st.tags || []).map((tg) => `
              <span class="ws-tag-pill">#${esc(tg)} <button type="button" data-rm-tag="${esc(tg)}" aria-label="Remove">&times;</button></span>
            `).join('')}
          </div>
          <input id="reader-tag-input" type="text" placeholder="${esc(state.tr.t('readerTagPlaceholder'))}" />
        </div>

        <div class="ws-field">
          <label for="reader-note-input">${esc(state.tr.t('readerNotesLabel'))} <span id="reader-note-status" class="mono"></span></label>
          <textarea id="reader-note-input" rows="4" placeholder="${esc(state.tr.t('readerNotesPlaceholder'))}">${esc(st.note || '')}</textarea>
        </div>
      </div>
    </div>
  `;

  els.readerBackdrop.classList.remove('hidden');
  els.readerDrawer.classList.remove('hidden');
  els.readerDrawer.setAttribute('aria-hidden', 'false');

  // Bind reader controls
  els.readerBody.querySelectorAll('[data-lightbox-src]').forEach((img) => {
    img.addEventListener('click', () => {
      const src = img.dataset.lightboxSrc;
      els.lightboxImg.src = src;
      els.lightboxOpen.href = src;
      els.lightbox.classList.remove('hidden');
    });
  });

  $('reader-cat-select')?.addEventListener('change', async (e) => {
    await mutateState(id, { category: e.target.value });
    openReader(id);
  });

  $('reader-cat-reset')?.addEventListener('click', async () => {
    await mutateState(id, { category: null });
    openReader(id);
  });

  $('reader-tag-input')?.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const val = e.target.value.trim().replace(/^#/, '');
    if (!val) return;
    const prev = state.stateMap[id]?.tags || [];
    await mutateState(id, { tags: [...prev, val] });
    openReader(id);
  });

  els.readerBody.querySelectorAll('[data-rm-tag]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const tg = btn.dataset.rmTag;
      const prev = state.stateMap[id]?.tags || [];
      await mutateState(id, { tags: prev.filter((x) => x !== tg) });
      openReader(id);
    });
  });

  $('reader-note-input')?.addEventListener('input', (e) => {
    const val = e.target.value;
    clearTimeout(noteSaveTimer);
    const statusEl = $('reader-note-status');
    if (statusEl) statusEl.textContent = '...';
    noteSaveTimer = setTimeout(async () => {
      await mutateState(id, { note: val }, false);
      if (statusEl) statusEl.textContent = `· ${state.tr.t('readerNotesSaved')}`;
    }, 350);
  });
}

function closeReader() {
  closeAllPopovers();
  state.readerId = null;
  els.readerBackdrop.classList.add('hidden');
  els.readerDrawer.classList.add('hidden');
  els.readerDrawer.setAttribute('aria-hidden', 'true');
}

function stepReader(delta) {
  if (!state.readerId) return;
  const idx = state.filtered.findIndex((x) => x.id === state.readerId);
  if (idx === -1) return;
  const next = state.filtered[idx + delta];
  if (next) openReader(next.id);
}

// =========================================================
// PERSISTENCE & RELOAD
// =========================================================
async function mutateState(id, patch, rerenderFeed = true) {
  setSyncPill('saving');
  try {
    const saved = await BookmarksDB.patchState(id, patch);
    state.stateMap[id] = saved;
    updateSearchEntry(id);
    setSyncPill('synced');
    refreshAll(false, rerenderFeed);
  } catch (err) {
    setSyncPill('error');
    showToast(err?.message || 'Save failed', 'error');
  }
}

function refreshAll(resetPage = true, rerenderFeed = true) {
  computeFiltered();
  renderSidebar();
  renderActiveChips();
  syncFlagPillsActive();
  updateMoreFiltersBadge();
  updateDemoBanner();
  updateBulkBar();
  if (rerenderFeed) renderFeed(resetPage);
}

function resetAllFilters() {
  state.filters.status = 'all';
  state.filters.category = null;
  state.filters.tags.clear();
  state.filters.customTags.clear();
  state.filters.author = '';
  state.filters.flags.clear();
  state.filters.lang = 'all';
  state.filters.year = 'all';
  state.filters.query = '';
  els.searchInput.value = '';
  els.searchClearBtn.classList.add('hidden');
  els.authorInput.value = '';
  document.querySelectorAll('.flag-pill[data-flag]').forEach((b) => b.classList.remove('active'));
  refreshAll(true);
}

async function loadDemoDataset() {
  try {
    const res = await fetch('./demo-data.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    const norm = normalizeImportedJson(raw);
    const categories = await BookmarksDB.getCategories();
    const classified = norm.bookmarks.map((b) => applyClassification(b, categories));
    await BookmarksDB.clearAll();
    await BookmarksDB.saveCategories(categories);
    await BookmarksDB.replaceAllBookmarks(classified);
    await BookmarksDB.setMeta('data_source', 'demo');
    state.demoBannerDismissed = false;
    await reloadFromStorage();
    showToast(`${classified.length} demo bookmarks loaded`, 'ok');
  } catch (err) {
    showToast(`Demo load failed: ${err?.message || err}`, 'error');
  }
}

async function reloadFromStorage() {
  const [bookmarks, stateMap, categories, dataSource] = await Promise.all([
    BookmarksDB.getAllBookmarks(),
    BookmarksDB.getAllState(),
    BookmarksDB.getCategories(),
    BookmarksDB.getMeta('data_source', null)
  ]);

  // Ensure every bookmark has auto_category & auto_tags
  state.categories = categories;
  state.bookmarks = bookmarks.map((b) =>
    b.auto_category && Array.isArray(b.auto_tags) ? b : applyClassification(b, categories)
  );
  state.stateMap = stateMap;
  state.dataSource = dataSource || (HUB_MODE === 'extension' ? 'user' : 'demo');

  rebuildSearchIndex();
  refreshAll(true);
}

// =========================================================
// MODAL CONTROLLER SETUP
// =========================================================
const modals = createModalControllers({
  getSnapshot: () => ({
    bookmarks: state.bookmarks,
    filtered: state.filtered,
    stateMap: state.stateMap,
    categories: state.categories,
    tr: state.tr,
    hubMode: HUB_MODE,
    dataSource: state.dataSource,
    getEffectiveCategoryId
  }),
  reloadFromStorage,
  loadDemoDataset,
  notifyExtensionBadge,
  showToast,
  applyCategoryFilter: (cid) => {
    state.filters.category = cid;
    refreshAll(true);
  },
  applyAuthorFilter: (handle) => {
    state.filters.author = handle;
    els.authorInput.value = `@${handle}`;
    refreshAll(true);
  },
  onXRemoveFinished: async ({ succeededIds = [], keepLocal = true, allCleared = false } = {}) => {
    if (allCleared) {
      state.selectedIds.clear();
    } else if (Array.isArray(succeededIds)) {
      for (const id of succeededIds) state.selectedIds.delete(id);
    }
    const prevReaderId = state.readerId;
    await reloadFromStorage();
    updateBulkBar();
    notifyExtensionBadge(state.bookmarks.length);
    if (prevReaderId) {
      const stillExists = state.bookmarks.some((b) => b.id === prevReaderId);
      if (!stillExists || (!keepLocal && (allCleared || succeededIds.includes(prevReaderId)))) {
        closeReader();
      } else {
        openReader(prevReaderId);
      }
    }
  }
});

// =========================================================
// EVENT BINDINGS (Zero inline handlers!)
// =========================================================
function bindEvents() {
  // Mobile sidebar
  $('sidebar-open-btn').addEventListener('click', () => {
    els.sidebar.classList.add('is-open');
    els.sidebarBackdrop.classList.remove('hidden');
  });
  const closeSidebar = () => {
    els.sidebar.classList.remove('is-open');
    els.sidebarBackdrop.classList.add('hidden');
  };
  $('sidebar-close-btn').addEventListener('click', closeSidebar);
  els.sidebarBackdrop.addEventListener('click', closeSidebar);

  // Sidebar navigation delegation
  els.statusNav.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-status]');
    if (!btn) return;
    state.filters.status = btn.dataset.status;
    closeSidebar();
    refreshAll(true);
  });

  els.categoryNav.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    const cid = btn.dataset.cat;
    state.filters.category = state.filters.category === cid ? null : cid;
    closeSidebar();
    refreshAll(true);
  });

  els.clearCategoryBtn.addEventListener('click', () => {
    state.filters.category = null;
    refreshAll(true);
  });

  $('manage-categories-btn').addEventListener('click', () => modals.openCategoriesModal());

  els.tagsCloud.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tag]');
    if (!btn) return;
    const tg = btn.dataset.tag;
    if (state.filters.tags.has(tg)) state.filters.tags.delete(tg);
    else state.filters.tags.add(tg);
    refreshAll(true);
  });
  els.clearTagsBtn.addEventListener('click', () => {
    state.filters.tags.clear();
    refreshAll(true);
  });

  els.customTagsCloud.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-custom-tag]');
    if (!btn) return;
    const tg = btn.dataset.customTag;
    if (state.filters.customTags.has(tg)) state.filters.customTags.delete(tg);
    else state.filters.customTags.add(tg);
    refreshAll(true);
  });

  els.authorInput.addEventListener('input', () => {
    state.filters.author = els.authorInput.value.trim();
    refreshAll(true);
  });
  els.topAuthorsList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-author]');
    if (!btn) return;
    const h = btn.dataset.author;
    state.filters.author = normalizeText(state.filters.author.replace(/^@/, '')) === normalizeText(h) ? '' : h;
    els.authorInput.value = state.filters.author ? `@${state.filters.author}` : '';
    closeSidebar();
    refreshAll(true);
  });
  els.clearAuthorBtn.addEventListener('click', () => {
    state.filters.author = '';
    els.authorInput.value = '';
    refreshAll(true);
  });

  // Global click-outside handler for popovers
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.popover-anchor')) {
      closeAllPopovers();
    }
  });

  // Footer controls & overflow menu
  els.sidebarMoreBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePopover(els.sidebarMoreBtn, els.sidebarMoreMenu);
  });
  $('stats-btn').addEventListener('click', () => {
    closeAllPopovers();
    modals.openStatsModal();
  });
  $('backup-btn').addEventListener('click', () => {
    closeAllPopovers();
    modals.openImportExportModal();
  });
  $('shortcuts-btn').addEventListener('click', () => {
    closeAllPopovers();
    modals.openShortcutsModal();
  });
  $('lang-btn').addEventListener('click', () => {
    state.lang = state.lang === 'pt-BR' ? 'en' : 'pt-BR';
    try { localStorage.setItem('xbh_lang', state.lang); } catch {}
    applyStaticI18n();
    refreshAll(false);
    if (state.readerId) openReader(state.readerId);
    closeAllPopovers();
  });
  $('theme-btn').addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  });

  // Demo banner
  $('demo-import-btn').addEventListener('click', () => modals.openImportExportModal());
  $('demo-dismiss-btn').addEventListener('click', () => {
    state.demoBannerDismissed = true;
    updateDemoBanner();
  });

  // Search & Topbar
  els.searchInput.addEventListener('input', () => {
    const val = els.searchInput.value;
    els.searchClearBtn.classList.toggle('hidden', !val);
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      state.filters.query = val;
      refreshAll(true);
    }, 120);
  });
  els.searchClearBtn.addEventListener('click', () => {
    els.searchInput.value = '';
    els.searchClearBtn.classList.add('hidden');
    state.filters.query = '';
    refreshAll(true);
    els.searchInput.focus();
  });

  els.sortSelect.addEventListener('change', () => {
    state.filters.sort = els.sortSelect.value;
    els.shuffleBtn.classList.toggle('hidden', state.filters.sort !== 'random');
    refreshAll(true);
  });
  els.shuffleBtn.addEventListener('click', () => {
    state.randomSeed = Math.random();
    refreshAll(true);
  });

  els.viewCardsBtn.addEventListener('click', () => {
    state.viewMode = 'cards';
    els.viewCardsBtn.classList.add('active');
    els.viewCompactBtn.classList.remove('active');
    renderFeed(false);
  });
  els.viewCompactBtn.addEventListener('click', () => {
    state.viewMode = 'compact';
    els.viewCompactBtn.classList.add('active');
    els.viewCardsBtn.classList.remove('active');
    renderFeed(false);
  });

  const handleFlagToggle = (e) => {
    const btn = e.target.closest('[data-flag]');
    if (!btn) return;
    const fl = btn.dataset.flag;
    if (state.filters.flags.has(fl)) state.filters.flags.delete(fl);
    else state.filters.flags.add(fl);
    refreshAll(true);
  };
  els.quickFlags.addEventListener('click', handleFlagToggle);
  els.extraFlags?.addEventListener('click', handleFlagToggle);

  els.moreFiltersBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePopover(els.moreFiltersBtn, els.moreFiltersPopover);
  });

  els.langSelect.addEventListener('change', () => {
    state.filters.lang = els.langSelect.value;
    refreshAll(true);
  });
  els.yearSelect.addEventListener('change', () => {
    state.filters.year = els.yearSelect.value;
    refreshAll(true);
  });

  els.activeChips.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-chip-kind]');
    if (!btn) return;
    const { chipKind, chipVal } = btn.dataset;
    if (chipKind === 'category') state.filters.category = null;
    else if (chipKind === 'tag') state.filters.tags.delete(chipVal);
    else if (chipKind === 'customTag') state.filters.customTags.delete(chipVal);
    else if (chipKind === 'author') { state.filters.author = ''; els.authorInput.value = ''; }
    else if (chipKind === 'flag') {
      state.filters.flags.delete(chipVal);
      document.querySelector(`.flag-pill[data-flag="${chipVal}"]`)?.classList.remove('active');
    } else if (chipKind === 'lang') state.filters.lang = 'all';
    else if (chipKind === 'year') state.filters.year = 'all';
    else if (chipKind === 'query') {
      state.filters.query = '';
      els.searchInput.value = '';
      els.searchClearBtn.classList.add('hidden');
    }
    refreshAll(true);
  });

  els.resetAllBtn.addEventListener('click', () => resetAllFilters());
  els.loadMoreBtn.addEventListener('click', () => {
    state.renderedCount += PAGE_SIZE;
    renderFeed(false);
  });

  // Bulk actions
  els.bulkToggleBtn.addEventListener('click', () => {
    state.bulkMode = !state.bulkMode;
    if (!state.bulkMode) state.selectedIds.clear();
    updateBulkBar();
    renderFeed(false);
  });
  $('bulk-cancel-btn').addEventListener('click', () => {
    state.bulkMode = false;
    state.selectedIds.clear();
    updateBulkBar();
    renderFeed(false);
  });
  $('bulk-select-visible').addEventListener('click', () => {
    for (const b of state.filtered.slice(0, state.renderedCount)) state.selectedIds.add(b.id);
    updateBulkBar();
    renderFeed(false);
  });
  $('bulk-select-all').addEventListener('click', () => {
    for (const b of state.filtered) state.selectedIds.add(b.id);
    updateBulkBar();
    renderFeed(false);
  });
  els.bulkClearAllXBtn?.addEventListener('click', () => {
    if (HUB_MODE === 'extension') {
      modals.openClearAllOnXModal();
    }
  });

  els.bulkBar.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-bulk]');
    if (!btn || state.selectedIds.size === 0) return;
    const ids = [...state.selectedIds];
    const act = btn.dataset.bulk;
    if (act === 'remove-x') {
      if (HUB_MODE === 'extension') {
        modals.openRemoveFromXModal(ids);
      }
      return;
    }
    let patch = null;
    if (act === 'read') patch = { read: true };
    else if (act === 'unread') patch = { read: false };
    else if (act === 'favorite') patch = { favorite: true };
    else if (act === 'archive') patch = { archived: true };
    if (!patch) return;

    const updated = await BookmarksDB.bulkPatchState(ids, patch);
    for (const st of updated) state.stateMap[st.id] = st;
    showToast(state.tr.t('toastBulkApplied', { count: ids.length }), 'ok');
    state.selectedIds.clear();
    refreshAll(false);
  });

  els.bulkCategorySelect.addEventListener('change', async () => {
    const cid = els.bulkCategorySelect.value;
    if (!cid || state.selectedIds.size === 0) return;
    const ids = [...state.selectedIds];
    const updated = await BookmarksDB.bulkPatchState(ids, { category: cid });
    for (const st of updated) state.stateMap[st.id] = st;
    els.bulkCategorySelect.value = '';
    showToast(state.tr.t('toastBulkApplied', { count: ids.length }), 'ok');
    state.selectedIds.clear();
    refreshAll(false);
  });

  // Feed click delegation
  els.feedList.addEventListener('click', async (e) => {
    // Allow normal external link clicks
    if (e.target.closest('a')) return;

    const bulkCheck = e.target.closest('[data-bulk-id]');
    if (bulkCheck) {
      const id = bulkCheck.dataset.bulkId;
      if (bulkCheck.checked) state.selectedIds.add(id);
      else state.selectedIds.delete(id);
      updateBulkBar();
      return;
    }

    const authorBtn = e.target.closest('[data-filter-author]');
    if (authorBtn) {
      e.stopPropagation();
      const h = authorBtn.dataset.filterAuthor;
      state.filters.author = h;
      els.authorInput.value = h ? `@${h}` : '';
      refreshAll(true);
      return;
    }

    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      e.stopPropagation();
      const id = actBtn.dataset.id;
      const act = actBtn.dataset.act;
      const prev = state.stateMap[id] || {};
      if (act === 'read') await mutateState(id, { read: !prev.read });
      else if (act === 'favorite') await mutateState(id, { favorite: !prev.favorite });
      else if (act === 'archive') await mutateState(id, { archived: !prev.archived });
      return;
    }

    const card = e.target.closest('[data-id]');
    if (card) {
      if (state.bulkMode) {
        const id = card.dataset.id;
        if (state.selectedIds.has(id)) state.selectedIds.delete(id);
        else state.selectedIds.add(id);
        updateBulkBar();
        renderFeed(false);
      } else {
        openReader(card.dataset.id);
      }
    }
  });

  // Reader header buttons
  $('reader-prev-btn').addEventListener('click', () => stepReader(-1));
  $('reader-next-btn').addEventListener('click', () => stepReader(1));
  $('reader-close-btn').addEventListener('click', closeReader);
  els.readerBackdrop.addEventListener('click', closeReader);

  els.readerReadBtn.addEventListener('click', async () => {
    if (!state.readerId) return;
    const prev = state.stateMap[state.readerId] || {};
    await mutateState(state.readerId, { read: !prev.read });
    openReader(state.readerId);
  });
  els.readerFavBtn.addEventListener('click', async () => {
    if (!state.readerId) return;
    const prev = state.stateMap[state.readerId] || {};
    await mutateState(state.readerId, { favorite: !prev.favorite });
    openReader(state.readerId);
  });
  els.readerArchiveBtn.addEventListener('click', async () => {
    if (!state.readerId) return;
    const prev = state.stateMap[state.readerId] || {};
    await mutateState(state.readerId, { archived: !prev.archived });
    closeReader();
  });
  els.readerMoreBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePopover(els.readerMoreBtn, els.readerMoreMenu);
  });
  els.readerCopyLinkBtn?.addEventListener('click', async () => {
    closeAllPopovers();
    const b = state.bookmarks.find((x) => x.id === state.readerId);
    const url = safeHttpUrl(b?.url);
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      showToast(state.tr.t('toastLinkCopied'), 'ok');
    } catch {
      showToast(url, 'ok');
    }
  });
  els.readerUnbookmarkBtn?.addEventListener('click', () => {
    closeAllPopovers();
    if (HUB_MODE !== 'extension' || !state.readerId) return;
    modals.openRemoveFromXModal([state.readerId]);
  });

  // Modal & Lightbox close
  $('modal-close-btn').addEventListener('click', () => modals.closeModal());
  $('modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') modals.closeModal();
  });
  $('lightbox-close').addEventListener('click', () => els.lightbox.classList.add('hidden'));
  els.lightbox.addEventListener('click', (e) => {
    if (e.target.id === 'lightbox') els.lightbox.classList.add('hidden');
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(e.target?.isContentEditable);

    if (e.key === 'Escape') {
      if (!els.lightbox.classList.contains('hidden')) els.lightbox.classList.add('hidden');
      else if (!$('modal-backdrop').classList.contains('hidden')) modals.closeModal();
      else if (closeAllPopovers()) return;
      else if (state.readerId) closeReader();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTyping) return;
    if (!els.lightbox.classList.contains('hidden')) return;
    if (!$('modal-backdrop').classList.contains('hidden')) return;

    if (e.key === '/') {
      e.preventDefault();
      els.searchInput.focus();
    } else if (e.key === '?') {
      e.preventDefault();
      modals.openShortcutsModal();
    } else if (state.readerId) {
      if (e.key === 'ArrowLeft' || e.key === 'k') { e.preventDefault(); stepReader(-1); }
      else if (e.key === 'ArrowRight' || e.key === 'j') { e.preventDefault(); stepReader(1); }
      else if (e.key === 'r') els.readerReadBtn.click();
      else if (e.key === 'f') els.readerFavBtn.click();
      else if (e.key === 'e') els.readerArchiveBtn.click();
      else if (e.key === 'x') els.readerXLink.click();
    } else {
      const visibleCount = Math.min(state.filtered.length, state.renderedCount);
      if (e.key === 'j' && visibleCount > 0) {
        e.preventDefault();
        state.focusedIndex = Math.min(visibleCount - 1, state.focusedIndex + 1);
        updateFeedFocus();
      } else if (e.key === 'k' && visibleCount > 0) {
        e.preventDefault();
        state.focusedIndex = state.focusedIndex <= 0 ? 0 : state.focusedIndex - 1;
        updateFeedFocus();
      } else if (
        e.key === 'Enter' &&
        state.focusedIndex >= 0 &&
        state.filtered[state.focusedIndex] &&
        !e.target?.closest('button, a, summary, [role="button"], [role="menuitem"], [role="option"]')
      ) {
        e.preventDefault();
        openReader(state.filtered[state.focusedIndex].id);
      }
    }
  });

  // Live theme & language sync across Extension Popup and open Hub tabs
  window.addEventListener('storage', (e) => {
    if (e.key === 'xbh_theme' && (e.newValue === 'light' || e.newValue === 'dark')) {
      if (state.theme !== e.newValue) applyTheme(e.newValue, false);
    } else if (e.key === 'xbh_lang' && SUPPORTED_LANGS.includes(e.newValue)) {
      if (state.lang !== e.newValue) {
        state.lang = e.newValue;
        applyStaticI18n();
        refreshAll(false);
        if (state.readerId) openReader(state.readerId);
      }
    }
  });

  // Live passive capture listener (Extension mode)
  if (HUB_MODE === 'extension' && typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'DB_UPDATED') {
        const prevReaderId = state.readerId;
        void reloadFromStorage().then(() => {
          if (msg.added > 0) {
            showToast(state.tr.t('toastCaptured', { added: msg.added, total: msg.total }), 'ok');
          }
          if (prevReaderId) {
            if (state.bookmarks.some((b) => b.id === prevReaderId)) openReader(prevReaderId);
            else closeReader();
          }
        });
      }
    });
  }
}

// =========================================================
// BOOTSTRAP
// =========================================================
async function boot() {
  try {
    const savedTheme = localStorage.getItem('xbh_theme');
    applyTheme(savedTheme === 'dark' ? 'dark' : 'light', false);
  } catch {
    applyTheme('light', false);
  }

  applyStaticI18n();
  bindEvents();

  try {
    const [count, dataSource] = await Promise.all([
      BookmarksDB.countBookmarks(),
      BookmarksDB.getMeta('data_source', null)
    ]);

    if (HUB_MODE === 'web' && count === 0 && dataSource !== 'user') {
      await loadDemoDataset();
    } else {
      await reloadFromStorage();
      notifyExtensionBadge(state.bookmarks.length);
    }

    if (window.location.hash === '#import') {
      modals.openImportExportModal();
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  } catch (err) {
    setSyncPill('error');
    els.loadingState.classList.add('hidden');
    showToast(err?.message || 'Initialization failed', 'error');
  }
}

void boot();
