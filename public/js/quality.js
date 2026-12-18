// Prefer the most image detail, then the most data at that size. Keep
// source order for ties, including a stream with no declared quality.
function pixels(level) {
  if (level.width && level.height) return level.width * level.height;
  return level.height ? level.height ** 2 * 16 / 9 : 0;
}

export function highestLevel(levels) {
  let best = -1;
  for (let index = 0; index < levels.length; index += 1) {
    const item = levels[index];
    const prior = levels[best];
    if (!prior || pixels(item) > pixels(prior)
      || (pixels(item) === pixels(prior) && (item.bitrate || 0) > (prior.bitrate || 0))
      || (pixels(item) === pixels(prior) && (item.bitrate || 0) === (prior.bitrate || 0) && (item.frameRate || 0) > (prior.frameRate || 0))) {
      best = index;
    }
  }
  return best;
}

// On native players a plain master playlist may offer multiple complete
// streams. Keep the master when it also carries audio, subtitle or session
// information that would be lost by selecting an isolated video track.
export function nativeSource(original, text) {
  if (!/^#EXTM3U\b/.test(text) || /^#EXT-X-(?:MEDIA:|SESSION-|DEFINE:|CONTENT-STEERING:)/m.test(text)) return original;
  const levels = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].startsWith('#EXT-X-STREAM-INF:')) continue;
    const line = lines[index].slice('#EXT-X-STREAM-INF:'.length);
    const ref = lines[index + 1]?.trim();
    if (!ref || ref.startsWith('#') || /(?:^|,)\s*(?:AUDIO|SUBTITLES|VIDEO)=/i.test(line)) return original;
    const size = line.match(/(?:^|,)\s*RESOLUTION=(\d+)x(\d+)/i);
    const bandwidth = line.match(/(?:^|,)\s*BANDWIDTH=(\d+)/i)?.[1];
    const rate = line.match(/(?:^|,)\s*FRAME-RATE=([\d.]+)/i)?.[1];
    levels.push({ width: +size?.[1] || 0, height: +size?.[2] || 0, bitrate: Number(bandwidth) || 0, frameRate: Number(rate) || 0, ref });
  }
  if (levels.length < 2 || levels.every((level) => !level.height && !level.bitrate)) return original;
  try {
    const choice = new URL(levels[highestLevel(levels)].ref, original);
    if (choice.protocol !== 'https:' || choice.port || choice.username || choice.password
      || !/^video\d*\.videos-uploader\.com$/i.test(choice.hostname) || !choice.pathname.endsWith('.m3u8')) return original;
    return choice.href;
  } catch {
    return original;
  }
}

// Never let automatic bandwidth or display size heuristics select a smaller
// variant. Do this before starting the first fragment, not after playback.
export function startHighest(player, levels) {
  const best = highestLevel(levels);
  if (best === -1) return false;
  player.startLevel = best;
  player.loadLevel = best;
  player.startLoad();
  return true;
}
