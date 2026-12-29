# Privacy Policy — verso (Local Bookmarks for X)

**Last updated:** December 28, 2026

**verso — Local Bookmarks for X** (`x-bookmarks-hub`) is designed as a **100% local-first, zero-telemetry** tool.

## 1. Data Collection & Telemetry
- We do **not** collect, transmit, sell, or share any personal data, browsing history, bookmarks, analytics, or crash reports.
- The extension and Web Demo make **zero network requests** to third-party servers or analytics endpoints.

## 2. How Passive Bookmark Capture Works
- In the browser extension, a minimal content script running in Chromium MV3 `"world": "MAIN"` passively observes bookmark GraphQL responses and initial SSR hydration payloads that **you already load** while opening or scrolling `x.com/i/bookmarks` (or `x.com/i/history`).
- Passive capture never sends extra requests to X, never automates scrolling, and never stores cookies, `Authorization` headers, or CSRF tokens.
- Only public bookmark metadata (tweet ID, author handle/name, text, links, media URLs, and public counters) is extracted and saved to your browser's local `IndexedDB`.

## 3. Optional On-Demand Bookmark Removal on X
- Removal from X is strictly **opt-in and user-initiated**: the extension only sends `DeleteBookmark` or `BookmarksAllDelete` GraphQL requests to `x.com` / `twitter.com` when you explicitly click **Remove from X** (single/bulk) or **Clear all on X** and confirm the dialog.
- These requests run inside your already-open `x.com` tab (same-origin `credentials: "include"`), reading your `ct0` CSRF cookie and X's public web client headers strictly in volatile page memory (RAM) for the duration of the request.
- Session tokens, cookies, and headers are **never** written to `IndexedDB`, `localStorage`, or disk, and are **never** transmitted to any domain other than `x.com` / `twitter.com`.
- Bulk removals run sequentially (one item at a time) with randomized pacing, automatic rate-limit pause, and instant cancellation. By default, your local copies remain saved in the Hub with a `Removed from X` badge unless you explicitly uncheck that option.

## 4. Importing `.har` Files
- Browser DevTools `.har` exports contain your session `Cookie` and `Authorization` headers.
- When you import a `.har` file in the Web Demo, extension Hub, or CLI (`scripts/parse-har-cli.mjs`), the file is parsed strictly in local memory. Only bookmark tweet payloads are extracted; all HTTP headers, cookies, and tokens are immediately discarded and never persisted.
- You should delete raw `.har` files after converting or importing them.

## 5. Permissions (Manifest V3)
- `permissions`: `[]` (no `tabs`, `cookies`, `webRequest`, or `<all_urls>` permissions).
- Content scripts are statically scoped solely to `https://x.com/*`, `https://twitter.com/*`, `https://mobile.x.com/*`, and `https://mobile.twitter.com/*`.

## 6. Data Control & Deletion
- All data stays inside your browser's local `IndexedDB` under your control.
- You can export a clean JSON/Markdown copy or permanently erase all local data at any time via **Import / Export → Clear all local data** (or by uninstalling the extension).
