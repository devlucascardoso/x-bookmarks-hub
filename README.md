# Bookmarks Hub for X

**Local-first, zero-dependency X (Twitter) Bookmarks organizer** — built as a **CSP-proof Manifest V3 Chrome/Brave/Edge extension** paired with a **100% client-side Static Web Demo**.

Turn thousands of buried X bookmarks into an instant, searchable, categorized knowledge hub without paid X API keys, without cloud accounts, and without userscript CSP errors.

---

## Live Web Demo

Try it directly in your browser (preloaded with 34 synthetic dev bookmarks — or drag & drop your own `.har` / `.json` file processed 100% locally):

👉 **GitHub Pages Demo:** [devlucascardoso.github.io/x-bookmarks-hub](https://devlucascardoso.github.io/x-bookmarks-hub/)

[![Bookmarks Hub for X — Live Web Demo showing categories, auto-tags, search bar, and bookmark cards](./docs/screenshots/demo-dark.png)](https://devlucascardoso.github.io/x-bookmarks-hub/)

---

## Why MV3 `"world": "MAIN"` instead of a Userscript?

Userscript-based exporters (Violentmonkey / Tampermonkey) inject inline `<script>` elements into `x.com` to intercept `XMLHttpRequest` / `fetch`. Because X enforces a strict **Content Security Policy (CSP)**, injected userscripts frequently fail with `Wrong execution context detected` and capture `0` bookmarks.

**Bookmarks Hub for X** solves this cleanly at the browser engine level:

```mermaid
flowchart LR
  X["x.com/i/bookmarks (User scrolls normally)"] --> MAIN["main-hook.js (MV3 world: MAIN, CSP-proof)"]
  MAIN -- "window.postMessage (same-origin, body only)" --> ISO["content-bridge.js (MV3 world: ISOLATED)"]
  ISO -- "chrome.runtime.sendMessage" --> SW["background.js (Service Worker)"]
  SW --> IDB[("IndexedDB (chrome-extension:// origin)")]
  IDB <--> HUB["Bookmarks Hub UI (hub.html / popup.html)"]
```

- **CSP-proof:** MV3 static content scripts with `"world": "MAIN"` run through Chromium's native loader at `document_start`, completely unaffected by X's CSP nonces.
- **100% passive capture:** Zero automated scrolling and zero extra API calls — no rate-limit or account-ban risk.
- **Zero extra permissions:** `"permissions": []` in `manifest.json`, scoped exclusively to `x.com` and `twitter.com`.
- **Single source of truth:** Zero dependencies, unminified ES Modules — audit the entire extension in under 5 minutes.

---

## Key Features

- **Passive MV3 Capture + `.har` / `.json` Import:** Accumulate bookmarks incrementally as you scroll X, or bulk-import a huge backlog via DevTools `Export HAR` (cookies/headers are discarded in memory).
- **Instant Multi-Term Search:** Accent-insensitive full-text search (`/`) with XSS-safe `<mark>` highlighting across tweet text, long posts (`note_tweet`), X Articles, quoted tweets, links, authors, and personal notes.
- **Editable Dev-First Categories:** Comes preconfigured with 7 dev-first categories (`AI & Agents`, `Dev & Engineering`, `Frontend & UI/UX`, `Tools & Resources`, `Product, SaaS & Growth`, `Career & Learning`, `Media, Essays & Culture`) + full CRUD modal to create, rename, recolor, define keyword/domain rules, delete, and re-run auto-classification without overwriting manual overrides.
- **Rich Triage & Reader Drawer:** Cards + Compact List views, bulk actions, Read / Favorite / Archive status, custom tags, auto-saved notes, inline video/GIF playback, photo lightbox, statistics dashboard, and keyboard navigation (`←/→`, `r`, `f`, `e`, `x`, `Esc`, `?`).
- **On-Demand Removal from X (Extension):** Unbookmark a single post in the reader, remove selected posts in bulk (sequential queue with randomized jitter, automatic rate-limit pause, and cancellation), or clear all bookmarks on X (with double confirmation) — all through your signed-in `x.com` tab while keeping `"permissions": []`. Local Hub copies are preserved by default with a `Removed from X` badge and triage filter (or optionally deleted locally too).
- **Bilingual UI (`EN / PT-BR`):** Auto-detects browser locale with an instant one-click header toggle, plus Dark & Light themes.
- **Portable Exports:** Export full backups (`.json`), clean bookmarks-only (`.json`), or filtered Markdown digests (`.md`).

---

## Quick Start

### Option 1 — Install MV3 Extension (Chrome / Brave / Edge)

1. Download `x-bookmarks-hub-extension-v0.2.0.zip` from **GitHub Releases** (or build from source with `npm run build`).
2. Extract the archive.
3. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and select the extracted folder (`dist/extension/`).
4. Open [x.com/i/bookmarks](https://x.com/i/bookmarks) and scroll — the badge counter updates automatically. Click the extension icon → **Open Bookmarks Hub**.

### Option 2 — Import a Large Backlog via DevTools HAR (No Extension Required)

1. Open [x.com/i/bookmarks](https://x.com/i/bookmarks) → press `F12` → **Network** tab → reload and scroll through your bookmarks.
2. Right-click any request → **Save all as HAR with content**.
3. Drop the `.har` file into the Hub's **Import / Export** modal — or for massive files (>150 MB), convert locally with the zero-deps CLI:

```bash
node scripts/parse-har-cli.mjs path/to/x.com.har --out clean-bookmarks.json
```

4. Delete the raw `.har` file afterwards (it contains session cookies; the extracted JSON does not).

---

## Architecture

```text
x-bookmarks-hub/
├── core/
│   ├── parser.js          # X GraphQL BookmarkTimeline (v2/folders/search), .har & JSON parser
│   ├── categorizer.js     # Editable dev-first presets, keyword/domain matcher & auto-tags
│   ├── storage.js         # IndexedDB adapter (Extension Service Worker + Hub + Web Demo)
│   └── i18n.js            # Lightweight EN / PT-BR dictionary with locale auto-detection
├── ui/
│   ├── hub-template.html  # Single HTML template compiled for Extension & Web targets
│   ├── styles.css         # Dark & Light design system (responsive desktop + mobile)
│   ├── helpers.js         # XSS-safe escaping, URL protocol validation, highlight & MD export
│   ├── modals.js          # Stats, Import/Export (.har/.json), Category CRUD, Shortcuts
│   └── app.js             # Main Bookmarks Hub controller (zero inline handlers)
├── extension/             # Chromium Manifest V3 target (permissions: [])
│   ├── manifest.json
│   ├── main-hook.js       # world: MAIN passive observer + on-demand X GraphQL delete
│   ├── content-bridge.js  # world: ISOLATED bidirectional postMessage bridge
│   ├── background.js      # ES Module Service Worker owning IndexedDB, badge & delete jobs
│   ├── x-delete-queue.js  # Sequential rate-limit-aware batch removal queue
│   ├── popup.{html,css,js}
│   └── icons/
├── web/
│   └── demo-data.json     # 34 synthetic dev bookmarks (inline SVG avatars, zero external deps)
├── scripts/
│   ├── build-dist.mjs     # Zero-deps packager -> dist/extension/, dist/web/, release .zip
│   ├── parse-har-cli.mjs  # Zero-deps Node CLI fallback for massive .har files
│   └── generate-icons.mjs # Pure-Node PNG icon generator
├── tests/                 # Node.js built-in test runner (node --test)
├── PRIVACY.md             # 100% local privacy policy (Chrome Web Store ready)
└── LICENSE                # MIT
```

---

## Development & Testing

Requires **Node.js 20+** (zero `npm install` needed!).

```bash
# Run unit & build integrity tests
npm test

# Build dist/extension/, dist/web/, and dist/x-bookmarks-hub-extension-v0.2.0.zip
npm run build
```

---

## Security & Privacy

- All bookmark data, notes, and custom categories stay 100% inside local `IndexedDB`.
- Strict XSS mitigation: every dynamic string is HTML-escaped and every external link/media URL is validated against `http:` / `https:` protocols.
- Strict MV3 CSP compliance: zero `eval`, zero inline scripts, zero inline event handlers.
- See [PRIVACY.md](./PRIVACY.md) for the full policy.

---

## License

[MIT](./LICENSE) © 2026 Lucas Cardoso
