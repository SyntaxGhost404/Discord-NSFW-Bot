import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../public/js/api.js';

function answer(body, policy = 'public, max-age=120', age = 0) {
  return Response.json(body, { headers: { 'Cache-Control': policy, Age: String(age) } });
}

const list = { state: 'ok', items: [], more: false };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('viewer request cache', () => {
  it('caches a valid publication date separately from the album and retries invalid answers', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(answer({ date: '2026-02-30' }))
      .mockResolvedValueOnce(answer({ date: '2026-12-18' }))
      .mockResolvedValueOnce(answer({ files: ['1.webp'], base: 'album/' }));
    vi.stubGlobal('fetch', fetcher);
    await expect(api.albumDate('linked')).rejects.toMatchObject({ code: 'unreadable' });
    const result = api.albumDate('linked');
    expect(await result).toEqual({ date: '2026-12-18' });
    expect(api.albumDate('linked')).toBe(result);
    expect((await api.album('linked')).files).toEqual(['1.webp']);
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual(['/api/album-date/linked', '/api/album-date/linked', '/api/album/linked']);
  });

  it('shares pending calls and re-fetches when the remaining HTTP lifetime expires', async () => {
    const fetcher = vi.fn(async () => answer(list, 'public, max-age=120', 110));
    vi.stubGlobal('fetch', fetcher);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000000);
    const get = () => api.feed({ sort: 'recent', page: 21 });
    const first = get();
    expect(get()).toBe(first);
    await first;
    clock.mockReturnValue(1009999);
    expect(get()).toBe(first);
    clock.mockReturnValue(1010000);
    await get();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('discards missing details, failures and uncacheable list responses', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(answer({ files: [] }))
      .mockResolvedValueOnce(answer({ files: ['1.webp'], base: 'album/' }))
      .mockResolvedValueOnce(answer({ stream: null }))
      .mockResolvedValueOnce(answer({ stream: 'playlist.m3u8' }))
      .mockResolvedValueOnce(answer(list, 'no-store'))
      .mockResolvedValueOnce(answer(list, 'no-cache'))
      .mockResolvedValueOnce(answer({ state: 'missing', items: [] }))
      .mockResolvedValueOnce(new Response('busy', { status: 429 }))
      .mockResolvedValueOnce(answer(list));
    vi.stubGlobal('fetch', fetcher);
    await api.album('retry-empty');
    expect((await api.album('retry-empty')).files).toHaveLength(1);
    await api.video('streamless');
    expect((await api.video('streamless')).stream).toBeTruthy();
    const fetchList = () => api.search({ q: 'demo', page: 1 });
    await fetchList();
    await fetchList();
    await fetchList();
    await expect(fetchList()).rejects.toMatchObject({ code: 'busy' });
    expect(await fetchList()).toMatchObject({ state: 'ok' });
    expect(fetcher).toHaveBeenCalledTimes(9);
  });

  it('lets a forced retry replace an unfinished prefetch without an eviction race', async () => {
    let finish;
    const slow = new Promise((resolve) => { finish = resolve; });
    const fetcher = vi.fn().mockReturnValueOnce(slow).mockResolvedValueOnce(answer({ stream: 'fresh.m3u8' }));
    vi.stubGlobal('fetch', fetcher);
    const old = api.video('concurrent');
    const fresh = api.video('concurrent', { refresh: true });
    expect(api.video('concurrent')).toBe(fresh);
    await fresh;
    finish(answer({ stream: null }));
    await old;
    expect(api.video('concurrent')).toBe(fresh);
    expect(fetcher.mock.calls[1][1]).toMatchObject({ cache: 'reload', headers: { 'Cache-Control': 'no-cache' } });
  });

  it('rejects a malformed response and allows a retry', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(answer({})).mockResolvedValueOnce(answer(list));
    vi.stubGlobal('fetch', fetcher);
    const get = () => api.search({ q: 'unexpected', page: 82 });
    await expect(get()).rejects.toMatchObject({ code: 'unreadable' });
    await expect(get()).resolves.toMatchObject(list);
  });
});

describe('damaged metadata', () => {
  it('rejects malformed list items, files and posters before caching', async () => {
    const request = vi.fn().mockResolvedValueOnce(answer({ items: [null] }))
      .mockResolvedValueOnce(answer({ files: [null], base: 'folder/' }))
      .mockResolvedValueOnce(answer({ stream: 'video.m3u8', poster: {} }))
      .mockResolvedValueOnce(answer(list));
    vi.stubGlobal('fetch', request);
    await expect(api.feed({ sort: 'recent', page: 55 })).rejects.toMatchObject({ code: 'unreadable' });
    await expect(api.album('bad-data')).rejects.toMatchObject({ code: 'unreadable' });
    await expect(api.video('bad-data')).rejects.toMatchObject({ code: 'unreadable' });
    await expect(api.feed({ sort: 'recent', page: 55 })).resolves.toMatchObject(list);
    expect(request).toHaveBeenCalledTimes(4);
  });
});
