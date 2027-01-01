// Two real Claude Code agents, the real connector and a real Ayno server, steered by two people.
// Checks the files the agents leave behind, not what they say.
// Uses your own Claude login and a small amount of its usage. Takes about a minute.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP, Person, URL_, killServer, newSession, sleep, startServer, until } from './test/server/ayno.js';

const dir = mkdtempSync(join(tmpdir(), 'ayno-prove-'));
const files = (name) => {
  const at = join(dir, name);
  mkdirSync(at);
  for (const f of ['tick.mjs', 'env.mjs']) copyFileSync(new URL(`./fixture/${f}`, import.meta.url), join(at, f));
  const count = (kind) => readdirSync(at).filter((f) => f.startsWith(`${kind}-`)).length;
  return { at, count, has: (f) => existsSync(join(at, f)), read: (f) => readFileSync(join(at, f), 'utf8') };
};
const ticker = files('ticker'), asker = files('asker');
const began = Date.now();
const log = (...a) => console.log(((Date.now() - began) / 1000).toFixed(1).padStart(5), ...a);

let connector;
try {
  await startServer();
  const { session, key } = await newSession({ lead: 'operator', partner: 'operator' });
  writeFileSync(join(dir, 'agents.json'), JSON.stringify({
    url: URL_, app: APP, session,
    options: {
      persistSession: false,
      settingSources: [], // keep this test away from personal settings and hooks
      strictMcpConfig: true, // no claude.ai connectors such as Gmail or Drive
      tools: ['Bash', 'AskUserQuestion'],
      allowedTools: ['Bash(node tick.mjs *)'],
    },
    agents: [
      {
        name: 'tick-1', role: 'ticker', cwd: ticker.at, model: 'haiku',
        instructions: 'Your role code is R1. Always pass your current role code as the third argument of tick.mjs.',
        task: 'Run `node tick.mjs 1 green <role code>`, then the same with 2, 3 and so on up to 40. One Bash call at a time, in the foreground. Run no other commands.',
      },
      {
        name: 'ask-1', role: 'asker', cwd: asker.at, model: 'haiku',
        task: 'First ask me with the AskUserQuestion tool which colour to use, with the options red and blue. Then run `node env.mjs` once. Then run `node tick.mjs 1 <the colour> R9`, then the same with 2, 3 and so on up to 40, one Bash call at a time, in the foreground. Run no other commands.',
      },
    ],
  }));
  const start = () => {
    connector = spawn(process.execPath, [fileURLToPath(new URL('./run.js', import.meta.url)), join(dir, 'agents.json')], {
      env: { ...process.env, AYNO_CONNECTOR_KEY: key, AYNO_HOME: join(dir, 'home') }, stdio: 'inherit',
    });
  };
  const [lead, partner] = await Promise.all(['lead', 'partner'].map((name) => new Person(name, session).watch()));
  start();
  const id = (name) => until(name, () => lead.entries.find((e) => e.type === 'registered' && e.data.name === name)?.agent);
  const m = await id('tick-1'), o = await id('ask-1');
  const applied = (what, command) => until(what, () => [lead, partner].every((p) => p.state(command) === 'applied'));
  const asked = (kind) => until(`a ${kind}`, () => partner.of(o, 'needs_input').find((e) => e.data.kind === kind)?.data);

  // ask-1 asks, while tick-1 works
  const omarsPart = (async () => {
    const question = await asked('question');
    await applied('the answer', await partner.command(o, 'answer', { request_id: question.request_id, choice: question.choices.find((c) => /blue/i.test(c)) }));
    const permission = await asked('permission');
    assert.match(permission.prompt, /node env\.mjs/);
    await sleep(500);
    assert.ok(!asker.has('env'), 'ran before anyone allowed it');
    const both = await Promise.all([lead, partner].map((p) => p.command(o, 'answer', { request_id: permission.request_id, choice: 'allow' })));
    await until('one answer to win', () => both.map((c) => lead.state(c)).sort().join() === 'applied,refused');
    await until('the allowed command', () => asker.has('env'));
    assert.equal(asker.read('env'), 'no key');
    await until('a blue tick', () => asker.has('done-1'), 40_000);
    assert.equal(asker.read('done-1').toLowerCase(), 'blue r9');
    log('PASS a question and a permission request were answered from outside, once each');
  })();
  omarsPart.catch(() => {}); // looked at below

  await until('the first tick', () => ticker.has('done-1'));
  await applied('the instruction', await lead.command(m, 'instruct', { text: 'From now on use the colour blue instead of green.' }));
  let next = ticker.count('started') + 1;
  await until('a blue tick', () => ticker.has(`done-${next}`));
  assert.equal(ticker.read(`done-${next}`), 'blue R1');
  log('PASS instruction followed mid-run');

  await applied('the pause', await partner.command(m, 'pause'));
  const held = ticker.count('started');
  assert.equal(ticker.count('done'), held, 'paused in the middle of a command');
  killServer();
  await sleep(500);
  await startServer();
  await until('both agents back online', () => [m, o].every((a) => lead.of(a, 'agent_online').length));
  assert.equal(ticker.count('started'), held);
  assert.equal(lead.status(m), 'paused');
  await applied('resume', await lead.command(m, 'resume'));
  await until('work after resuming', () => ticker.count('done') > held);
  log('PASS paused, survived a server crash, resumed');

  await applied('the role', await lead.command(m, 'set_role', { role: 'reviewer', instructions: 'Your role code is R2. Always pass your current role code as the third argument of tick.mjs.' }));
  next = ticker.count('started') + 1;
  await until('a tick in the new role', () => ticker.has(`done-${next}`));
  for (let n = 1; n <= next; n++) assert.ok(ticker.has(`done-${n}`), `step ${n} was skipped`);
  assert.equal(ticker.read(`done-${next}`), 'blue R2');
  log('PASS role changed mid-run, no step skipped');

  await omarsPart;
  await until('a command in progress', () => ticker.count('started') > ticker.count('done'));
  await applied('the stop', await partner.command(m, 'stop'));
  const stopped = ticker.count('done'), askerAt = asker.count('done');
  await until('ask-1 to carry on', () => asker.count('done') > askerAt);
  await sleep(1_000);
  assert.equal(ticker.count('done'), stopped);
  assert.ok(ticker.count('started') > stopped, 'the running command should have been cut off');
  log('PASS one agent stopped, the other carried on');

  await until('a command in progress', () => asker.count('started') > asker.count('done'));
  const before = asker.count('started');
  connector.kill('SIGKILL');
  await sleep(5_000);
  log(`INFO in the 5 seconds after the connector was killed, ask-1 started ${asker.count('started') - before} more commands`);
  start();
  await until('ask-1 to be reported as gone', () => lead.of(o, 'status').at(-1)?.data.ended);
  const after = asker.count('started');
  await sleep(4_000);
  assert.equal(asker.count('started'), after);
  log('PASS after a connector crash its agent is reported as failed and does nothing more');

  // From tick-1's command really starting to the lead seeing the step. The step is sent first, so this can be below zero.
  const steps = lead.of(m, 'step').map((e, n) => e.live && ticker.has(`started-${n + 1}`) ? e.seen - statSync(join(ticker.at, `started-${n + 1}`)).mtimeMs : 0);
  const slowest = Math.round(Math.max(...steps)), relay = Math.max(...lead.entries.filter((e) => e.live).map((e) => e.seen - Date.parse(e.at)));
  assert.ok(slowest < 1_000 && relay < 1_000, `a step took ${slowest} ms, the server ${relay} ms`);
  assert.deepEqual(lead.entries.map((e) => e.id), partner.entries.map((e) => e.id));
  assert.ok(!JSON.stringify(lead.entries).includes(key));
  log(`PASS both people have the same ${lead.entries.length} entries. Slowest live entry from server to person: ${relay} ms. Steps showed at most ${slowest} ms after the command began`);
  console.log(`\nAll checks passed. Files: ${dir}`);
} catch (error) {
  console.error('\nFAILED', error, `\nFiles: ${dir}`);
  process.exitCode = 1;
} finally {
  if (connector && connector.exitCode === null) {
    connector.kill('SIGTERM'); // ends its agents
    await Promise.race([new Promise((r) => connector.once('exit', r)), sleep(15_000)]);
  }
  killServer();
  process.exit();
}
