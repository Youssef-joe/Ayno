// One connection to an Ayno session: gets a token, joins, and connects again whenever it drops.
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

const TIMEOUT_MS = 10_000;
const HEARTBEAT_MS = 10_000;
const FIRST_RETRY_MS = 500;
const LAST_RETRY_MS = 15_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Emits 'up' (open deliveries), 'delivery', 'down' and 'problem' ({ code, message }). */
export class Link extends EventEmitter {
  up = false;
  closed = false;
  #config;
  #ws = null;
  #ref = 0;
  #waiting = new Map(); // ref -> resolve
  #wake = () => {};

  /** `alive` returns the ids of the agents that are running now. */
  constructor({ url, app, session, key, alive = () => [], heartbeatMs = HEARTBEAT_MS }) {
    super();
    const { protocol, hostname } = new URL(url);
    if (protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
      throw new Error('Use https:// for a server on another machine. Otherwise the key travels unencrypted');
    }
    this.#config = { url: url.replace(/\/+$/, ''), app, session, key, alive, heartbeatMs };
  }

  async run() {
    let wait = FIRST_RETRY_MS;
    while (!this.closed) {
      try {
        const gone = await this.#connect();
        wait = FIRST_RETRY_MS;
        await gone;
        this.up = false;
        this.emit('down');
      } catch (error) {
        this.emit('problem', { code: error.code ?? 'unavailable', message: error.message });
      }
      if (this.closed) break;
      await Promise.race([sleep(wait * (0.5 + Math.random() / 2)), new Promise((r) => (this.#wake = r))]);
      wait = Math.min(wait * 2, LAST_RETRY_MS);
    }
  }

  /** Always resolves, to { ok } or { error }. 'unavailable' means it may or may not have arrived. */
  ask(event, payload) {
    if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN) return Promise.resolve({ error: 'unavailable' });
    const ws = this.#ws, ref = String(++this.#ref);
    return new Promise((resolve) => {
      const timer = setTimeout(() => ws.terminate(), TIMEOUT_MS); // no answer: the connection is dead
      this.#waiting.set(ref, (reply) => { clearTimeout(timer); this.#waiting.delete(ref); resolve(reply); });
      ws.send(JSON.stringify(['1', ref, `session:${this.#config.session}`, event, payload]));
    });
  }

  /** Repeats a request until the server has really answered it. */
  async sure(event, payload) {
    for (;;) {
      if (this.closed) return { error: 'closed' };
      if (this.up) {
        const reply = await this.ask(event, payload);
        if (reply.error !== 'unavailable') return reply;
      }
      await sleep(200);
    }
  }

  close() {
    this.closed = true;
    this.#wake();
    this.#ws?.close();
  }

  // Resolves once joined, to a promise that resolves when the connection is gone
  async #connect() {
    const { url, app, session, key, alive, heartbeatMs } = this.#config;
    const { token, expires_in } = await getToken(url, app, key);
    const address = new URL(`${url.replace(/^http/, 'ws')}/agents/websocket`);
    address.search = new URLSearchParams({ vsn: '2.0.0', app_id: app, token });

    const ws = new WebSocket(address, { handshakeTimeout: TIMEOUT_MS });
    this.#ws = ws;
    const timers = [];
    const gone = new Promise((resolve) => ws.once('close', () => {
      timers.forEach(clearInterval);
      for (const answer of [...this.#waiting.values()]) answer({ error: 'unavailable' });
      resolve();
    }));
    ws.on('message', (raw) => this.#onMessage(ws, JSON.parse(raw)));
    // The error can quote the address, which holds the token
    ws.on('error', () => {});
    await Promise.race([new Promise((r) => ws.once('open', r)), gone]);
    if (this.closed) ws.close();

    const joined = await this.ask('phx_join', { v: 1 });
    if (!joined.ok) {
      ws.terminate();
      throw Object.assign(new Error(joined.message ?? 'could not connect'), { code: joined.error });
    }
    const beat = () => this.ask('heartbeat', { agents: alive() });
    timers.push(setInterval(beat, heartbeatMs), setInterval(() => this.ask('renew', {}), expires_in * 500));
    this.up = true;
    this.emit('up', joined.ok.deliveries);
    beat();
    return gone;
  }

  #onMessage(ws, [, ref, topic, event, payload]) {
    if (topic !== `session:${this.#config.session}`) return;
    if (event === 'phx_reply') {
      const { status, response } = payload;
      this.#waiting.get(ref)?.(status === 'ok' ? { ok: response } : { error: 'unavailable', ...response });
    } else if (event === 'delivery') {
      this.emit('delivery', payload);
    } else if (['phx_error', 'phx_close', 'closing'].includes(event)) {
      ws.close();
    }
  }
}

async function getToken(url, app, key) {
  let response;
  try {
    response = await fetch(`${url}/apps/${encodeURIComponent(app)}/agents/connector-tokens`, {
      method: 'POST', headers: { 'x-connector-key': key }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error',
    });
  } catch {
    throw new Error(`can't reach ${url}`);
  }
  if (response.ok) return response.json();
  const refused = [401, 403, 404].includes(response.status);
  throw Object.assign(new Error(refused ? 'the server refused the connector key' : `the server answered ${response.status}`), refused && { code: 'not_allowed' });
}
