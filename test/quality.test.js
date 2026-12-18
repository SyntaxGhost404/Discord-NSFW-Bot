import { describe, expect, it, vi } from 'vitest';
import { highestLevel, nativeSource, startHighest } from '../public/js/quality.js';

const stream = 'https://video03.videos-uploader.com/video/2026/0101/ABC/main.m3u8';
const master = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1280x720',
  'smaller.m3u8',
  '#EXT-X-STREAM-INF:CODECS="avc1.64002a,mp4a.40.2",BANDWIDTH=8300000,RESOLUTION=1920x1080',
  'full.m3u8?token=fixture',
  '#EXT-X-STREAM-INF:RESOLUTION=1920x1080,BANDWIDTH=3800000',
  'compressed.m3u8',
].join('\r\n');

describe('original video quality', () => {
  it('keeps full resolution and then maximizes bitrate regardless of order', () => {
    expect(nativeSource(stream, master)).toBe(stream.replace('main.m3u8', 'full.m3u8?token=fixture'));
    expect(highestLevel([{ height: 720, bitrate: 12 }, { height: 2160, bitrate: 5 }, { height: 2160, bitrate: 8 }])).toBe(2);
    expect(highestLevel([{ width: 1080, height: 1920, bitrate: 4 }, { width: 3840, height: 2160, bitrate: 3 }])).toBe(1);
    expect(highestLevel([{ bitrate: 3, frameRate: 60 }, { bitrate: 3, frameRate: 24 }])).toBe(0);
    expect(highestLevel([{}, {}])).toBe(0);
  });

  it('does not drop external audio, session data, or subtitle groups', () => {
    for (const tag of ['#EXT-X-MEDIA:TYPE=AUDIO', '#EXT-X-SESSION-KEY:METHOD=AES-128', '#EXT-X-DEFINE:NAME="v"']) {
      expect(nativeSource(stream, master + '\n' + tag)).toBe(stream);
    }
    expect(nativeSource(stream, master.replace('CODECS=', 'AUDIO="main",CODECS='))).toBe(stream);
  });

  it('leaves single playlists and malformed or external addresses untouched', () => {
    for (const ref of ['http://video03.videos-uploader.com/master.m3u8', 'https://wrong.example/stream.m3u8', 'https://user@video03.videos-uploader.com/stream.m3u8', '#oops']) {
      expect(nativeSource(stream, master.replace('full.m3u8?token=fixture', ref))).toBe(stream);
    }
    expect(nativeSource(stream, '#EXTM3U\n#EXTINF:1,\nseg.ts')).toBe(stream);
    expect(nativeSource(stream, '<html>unavailable</html>')).toBe(stream);
  });

  it('pins the top rendition before loading any fragment', () => {
    const engine = { startLoad: vi.fn(function () { expect(this.startLevel).toBe(1); expect(this.loadLevel).toBe(1); }) };
    expect(startHighest(engine, [])).toBe(false);
    expect(startHighest(engine, [{ height: 360 }, { height: 1440 }, { height: 720 }])).toBe(true);
    expect(engine.startLoad).toHaveBeenCalledTimes(1);
  });
});
