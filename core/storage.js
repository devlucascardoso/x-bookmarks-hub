/**
 * core/storage.js
 * Unified IndexedDB storage engine for MV3 Extension (Service Worker + Hub + Popup) and Static Web Demo.
 * Zero dependencies; handles tens of thousands of bookmarks cleanly without localStorage quota limits.
 */

import { cloneDefaultCategories, normalizeCategoryColor, UNCATEGORIZED_ID } from './categorizer.js';
import { SCHEMA_NAME, SCHEMA_VERSION } from './parser.js';

const DB_NAME = 'x-bookmarks-hub-db';
const DB_VERSION = 1;

const STORE_BOOKMARKS = 'bookmarks';
const STORE_STATE = 'state';
const STORE_META = 'meta';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = ev.target.result;
      if (!db.objectStoreNames.contains(STORE_BOOKMARKS)) {
        db.createObjectStore(STORE_BOOKMARKS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_STATE)) {
        db.createObjectStore(STORE_STATE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open IndexedDB'));
    };
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

export const BookmarksDB = {
  async getAllBookmarks() {
    const db = await openDB();
    const tx = db.transaction(STORE_BOOKMARKS, 'readonly');
    const items = await reqPromise(tx.objectStore(STORE_BOOKMARKS).getAll());
    items.sort((a, b) => (a.saved_order || 0) - (b.saved_order || 0));
    return items;
  },

  async countBookmarks() {
    const db = await openDB();
    const tx = db.transaction(STORE_BOOKMARKS, 'readonly');
    return reqPromise(tx.objectStore(STORE_BOOKMARKS).count());
  },

  async upsertBookmarks(incoming) {
    if (!Array.isArray(incoming) || incoming.length === 0) {
      const total = await this.countBookmarks();
      return { added: 0, updated: 0, total };
    }
    const db = await openDB();
    const tx = db.transaction([STORE_BOOKMARKS, STORE_META], 'readwrite');
    const store = tx.objectStore(STORE_BOOKMARKS);
    const metaStore = tx.objectStore(STORE_META);

    const existingAll = await reqPromise(store.getAll());
    const existingMap = new Map(existingAll.map((b) => [b.id, b]));
    let maxOrder = existingAll.reduce((m, b) => Math.max(m, Number(b.saved_order) || 0), 0);

    let added = 0;
    let updated = 0;
    const nowIso = new Date().toISOString();

    for (const item of incoming) {
      if (!item || !item.id) continue;
      const prev = existingMap.get(item.id);
      if (prev) {
        // Keep original saved_order & captured_at, refresh mutable metrics/text/auto classification
        const merged = {
          ...prev,
          ...item,
          saved_order: prev.saved_order || item.saved_order || ++maxOrder,
          captured_at: prev.captured_at || item.captured_at || nowIso
        };
        store.put(merged);
        existingMap.set(item.id, merged);
        updated++;
      } else {
        maxOrder += 1;
        const fresh = {
          ...item,
          saved_order: maxOrder,
          captured_at: item.captured_at || nowIso
        };
        store.put(fresh);
        existingMap.set(item.id, fresh);
        added++;
      }
    }

    const total = existingMap.size;
    if (added > 0 || updated > 0) {
      metaStore.put({
        key: 'capture_stats',
        value: { lastCapturedAt: nowIso, totalCaptured: total }
      });
    }

    await txDone(tx);
    return { added, updated, total };
  },

  async replaceAllBookmarks(items) {
    const db = await openDB();
    const tx = db.transaction(STORE_BOOKMARKS, 'readwrite');
    const store = tx.objectStore(STORE_BOOKMARKS);
    store.clear();
    const nowIso = new Date().toISOString();
    for (let i = 0; i < items.length; i++) {
      const b = items[i];
      if (!b || !b.id) continue;
      store.put({
        ...b,
        saved_order: Number(b.saved_order) || i + 1,
        captured_at: b.captured_at || nowIso
      });
    }
    await txDone(tx);
    return items.length;
  },

  async deleteBookmarks(ids) {
    const cleanIds = Array.from(new Set((Array.isArray(ids) ? ids : []).map((x) => String(x || '').trim()).filter(Boolean)));
    if (cleanIds.length === 0) {
      return { deleted: 0, total: await this.countBookmarks() };
    }
    const db = await openDB();
    const tx = db.transaction([STORE_BOOKMARKS, STORE_STATE, STORE_META], 'readwrite');
    const bmStore = tx.objectStore(STORE_BOOKMARKS);
    const stStore = tx.objectStore(STORE_STATE);
    const metaStore = tx.objectStore(STORE_META);

    let deleted = 0;
    for (const id of cleanIds) {
      const existing = await reqPromise(bmStore.get(id));
      if (existing) {
        bmStore.delete(id);
        deleted++;
      }
      stStore.delete(id);
    }

    const total = await reqPromise(bmStore.count());
    const prevStats = await reqPromise(metaStore.get('capture_stats'));
    if (prevStats && prevStats.value) {
      metaStore.put({
        key: 'capture_stats',
        value: { ...prevStats.value, totalCaptured: total }
      });
    }

    await txDone(tx);
    return { deleted, total };
  },

  async getAllState() {
    const db = await openDB();
    const tx = db.transaction(STORE_STATE, 'readonly');
    const rows = await reqPromise(tx.objectStore(STORE_STATE).getAll());
    const map = {};
    for (const r of rows) {
      if (r && r.id) map[r.id] = r;
    }
    return map;
  },

  async patchState(id, patch) {
    const db = await openDB();
    const tx = db.transaction(STORE_STATE, 'readwrite');
    const store = tx.objectStore(STORE_STATE);
    const prev = (await reqPromise(store.get(id))) || { id };
    const next = {
      ...prev,
      ...patch,
      id,
      updated_at: new Date().toISOString()
    };
    if (next.category === null || next.category === '') delete next.category;
    if (Array.isArray(next.tags)) {
      next.tags = Array.from(new Set(next.tags.map((t) => String(t).trim()).filter(Boolean)));
      if (next.tags.length === 0) delete next.tags;
    }
    if (typeof next.note === 'string' && !next.note.trim()) delete next.note;

    store.put(next);
    await txDone(tx);
    return next;
  },

  async bulkPatchState(ids, patch) {
    const db = await openDB();
    const tx = db.transaction(STORE_STATE, 'readwrite');
    const store = tx.objectStore(STORE_STATE);
    const nowIso = new Date().toISOString();
    const results = [];

    for (const id of ids) {
      const prev = (await reqPromise(store.get(id))) || { id };
      const next = { ...prev, ...patch, id, updated_at: nowIso };
      if (next.category === null || next.category === '') delete next.category;
      store.put(next);
      results.push(next);
    }

    await txDone(tx);
    return results;
  },

  async mergeStateMap(stateMap) {
    if (!stateMap || typeof stateMap !== 'object') return 0;
    const db = await openDB();
    const tx = db.transaction(STORE_STATE, 'readwrite');
    const store = tx.objectStore(STORE_STATE);
    let count = 0;

    for (const [id, entry] of Object.entries(stateMap)) {
      if (!entry || typeof entry !== 'object') continue;
      const prev = (await reqPromise(store.get(id))) || { id };
      const clean = {
        ...prev,
        id: String(id),
        read: Boolean(entry.read ?? prev.read),
        favorite: Boolean(entry.favorite ?? prev.favorite),
        archived: Boolean(entry.archived ?? prev.archived),
        updated_at: entry.updated_at || new Date().toISOString()
      };
      if (entry.category) clean.category = String(entry.category);
      else if (prev.category) clean.category = prev.category;
      if (typeof entry.note === 'string' && entry.note.trim()) clean.note = entry.note;
      else if (prev.note) clean.note = prev.note;
      if (Array.isArray(entry.tags) && entry.tags.length) {
        clean.tags = Array.from(new Set([...(prev.tags || []), ...entry.tags.map((t) => String(t).trim()).filter(Boolean)]));
      }
      if (entry.removed_from_x ?? prev.removed_from_x) {
        clean.removed_from_x = true;
        clean.removed_from_x_at = entry.removed_from_x_at || prev.removed_from_x_at || clean.updated_at;
      }
      store.put(clean);
      count++;
    }

    await txDone(tx);
    return count;
  },

  async getMeta(key, fallback = null) {
    const db = await openDB();
    const tx = db.transaction(STORE_META, 'readonly');
    const row = await reqPromise(tx.objectStore(STORE_META).get(key));
    return row ? row.value : fallback;
  },

  async setMeta(key, value) {
    const db = await openDB();
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put({ key, value });
    await txDone(tx);
    return value;
  },

  async getCategories() {
    const stored = await this.getMeta('categories', null);
    if (Array.isArray(stored) && stored.length > 0) {
      let migrated = false;
      const list = stored.map((c) => {
        if (!c || typeof c !== 'object') return c;
        const normalized = normalizeCategoryColor(c.color);
        if (normalized !== c.color) {
          migrated = true;
          return { ...c, color: normalized };
        }
        return c;
      });
      const hasFallback = list.some((c) => c && c.id === UNCATEGORIZED_ID);
      if (!hasFallback) {
        const defaults = cloneDefaultCategories();
        const fb = defaults.find((c) => c.id === UNCATEGORIZED_ID);
        if (fb) {
          list.push(fb);
          migrated = true;
        }
      }
      if (migrated) {
        await this.setMeta('categories', list);
      }
      return list;
    }
    const defaults = cloneDefaultCategories();
    await this.setMeta('categories', defaults);
    return defaults;
  },

  async saveCategories(categories) {
    const raw = Array.isArray(categories) ? categories : cloneDefaultCategories();
    const list = raw.map((c) => (c && typeof c === 'object' ? { ...c, color: normalizeCategoryColor(c.color) } : c));
    const hasFallback = list.some((c) => c && c.id === UNCATEGORIZED_ID);
    if (!hasFallback) {
      const defaults = cloneDefaultCategories();
      const fb = defaults.find((c) => c.id === UNCATEGORIZED_ID);
      if (fb) list.push(fb);
    }
    return this.setMeta('categories', list);
  },

  async getSummary() {
    const [bookmarks, stateMap, captureStats, hookStatus] = await Promise.all([
      this.getAllBookmarks(),
      this.getAllState(),
      this.getMeta('capture_stats', null),
      this.getMeta('hook_status', null)
    ]);
    let readCount = 0;
    let archivedCount = 0;
    let removedFromXCount = 0;
    for (const b of bookmarks) {
      const st = stateMap[b.id];
      if (st?.read) readCount++;
      if (st?.archived) archivedCount++;
      if (st?.removed_from_x) removedFromXCount++;
    }
    return {
      total: bookmarks.length,
      readCount,
      unreadCount: Math.max(0, bookmarks.length - readCount - archivedCount),
      removedFromXCount,
      lastCapturedAt: captureStats?.lastCapturedAt || null,
      hookReadyAt: hookStatus?.lastReadyAt || null
    };
  },

  async exportBundle({ bookmarksOnly = false } = {}) {
    const bookmarks = await this.getAllBookmarks();
    if (bookmarksOnly) {
      return bookmarks;
    }
    const [state, categories, settings] = await Promise.all([
      this.getAllState(),
      this.getCategories(),
      this.getMeta('settings', {})
    ]);
    return {
      schema: SCHEMA_NAME,
      version: SCHEMA_VERSION,
      exported_at: new Date().toISOString(),
      total_bookmarks: bookmarks.length,
      bookmarks,
      state,
      categories,
      settings
    };
  },

  async clearAll() {
    const db = await openDB();
    const tx = db.transaction([STORE_BOOKMARKS, STORE_STATE, STORE_META], 'readwrite');
    tx.objectStore(STORE_BOOKMARKS).clear();
    tx.objectStore(STORE_STATE).clear();
    tx.objectStore(STORE_META).clear();
    await txDone(tx);
  }
};
