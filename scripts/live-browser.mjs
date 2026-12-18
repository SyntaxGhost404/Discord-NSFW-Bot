// Optional deployment check with an ordinary Chrome session. Use actual
// browser GETs, keep the default headers and report only aggregate results.
// No screenshots, response bodies, browser profiles or media URLs are saved.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const target = new URL(process.argv[2]);
const preview = target.origin === 'http://127.0.0.1:8787';
if (!preview && !/^https:\/\/cosplay-viewer\.[a-z0-9-]+\.workers\.dev$/.test(target.origin)) throw new Error('Unexpected viewer host');
const browser = await chromium.launch({ channel: 'chrome' });
const statuses = { image: new Set(), poster: new Set(), playlist: new Set() };
const results = {};
let errors = 0;
let resized = false;
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 760 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  // This is a fresh, temporary browser context. Compare the clipboard inside
  // it so no real titles, paths, stream URLs or clipboard text enter logs.
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: target.origin });
  const saved = [];
  async function bookmark(kind) {
    const address = new URL(page.url());
    assert.ok(address.origin === target.origin && address.pathname.startsWith('/' + kind + '/'));
    await page.locator('.copy-link').click();
    await page.locator('.copy-link[data-feedback=copied]').waitFor();
    assert.ok(await page.evaluate(async () => await navigator.clipboard.readText() === location.href));
    await page.locator('.save-item[aria-pressed=false]').click();
    await page.locator('.save-item[aria-pressed=true]').waitFor();
    saved.push(address.pathname);
  }
  page.on('pageerror', () => { errors += 1; });
  // Chrome can reject an opaque HTML error response before an <img> or
  // video receives a response event. Inspect status and blocked reason only.
  const inspector = await context.newCDPSession(page);
  await inspector.send('Network.enable');
  const kinds = new Map();
  const failures = new Set();
  const csp = new Set();
  await page.exposeFunction('recordPolicyFailure', (directive) => csp.add(directive));
  await page.addInitScript(() => {
    addEventListener('securitypolicyviolation', (event) => window.recordPolicyFailure(event.effectiveDirective));
  });
  inspector.on('Network.requestWillBeSent', ({ requestId, request }) => {
    const { hostname, pathname } = new URL(request.url);
    if (hostname.endsWith('.hentai-cosplay-xxx.com')) kinds.set(requestId, 'image');
    if (hostname.endsWith('.videos-uploader.com')) kinds.set(requestId, pathname.endsWith('.m3u8') ? 'playlist' : 'poster');
  });
  inspector.on('Network.responseReceivedExtraInfo', ({ requestId, statusCode }) => {
    const kind = kinds.get(requestId);
    if (kind) statuses[kind].add(statusCode);
  });
  inspector.on('Network.loadingFailed', ({ requestId, blockedReason, corsErrorStatus, errorText }) => {
    const kind = kinds.get(requestId);
    if (kind) failures.add([kind, blockedReason, corsErrorStatus?.corsError, errorText.match(/net::ERR_[A-Z_0-9]+/)?.[0]].filter(Boolean).join('/'));
  });
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.includes('/p=')) resized = true;
  });
  page.on('response', (response) => {
    const { hostname, pathname } = new URL(response.url());
    if (hostname.endsWith('.hentai-cosplay-xxx.com')) statuses.image.add(response.status());
    if (hostname.endsWith('.videos-uploader.com')) {
      if (pathname.endsWith('.m3u8')) statuses.playlist.add(response.status());
      if (/image-\d+\./.test(pathname)) statuses.poster.add(response.status());
    }
  });
  async function inspectImage(selector) {
    await page.waitForFunction((css) => {
      const frame = document.querySelector(css);
      return frame?.classList.contains('failed') || frame?.querySelector('img')?.naturalWidth > 0;
    }, selector, { timeout: 14_000 }).catch(() => {});
    return page.locator(selector).first().evaluate((node) => {
      const image = node.querySelector('img');
      return image?.naturalWidth ? [image.naturalWidth, image.naturalHeight] : node.classList.contains('failed') ? 'unavailable' : 'pending';
    });
  }
  await page.goto(target.href, { waitUntil: 'domcontentloaded' });
  await page.locator('.gate .btn-primary').click();
  const card = page.locator('a.card[href^="/album/"]').first();
  await card.waitFor();
  const listedDate = await card.locator('.card-date').textContent();
  results.cover = await inspectImage('.card .cover');
  await card.click();
  await page.locator('button.photo').first().waitFor();
  const heading = await page.locator('.detail-meta').textContent();
  assert.ok(listedDate && heading.endsWith(' · ' + listedDate));
  // Check a bare link before bookmarking. A fresh tab has no feed history.
  const direct = await context.newPage();
  try {
    await direct.route('**/*', (route) => new URL(route.request().url()).origin === target.origin ? route.continue() : route.abort());
    await direct.goto(page.url(), { waitUntil: 'domcontentloaded' });
    await direct.waitForFunction((expected) => document.querySelector('.detail-meta')?.textContent === expected, heading);
    console.log('Verified a fresh tab shows the same album count and date as the feed.');
  } finally {
    await direct.close();
    await page.bringToFront();
  }
  results.photo = await inspectImage('button.photo');
  await bookmark('album');
  await page.locator('.detail-bar .detail-back').click();
  await page.locator('.detail').waitFor({ state: 'detached' });
  await page.goto(new URL('/?sort=videos', target).href, { waitUntil: 'domcontentloaded' });
  const clip = page.locator('a.card[href^="/video/"]').first();
  await clip.waitFor();
  results.poster = await inspectImage('.card .cover');
  await clip.click();
  await page.locator('.video-body').waitFor();
  await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0 || document.querySelector('.video-body .notice'), null, { timeout: 35_000 });
  results.video = await page.evaluate(() => {
    const player = document.querySelector('video');
    return player?.videoWidth ? [player.videoWidth, player.videoHeight]
      : document.querySelector('.stream-actions a') ? 'original link available' : 'no stream';
  });
  await bookmark('video');
  await page.goto(new URL('/saved', target).href, { waitUntil: 'domcontentloaded' });
  const paths = () => page.locator('.saved-feed a.card').evaluateAll((cards) => cards.map((card) => card.pathname));
  await page.locator('.saved-feed .card').first().waitFor();
  assert.ok((await paths()).join() === [...saved].reverse().join());
  await page.getByRole('button', { name: 'Sort', exact: true }).click();
  await page.getByRole('button', { name: 'First saved', exact: true }).click();
  await page.locator('.sheet').waitFor({ state: 'detached' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.saved-feed .card').first().waitFor();
  assert.ok((await paths()).join() === saved.join());
  console.log('Verified wrapper clipboard links, Saved order and reload for an album and a video.');
  console.log('Chrome media results', JSON.stringify(results));
  console.log('Chrome CDN responses', JSON.stringify(Object.fromEntries(Object.entries(statuses).map(([kind, codes]) => [kind, [...codes]]))));
  console.log('Chrome network failures', JSON.stringify([...failures]), 'policy violations', JSON.stringify([...csp]));
  console.log('Page errors', errors, 'Resized requests', resized);
  assert.deepEqual([...csp], []);
  assert.equal(errors, 0);
  assert.equal(resized, false);
} finally {
  await browser.close();
}
