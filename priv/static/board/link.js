// One person's connection to a session: joins, catches up, and connects again when it drops.
const TIMEOUT_MS = 10_000;
const LAST_RETRY_MS = 10_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const read = (token) => { try { return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return {}; } };
/** When a token ends, in ms. */
export const endOf = (token) => (read(token).exp ?? 0) * 1000;
/** The session of a watch-only link, or undefined for a person's token. The server decides what it may do. */
export const guestOf = (token) => (read(token).kind === 'guest' ? read(token).session : undefined);

export function newId() {
  const b = crypto.getRandomValues(new Uint8Array(16)); // randomUUID needs https
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
}

/**
 * handlers: page(reply), entry(entry) -> false when one was missed, people(ids, number of guests),
 * up(), down(), full(), token(new token), ended(error code).
 */
export class Link {
  #ws; #ref = 0; #waiting = new Map(); #closed = false; #timer;

  constructor({ app, session, token, head, handlers }) {
    Object.assign(this, { app, session, token, head, on: handlers });
    this.#run();
  }

  close() { this.#closed = true; clearInterval(this.#timer); this.#ws?.close(); }

  /** Resolves to { ok } or { error }. 'unavailable' means it may or may not have arrived. */
  ask(event, payload = {}) {
    const ws = this.#ws;
    if (ws?.readyState !== WebSocket.OPEN) return Promise.resolve({ error: 'unavailable' });
    const ref = String(++this.#ref);
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.#drop(ws), TIMEOUT_MS);
      this.#waiting.set(ref, (reply) => { clearTimeout(timer); this.#waiting.delete(ref); resolve(reply); });
      ws.send(JSON.stringify(['1', ref, `session:${this.session}`, event, payload]));
    });
  }

  /** Sends a command until the server has answered. The same id never runs twice. */
  async command(command) {
    for (const end = Date.now() + 30_000; ;) {
      const reply = await this.ask('command', command);
      const again = ['unavailable', 'slow_down'].includes(reply.error);
      if (!again || Date.now() > end || this.#closed) return reply;
      await wait(reply.retry_after_ms ?? 400);
    }
  }

  async #run() {
    for (let pause = 300; !this.#closed; pause = Math.min(pause * 2, LAST_RETRY_MS)) {
      if (endOf(this.token) <= Date.now()) return this.#end('token_expired');
      const joined = await this.#connect();
      if (joined === true) pause = 300;
      else if (typeof joined === 'string') return this.#end(joined);
      if (!this.#closed) await wait(pause * (0.6 + Math.random() * 0.4));
    }
  }

  #end(code) { if (!this.#closed) { this.close(); this.on.ended(code); } }

  // A dead connection can take minutes to close by itself
  #drop(ws) { ws.onclose?.(); ws.close(); }

  // Resolves when the connection is over: true if it had joined, a code if there is no point in trying again
  async #connect() {
    const url = `${location.origin.replace(/^http/, 'ws')}/agents/websocket?${new URLSearchParams({ vsn: '2.0.0', app_id: this.app, token: this.token })}`;
    const ws = (this.#ws = new WebSocket(url));
    const gone = new Promise((resolve) => (ws.onclose = () => {
      ws.onclose = ws.onmessage = null;
      clearInterval(this.#timer);
      for (const answer of [...this.#waiting.values()]) answer({ error: 'unavailable' });
      resolve();
    }));
    ws.onmessage = ({ data }) => this.#onMessage(ws, JSON.parse(data));
    const slow = setTimeout(() => this.#drop(ws), TIMEOUT_MS);
    await Promise.race([new Promise((r) => (ws.onopen = r)), gone]);
    clearTimeout(slow);

    const { ok, error } = await this.ask('phx_join', { v: 1, after: this.head() });
    if (!ok) {
      this.#drop(ws);
      if (error === 'full') this.on.full();
      return ['not_allowed', 'not_found', 'unsupported_version', 'token_expired'].includes(error) ? error : false;
    }
    if (await this.#pages(ok)) this.on.up();
    // The server hears from us, and we notice a dead connection
    this.#timer = setInterval(() => this.#keepAlive(ws), 25_000);
    await gone;
    if (!this.#closed) this.on.down();
    return true;
  }

  async #keepAlive(ws) {
    if (!guestOf(this.token) && endOf(this.token) - Date.now() < 30 * 60_000) {
      const { ok } = await this.ask('renew');
      if (ok) this.on.token((this.token = ok.token));
    } else {
      const ref = String(++this.#ref);
      const timer = setTimeout(() => this.#drop(ws), TIMEOUT_MS);
      this.#waiting.set(ref, () => { clearTimeout(timer); this.#waiting.delete(ref); });
      ws.send(JSON.stringify([null, ref, 'phoenix', 'heartbeat', {}]));
    }
  }

  async #pages(page) {
    for (;;) {
      this.on.page(page);
      if (!page.more) return true;
      const { ok } = await this.ask('catch_up', { after: this.head() });
      if (!ok) return false;
      page = ok;
    }
  }

  #catchingUp = false;
  async #catchUp() {
    if (this.#catchingUp) return;
    this.#catchingUp = true;
    const { ok } = await this.ask('catch_up', { after: this.head() });
    if (ok) await this.#pages(ok);
    this.#catchingUp = false;
  }

  #onMessage(ws, [, ref, , event, payload]) {
    if (event === 'phx_reply') this.#waiting.get(ref)?.(payload.status === 'ok' ? { ok: payload.response } : { error: 'unavailable', ...payload.response });
    else if (event === 'entry') { if (this.on.entry(payload) === false) this.#catchUp(); }
    else if (event === 'people') this.on.people(payload.people, payload.guests);
    else if (event === 'phx_error' || event === 'phx_close' || event === 'closing') this.#drop(ws);
  }
}
