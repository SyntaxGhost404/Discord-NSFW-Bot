// Temporary preview entry for "wrangler dev scripts/source-check.mjs --remote".
// Production uses src/worker.js and never exposes this diagnostic. No titles,
// video segments or CDN paths are returned.
import worker from '../src/worker.js';

async function api(path) {
  const response = await worker.fetch(new Request('https://viewer.test/api/' + path));
  return response.json();
}

async function probe() {
  const report = {};
  const feed = await api('feed');
  report.feed = feed.error ?? feed.state;
  const sample = feed.items?.find((entry) => entry.kind === 'album' && entry.cover);
  if (sample) {
    const album = await api('album/' + sample.slug);
    report.photos = album.error ?? album.files.length;
    report.originalCover = sample.cover.large.startsWith(album.base ?? 'missing') && !sample.cover.large.includes('/p=');
  }
  const listing = await api('feed?sort=videos');
  report.videos = listing.error ?? listing.state;
  const first = listing.items?.find((entry) => entry.kind === 'video');
  if (first) {
    const video = await api('video/' + first.slug);
    report.source = video.error ?? Boolean(video.stream);
    report.originalPoster = Boolean(video.poster && !video.poster.includes('/p='));
    if (video.stream) {
      const result = await fetch(video.stream, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      report.playlistStatus = result.status;
      report.cors = result.headers.get('access-control-allow-origin') === '*';
      if (!result.ok) { await result.body?.cancel(); return report; }
      const manifest = (await result.text()).slice(0, 1024 * 1024);
      report.playlist = manifest.startsWith('#EXTM3U');
      report.variants = (manifest.match(/#EXT-X-STREAM-INF:/g) ?? []).length;
      report.parts = (manifest.match(/#EXTINF:/g) ?? []).length;
      report.keys = (manifest.match(/#EXT-X-KEY:/g) ?? []).length;
      const kinds = new Set();
      for (const line of manifest.split(/\r?\n/)) {
        if (!line.trim() || line.startsWith('#')) continue;
        const url = new URL(line, video.stream);
        const extension = url.pathname.split('.').pop();
        const directory = url.href.startsWith(new URL('.', video.stream).href);
        const type = ['m3u8', 'ts', 'm4s', 'mp4', 'aac'].includes(extension) ? extension : 'other';
        kinds.add((directory ? 'same-directory/' : 'other-directory/') + type);
      }
      report.layout = [...kinds];
    }
  }
  return report;
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/api/check') return worker.fetch(request, env);
    return Response.json(await probe(), { headers: { 'Cache-Control': 'no-store' } });
  },
};
