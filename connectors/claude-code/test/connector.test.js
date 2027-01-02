// The rules for commands and events, against a stand-in for the server that can misbehave.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { EventEmitter, once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Connector } from '../connector.js';
import { Journal, startedAt } from '../journal.js';
import { fakeClaude } from './fake-claude.js';

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const folder = () => mkdtempSync(join(tmpdir(), 'ayno-test-'));

class FakeLink extends EventEmitter {
  up = true;
  events = [];
  reports = [];
  claim = async () => ({ ok: {} });
  answer = (events) => ({ ok: { accepted: events.map((e) => e.id), rejected: [] } });

  async ask(name, { events }) {
    if (!this.up) return { error: 'unavailable' };
    const reply = this.answer(events);
    if (reply.ok) this.events.push(...events.filter((e) => reply.ok.accepted.includes(e.id)));
    return reply;
  }

  async sure(name, { command, state, reason }) {
    this.reports.push([command, state, reason].filter(Boolean).join(':'));
    return state === 'received' ? this.claim(command) : { ok: {} };
  }

  close() { this.up = false; }
}

function setup(dir = folder()) {
  const link = new FakeLink(), journal = new Journal(dir), { query, runs } = fakeClaude();
  const connector = new Connector({ journal, link });
  const add = () => connector.add({ name: 'review-1', task: 'do it', query });
  const send = (agent, command, type, data = {}) => link.emit('delivery', { command, agent: agent.id, type, data, state: 'sent' });
  return { dir, link, journal, runs, connector, add, send };
}

// What a crash leaves behind: a journal nobody closed
function crash({ dir, link, journal }) {
  link.up = false;
  const copy = folder();
  writeFileSync(join(copy, 'journal'), readFileSync(join(dir, 'journal')));
  journal.close();
  return copy;
}

test('a command runs only after the server confirms, and a repeated delivery changes nothing', async () => {
  const { link, runs, add, send } = setup();
  const agent = add();
  let confirm;
  link.claim = () => new Promise((r) => (confirm = r));
  send(agent, 'c', 'instruct', { text: 'x' });
  send(agent, 'c', 'instruct', { text: 'x' });
  await tick();
  assert.equal(runs[0].got.length, 1);
  confirm({ ok: {} });
  await tick();
  assert.equal(runs[0].got.length, 2);
  runs[0].read(1);
  await tick();
  assert.deepEqual(link.reports, ['c:received', 'c:applied']);
});

test('an expired command never runs', async () => {
  const { link, runs, add, send } = setup();
  link.claim = async () => ({ error: 'expired' });
  send(add(), 'c', 'instruct', { text: 'x' });
  await tick();
  assert.equal(runs[0].got.length, 1);
  assert.deepEqual(link.reports, ['c:received']);
});

test('commands keep their order, but stop goes first', async () => {
  const { link, runs, add, send } = setup();
  const agent = add();
  const slow = [];
  link.claim = (id) => id === 's' ? Promise.resolve({ ok: {} }) : new Promise((r) => slow.push(() => r({ ok: {} })));
  send(agent, 'a', 'instruct', { text: 'first' });
  send(agent, 'b', 'instruct', { text: 'second' });
  await tick();
  assert.equal(slow.length, 1); // b waits for a
  slow[0]();
  await tick();
  send(agent, 's', 'stop');
  await tick();
  slow[1]();
  await tick();
  assert.deepEqual(runs[0].got.map((m) => m.message.content), ['do it', 'first']);
  assert.deepEqual(link.reports.slice(-3).sort(), ['a:unknown:agent_ended', 'b:refused:agent_ended', 's:applied']);
});

test('commands that arrive after a stop wait for it, even if confirmed sooner', async () => {
  const { link, runs, add, send } = setup();
  const agent = add();
  let confirmStop;
  link.claim = (id) => id === 's' ? new Promise((r) => (confirmStop = r)) : Promise.resolve({ ok: {} });
  send(agent, 's', 'stop');
  send(agent, 'a', 'instruct', { text: 'too late' });
  await tick();
  assert.equal(runs[0].got.length, 1);
  confirmStop({ ok: {} });
  await tick();
  assert.equal(runs[0].got.length, 1);
  assert.ok(link.reports.includes('a:refused:agent_ended'));
});

test('an expired stop lets the other commands through', async () => {
  const { link, runs, add, send } = setup();
  const agent = add();
  link.claim = async (id) => id === 's' ? { error: 'expired' } : { ok: {} };
  send(agent, 's', 'stop');
  send(agent, 'a', 'instruct', { text: 'go on' });
  await tick();
  assert.equal(runs[0].got[1].message.content, 'go on');
});

test('after a crash: unsent events are sent, started commands are unknown, nothing runs again', async () => {
  const first = setup();
  const agent = first.add();
  await tick();
  first.send(agent, 'given', 'instruct', { text: 'x' });
  await tick();
  first.link.claim = () => new Promise(() => {});
  first.send(agent, 'taken', 'instruct', { text: 'y' });
  first.link.up = false;
  first.runs[0].emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'not sent yet' }] } });
  await tick();

  const second = setup(crash(first));
  second.link.emit('up', [{ command: 'given', agent: agent.id, type: 'instruct', data: { text: 'x' }, state: 'received' }]);
  await tick();
  assert.deepEqual(second.link.events.map((e) => e.data.text ?? e.data), ['not sent yet', { status: 'failed', ended: true }]);
  assert.deepEqual(second.link.reports, ['given:unknown:the connector restarted', 'taken:refused:agent_ended']);
  assert.equal(second.runs.length, 0);
  assert.deepEqual([...setup(crash(second)).journal.commands.keys()], []); // told, so forgotten
});

test('a restart ends an agent the crash left running', async () => {
  const child = spawn('sleep', ['60'], { detached: true });
  const first = setup();
  first.journal.agent({ agent: 'old', pid: child.pid, started: startedAt(child.pid) });
  const bystander = spawn('sleep', ['60'], { detached: true });
  first.journal.agent({ agent: 'reused', pid: bystander.pid, started: 'another time' });
  const gone = once(child, 'exit');
  setup(crash(first));
  assert.equal((await gone)[1], 'SIGKILL');
  await tick(100);
  assert.equal(bystander.exitCode ?? bystander.signalCode, null);
  bystander.kill();
});

test('a line cut off by a crash does not spoil the journal', () => {
  const { dir, journal } = setup();
  journal.event({ id: 'e1' });
  journal.close();
  appendFileSync(join(dir, 'journal'), '{"kind":"event","eve');
  assert.deepEqual([...new Journal(dir).events.keys()], ['e1']);
});

test('two connectors cannot share a journal', () => {
  const { dir } = setup();
  assert.throws(() => new Journal(dir), /already running/);
});

test('events keep their order when there are too many for the server', async () => {
  const { link, runs, add } = setup();
  add();
  let calls = 0;
  link.answer = (events) => ++calls === 2
    ? { ok: { accepted: [], rejected: events.map((e) => ({ id: e.id, error: 'slow_down' })), retry_after_ms: 20 } }
    : { ok: { accepted: events.map((e) => e.id), rejected: [] } };
  for (let n = 0; n < 120; n++) runs[0].emit({ type: 'assistant', message: { content: [{ type: 'text', text: `${n}` }] } });
  await tick(500);
  assert.ok(link.events.length < 120, 'faster than the server allows');
  await tick(2_500);
  assert.deepEqual(link.events.filter((e) => e.type === 'message').map((e) => +e.data.text), [...Array(120).keys()]);
});

test('an agent added the moment the link comes up is announced, even with nothing to do', async () => {
  const { link, connector } = setup();
  link.emit('up', []);
  connector.add({ name: 'docs-1', query: fakeClaude().query });
  await tick(50);
  assert.deepEqual(link.events.map((e) => e.type), ['registered']);
});

test('an event never overtakes an earlier one of the same agent', async (t) => {
  const { link, runs, journal, add } = setup();
  add();
  link.up = false;
  for (let n = 0; n < 150; n++) runs[0].emit({ type: 'assistant', message: { content: [{ type: 'text', text: `${n}` }] } });
  await tick(100);
  let now = performance.now();
  t.mock.method(performance, 'now', () => (now += 20)); // room for one more appears in the middle of a batch
  link.up = true;
  link.emit('up', []);
  while (journal.events.size) await tick();
  assert.deepEqual(link.events.filter((e) => e.type === 'message').map((e) => +e.data.text), [...Array(150).keys()]);
});

test('only steps are left out when the server is away for long, and the next step says how many', async () => {
  const { link, runs, journal, add } = setup();
  add();
  link.up = false;
  const step = () => runs[0].emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });
  for (let n = 0; n < 2_100; n++) step();
  runs[0].emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'kept' }] } });
  await tick(300);
  assert.ok([...journal.events.values()].some((e) => e.data.text === 'kept'));
  const steps = [...journal.events.values()].filter((e) => e.type === 'step').length;
  journal.confirmed([...journal.events.keys()]);
  step();
  await tick();
  const { data } = [...journal.events.values()].at(-1);
  assert.ok(data.skipped > 0);
  assert.equal(data.skipped + steps, 2_100);
});

test('an agent the server refuses is ended', async () => {
  const { link, runs, connector, add } = setup();
  const problems = [];
  connector.on('problem', (p) => problems.push(p.code));
  link.answer = (events) => ({ ok: { accepted: [], rejected: events.map((e) => ({ id: e.id, error: 'too_many_agents', message: 'full' })) } });
  const agent = add();
  await tick();
  assert.ok(agent.ended && runs[0].closed);
  assert.deepEqual(problems, ['too_many_agents']);
});
