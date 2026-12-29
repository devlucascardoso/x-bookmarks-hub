/**
 * ui/helpers.js
 * Pure rendering, security (XSS/URL sanitization), formatting, and export helpers.
 */

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeHttpUrl(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.href;
  } catch {}
  return '';
}

const SAFE_MONOGRAM_SVG_RE = /^data:image\/svg\+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww\.w3\.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2064%2064%22%3E%3Crect%20width%3D%2264%22%20height%3D%2264%22%20rx%3D%2232%22%20fill%3D%22%23[0-9a-fA-F]{6}%22%2F%3E%3Ctext%20x%3D%2250%25%22%20y%3D%2253%25%22%20dominant-baseline%3D%22middle%22%20text-anchor%3D%22middle%22%20fill%3D%22%23[0-9a-fA-F]{6}%22%20font-family%3D%22system-ui%2C-apple-system%2Csans-serif%22%20font-size%3D%2224%22%20font-weight%3D%22700%22%3E[A-Za-z0-9]{1,3}%3C%2Ftext%3E%3C%2Fsvg%3E$/;

export function safeAvatarSrc(url) {
  if (!url || typeof url !== 'string') return '';
  if (SAFE_MONOGRAM_SVG_RE.test(url)) return url;
  return safeHttpUrl(url);
}

export function safeColor(color, fallback = '#60a5fa') {
  if (typeof color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(color.trim())) {
    return color.trim();
  }
  return fallback;
}

export function normalizeText(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function escapeRegex(str) {
  return str.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
}

/**
 * Accent-insensitive highlight that NEVER injects raw HTML.
 */
export function highlightText(rawText, queryTerms, linkify = false) {
  const str = String(rawText ?? '');
  if (!str) return '';

  // Build accent-insensitive index mapping
  const terms = (queryTerms || []).filter((t) => t.length >= 2);
  let html = '';

  if (linkify) {
    // Split around http(s) URLs so links stay clickable and non-URL segments get highlighted
    const urlRe = /(https?:\/\/[^\s<>"'\)\]]+)/g;
    let last = 0;
    let match;
    while ((match = urlRe.exec(str)) !== null) {
      if (match.index > last) {
        html += highlightPlainSegment(str.slice(last, match.index), terms);
      }
      const safe = safeHttpUrl(match[1]);
      if (safe) {
        const display = match[1].length > 56 ? match[1].slice(0, 54) + '…' : match[1];
        html += `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${highlightPlainSegment(display, terms)}</a>`;
      } else {
        html += highlightPlainSegment(match[1], terms);
      }
      last = match.index + match[0].length;
    }
    if (last < str.length) {
      html += highlightPlainSegment(str.slice(last), terms);
    }
    return html;
  }

  return highlightPlainSegment(str, terms);
}

function highlightPlainSegment(segment, terms) {
  if (!segment) return '';
  if (!terms || terms.length === 0) return esc(segment);

  // Map normalized indices back to original character offsets
  const normChars = [];
  const origIdx = [];
  for (let i = 0; i < segment.length; i++) {
    const base = segment[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    for (let j = 0; j < base.length; j++) {
      normChars.push(base[j]);
      origIdx.push(i);
    }
  }
  const normStr = normChars.join('');
  const ranges = [];

  for (const term of terms) {
    let pos = 0;
    while (pos < normStr.length) {
      const idx = normStr.indexOf(term, pos);
      if (idx === -1) break;
      const startOrig = origIdx[idx];
      const endOrig = origIdx[Math.min(idx + term.length - 1, origIdx.length - 1)] + 1;
      ranges.push([startOrig, endOrig]);
      pos = idx + term.length;
    }
  }

  if (ranges.length === 0) return esc(segment);

  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1];
    if (ranges[i][0] <= prev[1]) {
      prev[1] = Math.max(prev[1], ranges[i][1]);
    } else {
      merged.push(ranges[i]);
    }
  }

  let out = '';
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) out += esc(segment.slice(cursor, start));
    out += `<mark>${esc(segment.slice(start, end))}</mark>`;
    cursor = end;
  }
  if (cursor < segment.length) out += esc(segment.slice(cursor));
  return out;
}

export function formatNumber(n, lang = 'en') {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 10_000) return `${Math.round(num / 1_000)}k`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return num.toLocaleString(lang === 'pt-BR' ? 'pt-BR' : 'en-US');
}

export function formatDateShort(iso, lang = 'en') {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleDateString(lang === 'pt-BR' ? 'pt-BR' : 'en-US', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

export function getInitials(name, handle) {
  const src = (name || handle || '?').trim();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

export function downloadTextFile(filename, content, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildMarkdownExport(bookmarks, stateMap, categoryNameFn) {
  const lines = [
    '# verso — Local Bookmarks for X',
    '',
    `_Exported on ${new Date().toISOString().slice(0, 10)} · ${bookmarks.length} bookmarks_`,
    ''
  ];

  for (const b of bookmarks) {
    const st = stateMap[b.id] || {};
    const catName = categoryNameFn(st.category || b.auto_category);
    const author = b.author?.handle ? `@${b.author.handle}` : (b.author?.name || 'Unknown');
    const date = b.created_at ? b.created_at.slice(0, 10) : '';
    const badges = [catName];
    if (st.favorite) badges.push('★ Favorite');
    if (st.read) badges.push('✓ Read');
    lines.push(`## ${author} · ${date} (${badges.join(' · ')})`);
    lines.push('');
    lines.push(b.text || '');
    lines.push('');
    if (b.article?.title) {
      lines.push(`**X Article:** ${b.article.title}`);
      lines.push('');
    }
    if (b.links?.length) {
      for (const l of b.links) {
        lines.push(`- Link: ${l.url}`);
      }
      lines.push('');
    }
    if (st.note) {
      lines.push(`> **Note:** ${st.note.replace(/\n/g, '\n> ')}`);
      lines.push('');
    }
    lines.push(`Source: ${b.url}`);
    lines.push('');
    lines.push('---');
    lines.push('');
  }
  return lines.join('\n');
}
