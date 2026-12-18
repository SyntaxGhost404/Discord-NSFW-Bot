import { api } from './api.js';
import { detailHeader } from './detail-header.js';
import { clear, edgeSwipe, h, originalLink } from './dom.js';
import { icon } from './icons.js';
import { banner, imageWatch, noticeElement, problem, whenOnline } from './notices.js';
import { NOTICE, TEXT } from './text.js';

// Images fetched before the user scrolls; the rest load as they come near.
const EAGER_PHOTOS = 2;
// Photos that fail, with none loading, before the album says the image
// server is refusing them.
const PHOTOS_DOWN = 3;

// Every photo of an album, full size and in the album's order, as one
// continuous list (the source site splits large albums into pages).
export function createAlbumView({ slug, summary, library, onBack, onOpenPhoto }) {
  const top = detailHeader({ kind: 'album', slug, summary, library, onBack });
  const notes = banner();
  const watch = imageWatch((failing) => (failing ? notes.show(NOTICE.album.photosDown, recoverImages) : notes.hide()), PHOTOS_DOWN);
  const list = h('ol', { class: 'photos' });
  const status = h('div', { class: 'feed-status' });
  const element = h('section', { class: 'detail', 'aria-labelledby': `album-${slug}` }, top.element, notes.element, list, status);
  let album = null;
  let ready;
  let loadingDate = false;
  let disposed = false;
  let cancelOnline = null;
  let pendingImages = null;
  edgeSwipe(element, onBack);

  function placeholders() {
    clear(list);
    for (let index = 0; index < 3; index += 1) list.append(h('li', { class: 'photo-cell' }, h('div', { class: 'photo sq skeleton' })));
  }

  function attachImage(frame, index, eager) {
    if (disposed || frame.firstChild) return;
    const image = h('img', {
      alt: '',
      decoding: 'async',
      loading: eager ? 'eager' : 'lazy',
      fetchpriority: index === 0 ? 'high' : null,
      referrerpolicy: 'no-referrer',
      draggable: 'false',
    });
    image.addEventListener('load', () => {
      if (disposed || image.parentNode !== frame) return;
      if (image.naturalWidth && image.naturalHeight) frame.style.aspectRatio = `${image.naturalWidth} / ${image.naturalHeight}`;
      frame.classList.add('loaded');
      watch.loaded();
    }, { once: true });
    image.addEventListener('error', () => {
      if (disposed || image.parentNode !== frame) return;
      pendingImages?.unobserve(frame);
      image.remove();
      frame.classList.add('failed');
      frame.setAttribute('aria-label', `${label(index)}. ${TEXT.photoMissing} ${TEXT.tapToRetry}`);
      frame.append(icon('missing', 28), h('span', { class: 'photo-note' }, TEXT.photoMissing), h('span', { class: 'photo-hint' }, TEXT.tapToRetry));
      frame.parentElement?.append(originalLink(TEXT.openPhoto, album.base + album.files[index]));
      watch.failed();
    }, { once: true });
    frame.append(image);
    image.src = album.base + album.files[index];
  }

  function detachImage(frame) {
    // Keep the measured ratio and the button. Long scrolling sessions must
    // not retain every full-resolution decoder and in-flight request.
    const image = frame.firstElementChild;
    if (image?.tagName !== 'IMG') return;
    image.remove();
    image.removeAttribute('src');
    frame.classList.remove('loaded');
  }

  function label(index) {
    return `Photo ${index + 1} of ${album.files.length}`;
  }

  function retryImage(frame) {
    const index = Number(frame.dataset.index);
    const link = frame.parentElement?.querySelector('.original-photo');
    if (link === document.activeElement) frame.focus({ preventScroll: true });
    link?.remove();
    frame.classList.remove('failed');
    frame.setAttribute('aria-label', label(index));
    clear(frame);
    pendingImages?.observe(frame);
    attachImage(frame, index, true);
  }

  list.addEventListener('click', (event) => {
    const frame = event.target.closest('button[data-index]');
    if (!frame || disposed) return;
    if (frame.classList.contains('failed')) retryImage(frame);
    else onOpenPhoto(Number(frame.dataset.index));
  });

  function recoverImages() {
    for (const frame of list.querySelectorAll('.photo.failed')) {
      // Retry only when near the viewport. Never substitute a thumbnail.
      if (pendingImages) pendingImages.observe(frame);
      else retryImage(frame);
    }
  }

  function photo(index) {
    const frame = h('button', { class: 'photo sq', type: 'button', 'aria-label': label(index), dataset: { index } });
    pendingImages?.observe(frame);
    if (!pendingImages || index < EAGER_PHOTOS) attachImage(frame, index, index < EAGER_PHOTOS);
    return h('li', { class: 'photo-cell' }, frame);
  }

  function render() {
    if (album.files.length === 0) {
      clear(list);
      status.replaceChildren(noticeElement({ ...NOTICE.album.empty, retry: true }, retry));
      return;
    }
    // Preserve stable, focusable slots. Large galleries only allocate image
    // elements near the viewport. A fast jump can hydrate any slot directly.
    if (album.files.length > 100 && typeof IntersectionObserver === 'function') {
      pendingImages = new IntersectionObserver((entries) => {
        for (const { target, isIntersecting } of entries) {
          if (disposed) return;
          if (!isIntersecting) detachImage(target);
          else if (target.classList.contains('failed')) retryImage(target);
          else attachImage(target, Number(target.dataset.index), false);
        }
      }, { root: element, rootMargin: '1600px 0px' });
    }
    const fragment = document.createDocumentFragment();
    album.files.forEach((_, index) => fragment.append(photo(index)));
    list.replaceChildren(fragment);
    status.replaceChildren(h('p', { class: 'end' }, TEXT.albumEnd));
  }

  function retry() {
    if (disposed) return;
    ready = load(true);
    loadDate(true);
  }

  // A shared link or older bookmark can lack the listing date. Fetch it
  // independently so even a slow or unavailable page never blocks photos.
  async function loadDate(refresh = false) {
    if (top.hasDate || loadingDate) return;
    loadingDate = true;
    try {
      const { date } = await api.albumDate(slug, { refresh });
      top.setDate(date);
    } catch {
      // Keep the count. Reconnects and explicit retries get another chance.
    } finally {
      loadingDate = false;
    }
  }

  function reconnect() {
    recoverImages();
    loadDate();
  }

  async function load(refresh = false) {
    cancelOnline?.();
    placeholders();
    status.replaceChildren();
    try {
      const data = await api.album(slug, { refresh });
      top.update(data.title, data.files.length ? data.base + data.files[0] : null, data.files.length);
      if (disposed) return null;
      album = data;
      render();
      return album;
    } catch (error) {
      if (disposed) return null;
      clear(list);
      status.replaceChildren(noticeElement(problem(error, 'album'), retry));
      if (error.code === 'offline') cancelOnline = whenOnline(retry);
      return null;
    }
  }

  addEventListener('online', reconnect);
  ready = load();
  loadDate();
  return {
    element,
    focusTarget: top.back,
    get ready() { return ready; },
    destroy() {
      disposed = true;
      top.destroy();
      cancelOnline?.();
      pendingImages?.disconnect();
      removeEventListener('online', reconnect);
    },
    showPhoto(index, loaded = false) {
      const frame = list.children[index]?.querySelector('.photo');
      if (!frame || disposed) return;
      if (loaded && frame.classList.contains('failed')) retryImage(frame);
      else attachImage(frame, index, true);
      frame.scrollIntoView({ block: 'center' });
      frame.focus({ preventScroll: true });
    },
  };
}
