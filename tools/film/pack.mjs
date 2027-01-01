// Packs rendered frames into one file, so the page needs one request instead of one for each frame:
//   node tools/film/render.mjs /tmp/wide 280 1280 720 1.5 1      (quality 1 = lossless masters)
//   node tools/film/pack.mjs /tmp/wide site/film/wide
// Writes site/film/wide.avif.bin with every frame, and wide.webp.bin with every 4th for browsers without AVIF.
// Needs ffmpeg with SVT-AV1, and cwebp. In the file, each frame is: number (2 bytes), length (4 bytes), picture.
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
const run = promisify(execFile), [, , from, to] = process.argv, temp = mkdtempSync(join(tmpdir(), 'film-'));
const count = readdirSync(from).filter((name) => name.endsWith('.webp')).length, name = (n) => String(n).padStart(3, '0');
// Coarse first: a slow line gets a rough film early instead of a smooth one late
const order = []; for (let step = 32; step; step >>= 1) for (let n = 0; n < count; n += step) if (!order.includes(n)) order.push(n);
// Night skies need care, for the stars; the storm and the tiled gate hide stronger compression
const crf = (n) => n / count < .57 ? '30' : '41';
const colour = ['-vf', 'scale=out_color_matrix=bt709:out_range=full:flags=accurate_rnd+full_chroma_int,format=yuv420p10le', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1', '-color_range', 'pc'];
const queue = [...order];
await Promise.all([1, 2, 3, 4].map(async () => { for (let n; (n = queue.shift()) !== undefined;) {
  const file = join(from, `${name(n)}.webp`), out = join(temp, name(n));
  await run('ffmpeg', ['-v', 'error', '-y', '-i', file, ...colour, '-c:v', 'libsvtav1', '-preset', '4', '-crf', crf(n), '-frames:v', '1', `${out}.avif`]);
  if (n % 4 === 0) { await run('ffmpeg', ['-v', 'error', '-y', '-i', file, `${out}.png`]); await run('cwebp', ['-quiet', '-m', '6', '-q', '55', `${out}.png`, '-o', `${out}.webp`]); }
} }));
for (const [type, wanted] of [['avif', order], ['webp', order.filter((n) => n % 4 === 0)]]) {
  const parts = wanted.flatMap((n) => { const data = readFileSync(join(temp, `${name(n)}.${type}`)), head = Buffer.alloc(6); head.writeUInt16BE(n, 0); head.writeUInt32BE(data.length, 2); return [head, data]; });
  const all = Buffer.concat(parts); writeFileSync(`${to}.${type}.bin`, all); console.log(`${to}.${type}.bin: ${wanted.length} frames, ${Math.round(all.length / 1024)} KB`);
}
rmSync(temp, { recursive: true });
