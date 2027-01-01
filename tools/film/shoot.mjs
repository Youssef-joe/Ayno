// Renders the landing page's stills from shots.json into site/film. Needs Chrome with a real GPU.
// node tools/film/shoot.mjs [name,name]      On a Mac, CHROME_PATH can point to a script that adds --use-angle=metal
import { readFileSync, writeFileSync } from 'node:fs';
import { startChrome } from '../../test/board/chrome.js';

const here = new URL('.', import.meta.url), only = process.argv[2]?.split(',');
const chrome = await startChrome();
for (const [name, shot] of Object.entries(JSON.parse(readFileSync(new URL('shots.json', here))))) {
  if (only && !only.includes(name)) continue;
  const tab = await chrome.open(`${new URL('cam.html', here)}#${encodeURIComponent(JSON.stringify(shot))}`, { width: 1920, height: 1080 });
  await tab.until(name, "document.title === 'done'", 50_000);
  const { result } = await tab.call('Page.captureScreenshot', { format: 'jpeg', quality: 78 });
  writeFileSync(new URL(`../../site/film/${name}.jpg`, here), Buffer.from(result.data, 'base64'));
  console.log(name);
}
chrome.close();
