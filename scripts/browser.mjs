// Run with npm run test:browser -- chromium|firefox|webkit after installing
// Playwright's browser binaries. All upstream pages and media are fixtures.
// Exercise the actual Worker route, parser, static UI and response headers.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';
import worker from '../src/worker.js';
import { playback } from './playback.mjs';
import { ORIGIN } from '../src/source.js';
import { IMAGE_HOST, VIDEO_HOST, item, listingPage, storyPage, videoPage } from '../test/helpers/pages.js';

const site = 'https://viewer.test';
const base = IMAGE_HOST + '/upload/20260101/400/400001/';
const poster = VIDEO_HOST + '/video/2026/0101/ABC/image-5.jpg';
const stream = 'https://video03.videos-uploader.com/video/2026/0101/ABC/video.m3u8';
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="3200"><rect width="100%" height="100%" fill="gray"/></svg>';
const types = { '.html': 'text/html', '.png': 'image/png', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const headers = Object.fromEntries((await readFile('public/_headers', 'utf8')).split('\n')
  .filter((line) => line.startsWith('  ') && line.includes(': '))
  .map((line) => [line.trim().split(': ')[0], line.slice(line.indexOf(': ') + 2)]));
const engines = { chromium, firefox, webkit };
const target = process.argv[2];
const lookup = (map, key) => { map.set(key, (map.get(key) ?? 0) + 1); return map.get(key); };

function fixtures() {
  const calls = [];
  const images = new Map();
  const pages = new Map();
  const errors = [];
  const failures = new Map();
  let resume;
  let pending;
  const upstream = async (address) => {
    const { origin, pathname } = new URL(address);
    assert.equal(origin, ORIGIN);
    const count = lookup(pages, pathname);
    const html = (body) => new Response(body, { headers: { 'Content-Type': 'text/html' } });
    if (pathname.startsWith('/story/')) {
      const size = pathname.includes('/large/') ? 1626 : 6;
      if (pathname.includes('/retry/') && count === 1) return html(storyPage({ poster: base + '1.jpg' }));
      if (pathname.includes('/slow/')) await pending;
      return html(storyPage({ title: 'Album ' + 'W'.repeat(180), poster: base + '1.jpg',
        images: Array.from({ length: size }, (_, i) => base + (i + 1) + '.jpg') }));
    }
    if (pathname.startsWith('/video/')) {
      const src = pathname.includes('/retry/') && count === 1 ? null : stream;
      return html(videoPage({ title: 'Clip', poster: poster.replace('image-', 'p=120x160/image-'), stream: src }));
    }
    if (pathname.includes('/keyword/slow/')) await pending;
    if (pathname.includes('/keyword/busy/') && count === 1) return new Response(null, { status: 503, headers: { 'Retry-After': '3' } });
    const repeat = pathname.includes('/keyword/repeat/');
    const video = pathname.startsWith('/search-video/');
    const size = repeat ? 1 : 20;
    const items = Array.from({ length: size }, (_, i) => item({
      kind: video ? 'video' : 'image',
      slug: (video ? 'clip-' : 'demo-') + i,
      title: i ? 'W'.repeat(280) : 'Album &amp; test',
      image: video ? poster.replace('image-', 'p=200x250/image-') : base + 'p=200x250/' + (i + 50) + '.webp',
    }));
    return html(listingPage({ items, count: size, next: repeat }));
  };
  // Node-side calls here only come from the Worker. Browser requests are
  // separately intercepted, including every request to an image/video CDN.
  globalThis.fetch = upstream;
  const intercept = async (route) => {
    const request = route.request();
    const { origin, pathname, href, protocol } = new URL(request.url());
    // WebKit can route internal blob URLs as media requests. They resolve
    // inside this browser context and are never requests for a static file.
    if (protocol === 'blob:' && origin === site) return route.continue();
    if (origin === site) {
      if (pathname.startsWith('/api/')) {
        calls.push({ href, headers: request.headers() });
        const result = await worker.fetch(new Request(href, { headers: request.headers() }));
        return route.fulfill({ status: result.status, headers: Object.fromEntries(result.headers), body: await result.text() });
      }
      const file = request.isNavigationRequest() ? '/index.html' : pathname;
      if (file === '/favicon.ico') return route.fulfill({ status: 204 });
      assert.ok(Object.hasOwn(types, extname(file)) && !file.includes('..'), 'Unknown ' + request.resourceType() + ' asset ' + file);
      return route.fulfill({ body: await readFile('public' + file), contentType: types[extname(file)], headers });
    }
    if (origin === IMAGE_HOST || origin === VIDEO_HOST) {
      assert.doesNotMatch(href, /\/p=/, 'a resized image was requested');
      const count = lookup(images, href);
      if (count <= (failures.get(href) ?? 0)) return route.fulfill({ status: 503, body: '' });
      return route.fulfill({ body: svg, contentType: 'image/svg+xml' });
    }
    if (href === stream) return route.fulfill({ status: 503, body: '' });
    throw new Error('Unexpected browser destination ' + origin);
  };
  return {
    calls, images, pages, failures, errors,
    hold() { pending = new Promise((resolve) => { resume = resolve; }); },
    release() { resume?.(); },
    async route(route) {
      try { await intercept(route); }
      catch (error) {
        if (!/Target .*closed|already handled|interrupted by another navigation/.test(error.message)) errors.push(error.message);
        await route.abort().catch(() => {});
      }
    },
  };
}

// All history controls in these scenarios stay in the same document.
// Some engines never send a new load event for a Back or Forward gesture.
async function travel(page, step) {
  const target = await page.evaluate((delta) => {
    const expected = history.state.depth + delta;
    window.viewerHistoryEvent = false;
    addEventListener('popstate', () => { window.viewerHistoryEvent = true; }, { once: true });
    history.go(delta);
    return expected;
  }, step);
  await page.waitForFunction((expected) => window.viewerHistoryEvent && history.state.depth === expected, target);
}

async function scenario(browser, name, options, run) {
  const fx = fixtures();
  const context = await browser.newContext({ reducedMotion: 'reduce', ...options, serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.setDefaultNavigationTimeout(25_000);
  page.on('pageerror', (error) => fx.errors.push(String(error.message) + ' ' + String(error.stack || '')));
  await page.route('**/*', fx.route);
  const visible = (selector) => page.locator(selector).first().waitFor({ state: 'visible' });
  const gone = (selector) => page.locator(selector).waitFor({ state: 'detached' });
  const focused = (selector) => page.waitForFunction((value) => document.activeElement.matches(value), selector);
  const go = async (path) => {
    await page.goto(site + path, { waitUntil: 'domcontentloaded' });
    await page.locator('.gate, .feed, .detail').first().waitFor({ state: 'attached' });
    if (await page.locator('.gate').count()) await page.locator('.gate .btn-primary').click();
  };
  const fit = async () => {
    const [doc, view] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    assert.ok(doc <= view + 1, 'page is wider than viewport ' + JSON.stringify({ doc, view }));
  };
  try {
    await run({ page, fx, go, visible, gone, focused, fit, context });
    assert.deepEqual(fx.errors, []);
    console.log('PASS', name);
  } catch (error) {
    console.error('FAIL', name, page.url(), fx.errors, await page.evaluate(() => ({
      active: document.activeElement?.className, classes: Array.from(document.querySelectorAll('.notice-title,.lb-counter')).map((el) => el.textContent),
      count: document.querySelectorAll('.card').length, state: history.state?.depth,
      cover: document.querySelector('.cover')?.className,
    })).catch(() => null));
    throw error;
  } finally {
    fx.release();
    await context.close();
  }
}

async function suite(engine) {
  const browser = await engines[engine].launch();
  const desktop = { viewport: { width: 1366, height: 830 }, reducedMotion: 'no-preference' };
  const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, ...(engine === 'firefox' ? {} : { isMobile: true }) };
  try {
    await scenario(browser, 'startup download failure and same-page recovery', mobile, async ({ page, visible, gone, fx }) => {
      const address = site + '/?q=summer+day';
      await page.route('**/vendor/viewer.js', (route) => route.abort('failed'), { times: 1 });
      await page.goto(address, { waitUntil: 'domcontentloaded' });
      await visible('#startup a');
      assert.equal(fx.calls.length + fx.images.size, 0);
      assert.equal(await page.locator('#startup a').evaluate((link) => link.href), address);
      await page.locator('#startup a').tap();
      await visible('.gate');
      await gone('#startup');
      assert.equal(page.url(), address);
      assert.equal(fx.calls.length + fx.images.size, 0);
      await page.locator('.gate .btn-primary').tap();
      await visible('.card');
      assert.equal(page.url(), address);
      assert.equal(fx.calls.filter((request) => request.href.includes('q=summer+day')).length, 1);
    });

    await scenario(browser, 'entry and responsive grid', mobile, async ({ page, fx, visible, focused, fit }) => {
      await page.setViewportSize({ width: 568, height: 320 });
      await page.goto(site, { waitUntil: 'domcontentloaded' });
      await visible('.gate');
      await focused('.gate');
      assert.equal(fx.calls.length + fx.images.size, 0);
      await page.keyboard.press('Shift+Tab');
      await focused('.gate .btn-secondary');
      const leave = await page.locator('.gate .btn-secondary').boundingBox();
      assert.ok(leave.y >= 0 && leave.y + leave.height <= 321);
      await page.keyboard.press('Tab');
      await focused('.gate .btn-primary');
      await page.keyboard.press('Enter');
      await visible('.cover.loaded');
      assert.equal(fx.calls.filter((x) => x.href.includes('/feed?')).length, 1);
      assert.ok(fx.images.has(base + '50.webp'));
      assert.equal(await page.locator('img[srcset]').count(), 0);
      assert.equal(await page.locator('.card-title').first().textContent(), 'Album & test');
      for (const width of [320, 375, 430, 640, 820, 1024, 1450]) {
        await page.setViewportSize({ width, height: 780 });
        await fit();
        assert.ok((await page.locator('.card').first().boundingBox()).width > 100);
      }
    });

    await scenario(browser, 'desktop history, zoom and focus', desktop, async ({ page, go, visible, gone, focused, fit }) => {
      await go('/?sort=downloads&range=week');
      await visible('.cover.loaded');
      const link = page.locator('.card').nth(11);
      await link.scrollIntoViewIfNeeded();
      await link.focus();
      const scroll = await page.evaluate(() => scrollY);
      await page.keyboard.press('Enter');
      await focused('.detail-bar button');
      await visible('.photo.loaded');
      await fit();
      assert.equal(await page.locator('.feed').evaluate((el) => el.inert), true);
      await page.locator('.photo').first().click();
      await visible('.lightbox.open');
      await focused('.lightbox');
      const counter = (i) => page.waitForFunction((n) => document.querySelector('.lb-counter')?.textContent === n + ' / 6', i);
      await counter(1);
      await page.keyboard.press('Tab');
      await focused('.lb-top button');
      await page.keyboard.press('ArrowRight');
      await counter(2);
      await page.locator('.lb-stage').dispatchEvent('wheel', { deltaY: -90, ctrlKey: true, clientX: 350, clientY: 400 });
      await visible('.lightbox.zoomed');
      await page.setViewportSize({ width: 960, height: 635 });
      await page.keyboard.press('Escape');
      await gone('.lightbox');
      await focused('.photo[data-index="1"]');
      await travel(page, 1);
      await counter(2);
      await travel(page, -1);
      await gone('.lightbox');
      await page.setViewportSize(desktop.viewport);
      await travel(page, -1);
      await gone('.detail');
      await focused('a[href="/album/demo-11"]');
      assert.equal(page.url(), site + '/?sort=downloads&range=week');
      assert.ok(Math.abs(await page.evaluate(() => scrollY) - scroll) <= 4);
      await travel(page, 1);
      await visible('.detail.open');
      await page.locator('.detail-bar button').click();
      await gone('.detail');
    });

    await scenario(browser, 'sort, search, response races and duplicate pages', mobile, async ({ page, go, fx, visible, gone, focused, fit }) => {
      await go('/');
      await visible('.card');
      await page.locator('.chip-select').tap();
      await focused('.sheet .option[aria-pressed=true]');
      await page.keyboard.press('Shift+Tab');
      await focused('.sheet .option:last-child');
      await page.keyboard.press('Escape');
      await gone('.sheet');
      await focused('.chip-select');
      await travel(page, 1);
      await visible('.sheet.open');
      await page.getByRole('button', { name: 'Most liked', exact: true }).tap();
      await gone('.sheet');
      await page.getByRole('button', { name: 'This month' }).tap();
      await visible('.card');
      assert.equal(page.url(), site + '/?sort=likes&range=month');
      await travel(page, 1);
      await visible('.sheet.open');
      assert.equal(page.url(), site + '/?sort=likes&range=month');
      assert.equal(await page.locator('.sheet [aria-pressed=true]').textContent(), 'Most liked');
      await travel(page, -1);
      await gone('.sheet');
      await page.locator('[aria-label=Search]').tap();
      const input = page.locator('.search-input');
      const search = async (q) => { await input.fill(q); await input.press('Enter'); };
      fx.hold();
      const slow = page.waitForRequest(/\/api\/search\?q=slow/);
      await search('slow');
      await slow;
      await search(' busy ');
      await visible('.notice button');
      fx.release();
      await page.locator('.notice button').tap();
      await visible('.card');
      assert.equal(fx.calls.at(-1).headers['cache-control'], 'no-cache');
      await search('repeat');
      await visible('.end');
      assert.equal(await page.locator('.card').count(), 1);
      assert.equal(fx.calls.filter((x) => x.href.includes('q=repeat')).length, 3);
      await search('  春  春  ');
      await visible('.card');
      assert.equal(new URL(page.url()).searchParams.get('q'), '春 春');
      await fit();
      await page.getByRole('button', { name: 'Cancel', exact: true }).tap();
      await visible('.card');
      assert.equal(page.url(), site + '/?sort=likes&range=month');
    });

    await scenario(browser, 'large direct album, original images, swipe and rotation', mobile, async ({ page, go, fx, visible, gone, focused, fit }) => {
      await go('/album/LARGE/');
      await visible('.photo.loaded');
      assert.equal(page.url(), site + '/album/large');
      assert.equal(await page.locator('.feed').count(), 0);
      assert.equal(fx.calls.length, 1);
      assert.equal(await page.locator('.photo').count(), 1626);
      assert.ok(await page.locator('.photo img').count() < 60);
      await fit();
      await page.locator('.photo').first().tap();
      await visible('.lightbox.open');
      assert.equal(await page.locator('.lb-slide:nth-child(2) img').getAttribute('src'), base + '1.jpg');
      await page.mouse.move(315, 440);
      await page.mouse.down();
      await page.mouse.move(64, 445, { steps: 8 });
      await page.mouse.up();
      await page.waitForFunction(() => document.querySelector('.lb-counter')?.textContent === '2 / 1626');
      await page.setViewportSize({ width: 844, height: 390 });
      await travel(page, -1);
      await gone('.lightbox');
      await focused('.photo[data-index="1"]');
      for (const index of [200, 550, 900, 1200, 1450]) {
        await page.locator('.photo').nth(index).focus();
        await visible(`.photo.loaded[data-index="${index}"]`);
        assert.ok(await page.locator('.photo img').count() < 60);
      }
      await page.waitForFunction(() => !document.querySelector('.photo[data-index="0"] img'));
      await page.locator('.photo').last().focus();
      await visible('.photo.loaded[data-index="1625"]');
      await page.keyboard.press('Enter');
      await visible('.lightbox');
      assert.equal(await page.locator('.lb-counter').textContent(), '1626 / 1626');
      assert.equal(await page.locator('.lb-slide:nth-child(2) img').getAttribute('src'), base + '1626.jpg');
      await page.locator('.lb-top button').tap();
      await gone('.lightbox');
      await focused('.photo[data-index="1625"]');
      await page.locator('.detail-bar button').tap();
      await gone('.detail');
      await visible('.card');
      assert.equal(page.url(), site + '/');
    });

    await scenario(browser, 'retry empty metadata and failed original, leave during load', mobile, async ({ page, go, fx, visible, gone }) => {
      fx.failures.set(base + '1.jpg', 1);
      await go('/album/retry');
      await visible('.notice button');
      await page.locator('.notice button').tap();
      await visible('.photo.failed');
      await page.locator('.photo.failed').first().tap();
      await visible('.photo.loaded[data-index="0"]');
      assert.equal(fx.images.get(base + '1.jpg'), 2);
      assert.equal(fx.calls.at(-1).headers['cache-control'], 'no-cache');
      fx.hold();
      await go('/album/slow');
      await visible('.detail.open');
      await page.locator('.detail-bar button').tap();
      await gone('.detail');
      fx.release();
      await visible('.card');
      assert.equal(await page.locator('.detail').count(), 0);
    });

    await scenario(browser, 'failed photos keep original links and recover across views', mobile, async ({ page, fx, go, visible, gone, fit }) => {
      const url = base + '2.jpg';
      fx.failures.set(url, Infinity);
      await go('/album/demo-1');
      await visible('.photo-cell .original-photo');
      assert.equal(await page.locator('.photo-cell .original-photo').getAttribute('href'), url);
      await page.locator('.photo').first().tap();
      await visible('.lightbox.open');
      await page.keyboard.press('ArrowRight');
      await visible('.lb-top .original-photo');
      assert.equal(await page.locator('.lb-top .original-photo').getAttribute('href'), url);
      await page.setViewportSize({ width: 320, height: 640 });
      await fit();
      fx.failures.delete(url);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('.lb-slide:nth-child(2) img')?.naturalWidth > 0);
      assert.ok(await page.locator('.lb-top .original-photo').isHidden());
      await page.keyboard.press('Escape');
      await gone('.lightbox');
      await visible('.photo.loaded[data-index="1"]');
      assert.equal(await page.locator('.photo-cell .original-photo').count(), 0);
    });

    await scenario(browser, 'offline recovery and cover retry use original URLs', mobile, async ({ page, go, fx, visible }) => {
      await page.addInitScript(() => {
        window.connected = false;
        Object.defineProperty(navigator, 'onLine', { get: () => window.connected });
      });
      await page.route('**/api/feed?*', (route) => route.abort('internetdisconnected'), { times: 1 });
      fx.failures.set(base + '50.webp', 1);
      await go('/');
      await visible('.notice button');
      assert.match(await page.locator('.notice .notice-title').textContent(), /offline/);
      await page.evaluate(() => {
        window.connected = true;
        dispatchEvent(new Event('online'));
        dispatchEvent(new Event('online'));
      });
      await page.waitForFunction(() => document.querySelector('.cover')?.classList.contains('loaded'));
      assert.equal(fx.pages.get('/search/'), 1);
      assert.equal(fx.images.get(base + '50.webp'), 2);
      assert.equal(await page.locator('.cover img').first().getAttribute('src'), base + '50.webp');
    });

    await scenario(browser, 'recover an image server outage without reloading metadata', mobile, async ({ page, go, fx, visible }) => {
      for (let i = 50; i < 70; i += 1) fx.failures.set(base + i + '.webp', 2);
      await go('/');
      await visible('.card');
      await page.locator('.card').nth(6).scrollIntoViewIfNeeded();
      await visible('.feed .banner button');
      await page.locator('.feed .banner button').tap();
      await visible('.cover.loaded');
      await page.locator('.feed .banner').waitFor({ state: 'hidden' });
      assert.equal(fx.pages.get('/search/'), 1);
      assert.equal(fx.images.get(base + '50.webp'), 3);
      for (let i = 1; i <= 6; i += 1) fx.failures.set(base + i + '.jpg', 1);
      await go('/album/demo-1');
      await page.locator('button.photo').nth(3).scrollIntoViewIfNeeded();
      await visible('.detail .banner button');
      await page.locator('.detail .banner button').tap();
      await visible('.photo.loaded[data-index="0"]');
      await page.locator('.detail .banner').waitFor({ state: 'hidden' });
      assert.equal(fx.pages.get('/story/demo-1/'), 1);
      assert.equal(fx.images.get(base + '1.jpg'), 2);
    });

    if (engine === 'chromium') {
      await scenario(browser, 'two-finger zoom, cancellation and edge gestures', mobile, async ({ page, context, go, visible, gone }) => {
        await go('/album/demo-1');
        await visible('.photo.loaded');
        await page.locator('.photo').first().tap();
        await visible('.lightbox.open');
        const session = await context.newCDPSession(page);
        const send = (type, ...points) => session.send('Input.dispatchTouchEvent', {
          type, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
        });
        await send('touchStart', [155, 390], [235, 390]);
        await send('touchMove', [120, 390], [270, 390]);
        await send('touchMove', [95, 400], [300, 400]);
        await send('touchEnd');
        await visible('.lightbox.zoomed');
        await page.touchscreen.tap(185, 400);
        await page.touchscreen.tap(185, 400);
        await page.waitForFunction(() => !document.querySelector('.lightbox.zoomed'));
        await send('touchStart', [310, 400]);
        await send('touchMove', [110, 400]);
        await send('touchCancel');
        assert.equal(await page.locator('.lb-counter').textContent(), '1 / 6');
        await send('touchStart', [310, 400]);
        await send('touchMove', [190, 400]);
        await send('touchMove', [70, 400]);
        await send('touchEnd');
        await page.waitForFunction(() => document.querySelector('.lb-counter')?.textContent === '2 / 6');
        await send('touchStart', [200, 350]);
        await send('touchMove', [205, 495]);
        await send('touchMove', [205, 610]);
        await send('touchEnd');
        await gone('.lightbox');
        await send('touchStart', [18, 430]);
        await send('touchMove', [130, 430]);
        await send('touchMove', [270, 430]);
        await send('touchEnd');
        await gone('.detail');
        await visible('.feed');
        await session.detach();
      });
    }

    await scenario(browser, 'storage and observer fallbacks', mobile, async ({ page, go, visible, fx }) => {
      await page.addInitScript(() => {
        window.ResizeObserver = undefined;
        window.IntersectionObserver = undefined;
        Object.defineProperty(window, 'localStorage', { get() { throw new Error('Storage disabled'); } });
      });
      await go('/?q=repeat');
      await visible('.card');
      await page.getByRole('button', { name: 'Load more', exact: true }).tap();
      await page.getByRole('button', { name: 'Load more', exact: true }).tap();
      await visible('.end');
      assert.equal(fx.calls.filter((x) => x.href.includes('q=repeat')).length, 3);
      await page.reload();
      await visible('.gate');
      assert.match(await page.locator('.gate-note').textContent(), /asked again/);
    });

    await scenario(browser, 'native rendition selection and unreadable playlist fallback', mobile, async ({ page, go, visible }) => {
      // Observe the URL handed to the native engine, even on CI hosts where
      // no native HLS codec is installed. Real MSE playback is tested below.
      await page.addInitScript(() => {
        HTMLMediaElement.prototype.canPlayType = () => 'probably';
        Object.defineProperty(HTMLMediaElement.prototype, 'src', {
          set(url) { this.dataset.selected = url; },
        });
      });
      const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=320x180\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080\nhigh.m3u8\n';
      await page.route(stream, (route) => route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/vnd.apple.mpegurl', body: master }));
      await go('/video/clip-1');
      await visible('video[data-selected]');
      assert.equal(await page.locator('video').getAttribute('data-selected'), stream.replace('video.m3u8', 'high.m3u8'));
      await page.unroute(stream);
      await go('/video/clip-2');
      await visible('video[data-selected]');
      assert.equal(await page.locator('video').getAttribute('data-selected'), stream);
      assert.equal(await page.locator('.stream-actions a').getAttribute('href'), stream);
    });

    await scenario(browser, 'missing stream, retry and original poster', desktop, async ({ page, go, fx, visible }) => {
      await page.addInitScript(() => {
        HTMLMediaElement.prototype.canPlayType = () => '';
        Object.defineProperty(window, 'MediaSource', { value: undefined });
        Object.defineProperty(window, 'ManagedMediaSource', { value: undefined });
      });
      await go('/video/retry');
      await visible('.notice button');
      await page.locator('.notice button').click();
      await visible('.video-still');
      assert.equal(await page.locator('.video-still').getAttribute('src'), poster);
      assert.equal(fx.pages.get('/video/retry/'), 2);
      assert.equal(await page.locator('.stream-actions a').getAttribute('href'), stream);
      assert.equal(await page.locator('.feed').count(), 0);
      await go('/?sort=videos');
      await visible('.cover.loaded');
      assert.equal(await page.locator('.cover img').first().getAttribute('src'), poster);
    });
  } finally {
    await browser.close();
  }
}

for (const name of target ? [target] : Object.keys(engines)) {
  assert.ok(Object.hasOwn(engines, name), 'Select chromium, firefox or webkit.');
  console.log('Running', name);
  await suite(name);
  if (name === 'chromium' && process.env.TEST_HLS === '1') await playback(chromium, scenario, stream);
}
