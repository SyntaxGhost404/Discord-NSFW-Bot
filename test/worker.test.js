import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/worker.js';
import { SORTS } from '../src/source.js';
import { html, installFetchMock, redirected } from './helpers/fetch-mock.js';
import { albumPage, IMAGE_HOST, item, listingPage, storyPage, videoPage } from './helpers/pages.js';

const SITE = 'https://hentai-cosplay-xxx.com';
const FOLDER = `${IMAGE_HOST}/upload/20260827/445/454887/`;
const LISTING = listingPage({
  count: 2,
  next: true,
  items: [item({ slug: 'koneko-maru-frieren', title: 'Koneko Maru - Frieren', image: `${FOLDER}p=160x200/31.webp` })],
});

let mock = null;

afterEach(() => {
  mock?.restore();
  mock = null;
});

const get = (path, init) => worker.fetch(new Request(`https://viewer.example${path}`, init), env);

// Answers every request to the source site with `respond` and returns the
// URLs that were asked for.
function site(respond = () => html(LISTING)) {
  mock = installFetchMock([[`${SITE}/*`, respond]]);
  return mock.calls;
}

describe('feed', () => {
  it('reads the newest albums and answers plain JSON', async () => {
    const calls = site();
    const response = await get('/api/feed');
    expect(response.status).toBe(200);
    expect(calls.map((call) => call.url)).toEqual([`${SITE}/search/`]);
    expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=120');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    const body = await response.json();
    expect(body).toMatchObject({ page: 1, more: true, total: 2 });
    expect(body.items).toEqual([expect.objectContaining({ slug: 'koneko-maru-frieren', title: 'Koneko Maru \u00b7 Frieren' })]);
  });

  it('maps every sort, range, and page to the site', async () => {
    const calls = site();
    for (const sort of Object.keys(SORTS)) expect((await get(`/api/feed?sort=${sort}`)).status).toBe(200);
    expect(calls.map((call) => call.url.slice(SITE.length))).toEqual([
      '/search/', '/ranking/', '/ranking-download/', '/ranking-like/', '/ranking-bookmark/', '/recently/',
      '/recently-download/', '/recently-like/', '/recently-bookmark/', '/search-video/', '/ranking-video/',
    ]);
    calls.length = 0;
    await get('/api/feed?sort=likes&range=week&page=3');
    await get('/api/feed?sort=downloads&range=all&page=2');
    await get('/api/feed?sort=bookmarks&range=day');
    expect(calls.map((call) => call.url.slice(SITE.length))).toEqual([
      '/ranking-like/type/week/page/3/', '/ranking-download/page/2/', '/ranking-bookmark/type/day/',
    ]);
  });

  it('sends the desktop page request the parser expects', async () => {
    const calls = site();
    await get('/api/feed');
    expect(calls[0].headers['user-agent']).toMatch(/Windows NT/);
    expect(calls[0].headers.accept).toContain('text/html');
  });

  it('rejects unknown sorts, ranges, and pages without calling the site', async () => {
    const calls = site();
    const cases = [
      ['/api/feed?sort=https://evil.example/', 'bad_sort'],
      ['/api/feed?sort=__proto__', 'bad_sort'],
      ['/api/feed?sort=recent&range=week', 'bad_range'],
      ['/api/feed?sort=likes&range=decade', 'bad_range'],
      ['/api/feed?page=0', 'bad_page'],
      ['/api/feed?page=5001', 'bad_page'],
      ['/api/feed?page=1.5', 'bad_page'],
      ['/api/feed?page=-2', 'bad_page'],
      ['/api/feed?page=two', 'bad_page'],
    ];
    for (const [path, error] of cases) {
      const response = await get(path);
      expect(response.status, path).toBe(400);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(await response.json()).toEqual({ error });
    }
    expect(calls).toHaveLength(0);
  });

  it('answers an empty list past the last page', async () => {
    site(() => html('Not found', { status: 404 }));
    const response = await get('/api/feed?page=900');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ page: 900, items: [], more: false, total: null, state: 'end', limited: false });
  });

  it('reports site failures without passing them on', async () => {
    site(() => html('<h1>Server error</h1><script>evil()</script>', { status: 500 }));
    let response = await get('/api/feed');
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'upstream' });

    site(() => redirected(html(LISTING), 'https://evil.example/search/'));
    response = await get('/api/feed');
    expect(response.status).toBe(502);

    site(() => {
      throw new TypeError('Network connection lost.');
    });
    response = await get('/api/feed');
    expect(response.status).toBe(504);
    expect(await response.json()).toEqual({ error: 'unreachable' });

    site(() => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    expect(await (await get('/api/feed')).json()).toEqual({ error: 'timeout' });
  });
});

describe('search', () => {
  it('searches by keyword the way the site\'s own form does', async () => {
    const calls = site();
    const response = await get(`/api/search?q=${encodeURIComponent('  Fern \n &  Frieren ')}&page=2`);
    expect(response.status).toBe(200);
    expect(calls[0].url).toBe(`${SITE}/search/keyword/Fern+%26+Frieren/page/2/`);
  });

  it('keeps queries short and refuses empty ones', async () => {
    const calls = site();
    await get(`/api/search?q=${'a'.repeat(200)}`);
    expect(calls[0].url).toBe(`${SITE}/search/keyword/${'a'.repeat(80)}/`);
    expect((await get('/api/search?q=%20%20')).status).toBe(400);
    expect((await get('/api/search')).status).toBe(400);
    expect(calls).toHaveLength(1);
  });

  it('encodes only complete characters after truncating a long search', async () => {
    const calls = site();
    const prefix = 'a'.repeat(79);
    const response = await get('/api/search?q=' + encodeURIComponent(prefix + '\u{20000}'));
    expect(response.status).toBe(200);
    expect(calls[0].url).toBe(SITE + '/search/keyword/' + prefix + '/');
  });

  it('answers an empty list when nothing matches', async () => {
    site(() => html(listingPage({ title: 'zzqq Search Results', main: false })));
    expect(await (await get('/api/search?q=zzqq')).json()).toEqual({ page: 1, items: [], more: false, total: 0, state: 'empty', limited: false });
  });
});

describe('album and video', () => {
  it('reads the matching regular page only when asked for the album date', async () => {
    const page = `${SITE}/image/direct-link/`;
    const calls = site(() => html(albumPage(page)));
    const response = await get('/api/album-date/direct-link');
    expect(calls.map((call) => call.url)).toEqual([page]);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=86400');
    expect(await response.json()).toEqual({ date: '2026-10-30' });
  });

  it('keeps an unavailable publication date out of the cache and independent of photos', async () => {
    const calls = site((request) => request.url.includes('/image/')
      ? html(albumPage(`${SITE}/image/someone-else/`))
      : html(storyPage({ images: [FOLDER + '1.jpg'] })));
    const response = await get('/api/album-date/changed');
    expect(response.status).toBe(502);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: 'unreadable' });
    expect(await (await get('/api/album/changed')).json()).toMatchObject({ files: ['1.jpg'] });
    expect(calls).toHaveLength(2);
  });

  it('returns every photo of an album from its story page', async () => {
    const calls = site(() => html(storyPage({ title: 'Koneko Maru - Frieren', poster: `${FOLDER}1.webp`, images: [`${FOLDER}1.webp`, `${FOLDER}2.webp`] })));
    const response = await get('/api/album/koneko-maru-frieren');
    expect(calls[0].url).toBe(`${SITE}/story/koneko-maru-frieren/`);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=86400');
    expect(await response.json()).toEqual({ slug: 'koneko-maru-frieren', title: 'Koneko Maru \u00b7 Frieren', base: FOLDER, files: ['1.webp', '2.webp'] });
  });

  it('returns a video\'s stream and poster', async () => {
    const stream = 'https://video16.videos-uploader.com/video/2026/1022/rLNoAx/video.m3u8';
    const calls = site(() => html(videoPage({ title: 'Cosplay 888', stream })));
    expect(await (await get('/api/video/cosplay-888')).json()).toEqual({ slug: 'cosplay-888', title: 'Cosplay 888', poster: null, stream });
    expect(calls[0].url).toBe(`${SITE}/video/cosplay-888/`);
  });

  it('tells a removed page from one it cannot read', async () => {
    site(() => html('Not found', { status: 404 }));
    expect(await (await get('/api/album/missing')).json()).toEqual({ error: 'not_found' });
    expect((await get('/api/video/missing')).status).toBe(404);
    site(() => html('<html><body>Something else</body></html>'));
    let response = await get('/api/album/changed');
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'unreadable' });
    response = await get('/api/video/changed');
    expect(await response.json()).toEqual({ error: 'unreadable' });
  });

  it('answers an album without photos and a video without a stream plainly', async () => {
    site(() => html(storyPage({ title: 'Empty', images: [] })));
    let response = await get('/api/album/empty');
    expect(await response.json()).toEqual({ slug: 'empty', title: 'Empty', base: null, files: [] });
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=60');
    site(() => html(videoPage({ title: 'Clip' })));
    response = await get('/api/video/clip');
    expect(await response.json()).toEqual({ slug: 'clip', title: 'Clip', poster: null, stream: null });
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=60');
  });

  it('accepts only plain slugs', async () => {
    const calls = site();
    for (const slug of ['UPPER', 'a%2Fb', 'a.b', 'a%20b', 'x'.repeat(321)]) {
      expect((await get(`/api/album/${slug}`)).status, slug).toBe(400);
      expect((await get(`/api/album-date/${slug}`)).status, slug).toBe(400);
    }
    // Dot segments are resolved before routing, so these never name an album.
    for (const path of ['/api/album/a/b', '/api/album/..', '/api/album/%2e%2e']) {
      expect((await get(path)).status, path).toBe(404);
    }
    expect(calls).toHaveLength(0);
  });
});

describe('routing', () => {
  it('allows only GET and HEAD on the API', async () => {
    site();
    const response = await get('/api/feed', { method: 'POST', body: 'x' });
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET, HEAD');
    expect((await get('/api/feed', { method: 'HEAD' })).status).toBe(200);
  });

  it('answers 404 JSON for unknown API paths', async () => {
    site();
    const response = await get('/api/nope');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found' });
  });

  it('serves the app for every other path', async () => {
    const response = await get('/album/koneko-maru-frieren');
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain('<div id="app"></div>');
    expect(page).toContain('<script type="module" src="/vendor/viewer.js"></script>');
    expect(page).not.toContain('modulepreload');
    expect(page).toContain('href="">Reload viewer</a>');
  });
});

describe('list outcomes', () => {
  const few = (count, prefix) => Array.from({ length: count }, (_, n) => item({ slug: `${prefix}-${n + 1}`, title: `${prefix} ${n + 1}`, image: `${FOLDER}p=160x200/${n + 1}.webp` }));

  it('says when the site refused a search, or has no such sort', async () => {
    site(() => html('Not found', { status: 404 }));
    let response = await get('/api/search?q=Hane+Ame');
    expect(await response.json()).toEqual({ page: 1, items: [], more: false, total: null, state: 'refused', limited: false });
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=60');
    response = await get('/api/feed?sort=likes&range=day');
    expect((await response.json()).state).toBe('missing');
  });

  it('flags pages it cannot read, logs them, and never caches them', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    site(() => html('<html><body>A new design</body></html>'));
    let response = await get('/api/feed');
    expect(await response.json()).toMatchObject({ state: 'unreadable', items: [], more: false });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    site(() => html(listingPage({ count: 40, items: ['<li><a href="/gallery/new-markup/"><img src="x"></a></li>'] })));
    expect((await (await get('/api/feed')).json()).state).toBe('unreadable');
    site(() => html('<div id="post_list_title"> New Images <span id="articles_number"><span class="immoral_all_items">40</span> items</span> </div>'));
    expect((await (await get('/api/feed')).json()).state).toBe('unreadable');
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it('marks a search the site sends a few albums at a time, and hides its total', async () => {
    site(() => html(listingPage({ count: '11,067', next: true, items: few(2, 'hane') })));
    expect(await (await get('/api/search?q=Hane+Ame')).json()).toMatchObject({ state: 'ok', limited: true, total: null, more: true });
  });

  it('does not mistake a short ranking for a limited list', async () => {
    site(() => html(listingPage({ next: true, items: few(5, 'liked') })));
    expect(await (await get('/api/feed?sort=likes&range=day')).json()).toMatchObject({ state: 'ok', limited: false, more: true });
  });

  it('ends a list on an empty later page', async () => {
    site(() => html(listingPage({ main: false })));
    expect((await (await get('/api/feed?page=2')).json()).state).toBe('end');
  });
});

describe('site failures', () => {
  it('names each way the site can fail, and caches none of them', async () => {
    const cases = [
      [() => html('Forbidden', { status: 403 }), 502, 'blocked'],
      [() => html('Slow down', { status: 429 }), 502, 'blocked'],
      [() => new Response('Just a moment', { status: 503, headers: { 'cf-mitigated': 'challenge' } }), 502, 'blocked'],
      [() => html('Oops', { status: 500 }), 502, 'upstream'],
      [() => redirected(html(LISTING), 'https://elsewhere.example/'), 502, 'moved'],
      [() => {
        throw new TypeError('Network connection lost.');
      }, 504, 'unreachable'],
      [() => {
        throw new DOMException('The operation timed out.', 'TimeoutError');
      }, 504, 'timeout'],
    ];
    for (const [respond, status, error] of cases) {
      site(respond);
      const response = await get('/api/feed');
      expect(response.status, error).toBe(status);
      expect(await response.json()).toEqual({ error });
      expect(response.headers.get('Cache-Control')).toBe('no-store');
    }
  });
});

describe('upstream resilience', () => {
  it('uses a shared redirect budget and never follows an off-site or insecure hop', async () => {
    const redirect = (location) => new Response(null, { status: 302, headers: { Location: location } });
    for (const to of ['https://elsewhere.example/', 'http://hentai-cosplay-xxx.com/other/']) {
      const calls = site(() => redirect(to));
      expect(await (await get('/api/feed')).json()).toEqual({ error: 'moved' });
      expect(calls).toHaveLength(1);
    }
    const loop = site(() => redirect('/loop/'));
    expect((await get('/api/feed')).status).toBe(502);
    expect(loop).toHaveLength(4);
    const calls = site((request) => request.url.endsWith('/search/') ? redirect('/search/page/2/') : html(LISTING));
    expect((await get('/api/feed')).status).toBe(200);
    expect(calls.map((c) => c.url)).toEqual([SITE + '/search/', SITE + '/search/page/2/']);
  });

  it('reports a timeout during a body read and refuses oversized HTML', async () => {
    site(() => new Response(new ReadableStream({
      start(controller) {
        controller.error(new DOMException('Timed out reading the body', 'TimeoutError'));
      },
    })));
    const response = await get('/api/feed');
    expect(response.status).toBe(504);
    expect(await response.json()).toEqual({ error: 'timeout' });
    site(() => new Response(LISTING, { headers: { 'Content-Length': '99999999' } }));
    expect((await get('/api/feed')).status).toBe(502);
    site(() => new Response(LISTING, { headers: { 'cf-mitigated': 'challenge' } }));
    expect(await (await get('/api/feed')).json()).toEqual({ error: 'blocked' });
  });

  it('will not advertise a page outside its own accepted range', async () => {
    site();
    expect(await (await get('/api/feed?page=5000')).json()).toMatchObject({ page: 5000, more: false });
    expect(await (await get('/api/search?q=sample&page=5000')).json()).toMatchObject({ page: 5000, more: false });
  });
});

describe('refresh and metadata lifetimes', () => {
  it('never reuses signed stream metadata and bypasses edge HTML on explicit retry', async () => {
    const stream = 'https://video03.videos-uploader.com/video/2026/0101/ABC/original.m3u8?sig=fixture';
    const calls = [];
    site((request) => { calls.push(request.cache); return html(videoPage({ stream })); });
    const response = await get('/api/video/demo', { headers: { 'Cache-Control': 'no-cache' } });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect((await response.json()).stream).toBe(stream);
    expect(calls).toEqual(['no-store']);
  });

  it('returns status and headers only for both valid and invalid HEAD requests', async () => {
    site();
    for (const [path, code] of [['/api/feed', 200], ['/api/feed?page=-1', 400], ['/api/no-such-route', 404]]) {
      const response = await get(path, { method: 'HEAD' });
      expect(response.status).toBe(code);
      expect(response.body).toBeNull();
      expect(response.headers.get('Content-Type')).toContain('application/json');
    }
  });
});

describe('temporary source failures', () => {
  it('gives keyword searches extra time while retaining one deadline per request', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      site();
      await get('/api/feed');
      await get('/api/search?q=keyword');
      expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([9000, 14000]);
    } finally {
      timeout.mockRestore();
    }
  });

  it('recovers once after a dropped connection or a gateway error', async () => {
    for (const fail of [() => new Response(null, { status: 502 }), () => { throw new TypeError('Dropped connection'); }]) {
      let first = true;
      const calls = site(() => {
        if (!first) return html(LISTING);
        first = false;
        return fail();
      });
      expect((await get('/api/feed')).status).toBe(200);
      expect(calls).toHaveLength(2);
    }
  });

  it('respects the server retry delay, blocked responses and the single retry budget', async () => {
    for (const [status, headers] of [[429, {}], [403, {}], [503, { 'Retry-After': '60' }], [503, { 'cf-mitigated': 'challenge' }]]) {
      const calls = site(() => new Response(null, { status, headers }));
      expect((await get('/api/feed')).status).toBe(502);
      expect(calls).toHaveLength(1);
    }
    const repeated = site(() => new Response(null, { status: 504 }));
    expect((await get('/api/feed')).status).toBe(502);
    expect(repeated).toHaveLength(2);
  });

  it('counts decompressed response bytes even without a Content-Length header', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let reads = 0;
    site(() => new Response(new ReadableStream({
      pull(controller) {
        reads += 1;
        if (reads > 12) controller.close();
        else controller.enqueue(chunk);
      },
    })));
    const result = await get('/api/feed');
    expect(result.status).toBe(502);
    expect((await result.json()).error).toBe('upstream');
    expect(reads).toBeLessThan(12);
  });
});
