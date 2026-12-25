/**
 * core/parser.js
 * Zero-dependency X (Twitter) Bookmarks parser.
 * Supports live GraphQL BookmarkTimeline responses, .har archives, and clean JSON bundles.
 * Privacy guarantee: never extracts or retains cookies, tokens, or HTTP headers.
 */

export const SCHEMA_NAME = 'x-bookmarks-hub';
export const SCHEMA_VERSION = 1;

function safeUrlParse(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u;
  } catch {
    return null;
  }
}

export function decodeBase64Utf8(b64) {
  if (!b64 || typeof b64 !== 'string') return '';
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(b64, 'base64').toString('utf8');
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

export function decodeHarContent(contentObj) {
  if (!contentObj || typeof contentObj !== 'object') return '';
  const txt = contentObj.text;
  if (!txt || typeof txt !== 'string') return '';
  if (contentObj.encoding === 'base64') {
    try {
      return decodeBase64Utf8(txt);
    } catch {
      return '';
    }
  }
  return txt;
}

export function unwrapTweet(res) {
  if (!res || typeof res !== 'object') return null;
  const type = res.__typename;
  if (type === 'TweetWithVisibilityResults' && res.tweet) {
    return res.tweet;
  }
  if (type === 'TweetTombstone' || type === 'TweetUnavailable') {
    return null;
  }
  return res;
}

function extractUser(t) {
  const u = t?.core?.user_results?.result || {};
  const core = u.core || {};
  const legacy = u.legacy || {};
  const avatar = u.avatar?.image_url || legacy.profile_image_url_https || '';
  const handle = core.screen_name || legacy.screen_name || '';
  const name = core.name || legacy.name || '';
  const verified = Boolean(u.is_blue_verified || legacy.verified);
  return {
    handle: String(handle),
    name: String(name),
    avatar: safeUrlParse(avatar) ? avatar : '',
    verified
  };
}

function extractMedia(t) {
  let rawMedia = Array.isArray(t?.media_entities2) && t.media_entities2.length
    ? t.media_entities2
    : null;

  if (!rawMedia) {
    const legacy = t?.legacy || {};
    rawMedia = legacy.extended_entities?.media || legacy.entities?.media || [];
  }

  const media = [];
  for (const m of rawMedia) {
    if (!m || typeof m !== 'object') continue;
    let mtype = m.type || 'photo';
    if (mtype === 'animated_gif') mtype = 'gif';
    else if (mtype === 'photo' && m.video_info) mtype = 'video';

    const thumbRaw = m.media_url_https || '';
    const thumb = safeUrlParse(thumbRaw) ? thumbRaw : '';
    let videoUrl = null;

    if (m.video_info && Array.isArray(m.video_info.variants)) {
      const mp4s = m.video_info.variants
        .filter((v) => v && v.content_type === 'video/mp4' && safeUrlParse(v.url))
        .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
      if (mp4s.length) {
        videoUrl = mp4s[0].url;
      }
    }

    if (thumb || videoUrl) {
      media.push({
        type: mtype,
        thumb,
        video_url: videoUrl
      });
    }
  }
  return media;
}

function extractTextAndUrls(t) {
  const legacy = t?.legacy || {};
  const note = t?.note_tweet?.note_tweet_results?.result || {};
  const isNoteTweet = Boolean(note.text);
  const details = t?.details || {};
  const rawText = isNoteTweet
    ? note.text
    : (details.full_text || legacy.full_text || '');

  const urlEntities = [];
  const seenUrls = new Set();
  const sources = [
    note.entity_set?.urls,
    t?.url_entities,
    legacy.entities?.urls
  ];

  for (const src of sources) {
    if (!Array.isArray(src)) continue;
    for (const u of src) {
      if (!u || typeof u !== 'object') continue;
      const exp = u.expanded_url || u.url || '';
      const short = u.url || '';
      if (exp && !seenUrls.has(exp)) {
        seenUrls.add(exp);
        urlEntities.push({
          short,
          url: exp,
          display: u.display_url || exp
        });
      }
    }
  }

  let cleanText = String(rawText);
  for (const u of urlEntities) {
    if (u.short && u.url) {
      cleanText = cleanText.split(u.short).join(u.url);
    }
  }

  const mediaSrc = t?.media_entities2 || legacy.extended_entities?.media || legacy.entities?.media || [];
  if (Array.isArray(mediaSrc)) {
    for (const m of mediaSrc) {
      if (m?.url) {
        cleanText = cleanText.split(m.url).join('').trim();
      }
    }
  }

  const artRes = t?.article?.article_results?.result || null;
  let articleInfo = null;
  if (artRes && (artRes.title || artRes.preview_text)) {
    const coverRaw = artRes.cover_media?.media_info?.original_img_url || '';
    articleInfo = {
      title: String(artRes.title || ''),
      preview_text: String(artRes.preview_text || ''),
      cover_url: safeUrlParse(coverRaw) ? coverRaw : ''
    };
  }

  const links = [];
  let hasGithub = false;
  let hasYoutube = false;
  let hasXArticle = Boolean(articleInfo);

  for (const u of urlEntities) {
    const parsed = safeUrlParse(u.url);
    if (!parsed) continue;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const isXArticleUrl =
      (host === 'x.com' || host === 'twitter.com') &&
      (parsed.pathname.includes('/article/') || parsed.pathname.includes('/i/article'));

    if (isXArticleUrl) hasXArticle = true;
    if (host === 'github.com' || host === 'gist.github.com' || host === 'raw.githubusercontent.com') {
      hasGithub = true;
    }
    if (host === 'youtube.com' || host === 'youtu.be' || host === 'm.youtube.com') {
      hasYoutube = true;
    }
    if ((host !== 'x.com' && host !== 'twitter.com' && host !== 't.co') || isXArticleUrl) {
      links.push({
        url: parsed.href,
        domain: host,
        display: String(u.display || parsed.href)
      });
    }
  }

  return {
    text: cleanText.trim(),
    isNoteTweet,
    links,
    articleInfo,
    linkFlags: {
      has_github: hasGithub,
      has_youtube: hasYoutube,
      has_x_article: hasXArticle
    }
  };
}

function parseCreatedAtMs(ms) {
  if (!ms) return '';
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  try {
    return new Date(n).toISOString();
  } catch {
    return '';
  }
}

function parseCreatedAtString(s) {
  if (!s || typeof s !== 'string') return '';
  const ts = Date.parse(s);
  if (Number.isFinite(ts)) {
    return new Date(ts).toISOString();
  }
  return s;
}

export function extractTweet(rawRes, includeQuoted = true) {
  const t = unwrapTweet(rawRes);
  if (!t) return null;

  const tid = t.rest_id || t.legacy?.id_str;
  if (!tid) return null;

  const legacy = t.legacy || {};
  const counts = t.counts || {};
  const author = extractUser(t);
  const { text, isNoteTweet, links, articleInfo, linkFlags } = extractTextAndUrls(t);
  const media = extractMedia(t);
  const handle = author.handle || 'i';
  const url = `https://x.com/${encodeURIComponent(handle)}/status/${encodeURIComponent(String(tid))}`;

  let quoted = null;
  if (includeQuoted) {
    const qRes = (t.quoted_tweet_results || t.quoted_status_result || {}).result;
    if (qRes) {
      quoted = extractTweet(qRes, false);
    }
  }

  const viewsRaw = t.views?.count;
  const views = /^\d+$/.test(String(viewsRaw || '')) ? Number(viewsRaw) : 0;

  return {
    id: String(tid),
    url,
    created_at: parseCreatedAtMs(t.details?.created_at_ms) || parseCreatedAtString(legacy.created_at),
    lang: String(legacy.lang || 'und'),
    author,
    text,
    is_note_tweet: isNoteTweet,
    article: articleInfo,
    links,
    media,
    quoted_tweet: quoted,
    metrics: {
      likes: Number(counts.favorite_count ?? legacy.favorite_count ?? 0) || 0,
      retweets: Number(counts.retweet_count ?? legacy.retweet_count ?? 0) || 0,
      replies: Number(counts.reply_count ?? legacy.reply_count ?? 0) || 0,
      bookmarks: Number(counts.bookmark_count ?? legacy.bookmark_count ?? 0) || 0,
      views
    },
    flags: {
      is_long: isNoteTweet || text.length >= 400,
      has_media: media.length > 0,
      has_video: media.some((m) => m.type === 'video' || m.type === 'gif'),
      has_photo: media.some((m) => m.type === 'photo'),
      has_quote: quoted !== null,
      has_github: linkFlags.has_github || Boolean(quoted?.flags?.has_github),
      has_youtube: linkFlags.has_youtube || Boolean(quoted?.flags?.has_youtube),
      has_x_article: linkFlags.has_x_article || Boolean(quoted?.flags?.has_x_article)
    }
  };
}

function collectInstructionArrays(data) {
  const out = [];
  if (!data || typeof data !== 'object') return out;

  const root = data.data || data;
  const knownPaths = [
    root?.bookmark_timeline_v2?.timeline?.instructions,
    root?.bookmark_timeline?.timeline?.instructions,
    root?.bookmark_collection_timeline?.timeline?.instructions,
    root?.bookmark_search_timeline?.timeline?.instructions,
    root?.bookmarks_search_timeline?.timeline?.instructions,
    root?.search_by_raw_query?.bookmarks_search_timeline?.timeline?.instructions
  ];

  for (const arr of knownPaths) {
    if (Array.isArray(arr)) out.push(arr);
  }
  if (out.length > 0) return out;

  // Bounded recursive fallback for new X GraphQL wrapper names
  const stack = [{ node: root, depth: 0 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop();
    if (!node || typeof node !== 'object' || depth > 7) continue;
    if (Array.isArray(node.instructions)) {
      out.push(node.instructions);
      continue;
    }
    for (const val of Object.values(node)) {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        stack.push({ node: val, depth: depth + 1 });
      }
    }
  }
  return out;
}

function extractResultNodesFromEntry(entry) {
  const results = [];
  const c = entry?.content || {};
  const ic = c.itemContent || c.content || {};
  const direct = ic.tweet_results?.result || ic.tweetResult?.result;
  if (direct) results.push(direct);

  // Module entries (e.g. conversation/thread modules inside bookmarks)
  if (Array.isArray(c.items)) {
    for (const sub of c.items) {
      const subIc = sub?.item?.itemContent || sub?.item?.content || {};
      const subRes = subIc.tweet_results?.result || subIc.tweetResult?.result;
      if (subRes) results.push(subRes);
    }
  }
  return results;
}

/**
 * Extracts normalized, deduplicated tweets from a single X GraphQL response object.
 */
export function extractTweetsFromGraphQL(data) {
  const tweets = [];
  const seen = new Set();
  const instructionSets = collectInstructionArrays(data);

  for (const insts of instructionSets) {
    for (const inst of insts) {
      if (!inst || typeof inst !== 'object') continue;
      const entries = [];
      if (Array.isArray(inst.entries)) entries.push(...inst.entries);
      if (inst.entry) entries.push(inst.entry);
      if (Array.isArray(inst.moduleItems)) {
        entries.push({ content: { items: inst.moduleItems } });
      }

      for (const ent of entries) {
        const nodes = extractResultNodesFromEntry(ent);
        for (const res of nodes) {
          const item = extractTweet(res, true);
          if (!item || seen.has(item.id)) continue;
          seen.add(item.id);
          tweets.push(item);
        }
      }
    }
  }
  return tweets;
}

/**
 * Parses a parsed HAR JSON object, extracting only bookmark GraphQL 200 responses.
 * Cookies, headers, tokens, and request metadata are never copied or returned.
 */
export function parseHarObject(har, onProgress) {
  const entries = har?.log?.entries;
  if (!Array.isArray(entries)) {
    throw new Error('Invalid HAR format: missing log.entries array');
  }

  const bookmarks = [];
  const seenIds = new Set();
  let matchedResponses = 0;
  let duplicatesSkipped = 0;

  for (let i = 0; i < entries.length; i++) {
    if (onProgress && i % 50 === 0) {
      onProgress(i, entries.length);
    }
    const e = entries[i];
    const reqUrl = String(e?.request?.url || '');
    const status = e?.response?.status;
    if (status !== 200 || !reqUrl.toLowerCase().includes('bookmark')) continue;

    const txt = decodeHarContent(e?.response?.content);
    if (!txt || txt.trim()[0] !== '{') continue;

    let data;
    try {
      data = JSON.parse(txt);
    } catch {
      continue;
    }

    const extracted = extractTweetsFromGraphQL(data);
    if (extracted.length > 0) matchedResponses++;

    for (const item of extracted) {
      if (seenIds.has(item.id)) {
        duplicatesSkipped++;
        continue;
      }
      seenIds.add(item.id);
      item.saved_order = bookmarks.length + 1;
      bookmarks.push(item);
    }
  }

  if (onProgress) onProgress(entries.length, entries.length);

  return {
    bookmarks,
    stats: {
      entriesScanned: entries.length,
      matchedResponses,
      extractedCount: bookmarks.length,
      duplicatesSkipped
    }
  };
}

export function parseHarText(rawText, onProgress) {
  const parsed = JSON.parse(rawText);
  return parseHarObject(parsed, onProgress);
}

/**
 * Sanitizes and validates a bookmark object from JSON import (bundle or legacy array).
 */
const SAFE_MONOGRAM_SVG_RE = /^data:image\/svg\+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww\.w3\.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2064%2064%22%3E%3Crect%20width%3D%2264%22%20height%3D%2264%22%20rx%3D%2232%22%20fill%3D%22%23[0-9a-fA-F]{6}%22%2F%3E%3Ctext%20x%3D%2250%25%22%20y%3D%2253%25%22%20dominant-baseline%3D%22middle%22%20text-anchor%3D%22middle%22%20fill%3D%22%23[0-9a-fA-F]{6}%22%20font-family%3D%22system-ui%2C-apple-system%2Csans-serif%22%20font-size%3D%2224%22%20font-weight%3D%22700%22%3E[A-Za-z0-9]{1,3}%3C%2Ftext%3E%3C%2Fsvg%3E$/;

export function sanitizeBookmarkRecord(b, fallbackOrder = 1) {
  if (!b || typeof b !== 'object' || !b.id) return null;
  const id = String(b.id);
  const author = b.author || {};
  const handle = String(author.handle || '');
  const safeUrl = safeUrlParse(b.url)
    ? b.url
    : `https://x.com/${encodeURIComponent(handle || 'i')}/status/${encodeURIComponent(id)}`;

  const links = Array.isArray(b.links)
    ? b.links
        .filter((l) => l && safeUrlParse(l.url))
        .map((l) => {
          const u = new URL(l.url);
          return {
            url: u.href,
            domain: String(l.domain || u.hostname.toLowerCase().replace(/^www\./, '')),
            display: String(l.display || u.href)
          };
        })
    : [];

  const media = Array.isArray(b.media)
    ? b.media
        .filter((m) => m && (safeUrlParse(m.thumb) || safeUrlParse(m.video_url)))
        .map((m) => ({
          type: ['photo', 'video', 'gif'].includes(m.type) ? m.type : 'photo',
          thumb: safeUrlParse(m.thumb) ? m.thumb : '',
          video_url: safeUrlParse(m.video_url) ? m.video_url : null
        }))
    : [];

  const text = String(b.text || '');
  const isNote = Boolean(b.is_note_tweet);
  const quoted = b.quoted_tweet ? sanitizeBookmarkRecord(b.quoted_tweet, 0) : null;
  const flags = b.flags || {};

  return {
    id,
    url: safeUrl,
    created_at: String(b.created_at || ''),
    lang: String(b.lang || 'und'),
    author: {
      handle,
      name: String(author.name || handle || 'Unknown'),
      avatar: typeof author.avatar === 'string' && (safeUrlParse(author.avatar) || SAFE_MONOGRAM_SVG_RE.test(author.avatar))
        ? author.avatar
        : '',
      verified: Boolean(author.verified)
    },
    text,
    is_note_tweet: isNote,
    article: b.article && (b.article.title || b.article.preview_text)
      ? {
          title: String(b.article.title || ''),
          preview_text: String(b.article.preview_text || ''),
          cover_url: safeUrlParse(b.article.cover_url) ? b.article.cover_url : ''
        }
      : null,
    links,
    media,
    quoted_tweet: quoted,
    metrics: {
      likes: Number(b.metrics?.likes) || 0,
      retweets: Number(b.metrics?.retweets) || 0,
      replies: Number(b.metrics?.replies) || 0,
      bookmarks: Number(b.metrics?.bookmarks) || 0,
      views: Number(b.metrics?.views) || 0
    },
    flags: {
      is_long: Boolean(flags.is_long ?? (isNote || text.length >= 400)),
      has_media: Boolean(flags.has_media ?? media.length > 0),
      has_video: Boolean(flags.has_video ?? media.some((m) => m.type === 'video' || m.type === 'gif')),
      has_photo: Boolean(flags.has_photo ?? media.some((m) => m.type === 'photo')),
      has_quote: Boolean(flags.has_quote ?? quoted !== null),
      has_github: Boolean(flags.has_github ?? links.some((l) => ['github.com', 'gist.github.com'].includes(l.domain))),
      has_youtube: Boolean(flags.has_youtube ?? links.some((l) => ['youtube.com', 'youtu.be'].includes(l.domain))),
      has_x_article: Boolean(flags.has_x_article ?? Boolean(b.article))
    },
    saved_order: Number(b.saved_order) || fallbackOrder,
    captured_at: b.captured_at ? String(b.captured_at) : undefined
  };
}

/**
 * Normalizes any supported JSON import:
 * 1) Full x-bookmarks-hub bundle ({ schema, bookmarks, state, categories })
 * 2) HAR object accidentally uploaded with .json extension ({ log: { entries: [...] } })
 * 3) Plain array of bookmark objects ([...])
 * 4) Legacy state.json backup ({ items: { [id]: { read, favorite, ... } } })
 */
export function normalizeImportedJson(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid JSON payload');
  }

  if (parsed.log && Array.isArray(parsed.log.entries)) {
    const res = parseHarObject(parsed);
    return { type: 'har', bookmarks: res.bookmarks, state: null, categories: null, stats: res.stats };
  }

  if (Array.isArray(parsed)) {
    const bookmarks = [];
    for (let i = 0; i < parsed.length; i++) {
      const clean = sanitizeBookmarkRecord(parsed[i], i + 1);
      if (clean) bookmarks.push(clean);
    }
    return { type: 'bookmarks', bookmarks, state: null, categories: null };
  }

  if (Array.isArray(parsed.bookmarks)) {
    const bookmarks = [];
    for (let i = 0; i < parsed.bookmarks.length; i++) {
      const clean = sanitizeBookmarkRecord(parsed.bookmarks[i], i + 1);
      if (clean) bookmarks.push(clean);
    }
    const state = parsed.state && typeof parsed.state === 'object' ? parsed.state : null;
    const categories = Array.isArray(parsed.categories) ? parsed.categories : null;
    return { type: 'bundle', bookmarks, state, categories };
  }

  if (parsed.items && typeof parsed.items === 'object' && !Array.isArray(parsed.items)) {
    return { type: 'state_only', bookmarks: [], state: parsed.items, categories: null };
  }

  throw new Error('Unrecognized JSON format. Expected a Bookmarks Hub bundle, bookmarks array, state.json, or HAR.');
}
