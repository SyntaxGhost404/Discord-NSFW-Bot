// Optional, read-only upstream contract check. No browser, live images,
// video segments, search terms, media paths or user content are logged.
import worker from '../src/worker.js';

async function api(path) {
  const response = await worker.fetch(new Request('https://viewer.test/api/' + path));
  const body = await response.json();
  console.log(path.split('/')[0], response.status, body.state ?? body.error ?? 'ok');
  return body;
}

const listing = await api('feed?sort=videos');
const first = listing.items?.find((entry) => entry.kind === 'video');
if (first) {
  const video = await api('video/' + first.slug);
  if (video.stream) {
    const result = await fetch(video.stream, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    const manifest = result.ok ? (await result.text()).slice(0, 1024 * 1024) : '';
    const hosts = new Set();
    const suffixes = new Set();
    for (const line of manifest.split(/\r?\n/)) {
      if (!line.trim() || line.startsWith('#')) continue;
      const url = new URL(line, video.stream);
      hosts.add(url.origin === new URL(video.stream).origin ? 'same' : 'different');
      const extension = url.pathname.split('.').pop();
      suffixes.add(['m3u8', 'ts', 'm4s', 'mp4', 'aac'].includes(extension) ? extension : 'other');
    }
    console.log('HLS response', result.status, {
      cors: result.headers.get('access-control-allow-origin') === '*',
      manifest: manifest.startsWith('#EXTM3U'),
      variants: (manifest.match(/#EXT-X-STREAM-INF:/g) ?? []).length,
      parts: (manifest.match(/#EXTINF:/g) ?? []).length,
      hosts: [...hosts],
      suffixes: [...suffixes],
    });
  }
}
