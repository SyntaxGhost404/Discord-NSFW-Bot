// Verify a built viewer via HTTP. Local runs stay offline unless --live
// is passed. Also check the deployed source contract without logging media,
// album names, search results or signed URLs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { SORTS } from '../src/source.js';

const target = new URL(process.argv[2] ?? 'http://127.0.0.1:8787');
const local = ['127.0.0.1', 'localhost'].includes(target.hostname);
if (!local && (target.protocol !== 'https:' || !/^cosplay-viewer\.[a-z0-9-]+\.workers\.dev$/.test(target.hostname))) {
  throw new Error('Supply the local preview URL or the deployed cosplay-viewer workers.dev address.');
}

const request = (path, init = {}) => fetch(new URL(path, target), {
  redirect: 'error', signal: AbortSignal.timeout(18_000), ...init,
});
const digest = (body) => createHash('sha256').update(body).digest('hex');
const contents = (file) => readFile('public/' + file);
const expected = digest(await contents('vendor/viewer.js'));
let ready = false;
for (let attempt = 0; attempt < 24; attempt += 1) {
  try {
    const result = await request('/vendor/viewer.js', { signal: AbortSignal.timeout(5000) });
    if (result.ok && digest(new Uint8Array(await result.arrayBuffer())) === expected) {
      ready = true;
      break;
    }
  } catch {
    // The local dev process or workers.dev hostname can take time to start.
  }
  await delay(2000);
}
assert.ok(ready, 'The expected viewer bundle has not reached the target.');

const assets = ['styles.css', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png',
  'icon-maskable-512.png', 'vendor/viewer.js', 'vendor/hls.js', 'vendor/hls.worker.js', 'vendor/hls.LICENSE.txt',
  ...(await readdir('public/js')).filter((name) => name.endsWith('.js')).map((name) => 'js/' + name)];
async function compareAsset(file) {
  const result = await request('/' + file);
  const type = result.headers.get('Content-Type') ?? '';
  const hash = digest(new Uint8Array(await result.arrayBuffer()));
  const expectedHash = digest(await contents(file));
  if (result.ok && hash === expectedHash && (!file.endsWith('.js') || /javascript/i.test(type))) return true;
  console.log('Asset mismatch', file, result.status, type, result.headers.get('CF-Cache-Status') ?? 'none', 'hash match', hash === expectedHash);
  return false;
}

// Edge caches can still return the previous bundle after one successful
// request. Allow up to 90s of backoff for the mismatches alone. Always
// require the exact build hash, including for the lazy player.
let pending = assets;
for (let attempt = 0; pending.length && attempt < (local ? 1 : 10); attempt += 1) {
  if (attempt) await delay(attempt * 2000);
  const failed = [];
  for (const file of pending) {
    if (!await compareAsset(file)) failed.push(file);
  }
  pending = failed;
}
assert.deepEqual(pending, [], 'Missing or inconsistent static assets');

const home = digest(await contents('index.html'));
for (const path of ['/', '/?sort=downloads&range=week', '/saved', '/saved?sort=az&type=video', '/album/viewer-check', '/video/viewer-check']) {
  const response = await request(path, { headers: { Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' } });
  assert.equal(response.status, 200, path);
  const csp = response.headers.get('Content-Security-Policy') ?? '';
  assert.match(csp, /script-src 'self';/);
  assert.match(csp, /media-src blob: https:\/\/\*\.videos-uploader\.com/);
  assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(digest(new Uint8Array(await response.arrayBuffer())), home, 'HTML mismatch on ' + path);
}
console.log('Verified', assets.length, 'asset hashes, six SPA entry points and response headers.');

for (const [path, method, status] of [
  ['/api/feed?sort=invalid', 'GET', 400], ['/api/feed?page=0', 'HEAD', 400],
  ['/api/album-date/bad.slug', 'GET', 400],
  ['/api/search?q=', 'GET', 400], ['/api/unknown', 'GET', 404], ['/api/feed', 'POST', 405],
]) {
  const response = await request(path, { method });
  assert.equal(response.status, status, method + ' ' + path);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.match(response.headers.get('Content-Type') ?? '', /application\/json/);
  if (method === 'HEAD') assert.equal(await response.text(), '');
  else assert.ok((await response.json()).error);
}
console.log('Worker routing, JSON errors, HEAD and method checks passed.');

async function live() {
  const summary = {};
  const details = {};
  const check = async (path, label) => {
    const response = await request('/api/' + path);
    assert.match(response.headers.get('Content-Type') ?? '', /application\/json/, label);
    const body = await response.json();
    summary[label] = body.error ?? body.state ?? 'ok';
    return body;
  };
  const checkOriginal = (source) => {
    assert.ok(typeof source === 'string' && source.startsWith('https://') && !source.includes('/p='), 'Expected original media');
  };
  for (const sort of Object.keys(SORTS)) {
    const data = await check('feed?sort=' + sort, sort);
    for (const item of data.items ?? []) {
      if (item.cover) {
        checkOriginal(item.cover.large);
        assert.ok(item.cover.large === item.cover.small, 'A reduced cover was returned');
      }
      if (!details[item.kind]) details[item.kind] = item;
    }
  }
  await check('feed?sort=downloads&range=week', 'weekly');
  await check('feed?page=2', 'next-page');
  const beginSearch = Date.now();
  await check('search?q=cosplay&page=1', 'search');
  console.log('Search elapsed ms', Date.now() - beginSearch, summary.search);
  if (summary.search === 'timeout' || summary.search === 'unreachable') {
    const beginRetry = Date.now();
    await check('search?q=cosplay&page=1', 'searchRetry');
    console.log('Search retry elapsed ms', Date.now() - beginRetry, summary.searchRetry);
  }
  const media = {};
  if (details.album) {
    const album = await check('album/' + details.album.slug, 'album');
    const published = await check('album-date/' + details.album.slug, 'album-date');
    assert.match(published.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(published.date, details.album.date, 'Album publication and feed dates differ');
    console.log('Verified the direct album date matches the feed.');
    if (album.files?.length) {
      for (const file of album.files) checkOriginal(album.base + file);
      media.cover = details.album.cover?.large;
      media.photo = album.base + album.files[0];
      console.log('Album original filenames verified =', album.files.length);
    }
  }
  if (details.video) {
    const video = await check('video/' + details.video.slug, 'video');
    if (video.poster) checkOriginal(video.poster);
    if (video.stream) checkOriginal(video.stream);
    media.poster = video.poster;
    media.playlist = video.stream;
  }
  console.log('Live API', JSON.stringify(summary));
  // CDN policy varies by client location. Check reachability separately
  // from the deployed Worker, never read or log the media bodies.
  const availability = {};
  for (const [kind, source] of Object.entries(media)) {
    if (!source) continue;
    const url = new URL(source);
    assert.ok(/^https:\/\/(?:static|video)\d*\.(?:hentai-cosplay-xxx|videos-uploader)\.com$/.test(url.origin));
    try {
      const head = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(8000) });
      availability[kind] = head.status;
    } catch {
      availability[kind] = 'offline';
    }
  }
  console.log('Direct CDN HEAD from this runner', JSON.stringify(availability));
  for (const key of [...Object.keys(SORTS), 'weekly', 'next-page', 'search']) {
    const state = key === 'search' ? summary.searchRetry ?? summary.search : summary[key];
    assert.ok(['ok', 'end', 'empty'].includes(state), 'Could not read the live ' + key + ' route (' + state + ')');
  }
  assert.ok(media.photo && media.playlist, 'The sampled album or video lacks original media');
}

if (!local || process.argv.includes('--live')) await live();
