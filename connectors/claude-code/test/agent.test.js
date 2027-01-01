// Uses a fake Claude Code, so it is free and needs no login. `npm run prove` uses the real one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent } from '../agent.js';
import { fakeClaude } from './fake-claude.js';

const tick = () => new Promise((r) => setTimeout(r, 5));

function setup(config) {
  const { query, runs } = fakeClaude();
  const agent = new Agent({ name: 'review-1', role: 'tester', task: 'do it', query, ...config });
  const events = [], states = [];
  agent.on('event', (e) => events.push(e));
  agent.on('command', (c) => states.push(`${c.id}:${c.state}`));
  agent.start();
  return { agent, runs, events, states };
}

test('an instruction is applied only once Claude Code has read it', async () => {
  const { agent, runs, states } = setup();
  await agent.command({ id: 'c1', type: 'instruct', data: { text: 'use blue' } });
  await tick();
  assert.deepEqual(states, ['c1:received']);
  assert.equal(runs[0].got[1].message.content, 'use blue');
  runs[0].read(1);
  await tick();
  assert.deepEqual(states, ['c1:received', 'c1:applied']);
});

test('a repeated command id runs once', async () => {
  const { agent, runs } = setup();
  await Promise.all([1, 2, 3].map(() => agent.command({ id: 'c1', type: 'instruct', data: { text: 'x' } })));
  await tick();
  assert.equal(runs[0].got.length, 2); // the task and one instruction
});

test('pause takes effect at the next tool call and resume releases it', async () => {
  const { agent, runs, states } = setup();
  await agent.command({ id: 'p', type: 'pause' });
  assert.deepEqual(states, ['p:received']);
  let ran = false;
  const call = runs[0].tool().then((r) => { ran = true; return r; });
  await tick();
  assert.equal(agent.status, 'paused');
  assert.equal(ran, false);
  await agent.command({ id: 'r', type: 'resume' });
  assert.deepEqual(await call, {}); // never grants permission
  assert.equal(agent.status, 'working');
  assert.deepEqual(states, ['p:received', 'p:applied', 'r:received', 'r:applied']);
});

test('pause waits for a parallel tool call that is still running', async () => {
  const { agent, runs, states } = setup();
  await runs[0].tool('slow');
  await agent.command({ id: 'p', type: 'pause' });
  runs[0].tool('next');
  await tick();
  assert.ok(!states.includes('p:applied'));
  runs[0].toolResult('slow');
  await tick();
  assert.ok(states.includes('p:applied'));
});

test('an idle agent can be paused; work sent meanwhile waits and resumes as working', async () => {
  const { agent, runs } = setup();
  runs[0].result();
  await tick();
  assert.equal((await agent.command({ id: 'p', type: 'pause' })).state, 'applied');
  await agent.command({ id: 'c', type: 'instruct', data: { text: 'x' } });
  await tick();
  runs[0].read(1);
  await tick();
  assert.equal(agent.status, 'paused');
  await agent.command({ id: 'r', type: 'resume' });
  assert.equal(agent.status, 'working');
});

test('resuming before the pause took effect refuses the pause', async () => {
  const { agent, states } = setup();
  await agent.command({ id: 'p', type: 'pause' });
  await agent.command({ id: 'r', type: 'resume' });
  assert.ok(states.includes('p:refused') && !states.includes('p:applied'));
});

test('stop ends the run, marks unread instructions unknown and refuses later commands', async () => {
  const { agent, runs, states } = setup();
  await agent.command({ id: 'c1', type: 'instruct', data: { text: 'x' } });
  await agent.command({ id: 's', type: 'stop' });
  await agent.command({ id: 'c2', type: 'instruct', data: { text: 'y' } });
  assert.ok(runs[0].closed);
  assert.equal(agent.status, 'stopped');
  assert.deepEqual(states, ['c1:received', 's:received', 'c1:unknown', 's:applied', 'c2:received', 'c2:refused']);
});

test('stop works while paused', async () => {
  const { agent, runs } = setup();
  await agent.command({ id: 'p', type: 'pause' });
  runs[0].tool();
  await tick();
  assert.equal((await agent.command({ id: 's', type: 'stop' })).state, 'applied');
});

test('a role change is applied once read, and does not wake an idle agent', async () => {
  const { agent, runs, states, events } = setup();
  await agent.command({ id: 'r1', type: 'set_role', data: { role: 'reviewer', instructions: 'Only read.' } });
  await tick();
  assert.equal(agent.role, 'tester');
  assert.match(runs[0].got[1].message.content, /reviewer\nOnly read\./);
  runs[0].read(1);
  await tick();
  assert.equal(agent.role, 'reviewer');
  assert.equal(states.at(-1), 'r1:applied');

  runs[0].result();
  await tick();
  await agent.command({ id: 'r2', type: 'set_role', data: { role: 'writer' } });
  await tick();
  assert.equal(runs[0].got[2].shouldQuery, false);
  const before = events.length;
  runs[0].read(2);
  runs[0].result();
  await tick();
  assert.deepEqual(events.slice(before).map((e) => e.type), ['changed']);
  assert.deepEqual(events.at(-1).data, { role: 'writer', instructions: 'None' });
  assert.equal(agent.status, 'done');
});

test('an unexpected exit is reported as failed', async () => {
  const { agent, runs, events } = setup();
  runs[0].crash();
  await tick();
  assert.equal(events.at(-2).type, 'failed');
  assert.deepEqual(events.at(-1).data, { status: 'failed', ended: true });
});

test('one agent failing does not affect another', async () => {
  const a = setup(), b = setup();
  a.runs[0].crash();
  await tick();
  assert.equal(a.agent.status, 'failed');
  assert.equal(b.agent.status, 'working');
});

test('steps say what happened, never the input', async () => {
  const { runs, events } = setup();
  const use = (name, input) => runs[0].emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
  use('Bash', { command: 'echo hunter2' });
  use('Bash', { command: 'echo hunter2', description: 'Say hello' });
  use('Write', { file_path: '/home/me/notes.md', content: 'hunter2' });
  runs[0].result();
  await tick();
  assert.doesNotMatch(JSON.stringify(events), /hunter2|home/);
  assert.deepEqual(events.filter((e) => e.type === 'step').map((e) => e.data.summary), ['Used Bash', 'Say hello', 'Write notes.md']);
  assert.deepEqual(events.map((e) => e.type), ['registered', 'status', 'step', 'step', 'step', 'finished', 'status']);
  assert.equal(events.at(-1).data.status, 'done');
});

test('a permission request waits for a person and covers one call', async () => {
  const { agent, runs, events, states } = setup();
  await runs[0].tool();
  const call = runs[0].ask('Bash', { command: 'rm build.log', run_in_background: true });
  await tick();
  assert.equal(agent.status, 'waiting');
  const { request_id, prompt, kind } = events.find((e) => e.type === 'needs_input').data;
  assert.equal(kind, 'permission');
  assert.match(prompt, /rm build\.log[\s\S]*run_in_background: true/);
  const answer = (id, choice) => agent.command({ id, type: 'answer', data: { request_id, choice } });
  assert.equal((await answer('bad', 'always')).reason, 'invalid');
  await answer('yes', 'allow');
  assert.deepEqual(await call, { behavior: 'allow', updatedInput: { command: 'rm build.log', run_in_background: true } });
  assert.equal(agent.status, 'working');
  assert.ok(states.includes('yes:applied'));
  assert.equal((await answer('late', 'deny')).state, 'refused');
});

test('refusing a permission passes the reason on', async () => {
  const { agent, runs, events } = setup();
  const call = runs[0].ask('Bash', { command: 'x' });
  await tick();
  const { request_id } = events.find((e) => e.type === 'needs_input').data;
  await agent.command({ id: 'no', type: 'answer', data: { request_id, choice: 'deny', text: 'Use the staging one.' } });
  assert.deepEqual(await call, { behavior: 'deny', message: 'Use the staging one.' });
});

test('a request too long to show in full can only be refused', async () => {
  const { agent, runs, events } = setup();
  runs[0].ask('Write', { file_path: 'a', content: 'word '.repeat(9000) });
  await tick();
  const { request_id, truncated } = events.find((e) => e.type === 'needs_input').data;
  assert.equal(truncated, true);
  assert.equal((await agent.command({ id: 'a', type: 'answer', data: { request_id, choice: 'allow' } })).reason, 'too_large');
  assert.equal((await agent.command({ id: 'b', type: 'answer', data: { request_id, choice: 'deny' } })).state, 'received');
});

test('questions are asked one by one and answered together', async () => {
  const { agent, runs, events } = setup();
  const options = ['Red', 'Blue'].map((label) => ({ label, description: `${label} it is` }));
  const input = { questions: [{ question: 'Colour?', options }, { question: 'Why?', options }] };
  const call = runs[0].ask('AskUserQuestion', input);
  const reply = async (id, data) => {
    await tick();
    const { request_id } = events.filter((e) => e.type === 'needs_input').at(-1).data;
    await agent.command({ id, type: 'answer', data: { request_id, ...data } });
  };
  await reply('1', { choice: 'Blue' });
  await reply('2', { text: 'Calm' });
  assert.deepEqual((await call).updatedInput, { ...input, answers: { 'Colour?': 'Blue', 'Why?': 'Calm' } });
});

test('an agent waiting for a person can be paused; the answer counts once it resumes', async () => {
  const { agent, runs, events, states } = setup();
  await runs[0].tool();
  let released = false;
  const call = runs[0].ask('Bash', { command: 'x' }).then(() => { released = true; });
  await tick();
  await agent.command({ id: 'p', type: 'pause' });
  assert.equal(agent.status, 'paused');
  const { request_id } = events.find((e) => e.type === 'needs_input').data;
  await agent.command({ id: 'a', type: 'answer', data: { request_id, choice: 'allow' } });
  await tick();
  assert.ok(!released && !states.includes('a:applied'));
  assert.equal((await agent.command({ id: 'b', type: 'answer', data: { request_id, choice: 'deny' } })).reason, 'already_answered');
  await agent.command({ id: 'r', type: 'resume' });
  await call;
  assert.ok(states.includes('a:applied'));
});

test('a withdrawn question is closed, and so are open ones when the agent stops', async () => {
  const { agent, runs, events } = setup();
  const cancel = new AbortController();
  const call = runs[0].ask('Bash', { command: 'x' }, 'a', cancel.signal);
  await tick();
  cancel.abort();
  assert.equal((await call).behavior, 'deny');
  assert.equal(events.find((e) => e.type === 'input_closed').data.reason, 'withdrawn');
  assert.equal(agent.status, 'working');
  runs[0].ask('Bash', { command: 'y' }, 'b');
  await tick();
  await agent.command({ id: 's', type: 'stop' });
  await tick();
  assert.deepEqual(events.slice(-2).map((e) => e.data.reason ?? e.data.status), ['agent_ended', 'stopped']);
});

test('a new task wakes a finished agent', async () => {
  const { agent, runs, events } = setup();
  runs[0].result();
  await tick();
  await agent.command({ id: 't', type: 'assign_task', data: { task: 'write docs' } });
  await tick();
  runs[0].read(1);
  await tick();
  assert.equal(agent.status, 'working');
  assert.deepEqual(events.find((e) => e.type === 'changed').data, { task: 'write docs' });
});

test('an agent without a task starts idle', () => {
  assert.equal(setup({ task: '' }).agent.status, 'idle');
});

test('unknown and empty commands are refused', async () => {
  const { agent } = setup();
  assert.equal((await agent.command({ id: '1', type: 'shell', data: { text: 'ls' } })).state, 'refused');
  assert.equal((await agent.command({ id: '2', type: 'constructor' })).state, 'refused');
  assert.equal((await agent.command({ id: '3', type: 'instruct', data: { text: ' ' } })).state, 'refused');
});
