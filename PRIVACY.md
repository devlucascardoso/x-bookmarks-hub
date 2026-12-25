# Privacy Policy — Bookmarks Hub for X

**Last updated:** December 25, 2026

Bookmarks Hub for X is designed as a **100% local-first, zero-telemetry** tool.

## 1. Data Collection & Telemetry
- We do **not** collect, transmit, sell, or share any personal data, browsing history, bookmarks, analytics, or crash reports.
- The extension and Web Demo make **zero network requests** to third-party servers or analytics endpoints.

## 2. How Bookmark Capture Works
- In the browser extension, a minimal content script running in Chromium MV3 `"world": "MAIN"` passively observes bookmark GraphQL responses and initial SSR hydration payloads that **you already load** while opening or scrolling `x.com/i/bookmarks` (or `x.com/i/history`).
- It never sends extra requests to X, never automates scrolling, and never reads or stores cookies, `Authorization` headers, or CSRF tokens.
- Only public bookmark metadata (tweet ID, author handle/name, text, links, media URLs, and public counters) is extracted and saved to your browser's local `IndexedDB`.

## 3. Importing `.har` Files
- Browser DevTools `.har` exports contain your session `Cookie` and `Authorization` headers.
- When you import a `.har` file in the Web Demo, extension Hub, or CLI (`scripts/parse-har-cli.mjs`), the file is parsed strictly in local memory. Only bookmark tweet payloads are extracted; all HTTP headers, cookies, and tokens are immediately discarded and never persisted.
- You should delete raw `.har` files after converting or importing them.

## 4. Permissions (Manifest V3)
- `permissions`: `[]` (no `tabs`, `cookies`, `webRequest`, or `<all_urls>` permissions).
- Content scripts are statically scoped solely to `https://x.com/*`, `https://twitter.com/*`, `https://mobile.x.com/*`, and `https://mobile.twitter.com/*`.

## 5. Data Control & Deletion
- All data stays inside your browser's local `IndexedDB` under your control.
- You can export a clean JSON/Markdown copy or permanently erase all local data at any time via **Import / Export → Clear all local data** (or by uninstalling the extension).
