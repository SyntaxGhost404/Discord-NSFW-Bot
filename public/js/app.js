import { createAlbumView } from './album.js';
import { settle } from './dom.js';
import { createFeed, feedPath, readFeedState, sameFeed } from './feed.js';
import { ageGate } from './gate.js';
import { openLightbox } from './lightbox.js';
import { openSortSheet } from './sort.js';
import { startSquircles } from './squircle.js';
import { RANGED_SORTS } from './text.js';
import { createVideoView } from './video.js';

// Routes:
//   /                      the feed (?sort=, &range=, or ?q= for a search)
//   /album/<slug>          an album, over the feed
//   /video/<slug>          a video, over the feed
// The sort sheet and the photo viewer are history entries too, so the back
// button or gesture closes them first.

const root = document.getElementById('app');
startSquircles(document.body);
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

// Album and video names on the site are lowercase; a link typed or shared
// with capitals still opens the album.
function currentRoute() {
  const match = location.pathname.match(/^\/(album|video)\/([a-z0-9_-]{1,320})\/?$/i);
  return match ? { kind: match[1].toLowerCase(), slug: match[2].toLowerCase() } : { kind: 'feed', state: readFeedState(location.search) };
}

// The address a route is shown under, so the address bar never names a page
// the app is not showing.
const addressOf = (route) => (route.kind === 'feed' ? feedPath(route.state) : `/${route.kind}/${route.slug}`);

function start() {
  let feed = null;
  let detail = null;
  let overlay = null;
  let afterBack = null;
  let navigation = 0;
  const depth = () => history.state?.depth ?? 0;

  // Direct entries (including reloads) have no in-app parent.
  history.replaceState({ depth: 0 }, '', addressOf(currentRoute()));

  function onStateChange(state) {
    history.replaceState(history.state, '', feedPath(state));
  }

  function back(then) {
    if (afterBack) return;
    if (depth() > 0) {
      afterBack = typeof then === 'function' ? then : () => {};
      history.back();
    } else {
      history.replaceState({ depth: 0 }, '', feed ? feedPath(feed.state) : '/');
      render();
    }
  }

  function onOpen(item, link) {
    if (detail || overlay || afterBack) return;
    const { kind, slug, title, date } = item;
    history.pushState({ depth: depth() + 1, item: { kind, slug, title, date } }, '', `/${kind}/${slug}`);
    render(link);
  }

  // Store only the index. The album already owns the filenames, which can
  // number in the thousands. Forward can reopen either kind of dialog.
  function pushOverlay(kind, index) {
    if (overlay || afterBack) return;
    history.pushState({ ...history.state, depth: depth() + 1, overlay: kind, index }, '', location.href);
    render();
  }

  function ensureFeed(state) {
    if (!feed) {
      feed = createFeed({ initial: state, onOpen, onPickSort: () => pushOverlay('sort'), onStateChange });
      root.append(feed.element);
    } else if (!sameFeed(feed.state, state)) {
      feed.apply(state, { silent: true });
    }
  }

  function openDetail(route, summary, from) {
    const create = route.kind === 'album' ? createAlbumView : createVideoView;
    const view = create({
      slug: route.slug,
      summary: summary?.slug === route.slug ? summary : null,
      onBack: back,
      onOpenPhoto: (index) => pushOverlay('photo', index),
    });
    detail = { ...route, view, from };
    root.append(view.element);
    requestAnimationFrame(() => {
      if (detail?.view !== view) return;
      view.element.classList.add('open');
      if (overlay) return;
      // From a card, put the keyboard on Back. A direct link opens quietly.
      view.element.tabIndex = -1;
      (from ? view.focusTarget : view.element).focus({ preventScroll: true });
    });
  }

  async function closeDetail() {
    const closing = detail;
    detail = null;
    closing.view.element.inert = true;
    closing.view.destroy();
    closing.view.element.classList.remove('open');
    await settle(closing.view.element, 450);
    closing.view.element.remove();
    if (detail || overlay) return;
    const link = closing.from?.isConnected ? closing.from : feed?.element.querySelector(`a[href="/${closing.kind}/${closing.slug}"]`);
    (link ?? feed?.element.querySelector('.wordmark'))?.focus({ preventScroll: true });
  }

  function showSort() {
    const controller = openSortSheet({
      current: feed.state.sort,
      requestClose: back,
      onPick: (sort) => back(() => {
        if (detail || overlay) return;
        const next = { q: '', sort, range: RANGED_SORTS.has(sort) ? feed.state.range : 'all' };
        if (!sameFeed(next, feed.state)) feed.apply(next);
        feed.element.querySelector('.chip-select')?.focus({ preventScroll: true });
      }),
    });
    overlay = { kind: 'sort', controller };
  }

  async function showPhoto(index, version) {
    const view = detail.view;
    // Forward can jump from the feed straight to an open photo. Wait for
    // that specific album and ignore it if the user has already moved on.
    const album = await view.ready;
    if (version !== navigation || detail?.view !== view) return;
    if (!album?.files.length) {
      back();
      return;
    }
    const controller = openLightbox({
      base: album.base,
      files: album.files,
      index,
      requestClose: back,
      onChange: (position) => {
        const state = history.state;
        if (state?.overlay === 'photo' && state.index !== position) {
          history.replaceState({ ...state, index: position }, '', location.href);
        }
      },
    });
    overlay = { kind: 'photo', controller, view };
  }

  function render(opener = null) {
    const version = ++navigation;
    const route = currentRoute();
    const state = history.state ?? {};
    const sameDetail = detail && route.kind === detail.kind && route.slug === detail.slug;
    const closing = overlay;
    if (closing) {
      overlay = null;
      closing.controller.close().then(() => {
        if (version !== navigation || overlay) return;
        if (closing.kind === 'photo' && detail?.view === closing.view) {
          closing.view.showPhoto(closing.controller.index, closing.controller.loaded);
        } else if (closing.kind === 'sort' && !detail) {
          feed.element.querySelector('.chip-select')?.focus({ preventScroll: true });
        }
      });
    }

    root.inert = Boolean(state.overlay);
    document.documentElement.classList.toggle('locked', route.kind !== 'feed' || Boolean(state.overlay));
    if (detail && !sameDetail) closeDetail();
    if (route.kind === 'feed') {
      // Forward can reopen a sheet created before the previous pick.
      // The feed beneath it may have a newer sort, range or search.
      if (feed && state.overlay === 'sort' && !sameFeed(feed.state, route.state)) {
        route.state = feed.state;
        history.replaceState(state, '', feedPath(route.state));
      }
      if (feed && !state.overlay) feed.setActive(true);
      ensureFeed(route.state);
      if (state.overlay === 'sort') showSort();
    } else {
      // A shared link has no feed to preserve. Create it only on return.
      if (!sameDetail) openDetail(route, state.item, opener);
      if (state.overlay === 'photo' && route.kind === 'album') showPhoto(state.index, version);
    }
    feed?.setActive(route.kind === 'feed' && !state.overlay);
  }

  addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || document.fullscreenElement || !detail || overlay || history.state?.overlay) return;
    event.preventDefault();
    back();
  });

  addEventListener('popstate', () => {
    const then = afterBack;
    afterBack = null;
    render();
    then?.();
  });

  render();
}

ageGate(root, start);
document.getElementById('startup')?.remove();
