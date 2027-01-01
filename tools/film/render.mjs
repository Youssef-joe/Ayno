// Renders the journey: node tools/film/render.mjs <folder> <frames> <width> <height> [oversampling] [quality] [first] [step]
// Needs Chrome with a real GPU. On a Mac, CHROME_PATH can point to a script that adds --use-angle=metal
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { startChrome } from '../../test/board/chrome.js';
const [, , folder, count, w, h, over = 1, quality = .6, first = 0, step = 1] = process.argv, here = new URL('.', import.meta.url);
mkdirSync(folder, { recursive: true });
const chrome = await startChrome(), tab = await chrome.open(`${new URL('journey.html', here)}`, { width: 900, height: 700 });
await tab.until('the page', "typeof setup === 'function' && !!window.journey");
await tab.run(`setup(${JSON.stringify(readFileSync(new URL('journey.glsl', here), 'utf8'))})`);
const began = Date.now(); let bytes = 0;
for (let n = +first; n < count; n += +step) { const data = Buffer.from(await tab.run(`draw(${n / (count - 1)}, ${w}, ${h}, ${over}, ${quality})`), 'base64'); bytes += data.length; writeFileSync(`${folder}/${String(n).padStart(3, '0')}.webp`, data); }
// The closing picture: the city at night, seen from the desert
if (process.env.STILL) writeFileSync(process.env.STILL, Buffer.from(await tab.run(`draw(.40, 1920, 1080, 1.5, .8, { eye: [-30, 6.5, 158], aim: [-2, 15, 232], lens: 1.75, sun: [.64, .2, .64], orb: .045, fog: .0042, z: 221, shift: [0, 0] })`), 'base64'));
console.log(`${folder}: ${Math.round((Date.now() - began) / 1000)} s, ${Math.round(bytes / 1024)} KB`); chrome.close();
