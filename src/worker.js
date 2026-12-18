import { parseAlbumDate, parseListing, parseStory, parseVideo } from './parse.js';
import {
  albumPageUrl,
  albumUrl,
  feedUrl,
  isSlug,
  MAXIMUM_PAGE,
  normalizeQuery,
  RANGES,
  searchUrl,
  SORTS,
  ORIGIN,
  videoUrl,
} from './source.js';

// The browser loads the app as static files and calls these routes, which
// read the source site and answer with plain JSON:
//
//   GET /api/feed?sort=<sort>&range=<day|week|month|year>&page=<n>
//   GET /api/search?q=<text>&page=<n>
//   GET /api/album/<slug>
//   GET /api/album-date/<slug>
//   GET /api/video/<slug>
//
// Only fixed paths on the source site are ever requested, so the Worker is
// never an open proxy.

const UPSTREAM_HEADERS = Object.freeze({
  Accept: 'text/html,application/xhtml+xml',
  'Accept-Language': 'en-US,en;q=0.8',
  // The desktop layout lists 20 albums per page; the mobile layout lists 10.
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
});
const UPSTREAM_TIMEOUT_MS = 9_000;
// A cold keyword query can outlast an ordinary listing. Leave another
// four seconds for the browser to receive the result within its deadline.
const SEARCH_TIMEOUT_MS = 14_000;
const MAX_HTML_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
// Seconds that browsers and Cloudflare may reuse an answer. A page the site
// says it does not have is kept only briefly, so a passing problem on the
// site never sticks.
const LIST_TTL = 120;
const ITEM_TTL = 86_400;
const VIDEO_TTL = 600;
const MISSING_TTL = 60;
// The site lists 20 albums a page. For some searches it sends only a couple
// a page while claiming thousands of results, a total that also changes
// from page to page; such a list is `limited` and its total is not shown.
// (Rankings link a next page even when it is empty, so a short ranking page
// alone proves nothing.)
const PAGE_SIZE = 20;
const LIMITED_PAGE = 5;
const API_HEADERS = Object.freeze({
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
});

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function json(body, status = 200, ttl = 0, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...API_HEADERS, 'Cache-Control': ttl > 0 ? `public, max-age=${ttl}` : 'no-store', ...extra },
  });
}

// Enforce the size limit on decoded bytes as well as Content-Length.
// A stream can fail after fetch() has already returned its headers.
async function readPage(response) {
  if (Number(response.headers.get('content-length')) > MAX_HTML_BYTES) {
    await response.body?.cancel();
    throw new HttpError(502, 'upstream');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_HTML_BYTES) {
        await reader.cancel();
        throw new HttpError(502, 'upstream');
      }
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
    return parts.join('');
  } finally {
    reader.releaseLock();
  }
}

function sourceLocation(location, base) {
  let next;
  try {
    next = new URL(location, base);
  } catch {
    throw new HttpError(502, 'moved');
  }
  if (next.origin !== ORIGIN || next.username || next.password) throw new HttpError(502, 'moved');
  return next.href;
}

// Follow only same-origin redirects and give one temporary gateway or
// transport failure a second chance within the original deadline. Never
// retry refusals, challenges, rate limits or a server's Retry-After reply.
async function upstream(url, ttl, refresh, timeout = UPSTREAM_TIMEOUT_MS) {
  const deadline = Date.now() + timeout;
  const signal = AbortSignal.timeout(timeout);
  let cache = refresh || ttl === 0
    ? { cache: 'no-store' }
    : { cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': ttl, 404: MISSING_TTL, '400-403': 0, '405-599': 0 } } };
  let redirects = 0;
  let retried = false;
  while (redirects <= MAX_REDIRECTS) {
    let temporary = false;
    try {
      if (signal.aborted) throw new HttpError(504, 'timeout');
      const response = await fetch(url, { headers: UPSTREAM_HEADERS, redirect: 'manual', signal, ...cache });
      if (response.url && new URL(response.url).origin !== ORIGIN) {
        await response.body?.cancel();
        throw new HttpError(502, 'moved');
      }
      if (response.status === 403 || response.status === 429 || response.headers.get('cf-mitigated') === 'challenge') {
        await response.body?.cancel();
        throw new HttpError(502, 'blocked');
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const next = response.headers.get('location');
        if (!next) throw new HttpError(502, 'moved');
        url = sourceLocation(next, url);
        redirects += 1;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404 || response.status === 410) throw new HttpError(404, 'not_found');
        temporary = [502, 503, 504].includes(response.status) && !response.headers.has('Retry-After');
        throw new HttpError(502, 'upstream');
      }
      return await readPage(response);
    } catch (error) {
      if (signal.aborted || error?.name === 'TimeoutError') throw new HttpError(504, 'timeout');
      if (!retried && (temporary || error instanceof TypeError) && deadline - Date.now() >= 2000) {
        retried = true;
        cache = { cache: 'no-store' };
        await new Promise((resolve) => setTimeout(resolve, 200));
        continue;
      }
      if (error instanceof HttpError) throw error;
      throw new HttpError(504, 'unreachable');
    }
  }
  throw new HttpError(502, 'moved');
}

function pageOf(url) {
  const raw = url.searchParams.get('page') ?? '1';
  const page = /^\d{1,5}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!(page >= 1 && page <= MAXIMUM_PAGE)) throw new HttpError(400, 'bad_page');
  return page;
}

// A list answer says what the site gave back, so the app can say so too:
//
//   ok          albums (`limited` when the site sends only a few per page)
//   empty       the site found nothing, as for a search without matches
//   end         past the last page
//   refused     the site answered this search with "not found"
//   missing     the site answered this sort or ranking with "not found"
//   unreadable  a page came back, but its list could not be read
function listAnswer(body) {
  const ttl = { ok: LIST_TTL, empty: LIST_TTL, end: LIST_TTL, refused: MISSING_TTL, missing: MISSING_TTL }[body.state] ?? 0;
  return json(body, 200, ttl);
}

async function listing(source, page, kind, refresh) {
  let html;
  try {
    html = await upstream(source, LIST_TTL, refresh, kind === 'search' ? SEARCH_TIMEOUT_MS : UPSTREAM_TIMEOUT_MS);
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 404) throw error;
    const state = page > 1 ? 'end' : kind === 'search' ? 'refused' : 'missing';
    return listAnswer({ page, items: [], more: false, total: null, state, limited: false });
  }
  const { items, more, total, found, entries } = parseListing(html);
  let state = 'ok';
  if (!found || (entries > 0 && items.length === 0) || (entries === 0 && page === 1 && total > 0)) state = 'unreadable';
  else if (entries === 0) state = page > 1 ? 'end' : 'empty';
  if (state === 'unreadable') console.warn(JSON.stringify({ message: 'Unreadable list page.', source, found, entries, total }));
  const limited = state === 'ok' && more && page < MAXIMUM_PAGE && items.length <= LIMITED_PAGE && total !== null && total > page * PAGE_SIZE;
  return listAnswer({ page, items, more: state === 'ok' && more && page < MAXIMUM_PAGE, total: limited ? null : total, state, limited });
}

// The site sent a page, but not one the parser understands: most likely its
// markup changed. Logged, so the change gets noticed.
function unreadable(kind, slug) {
  console.warn(JSON.stringify({ message: 'Unreadable page.', kind, slug }));
  throw new HttpError(502, 'unreadable');
}

async function route(url, refresh) {
  const { pathname } = url;
  if (pathname === '/api/feed') {
    const sort = url.searchParams.get('sort') || 'recent';
    if (!Object.hasOwn(SORTS, sort)) throw new HttpError(400, 'bad_sort');
    const requested = url.searchParams.get('range');
    const range = requested && requested !== 'all' ? requested : null;
    if (range && (!SORTS[sort].ranged || !RANGES.includes(range))) throw new HttpError(400, 'bad_range');
    const page = pageOf(url);
    return listing(feedUrl(sort, range, page), page, 'feed', refresh);
  }
  if (pathname === '/api/search') {
    const query = normalizeQuery(url.searchParams.get('q'));
    if (!query) throw new HttpError(400, 'bad_query');
    const page = pageOf(url);
    return listing(searchUrl(query, page), page, 'search', refresh);
  }
  const item = pathname.match(/^\/api\/(album|album-date|video)\/([^/]+)$/);
  if (item) {
    const [, kind, slug] = item;
    if (!isSlug(slug)) throw new HttpError(400, 'bad_slug');
    if (kind === 'album-date') {
      const page = albumPageUrl(slug);
      const date = parseAlbumDate(await upstream(page, ITEM_TTL, refresh), page);
      if (!date) unreadable(kind, slug);
      return json({ date }, 200, ITEM_TTL);
    }
    if (kind === 'album') {
      const album = parseStory(await upstream(albumUrl(slug), ITEM_TTL, refresh));
      if (!album) unreadable('album', slug);
      return json({ slug, title: album.title, base: album.base, files: album.files }, 200, album.files.length > 0 ? ITEM_TTL : MISSING_TTL);
    }
    // Playback URLs may contain expiring signatures. A full retry always
    // re-reads the page, and a signed URL never enters the browser cache.
    const video = parseVideo(await upstream(videoUrl(slug), 0, refresh));
    if (!video) unreadable('video', slug);
    const ttl = !video.stream ? MISSING_TTL : video.stream.includes('?') ? 0 : VIDEO_TTL;
    return json({ slug, ...video }, 200, ttl);
  }
  throw new HttpError(404, 'not_found');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ error: 'method_not_allowed' }, 405, 0, { Allow: 'GET, HEAD' });
    }
    let answer;
    try {
      const refresh = /\bno-cache\b/i.test(request.headers.get('Cache-Control') ?? '');
      answer = await route(url, refresh);
    } catch (error) {
      if (error instanceof HttpError) answer = json({ error: error.code }, error.status);
      else {
        console.error(JSON.stringify({ message: 'Unexpected API error.', path: url.pathname, error: String(error?.stack ?? error) }));
        answer = json({ error: 'internal' }, 500);
      }
    }
    return request.method === 'HEAD' ? new Response(null, answer) : answer;
  },
};
