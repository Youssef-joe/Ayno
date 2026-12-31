// Runs a real Ayno server from this repository and acts as the people watching a session.
// Needs Elixir, Postgres and Redis, and a database made with `mix setup`.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const PORT = process.env.AYNO_TEST_PORT ?? '4010';
export const APP = 'demo-app';
export const URL_ = `http://localhost:${PORT}`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(what, check, ms = 30_000) {
  for (const end = Date.now() + ms; ;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}`);
    await sleep(20);
  }
}

let server;
export async function startServer() {
  server = spawn('mix', ['phx.server'], {
    cwd: fileURLToPath(new URL('../../../..', import.meta.url)), detached: true, stdio: 'ignore',
    env: { ...process.env, MIX_ENV: 'dev', APP_PORT: PORT, ALLOW_DEV_AUTH: 'false', ALLOW_LEGACY_API_KEYS: 'false' },
  });
  for (let n = 0; n < 600; n++) {
    if (server.exitCode !== null) throw new Error('The server did not start. Is the database set up, and are Postgres and Redis running?');
    try { if ((await fetch(`${URL_}/health`)).ok) return; } catch {}
    await sleep(100);
  }
  throw new Error('The server did not start in a minute');
}
export const killServer = (signal = 'SIGKILL') => { try { process.kill(-server.pid, signal); } catch {} };

export async function api(method, path, body) {
  const response = await fetch(`${URL_}/apps/${APP}${path}`, {
    method, headers: { 'content-type': 'application/json', 'x-api-key': 'demo-app-local-key' }, ...(body && { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
  return response.json().catch(() => null);
}

export async function newSession(roles) {
  const { id } = await api('POST', '/agents/sessions', { name: 'test' });
  for (const [user, role] of Object.entries(roles)) await api('PUT', `/agents/members/${user}`, { role });
  const { id: keyId, key } = await api('POST', '/agents/connector-keys', { name: 'test-laptop' });
  return { session: id, key, keyId };
}

/** Someone watching a session. Keeps their own copy of the log and catches up after a lost connection. */
export class Person {
  entries = [];
  #waiting = new Map();
  #ref = 0;

  constructor(name, session) { Object.assign(this, { name, topic: `session:${session}`, closed: false }); }

  async watch() {
    const { token } = await api('POST', '/tokens', { user_id: this.name });
    const connect = () => {
      const ws = (this.ws = new WebSocket(`${URL_.replace('http', 'ws')}/agents/websocket?${new URLSearchParams({ vsn: '2.0.0', app_id: APP, token })}`));
      ws.on('error', () => {});
      ws.on('open', () => this.#page('phx_join'));
      ws.on('message', (raw) => {
        const [, ref, , event, payload] = JSON.parse(raw);
        if (event === 'phx_reply') this.#waiting.get(ref)?.(payload);
        if (event === 'entry') this.#add(payload, true);
        if (['phx_error', 'phx_close'].includes(event)) ws.close();
      });
      ws.on('close', () => {
        for (const answer of [...this.#waiting.values()]) answer({ status: 'error', response: { error: 'unavailable' } });
        if (!this.closed) setTimeout(connect, 100);
      });
    };
    connect();
    await until(`${this.name} to join`, () => this.joined);
    return this;
  }

  close() { this.closed = true; this.ws.close(); }

  ask(event, payload) {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.resolve({ error: 'unavailable' });
    const ref = String(++this.#ref);
    return new Promise((resolve) => {
      this.#waiting.set(ref, ({ status, response }) => { this.#waiting.delete(ref); resolve(status === 'ok' ? { ok: response } : { error: 'unavailable', ...response }); });
      this.ws.send(JSON.stringify(['1', ref, this.topic, event, payload]));
    });
  }

  /** Sends a command until the server has answered. Returns its id. */
  async command(agent, type, data = {}) {
    const command = { id: randomUUID(), type, data, target: { agents: [agent] }, expires_in: 60 };
    for (;;) {
      const { error, retry_after_ms } = await this.ask('command', command);
      if (!error) return command.id;
      if (!['unavailable', 'slow_down'].includes(error)) throw Object.assign(new Error(error), { code: error });
      await sleep(retry_after_ms ?? 100);
    }
  }

  state(id) { return this.entries.filter((e) => e.type === 'command' && e.data.command === id && e.agent).at(-1)?.data.state; }
  of(agent, type) { return this.entries.filter((e) => e.agent === agent && e.type === type); }
  status(agent) { return this.of(agent, 'status').at(-1)?.data.status; }

  async #page(event) {
    const { ok } = await this.ask(event, { ...(event === 'phx_join' && { v: 1 }), after: this.entries.length });
    if (!ok) return;
    this.joined = true;
    ok.entries.forEach((e) => this.#add(e));
    if (ok.more) this.#page('catch_up');
  }

  #add(entry, live = false) {
    if (entry.seq === this.entries.length + 1) this.entries.push({ ...entry, seen: Date.now(), live });
    else if (entry.seq > this.entries.length) this.#page('catch_up');
  }
}
