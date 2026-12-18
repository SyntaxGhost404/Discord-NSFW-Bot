import { describe, expect, it, vi } from 'vitest';
import { feedPath, sameFeed } from '../public/js/feed.js';
import { createSavedItems, readSavedState } from '../public/js/saved.js';
import { IMAGE_HOST, VIDEO_HOST } from './helpers/pages.js';

function storage() {
  const data = new Map();
  return {
    get length() { return data.size; },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };
}

const base = IMAGE_HOST + '/upload/20260101/400/400001/';
const folder = VIDEO_HOST + '/video/2026/0101/ABC/';
const album = { kind: 'album', slug: 'same', title: 'Series 2', date: '2026-01-01', cover: { large: base + 'p=160x200/1.avif' } };
const video = { kind: 'video', slug: 'same', title: 'Series 10', cover: { large: folder + 'p=305/image-5.jpg' } };
const all = readSavedState('');

describe('Saved addresses', () => {
  it('keeps Saved filters independent of the source feed', () => {
    expect(feedPath(all)).toBe('/saved');
    expect(readSavedState('?sort=__proto__&type=constructor&range=day')).toEqual(all);
    const query = readSavedState('?q=Spring%20%20day&type=video&sort=az');
    expect(feedPath(query)).toBe('/saved?sort=az&type=video&q=Spring+day');
    expect(sameFeed(query, readSavedState('?sort=az&type=video&q=Spring+day'))).toBe(true);
    expect(sameFeed(query, { ...query, type: 'album' })).toBe(false);
    expect(sameFeed(query, { ...query, saved: false })).toBe(false);
  });
});

describe('Saved page records', () => {
  it('persists distinct album and video identifiers with only original card data', () => {
    const store = storage();
    const a = createSavedItems(() => store);
    const b = createSavedItems(() => store);
    a.save({ ...album, files: ['private.jpg'] }, 10);
    b.save({ ...video, stream: 'https://media.example/master.m3u8?signature=private' }, 20);
    expect(store.length).toBe(2);
    expect(b.get(album)).toEqual({ ...album, cover: { large: base + '1.avif' }, savedAt: 10 });
    expect(a.get(video)).toEqual({ ...video, cover: { large: folder + 'image-5.jpg' }, date: null, savedAt: 20 });
    for (const i of [0, 1]) expect(store.getItem(store.key(i))).not.toMatch(/private|p=|\.m3u8|files/);
    b.remove(album);
    expect(a.get(album)).toBeNull();
    expect(a.list(all).map((item) => item.kind)).toEqual(['video']);
  });

  it('orders by saved time and natural title, and filters kind and search together', () => {
    const store = storage();
    const saved = createSavedItems(() => store);
    saved.save(video, 11);
    saved.save(album, 33);
    saved.save({ ...album, slug: 'spring', title: '春 Spring' }, 22);
    const list = (options) => saved.list({ ...all, ...options }).map((page) => page.title);
    expect(list()).toEqual([album.title, '春 Spring', video.title]);
    expect(list({ sort: 'oldest' })).toEqual([video.title, '春 Spring', album.title]);
    expect(list({ sort: 'az', q: 'SERIES' })).toEqual([album.title, video.title]);
    expect(list({ sort: 'za', q: 'series' })).toEqual([video.title, album.title]);
    expect(list({ q: 'ｓｐｒｉｎｇ', type: 'album' })).toEqual(['春 Spring']);
    expect(list({ q: '春', type: 'video' })).toEqual([]);
  });

  it('ignores malformed entries and foreign keys and drops unsafe cover paths', () => {
    const store = storage();
    const saved = createSavedItems(() => store);
    store.setItem('cosplay-viewer:adult', 'yes');
    store.setItem('cosplay-viewer:saved:album/broken', '{');
    store.setItem('cosplay-viewer:saved:album/invalid', '{"savedAt":9000000000000000}');
    store.setItem('cosplay-viewer:saved:album/../other', '{"savedAt":200}');
    store.setItem('cosplay-viewer:saved:video/damaged', '{"title":{},"cover":{},"savedAt":1}');
    saved.save({ ...album, cover: { large: 'https://other.example/1.jpg' } }, 12);
    expect(saved.list(all).map(({ title, cover }) => [title, cover])).toEqual([[album.title, null], ['damaged', null]]);
    expect(() => saved.save({ ...video, slug: '../bad' })).toThrow();
    expect(store.getItem('cosplay-viewer:adult')).toBe('yes');
  });

  it('updates metadata without duplicating or reordering, and stops observing on unsubscribe', () => {
    const store = storage();
    const saved = createSavedItems(() => store);
    const listener = vi.fn();
    const stop = saved.subscribe(listener);
    saved.save({ kind: 'album', slug: 'same' }, 44);
    saved.save(video, 55);
    saved.save(album, saved.get(album).savedAt);
    saved.save(album, 44);
    expect(saved.list(all).map(({ title }) => title)).toEqual([video.title, album.title]);
    expect(listener).toHaveBeenCalledTimes(3);
    saved.onStorage({ key: 'other' });
    saved.onStorage({ key: null });
    saved.onStorage({ key: store.key(0) });
    stop();
    saved.remove(album);
    expect(listener).toHaveBeenCalledTimes(5);
  });

  it('leaves the current state intact on write failures and blocked storage', () => {
    const store = storage();
    const saved = createSavedItems(() => store);
    saved.save(album);
    const listener = vi.fn();
    saved.subscribe(listener);
    store.setItem = () => { throw new Error('quota'); };
    expect(() => saved.save(video)).toThrow('quota');
    expect(saved.get(video)).toBeNull();
    expect(saved.get(album).title).toBe(album.title);
    expect(listener).not.toHaveBeenCalled();
    const blocked = createSavedItems(() => { throw new Error('disabled'); });
    expect(blocked.get(album)).toBeNull();
    expect(() => blocked.list(all)).toThrow('disabled');
    expect(() => blocked.save(album)).toThrow('disabled');
  });
});
