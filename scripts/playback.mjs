// Optional real HLS decode in an installed desktop Chrome. Generate a short
// local color pattern, no network-bound media and no binary fixtures in git.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function playback(chromium, scenario, stream) {
  const folder = await mkdtemp(join(tmpdir(), 'viewer-hls-'));
  let browser;
  try {
    execFileSync('ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '4', '-preset', 'ultrafast',
      '-c:v', 'libx264', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-g', '24', '-sc_threshold', '0',
      '-c:a', 'aac', '-f', 'hls', '-hls_time', '1', '-hls_list_size', '0', 'high.m3u8',
    ], { cwd: folder });
    const master = [
      '#EXTM3U', '#EXT-X-VERSION:3',
      '#EXT-X-STREAM-INF:BANDWIDTH=150000,RESOLUTION=320x180', 'low.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=5500000,RESOLUTION=1280x720', 'high.m3u8',
    ].join('\n') + '\n';
    browser = await chromium.launch({ channel: 'chrome' });
    await scenario(browser, 'real HLS decode at maximum resolution', {
      viewport: { width: 360, height: 640 }, deviceScaleFactor: 1,
    }, async ({ page, go, visible, gone }) => {
      // Exercise the Media Source path even on machines with native HLS.
      await page.addInitScript(() => {
        const original = HTMLMediaElement.prototype.canPlayType;
        HTMLMediaElement.prototype.canPlayType = function (type) {
          return /mpegurl/i.test(type) ? '' : original.call(this, type);
        };
      });
      const requested = [];
      let unavailable = false;
      await page.route(new URL('.', stream).href + '*', async (route) => {
        const file = new URL(route.request().url()).pathname.split('/').pop();
        requested.push(file);
        if (unavailable && file === 'high.m3u8') {
          return route.fulfill({ status: 410, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
        }
        if (!/^(?:video\.m3u8|high\.m3u8|high\d+\.ts)$/.test(file)) return route.fulfill({ status: 404 });
        return route.fulfill({
          status: 200, headers: { 'Access-Control-Allow-Origin': '*' },
          contentType: file.endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl',
          body: file === 'video.m3u8' ? master : await readFile(join(folder, file)),
        });
      });
      await go('/video/desktop');
      await visible('.stream-actions');
      try {
        await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2 || document.querySelector('.video-body .notice'), null, { timeout: 30_000 });
        const video = page.locator('video');
        assert.equal(await video.count(), 1);
        await video.evaluate(async (el) => { el.muted = true; await el.play(); });
        await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0.2);
        assert.deepEqual(await video.evaluate((el) => [el.videoWidth, el.videoHeight]), [1280, 720]);
        assert.ok(requested.includes('high.m3u8') && requested.some((name) => name.endsWith('.ts')));
        assert.ok(!requested.includes('low.m3u8'), 'no low rendition request is allowed');
        console.log('Decoded 1280x720 on a 360px viewport. Lower rendition requests = 0.');
        // A temporarily missing high stream must lead to a retry, never
        // to a low stream request. Restore it and decode the retry as well.
        unavailable = true;
        requested.length = 0;
        await go('/video/interrupted');
        await page.locator('.video-body .notice button').waitFor({ timeout: 32_000 });
        assert.ok(requested.includes('high.m3u8') && !requested.includes('low.m3u8'));
        assert.equal(await page.locator('.stream-actions a').getAttribute('href'), stream);
        unavailable = false;
        await page.locator('.video-body .notice button').click();
        await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2);
        assert.deepEqual(await video.evaluate((el) => [el.videoWidth, el.videoHeight]), [1280, 720]);
        assert.ok(!requested.includes('low.m3u8'));
        console.log('Failed full rendition recovered without requesting a lower rendition.');
        await page.locator('.detail-bar .detail-back').click();
        await gone('.detail');
        assert.equal(await page.locator('video').count(), 0);
      } catch (error) {
        console.error('Fixture requests', requested);
        throw error;
      }
    });
  } finally {
    await browser?.close();
    await rm(folder, { recursive: true, force: true });
  }
}
