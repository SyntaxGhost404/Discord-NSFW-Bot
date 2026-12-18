import { api } from './api.js';
import { edgeSwipe, h } from './dom.js';
import { icon } from './icons.js';
import { noticeElement, problem, whenOnline } from './notices.js';
import { nativeSource, startHighest } from './quality.js';
import { day, NOTICE, TEXT } from './text.js';

// A native player (including Safari) can use a stream even when the CDN
// does not allow script access. Probe the original manifest for a selectable
// full rendition only. An unreadable manifest must not break native playback.
async function chooseNative(stream, controller) {
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const response = await fetch(stream, {
      signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    });
    if (!response.ok || Number(response.headers.get('Content-Length')) > 1024 * 1024) {
      await response.body?.cancel();
      return stream;
    }
    return nativeSource(stream, await response.text());
  } catch {
    return stream;
  } finally {
    clearTimeout(timer);
  }
}

function streamActions(stream) {
  const link = h('a', { class: 'btn btn-secondary btn-small sq', href: stream, target: '_blank', rel: 'noopener noreferrer' }, TEXT.openStream);
  const copy = h('button', { class: 'btn btn-secondary btn-small sq', type: 'button' }, TEXT.copyStream);
  const status = h('span', { role: 'status' });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(stream);
      status.textContent = TEXT.copied;
    } catch {
      status.textContent = TEXT.copyFailed;
    }
  });
  return h('div', { class: 'stream-actions' }, link, navigator.clipboard?.writeText ? copy : null, status);
}

export function createVideoView({ slug, summary, onBack }) {
  const back = h('button', { class: 'icon-btn sq', type: 'button', 'aria-label': TEXT.back }, icon('back'));
  back.addEventListener('click', onBack);
  const title = h('h1', { class: 'detail-title', id: `video-${slug}` }, summary?.title ?? '');
  const meta = h('p', { class: 'detail-meta' }, summary?.date ? day(summary.date) : TEXT.video);
  const skeleton = () => h('div', { class: 'video-frame sq skeleton' });
  const body = h('div', { class: 'video-body' }, skeleton());
  const element = h('section', { class: 'detail', 'aria-labelledby': `video-${slug}` },
    h('header', { class: 'bar detail-bar' }, h('div', { class: 'bar-row' }, back, h('div', { class: 'detail-heading' }, title, meta))),
    body);
  edgeSwipe(element, onBack);

  let disposed = false;
  let cancelOnline = null;
  let cleanup = null;
  let position = 0;
  let generation = 0;

  function releasePlayer() {
    cancelOnline?.();
    cancelOnline = null;
    cleanup?.();
    cleanup = null;
  }

  function reload() {
    if (disposed) return;
    releasePlayer();
    body.replaceChildren(skeleton());
    load(true);
  }

  async function play(stream, poster) {
    const player = h('video', { class: 'video-frame sq', controls: true, playsinline: true, preload: 'metadata', poster });
    const actions = streamActions(stream);
    const controller = new AbortController();
    let engine = null;
    let ended = false;
    let startupTimer;
    cleanup = () => {
      ended = true;
      clearTimeout(startupTimer);
      controller.abort();
      if (Number.isFinite(player.currentTime) && player.currentTime > 0 && !player.ended) position = player.currentTime;
      engine?.destroy();
      player.pause();
      player.remove();
      player.removeAttribute('src');
      player.load();
    };
    const failed = (message = NOTICE.video.failed) => {
      if (disposed || ended) return;
      releasePlayer();
      const still = h('div', { class: 'video-frame sq unsupported' });
      if (poster) {
        const image = h('img', { class: 'video-still', alt: '', referrerpolicy: 'no-referrer' });
        image.addEventListener('error', () => still.remove(), { once: true });
        image.src = poster;
        still.append(image);
      }
      body.replaceChildren(...(poster ? [still] : []), noticeElement({ ...message, retry: true }, reload), actions);
      cancelOnline = whenOnline(reload);
    };

    player.addEventListener('error', () => failed(), { once: true });
    player.addEventListener('loadedmetadata', () => {
      clearTimeout(startupTimer);
      if (position > 0 && position < player.duration) player.currentTime = position;
    }, { once: true });
    body.replaceChildren(player, actions);

    if (player.canPlayType('application/vnd.apple.mpegurl') || player.canPlayType('application/x-mpegURL')) {
      const original = await chooseNative(stream, controller);
      if (!ended) player.src = original;
      return;
    }
    if (!window.MediaSource && !window.ManagedMediaSource) return failed(NOTICE.video.noHls);

    // Desktop browsers with Media Source need a demuxer. Use the local
    // locked build, and keep a direct link for CDNs that decline CORS.
    try {
      const { default: Hls } = await import('/vendor/hls.js');
      if (ended) return;
      if (!Hls.isSupported()) return failed(NOTICE.video.noHls);
      engine = new Hls({
        autoStartLoad: false,
        startFragPrefetch: false,
        capLevelToPlayerSize: false,
        capLevelOnFPSDrop: false,
        preserveManualLevelOnError: true,
        workerPath: '/vendor/hls.worker.js',
      });
      engine.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) failed(); });
      engine.on(Hls.Events.MANIFEST_PARSED, (_, { levels }) => {
        if (!ended && !startHighest(engine, levels)) failed();
      });
      // A failed stream must never silently recover at a lower resolution.
      engine.on(Hls.Events.LEVEL_SWITCHING, (_, { level }) => {
        if (engine.startLevel >= 0 && level !== engine.startLevel) failed();
      });
      engine.on(Hls.Events.MEDIA_ATTACHED, () => { if (!ended) engine.loadSource(stream); });
      startupTimer = setTimeout(() => failed(), 25_000);
      engine.attachMedia(player);
    } catch {
      failed();
    }
  }

  async function load(refresh = false) {
    const version = ++generation;
    try {
      const video = await api.video(slug, { refresh });
      if (disposed || version !== generation) return;
      const poster = video.poster?.replace(/\/p=[0-9x]+\//, '/') ?? null;
      title.textContent = video.title || summary?.title || '';
      if (!video.stream) {
        body.replaceChildren(noticeElement({ ...NOTICE.video.noStream, retry: true }, reload));
        return;
      }
      await play(video.stream, poster);
    } catch (error) {
      if (disposed || version !== generation) return;
      releasePlayer();
      body.replaceChildren(noticeElement(problem(error, 'video'), reload));
      if (error.code === 'offline') cancelOnline = whenOnline(reload);
    }
  }

  load();

  return {
    element,
    focusTarget: back,
    destroy() {
      disposed = true;
      releasePlayer();
    },
  };
}
