import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('build-dist produces valid MV3 extension, static Web Demo, and ZIP archive', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-dist.mjs')], { cwd: ROOT });

  const extDir = path.join(ROOT, 'dist', 'extension');
  const webDir = path.join(ROOT, 'dist', 'web');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const zipPath = path.join(ROOT, 'dist', `x-bookmarks-hub-extension-v${pkg.version}.zip`);

  // Verify manifest.json invariants
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, pkg.version);
  assert.deepEqual(manifest.permissions, []);
  assert.equal(manifest.content_scripts.length, 2);
  assert.equal(manifest.content_scripts[0].world, 'MAIN');
  assert.equal(manifest.content_scripts[1].world, 'ISOLATED');

  for (const iconPath of Object.values(manifest.icons)) {
    assert.ok(fs.existsSync(path.join(extDir, iconPath)), `Missing icon: ${iconPath}`);
  }
  assert.ok(fs.existsSync(path.join(extDir, 'hub.html')));
  assert.ok(fs.existsSync(path.join(extDir, 'popup.html')));
  assert.ok(fs.existsSync(path.join(extDir, 'core', 'parser.js')));
  assert.ok(fs.existsSync(path.join(extDir, 'ui', 'app.js')));
  assert.ok(fs.existsSync(path.join(extDir, 'ui', 'tokens.css')));
  assert.ok(fs.existsSync(path.join(extDir, 'ui', 'theme-init.js')));
  assert.ok(fs.existsSync(path.join(extDir, 'ui', 'favicon.svg')));
  for (const w of ['400', '500', '600']) {
    assert.ok(fs.existsSync(path.join(extDir, 'ui', 'fonts', `geist-${w}.woff2`)));
    assert.ok(fs.existsSync(path.join(webDir, 'ui', 'fonts', `geist-${w}.woff2`)));
  }
  assert.ok(fs.existsSync(path.join(webDir, 'ui', 'tokens.css')));
  assert.ok(fs.existsSync(path.join(webDir, 'ui', 'theme-init.js')));
  assert.ok(fs.existsSync(path.join(extDir, 'x-delete-queue.js')));
  assert.ok(!fs.existsSync(path.join(webDir, 'x-delete-queue.js')), 'Extension delete queue should not ship in Web Demo');

  // Verify strict MV3 CSP compliance: zero inline scripts or inline onclick handlers
  for (const htmlFile of [
    path.join(extDir, 'hub.html'),
    path.join(extDir, 'popup.html'),
    path.join(webDir, 'index.html')
  ]) {
    const html = fs.readFileSync(htmlFile, 'utf8');
    assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), `Inline <script> found in ${htmlFile}`);
    assert.ok(!/\sonclick\s*=/i.test(html), `Inline onclick found in ${htmlFile}`);
    assert.ok(!html.includes('__HUB_MODE__'), `Unreplaced mode placeholder in ${htmlFile}`);
  }

  // Verify Web Demo dataset is clean and synthetic
  const demo = JSON.parse(fs.readFileSync(path.join(webDir, 'demo-data.json'), 'utf8'));
  assert.ok(Array.isArray(demo) && demo.length >= 30);
  const demoStr = JSON.stringify(demo);
  assert.ok(!demoStr.includes('auth_token'));
  assert.ok(!demoStr.includes('richardrx'));

  // Verify polish invariants: zero-flash CSS theme icons, short menu label, no dead CSS
  const hubHtml = fs.readFileSync(path.join(extDir, 'hub.html'), 'utf8');
  const popupHtml = fs.readFileSync(path.join(extDir, 'popup.html'), 'utf8');
  const stylesCss = fs.readFileSync(path.join(extDir, 'ui', 'styles.css'), 'utf8');
  const popupCss = fs.readFileSync(path.join(extDir, 'popup.css'), 'utf8');
  assert.ok(!/id="theme-icon-sun"[^>]*class="hidden"/.test(hubHtml), 'Hub sun icon must rely on CSS [data-theme], not hidden class');
  assert.ok(!/id="p-icon-sun"[^>]*class="hidden"/.test(popupHtml), 'Popup sun icon must rely on CSS [data-theme], not hidden class');
  assert.ok(stylesCss.includes('[data-theme="dark"] #theme-icon-sun'));
  assert.ok(popupCss.includes('[data-theme="dark"] #p-icon-sun'));
  assert.ok(!stylesCss.includes('.text-btn-danger'), 'Dead .text-btn-danger CSS should stay removed');
  assert.ok(hubHtml.includes('data-i18n="langLabel"'), 'Sidebar menu must use short langLabel');

  // Verify ZIP signature (PK\x03\x04)
  assert.ok(fs.existsSync(zipPath));
  const zipBuf = fs.readFileSync(zipPath);
  assert.equal(zipBuf[0], 0x50);
  assert.equal(zipBuf[1], 0x4b);
  assert.equal(zipBuf[2], 0x03);
  assert.equal(zipBuf[3], 0x04);
});
