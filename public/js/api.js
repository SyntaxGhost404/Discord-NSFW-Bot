import { calendarDay } from './calendar.js';

// Coalesce hover, focus and navigation requests. A settled promise may only
// be reused for the remaining HTTP lifetime, even if it was a browser hit.
const MAXIMUM_ENTRIES = 80;
const REQUEST_TIMEOUT_MS = 18_000;
const KEEP = new Set(['ok', 'empty', 'end']);
const answers = new Map();

const failure = (code, status = 0) => Object.assign(new Error(`Request failed: ${code}`), { code, status });

function expiresAt(headers, body) {
  if (body.state && !KEEP.has(body.state)) return 0;
  if (body.files?.length === 0 || body.stream === null) return 0;
  const policy = headers.get('Cache-Control') ?? '';
  const maxAge = Number(policy.match(/(?:^|,)\s*max-age\s*=\s*"?(\d+)/i)?.[1]);
  if (!maxAge || /\b(?:no-store|no-cache)\b/i.test(policy)) return 0;
  const now = Date.now();
  const date = Date.parse(headers.get('Date') ?? '');
  const age = Math.max(0, Number(headers.get('Age')) * 1000 || 0, Number.isFinite(date) ? now - date : 0);
  return now + maxAge * 1000 - age;
}

const validString = (value) => typeof value === 'string' && value.length > 0;

// Reject incomplete cached responses before they reach the renderer. An
// invalid record must not poison the promise cache or strand a skeleton.
function validAnswer(path, body) {
  if (path.startsWith('/api/album-date/')) return Boolean(calendarDay(body.date));
  if (path.startsWith('/api/album/')) {
    return Array.isArray(body.files) && (body.files.length === 0 || (validString(body.base) && body.files.every(validString)));
  }
  if (path.startsWith('/api/video/')) {
    return (body.stream === null || validString(body.stream)) && (body.poster == null || validString(body.poster));
  }
  return Array.isArray(body.items) && body.items.every((item) =>
    (item?.kind === 'album' || item?.kind === 'video') && /^[a-z0-9_-]{1,320}$/.test(item.slug ?? '')
    && (item.cover == null || validString(item.cover.large)));
}

async function call(path, entry) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const headers = { Accept: 'application/json' };
  if (entry.refresh) headers['Cache-Control'] = 'no-cache';
  let response;
  let body;
  try {
    response = await fetch(path, { headers, cache: entry.refresh ? 'reload' : 'default', signal: controller.signal });
    body = await response.json();
  } catch (error) {
    if (controller.signal.aborted) throw failure('timeout');
    // A platform error page can be HTML. Retain the status for the notice.
    if (!(error instanceof SyntaxError) || !response) {
      throw failure(globalThis.navigator?.onLine === false ? 'offline' : 'network');
    }
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok || !body || typeof body !== 'object') {
    throw failure(body?.error ?? (response.status === 429 ? 'busy' : 'server'), response.status);
  }
  if (!validAnswer(path, body)) throw failure('unreadable');
  entry.expires = expiresAt(response.headers, body);
  return body;
}

function request(path, { refresh = false } = {}) {
  const known = answers.get(path);
  if (known && (known.pending ? !refresh || known.refresh : !refresh && Date.now() < known.expires)) {
    answers.delete(path);
    answers.set(path, known);
    return known.promise;
  }
  const entry = { pending: true, refresh, expires: 0 };
  entry.promise = call(path, entry);
  answers.delete(path);
  answers.set(path, entry);
  function settle() {
    entry.pending = false;
    // An older request may finish after a retry or eviction.
    if (answers.get(path) === entry && entry.expires <= Date.now()) answers.delete(path);
  }
  entry.promise.then(settle, settle);
  while (answers.size > MAXIMUM_ENTRIES) answers.delete(answers.keys().next().value);
  return entry.promise;
}

export const api = {
  feed: ({ sort, range, page }, options) => request(`/api/feed?${new URLSearchParams({ sort, page: String(page), ...(range ? { range } : {}) })}`, options),
  search: ({ q, page }, options) => request(`/api/search?${new URLSearchParams({ q, page: String(page) })}`, options),
  album: (slug, options) => request(`/api/album/${encodeURIComponent(slug)}`, options),
  albumDate: (slug, options) => request(`/api/album-date/${encodeURIComponent(slug)}`, options),
  video: (slug, options) => request(`/api/video/${encodeURIComponent(slug)}`, options),
};
