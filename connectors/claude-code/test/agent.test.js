// Uses a fake Claude Code, so it is free and needs no login. `npm run prove` uses the real one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent } from '../agent.js';

const tick = () => new Promise((r) => setTimeout(r, 5));

function setup() {
  const runs = [];
  const query = ({ prompt, options }) => {
    const out = [], got = [];
    let wake = () => {}, closed = false;
    const run = {
      options, got,
      emit: (m) => { out.push({ session_id: 's1', parent_tool_use_id: null, ...m }); wake(); },
      read: (i) => run.emit({ type: 'user', isReplay: true, uuid: got[i].uuid }),
      tool: (id = 't') => options.hooks.PreToolUse.at(-1).hooks[0]({ tool_name: 'Bash' }, id, {}),
      toolResult: (id = 't') => run.emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } }),
      result: (subtype = 'success') => run.emit({ type: 'result', subtype }),
      crash: () => { closed = true; wake(); },
    };
    (async () => { for await (const m of prompt) got.push(m); })();
    const stream = (async function* () {
      for (;;) {
        while (out.length) yield out.shift();
        if (closed) return;
        await new Promise((r) => (wake = r));
      }
    })();
    stream.close = () => { closed = true; run.closed = true; wake(); };
    runs.push(run);
    return stream;
  };
  const agent = new Agent({ name: 'Mona', role: 'tester', query });
  const events = [], states = [];
  agent.on('event', (e) => events.push(e));
  agent.on('command', (c) => states.push(`${c.id}:${c.state}`));
  agent.start('do it');
  return { agent, runs, events, states };
}

test('an instruction is applied only once Claude Code has read it', async () => {
  const { agent, runs, states } = setup();
  await agent.command({ id: 'c1', type: 'instruct', text: 'use blue' });
  await tick();
  assert.deepEqual(states, ['c1:received']);
  assert.equal(runs[0].got[1].message.content, 'use blue');
  runs[0].read(1);
  await tick();
  assert.deepEqual(states, ['c1:received', 'c1:applied']);
});

test('a repeated command id runs once', async () => {
  const { agent, runs } = setup();
  await Promise.all([1, 2, 3].map(() => agent.command({ id: 'c1', type: 'instruct', text: 'x' })));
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
  await agent.command({ id: 'c', type: 'instruct', text: 'x' });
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
  await agent.command({ id: 'c1', type: 'instruct', text: 'x' });
  await agent.command({ id: 's', type: 'stop' });
  await agent.command({ id: 'c2', type: 'instruct', text: 'y' });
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
  await agent.command({ id: 'r1', type: 'set_role', role: 'reviewer' });
  await tick();
  assert.equal(agent.role, 'tester');
  assert.match(runs[0].got[1].message.content, /reviewer/);
  runs[0].read(1);
  await tick();
  assert.equal(agent.role, 'reviewer');
  assert.equal(states.at(-1), 'r1:applied');

  runs[0].result();
  await tick();
  await agent.command({ id: 'r2', type: 'set_role', role: 'writer' });
  await tick();
  assert.equal(runs[0].got[2].shouldQuery, false);
  const before = events.length;
  runs[0].read(2);
  runs[0].result();
  await tick();
  assert.deepEqual(events.slice(before).map((e) => e.type), ['role']);
  assert.equal(agent.role, 'writer');
  assert.equal(agent.status, 'idle');
});

test('an unexpected exit is reported as failed', async () => {
  const { agent, runs, events } = setup();
  runs[0].crash();
  await tick();
  assert.equal(agent.status, 'failed');
  assert.equal(events.at(-1).type, 'failed');
});

test('one agent failing does not affect another', async () => {
  const a = setup(), b = setup();
  a.runs[0].crash();
  await tick();
  assert.equal(a.agent.status, 'failed');
  assert.equal(b.agent.status, 'working');
});

test('events are numbered in order and never include tool inputs', async () => {
  const { runs, events } = setup();
  runs[0].emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'echo hunter2' } }] } });
  runs[0].result();
  await tick();
  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
  assert.doesNotMatch(JSON.stringify(events), /hunter2/);
  assert.deepEqual(events.map((e) => e.type), ['registered', 'status', 'step', 'finished', 'status']);
});

test('unknown and empty commands are refused', async () => {
  const { agent } = setup();
  assert.equal((await agent.command({ id: '1', type: 'shell', text: 'ls' })).state, 'refused');
  assert.equal((await agent.command({ id: '2', type: 'constructor' })).state, 'refused');
  assert.equal((await agent.command({ id: '3', type: 'instruct', text: ' ' })).state, 'refused');
});
