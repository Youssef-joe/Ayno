// Renders the night desert behind the board: node tools/film/board.mjs <folder for lossless pictures>
// Needs Chrome, a graphics card and `cwebp`. CHROME_PATH can point to a script that adds Chrome's GPU flags.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SHAPES } from '../../priv/static/board/ground.js';
import { startChrome } from '../../test/board/chrome.js';

const here = (path) => fileURLToPath(new URL(path, import.meta.url)), folder = process.argv[2];
const SIZE = { wide: [1920, 1080], tall: [1080, 1920] };
const chrome = await startChrome();
try {
  await Promise.all(Object.entries(SIZE).map(async ([name, [w, h]]) => {
    const tab = await chrome.open(new URL('journey.html', import.meta.url).href), { eye, aim, lens, shift } = SHAPES[name];
    await tab.until('the page', 'typeof setup === "function"');
    await tab.run(`setup(${JSON.stringify(readFileSync(here('journey.glsl'), 'utf8'))})`);
    // The film's night, without its walkers
    const look = { eye, aim, lens, shift, roll: 0, turn: -.3, fog: .0068, plain: 1, folk: [[0, -900], [0, -900], [0, -900]], sun: name === 'wide' ? [-.25, .285, .9] : [-.13, .40, .9] };
    const png = `${folder}/night-${name}.png`;
    writeFileSync(png, Buffer.from(await tab.run(`(draw(.33, ${w}, ${h}, 1.5, 1, ${JSON.stringify(look)}), out.toDataURL('image/png').split(',')[1])`), 'base64'));
    execFileSync('cwebp', ['-quiet', '-q', '84', '-m', '6', '-sharp_yuv', png, '-o', here(`../../priv/static/board/night-${name}.webp`)]);
  }));
} finally { chrome.close(); }
