// What must survive a crash: events the server hasn't confirmed, and how far each command got.
// One JSON object per line, only ever appended to. Rewritten without the finished parts on start.
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';

/** When a process started, or null if it isn't running. Tells a process from a later one with the same number. */
export function startedAt(pid) {
  try {
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

export class Journal {
  agents = new Map(); // agent id -> { agent, pid?, started?, ended? }
  events = new Map(); // event id -> event, until the server confirms it
  commands = new Map(); // "command agent" -> { command, agent, state, reason?, told? }
  #file;
  #lock;

  constructor(dir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.#lock = join(dir, 'lock');
    this.#takeLock();
    const path = join(dir, 'journal');
    if (existsSync(path)) this.#load(readFileSync(path, 'utf8'));
    this.#rewrite(path);
  }

  /** Commands and agents are flushed to the disk itself, so they also survive a power cut. */
  agent(change) { this.#append({ kind: 'agent', ...change }, true); }
  command(change) { this.#append({ kind: 'command', ...change }, true); }
  event(event) { this.#append({ kind: 'event', event }); }
  confirmed(ids) { this.#append({ kind: 'confirmed', ids }); }

  close() {
    closeSync(this.#file);
    rmSync(this.#lock, { force: true });
  }

  #append(entry, flush = false) {
    writeSync(this.#file, `${JSON.stringify(entry)}\n`);
    if (flush) fsyncSync(this.#file);
    this.#apply(entry);
  }

  #apply({ kind, ...entry }) {
    if (kind === 'agent') this.agents.set(entry.agent, { ...this.agents.get(entry.agent), ...entry });
    if (kind === 'event') this.events.set(entry.event.id, entry.event);
    if (kind === 'confirmed') for (const id of entry.ids) this.events.delete(id);
    if (kind === 'command') {
      const key = `${entry.command} ${entry.agent}`;
      this.commands.set(key, { ...this.commands.get(key), ...entry });
    }
  }

  #load(text) {
    const lines = text.split('\n');
    const last = lines.pop(); // empty, or a line cut off by a crash before anything relied on it
    for (const line of lines) if (line) this.#apply(JSON.parse(line));
    if (last) try { this.#apply(JSON.parse(last)); } catch {}
  }

  #rewrite(path) {
    for (const [id, agent] of this.agents) if (agent.ended) this.agents.delete(id);
    for (const [key, command] of this.commands) if (command.told) this.commands.delete(key);
    const entries = [
      ...[...this.agents.values()].map((a) => ({ kind: 'agent', ...a })),
      ...[...this.events.values()].map((event) => ({ kind: 'event', event })),
      ...[...this.commands.values()].map((c) => ({ kind: 'command', ...c })),
    ];
    const next = `${path}.new`;
    this.#file = openSync(next, 'w', 0o600);
    writeSync(this.#file, entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
    fsyncSync(this.#file);
    renameSync(next, path); // the open file moves with it
  }

  // Two connectors on one journal could each run the same command
  #takeLock() {
    const mine = JSON.stringify({ pid: process.pid, started: startedAt(process.pid) });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return writeFileSync(this.#lock, mine, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      let holder = {};
      try { holder = JSON.parse(readFileSync(this.#lock, 'utf8')); } catch {}
      if (holder.pid && holder.started && startedAt(holder.pid) === holder.started) break;
      rmSync(this.#lock, { force: true });
    }
    throw new Error('Another connector is already running with this key and session');
  }
}
