import { describe, expect, it } from 'vitest';
import { cleanText, decodeEntities, parseAlbumDate, parseListing, parseStory, parseVideo } from '../src/parse.js';
import { albumPage, IMAGE_HOST, item, listingPage, storyPage, VIDEO_HOST, videoPage } from './helpers/pages.js';

const FOLDER = `${IMAGE_HOST}/upload/20260827/445/454887/`;

describe('cleanText', () => {
  it('strips tags, decodes entities, and collapses whitespace', () => {
    expect(cleanText('  <b>Fern</b>&amp;<i>Frieren</i>&nbsp;&#039;24&#x21;  \n')).toBe("Fern & Frieren '24!");
  });

  it('removes emoji and the characters that build them', () => {
    expect(cleanText('Bunny \u2665\ufe0f Girl \u{1f469}\u200d\u{1f467} \u{1f1ef}\u{1f1f5} 1\ufe0f\u20e3 \u{1f44d}\u{1f3fd}')).toBe('Bunny Girl 1');
  });

  it('turns a spaced dash or hyphen into a middle dot and any other dash into a hyphen', () => {
    expect(cleanText('Koneko Maru - Frieren')).toBe('Koneko Maru \u00b7 Frieren');
    expect(cleanText('Wuthering Waves \u2013 Hiyuki \u2014 HQ')).toBe('Wuthering Waves \u00b7 Hiyuki \u00b7 HQ');
    expect(cleanText('Vol.1\u20133 \u2015 Re:Zero -- Rem \uff0d x')).toBe('Vol.1-3 \u00b7 Re:Zero \u00b7 Rem \u00b7 x');
    expect(cleanText('Chun-Li and \u30b3\u30b9\u30d7\u30ec\u30fc')).toBe('Chun-Li and \u30b3\u30b9\u30d7\u30ec\u30fc');
    expect(cleanText('Album &#8211; Part 2')).toBe('Album \u00b7 Part 2');
    expect(cleanText('\u2e3a\u2e3b\ufe58')).toBe('---');
  });

  it('drops control characters and caps the length', () => {
    expect(cleanText('a\u0000b\u0007c')).toBe('a b c');
    expect(cleanText('x'.repeat(400))).toHaveLength(300);
    expect(cleanText(null)).toBe('');
  });
});

describe('decodeEntities', () => {
  it('decodes named, decimal, and hex entities and leaves invalid ones alone', () => {
    expect(decodeEntities('&lt;&GT;&quot;&apos;&#65;&#x42;')).toBe('<>"\'AB');
    expect(decodeEntities('&bogus; &#xD800; &#1114112; &#0;')).toBe('&bogus; &#xD800; &#1114112; &#0;');
  });
});

describe('parseListing', () => {
  const album = item({ slug: 'koneko-maru-frieren', title: 'Koneko Maru - Frieren \u2764\ufe0f', image: `${FOLDER}p=160x200/31.webp`, date: '2026/9/3' });
  const video = item({ kind: 'video', slug: 'cosplay-888', title: 'Cosplay 888 isn&#039;t long', image: `${VIDEO_HOST}/video/2026/1022/rLNoAx/p=160x200/image-001.jpg`, date: '' });

  it('reads the main list and never the sidebar lists', () => {
    const page = listingPage({ count: '312,831', items: [album, video], next: true });
    const result = parseListing(page);
    expect(result).toEqual({
      items: [
        {
          kind: 'album',
          slug: 'koneko-maru-frieren',
          title: 'Koneko Maru \u00b7 Frieren',
          date: '2026-09-03',
          cover: { small: `${FOLDER}31.webp`, large: `${FOLDER}31.webp` },
        },
        {
          kind: 'video',
          slug: 'cosplay-888',
          title: "Cosplay 888 isn't long",
          date: null,
          cover: {
            small: `${VIDEO_HOST}/video/2026/1022/rLNoAx/image-001.jpg`,
            large: `${VIDEO_HOST}/video/2026/1022/rLNoAx/image-001.jpg`,
          },
        },
      ],
      more: true,
      total: 312831,
      found: true,
      entries: 2,
    });
    expect(JSON.stringify(result)).not.toContain('sidebar');
  });

  it('skips duplicates and links it does not know, and drops covers from other hosts', () => {
    const foreign = item({ slug: 'foreign-cover', title: 'Foreign', image: 'https://ads.example/banner.jpg' });
    const odd = '<li><a href="/tag/cosplay/">Tag</a></li>';
    const result = parseListing(listingPage({ items: [album, album, odd, foreign] }));
    expect(result.items.map((entry) => entry.slug)).toEqual(['koneko-maru-frieren', 'foreign-cover']);
    expect(result.items[1].cover).toBeNull();
    expect(result.more).toBe(false);
    expect(result.total).toBeNull();
  });

  it('falls back to the image text, then the slug, for a missing title', () => {
    const noTitle = `<li><a href="/image/fallback-slug_name/"><img src="${FOLDER}p=160x200/2.webp" alt="From &amp; alt"/></a></li>`;
    const bare = `<li><a href="/image/only-a-slug/"><img src="${FOLDER}p=160x200/3.webp"/></a></li>`;
    const result = parseListing(listingPage({ items: [noTitle, bare] }));
    expect(result.items.map((entry) => entry.title)).toEqual(['From & alt', 'only a slug']);
  });

  it('tells a search without results from a page it cannot read', () => {
    expect(parseListing(listingPage({ title: 'zzqq Search Results', main: false }))).toEqual({ items: [], more: false, total: 0, found: true, entries: 0 });
    expect(parseListing('<html><body>Not a listing</body></html>')).toEqual({ items: [], more: false, total: null, found: false, entries: 0 });
  });

  it('counts entries it could not read', () => {
    const unknown = '<li><a href="/gallery/new-markup/"><img src="x"></a></li>';
    expect(parseListing(listingPage({ count: 40, items: [unknown, unknown] }))).toMatchObject({ items: [], found: true, entries: 2, total: 40 });
  });
});

describe('parseAlbumDate', () => {
  const page = 'https://hentai-cosplay-xxx.com/image/demo/';
  const post = { '@type': 'BlogPosting', url: page, datePublished: '2024-02-29' };
  const script = (data) => `<SCRIPT nonce="x" TYPE = 'application/ld+json'>${JSON.stringify(data)}</SCRIPT>`;

  it('keeps the source calendar day across midnight, ignoring edit, sidebar and folder dates', () => {
    for (const stamp of ['2026-12-18T00:04:01+0900', '2026-12-18T23:55:10-08:00', '2026-12-18']) {
      expect(parseAlbumDate(albumPage(page, stamp), page)).toBe('2026-12-18');
    }
  });

  it('isolates the requested post even among unrelated structured data and broken scripts', () => {
    const head = '<script type="application/ld+json">{</script>' +
      script({ ...post, url: page + 'related/', datePublished: '2026-01-20' });
    expect(parseAlbumDate(head + script({ '@graph': [null, post] }), page)).toBe('2024-02-29');
    expect(parseAlbumDate(script([{ ...post, url: undefined, mainEntityOfPage: { '@id': page } }]), page)).toBe('2024-02-29');
    expect(parseAlbumDate(script({ ...post, url: page.slice(0, -1) }), page)).toBe('2024-02-29');
  });

  it('ignores unrelated articles, ordinary scripts, comments and invalid dates', () => {
    const decoys = script({ ...post, '@type': 'BreadcrumbList' }) + script({ ...post, url: page + 'other/' }) +
      '<!--' + script(post) + '-->' + script(post).replace('application/ld+json', 'text/javascript');
    expect(parseAlbumDate(decoys, page)).toBeNull();
    for (const datePublished of [null, 20261218, '2026-02-29', '2026-13-09', '2026-05-01Tbad', '']) {
      expect(parseAlbumDate(albumPage(page, datePublished), page)).toBeNull();
    }
  });
});

describe('parseStory', () => {
  it('lists every image of the album once, in order, from the cover folder only', () => {
    const page = storyPage({
      title: '2b &amp; 9s \u2013 Night',
      poster: `${FOLDER}1.webp`,
      images: [
        `${FOLDER}1.webp`,
        `${FOLDER}2.webp`,
        `${FOLDER}p=305/3.webp`,
        `${IMAGE_HOST}/upload/20260101/400/400000/9.webp`,
        'https://ads.example/4.jpg',
        `${FOLDER}2.webp`,
        `${FOLDER}10.jpg`,
      ],
    });
    expect(parseStory(page)).toEqual({ title: '2b & 9s \u00b7 Night', base: FOLDER, files: ['1.webp', '2.webp', '10.jpg'] });
  });

  it('takes the folder from the first image when there is no poster', () => {
    expect(parseStory(storyPage({ images: [`${FOLDER}5.png`, `${FOLDER}6.png`] }))).toEqual({ title: 'Album', base: FOLDER, files: ['5.png', '6.png'] });
  });

  it('returns null without a story, and no files for a story without images', () => {
    expect(parseStory('<html><body><img src="x"></body></html>')).toBeNull();
    expect(parseStory(storyPage({ images: ['https://ads.example/1.jpg'] }))).toEqual({ title: 'Album', base: null, files: [] });
  });
});

describe('parseVideo', () => {
  const stream = 'https://video16.videos-uploader.com/video/2026/1022/rLNoAx/video.m3u8';
  const poster = `${VIDEO_HOST}/video/2026/1022/rLNoAx/image-001.jpg`;

  it('reads the title, poster, and HLS stream', () => {
    expect(parseVideo(videoPage({ title: 'Cosplay 888', poster, stream }))).toEqual({ title: 'Cosplay 888', poster, stream });
  });

  it('falls back to the page title and drops posters from other hosts', () => {
    expect(parseVideo(videoPage({ title: 'Clip &amp; more', poster: 'https://ads.example/p.jpg', stream, h1: false }))).toEqual({ title: 'Clip & more', poster: null, stream });
  });

  it('has no stream unless one comes from the video host', () => {
    expect(parseVideo(videoPage({ poster }))).toEqual({ title: 'Clip', poster, stream: null });
    expect(parseVideo(videoPage({ poster, stream: 'https://ads.example/video.m3u8' })).stream).toBeNull();
    expect(parseVideo(videoPage({ poster, stream: 'http://video16.videos-uploader.com/video/2026/1022/rLNoAx/video.m3u8' })).stream).toBeNull();
  });

  it('returns null for a page without a player', () => {
    expect(parseVideo('<html><body><h1 id="post_title">Gone</h1></body></html>')).toBeNull();
  });
});

describe('equivalent source markup and original media', () => {
  it('reads reordered, single-quoted attributes, compound classes and next links', () => {
    const card = item({ slug: 'demo', title: 'Original', image: FOLDER + 'p=305/22.gif' });
    const page = listingPage({ count: 12, items: [card], next: true })
      .replace('id="post_list_title"', 'data-layout="new" id = "post_list_title"')
      .replace('<ul id="image-list" class="clearfix">', '<ul class="clearfix" id = "image-list">')
      .replace('class="immoral_all_items"', 'class="count immoral_all_items"')
      .replace('rel="next" href=', 'as="document" REL = "alternate next" href=')
      .replace('class="image-list-item-title"', 'class="highlight image-list-item-title"')
      .replaceAll('"', "'");
    const listing = parseListing(page);
    expect(listing).toMatchObject({ found: true, total: 12, entries: 1, more: true });
    expect(listing.items[0]).toMatchObject({ slug: 'demo', title: 'Original', cover: { small: FOLDER + '22.gif', large: FOLDER + '22.gif' } });
  });

  it('does not accept fake markup in scripts or a malformed list as empty', () => {
    const page = listingPage({ items: ['<li><a href="/image/album/">Link</a></li>'] });
    expect(parseListing(`<script>var example = '<link rel="next" href="/page/2/">'</script>` + page).more).toBe(false);
    expect(parseListing(page.replace('id="image-list"', 'id="changed-list"')).found).toBe(false);
    expect(parseListing(page.replace('<li>', '<article>')).found).toBe(false);
  });

  it('bounds the scan to the story and keeps originals in source order', () => {
    const story = storyPage({ poster: FOLDER + 'p=305/9.webp', images: [
      IMAGE_HOST + '/upload/20261218/1/1/1.webp', FOLDER + '9.webp', FOLDER + '1.gif',
      FOLDER + 'p=305/7.jpg', FOLDER + '9.webp',
    ] }).replace('<amp-story ', '<amp-story\n').replaceAll('"', "'").replace('</body>', `<amp-img src="${FOLDER}8.png"></amp-img></body>`);
    expect(parseStory(story)).toEqual({ title: 'Album', base: FOLDER, files: ['9.webp', '1.gif'] });
    expect(parseStory(story.replace('</amp-story>', ''))).toBeNull();
  });

  it('uses the selected player, strips poster resizing and chooses its highest declared source', () => {
    const base = 'https://video16.videos-uploader.com/video/2026/1022/rLNoAx/';
    const poster = VIDEO_HOST + '/video/2026/1022/rLNoAx/';
    const page = `<video src="${base}ad.m3u8"></video><video id='video_1' poster='${poster}p=700/image-001.jpg'>
      <source src='${base}low.m3u8' label='480p'><source data-res="2160" src = "${base}top.m3u8">
      <source src="${base}mid.m3u8" label="1080p"></video>`;
    expect(parseVideo(page)).toMatchObject({ poster: poster + 'image-001.jpg', stream: base + 'top.m3u8' });
    expect(parseVideo(`<video src='${base}direct.m3u8'></video>`).stream).toBe(base + 'direct.m3u8');
    const other = `<picture><source src="${base}unrelated.m3u8"></picture>`;
    expect(parseVideo(other)).toBeNull();
    expect(parseVideo(other + '<video></video>').stream).toBeNull();
  });
});

describe('media markup changes', () => {
  it('accepts absolute site links and prefers genuine full assets over placeholders', () => {
    const card = item({ slug: 'new-markup', title: 'Test', image: FOLDER + 'p=160x200/9.webp' })
      .replaceAll('href="/image/', 'href="https://hentai-cosplay-xxx.com/image/')
      .replace('<img ', `<img data-original="${FOLDER.replace('https:', '')}9.avif" `);
    const [parsed] = parseListing(listingPage({ items: [card] })).items;
    expect(parsed.cover.large).toBe(FOLDER + '9.avif');
    expect(parsed.cover.small).toBe(parsed.cover.large);
  });

  it('reads lazy originals and ignores src-like text inside a quoted attribute', () => {
    const html = storyPage({ images: [FOLDER + 'p=305/1.jpg'] })
      .replace('<amp-img ', `<amp-img alt='Fake src="${FOLDER}9.jpg"' data-src="${FOLDER}1.avif" `);
    expect(parseStory(html).files).toEqual(['1.avif']);
  });

  it('preserves the complete signature on the highest declared stream', () => {
    const folder = '//video03.videos-uploader.com/video/2026/1231/Ab123/';
    const video = `<video id="video_1"><source src="${folder}hd.m3u8" label="1080p">
      <source data-src="${folder}original.m3u8?exp=123&amp;sig=ABC" label="4K"></video>`;
    expect(parseVideo(video).stream).toBe('https:' + folder + 'original.m3u8?exp=123&sig=ABC');
    expect(parseVideo(video.replaceAll('videos-uploader.com', 'videos-uploader.com.example')).stream).toBeNull();
  });
});
