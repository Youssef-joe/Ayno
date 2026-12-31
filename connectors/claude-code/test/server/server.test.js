// The connector against a real Ayno server, with a fake agent. `npm run test:server`
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { APP, Person, URL_, api, killServer, newSession, sleep, startServer, until } from './ayno.js';

const connectors = new Set(), watching = new Set();
before(startServer);
after(() => { connectors.forEach((c) => c.kill('SIGKILL')); watching.forEach((p) => p.close()); killServer(); });

const lines = (path) => { try { return readFileSync(path, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const liveAgent = (person) => {
  const ended = new Set(person.entries.filter((e) => e.type === 'status' && (e.data.ended || e.data.status === 'stopped')).map((e) => e.agent));
  return person.entries.findLast((e) => e.type === 'registered' && !ended.has(e.agent))?.agent;
};

async function setup() {
  const { session, key, keyId } = await newSession({ sara: 'operator', omar: 'operator', vera: 'viewer' });
  const dir = mkdtempSync(join(tmpdir(), 'ayno-server-'));
  const start = () => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./fake-connector.js', import.meta.url)), JSON.stringify({ dir, url: URL_, app: APP, session, key })], { stdio: 'inherit' });
    connectors.add(child);
    return child;
  };
  const people = await Promise.all(['sara', 'omar', 'vera'].map((name) => new Person(name, session).watch()));
  people.forEach((p) => watching.add(p));
  return { dir, start, people, keyId };
}

test('two people see the same agent, steer it, and a viewer cannot', async () => {
  const { start, dir, people } = await setup();
  const [sara, omar, vera] = people;
  start();
  const agent = await until('an agent', () => liveAgent(sara));
  const first = await sara.command(agent, 'instruct', { text: 'from sara' });
  const second = await omar.command(agent, 'set_role', { role: 'reviewer' });
  await until('both applied for both', () => [sara, omar].every((p) => p.state(first) === 'applied' && p.state(second) === 'applied'));
  assert.equal(lines(join(dir, 'ran'))[0], 'from sara');
  await until('the new role', () => omar.of(agent, 'changed').at(-1)?.data.role === 'reviewer');
  await assert.rejects(vera.command(agent, 'stop'), { code: 'not_allowed' });
  const stop = await omar.command(agent, 'stop');
  await until('stopped', () => sara.state(stop) === 'applied' && sara.status(agent) === 'stopped');
  const both = Math.min(...people.map((p) => p.entries.length));
  const log = (p) => p.entries.slice(0, both).map(({ seen, live, ...e }) => e);
  assert.deepEqual(log(sara), log(omar));
});

test('a connector whose key is revoked cannot come back', async () => {
  const { start, people, keyId } = await setup();
  const [sara] = people;
  start();
  const agent = await until('an agent', () => liveAgent(sara));
  await api('DELETE', `/agents/connector-keys/${keyId}`);
  await until('offline', () => sara.of(agent, 'agent_offline').length);
  await sleep(2_000);
  assert.equal(sara.of(agent, 'agent_online').length, 0);
});

test('killing the connector and the server loses nothing and runs nothing twice', { timeout: 120_000 }, async () => {
  const { start, dir, people } = await setup();
  const [sara, omar] = people;
  let connector = start(), busy = true, last;
  await until('an agent', () => liveAgent(sara));

  const sent = new Map(); // command id -> text
  const give = async (person) => {
    for (let n = 0; busy; n++) {
      const agent = liveAgent(person), text = `${person.name} ${n}`;
      if (agent) sent.set(await person.command(agent, 'instruct', { text }), text);
      await sleep(Math.random() * 200);
    }
  };
  const giving = Promise.all([give(sara), give(omar)]);
  for (let kill = 1; kill <= 10; kill++) {
    await until('a new agent', () => liveAgent(sara) && liveAgent(sara) !== last);
    last = liveAgent(sara);
    await sleep(Math.random() * 1_200);
    connector.kill('SIGKILL');
    if (kill % 5 === 0) { killServer(); await startServer(); }
    connector = start();
  }
  await sleep(1_500);
  busy = false;
  await giving;

  const final = ['applied', 'refused', 'expired', 'unknown'];
  await until('every command to settle', () => [...sent.keys()].every((id) => final.includes(sara.state(id))), 70_000);
  const ran = lines(join(dir, 'ran'));
  const said = lines(join(dir, 'said'));
  await until('everything said to arrive', () => said.every((t) => sara.entries.some((e) => e.type === 'message' && e.data.text === t)));

  const tally = {};
  for (const [id, text] of sent) {
    const state = sara.state(id), times = ran.filter((t) => t === text).length;
    tally[state] = (tally[state] ?? 0) + 1;
    if (state === 'applied') assert.equal(times, 1, `${text} is applied`);
    if (state === 'unknown') assert.ok(times <= 1, `${text} ran ${times} times`);
    if (['refused', 'expired'].includes(state)) assert.equal(times, 0, `${text} is ${state} but ran`);
  }
  assert.ok(tally.applied > 20, JSON.stringify(tally));

  const numbers = {};
  for (const { type, data } of sara.entries) {
    if (type !== 'message') continue;
    const [run, n] = data.text.split(' ');
    assert.equal(+n, numbers[run] ?? 0, 'messages arrive once and in order');
    numbers[run] = +n + 1;
  }
  console.log(`${sent.size} commands, 10 connector kills, 2 server kills:`, tally, `${said.length} messages, all logged once`);
});
