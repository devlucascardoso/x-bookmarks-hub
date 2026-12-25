import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '..', 'extension', 'icons');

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

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function insideRoundedRect(x, y, rx, ry, rw, rh, r) {
  const cx = Math.max(rx + r, Math.min(x, rx + rw - r));
  const cy = Math.max(ry + r, Math.min(y, ry + rh - r));
  const dx = x - cx;
  const dy = y - cy;
  return (dx * dx + dy * dy) <= r * r;
}

function insideBookmark(u, v) {
  // Normalized [0..1] coords: bookmark centered horizontally
  const left = 0.27;
  const right = 0.73;
  const top = 0.19;
  const bottom = 0.83;
  const notchY = 0.65;
  const corner = 0.065;
  if (u < left || u > right || v < top || v > bottom) return false;
  // Top rounded corners
  if (v < top + corner) {
    if (u < left + corner) {
      const dx = u - (left + corner);
      const dy = v - (top + corner);
      if (dx * dx + dy * dy > corner * corner) return false;
    } else if (u > right - corner) {
      const dx = u - (right - corner);
      const dy = v - (top + corner);
      if (dx * dx + dy * dy > corner * corner) return false;
    }
  }
  // Bottom V-notch: triangle from (left, bottom) -> (0.5, notchY) -> (right, bottom)
  if (v > notchY) {
    const distFromCenter = Math.abs(u - 0.5) / ((right - left) / 2); // 0 at center, 1 at edge
    const maxV = notchY + distFromCenter * (bottom - notchY);
    if (v > maxV) return false;
  }
  return true;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 4; // 4x4 supersampling for smooth edges

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0;

      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;

          const inTile = insideRoundedRect(u, v, 0.04, 0.04, 0.92, 0.92, 0.22);
          if (!inTile) continue;

          // Subtle gradient dark background (#0f172a -> #172038)
          const t = (u * 0.4 + v * 0.6);
          let r = 15 + t * 12;
          let g = 23 + t * 15;
          let b = 42 + t * 24;
          let a = 255;

          // Subtle inner border ring
          const inInner = insideRoundedRect(u, v, 0.075, 0.075, 0.85, 0.85, 0.19);
          if (!inInner) {
            r = 58; g = 96; b = 158;
          }

          if (insideBookmark(u, v)) {
            // Vibrant blue-cyan bookmark ribbon (#60a5fa -> #2563eb)
            const bt = Math.max(0, Math.min(1, (v - 0.19) / 0.64));
            r = 96 * (1 - bt) + 37 * bt;
            g = 165 * (1 - bt) + 99 * bt;
            b = 250 * (1 - bt) + 235 * bt;
          }

          rAcc += r; gAcc += g; bAcc += b; aAcc += a;
        }
      }

      const samples = ss * ss;
      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(rAcc / samples);
      rgba[idx + 1] = Math.round(gAcc / samples);
      rgba[idx + 2] = Math.round(bAcc / samples);
      rgba[idx + 3] = Math.round(aAcc / samples);
    }
  }
  return encodePng(size, size, rgba);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const buf = renderIcon(size);
  const outPath = path.join(OUT_DIR, `icon-${size}.png`);
  fs.writeFileSync(outPath, buf);
  console.log(`Generated ${outPath} (${buf.length} bytes)`);
}
