// Connects agents to an Ayno session. Everything goes through the journal first, so a crash at any
// moment loses no event and runs no command twice. The rules are in section 6 of docs/protocol.md.
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Agent } from './agent.js';
import { startedAt } from './journal.js';
import { bytes, clean } from './private.js';

const FINAL = ['applied', 'refused', 'unknown'];
const MAX_BATCH = 100;
const MAX_BATCH_BYTES = 1_000_000; // the server takes frames up to 2 MB
// A little below what the server allows, so it never has to turn an event away
const PER_SECOND = 18;
const BURST = 90;
const MAX_WAITING_STEPS = 2_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Emits 'problem' ({ code, message }). */
export class Connector extends EventEmitter {
  #journal;
  #link;
  #agents = new Map(); // agent id -> { agent, lane, stop }
  #budget = new Map(); // agent id -> { tokens, at }
  #skipped = new Map(); // agent id -> steps left out while the server was away
  #sending = null;
  #telling = new Set(); // reports on their way

  constructor({ journal, link }) {
    super();
    this.#journal = journal;
    this.#link = link;
    this.#settleLastRun();
    link.on('delivery', (d) => this.#take(d));
    link.on('up', (deliveries) => {
      this.#send();
      deliveries.forEach((d) => this.#take(d));
    });
  }

  alive() {
    return [...this.#agents].filter(([, { agent }]) => !agent.ended).map(([id]) => id);
  }

  /** Nothing left to send. */
  get settled() {
    return !this.#journal.events.size && !this.#telling.size;
  }

  add(config) {
    const agent = new Agent(config);
    this.#agents.set(agent.id, { agent, lane: Promise.resolve(), stop: null });
    this.#journal.agent({ agent: agent.id });
    agent.on('process', (pid) => this.#journal.agent({ agent: agent.id, pid, started: startedAt(pid) }));
    agent.on('event', ({ type, data }) => this.#event(agent.id, type, data));
    agent.on('command', ({ id, state, reason }) => {
      if (FINAL.includes(state)) this.#settle(id, agent.id, state, reason);
    });
    agent.start();
    return agent;
  }

  /** Ends all agents and gives the server a moment to hear about it. What it misses is sent next time. */
  async close(reason, patienceMs = 5_000) {
    await Promise.all([...this.#agents.values()].map(({ agent }) => agent.close(reason)));
    const end = Date.now() + patienceMs;
    while (!this.settled && Date.now() < end) await sleep(50);
    this.#link.close();
  }

  // The last run crashed: its agents are gone, or must go, because nobody can steer them any more
  #settleLastRun() {
    for (const { agent, pid, started, ended } of [...this.#journal.agents.values()]) {
      if (ended) continue;
      // Only kills the process we started, not a later one that got the same number
      if (pid && started && startedAt(pid) === started) try { process.kill(-pid, 'SIGKILL'); } catch {}
      this.#event(agent, 'status', { status: 'failed', ended: true });
    }
    for (const { command, agent, state, reason } of [...this.#journal.commands.values()]) {
      if (FINAL.includes(state)) this.#tell(command, agent, state, reason);
      else if (state === 'started') this.#settle(command, agent, 'unknown', 'the connector restarted');
      else this.#settle(command, agent, 'refused', 'agent_ended');
    }
  }

  // Commands

  #take({ command, agent: agentId, type, data }) {
    const known = this.#journal.commands.get(`${command} ${agentId}`);
    if (known) {
      if (FINAL.includes(known.state)) this.#tell(command, agentId, known.state, known.reason);
      return; // otherwise it is being handled right now
    }
    const entry = this.#agents.get(agentId);
    if (!entry) return; // belongs to another connector with the same key
    this.#journal.command({ command, agent: agentId, state: 'received' });

    // A stop doesn't wait for the commands before it. They wait for the stop.
    if (type === 'stop') entry.stop = Promise.all([entry.stop, this.#run(entry, command, type, data)]);
    else entry.lane = entry.lane.then(() => this.#run(entry, command, type, data));
  }

  async #run(entry, command, type, data) {
    const id = entry.agent.id;
    // Without the server's yes it must not run: it may have expired
    const claim = await this.#link.sure('report', { command, agent: id, state: 'received' });
    if (claim.error === 'closed') return;
    if (claim.error) return this.#journal.command({ command, agent: id, state: 'refused', told: true });
    if (type !== 'stop') while (entry.stop) { const stop = entry.stop; await stop; if (entry.stop === stop) entry.stop = null; }
    this.#journal.command({ command, agent: id, state: 'started' });
    await entry.agent.command({ id: command, type, data });
  }

  #settle(command, agent, state, reason) {
    this.#journal.command({ command, agent, state, reason });
    this.#tell(command, agent, state, reason);
  }

  async #tell(command, agent, state, reason) {
    const key = `${command} ${agent}`;
    if (this.#telling.has(key)) return;
    this.#telling.add(key);
    const reply = await this.#link.sure('report', { command, agent, state, ...(reason && { reason }) });
    if (reply.error === 'closed') return;
    if (reply.error && !['expired', 'wrong_state'].includes(reply.error)) this.emit('problem', { code: reply.error, message: `the server did not take the result of command ${command}` });
    this.#journal.command({ command, agent, state, told: true });
    this.#telling.delete(key);
  }

  // Events

  #event(agent, type, data) {
    if (type === 'step') {
      const skipped = this.#skipped.get(agent) ?? 0;
      if (this.#journal.events.size >= MAX_WAITING_STEPS) return this.#skipped.set(agent, skipped + 1);
      if (skipped) data = { ...data, skipped };
      this.#skipped.delete(agent);
    }
    this.#journal.event({ id: randomUUID(), agent, type, data: clean(data) });
    if (type === 'status' && (data.ended || data.status === 'stopped')) this.#journal.agent({ agent, ended: true });
    this.#send();
  }

  // One batch at a time, so events keep their order
  #send() {
    this.#sending ??= this.#sendAll().finally(() => (this.#sending = null))
      .then(() => { if (this.#journal.events.size && this.#link.up) this.#send(); }); // added while the last round was ending
  }

  async #sendAll() {
    while (this.#journal.events.size && this.#link.up) {
      const batch = this.#nextBatch();
      if (!batch.length) { await sleep(100); continue; }
      const { ok, error, message } = await this.#link.ask('events', { events: batch });
      if (error === 'unavailable') { await sleep(200); continue; }
      if (error) { this.emit('problem', { code: error, message }); await sleep(5_000); continue; }
      const refused = ok.rejected.filter((r) => r.error !== 'slow_down');
      this.#journal.confirmed([...ok.accepted, ...refused.map((r) => r.id)]);
      for (const { id, error: code, message: why } of refused) this.#refused(batch.find((e) => e.id === id), code, why);
      if (ok.retry_after_ms) await sleep(ok.retry_after_ms);
    }
  }

  #nextBatch() {
    const batch = [], held = new Set();
    let size = 0;
    for (const event of this.#journal.events.values()) {
      if (held.has(event.agent)) continue;
      if (!this.#spend(event.agent)) { held.add(event.agent); continue; } // later ones must not overtake it
      batch.push(event);
      size += bytes(event);
      if (batch.length === MAX_BATCH || size > MAX_BATCH_BYTES) break;
    }
    return batch;
  }

  #spend(agent) {
    const now = performance.now(), { tokens: had, at } = this.#budget.get(agent) ?? { tokens: BURST, at: now };
    const tokens = Math.min(BURST, had + ((now - at) * PER_SECOND) / 1000);
    this.#budget.set(agent, { tokens: tokens >= 1 ? tokens - 1 : tokens, at: now });
    return tokens >= 1;
  }

  #refused(event, code, message) {
    const agent = this.#agents.get(event?.agent)?.agent;
    if (event?.type === 'registered') {
      // Nobody could see or steer it
      this.emit('problem', { code, message: `the server refused agent ${agent?.name}: ${message}` });
      agent?.close('the server refused this agent');
    } else if (agent && !agent.ended) {
      this.emit('problem', { code, message: `the server refused a ${event.type} event: ${message}` });
    }
  }
}
