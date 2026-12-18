// Ship the locked player locally. No CDN scripts or remote build steps.
// The viewer imports it only on browsers that need Media Source playback.
import { access, copyFile, mkdir, readFile, rm } from 'node:fs/promises';

const root = new URL('../node_modules/hls.js/', import.meta.url);
const output = new URL('../public/vendor/', import.meta.url);
await mkdir(output, { recursive: true });
const metadata = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
const files = new Map([['dist/hls.mjs', 'hls.js'], ['LICENSE', 'hls.LICENSE.txt']]);
for (const source of ['NOTICE', 'NOTICE.txt', 'dist/hls.worker.js']) {
  if (await access(new URL(source, root)).then(() => true, () => false)) {
    files.set(source, source.startsWith('dist/') ? 'hls.worker.js' : 'hls.NOTICE.txt');
  }
}
for (const [path, name] of files) await copyFile(new URL(path, root), new URL(name, output));
for (const optional of ['hls.worker.js', 'hls.NOTICE.txt']) {
  if (![...files.values()].includes(optional)) await rm(new URL(optional, output), { force: true });
}
console.log('Local HLS player', metadata.version, [...files.values()].join(', '));
