import { calendarDay } from '../public/js/calendar.js';
import { ALBUM_IMAGE, coverFor, highestLevel } from '../public/js/quality.js';

// Turns the source site's HTML into plain data. Only the fields the viewer
// shows are read; the site's scripts, ads, and markup are never passed on,
// and every URL handed to the browser must match one of the patterns below.

// Full-size album images only.
const ORIGINAL_IMAGE = /^(https:\/\/static\d*\.hentai-cosplay-xxx\.com\/upload\/\d{8}\/\d+\/\d+\/)(\d+\.(?:jpe?g|png|gif|webp|avif))$/i;
const VIDEO_STREAM = /^https:\/\/video\d*\.videos-uploader\.com\/video\/\d{4}\/\d{4}\/[A-Za-z0-9]+\/[A-Za-z0-9_-]+\.m3u8(?:\?[^\s"'<>#]+)?$/;
// Read HTML attributes as tokens. Whitespace, quotes and attribute order
// change between source templates. Do not mistake data-src for src or pick
// up attribute-like text inside another attribute's value.
const ATTRIBUTE = /(?:^|\s)([^\s"'<>\/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))/g;
const STORY_IMAGE = /<amp-img(?=\s|>)[^>]*>/gi;
const MAXIMUM_TITLE_LENGTH = 300;

const NAMED_ENTITIES = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' });

export function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (entity, name) => {
    if (name[0] !== '#') return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
    const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : entity;
  });
}

// Emoji and the invisible characters that build them (joiners, variation
// selectors, skin tones, keycaps, flag letters).
const EMOJI = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|[\u200d\ufe0e\ufe0f\u20e3]|[\u{1f1e6}-\u{1f1ff}]/gu;

// En and em dashes and their relatives: figure dash, horizontal bar, minus
// sign, two and three em dashes, and the small and vertical forms.
const DASHES = '\\u2012-\\u2015\\u2212\\u2e3a\\u2e3b\\ufe31\\ufe32\\ufe58';
const SPACED_DASH = new RegExp(`\\s+[-\\ufe63\\uff0d${DASHES}]+\\s+`, 'g');
const DASH = new RegExp(`[${DASHES}]`, 'g');

// Plain text from a fragment of the site's HTML. The interface never shows
// emoji or en and em dashes, so titles drop emoji, a dash or hyphen between
// spaces (separating parts of a title) becomes a middle dot, and any other
// dash becomes a hyphen.
export function cleanText(fragment) {
  return decodeEntities(String(fragment ?? '').replace(/<[^>]*>/g, ' '))
    .replace(EMOJI, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(SPACED_DASH, ' \u00b7 ')
    .replace(DASH, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAXIMUM_TITLE_LENGTH);
}

function attribute(tag, name) {
  for (const match of tag.matchAll(ATTRIBUTE)) {
    if (match[1].toLowerCase() === name) {
      const value = match[2] ?? match[3] ?? match[4];
      return value.includes('&') ? decodeEntities(value) : value;
    }
  }
  return null;
}

function asset(tag, name) {
  const value = attribute(tag, name)?.trim();
  return value?.startsWith('//') ? 'https:' + value : value;
}

function hasToken(tag, name, token) {
  return attribute(tag, name)?.toLowerCase().split(/\s+/).includes(token) ?? false;
}

// Keep scripts, comments and inline styles out of the markup scans.
function markup(html) {
  return String(html).replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
}

function afterClass(text, token) {
  for (const tag of text.matchAll(/<(?:span|div|p|h[1-6])\b[^>]*>/gi)) {
    if (hasToken(tag[0], 'class', token)) return text.slice(tag.index + tag[0].length);
  }
  return '';
}

// Work within one heading's section. Sidebar headings contain "Read More"
// anchors. In an actual empty search only the sidebar lists remain.
function mainList(html) {
  const headings = [...html.matchAll(/<div\b[^>]*>/gi)]
    .filter(([tag]) => attribute(tag, 'id') === 'post_list_title');
  for (let i = 0; i < headings.length; i += 1) {
    const heading = headings[i];
    const section = html.slice(heading.index + heading[0].length, headings[i + 1]?.index);
    const end = section.search(/<\/div\s*>/i);
    if (end < 0) continue;
    const title = section.slice(0, end);
    if (/<a\b/i.test(title)) continue;
    const count = afterClass(title, 'immoral_all_items').match(/^\s*([\d,]+)/);
    const total = count ? Number(count[1].replace(/,/g, '')) : null;
    for (const list of section.matchAll(/<ul\b[^>]*>/gi)) {
      if (attribute(list[0], 'id') !== 'image-list') continue;
      const body = section.slice(list.index + list[0].length);
      const close = body.search(/<\/ul\s*>/i);
      if (close < 0) return null;
      const content = body.slice(0, close);
      if (content.trim() && !/<li\b/i.test(content)) return null;
      return { html: content, total };
    }
    // A heading without a list or an explicit zero might indicate a redesign.
    return total === 0 ? { html: '', total } : null;
  }
  return null;
}

function itemLink(block) {
  for (const [tag] of block.matchAll(/<a\b[^>]*>/gi)) {
    const href = asset(tag, 'href')?.replace(/^https:\/\/hentai-cosplay-xxx\.com(?=\/)/i, '');
    const match = href?.match(/^\/(image|video)\/([a-z0-9_-]{1,320})\/?$/);
    if (match) return match;
  }
  return null;
}

export function parseListing(html) {
  const text = markup(html);
  const list = mainList(text);
  const items = [];
  const seen = new Set();
  const blocks = list ? list.html.split(/<li\b/i).slice(1) : [];
  for (const block of blocks) {
    const link = itemLink(block);
    if (!link) continue;
    const kind = link[1] === 'video' ? 'video' : 'album';
    const slug = link[2];
    if (seen.has(`${kind}/${slug}`)) continue;
    seen.add(`${kind}/${slug}`);
    const image = block.match(/<img\b[^>]*>/i)?.[0] ?? '';
    const title = afterClass(block, 'image-list-item-title').match(/<a\b[^>]*>([\s\S]*?)<\/a\s*>/i)?.[1];
    const date = afterClass(block, 'image-list-item-regist-date').match(/^\s*(?:<span\b[^>]*>)?\s*(\d{4})\/(\d{1,2})\/(\d{1,2})/i);
    items.push({
      kind,
      slug,
      title: cleanText(title) || cleanText(attribute(image, 'alt')) || slug.replace(/[-_]+/g, ' '),
      date: date ? calendarDay(`${date[1]}-${date[2].padStart(2, '0')}-${date[3].padStart(2, '0')}`) : null,
      cover: coverFor(kind, asset(image, 'data-original')) ?? coverFor(kind, asset(image, 'data-src')) ?? coverFor(kind, asset(image, 'src')),
    });
  }
  const more = [...text.matchAll(/<link\b[^>]*>/gi)].some(([tag]) => hasToken(tag, 'rel', 'next') && attribute(tag, 'href'));
  return { items, more, total: list?.total ?? null, found: Boolean(list), entries: blocks.length };
}

// The AMP story has no publication date. The original image folder can
// predate publication by months, and visible dates belong to sidebar cards.
// Read only the JSON-LD post for this album, preserving its local day.
export function parseAlbumDate(html, pageUrl) {
  const text = String(html).replace(/<!--[\s\S]*?-->/g, '');
  for (const [, tag, body] of text.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script\s*>/gi)) {
    if (attribute(tag, 'type')?.trim().toLowerCase() !== 'application/ld+json') continue;
    let data;
    try { data = JSON.parse(body.trim()); } catch { continue; }
    const posts = data?.['@graph'] ?? data;
    for (const post of Array.isArray(posts) ? posts : [posts]) {
      if (post?.['@type'] !== 'BlogPosting') continue;
      const url = post.url ?? post.mainEntityOfPage?.['@id'];
      if (url !== pageUrl && url !== pageUrl.slice(0, -1)) continue;
      const published = post.datePublished;
      if (typeof published !== 'string' || !Number.isFinite(Date.parse(published))) continue;
      const date = calendarDay(published.split('T', 1)[0]);
      if (date) return date;
    }
  }
  return null;
}

// One story contains every original, in reading order. A resized poster
// still identifies the correct folder. Ignore related albums and resizes.
export function parseStory(html) {
  const text = markup(html);
  const story = text.match(/<amp-story(?=\s|>)[^>]*>/i);
  if (!story) return null;
  const content = text.slice(story.index + story[0].length);
  const end = content.search(/<\/amp-story\s*>/i);
  if (end < 0) return null;
  let base = asset(story[0], 'poster-portrait-src')?.match(ALBUM_IMAGE)?.[1] ?? null;
  const files = new Set();
  for (const [tag] of content.slice(0, end).matchAll(STORY_IMAGE)) {
    const parts = asset(tag, 'src')?.match(ORIGINAL_IMAGE)
      ?? asset(tag, 'data-original')?.match(ORIGINAL_IMAGE)
      ?? asset(tag, 'data-src')?.match(ORIGINAL_IMAGE);
    if (!parts) continue;
    base ??= parts[1];
    if (parts[1] === base) files.add(parts[2]);
  }
  return { title: cleanText(attribute(story[0], 'title')), base: files.size ? base : null, files: [...files] };
}

function videoStream(player, body) {
  const candidates = [player, ...Array.from(body.matchAll(/<source\b[^>]*>/gi), ([tag]) => tag)];
  const levels = [];
  for (const tag of candidates) {
    const direct = asset(tag, 'src');
    const src = direct && VIDEO_STREAM.test(direct) ? direct : asset(tag, 'data-src');
    if (!src || !VIDEO_STREAM.test(src)) continue;
    const label = attribute(tag, 'data-res') ?? attribute(tag, 'res') ?? attribute(tag, 'data-quality') ?? attribute(tag, 'label') ?? '';
    const size = label.match(/(?:^|\b)(?:(\d{2,5})x)?(\d{3,5})p?(?:\b|$)/i);
    const height = Number(size?.[2]) || (/\b4k\b/i.test(label) ? 2160 : /\b8k\b/i.test(label) ? 4320 : 0);
    levels.push({ src, height, width: Number(size?.[1]) || 0, bitrate: Number(attribute(tag, 'data-bitrate')) || 0 });
  }
  return levels[highestLevel(levels)]?.src ?? null;
}

export function parseVideo(html) {
  const text = markup(html);
  // Never take a <source> from a picture, unrelated video or another player.
  const players = [...text.matchAll(/<video\b[^>]*>/gi)];
  const player = players.find(([tag]) => attribute(tag, 'id') === 'video_1') ?? players[0];
  if (!player) return null;
  const content = text.slice(player.index + player[0].length);
  const end = content.search(/<\/?video\b/i);
  const stream = videoStream(player[0], end < 0 ? '' : content.slice(0, end));
  const poster = coverFor('video', asset(player[0], 'poster'))?.large ?? null;
  const h1 = [...text.matchAll(/<h1\b[^>]*>/gi)].find(([tag]) => attribute(tag, 'id') === 'post_title');
  const heading = (h1 && text.slice(h1.index + h1[0].length).split(/<\/h1\s*>/i, 1)[0])
    ?? text.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+-\s+Hentai Cosplay\s*$/i, '');
  return { title: cleanText(heading), poster, stream };
}
