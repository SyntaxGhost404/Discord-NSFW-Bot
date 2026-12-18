import { calendarDay } from './calendar.js';
import { h } from './dom.js';
import { icon } from './icons.js';
import { day, photos, TEXT } from './text.js';

function control(name, label, glyph) {
  return h('button', { class: 'icon-btn sq ' + name, type: 'button', 'aria-label': label, title: label }, icon(glyph));
}

// Both kinds of page share the same controls. Copy the canonical viewer
// address even if the page came from a search, Saved or a shared deep link.
export function detailHeader({ kind, slug, summary, library, onBack }) {
  const item = { kind, slug };
  const initial = library.get(item);
  item.title = summary?.title || initial?.title;
  item.date = calendarDay(summary?.date) || initial?.date;
  item.cover = summary?.cover || initial?.cover;
  const address = new URL(`/${kind}/${slug}`, location.origin).href;
  const back = control('detail-back', TEXT.back, 'back');
  const copy = control('copy-link', TEXT.copyLink, 'copy');
  const save = control('save-item', TEXT.save, 'bookmark');
  const title = h('h1', { class: 'detail-title', id: kind + '-' + slug }, item.title ?? '');
  const meta = h('p', { class: 'detail-meta' }, day(item.date) || (kind === 'video' ? TEXT.video : ''));
  const status = h('span', { class: 'sr-only', role: 'status' });
  const element = h('header', { class: 'bar detail-bar' },
    h('div', { class: 'bar-row' }, back, h('div', { class: 'detail-heading' }, title, meta),
      h('div', { class: 'detail-actions' }, copy, save), status));

  let photoCount = '';
  let copyAttempt = 0;
  let copyTimer;
  let saveTimer;

  function renderAlbumMeta() {
    meta.textContent = [photoCount, day(item.date)].filter(Boolean).join(' · ');
  }

  // A bookmark can be created, changed in another tab or removed while
  // either request is in flight. Only fill the fields that just arrived.
  function completeBookmark(fields) {
    const existing = library.get(item);
    if (!existing) return;
    try { library.save({ ...existing, ...fields }, existing.savedAt); } catch { /* Keep the previous snapshot. */ }
  }

  function showBookmark(saved) {
    const label = saved ? TEXT.unsave : TEXT.save;
    save.setAttribute('aria-pressed', String(saved));
    save.setAttribute('aria-label', label);
    save.title = label;
    delete save.dataset.feedback;
    save.replaceChildren(icon('bookmark'));
  }
  showBookmark(Boolean(initial));
  const unsubscribe = library.subscribe(() => {
    const saved = Boolean(library.get(item));
    if (saved !== (save.getAttribute('aria-pressed') === 'true')) showBookmark(saved);
  });

  back.addEventListener('click', onBack);
  copy.addEventListener('click', async () => {
    const attempt = ++copyAttempt;
    let copied = false;
    try {
      await navigator.clipboard.writeText(address);
      copied = true;
    } catch {
      // Clipboard access can be unavailable or denied, including on HTTPS.
    }
    if (attempt !== copyAttempt) return;
    clearTimeout(copyTimer);
    copy.dataset.feedback = copied ? 'copied' : 'failed';
    copy.replaceChildren(icon(copied ? 'check' : 'close'));
    status.textContent = copy.title = copied ? TEXT.copied : TEXT.linkFailed;
    copyTimer = setTimeout(() => {
      delete copy.dataset.feedback;
      copy.title = TEXT.copyLink;
      copy.replaceChildren(icon('copy'));
    }, 1600);
  });

  save.addEventListener('click', () => {
    clearTimeout(saveTimer);
    const saving = save.getAttribute('aria-pressed') !== 'true';
    try {
      if (saving) library.save(item);
      else library.remove(item);
      showBookmark(saving);
      save.dataset.feedback = saving ? 'saved' : 'removed';
      status.textContent = saving ? TEXT.saved : TEXT.removed;
    } catch {
      // Quota errors must never leave a filled bookmark for an unsaved page.
      save.dataset.feedback = 'failed';
      save.replaceChildren(icon('close'));
      status.textContent = save.title = TEXT.saveFailed;
      saveTimer = setTimeout(() => showBookmark(Boolean(library.get(item))), 1600);
    }
  });

  return {
    element, back,
    get hasDate() { return Boolean(item.date); },
    setDate(date) {
      item.date = date;
      renderAlbumMeta();
      completeBookmark({ date });
    },
    update(name, cover, count) {
      title.textContent = name || item.title || '';
      if (kind === 'album') {
        photoCount = count ? photos(count) : '';
        renderAlbumMeta();
      }
      item.title = summary?.title || name || item.title;
      item.cover ??= cover ? { large: cover } : null;
      completeBookmark({ title: item.title, cover: item.cover, ...(item.date && { date: item.date }) });
    },
    destroy() {
      copyAttempt += 1;
      clearTimeout(copyTimer);
      clearTimeout(saveTimer);
      unsubscribe();
    },
  };
}
