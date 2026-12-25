#!/usr/bin/env node
/**
 * scripts/parse-har-cli.mjs
 * Zero-dependency CLI fallback for converting very large DevTools .har files (>150 MB)
 * into a clean, cookie-free JSON bundle ready to import into Bookmarks Hub for X.
 *
 * Usage:
 *   node scripts/parse-har-cli.mjs path/to/x.com.har --out clean-bookmarks.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseHarText, SCHEMA_NAME, SCHEMA_VERSION } from '../core/parser.js';
import { applyClassification, cloneDefaultCategories } from '../core/categorizer.js';

function printUsage() {
  console.log('Usage: node scripts/parse-har-cli.mjs <input.har> [--out <output.json>]');
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
  printUsage();
  process.exit(args.length === 0 ? 1 : 0);
}

const inputPath = path.resolve(args[0]);
let outPath = null;
const outIdx = args.indexOf('--out');
if (outIdx !== -1 && args[outIdx + 1]) {
  outPath = path.resolve(args[outIdx + 1]);
} else {
  const base = path.basename(inputPath, path.extname(inputPath));
  outPath = path.resolve(process.cwd(), `${base}-clean-bookmarks.json`);
}

if (!fs.existsSync(inputPath)) {
  console.error(`Error: file not found: ${inputPath}`);
  process.exit(1);
}

console.log(`Reading ${inputPath}...`);
const raw = fs.readFileSync(inputPath, 'utf8');
const { bookmarks, stats } = parseHarText(raw);
const categories = cloneDefaultCategories();
const classified = bookmarks.map((b) => applyClassification(b, categories));

const bundle = {
  schema: SCHEMA_NAME,
  version: SCHEMA_VERSION,
  exported_at: new Date().toISOString(),
  total_bookmarks: classified.length,
  bookmarks: classified,
  categories
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(bundle, null, 2) + '\n', 'utf8');

const sizeMb = (fs.statSync(outPath).size / (1024 * 1024)).toFixed(2);
console.log(`Done! Scanned ${stats.entriesScanned} HAR entries (${stats.matchedResponses} bookmark responses).`);
console.log(`Extracted ${classified.length} clean bookmarks (skipped ${stats.duplicatesSkipped} duplicates) -> ${outPath} (${sizeMb} MB)`);
console.log('Privacy note: all cookies, auth tokens, and HTTP headers were stripped. You may now delete the raw .har file.');
