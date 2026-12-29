/**
 * ui/modals.js
 * Modal renderers and controllers: Stats, Import/Export (.har/.json), Category Manager (CRUD), Shortcuts.
 * Zero inline event handlers (strict MV3 CSP compliant).
 */

import {
  CATEGORY_COLOR_PALETTE,
  UNCATEGORIZED_ID,
  applyClassification,
  cloneDefaultCategories,
  getCategoryDisplayName,
  slugifyCategoryId
} from '../core/categorizer.js';
import { normalizeImportedJson, parseHarText } from '../core/parser.js';
import { BookmarksDB } from '../core/storage.js';
import { buildMarkdownExport, downloadTextFile, esc, formatNumber, safeColor } from './helpers.js';

export function createModalControllers(ctx) {
  const modalBackdrop = document.getElementById('modal-backdrop');
  const modalTitle = document.getElementById('modal-title');
  const modalBody = document.getElementById('modal-body');
  const modalCloseBtn = document.getElementById('modal-close-btn');

  let modalLocked = false;
  let activeModalCleanup = null;

  function setModalLocked(locked) {
    modalLocked = Boolean(locked);
    if (modalCloseBtn) {
      modalCloseBtn.disabled = modalLocked;
      modalCloseBtn.classList.toggle('hidden', modalLocked);
    }
  }

  function openModal(title, html) {
    if (typeof activeModalCleanup === 'function') {
      try { activeModalCleanup(); } catch {}
      activeModalCleanup = null;
    }
    setModalLocked(false);
    modalTitle.textContent = title;
    modalBody.innerHTML = html;
    modalBackdrop.classList.remove('hidden');
  }

  function closeModal(force = false) {
    if (modalLocked && force !== true) return;
    if (typeof activeModalCleanup === 'function') {
      try { activeModalCleanup(); } catch {}
      activeModalCleanup = null;
    }
    setModalLocked(false);
    modalBackdrop.classList.add('hidden');
    modalBody.innerHTML = '';
  }

  function sendExtMessage(payload) {
    return new Promise((resolve) => {
      try {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
          resolve({ ok: false, code: 'NO_EXTENSION', error: 'Extension runtime unavailable.' });
          return;
        }
        chrome.runtime.sendMessage(payload, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, code: 'RUNTIME_ERROR', error: chrome.runtime.lastError.message });
            return;
          }
          resolve(res || { ok: false, code: 'EMPTY_RESPONSE', error: 'No response from background.' });
        });
      } catch (err) {
        resolve({ ok: false, code: 'RUNTIME_ERROR', error: String(err?.message || err) });
      }
    });
  }

  function formatXError(code, fallbackError, tr) {
    if (code === 'AUTH_ERROR' || code === 'NO_SESSION' || code === 'NOT_SIGNED_IN') return tr.t('xErrAuth');
    if (code === 'ENDPOINT_NOT_FOUND') return tr.t('xErrEndpoint');
    if (code === 'NO_X_TAB') return tr.t('xErrNoTab');
    if (code === 'RATE_LIMITED') return tr.t('xErrRateLimit');
    if (code === 'JOB_IN_PROGRESS') return tr.t('xErrJobBusy');
    return fallbackError || code || 'Error';
  }

  function mountXConnectionBox(containerEl, tr, onStatusChange) {
    let connState = { connected: false, signedIn: false, origin: null, busy: false };

    function renderBox(customText = null) {
      if (!containerEl) return;
      const isReady = connState.connected && connState.signedIn && !connState.busy;
      containerEl.classList.toggle('is-ready', isReady);
      containerEl.classList.toggle('is-warn', !isReady && !connState.busy);

      let text = customText;
      if (!text) {
        if (connState.busy) text = tr.t('xConnChecking');
        else if (isReady) text = tr.t('xConnReady', { origin: connState.origin || 'https://x.com' });
        else if (connState.connected && !connState.signedIn) text = tr.t('xConnNotSignedIn');
        else text = tr.t('xConnNoTab');
      }

      containerEl.innerHTML = `
        <div class="x-conn-left">
          <span class="x-conn-dot"></span>
          <span>${esc(text)}</span>
        </div>
        ${!isReady && !connState.busy ? `
          <div class="x-conn-actions">
            <button id="x-conn-open-btn" class="btn-sm" type="button">${esc(tr.t('xConnOpenTabBtn'))}</button>
            <button id="x-conn-retry-btn" class="text-btn" type="button">${esc(tr.t('xConnRetryBtn'))}</button>
          </div>
        ` : ''}
      `;

      const openBtn = containerEl.querySelector('#x-conn-open-btn');
      if (openBtn) {
        openBtn.addEventListener('click', async () => {
          connState.busy = true;
          renderBox(tr.t('xConnOpening'));
          onStatusChange(false);
          const openActive = Boolean(connState.connected && !connState.signedIn);
          const res = await sendExtMessage({ type: 'OPEN_X_TAB', active: openActive });
          connState = {
            connected: Boolean(res?.connected),
            signedIn: Boolean(res?.signedIn),
            origin: res?.origin || null,
            busy: false
          };
          renderBox();
          onStatusChange(connState.connected && connState.signedIn);
        });
      }

      const retryBtn = containerEl.querySelector('#x-conn-retry-btn');
      if (retryBtn) {
        retryBtn.addEventListener('click', () => void check());
      }
    }

    async function check() {
      connState.busy = true;
      renderBox();
      onStatusChange(false);
      const res = await sendExtMessage({ type: 'CHECK_X_CONNECTION' });
      connState = {
        connected: Boolean(res?.connected),
        signedIn: Boolean(res?.signedIn),
        origin: res?.origin || null,
        busy: false
      };
      renderBox();
      onStatusChange(connState.connected && connState.signedIn);
    }

    void check();
    return { check };
  }

  // =========================================================
  // 1. STATS MODAL
  // =========================================================
  function openStatsModal() {
    const { bookmarks, stateMap, categories, tr, getEffectiveCategoryId } = ctx.getSnapshot();
    const total = bookmarks.length;
    let read = 0, favs = 0, notes = 0, longPosts = 0, github = 0, articles = 0, videos = 0;

    const catTotal = new Map();
    const catRead = new Map();
    const authorCounts = new Map();

    for (const b of bookmarks) {
      const st = stateMap[b.id] || {};
      if (st.read) read++;
      if (st.favorite) favs++;
      if (st.note && st.note.trim()) notes++;
      if (b.flags?.is_long) longPosts++;
      if (b.flags?.has_github) github++;
      if (b.flags?.has_x_article) articles++;
      if (b.flags?.has_video) videos++;

      const cid = getEffectiveCategoryId(b);
      catTotal.set(cid, (catTotal.get(cid) || 0) + 1);
      if (st.read) catRead.set(cid, (catRead.get(cid) || 0) + 1);

      const h = b.author?.handle;
      if (h) authorCounts.set(h, (authorCounts.get(h) || 0) + 1);
    }

    const sortedCats = [...categories]
      .map((c) => ({ cat: c, count: catTotal.get(c.id) || 0, readCount: catRead.get(c.id) || 0 }))
      .filter((x) => x.count > 0)
      .sort((a, b) => b.count - a.count);

    const maxCat = sortedCats[0]?.count || 1;
    const topAuthors = [...authorCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);

    const html = `
      <div class="stats-grid">
        <div class="stat-tile"><div class="stat-val">${formatNumber(total, tr.lang)}</div><div class="stat-lbl">${esc(tr.t('statsTotal'))}</div></div>
        <div class="stat-tile"><div class="stat-val">${formatNumber(read, tr.lang)}</div><div class="stat-lbl">${esc(tr.t('statsRead'))}</div></div>
        <div class="stat-tile"><div class="stat-val">${formatNumber(favs, tr.lang)}</div><div class="stat-lbl">${esc(tr.t('statsFavorites'))}</div></div>
        <div class="stat-tile"><div class="stat-val">${formatNumber(notes, tr.lang)}</div><div class="stat-lbl">${esc(tr.t('statsWithNotes'))}</div></div>
        <div class="stat-tile"><div class="stat-val">${formatNumber(longPosts, tr.lang)}</div><div class="stat-lbl">${esc(tr.t('statsLongPosts'))}</div></div>
        <div class="stat-tile"><div class="stat-val">${formatNumber(github, tr.lang)}</div><div class="stat-lbl">${esc(tr.t('statsGithubRepos'))}</div></div>
        <div class="stat-tile"><div class="stat-val">${formatNumber(articles, tr.lang)}</div><div class="stat-lbl">${esc(tr.t('statsXArticles'))}</div></div>
        <div class="stat-tile"><div class="stat-val">${formatNumber(videos, tr.lang)}</div><div class="stat-lbl">${esc(tr.t('statsVideos'))}</div></div>
      </div>

      <div>
        <h3 class="modal-section-title">${esc(tr.t('statsByCategory'))}</h3>
        <div class="stat-bars">
          ${sortedCats.map(({ cat, count, readCount }) => {
            const pctTotal = Math.max(4, Math.round((count / maxCat) * 100));
            const pctRead = Math.round((readCount / maxCat) * 100);
            const name = getCategoryDisplayName(cat, tr.lang);
            return `
              <div class="stat-bar-row" data-stat-cat="${esc(cat.id)}">
                <div class="stat-bar-meta">
                  <span><span class="cat-dot" style="background:${safeColor(cat.color)};display:inline-block;margin-right:6px;"></span>${esc(name)}</span>
                  <span class="mono">${readCount} / ${count}</span>
                </div>
                <div class="stat-bar-track">
                  <div class="stat-bar-total" style="width:${pctTotal}%;background:${safeColor(cat.color)};"></div>
                  <div class="stat-bar-read" style="width:${pctRead}%;background:${safeColor(cat.color)};"></div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      ${topAuthors.length ? `
        <div>
          <h3 class="modal-section-title">${esc(tr.t('statsTopAuthors'))}</h3>
          <div class="tags-cloud">
            ${topAuthors.map(([h, cnt]) => `
              <button class="tag-chip" type="button" data-stat-author="${esc(h)}">
                @${esc(h)} <span class="tag-cnt">${cnt}</span>
              </button>
            `).join('')}
          </div>
        </div>
      ` : ''}
    `;

    openModal(tr.t('modalStatsTitle'), html);

    modalBody.querySelectorAll('[data-stat-cat]').forEach((el) => {
      el.addEventListener('click', () => {
        ctx.applyCategoryFilter(el.dataset.statCat);
        closeModal();
      });
    });
    modalBody.querySelectorAll('[data-stat-author]').forEach((el) => {
      el.addEventListener('click', () => {
        ctx.applyAuthorFilter(el.dataset.statAuthor);
        closeModal();
      });
    });
  }

  // =========================================================
  // 2. IMPORT & EXPORT MODAL (.har / .json)
  // =========================================================
  function openImportExportModal() {
    const { tr, hubMode } = ctx.getSnapshot();

    const html = `
      <div id="import-dropzone" class="import-dropzone" tabindex="0" role="button">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
          <polyline points="17 8 12 3 7 8"/>
          <line x1="12" y1="3" x2="12" y2="15"/>
        </svg>
        <h4>${esc(tr.t('importDropTitle'))}</h4>
        <p>${esc(tr.t('importDropSubtitle'))}</p>
        <input id="import-file-input" type="file" accept=".har,.json,application/json" class="hidden" />
        <div id="import-progress" class="import-progress hidden"></div>
      </div>

      <div class="privacy-callout">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
        </svg>
        <span>${esc(tr.t('importPrivacyNote'))}</span>
      </div>

      <div class="hint-callout">${esc(tr.t('importLargeHarWarn'))}</div>

      <div>
        <h3 class="modal-section-title">${esc(tr.t('exportSectionTitle'))}</h3>
        <div class="export-actions-grid">
          <button id="exp-bundle-btn" class="btn-ghost" type="button">${esc(tr.t('exportBundleBtn'))}</button>
          <button id="exp-clean-btn" class="btn-ghost" type="button">${esc(tr.t('exportBookmarksBtn'))}</button>
          <button id="exp-md-btn" class="btn-ghost" type="button">${esc(tr.t('exportMarkdownBtn'))}</button>
        </div>
      </div>

      <div>
        <h3 class="modal-section-title">${esc(tr.t('dangerZoneTitle'))}</h3>
        <div class="danger-row">
          ${hubMode === 'web' ? `<button id="load-demo-btn" class="btn-ghost" type="button">${esc(tr.t('loadDemoBtn'))}</button>` : ''}
          <button id="clear-local-btn" class="btn-danger-outline" type="button">${esc(tr.t('clearDataBtn'))}</button>
        </div>
      </div>

      ${hubMode === 'extension' ? `
        <div>
          <h3 class="modal-section-title">${esc(tr.t('xAccountDangerTitle'))}</h3>
          <div class="danger-row">
            <button id="clear-all-x-modal-btn" class="btn-danger-outline" type="button">${esc(tr.t('xAccountClearAllBtn'))}</button>
          </div>
        </div>
      ` : ''}
    `;

    openModal(tr.t('modalImportTitle'), html);

    const dropzone = document.getElementById('import-dropzone');
    const fileInput = document.getElementById('import-file-input');
    const progressEl = document.getElementById('import-progress');

    async function handleFile(file) {
      if (!file) return;
      progressEl.classList.remove('hidden');
      progressEl.textContent = `${tr.t('importProcessing')} (${file.name})`;

      try {
        const text = await file.text();
        const lower = file.name.toLowerCase();
        let imported;

        if (lower.endsWith('.har')) {
          const res = parseHarText(text, (done, total) => {
            progressEl.textContent = `${tr.t('importProcessing')} ${done}/${total}`;
          });
          imported = { type: 'har', bookmarks: res.bookmarks, state: null, categories: null };
        } else {
          const parsed = JSON.parse(text);
          imported = normalizeImportedJson(parsed);
        }

        const snapshot = ctx.getSnapshot();

        if (imported.type === 'state_only') {
          const restored = await BookmarksDB.mergeStateMap(imported.state);
          await ctx.reloadFromStorage();
          ctx.showToast(tr.t('importStateSuccess', { count: restored }), 'ok');
          closeModal();
          return;
        }

        let categories = snapshot.categories;
        if (Array.isArray(imported.categories) && imported.categories.length > 0) {
          await BookmarksDB.saveCategories(imported.categories);
          categories = await BookmarksDB.getCategories();
        }

        const classified = imported.bookmarks.map((b) => applyClassification(b, categories));

        // If web demo was showing synthetic demo data, replace it cleanly with user's imported bookmarks
        let result;
        if (snapshot.hubMode === 'web' && snapshot.dataSource === 'demo') {
          await BookmarksDB.replaceAllBookmarks(classified);
          await BookmarksDB.setMeta('data_source', 'user');
          result = { added: classified.length, total: classified.length };
        } else {
          result = await BookmarksDB.upsertBookmarks(classified);
          await BookmarksDB.setMeta('data_source', 'user');
        }

        if (imported.state) {
          await BookmarksDB.mergeStateMap(imported.state);
        }

        await ctx.reloadFromStorage();
        ctx.notifyExtensionBadge(result.total);
        ctx.showToast(tr.t('importSuccess', { added: result.added, total: result.total }), 'ok');
        closeModal();
      } catch (err) {
        progressEl.textContent = '';
        progressEl.classList.add('hidden');
        ctx.showToast(tr.t('importError', { error: err?.message || String(err) }), 'error');
      }
    }

    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener('change', () => handleFile(fileInput.files?.[0]));
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('is-dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      handleFile(e.dataTransfer?.files?.[0]);
    });

    document.getElementById('exp-bundle-btn').addEventListener('click', async () => {
      const bundle = await BookmarksDB.exportBundle({ bookmarksOnly: false });
      const fname = `x-bookmarks-hub-backup-${new Date().toISOString().slice(0, 10)}.json`;
      downloadTextFile(fname, JSON.stringify(bundle, null, 2), 'application/json');
      ctx.showToast(tr.t('toastExported', { filename: fname }), 'ok');
    });

    document.getElementById('exp-clean-btn').addEventListener('click', async () => {
      const clean = await BookmarksDB.exportBundle({ bookmarksOnly: true });
      const fname = `x-bookmarks-clean-${new Date().toISOString().slice(0, 10)}.json`;
      downloadTextFile(fname, JSON.stringify(clean, null, 2), 'application/json');
      ctx.showToast(tr.t('toastExported', { filename: fname }), 'ok');
    });

    document.getElementById('exp-md-btn').addEventListener('click', () => {
      const snap = ctx.getSnapshot();
      const catById = new Map(snap.categories.map((c) => [c.id, c]));
      const md = buildMarkdownExport(
        snap.filtered,
        snap.stateMap,
        (cid) => getCategoryDisplayName(catById.get(cid), snap.tr.lang)
      );
      const fname = `x-bookmarks-${new Date().toISOString().slice(0, 10)}.md`;
      downloadTextFile(fname, md, 'text/markdown;charset=utf-8');
      ctx.showToast(tr.t('toastExported', { filename: fname }), 'ok');
    });

    const loadDemoBtn = document.getElementById('load-demo-btn');
    if (loadDemoBtn) {
      loadDemoBtn.addEventListener('click', async () => {
        await ctx.loadDemoDataset();
        closeModal();
      });
    }

    document.getElementById('clear-local-btn').addEventListener('click', async () => {
      if (!window.confirm(tr.t('clearDataConfirm'))) return;
      await BookmarksDB.clearAll();
      await BookmarksDB.setMeta('data_source', 'user');
      await ctx.reloadFromStorage();
      ctx.notifyExtensionBadge(0);
      ctx.showToast(tr.t('clearDataDone'), 'ok');
      closeModal();
    });

    const clearAllXBtn = document.getElementById('clear-all-x-modal-btn');
    if (clearAllXBtn) {
      clearAllXBtn.addEventListener('click', () => openClearAllOnXModal());
    }
  }

  // =========================================================
  // 3. CATEGORY MANAGER MODAL (CRUD + Auto-rules)
  // =========================================================
  function openCategoriesModal(editingId = null) {
    const { categories, bookmarks, tr, getEffectiveCategoryId } = ctx.getSnapshot();
    const counts = new Map();
    for (const b of bookmarks) {
      const cid = getEffectiveCategoryId(b);
      counts.set(cid, (counts.get(cid) || 0) + 1);
    }

    const editingCat = editingId ? categories.find((c) => c.id === editingId) : null;
    let selectedColor = editingCat?.color || CATEGORY_COLOR_PALETTE[0];

    const html = `
      <form id="cat-form" class="cat-form">
        <div class="modal-section-title">${esc(editingCat ? tr.t('catEditBtn') : tr.t('catAddTitle'))}</div>
        <div class="cat-form-field">
          <label for="cat-name-input">${esc(tr.t('catNameLabel'))}</label>
          <input id="cat-name-input" type="text" required maxlength="60"
            placeholder="${esc(tr.t('catNamePlaceholder'))}"
            value="${esc(editingCat ? getCategoryDisplayName(editingCat, tr.lang) : '')}" />
        </div>
        <div class="cat-form-field">
          <label for="cat-kw-input">${esc(tr.t('catKeywordsLabel'))}</label>
          <input id="cat-kw-input" type="text"
            placeholder="${esc(tr.t('catKeywordsPlaceholder'))}"
            value="${esc(editingCat ? (editingCat.keywords || []).join(', ') : '')}" />
        </div>
        <div class="cat-form-field">
          <label for="cat-dom-input">${esc(tr.t('catDomainsLabel'))}</label>
          <input id="cat-dom-input" type="text"
            placeholder="${esc(tr.t('catDomainsPlaceholder'))}"
            value="${esc(editingCat ? (editingCat.domains || []).join(', ') : '')}" />
        </div>
        <div class="cat-form-field">
          <label>${esc(tr.t('catColorLabel'))}</label>
          <div id="cat-color-row" class="color-swatch-row">
            ${CATEGORY_COLOR_PALETTE.map((hex) => `
              <button type="button" class="color-swatch ${hex.toLowerCase() === String(selectedColor || '').toLowerCase() ? 'is-selected' : ''}"
                data-color="${safeColor(hex)}" style="background:${safeColor(hex)}" aria-label="${safeColor(hex)}"></button>
            `).join('')}
          </div>
        </div>
        <div class="cat-form-footer">
          <div>
            ${editingCat ? `<button id="cat-cancel-edit" type="button" class="btn-ghost">${esc(tr.t('catCancelBtn'))}</button>` : ''}
          </div>
          <button type="submit" class="btn-primary">${esc(editingCat ? tr.t('catSaveBtn') : tr.t('catAddBtn'))}</button>
        </div>
      </form>

      <div class="cat-manager-list">
        ${categories.map((cat) => {
          const name = getCategoryDisplayName(cat, tr.lang);
          const cnt = counts.get(cat.id) || 0;
          const kwCount = (cat.keywords || []).length;
          const domCount = (cat.domains || []).length;
          return `
            <div class="cat-row">
              <div class="cat-row-main">
                <span class="cat-dot" style="background:${safeColor(cat.color)}"></span>
                <div class="cat-row-text">
                  <span class="cat-row-name">${esc(name)} <span class="nav-count">${cnt}</span></span>
                  <span class="cat-row-meta">${cat.system
                    ? esc(tr.t('catSystemTag'))
                    : esc(tr.t('catKeywordsCount', { kw: kwCount, dom: domCount }))}</span>
                </div>
              </div>
              <div class="cat-row-actions">
                ${!cat.system ? `
                  <button type="button" class="btn-sm" data-cat-edit="${esc(cat.id)}">${esc(tr.t('catEditBtn'))}</button>
                  <button type="button" class="btn-sm btn-danger-ghost" data-cat-del="${esc(cat.id)}">${esc(tr.t('catDeleteBtn'))}</button>
                ` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>

      <div class="danger-row">
        <button id="cat-reclassify-btn" type="button" class="btn-ghost">${esc(tr.t('catReclassifyBtn'))}</button>
        <button id="cat-reset-btn" type="button" class="btn-danger-outline">${esc(tr.t('catResetDefaultsBtn'))}</button>
      </div>
    `;

    openModal(tr.t('modalCategoriesTitle'), html);

    modalBody.querySelectorAll('.color-swatch').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedColor = btn.dataset.color;
        modalBody.querySelectorAll('.color-swatch').forEach((b) => b.classList.remove('is-selected'));
        btn.classList.add('is-selected');
      });
    });

    const cancelEditBtn = document.getElementById('cat-cancel-edit');
    if (cancelEditBtn) {
      cancelEditBtn.addEventListener('click', () => openCategoriesModal(null));
    }

    document.getElementById('cat-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const nameVal = document.getElementById('cat-name-input').value.trim();
      if (!nameVal) return;
      const keywords = document.getElementById('cat-kw-input').value
        .split(',').map((s) => s.trim()).filter(Boolean);
      const domains = document.getElementById('cat-dom-input').value
        .split(',').map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]).filter(Boolean);

      const nextList = [...ctx.getSnapshot().categories];
      if (editingCat) {
        const idx = nextList.findIndex((c) => c.id === editingCat.id);
        if (idx !== -1) {
          nextList[idx] = {
            ...nextList[idx],
            customName: nameVal,
            color: selectedColor,
            keywords,
            domains
          };
        }
      } else {
        let newId = slugifyCategoryId(nameVal);
        while (nextList.some((c) => c.id === newId)) {
          newId = `${newId}-${Math.random().toString(36).slice(2, 5)}`;
        }
        const fallbackIdx = nextList.findIndex((c) => c.id === UNCATEGORIZED_ID);
        const newCat = {
          id: newId,
          labels: { en: nameVal, 'pt-BR': nameVal },
          customName: nameVal,
          color: selectedColor,
          keywords,
          domains,
          system: false
        };
        if (fallbackIdx >= 0) nextList.splice(fallbackIdx, 0, newCat);
        else nextList.push(newCat);
      }

      await BookmarksDB.saveCategories(nextList);
      await ctx.reloadFromStorage();
      openCategoriesModal(null);
    });

    modalBody.querySelectorAll('[data-cat-edit]').forEach((btn) => {
      btn.addEventListener('click', () => openCategoriesModal(btn.dataset.catEdit));
    });

    modalBody.querySelectorAll('[data-cat-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cid = btn.dataset.catDel;
        const target = ctx.getSnapshot().categories.find((c) => c.id === cid);
        if (!target || target.system) return;
        const name = getCategoryDisplayName(target, tr.lang);
        if (!window.confirm(tr.t('catDeleteConfirm', { name }))) return;

        const nextList = ctx.getSnapshot().categories.filter((c) => c.id !== cid);
        await BookmarksDB.saveCategories(nextList);

        // Reassign affected bookmarks' auto_category and manual overrides to uncategorized
        const snap = ctx.getSnapshot();
        const updatedBookmarks = snap.bookmarks.map((b) =>
          b.auto_category === cid ? { ...b, auto_category: UNCATEGORIZED_ID } : b
        );
        await BookmarksDB.replaceAllBookmarks(updatedBookmarks);

        const overriddenIds = Object.values(snap.stateMap)
          .filter((st) => st.category === cid)
          .map((st) => st.id);
        if (overriddenIds.length > 0) {
          await BookmarksDB.bulkPatchState(overriddenIds, { category: null });
        }

        await ctx.reloadFromStorage();
        openCategoriesModal(null);
      });
    });

    document.getElementById('cat-reclassify-btn').addEventListener('click', async () => {
      const snap = ctx.getSnapshot();
      const updated = snap.bookmarks.map((b) => applyClassification(b, snap.categories));
      await BookmarksDB.replaceAllBookmarks(updated);
      await ctx.reloadFromStorage();
      ctx.showToast(tr.t('catReclassifyDone', { count: updated.length }), 'ok');
      openCategoriesModal(null);
    });

    document.getElementById('cat-reset-btn').addEventListener('click', async () => {
      if (!window.confirm(tr.t('catResetConfirm'))) return;
      await BookmarksDB.saveCategories(cloneDefaultCategories());
      await ctx.reloadFromStorage();
      openCategoriesModal(null);
    });
  }

  // =========================================================
  // 4. SHORTCUTS MODAL
  // =========================================================
  function openShortcutsModal() {
    const { tr } = ctx.getSnapshot();
    const rows = [
      ['/', tr.t('shortcutSearch')],
      ['j / k', tr.t('shortcutFeedNav')],
      ['Enter', tr.t('shortcutFeedOpen')],
      ['← / →', tr.t('shortcutNav')],
      ['r', tr.t('shortcutRead')],
      ['f', tr.t('shortcutFav')],
      ['e', tr.t('shortcutArchive')],
      ['x', tr.t('shortcutOpenX')],
      ['Esc', tr.t('shortcutClose')],
      ['?', tr.t('shortcutHelp')]
    ];

    const html = `
      <table class="kbd-table">
        <tbody>
          ${rows.map(([k, desc]) => `<tr><td><kbd>${esc(k)}</kbd></td><td>${esc(desc)}</td></tr>`).join('')}
        </tbody>
      </table>
    `;
    openModal(tr.t('modalShortcutsTitle'), html);
  }

  // =========================================================
  // 5. REMOVE FROM X MODAL (Single & Sequential Bulk)
  // =========================================================
  function openRemoveFromXModal(ids) {
    const snap = ctx.getSnapshot();
    if (snap.hubMode !== 'extension') return;
    const { tr, bookmarks } = snap;
    const cleanIds = Array.from(new Set((Array.isArray(ids) ? ids : []).map((x) => String(x || '').trim()).filter(Boolean)));
    if (cleanIds.length === 0) return;

    const isSingle = cleanIds.length === 1;
    const singleBm = isSingle ? bookmarks.find((b) => b.id === cleanIds[0]) : null;
    const title = isSingle
      ? tr.t('xRemoveModalSingleTitle')
      : tr.t('xRemoveModalBulkTitle', { count: cleanIds.length });

    const previewHtml = singleBm ? `
      <div class="x-remove-preview">
        <div class="x-remove-preview-author">@${esc(singleBm.author?.handle || 'unknown')}</div>
        <div class="x-remove-preview-text">${esc((singleBm.article?.title || singleBm.text || '').slice(0, 160))}${(singleBm.text || '').length > 160 ? '…' : ''}</div>
      </div>
    ` : `
      <div class="x-remove-preview">
        <div class="x-remove-preview-text tabular-nums">${esc(tr.t('xBulkAffectedSummary', { count: cleanIds.length }))}</div>
      </div>
    `;

    const html = `
      <div id="x-remove-confirm-view" class="x-remove-stack">
        <div class="x-danger-badge">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
          <span>${esc(tr.t('xDangerBadge'))}</span>
        </div>
        <p class="x-remove-desc">${esc(isSingle ? tr.t('xRemoveSingleDesc') : tr.t('xRemoveBulkDesc', { count: cleanIds.length }))}</p>
        ${previewHtml}
        <div id="x-conn-box" class="x-conn-box"></div>
        <div class="x-checkbox-card">
          <label class="x-checkbox-row" for="x-keep-local-check">
            <input id="x-keep-local-check" type="checkbox" checked />
            <span>${esc(tr.t('xRemoveKeepLocalLabel'))}</span>
          </label>
          <div id="x-delete-local-warn" class="x-delete-local-warn hidden">${esc(tr.t('xRemoveDeleteLocalWarn'))}</div>
        </div>
        <div class="x-modal-footer">
          <button id="x-remove-cancel-btn" class="btn-pill-ghost" type="button">${esc(tr.t('xRemoveCancelBtn'))}</button>
          <button id="x-remove-confirm-btn" class="btn-danger-solid" type="button" disabled>${esc(tr.t('xRemoveConfirmBtn'))}</button>
        </div>
      </div>

      <div id="x-remove-progress-view" class="x-remove-stack hidden">
        <div class="x-progress-wrap">
          <div id="x-progress-status" class="x-remove-desc"></div>
          <div class="x-progress-track">
            <div id="x-progress-fill" class="x-progress-fill"></div>
          </div>
          <div class="x-progress-meta mono">
            <span id="x-progress-counters"></span>
            <span id="x-progress-pct">0%</span>
          </div>
        </div>
        <div id="x-progress-alert" class="danger-callout hidden"></div>
        <div id="x-failed-list" class="x-failed-list hidden"></div>
        <div class="x-modal-footer">
          <button id="x-job-cancel-btn" class="btn-danger-outline" type="button">${esc(tr.t('xRemoveCancelBtn'))}</button>
          <button id="x-job-done-btn" class="btn-primary hidden" type="button">${esc(tr.t('xRemoveDoneBtn'))}</button>
        </div>
      </div>
    `;

    openModal(title, html);

    const confirmView = document.getElementById('x-remove-confirm-view');
    const progressView = document.getElementById('x-remove-progress-view');
    const connBox = document.getElementById('x-conn-box');
    const keepCheck = document.getElementById('x-keep-local-check');
    const deleteWarn = document.getElementById('x-delete-local-warn');
    const cancelBtn = document.getElementById('x-remove-cancel-btn');
    const confirmBtn = document.getElementById('x-remove-confirm-btn');

    let connReady = false;
    mountXConnectionBox(connBox, tr, (ready) => {
      connReady = ready;
      if (confirmBtn) confirmBtn.disabled = !connReady;
    });

    keepCheck.addEventListener('change', () => {
      deleteWarn.classList.toggle('hidden', keepCheck.checked);
    });

    cancelBtn.addEventListener('click', () => closeModal());

    confirmBtn.addEventListener('click', async () => {
      if (!connReady) return;
      const keepLocal = Boolean(keepCheck.checked);

      confirmView.classList.add('hidden');
      progressView.classList.remove('hidden');
      setModalLocked(true);

      const statusEl = document.getElementById('x-progress-status');
      const fillEl = document.getElementById('x-progress-fill');
      const countersEl = document.getElementById('x-progress-counters');
      const pctEl = document.getElementById('x-progress-pct');
      const alertEl = document.getElementById('x-progress-alert');
      const failedListEl = document.getElementById('x-failed-list');
      const jobCancelBtn = document.getElementById('x-job-cancel-btn');
      const jobDoneBtn = document.getElementById('x-job-done-btn');

      statusEl.textContent = tr.t('xRemoveProgressRunning', { current: 1, total: cleanIds.length });
      countersEl.textContent = tr.t('xRemoveProgressCounters', { succeeded: 0, failed: 0 });
      pctEl.textContent = '0%';

      let currentJobId = null;
      let finished = false;

      const finishUi = async ({ phase, succeeded = 0, failed = 0, total = cleanIds.length, stopReason = null, stopError = null, succeededIds = [], failedItems = [] }) => {
        if (finished) return;
        finished = true;
        if (typeof activeModalCleanup === 'function') {
          try { activeModalCleanup(); } catch {}
          activeModalCleanup = null;
        }
        setModalLocked(false);

        const pct = total > 0 ? Math.round(((succeeded + failed) / total) * 100) : 100;
        fillEl.style.width = `${Math.min(100, pct)}%`;
        fillEl.classList.remove('is-rate-limit', 'is-done', 'is-error');
        fillEl.classList.add(phase === 'error' ? 'is-error' : 'is-done');
        pctEl.textContent = `${Math.min(100, pct)}%`;
        countersEl.textContent = tr.t('xRemoveProgressCounters', { succeeded, failed });

        if (phase === 'cancelled') {
          statusEl.textContent = tr.t('xRemoveCancelledMsg', { succeeded, total });
        } else if (phase === 'done') {
          statusEl.textContent = keepLocal
            ? tr.t('xRemoveDoneKept', { succeeded, total })
            : tr.t('xRemoveDoneDeleted', { succeeded, total });
        } else {
          statusEl.textContent = keepLocal
            ? tr.t('xRemoveDoneKept', { succeeded, total })
            : tr.t('xRemoveDoneDeleted', { succeeded, total });
        }

        if (stopReason && stopReason !== 'CANCELLED') {
          alertEl.textContent = formatXError(stopReason, stopError, tr);
          alertEl.classList.remove('hidden');
        }

        if (Array.isArray(failedItems) && failedItems.length > 0) {
          failedListEl.innerHTML = failedItems
            .map((it) => `<div><span class="mono">#${esc(it.id)}</span>: ${esc(it.error || it.code)}</div>`)
            .join('');
          failedListEl.classList.remove('hidden');
        }

        jobCancelBtn.classList.add('hidden');
        jobDoneBtn.classList.remove('hidden');

        if (typeof ctx.onXRemoveFinished === 'function') {
          await ctx.onXRemoveFinished({ succeededIds, keepLocal, allCleared: false });
        }
        if (succeeded > 0) {
          ctx.showToast(tr.t('toastRemovedFromX', { count: succeeded }), 'ok');
        }
      };

      const onProgressMsg = (msg) => {
        if (!msg || msg.type !== 'X_DELETE_PROGRESS') return;
        if (currentJobId && msg.jobId !== currentJobId) return;

        const total = Number(msg.total) || cleanIds.length;
        const processed = Number(msg.processed) || 0;
        const succeeded = Number(msg.succeeded) || 0;
        const failed = Number(msg.failed) || 0;
        const pct = total > 0 ? Math.round((processed / total) * 100) : 0;

        fillEl.style.width = `${Math.min(100, pct)}%`;
        pctEl.textContent = `${Math.min(100, pct)}%`;
        countersEl.textContent = tr.t('xRemoveProgressCounters', { succeeded, failed });

        if (msg.phase === 'rate_limited') {
          fillEl.classList.add('is-rate-limit');
          statusEl.textContent = tr.t('xRemoveProgressRateLimit', { seconds: msg.waitSeconds || 1 });
        } else if (msg.phase === 'running') {
          fillEl.classList.remove('is-rate-limit');
          statusEl.textContent = tr.t('xRemoveProgressRunning', {
            current: Math.min(processed + 1, total),
            total
          });
        } else if (msg.phase === 'done' || msg.phase === 'cancelled' || msg.phase === 'error') {
          void finishUi(msg);
        }
      };

      if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
        chrome.runtime.onMessage.addListener(onProgressMsg);
        activeModalCleanup = () => {
          try { chrome.runtime.onMessage.removeListener(onProgressMsg); } catch {}
        };
      }

      jobCancelBtn.addEventListener('click', async () => {
        jobCancelBtn.disabled = true;
        jobCancelBtn.textContent = tr.t('xRemoveCancelling');
        await sendExtMessage({ type: 'CANCEL_X_DELETE' });
      });

      jobDoneBtn.addEventListener('click', () => closeModal(true));

      const startRes = await sendExtMessage({
        type: 'START_X_DELETE_IDS',
        ids: cleanIds,
        keepLocal
      });

      if (!startRes || !startRes.ok) {
        await finishUi({
          phase: 'error',
          succeeded: 0,
          failed: 0,
          total: cleanIds.length,
          stopReason: startRes?.code || 'START_FAILED',
          stopError: startRes?.error || 'Could not start removal job.',
          succeededIds: [],
          failedItems: []
        });
        return;
      }

      currentJobId = startRes.jobId;
    });
  }

  // =========================================================
  // 6. CLEAR ALL ON X MODAL (Double Confirmation)
  // =========================================================
  function openClearAllOnXModal() {
    const snap = ctx.getSnapshot();
    if (snap.hubMode !== 'extension') return;
    const { tr } = snap;
    const confirmWord = tr.t('xClearAllConfirmWord');

    const html = `
      <div class="x-remove-stack">
        <div class="x-danger-badge">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
          <span>${esc(tr.t('xDangerBadge'))}</span>
        </div>
        <div class="danger-callout">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
          <span>${esc(tr.t('xClearAllWarning'))}</span>
        </div>

        <div id="x-clear-conn-box" class="x-conn-box"></div>

        <div class="x-checkbox-card">
          <label class="x-checkbox-row" for="x-clear-keep-local">
            <input id="x-clear-keep-local" type="checkbox" checked />
            <span>${esc(tr.t('xClearAllKeepLocalLabel'))}</span>
          </label>
          <div id="x-clear-delete-warn" class="x-delete-local-warn hidden">${esc(tr.t('xClearAllDeleteLocalWarn'))}</div>
        </div>

        <div class="x-confirm-word-box">
          <label for="x-clear-word-input">${esc(tr.t('xClearAllConfirmPrompt', { word: confirmWord }))}</label>
          <input id="x-clear-word-input" type="text" autocomplete="off" spellcheck="false" placeholder="${esc(confirmWord)}" />
        </div>

        <div id="x-clear-status" class="x-remove-desc hidden"></div>
        <div id="x-clear-error" class="danger-callout hidden"></div>

        <div class="x-modal-footer">
          <button id="x-clear-cancel-btn" class="btn-pill-ghost" type="button">${esc(tr.t('xRemoveCancelBtn'))}</button>
          <button id="x-clear-confirm-btn" class="btn-danger-solid" type="button" disabled>${esc(tr.t('xClearAllConfirmBtn'))}</button>
          <button id="x-clear-done-btn" class="btn-primary hidden" type="button">${esc(tr.t('xRemoveDoneBtn'))}</button>
        </div>
      </div>
    `;

    openModal(tr.t('xClearAllModalTitle'), html);

    const connBox = document.getElementById('x-clear-conn-box');
    const keepCheck = document.getElementById('x-clear-keep-local');
    const deleteWarn = document.getElementById('x-clear-delete-warn');
    const wordInput = document.getElementById('x-clear-word-input');
    const statusEl = document.getElementById('x-clear-status');
    const errorEl = document.getElementById('x-clear-error');
    const cancelBtn = document.getElementById('x-clear-cancel-btn');
    const confirmBtn = document.getElementById('x-clear-confirm-btn');
    const doneBtn = document.getElementById('x-clear-done-btn');

    let connReady = false;

    function syncConfirmEnabled() {
      const val = wordInput.value.trim().toUpperCase();
      const wordOk = val === 'CLEAR' || val === 'LIMPAR' || val === confirmWord.toUpperCase();
      confirmBtn.disabled = !(connReady && wordOk);
    }

    mountXConnectionBox(connBox, tr, (ready) => {
      connReady = ready;
      syncConfirmEnabled();
    });

    keepCheck.addEventListener('change', () => {
      deleteWarn.classList.toggle('hidden', keepCheck.checked);
    });
    wordInput.addEventListener('input', syncConfirmEnabled);
    cancelBtn.addEventListener('click', () => closeModal());
    doneBtn.addEventListener('click', () => closeModal(true));

    confirmBtn.addEventListener('click', async () => {
      if (confirmBtn.disabled) return;
      const keepLocal = Boolean(keepCheck.checked);
      setModalLocked(true);
      confirmBtn.disabled = true;
      cancelBtn.disabled = true;
      wordInput.disabled = true;
      keepCheck.disabled = true;
      errorEl.classList.add('hidden');
      statusEl.textContent = tr.t('xClearAllRunning');
      statusEl.classList.remove('hidden');

      const res = await sendExtMessage({
        type: 'START_X_DELETE_ALL',
        keepLocal,
        confirmToken: 'CONFIRM_CLEAR_ALL_X'
      });

      setModalLocked(false);

      if (!res || !res.ok) {
        statusEl.classList.add('hidden');
        errorEl.textContent = formatXError(res?.code, res?.error, tr);
        errorEl.classList.remove('hidden');
        cancelBtn.disabled = false;
        wordInput.disabled = false;
        keepCheck.disabled = false;
        syncConfirmEnabled();
        return;
      }

      statusEl.textContent = keepLocal
        ? tr.t('xClearAllDoneKept', { count: res.localAffected ?? 0 })
        : tr.t('xClearAllDoneDeleted', { count: res.localAffected ?? 0 });
      cancelBtn.classList.add('hidden');
      confirmBtn.classList.add('hidden');
      doneBtn.classList.remove('hidden');

      if (typeof ctx.onXRemoveFinished === 'function') {
        await ctx.onXRemoveFinished({ allCleared: true, keepLocal });
      }
      ctx.showToast(tr.t('toastClearedAllX'), 'ok');
    });
  }

  return {
    openStatsModal,
    openImportExportModal,
    openCategoriesModal,
    openShortcutsModal,
    openRemoveFromXModal,
    openClearAllOnXModal,
    closeModal
  };
}
