// node --test test/board/state.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Session, actionsFor, answerFor, columnOf, drop, stateText } from '../../priv/static/board/state.js';

const CAN = ['instruct', 'assign_task', 'set_role', 'answer', 'pause', 'resume', 'stop'];
const at = '2027-01-04T10:00:00Z', connector = { kind: 'connector', id: 'k', name: 'laptop' }, lead = { kind: 'person', id: 'lead' };

function setup() {
  const session = new Session();
  const add = (agent, type, data = {}, by = connector) => session.entry({ seq: session.head + 1, id: `${session.head}`, at, agent, type, data, by });
  add('m', 'registered', { name: 'review-1', role: 'tester', can: CAN });
  add('m', 'status', { status: 'working' });
  const command = (type, data = {}, agents = ['m'], id = 'c') => add(null, 'command', { command: id, type, data, agents, state: 'sent' }, lead);
  const report = (state, id = 'c', agent = 'm') => add(agent, 'command', { command: id, state });
  return { session, add, command, report, reviewer: session.agents.get('m') };
}

test('a command never changes a status by itself', () => {
  const { session, add, command, report, reviewer } = setup();
  command('pause');
  report('received');
  report('applied');
  assert.equal(columnOf(reviewer), 'working');
  add('m', 'status', { status: 'paused' });
  assert.equal(columnOf(reviewer), 'paused');
  assert.equal(session.commandsFor('m')[0].by.id, 'lead');
});

test('entries apply once and in order; a gap is noticed', () => {
  const { session, reviewer } = setup();
  const entry = { seq: 2, agent: 'm', type: 'status', data: { status: 'done' }, by: connector, at };
  assert.equal(session.entry(entry), true);
  assert.equal(reviewer.status, 'working');
  assert.equal(session.entry({ ...entry, seq: 9 }), false);
  assert.equal(session.head, 2);
});

test('joining with history gives the same picture as watching live', () => {
  const live = setup(), entries = [];
  const joined = new Session();
  const original = live.session.entry.bind(live.session);
  live.session.entry = (e) => { entries.push(e); return original(e); };
  live.add('m', 'needs_input', { request_id: 'q', kind: 'question', prompt: 'Red?', choices: ['Yes'] });
  live.add('m', 'status', { status: 'waiting' });
  live.command('answer', { request_id: 'q', choice: 'Yes' });
  const first = [
    { seq: 1, id: '0', agent: 'm', type: 'registered', data: { name: 'review-1', role: 'tester', can: CAN }, by: connector, at },
    { seq: 2, id: '1', agent: 'm', type: 'status', data: { status: 'working' }, by: connector, at },
  ];
  const { log, last, question, ...fields } = live.reviewer;
  const reply = (part, head) => ({ entries: part, head, people: [], you: { id: 'partner', role: 'viewer' }, agents: [fields] });
  joined.page(reply(first, 5));
  joined.page(reply(entries, 5));
  assert.deepEqual(joined.agents, live.session.agents);
  assert.equal(joined.canCommand, false);
});

test('a question stays open until an answer is applied', () => {
  const { session, add, command, report, reviewer } = setup();
  add('m', 'needs_input', { request_id: 'q', kind: 'permission', prompt: 'rm x' });
  add('m', 'status', { status: 'waiting' });
  command('answer', { request_id: 'q', choice: 'allow' });
  assert.ok(answerFor(session, reviewer));
  report('refused');
  assert.equal(answerFor(session, reviewer), null);
  assert.ok(reviewer.question);
  command('answer', { request_id: 'q', choice: 'deny' }, ['m'], 'd');
  report('applied', 'd');
  assert.equal(reviewer.question, null);
});

test('one command for two agents has a state for each', () => {
  const { session, add, command, report } = setup();
  add('o', 'registered', { name: 'build-1', can: CAN });
  command('pause', {}, ['m', 'o']);
  report('applied');
  report('refused', 'c', 'o');
  assert.deepEqual(['m', 'o'].map((a) => session.commandsFor(a)[0].states.get(a).state), ['applied', 'refused']);
});

test('dropping a card only asks for what a person can cause', () => {
  const agent = (status, more) => ({ name: 'review-1', status, can: CAN, ...more });
  assert.deepEqual(drop(agent('working'), 'paused'), { type: 'pause' });
  assert.deepEqual(drop(agent('paused'), 'working'), { type: 'resume' });
  assert.deepEqual(drop(agent('done'), 'working'), { type: 'assign_task' });
  assert.deepEqual(drop(agent('waiting'), 'ended'), { type: 'stop' });
  assert.deepEqual(drop(agent('working'), 'working'), {});
  for (const [status, column] of [['working', 'ready'], ['working', 'asking'], ['waiting', 'working']]) assert.ok(drop(agent(status), column).why);
  assert.ok(drop(agent('stopped', { ended: true }), 'working').why);
  assert.ok(drop(agent('working', { can: ['instruct'] }), 'paused').why);
  assert.deepEqual(actionsFor(agent('paused', { can: ['resume', 'stop'] })), ['resume', 'stop']);
  assert.deepEqual(actionsFor(agent('stopped', { ended: true })), []);
});

test('the words never claim more than was confirmed', () => {
  assert.equal(stateText('stop', { state: 'sent' }), 'waiting for the agent');
  assert.equal(stateText('stop', { state: 'received' }), 'delivered, not confirmed yet');
  assert.equal(stateText('stop', { state: 'applied' }), 'stopped');
  assert.match(stateText('stop', { state: 'unknown' }), /may or may not/);
});

test('fields an agent makes up do not reach the board', () => {
  const { session, add } = setup();
  add('x', 'registered', { name: 'X', log: 'broken', id: 'm', ended: true });
  const x = session.agents.get('x');
  assert.ok(Array.isArray(x.log) && x.id === 'x' && !x.ended);
});
