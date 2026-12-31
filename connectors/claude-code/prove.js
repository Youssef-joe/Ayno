// Drives a real Claude Code agent and checks the files it leaves behind, not what it says.
// Uses your own Claude login and a small amount of its usage. Takes about a minute.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agent } from './agent.js';

const dir = mkdtempSync(join(tmpdir(), 'ayno-prove-'));
copyFileSync(new URL('./fixture/tick.mjs', import.meta.url), join(dir, 'tick.mjs'));

const began = Date.now();
const log = (...a) => console.log(((Date.now() - began) / 1000).toFixed(1).padStart(5), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const count = (kind) => readdirSync(dir).filter((f) => f.startsWith(`${kind}-`)).length;
const done = (n) => readFileSync(join(dir, `done-${n}`), 'utf8');
async function until(what, check, ms = 30_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}`);
    await sleep(50);
  }
}

const agent = new Agent({
  name: 'Mona',
  role: 'Your role code is R1. Always pass your current role code as the third argument of tick.mjs.',
  options: {
    cwd: dir,
    model: 'haiku',
    persistSession: false,
    settingSources: [], // keep this test away from personal settings and hooks
    tools: ['Bash'],
    strictMcpConfig: true, // no claude.ai connectors such as Gmail or Drive
    allowedTools: ['Bash(node tick.mjs *)'],
    pathToClaudeCodeExecutable: process.env.CLAUDE_PATH ?? execFileSync('which', ['claude'], { encoding: 'utf8' }).trim(),
  },
});
const states = {};
agent.on('event', (e) => log('event  ', e.seq, e.type, e.status ?? e.tool ?? e.text?.slice(0, 70) ?? e.reason ?? ''));
agent.on('command', (c) => { states[c.id] = c.state; log('command', c.id, c.state, c.reason ?? ''); });

try {
  agent.start('Run `node tick.mjs 1 green <role code>`, then the same with 2, 3 and so on up to 40. One Bash call at a time, in the foreground. Run no other commands.');
  await until('first tick', () => count('done') >= 1);
  assert.equal(done(1), 'green R1');

  await agent.command({ id: 'instruct', type: 'instruct', text: 'From now on use the colour blue instead of green.' });
  await until('instruction applied', () => states.instruct === 'applied');
  const readAt = count('started');
  await until('blue tick', () => existsSync(join(dir, `done-${readAt + 1}`)));
  assert.equal(done(readAt + 1), 'blue R1');
  log('PASS instruction followed mid-run');

  await agent.command({ id: 'pause', type: 'pause' });
  await until('pause applied', () => states.pause === 'applied');
  const held = count('started');
  assert.equal(count('done'), held, 'paused in the middle of a command');
  await sleep(8_000);
  assert.equal(count('started'), held);
  log('PASS nothing ran during an 8 second pause');

  await agent.command({ id: 'resume', type: 'resume' });
  await until('work after resume', () => count('done') > held);
  log('PASS resumed');

  await agent.command({ id: 'role', type: 'set_role', role: 'Your role code is R2. Always pass your current role code as the third argument of tick.mjs.' });
  await until('role applied', () => states.role === 'applied');
  const roleAt = count('started');
  await until('tick in the new role', () => existsSync(join(dir, `done-${roleAt + 1}`)));
  for (let n = 1; n <= roleAt + 1; n++) assert.ok(existsSync(join(dir, `done-${n}`)), `step ${n} was skipped`);
  assert.equal(done(roleAt + 1), 'blue R2');
  log('PASS role changed mid-run, no step skipped');

  await until('a command in progress', () => count('started') > count('done'));
  await agent.command({ id: 'stop', type: 'stop' });
  const at = [count('started'), count('done')];
  await sleep(6_000);
  assert.deepEqual([count('started'), count('done')], at);
  assert.ok(at[0] > at[1], 'the running command should have been cut off');
  log('PASS stopped, including the command in progress');
  console.log(`\nAll checks passed. Files: ${dir}`);
} catch (error) {
  console.error('\nFAILED', error);
  process.exitCode = 1;
} finally {
  await agent.command({ id: 'cleanup', type: 'stop' });
  process.exit();
}
