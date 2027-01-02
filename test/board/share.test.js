// An owner shares a watch-only link, a guest watches on a phone-sized screen, and the owner turns it off.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { APP, URL_, api, killServer, newSession, startServer } from '../../connectors/claude-code/test/server/ayno.js';
import { startChrome } from './chrome.js';

const SHOTS = process.env.SHOTS, $ = (id) => `document.getElementById('${id}')`;
const shot = (tab, name) => SHOTS && tab.shot(join(SHOTS, `${name}.png`));
let chrome, connector, owner, lead, guest;

before(async () => {
  [chrome] = await Promise.all([startChrome(), startServer()]);
  const { session, key } = await newSession({ owner: 'owner', lead: 'operator' });
  const steps = [['Read', { file_path: 'login.ts' }], ['Bash', { description: 'Run the tests' }]];
  const agents = [{ name: 'review-1', role: 'reviewer', task: 'Review the login page.', steps }, { name: 'docs-1', role: 'writer', steps }];
  const config = { dir: mkdtempSync(join(tmpdir(), 'ayno-share-')), agents, url: URL_, app: APP, session, key };
  connector = spawn(process.execPath, [fileURLToPath(new URL('./fake-agents.js', import.meta.url)), JSON.stringify(config)], { stdio: 'inherit' });
  const visit = async (user) => chrome.open(`${URL_}/board#${new URLSearchParams({ app: APP, session, token: (await api('POST', '/tokens', { user_id: user })).token })}`);
  [owner, lead] = await Promise.all([visit('owner'), visit('lead')]);
  for (const tab of [owner, lead]) await tab.until('the agents', "document.querySelectorAll('.card').length === 2");
});
after(() => { connector?.kill('SIGKILL'); chrome?.close(); killServer(); });

test('only an owner can share, and the link opens one session to watch', async () => {
  assert.equal(await lead.run(`${$('share')}.hidden`), true);
  await owner.run(`${$('share')}.click()`);
  await owner.run(`${$('sharing-make')}.requestSubmit()`);
  await owner.until('the link', `!${$('sharing-new')}.hidden && ${$('sharing-list')}.children.length === 1`);
  assert.equal(await owner.run(`${$('sharing-local')}.hidden`), false, 'says that localhost reaches nobody else');
  await shot(owner, 'share');

  guest = await chrome.open(await owner.run(`${$('sharing-link')}.value`), { width: 390, height: 844 });
  await guest.until('the agents in the desert', "['review-1', 'docs-1'].every((n) => [...document.querySelectorAll('.tag')].some((t) => t.innerText.includes(n)))");
  assert.match(await guest.run(`${$('line')}.textContent`), /^Watching until /);
  assert.equal(await guest.run('location.hash'), '', 'the token stays in the address bar');
  await owner.until('the guest', `${$('people')}.innerText.includes('+ 1 by link')`);
});

test('a guest has nothing to press, and sees no other session', async () => {
  for (const id of ['share', 'new-session', 'picker', 'sign-out']) assert.equal(await guest.run(`${$(id)}.hidden`), true, id);
  await shot(guest, 'guest-desert');
  await guest.run(`${$('view-cards')}.click()`);
  await guest.until('the cards', "document.querySelectorAll('.card').length === 2 && !document.getElementById('board').hidden");
  assert.equal(await guest.run("[...document.querySelectorAll('.card .say, .card .more, .card .choices, .card input')].filter((n) => n.checkVisibility()).length"), 0);
  await shot(guest, 'guest-cards');
});

test('turning the link off ends it for the guest', async () => {
  await owner.run(`${$('sharing-list')}.querySelector('button').click()`);
  await guest.until('the end', `!${$('door')}.hidden && ${$('door-title')}.textContent === 'This link no longer works'`);
  assert.equal(await guest.run(`${$('sign-in')}.hidden`), true);
  await owner.until('an empty list and no guests', `${$('sharing-old')}.hidden && !${$('people')}.innerText.includes('by link')`);
  await shot(guest, 'guest-end');
  for (const tab of [owner, lead, guest]) assert.deepEqual(tab.errors, []);
});
