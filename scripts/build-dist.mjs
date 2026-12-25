/**
 * scripts/build-dist.mjs
 * Zero-dependency packager for x-bookmarks-hub.
 * Builds:
 *  - dist/extension/  (self-contained MV3 extension ready for "Load unpacked")
 *  - dist/web/        (static Demo Web ready for GitHub Pages)
 *  - dist/x-bookmarks-hub-extension-v<version>.zip (for GitHub Releases)
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const DIST_EXT = path.join(DIST, 'extension');
const DIST_WEB = path.join(DIST, 'web');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version || '0.1.0';

function cleanDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

function renderHubHtml(mode) {
  const tpl = fs.readFileSync(path.join(ROOT, 'ui', 'hub-template.html'), 'utf8');
  return tpl.replace(/__HUB_MODE__/g, mode);
}

// =========================================================
// Pure zero-dependency PKZIP creator (works on Windows/macOS/Linux)
// =========================================================
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFiles(baseDir, relPrefix = '') {
  const results = [];
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    const full = path.join(baseDir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, rel));
    } else {
      results.push({ full, rel });
    }
  }
  return results.sort((a, b) => a.rel.localeCompare(b.rel));
}

function createZipBuffer(sourceDir) {
  const files = collectFiles(sourceDir);
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  // Fixed DOS timestamp for reproducible archives (2026-01-01 00:00:00)
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const { full, rel } of files) {
    const raw = fs.readFileSync(full);
    const nameBuf = Buffer.from(rel, 'utf8');
    const crc = crc32(raw);
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? compressed : raw;

    // Local file header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localChunks.push(lfh, nameBuf, payload);

    // Central directory header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4); // version made by
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0x0800, 8); // UTF-8 flag
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralChunks.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

// 1. Build dist/extension/
cleanDir(DIST_EXT);
copyDir(path.join(ROOT, 'extension'), DIST_EXT);
copyDir(path.join(ROOT, 'core'), path.join(DIST_EXT, 'core'));
copyDir(path.join(ROOT, 'ui'), path.join(DIST_EXT, 'ui'));
fs.rmSync(path.join(DIST_EXT, 'ui', 'hub-template.html'), { force: true });
fs.writeFileSync(path.join(DIST_EXT, 'hub.html'), renderHubHtml('extension'), 'utf8');

// 2. Build dist/web/
cleanDir(DIST_WEB);
copyDir(path.join(ROOT, 'web'), DIST_WEB);
copyDir(path.join(ROOT, 'core'), path.join(DIST_WEB, 'core'));
copyDir(path.join(ROOT, 'ui'), path.join(DIST_WEB, 'ui'));
fs.rmSync(path.join(DIST_WEB, 'ui', 'hub-template.html'), { force: true });
fs.writeFileSync(path.join(DIST_WEB, 'index.html'), renderHubHtml('web'), 'utf8');
fs.writeFileSync(path.join(DIST_WEB, '.nojekyll'), '', 'utf8');

// 3. Zip dist/extension/ -> dist/x-bookmarks-hub-extension-v<version>.zip
const zipName = `x-bookmarks-hub-extension-v${version}.zip`;
const zipPath = path.join(DIST, zipName);
const zipBuf = createZipBuffer(DIST_EXT);
fs.writeFileSync(zipPath, zipBuf);

console.log(`Built MV3 extension -> ${DIST_EXT}`);
console.log(`Built Static Web Demo -> ${DIST_WEB}`);
console.log(`Packaged Release ZIP -> ${zipPath} (${(zipBuf.length / 1024).toFixed(1)} KB)`);
