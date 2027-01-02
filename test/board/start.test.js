// ./ayno from nothing to an agent on the board, with a stand-in for Claude Code that never answers.
// Uses a server from this repository, or with WITH_DOCKER=1 the one ./ayno starts itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { APP, URL_, killServer, startServer } from '../../connectors/claude-code/test/server/ayno.js';
import { startChrome } from './chrome.js';

const DOCKER = !!process.env.WITH_DOCKER;
const home = mkdtempSync(join(tmpdir(), 'ayno-home-')), folder = mkdtempSync(join(tmpdir(), 'ayno-shop-')), claude = join(home, 'claude');
writeFileSync(claude, '#!/bin/sh\n[ "$1" = --version ] || exec cat >/dev/null\n', { mode: 0o755 });
const env = { ...process.env, AYNO_HOME: home, CLAUDE_PATH: claude, ...(!DOCKER && { AYNO_URL: URL_, AYNO_APP: APP, AYNO_API_KEY: 'demo-app-local-key' }) };
let chrome;
const running = new Set();

function ayno(args, extra = {}) {
  const run = spawn(fileURLToPath(new URL('../../ayno', import.meta.url)), args, { env: { ...env, ...extra } });
  running.add(run.once('close', () => running.delete(run)));
  run.text = '';
  for (const stream of [run.stdout, run.stderr]) stream.on('data', (d) => (run.text += d));
  run.says = async (pattern, ms = 30_000) => {
    for (const end = Date.now() + ms; ;) {
      const found = run.text.match(pattern);
      if (found) return found[0];
      if (run.exitCode !== null || Date.now() > end) throw new Error(`Never said ${pattern}:\n${run.text}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  return run;
}
const end = async (run) => { run.kill('SIGINT'); await once(run, 'close'); };
const LINK = /http:\S+\/board#\S+/, session = (link) => new URLSearchParams(new URL(link).hash.slice(1)).get('session');

before(async () => { [chrome] = await Promise.all([startChrome(), DOCKER || startServer()]); });
after(async () => {
  chrome?.close();
  for (const run of running) run.kill('SIGKILL');
  if (DOCKER) await once(ayno(['stop']), 'close'); else killServer();
});

test('one command puts an agent on the board, and the next start opens the same board', { timeout: 600_000 }, async () => {
  const first = ayno([folder, '--no-open']), link = await first.says(LINK, 540_000);
  await first.says(/Connected/);
  assert.ok(first.text.includes(`build-1 works in ${realpathSync(folder)} and waits for a task`), first.text);
  const board = await chrome.open(link);
  await board.until('the agent', "[...document.querySelectorAll('.tag')].some((t) => t.innerText.includes('build-1'))");
  assert.deepEqual(board.errors, []);

  const again = ayno(['link', folder, '--no-open']);
  await once(again, 'close');
  assert.equal(session(again.text.match(LINK)[0]), session(link));
  await end(first);

  const second = ayno([folder, 'Tidy the tests', '--name', 'tidy-1', '--no-open']);
  assert.equal(session(await second.says(LINK)), session(link));
  await board.until('the next agent and its task', "[...document.querySelectorAll('.tag')].some((t) => t.innerText.includes('tidy-1'))");
  await end(second);
});

test('keys stay in files only this user can read', () => {
  assert.equal(statSync(join(home, 'start.json')).mode & 0o777, 0o600);
  assert.ok(!readFileSync(join(home, 'agents.json'), 'utf8').includes('ayno_ck_'));
});

test('mistakes get a plain answer and start nothing', async () => {
  for (const [args, extra, answer] of [
    [['/no/such/folder'], {}, /There is no folder/], [[folder, 'fix', 'the', 'tests'], {}, /Put the task in quotes/], [['--colour'], {}, /Usage:/],
    [[folder], { CLAUDE_PATH: '/no/claude' }, /Claude Code is not installed/],
    [[folder], { AYNO_URL: 'http://localhost:9', AYNO_API_KEY: 'x' }, /does not answer/], [['stop'], { AYNO_URL: 'http://localhost:9', AYNO_API_KEY: 'x' }, /left alone/],
  ]) {
    const run = ayno(args, extra);
    const [code] = await once(run, 'close');
    assert.equal(code, 1, run.text);
    assert.match(run.text, answer);
  }
});
