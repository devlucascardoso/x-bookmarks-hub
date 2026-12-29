# verso — Local Bookmarks for X

**Your X bookmarks, finally readable.** Local-first library to triage, read, and organize everything you saved — built as a **CSP-proof Manifest V3 Chrome/Brave/Edge extension** paired with a **100% client-side Static Web Demo**.

Zero paid X API keys, zero cloud accounts, zero telemetry, and zero userscript CSP errors.

---

## Live Web Demo

Try it directly in your browser (preloaded with 34 synthetic dev bookmarks — or drop your own `.har` / `.json` file processed 100% locally):

👉 **GitHub Pages Demo:** [devlucascardoso.github.io/x-bookmarks-hub](https://devlucascardoso.github.io/x-bookmarks-hub/)

[![verso — Light-first local library for X bookmarks showing organic categories, quick flags, search bar, and editorial cards](./docs/screenshots/demo-light.png)](https://devlucascardoso.github.io/x-bookmarks-hub/)

<details>
<summary>Warm Graphite Dark theme preview</summary>

[![verso — Warm Graphite Dark theme preview](./docs/screenshots/demo-dark.png)](https://devlucascardoso.github.io/x-bookmarks-hub/)

</details>

---

## Why MV3 `"world": "MAIN"` instead of a Userscript?

Userscript-based exporters (Violentmonkey / Tampermonkey) inject inline `<script>` elements into `x.com` to intercept `XMLHttpRequest` / `fetch`. Because X enforces a strict **Content Security Policy (CSP)**, injected userscripts frequently fail with `Wrong execution context detected` and capture `0` bookmarks.

**verso** (`x-bookmarks-hub`) solves this cleanly at the browser engine level:

```mermaid
flowchart LR
  X["x.com/i/bookmarks (User scrolls normally)"] --> MAIN["main-hook.js (MV3 world: MAIN, CSP-proof)"]
  MAIN -- "window.postMessage (same-origin, body only)" --> ISO["content-bridge.js (MV3 world: ISOLATED)"]
  ISO -- "chrome.runtime.sendMessage" --> SW["background.js (Service Worker)"]
  SW --> IDB[("IndexedDB (chrome-extension:// origin)")]
  IDB <--> HUB["verso UI (hub.html / popup.html)"]
```

- **CSP-proof:** MV3 static content scripts with `"world": "MAIN"` run through Chromium's native loader at `document_start`, unaffected by X's CSP nonces.
- **100% passive capture:** Zero automated scrolling and zero extra API calls — no rate-limit or account-ban risk.
- **Zero extra permissions:** `"permissions": []` in `manifest.json`, scoped exclusively to `x.com` and `twitter.com`.
- **Single source of truth:** Zero dependencies, bundled offline `Geist` typography, unminified ES Modules — audit the entire extension in under 5 minutes.

---

## Key Features

- **Passive MV3 Capture + `.har` / `.json` Import:** Accumulate bookmarks incrementally as you scroll X, or bulk-import a large backlog via DevTools `Export HAR` (cookies and headers are discarded in memory).
- **Instant Multi-Term Search & Triage:** Accent-insensitive full-text search (`/`) with XSS-safe `<mark>` highlighting across tweet text, long posts (`note_tweet`), X Articles, quoted tweets, links, authors, and personal notes.
- **Editable Organic Categories:** Preconfigured with 7 dev-first categories (`AI & Agents`, `Dev & Engineering`, `Frontend & UI/UX`, `Tools & Resources`, `Product, SaaS & Growth`, `Career & Learning`, `Media, Essays & Culture`) + full CRUD modal to create, rename, recolor, define keyword/domain rules, delete, and re-run auto-classification without overwriting manual overrides.
- **Editorial Reader & Fast Triage:** Light-first default + Warm Graphite Dark theme (synced with the extension popup), Cards + Compact List views, `J / K` keyboard focus, floating pill bulk actions, Read / Favorite / Archive status, custom tags, auto-saved notes, inline video/GIF playback, photo lightbox, statistics dashboard, and keyboard shortcuts (`/`, `j/k`, `Enter`, `←/→`, `r`, `f`, `e`, `x`, `Esc`, `?`).
- **On-Demand Removal from X (Extension):** Unbookmark a single post from the reader's `⋯` menu, remove selected posts in bulk (sequential queue with randomized jitter, automatic rate-limit pause, and cancellation), or clear all bookmarks on X (with double confirmation) — all through your signed-in `x.com` tab while keeping `"permissions": []`. Local copies are preserved by default with a `Removed from X` badge and triage filter (or optionally deleted locally too).
- **Bilingual UI (`EN / PT-BR`):** Auto-detects browser locale with one-click switching.
- **Portable Exports:** Export full backups (`.json`), clean bookmarks-only (`.json`), or filtered Markdown digests (`.md`).

---

## Quick Start

### Option 1 — Install MV3 Extension (Chrome / Brave / Edge)

1. Download `x-bookmarks-hub-extension-v0.3.0.zip` from **GitHub Releases** (or build from source with `npm run build`).
2. Extract the archive.
3. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and select the extracted folder (`dist/extension/`).
4. Open [x.com/i/bookmarks](https://x.com/i/bookmarks) and scroll — the badge counter updates automatically. Click the extension icon → **Open library**.

### Option 2 — Import a Large Backlog via DevTools HAR (No Extension Required)

1. Open [x.com/i/bookmarks](https://x.com/i/bookmarks) → press `F12` → **Network** tab → reload and scroll through your bookmarks.
2. Right-click any request → **Save all as HAR with content**.
3. Drop the `.har` file into verso's **Import / Export** modal — or for massive files (>150 MB), convert locally with the zero-deps CLI:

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
│   ├── categorizer.js     # Editable dev-first presets, organic palette & auto-tags
│   ├── storage.js         # IndexedDB adapter (Extension Service Worker + Hub + Web Demo)
│   └── i18n.js            # Lightweight EN / PT-BR dictionary with locale auto-detection
├── ui/
│   ├── hub-template.html  # Single HTML template compiled for Extension & Web targets
│   ├── tokens.css         # Light-first & Warm Graphite Dark tokens + offline Geist @font-face
│   ├── theme-init.js      # CSP-safe early theme bootstrapper shared by Hub & Popup
│   ├── styles.css         # Tactile editorial surface stylesheet (desktop + mobile)
│   ├── favicon.svg        # Matching verso vector icon
│   ├── fonts/             # Bundled Geist (400 / 500 / 600) .woff2 fonts (~75 KB)
│   ├── helpers.js         # XSS-safe escaping, URL protocol validation, highlight & MD export
│   ├── modals.js          # Stats, Import/Export (.har/.json), Category CRUD, Shortcuts & X Removal
│   └── app.js             # Main verso UI controller (zero inline handlers)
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
│   └── generate-icons.mjs # Pure-Node Oklab PNG icon generator
├── tests/                 # Node.js built-in test runner (node --test)
├── PRIVACY.md             # 100% local privacy policy (Chrome Web Store ready)
└── LICENSE                # MIT
```

---

## Development & Testing

Requires **Node.js 20+** (zero `npm install` needed).

```bash
# Run unit & build integrity tests
npm test

# Build dist/extension/, dist/web/, and dist/x-bookmarks-hub-extension-v0.3.0.zip
npm run build
```

---

## Security & Privacy

- All bookmark data, notes, and custom categories stay 100% inside local `IndexedDB`.
- Strict XSS mitigation: every dynamic string is HTML-escaped and every external link/media URL is validated against `http:` / `https:` protocols.
- Strict MV3 CSP compliance: zero `eval`, zero inline scripts, zero inline event handlers, zero remote font requests.
- See [PRIVACY.md](./PRIVACY.md) for the full policy.

---

## License

[MIT](./LICENSE) © 2026 Lucas Cardoso
