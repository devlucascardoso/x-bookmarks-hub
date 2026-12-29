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
    raw[y * (stride + 1)] = 0;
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

// =========================================================
// Oklab color space interpolation (matches CSS `in oklab`)
// =========================================================
function srgbToLinear(c) {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function linearToSrgb(x) {
  const clamped = Math.max(0, Math.min(1, x));
  const v = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(v * 255);
}

function rgbToOklab([r, g, b]) {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  ];
}

function oklabToRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    linearToSrgb(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
  ];
}

const STAGE_STOPS = [
  { pos: 0.0, lab: rgbToOklab([0xfb, 0xe3, 0xd6]) }, // #FBE3D6
  { pos: 0.34, lab: rgbToOklab([0xf6, 0xd5, 0xe4]) }, // #F6D5E4
  { pos: 0.68, lab: rgbToOklab([0xe2, 0xd8, 0xf5]) }, // #E2D8F5
  { pos: 1.0, lab: rgbToOklab([0xc9, 0xd8, 0xf2]) } // #C9D8F2
];

function sampleOklabStage(t) {
  const clamped = Math.max(0, Math.min(1, t));
  for (let i = 0; i < STAGE_STOPS.length - 1; i++) {
    const a = STAGE_STOPS[i];
    const b = STAGE_STOPS[i + 1];
    if (clamped <= b.pos) {
      const f = (clamped - a.pos) / (b.pos - a.pos);
      return oklabToRgb([
        a.lab[0] + (b.lab[0] - a.lab[0]) * f,
        a.lab[1] + (b.lab[1] - a.lab[1]) * f,
        a.lab[2] + (b.lab[2] - a.lab[2]) * f
      ]);
    }
  }
  return oklabToRgb(STAGE_STOPS[STAGE_STOPS.length - 1].lab);
}

// =========================================================
// Simple, bold geometric primitives (crisp at 16x16..128x128)
// =========================================================
function insideRoundedRect(x, y, rx, ry, rw, rh, r) {
  const cx = Math.max(rx + r, Math.min(x, rx + rw - r));
  const cy = Math.max(ry + r, Math.min(y, ry + rh - r));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq)) : 0;
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return Math.hypot(dx, dy);
}

function insideVersoMark(u, v) {
  // Bold geometric 'v' / open-page chevron in solid #1D1D1F:
  // two thick rounded strokes meeting cleanly at bottom center
  const strokeRadius = 0.088;
  const dLeft = distToSegment(u, v, 0.275, 0.305, 0.50, 0.715);
  if (dLeft <= strokeRadius) return true;
  const dRight = distToSegment(u, v, 0.725, 0.305, 0.50, 0.715);
  return dRight <= strokeRadius;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = size <= 32 ? 6 : 4;
  const inset = size <= 16 ? 0.02 : 0.03;
  const tileSpan = 1 - inset * 2;
  const cornerRadius = tileSpan * (14 / 64);
  const hairline = Math.max(1 / size, 0.018);

  // 125deg direction vector in normalized UV space
  const rad = (125 * Math.PI) / 180;
  const gx = Math.sin(rad);
  const gy = -Math.cos(rad);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0;

      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;

          if (!insideRoundedRect(u, v, inset, inset, tileSpan, tileSpan, cornerRadius)) {
            continue;
          }

          const t = (u - 0.5) * gx + (v - 0.5) * gy + 0.5;
          let [r, g, b] = sampleOklabStage(t);

          // Subtle inner hairline rgba(0, 0, 0, 0.06)
          const innerSpan = tileSpan - hairline * 2;
          const innerRadius = Math.max(0.02, cornerRadius - hairline);
          if (!insideRoundedRect(u, v, inset + hairline, inset + hairline, innerSpan, innerSpan, innerRadius)) {
            r = Math.round(r * 0.94);
            g = Math.round(g * 0.94);
            b = Math.round(b * 0.94);
          }

          if (insideVersoMark(u, v)) {
            r = 0x1d;
            g = 0x1d;
            b = 0x1f;
          }

          rAcc += r;
          gAcc += g;
          bAcc += b;
          aAcc += 255;
        }
      }

      const samples = ss * ss;
      const idx = (y * size + x) * 4;
      if (aAcc > 0) {
        // Un-premultiply color cleanly so edges don't darken against light chrome bars
        const alpha = aAcc / samples;
        const factor = alpha > 0 ? (255 / alpha) / samples : 0;
        rgba[idx] = Math.min(255, Math.round(rAcc * factor));
        rgba[idx + 1] = Math.min(255, Math.round(gAcc * factor));
        rgba[idx + 2] = Math.min(255, Math.round(bAcc * factor));
        rgba[idx + 3] = Math.round(alpha);
      }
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
