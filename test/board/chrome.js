// Just enough of Chrome's debugging protocol to drive the board. Finds Chrome through CHROME_PATH.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const WebSocket = createRequire(new URL('../../connectors/claude-code/package.json', import.meta.url))('ws');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startChrome() {
  const path = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
  if (!path) throw new Error('Chrome not found. Set CHROME_PATH');
  const chrome = spawn(path, ['--headless=new', '--no-first-run', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'ayno-chrome-'))}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const address = await new Promise((resolve, reject) => {
    let text = '';
    chrome.stderr.on('data', (d) => { const found = (text += d).match(/ws:\/\/([^/]+)\//); if (found) resolve(found[1]); });
    chrome.once('exit', () => reject(new Error(`Chrome did not start: ${text}`)));
  });
  return { open: (url, size) => openTab(address, url, size), close: () => { chrome.kill('SIGKILL'); chrome.stderr.destroy(); } }; // its helpers can keep the pipe open
}

async function openTab(address, url, { width = 1440, height = 900 } = {}) {
  const tab = await (await fetch(`http://${address}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => ws.on('open', r));
  const waiting = new Map(), errors = [];
  let id = 0;
  ws.on('message', (raw) => {
    const { id: answer, method, params, ...rest } = JSON.parse(raw);
    if (answer) waiting.get(answer)(rest);
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    if (method === 'Log.entryAdded' && params.entry.source === 'security') errors.push(params.entry.text);
  });
  const call = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (code) => {
    const { result, error } = await call('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: true });
    if (error || result.exceptionDetails) throw new Error(result?.exceptionDetails.exception?.description ?? error.message);
    return result.result.value;
  };
  const mouse = (type, x, y) => call('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await Promise.all(['Runtime.enable', 'Page.enable', 'Log.enable'].map((m) => call(m)));
  await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url });
  return {
    errors, run, call,
    size: (w, h) => call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 }),
    async until(what, code, ms = 20_000) {
      for (const end = Date.now() + ms; ;) {
        const value = await run(code).catch(() => null);
        if (value) return value;
        if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}\n${await run('document.body.innerText')}`);
        await sleep(30);
      }
    },
    async type(text) { await call('Input.insertText', { text }); },
    async key(key, code = key, vk = { Enter: 13, Escape: 27, ArrowDown: 40, Tab: 9 }[key]) {
      const text = key === 'Enter' ? '\r' : undefined;
      await call('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, text });
      await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
    },
    /** A real mouse drag from one point to another. */
    async drag([x1, y1], [x2, y2]) {
      await call('Page.bringToFront');
      await mouse('mousePressed', x1, y1);
      for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', x1 + ((x2 - x1) * i) / 8, y1 + ((y2 - y1) * i) / 8); await sleep(30); }
      await mouse('mouseReleased', x2, y2);
    },
    async shot(path) { writeFileSync(path, Buffer.from((await call('Page.captureScreenshot')).result.data, 'base64')); },
  };
}
