// Two people and a viewer use the board in a real browser, on a real server, with fake agents.
// Needs what the connector's server tests need, and Chrome. node --test test/board/board.test.js
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { APP, URL_, api, killServer, newSession, startServer } from '../../connectors/claude-code/test/server/ayno.js';
import { startChrome } from './chrome.js';

const SHOTS = process.env.SHOTS; // a folder for screenshots
let chrome, connector, sara, omar, vera, start;

const card = (name) => `[...document.querySelectorAll('.card')].find((c) => c.querySelector('.name').firstChild.data === '${name}')`;
const column = (name) => `${card(name)}?.closest('.col')?.dataset.id`;
const isIn = (tab, name, id) => tab.until(`${name} in ${id}`, `${column(name)} === '${id}'`);
const inBoth = (name, id) => Promise.all([isIn(sara, name, id), isIn(omar, name, id)]);
const press = (tab, name, label) => tab.run(`{ const b = [...${card(name)}.querySelectorAll('button')].find((b) => (b.ariaLabel ?? b.textContent).includes('${label}')); b.focus(); b.click(); }`);
const tell = async (tab, name, text) => { await tab.run(`${card(name)}.querySelector('textarea').focus()`); await tab.type(text); await tab.key('Enter'); };
const button = (tab, id) => tab.run(`document.getElementById('${id}').click()`);

before(async () => {
  [chrome] = await Promise.all([startChrome(), startServer()]);
  const { session, key } = await newSession({ sara: 'operator', omar: 'operator', vera: 'viewer' });
  const dir = mkdtempSync(join(tmpdir(), 'ayno-board-'));
  const steps = [['Read', { file_path: 'login.ts' }], ['Bash', { description: 'Run the tests' }], ['say', 'The form accepts an empty password. <img src=x onerror="window.hacked=1">'], ['Edit', { file_path: 'login.test.ts' }]];
  const agents = [
    { name: 'Mona', role: 'reviewer', task: 'Review the login page.', steps },
    { name: 'Omar B', role: 'builder', task: 'Move the tests to the new runner.', steps: steps.slice(0, 2) },
    { name: 'Lina', role: 'writer', steps },
  ];
  start = () => { connector = spawn(process.execPath, [fileURLToPath(new URL('./fake-agents.js', import.meta.url)), JSON.stringify({ dir, agents, url: URL_, app: APP, session, key })], { stdio: 'inherit' }); };
  const visit = async (user, size) => {
    const { token } = await api('POST', '/tokens', { user_id: user });
    return chrome.open(`${URL_}/board#${new URLSearchParams({ app: APP, session, token })}`, size);
  };
  [sara, omar, vera] = await Promise.all([visit('sara'), visit('omar'), visit('vera', { width: 390, height: 844 })]);
  await sara.until('an empty session', `document.getElementById('empty-code').textContent.includes('${session}')`);
  if (SHOTS) await sara.shot(join(SHOTS, 'empty.png'));
  start();
});
after(() => { connector?.kill('SIGKILL'); chrome?.close(); killServer(); });

test('agents show up in the right column, and people see each other', async () => {
  await inBoth('Mona', 'working');
  await inBoth('Lina', 'ready');
  await sara.until('the others', "['omar', 'sara (you)', 'vera'].every((p) => document.getElementById('people').innerText.includes(p))");
  assert.equal(await sara.run('location.hash'), '', 'the token stays in the address bar');
});

test('a message shows who sent it, for everyone, until it is read', async () => {
  await tell(sara, 'Mona', 'Check the reset form too');
  await omar.until('the slip', `${card('Mona')}.querySelector('.slips').innerText.includes('Check the reset form too') && ${card('Mona')}.querySelector('.slips').innerText.includes('sara: read')`);
  await sara.until('the box to clear', `${card('Mona')}.querySelector('textarea').value === ''`);
  if (SHOTS) await sara.shot(join(SHOTS, 'board.png'));
});

test('dragging a card asks for a pause; the card moves only when the agent has paused', async () => {
  const [from, to] = await sara.run(`(() => { const n = ${card('Mona')}.querySelector('.head').getBoundingClientRect(), c = document.querySelector('.col[data-id=paused]').getBoundingClientRect(); return [[n.x + 60, n.y + 20], [c.x + c.width / 2, c.y + 200]]; })()`);
  // Every move of the card, and what the log said at that moment
  await sara.run(`window.moves = []; new MutationObserver((all) => { for (const m of all) for (const n of m.addedNodes) if (n.classList?.contains('card') && n.querySelector('.name').firstChild.data === 'Mona') moves.push(n.closest('.col').dataset.id + ':' + n.querySelector('.sign').textContent); }).observe(document.getElementById('board'), { childList: true, subtree: true })`);
  await sara.drag(from, to);
  await inBoth('Mona', 'paused');
  assert.deepEqual(await sara.run('moves'), ['paused:Paused']);
});

test('the menu does the same with the keyboard', async () => {
  await press(sara, 'Mona', 'What Mona can do');
  assert.deepEqual(await sara.run("[...document.querySelectorAll('#menu button')].map((b) => b.textContent)"), ['New task', 'Change role', 'Resume', 'Stop']);
  await sara.key('ArrowDown');
  await sara.key('ArrowDown');
  await sara.key('Enter');
  await inBoth('Mona', 'working');
});

test('a drop nobody can cause is explained and sends nothing', async () => {
  const [from, to] = await sara.run(`(() => { const n = ${card('Mona')}.querySelector('.head').getBoundingClientRect(), c = document.querySelector('.col[data-id=asking]').getBoundingClientRect(); return [[n.x + 60, n.y + 20], [c.x + c.width / 2, c.y + 200]]; })()`);
  await sara.drag(from, to);
  await sara.until('the reason', "document.getElementById('toast').textContent.includes('Only the agent can ask')");
  assert.equal(await sara.run(column('Mona')), 'working');
});

test('two people answer at once: one wins, and typing elsewhere is not disturbed', async () => {
  await tell(omar, 'Mona', 'ask permission');
  await inBoth('Mona', 'asking');
  assert.match(await sara.run('document.title'), /^\(1\)/);
  await sara.run(`${card('Lina')}.querySelector('textarea').focus()`);
  await sara.type('half a sen');
  if (SHOTS) { await sara.shot(join(SHOTS, 'asking.png')); await vera.shot(join(SHOTS, 'phone.png')); }
  const allow = `[...${card('Mona')}.querySelectorAll('.choices button')][0].click()`;
  await Promise.all([sara.run(allow), omar.run(allow)]);
  await inBoth('Mona', 'working');
  await sara.type('tence');
  assert.equal(await sara.run('document.activeElement.value'), 'half a sentence');
  await sara.run("document.activeElement.value = ''");
  await press(sara, 'Mona', 'Mona');
  await button(sara, 'tab-commands');
  await sara.until('one answer applied, one refused', "/answered/.test(document.getElementById('panel-list').innerText) && /someone answered first/.test(document.getElementById('panel-list').innerText)");
  await button(sara, 'tab-log');
  if (SHOTS) { await new Promise((r) => setTimeout(r, 600)); await sara.shot(join(SHOTS, 'panel.png')); }
  await button(sara, 'panel-close');
});

test('a question can be answered in your own words', async () => {
  await tell(sara, 'Omar B', 'ask a question');
  await inBoth('Omar B', 'asking');
  await tell(omar, 'Omar B', 'Postgres, version 16');
  await inBoth('Omar B', 'working');
});

test('several agents at once', async () => {
  await sara.run(`for (const n of [${card('Mona')}, ${card('Omar B')}]) n.querySelector('input').click()`);
  await sara.until('the bar', "document.getElementById('picked-count').textContent === '2 selected'");
  if (SHOTS) await sara.shot(join(SHOTS, 'picked.png'));
  await sara.run("[...document.querySelectorAll('#picked-actions button')].find((b) => b.textContent === 'Pause').click()");
  await Promise.all([inBoth('Mona', 'paused'), inBoth('Omar B', 'paused')]);
  await button(sara, 'picked-none');
});

test('a new role and a new task, confirmed in a tab that is already in the background', async () => {
  await omar.call('Page.bringToFront');
  const dialog = async (label, field, text) => {
    await press(sara, 'Lina', 'What Lina can do');
    await sara.run(`[...document.querySelectorAll('#menu button')].find((b) => b.textContent === '${label}').click()`);
    await sara.run(`document.querySelector('#dialog [name=${field}]').focus()`);
    await sara.type(text);
    await button(sara, 'dialog-yes');
  };
  await dialog('Change role', 'role', 'editor');
  await omar.until('the new role', `${card('Lina')}.querySelector('small').textContent === 'editor'`);
  await isIn(omar, 'Lina', 'ready'); // taking note of a role is not work
  await dialog('New task', 'task', 'Write the notes.');
  await isIn(omar, 'Lina', 'working');
  await sara.call('Page.bringToFront');
});

test('a viewer sees everything and has no controls', async () => {
  await isIn(vera, 'Mona', 'paused');
  assert.equal(await vera.run("document.querySelectorAll('.card textarea, .card .more, .choices button').length && [...document.querySelectorAll('.card .say, .card .more')].some((n) => n.offsetParent)"), false);
  assert.equal(await vera.run("document.getElementById('new-session').hidden"), true);
  assert.ok(await vera.run('document.documentElement.scrollWidth <= innerWidth'), 'the page scrolls sideways on a phone');
});

test('text from an agent is never run as HTML', async () => {
  await press(sara, 'Mona', 'Mona');
  await sara.until('the message as text', "document.getElementById('panel-list').innerText.includes('<img src=x')");
  assert.equal(await sara.run("window.hacked ?? document.querySelectorAll('#board img, #panel img').length"), 0);
  await button(sara, 'panel-close');
});

test('when the server crashes the board says so, then catches up by itself', async () => {
  killServer();
  await sara.until('the warning', "document.getElementById('line').textContent.startsWith('Connection lost')");
  await startServer();
  await Promise.all([sara, omar].map((t) => t.until('the connection', "document.getElementById('line').textContent === ''")));
  await press(sara, 'Omar B', 'What Omar B can do');
  await sara.run("[...document.querySelectorAll('#menu button')].find((b) => b.textContent === 'Resume').click()");
  await inBoth('Omar B', 'working');
});

test('stopping asks first', async () => {
  const stop = async () => { await press(sara, 'Mona', 'What Mona can do'); await sara.run("document.querySelector('#menu .stop').click()"); await sara.until('the question', "document.getElementById('dialog').open"); };
  await stop();
  if (SHOTS) await sara.shot(join(SHOTS, 'stop.png'));
  await sara.key('Enter'); // the safe button has the focus
  await sara.until('it to close', "!document.getElementById('dialog').open");
  assert.equal(await sara.run(column('Mona')), 'paused');
  await stop();
  // Cancelled and asked again in the same moment: the second answer must count
  await press(sara, 'Mona', 'What Mona can do');
  await sara.run("document.getElementById('dialog-no').click(); document.querySelector('#menu .stop').click()");
  await new Promise((r) => setTimeout(r, 200)); // the browser reports the first closing late
  await button(sara, 'dialog-yes');
  await inBoth('Mona', 'ended');
  await isIn(omar, 'Omar B', 'working');
});

test('nothing broke along the way', () => {
  for (const tab of [sara, omar, vera]) assert.deepEqual(tab.errors, []);
});
