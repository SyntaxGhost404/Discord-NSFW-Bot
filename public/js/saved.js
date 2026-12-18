import { coverFor } from './quality.js';
import { normalizeQuery } from './query.js';
import { SAVED_SORTS, SAVED_TYPES } from './text.js';

const PREFIX = 'cosplay-viewer:saved:';
const identity = /^(album|video)\/([a-z0-9_-]{1,320})$/;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const keyOf = ({ kind, slug }) => PREFIX + kind + '/' + slug;

export function readSavedState(search) {
  const params = new URLSearchParams(search);
  const sort = params.get('sort');
  const type = params.get('type');
  return {
    saved: true,
    sort: Object.hasOwn(SAVED_SORTS, sort) ? sort : 'newest',
    type: Object.hasOwn(SAVED_TYPES, type) ? type : 'all',
    q: normalizeQuery(params.get('q')),
  };
}

export function savedPath({ sort, type, q }) {
  const params = new URLSearchParams();
  if (sort !== 'newest') params.set('sort', sort);
  if (type !== 'all') params.set('type', type);
  if (q) params.set('q', q);
  const query = params.toString();
  return query ? '/saved?' + query : '/saved';
}

// One small record per page. Different tabs can change unrelated bookmarks
// without overwriting a whole list. Never store a stream or a photo list.
function record({ kind, slug, title, date, cover, savedAt }) {
  return {
    title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 300) : slug.replace(/[-_]+/g, ' '),
    date: typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    cover: coverFor(kind, cover)?.large ?? null,
    savedAt,
  };
}

function read(storage, key) {
  const match = key.slice(PREFIX.length).match(identity);
  if (!match) return null;
  const raw = storage.getItem(key);
  if (!raw) return null;
  let data;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!Number.isSafeInteger(data?.savedAt) || data.savedAt < 0 || Number.isNaN(new Date(data.savedAt).getTime())) return null;
  const [, kind, slug] = match;
  const item = record({ ...data, kind, slug });
  return { ...item, kind, slug, cover: item.cover ? { large: item.cover } : null };
}

// Access storage lazily, after the age prompt. A browser may throw even
// when reading localStorage. Leave the rest of the viewer usable in that case.
export function createSavedItems(storage = () => localStorage) {
  const listeners = new Set();
  const notify = () => { for (const listener of listeners) listener(); };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onStorage(event) {
      if (event.key === null || event.key.startsWith(PREFIX)) notify();
    },
    get(item) {
      try { return read(storage(), keyOf(item)); } catch { return null; }
    },
    save(item, savedAt = Date.now()) {
      const key = keyOf(item);
      if (!identity.test(key.slice(PREFIX.length))) throw new Error('Invalid saved page');
      const value = JSON.stringify(record({ ...item, cover: item.cover?.large, savedAt }));
      const store = storage();
      if (store.getItem(key) === value) return;
      store.setItem(key, value);
      notify();
    },
    remove(item) {
      storage().removeItem(keyOf(item));
      notify();
    },
    list({ type, sort, q }) {
      const store = storage();
      const items = [];
      const query = q.normalize('NFKC').toLowerCase();
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (!key?.startsWith(PREFIX)) continue;
        const item = read(store, key);
        if (!item || (type !== 'all' && type !== item.kind)) continue;
        if (query && !item.title.normalize('NFKC').toLowerCase().includes(query)) continue;
        items.push(item);
      }
      return items.sort((a, b) => {
        const titles = sort === 'az' || sort === 'za' ? collator.compare(a.title, b.title) : 0;
        const times = sort === 'oldest' ? a.savedAt - b.savedAt : b.savedAt - a.savedAt;
        return (sort === 'za' ? -titles : titles) || times || keyOf(a).localeCompare(keyOf(b));
      });
    },
  };
}
