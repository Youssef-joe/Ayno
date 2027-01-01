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
let chrome, connector, lead, partner, viewer, start;

const card = (name) => `[...document.querySelectorAll('.card')].find((c) => c.querySelector('.name').firstChild.data === '${name}')`;
const column = (name) => `${card(name)}?.closest('.col')?.dataset.id`;
const isIn = (tab, name, id) => tab.until(`${name} in ${id}`, `${column(name)} === '${id}'`);
const inBoth = (name, id) => Promise.all([isIn(lead, name, id), isIn(partner, name, id)]);
const press = (tab, name, label) => tab.run(`{ const b = [...${card(name)}.querySelectorAll('button')].find((b) => (b.ariaLabel ?? b.textContent).includes('${label}')); b.focus(); b.click(); }`);
const tell = async (tab, name, text) => { await tab.run(`${card(name)}.querySelector('textarea').focus()`); await tab.type(text); await tab.key('Enter'); };
const button = (tab, id) => tab.run(`document.getElementById('${id}').click()`);

before(async () => {
  [chrome] = await Promise.all([startChrome(), startServer()]);
  const { session, key } = await newSession({ lead: 'operator', partner: 'operator', viewer: 'viewer' });
  const dir = mkdtempSync(join(tmpdir(), 'ayno-board-'));
  const steps = [['Read', { file_path: 'login.ts' }], ['Bash', { description: 'Run the tests' }], ['say', 'The form accepts an empty password. <img src=x onerror="window.hacked=1">'], ['Edit', { file_path: 'login.test.ts' }]];
  const agents = [
    { name: 'review-1', role: 'reviewer', task: 'Review the login page.', steps },
    { name: 'build-1', role: 'builder', task: 'Move the tests to the new runner.', steps: steps.slice(0, 2) },
    { name: 'docs-1', role: 'writer', steps },
  ];
  start = () => { connector = spawn(process.execPath, [fileURLToPath(new URL('./fake-agents.js', import.meta.url)), JSON.stringify({ dir, agents, url: URL_, app: APP, session, key })], { stdio: 'inherit' }); };
  const visit = async (user, size) => {
    const { token } = await api('POST', '/tokens', { user_id: user });
    return chrome.open(`${URL_}/board#${new URLSearchParams({ app: APP, session, token })}`, size);
  };
  [lead, partner, viewer] = await Promise.all([visit('lead'), visit('partner'), visit('viewer', { width: 390, height: 844 })]);
  await lead.until('an empty session', `document.getElementById('empty-code').textContent.includes('${session}')`);
  if (SHOTS) await lead.shot(join(SHOTS, 'empty.png'));
  start();
});
after(() => { connector?.kill('SIGKILL'); chrome?.close(); killServer(); });

test('agents show up in the right column, and people see each other', async () => {
  await inBoth('review-1', 'working');
  await inBoth('docs-1', 'ready');
  await lead.until('the others', "['partner', 'lead (you)', 'viewer'].every((p) => document.getElementById('people').innerText.includes(p))");
  assert.equal(await lead.run('location.hash'), '', 'the token stays in the address bar');
});

test('a message shows who sent it, for everyone, until it is read', async () => {
  await tell(lead, 'review-1', 'Check the reset form too');
  await partner.until('the slip', `${card('review-1')}.querySelector('.slips').innerText.includes('Check the reset form too') && ${card('review-1')}.querySelector('.slips').innerText.includes('lead: read')`);
  await lead.until('the box to clear', `${card('review-1')}.querySelector('textarea').value === ''`);
  if (SHOTS) await lead.shot(join(SHOTS, 'board.png'));
});

test('dragging a card asks for a pause; the card moves only when the agent has paused', async () => {
  const [from, to] = await lead.run(`(() => { const n = ${card('review-1')}.querySelector('.head').getBoundingClientRect(), c = document.querySelector('.col[data-id=paused]').getBoundingClientRect(); return [[n.x + 60, n.y + 20], [c.x + c.width / 2, c.y + 200]]; })()`);
  // Every move of the card, and what the log said at that moment
  await lead.run(`window.moves = []; new MutationObserver((all) => { for (const m of all) for (const n of m.addedNodes) if (n.classList?.contains('card') && n.querySelector('.name').firstChild.data === 'review-1') moves.push(n.closest('.col').dataset.id + ':' + n.querySelector('.sign').textContent); }).observe(document.getElementById('board'), { childList: true, subtree: true })`);
  await lead.drag(from, to);
  await inBoth('review-1', 'paused');
  assert.deepEqual(await lead.run('moves'), ['paused:Paused']);
});

test('the menu does the same with the keyboard', async () => {
  await press(lead, 'review-1', 'What review-1 can do');
  assert.deepEqual(await lead.run("[...document.querySelectorAll('#menu button')].map((b) => b.textContent)"), ['New task', 'Change role', 'Resume', 'Stop']);
  await lead.key('ArrowDown');
  await lead.key('ArrowDown');
  await lead.key('Enter');
  await inBoth('review-1', 'working');
});

test('a drop nobody can cause is explained and sends nothing', async () => {
  const [from, to] = await lead.run(`(() => { const n = ${card('review-1')}.querySelector('.head').getBoundingClientRect(), c = document.querySelector('.col[data-id=asking]').getBoundingClientRect(); return [[n.x + 60, n.y + 20], [c.x + c.width / 2, c.y + 200]]; })()`);
  await lead.drag(from, to);
  await lead.until('the reason', "document.getElementById('toast').textContent.includes('Only the agent can ask')");
  assert.equal(await lead.run(column('review-1')), 'working');
});

test('two people answer at once: one wins, and typing elsewhere is not disturbed', async () => {
  await tell(partner, 'review-1', 'ask permission');
  await inBoth('review-1', 'asking');
  assert.match(await lead.run('document.title'), /^\(1\)/);
  await lead.run(`${card('docs-1')}.querySelector('textarea').focus()`);
  await lead.type('half a sen');
  if (SHOTS) { await lead.shot(join(SHOTS, 'asking.png')); await viewer.shot(join(SHOTS, 'phone.png')); }
  const allow = `[...${card('review-1')}.querySelectorAll('.choices button')][0].click()`;
  await Promise.all([lead.run(allow), partner.run(allow)]);
  await inBoth('review-1', 'working');
  await lead.type('tence');
  assert.equal(await lead.run('document.activeElement.value'), 'half a sentence');
  await lead.run("document.activeElement.value = ''");
  await press(lead, 'review-1', 'review-1');
  await button(lead, 'tab-commands');
  await lead.until('one answer applied, one refused', "/answered/.test(document.getElementById('panel-list').innerText) && /someone answered first/.test(document.getElementById('panel-list').innerText)");
  await button(lead, 'tab-log');
  if (SHOTS) { await new Promise((r) => setTimeout(r, 600)); await lead.shot(join(SHOTS, 'panel.png')); }
  await button(lead, 'panel-close');
});

test('a question can be answered in your own words', async () => {
  await tell(lead, 'build-1', 'ask a question');
  await inBoth('build-1', 'asking');
  await tell(partner, 'build-1', 'Postgres, version 16');
  await inBoth('build-1', 'working');
});

test('several agents at once', async () => {
  await lead.run(`for (const n of [${card('review-1')}, ${card('build-1')}]) n.querySelector('input').click()`);
  await lead.until('the bar', "document.getElementById('picked-count').textContent === '2 selected'");
  if (SHOTS) await lead.shot(join(SHOTS, 'picked.png'));
  await lead.run("[...document.querySelectorAll('#picked-actions button')].find((b) => b.textContent === 'Pause').click()");
  await Promise.all([inBoth('review-1', 'paused'), inBoth('build-1', 'paused')]);
  await button(lead, 'picked-none');
});

test('a new role and a new task, confirmed in a tab that is already in the background', async () => {
  await partner.call('Page.bringToFront');
  const dialog = async (label, field, text) => {
    await press(lead, 'docs-1', 'What docs-1 can do');
    await lead.run(`[...document.querySelectorAll('#menu button')].find((b) => b.textContent === '${label}').click()`);
    await lead.run(`document.querySelector('#dialog [name=${field}]').focus()`);
    await lead.type(text);
    await button(lead, 'dialog-yes');
  };
  await dialog('Change role', 'role', 'editor');
  await partner.until('the new role', `${card('docs-1')}.querySelector('small').textContent === 'editor'`);
  await isIn(partner, 'docs-1', 'ready'); // taking note of a role is not work
  await dialog('New task', 'task', 'Write the notes.');
  await isIn(partner, 'docs-1', 'working');
  await lead.call('Page.bringToFront');
});

test('a viewer sees everything and has no controls', async () => {
  await isIn(viewer, 'review-1', 'paused');
  assert.equal(await viewer.run("document.querySelectorAll('.card textarea, .card .more, .choices button').length && [...document.querySelectorAll('.card .say, .card .more')].some((n) => n.offsetParent)"), false);
  assert.equal(await viewer.run("document.getElementById('new-session').hidden"), true);
  assert.ok(await viewer.run('document.documentElement.scrollWidth <= innerWidth'), 'the page scrolls sideways on a phone');
});

test('text from an agent is never run as HTML', async () => {
  await press(lead, 'review-1', 'review-1');
  await lead.until('the message as text', "document.getElementById('panel-list').innerText.includes('<img src=x')");
  assert.equal(await lead.run("window.hacked ?? document.querySelectorAll('#board img, #panel img').length"), 0);
  await button(lead, 'panel-close');
});

test('when the server crashes the board says so, then catches up by itself', async () => {
  killServer();
  await lead.until('the warning', "document.getElementById('line').textContent.startsWith('Connection lost')");
  await startServer();
  await Promise.all([lead, partner].map((t) => t.until('the connection', "document.getElementById('line').textContent === ''")));
  await press(lead, 'build-1', 'What build-1 can do');
  await lead.run("[...document.querySelectorAll('#menu button')].find((b) => b.textContent === 'Resume').click()");
  await inBoth('build-1', 'working');
});

test('the desert shows the same agents, and its card steers them', async () => {
  await lead.run("localStorage.clear()");
  await button(lead, 'view-desert');
  const tag = (name) => `[...document.querySelectorAll('.tag')].find((t) => !t.hidden && t.querySelector('b').textContent === '${name}')`;
  const says = (tab, name, text) => tab.until(`${name}: ${text}`, `${tag(name)}?.innerText.includes('${text}')`);
  await Promise.all([says(lead, 'review-1', 'Paused'), says(lead, 'build-1', 'Working'), says(lead, 'docs-1', 'Working')]);
  assert.equal(await lead.run("document.querySelectorAll('.tag').length"), 3);
  // A question comes up on the label, and the card answers it
  await tell(partner, 'docs-1', 'ask a question');
  await says(lead, 'docs-1', 'Which database should the tests use?');
  if (SHOTS) { await new Promise((r) => setTimeout(r, 4_000)); await lead.shot(join(SHOTS, 'desert.png')); }
  await lead.run(`${tag('docs-1')}.click()`);
  await lead.until('the card', "document.querySelector('#chosen .choices button')?.textContent === 'Postgres'");
  assert.equal(await lead.run("document.activeElement.className"), 'name', 'the focus goes to the card');
  if (SHOTS) { await new Promise((r) => setTimeout(r, 3_000)); await lead.shot(join(SHOTS, 'desert-card.png')); }
  await lead.run("document.querySelector('#chosen .choices button').click()");
  await Promise.all([isIn(partner, 'docs-1', 'working'), says(lead, 'docs-1', 'Working')]);
  // Typing in the card is not disturbed while agents go on working
  await lead.run("document.querySelector('#chosen textarea').focus()");
  await lead.type('half a sen');
  await new Promise((r) => setTimeout(r, 1_500));
  await lead.type('tence');
  assert.equal(await lead.run('document.activeElement.value'), 'half a sentence');
  await lead.run("document.activeElement.value = ''");
  await lead.key('Escape');
  await lead.until('the card to close', "document.getElementById('chosen').hidden && document.activeElement.classList.contains('tag')");
  // A viewer sees it too, without controls, on a phone
  await viewer.call('Page.bringToFront'); // hidden tabs are not drawn
  await button(viewer, 'view-desert');
  await says(viewer, 'review-1', 'Paused');
  await viewer.run(`${tag('review-1')}.click()`);
  assert.equal(await viewer.run("[...document.querySelectorAll('#chosen .say, #chosen .more, #chosen .choices button')].some((n) => n.offsetParent)"), false);
  assert.ok(await viewer.run('document.documentElement.scrollWidth <= innerWidth'));
  if (SHOTS) { await new Promise((r) => setTimeout(r, 2_500)); await viewer.shot(join(SHOTS, 'desert-phone.png')); }
  await button(viewer, 'chosen-close');
  await button(viewer, 'view-cards');
  await lead.call('Page.bringToFront');
  await button(lead, 'view-cards');
  await isIn(lead, 'docs-1', 'working');
});

test('stopping asks first', async () => {
  const stop = async () => { await press(lead, 'review-1', 'What review-1 can do'); await lead.run("document.querySelector('#menu .stop').click()"); await lead.until('the question', "document.getElementById('dialog').open"); };
  await stop();
  if (SHOTS) await lead.shot(join(SHOTS, 'stop.png'));
  await lead.key('Enter'); // the safe button has the focus
  await lead.until('it to close', "!document.getElementById('dialog').open");
  assert.equal(await lead.run(column('review-1')), 'paused');
  await stop();
  // Cancelled and asked again in the same moment: the second answer must count
  await press(lead, 'review-1', 'What review-1 can do');
  await lead.run("document.getElementById('dialog-no').click(); document.querySelector('#menu .stop').click()");
  await new Promise((r) => setTimeout(r, 200)); // the browser reports the first closing late
  await button(lead, 'dialog-yes');
  await inBoth('review-1', 'ended');
  await isIn(partner, 'build-1', 'working');
});

test('nothing broke along the way', () => {
  for (const tab of [lead, partner, viewer]) assert.deepEqual(tab.errors, []);
});
