import { api } from './api.js';
import { MAXIMUM_QUERY_LENGTH, normalizeQuery } from './query.js';
import { clear, h, reducedMotion } from './dom.js';
import { icon } from './icons.js';
import { mark } from './mark.js';
import { banner, imageWatch, listOutcome, noticeElement, problem, searchable, whenOnline } from './notices.js';
import { savedPath } from './saved.js';
import { day, NOTICE, RANGE_LABELS, RANGED_SORTS, results, savedDate, SAVED_SORTS, SAVED_TYPES, SORT_LABELS, TEXT } from './text.js';

// Start loading the next page this far before the end of the list.
const LOOKAHEAD = 1600;
const SKELETONS = 8;
const SAVED_BATCH = 40;
// Covers that fail, with none loading, before the feed says the image server
// is refusing them.
const COVERS_DOWN = 6;
// A list the site sends a few albums at a time loads its pages this far
// apart, rather than in one burst.
const LIMITED_PACE = 350;
// Pages in a row that add nothing new before the list stops (a site that
// repeats a page would otherwise be read forever). Lists the site sends a
// few albums at a time repeat albums between new ones, so they get longer.
const STALE_PAGES = 2;
const LIMITED_STALE_PAGES = 6;

export function readFeedState(search) {
  const params = new URLSearchParams(search);
  const q = normalizeQuery(params.get('q'));
  if (q) return { q, sort: 'recent', range: 'all' };
  const sort = Object.hasOwn(SORT_LABELS, params.get('sort') ?? '') ? params.get('sort') : 'recent';
  const range = RANGED_SORTS.has(sort) && Object.hasOwn(RANGE_LABELS, params.get('range') ?? '') ? params.get('range') : 'all';
  return { q: '', sort, range };
}

export function feedPath(state) {
  if (state.saved) return savedPath(state);
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  else {
    if (state.sort !== 'recent') params.set('sort', state.sort);
    if (state.range !== 'all') params.set('range', state.range);
  }
  const query = params.toString();
  return query ? `/?${query}` : '/';
}

export const sameFeed = (a, b) => a.saved === b.saved && a.q === b.q && a.sort === b.sort
  && a.range === b.range && a.type === b.type;

function cover(item, { images: watch, failedCovers }) {
  const frame = h('div', { class: 'cover sq' });
  const fail = (tryAgain) => {
    const missing = icon('missing', 26);
    frame.classList.add('failed');
    frame.append(missing);
    if (tryAgain) failedCovers.add(() => {
      if (!frame.isConnected) return;
      missing.remove();
      frame.classList.remove('failed');
      tryAgain();
    });
  };
  if (item.cover?.large) {
    // Older HTTP cache entries may still name a resized video poster.
    const original = item.cover.large.replace(/\/p=[0-9x]+\//, '/');
    const loadOriginal = (retry = false) => {
      const image = h('img', {
        alt: '',
        loading: 'lazy',
        decoding: 'async',
        referrerpolicy: 'no-referrer',
        draggable: 'false',
      });
      image.addEventListener('load', () => {
        frame.classList.add('loaded');
        watch.loaded();
      }, { once: true });
      image.addEventListener('error', () => {
        image.remove();
        image.removeAttribute('src');
        if (retry) {
          fail(() => loadOriginal(true));
          watch.failed();
          return;
        }
        // WebKit can keep a failed image broken when the same URL is
        // reassigned. Retry in a new element without changing the asset.
        // A retained Home or Saved grid can be detached when the network
        // returns. Its lazy image still needs a new source on the next visit.
        const again = () => { if (frame.closest('.feed')) loadOriginal(true); };
        if (navigator.onLine === false) whenOnline(again);
        else setTimeout(again, 700);
      }, { once: true });
      frame.prepend(image);
      image.src = original;
    };
    loadOriginal();
  } else {
    fail();
  }
  if (item.kind === 'video') frame.append(h('span', { class: 'badge sq', role: 'img', 'aria-label': TEXT.video }, icon('play', 14)));
  return frame;
}

export function createFeed({ initial, library, onOpen, onOpenSaved, onBack, onPickSort, onStateChange }) {
  const saved = Boolean(initial.saved);
  const orders = saved ? SAVED_SORTS : SORT_LABELS;
  const placeholder = saved ? TEXT.searchSaved : TEXT.searchPlaceholder;
  let state = { ...initial };
  let browseState = state.q ? { q: '', sort: 'recent', range: 'all' } : { ...state };
  let searching = Boolean(state.q);
  let list = null;
  let active = true;
  let savedChanged = false;
  let nextTimer = null;
  let cancelOnline = null;

  const barRow = h('div', { class: 'bar-row' });
  const filters = h('div', { class: 'filters' });
  const grid = h('ul', { class: 'grid' });
  const status = h('div', { class: 'feed-status', 'aria-live': 'polite' });
  const manualPaging = typeof IntersectionObserver !== 'function';
  const sentinel = h('div', { class: 'sentinel', 'aria-hidden': 'true' });
  const notes = banner();
  const element = h('div', { class: saved ? 'feed saved-feed' : 'feed' },
    h('header', { class: 'bar feed-bar' }, barRow, filters),
    h('main', { class: 'feed-main', 'aria-label': saved ? TEXT.saved : TEXT.app }, notes.element, grid, status, sentinel));

  function prefetch(item) {
    if (!active) return;
    (item.kind === 'video' ? api.video(item.slug) : api.album(item.slug)).catch(() => {});
  }

  function card(item, current) {
    const date = saved ? savedDate(item.savedAt) : day(item.date);
    const link = h('a', { class: 'card', href: `/${item.kind}/${item.slug}` },
      cover(item, current),
      h('span', { class: 'card-title' }, item.title),
      date ? h('span', { class: 'card-date' }, date) : null);
    link.addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      onOpen(item, link);
    });
    // Sorting a local collection can move many cards beneath a stationary
    // pointer. Fetch Saved details only when the user opens a page.
    if (!saved) {
      let timer = null;
      link.addEventListener('pointerenter', (event) => {
        if (event.pointerType === 'mouse') timer = setTimeout(() => prefetch(item), 150);
      });
      link.addEventListener('pointerleave', () => clearTimeout(timer));
      link.addEventListener('focus', () => prefetch(item));
    }
    return h('li', { class: 'cell' }, link);
  }

  function renderBar() {
    if (searching) {
      const input = h('input', {
        class: 'search-input',
        type: 'search',
        name: 'q',
        value: state.q,
        placeholder,
        'aria-label': placeholder,
        enterkeyhint: 'search',
        autocomplete: 'off',
        autocapitalize: 'none',
        spellcheck: 'false',
        maxlength: String(MAXIMUM_QUERY_LENGTH),
      });
      const clearButton = h('button', { class: 'search-clear', type: 'button', 'aria-label': TEXT.clear, hidden: !state.q }, icon('close', 18));
      input.addEventListener('input', () => {
        clearButton.hidden = input.value === '';
      });
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault();
        closeSearch();
        barRow.querySelector('[aria-label="' + TEXT.search + '"]')?.focus({ preventScroll: true });
      });
      clearButton.addEventListener('click', () => {
        input.value = '';
        clearButton.hidden = true;
        input.focus();
      });
      const form = h('form', { class: 'search-form', role: 'search' },
        h('label', { class: 'search-field sq' }, icon('search', 18), input, clearButton));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const q = normalizeQuery(input.value);
        input.blur();
        if (q) apply(saved ? { ...state, q } : { q, sort: 'recent', range: 'all' });
        else closeSearch();
      });
      const close = h('button', { class: 'btn btn-secondary btn-small sq', type: 'button' }, TEXT.cancel);
      close.addEventListener('click', closeSearch);
      barRow.replaceChildren(form, close);
      if (!state.q) requestAnimationFrame(() => { if (active) input.focus(); });
      return;
    }
    const home = h('button', { class: 'wordmark', type: 'button', 'aria-label': TEXT.toTop },
      saved ? null : mark(28), h('span', {}, saved ? TEXT.saved : TEXT.app));
    home.addEventListener('click', () => scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' }));
    const search = h('button', { class: 'icon-btn sq', type: 'button', 'aria-label': TEXT.search }, icon('search'));
    search.addEventListener('click', () => {
      searching = true;
      renderBar();
      renderFilters();
    });
    const sort = h('button', { class: 'icon-btn sq', type: 'button', 'aria-label': TEXT.sort, 'aria-haspopup': 'dialog' }, icon('sort'));
    sort.addEventListener('click', () => onPickSort(state.sort));
    const spacer = h('span', { class: 'spacer' });
    if (saved) {
      const back = h('button', { class: 'icon-btn sq saved-back', type: 'button', 'aria-label': TEXT.back, onClick: onBack }, icon('back'));
      barRow.replaceChildren(back, home, spacer, search, sort);
    } else {
      const open = h('button', { class: 'icon-btn sq open-saved', type: 'button', 'aria-label': TEXT.saved, title: TEXT.saved, onClick: onOpenSaved }, icon('bookmark'));
      barRow.replaceChildren(home, spacer, search, sort, open);
    }
  }

  function renderFilters() {
    if (state.q && !saved) {
      // The site's count, only when it can be trusted.
      const counted = list && !list.outcome && !list.limited && list.total != null;
      const label = counted ? `“${state.q}” · ${results(list.total)}` : `“${state.q}”`;
      filters.replaceChildren(h('p', { class: 'filter-note' }, label));
      return;
    }
    if (searching && !saved) {
      filters.replaceChildren();
      return;
    }
    const sortChip = h('button', { class: 'chip chip-select sq', type: 'button', 'aria-haspopup': 'dialog' }, h('span', {}, orders[state.sort]), icon('down', 16));
    sortChip.addEventListener('click', () => onPickSort(state.sort));
    const chips = [sortChip];
    if (saved || RANGED_SORTS.has(state.sort)) {
      const field = saved ? 'type' : 'range';
      for (const [value, label] of Object.entries(saved ? SAVED_TYPES : RANGE_LABELS)) {
        const chip = h('button', { class: 'chip sq', type: 'button', 'aria-pressed': String(value === state[field]) }, label);
        chip.addEventListener('click', () => {
          if (value === state[field]) return;
          apply({ ...state, [field]: value });
          const selected = filters.querySelector('[aria-pressed=true]');
          selected?.focus({ preventScroll: true });
          selected?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
        });
        chips.push(chip);
      }
    }
    filters.replaceChildren(...chips);
  }

  // Asks for the page that failed or came back unreadable once more.
  function retry() {
    list.error = null;
    list.outcome = null;
    list.more = true;
    if (list.page === 0) showSkeletons();
    load(true);
  }

  function renderStatus() {
    if (!list) return;
    if (list.error) {
      status.replaceChildren(noticeElement(saved ? { ...NOTICE.saved.unavailable, retry: true } : problem(list.error), retry));
    } else if (list.loading && list.page > 0) {
      status.replaceChildren(h('div', { class: 'loader', role: 'progressbar', 'aria-label': 'Loading' }, h('span', { class: 'sq' }), h('span', { class: 'sq' }), h('span', { class: 'sq' })));
    } else if (saved && list.outcome === 'empty') {
      status.replaceChildren(noticeElement(state.q || state.type !== 'all' ? NOTICE.saved.filtered : NOTICE.saved.empty));
    } else if (list.outcome) {
      status.replaceChildren(noticeElement(listOutcome(list.outcome, state), retry));
    } else if (!list.more) {
      // Stopping because the site kept repeating itself is not the end of
      // the list, and the viewer says so.
      status.replaceChildren(h('p', { class: 'end' }, list.repeating ? NOTICE.feed.repeating : state.q ? TEXT.endOfResults : TEXT.end));
    } else if (manualPaging && list.page > 0) {
      const next = h('button', { class: 'btn btn-secondary sq', type: 'button' }, TEXT.more);
      next.addEventListener('click', () => load());
      status.replaceChildren(next);
    } else {
      status.replaceChildren();
    }
  }

  // Something that affects the whole list: covers the image server will not
  // send, or a search the site sends a few albums at a time.
  function recoverCovers() {
    if (!list) return;
    list.resumeImages = !active;
    if (active) {
      const failed = [...list.failedCovers];
      list.failedCovers.clear();
      for (const retry of failed) retry();
    }
  }

  function renderBanner() {
    if (list?.coversDown) notes.show(NOTICE.feed.coversDown, recoverCovers);
    else if (list?.limited) notes.show({ title: NOTICE.search.limited });
    else notes.hide();
  }

  function showSkeletons() {
    clear(grid);
    for (let index = 0; index < SKELETONS; index += 1) {
      grid.append(h('li', { class: 'cell skeleton-cell', 'aria-hidden': 'true' }, h('div', { class: 'cover sq skeleton' }), h('span', { class: 'skeleton-line sq' }), h('span', { class: 'skeleton-line short sq' })));
    }
  }

  function nearEnd() {
    return sentinel.getBoundingClientRect().top < innerHeight + LOOKAHEAD;
  }

  // Keep the same grid, original image loading, paging and retry controls as
  // Home. Sorting and filtering Saved never need a call to the source site.
  function savedPage(current) {
    current.items ??= library.list(state);
    const end = Math.max(current.count + SAVED_BATCH, current.restoreCount);
    return {
      items: current.items.slice(current.count, end),
      more: end < current.items.length,
      state: current.items.length ? 'ok' : 'empty',
    };
  }

  async function load(refresh = false) {
    if (!active || !list || list.loading || !list.more || list.error || list.outcome) return;
    clearTimeout(nextTimer);
    cancelOnline?.();
    const current = list;
    // The site matches only letters and numbers; say so without asking it.
    if (!saved && state.q && !searchable(state.q)) {
      clear(grid);
      current.outcome = 'nothing';
      current.more = false;
      renderStatus();
      return;
    }
    current.loading = true;
    renderStatus();
    const page = current.page + 1;
    try {
      const data = saved ? savedPage(current) : state.q
        ? await api.search({ q: state.q, page }, { refresh })
        : await api.feed({ sort: state.sort, range: state.range === 'all' ? null : state.range, page }, { refresh });
      if (current !== list) return;
      if (current.page === 0) clear(grid);
      // Answers cached from before lists had a state are read by their
      // albums.
      const outcome = data.state ?? (data.items?.length > 0 ? 'ok' : page > 1 ? 'end' : 'empty');
      if (outcome === 'ok' || outcome === 'end') {
        const fragment = document.createDocumentFragment();
        const before = current.count;
        for (const item of data.items) {
          const key = `${item.kind}/${item.slug}`;
          if (current.seen.has(key)) continue;
          current.seen.add(key);
          fragment.append(card(item, current));
          current.count += 1;
        }
        grid.append(fragment);
        current.page = page;
        current.limited ||= Boolean(data.limited);
        current.total = current.limited ? null : (data.total ?? current.total);
        current.stale = data.items.length > 0 && current.count === before ? current.stale + 1 : 0;
        current.repeating = current.stale >= (current.limited ? LIMITED_STALE_PAGES : STALE_PAGES);
        current.more = outcome === 'ok' && Boolean(data.more) && data.items.length > 0 && !current.repeating;
      } else {
        // Empty, refused, missing, or unreadable: the same page is what a
        // retry asks for, so the page count stays.
        current.outcome = outcome;
        current.more = false;
      }
    } catch (error) {
      if (current !== list) return;
      if (current.page === 0) clear(grid);
      current.error = error;
      if (error.code === 'offline') {
        cancelOnline = whenOnline(() => {
          if (active && list === current && current.error?.code === 'offline') retry();
        });
      }
    }
    current.loading = false;
    renderStatus();
    renderBanner();
    if (state.q && !saved) renderFilters();
    // A tall screen may still show the end of the list.
    if (current.limited) current.nextAt = performance.now() + LIMITED_PACE;
    fillIfNeeded();
  }

  function fillIfNeeded() {
    if (manualPaging || !active || !list || list.loading || !list.more || !nearEnd()) return;
    clearTimeout(nextTimer);
    const expected = list;
    nextTimer = setTimeout(() => {
      if (list === expected && nearEnd()) load();
    }, Math.max(0, (list.nextAt || 0) - performance.now()));
  }

  function resetList(restoreCount = 0) {
    clearTimeout(nextTimer);
    cancelOnline?.();
    savedChanged = false;
    const fresh = { page: 0, more: true, loading: false, error: null, outcome: null, limited: false, coversDown: false, stale: 0, total: null, count: 0, seen: new Set(), restoreCount };
    fresh.failedCovers = new Set();
    fresh.images = imageWatch((failing) => {
      fresh.coversDown = failing;
      if (list === fresh) renderBanner();
    }, COVERS_DOWN);
    list = fresh;
    renderBanner();
  }

  function apply(next, { silent = false } = {}) {
    state = { ...next };
    if (!state.q) browseState = { ...state };
    searching = Boolean(state.q);
    resetList();
    renderBar();
    renderFilters();
    if (!saved) showSkeletons();
    renderStatus();
    scrollTo({ top: 0 });
    if (!silent) onStateChange(state);
    load();
  }

  function closeSearch() {
    searching = false;
    if (state.q) apply(saved ? { ...state, q: '' } : browseState);
    else {
      renderBar();
      renderFilters();
    }
  }

  function refreshSaved() {
    // Defer changes behind a detail page or dialog until the grid returns.
    if (!active) {
      savedChanged = true;
      return;
    }
    const selected = grid.contains(document.activeElement) ? document.activeElement.getAttribute('href') : null;
    resetList(list.count);
    load();
    if (selected) (grid.querySelector(`a[href="${selected}"]`) ?? barRow.querySelector('button'))?.focus({ preventScroll: true });
  }

  if (!manualPaging) {
    new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) fillIfNeeded();
    }, { rootMargin: `0px 0px ${LOOKAHEAD}px 0px` }).observe(sentinel);
  }

  addEventListener('online', recoverCovers);
  if (saved) library.subscribe(refreshSaved);
  apply(state, { silent: true });

  return {
    element,
    get state() {
      return state;
    },
    apply,
    setActive(value) {
      active = value;
      element.inert = !value;
      clearTimeout(nextTimer);
      if (!active) return;
      if (savedChanged) refreshSaved();
      if (list.resumeImages) recoverCovers();
      if (list.error?.code === 'offline' && navigator.onLine !== false) retry();
      else fillIfNeeded();
    },
  };
}
