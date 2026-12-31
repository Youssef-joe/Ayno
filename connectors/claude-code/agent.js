// Runs one Claude Code agent and lets a caller watch and steer it.
// Prototype: in-process only, no server, no saved history.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';

const KILL_AFTER_MS = 8_000;
// Longest pause. When a hook times out Claude Code blocks the tool call, it does not run it.
const MAX_PAUSE_SECONDS = 24 * 60 * 60;

/**
 * Emits 'event' ({ seq, at, type, ... }) and 'command' ({ id, state, ... }).
 *
 * Command states: received > applied | refused | unknown.
 *   applied  Claude Code confirmed it. For an instruction this means the agent has read it,
 *            not that it obeyed.
 *   unknown  the process ended before confirming. Never retried automatically.
 */
export class Agent extends EventEmitter {
  status = 'idle';
  sessionId = null;

  #seq = 0;
  #commands = new Map(); // command id -> latest report
  #unread = new Map(); // message uuid -> command id
  #newRoles = new Map(); // command id -> role, until the agent has read it
  #run = null;
  #gate = null; // set while pausing or paused
  #running = new Set(); // tool calls let through that have not returned yet
  #options;
  #query;
  #killAfterMs;

  constructor({ id = randomUUID(), name, role = '', options = {}, query = sdkQuery, killAfterMs = KILL_AFTER_MS }) {
    super();
    Object.assign(this, { id, name, role });
    this.#options = options;
    this.#query = query;
    this.#killAfterMs = killAfterMs;
  }

  start(task) {
    if (this.#run) throw new Error('Agent already started');
    this.#event('registered', { name: this.name, role: this.role });
    this.#launch(task);
  }

  /** Runs a command once per id. A repeated id returns the first report. */
  async command({ id, type, text, role }) {
    if (this.#commands.has(id)) return this.#commands.get(id);
    this.#report(id, 'received', { type });
    const handlers = {
      instruct: () => this.#instruct(id, text),
      pause: () => this.#pause(id),
      resume: () => this.#resume(id),
      set_role: () => this.#setRole(id, role),
      stop: () => this.#stop(id),
    };
    if (!Object.hasOwn(handlers, type)) return this.#report(id, 'refused', { reason: 'unknown command' });
    if (!this.#run || this.#run.ending) return this.#report(id, 'refused', { reason: 'agent is not running' });
    await handlers[type]();
    return this.#commands.get(id);
  }

  // Commands

  #instruct(id, text) {
    if (typeof text !== 'string' || !text.trim()) return this.#report(id, 'refused', { reason: 'empty instruction' });
    const uuid = randomUUID();
    this.#unread.set(uuid, id);
    this.#run.send(text, uuid); // reported as applied when Claude Code replays this uuid
  }

  #pause(id) {
    if (this.#gate) return this.#report(id, 'refused', { reason: 'already paused' });
    // Between turns nothing runs, but a new instruction must still hit the gate.
    this.#closeGate(id);
    if (this.status === 'idle') this.#hold();
  }

  #resume(id) {
    if (!this.#gate) return this.#report(id, 'refused', { reason: 'not paused' });
    const { commandId, held, before } = this.#gate;
    if (!held) this.#report(commandId, 'refused', { reason: 'resumed before it took effect' });
    this.#openGate();
    this.#setStatus(before);
    this.#report(id, 'applied');
  }

  // Sent as a message, because its receipt is real. Restarting with a new system prompt was tried:
  // the agent kept its old role, and the tool call held during the restart was lost.
  #setRole(id, role) {
    if (typeof role !== 'string' || !role.trim()) return this.#report(id, 'refused', { reason: 'empty role' });
    const uuid = randomUUID();
    this.#unread.set(uuid, id);
    this.#newRoles.set(id, role);
    // An idle agent only takes note of it; it doesn't start working.
    this.#run.send(`Your role has changed. It replaces any earlier role. New role: ${role}`, uuid, this.status !== 'idle');
  }

  async #stop(id) {
    await this.#end();
    this.#setStatus('stopped');
    this.#event('stopped');
    this.#report(id, 'applied');
  }

  // Pause gate: every tool call passes through a PreToolUse hook, including pre-approved ones.

  #closeGate(commandId) {
    const gate = { commandId, held: false, waiting: 0, before: this.status };
    gate.opened = new Promise((r) => (gate.open = r));
    this.#gate = gate;
  }

  #openGate() {
    this.#gate?.open();
    this.#gate = null;
  }

  // Parallel tool calls: one can wait here while another still runs. That is not a safe point yet.
  #holdIfQuiet() {
    if (this.#gate?.waiting && !this.#running.size) this.#hold();
  }

  #hold() {
    const gate = this.#gate;
    if (gate.held) return;
    gate.held = true;
    this.#setStatus('paused');
    this.#report(gate.commandId, 'applied');
  }

  #beforeTool = async ({ tool_name }, toolUseId, { signal } = {}) => {
    while (this.#gate) {
      this.#gate.waiting++;
      this.#holdIfQuiet();
      await Promise.race([this.#gate.opened, new Promise((r) => signal?.addEventListener('abort', r, { once: true }))]);
      if (signal?.aborted) return {};
    }
    // A subagent's own calls are tracked one by one; the call that started it stays open throughout.
    if (toolUseId && !['Agent', 'Task'].includes(tool_name)) this.#running.add(toolUseId);
    return {}; // no opinion: the agent's own permission rules still decide
  };

  // Process

  #launch(prompt) {
    const inbox = [];
    let wake = () => {};
    const run = { ending: false, child: null };
    run.send = (text, uuid = randomUUID(), startTurn = true) => {
      inbox.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, uuid, priority: 'next', client_composed: true, ...(!startTurn && { shouldQuery: false }) });
      wake();
    };
    run.stopInput = () => { run.closed = true; wake(); };
    async function* input() {
      while (!run.closed) {
        while (inbox.length) yield inbox.shift();
        if (!run.closed) await new Promise((r) => (wake = r));
      }
    }

    const { hooks = {}, extraArgs = {}, ...rest } = this.#options;
    this.#run = run;
    run.send(prompt);
    this.#setStatus('working');
    run.stream = this.#query({
      prompt: input(),
      options: {
        ...rest,
        systemPrompt: { type: 'preset', preset: 'claude_code', append: this.role && `Your starting role: ${this.role}\nA later message may give you a new role. The latest one counts.` },
        // Makes Claude Code send each message back at the moment it reads it.
        extraArgs: { ...extraArgs, 'replay-user-messages': null },
        hooks: {
          ...hooks,
          PreToolUse: [...(hooks.PreToolUse ?? []), { hooks: [this.#beforeTool], timeout: MAX_PAUSE_SECONDS, onFailure: 'block' }],
        },
        spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
          // Own process group, so stopping also reaches commands the agent started.
          run.child = spawn(command, args, { cwd, env, signal, stdio: ['pipe', 'pipe', 'ignore'], detached: true });
          run.exited = new Promise((r) => { run.child.once('exit', r); run.child.once('error', r); });
          return run.child;
        },
      },
    });
    this.#read(run);
  }

  async #read(run) {
    let error;
    try {
      for await (const message of run.stream) this.#onMessage(run, message);
    } catch (e) {
      error = e;
    }
    if (run.ending) return;
    // Nobody asked for this: Claude Code exited on its own.
    run.ending = true;
    this.#abandon();
    this.#setStatus('failed');
    this.#event('failed', { reason: error?.message ?? 'Claude Code exited' });
  }

  async #end() {
    const run = this.#run;
    run.ending = true;
    run.stopInput();
    run.stream.close();
    if (run.exited) {
      const group = (signal) => { try { process.kill(-run.child.pid, signal); } catch {} };
      group('SIGTERM');
      const timer = setTimeout(() => group('SIGKILL'), this.#killAfterMs);
      await run.exited;
      clearTimeout(timer);
      group('SIGKILL'); // anything the agent started that ignored SIGTERM
    }
    this.#abandon();
  }

  #abandon() {
    this.#running.clear();
    const reason = 'agent ended before confirming';
    for (const id of this.#unread.values()) this.#report(id, 'unknown', { reason });
    this.#unread.clear();
    this.#newRoles.clear();
    if (this.#gate && !this.#gate.held) this.#report(this.#gate.commandId, 'refused', { reason });
    this.#openGate();
  }

  #onMessage(run, message) {
    if (run.ending) return;
    if (message.type === 'user' && Array.isArray(message.message?.content)) {
      for (const block of message.message.content) {
        if (block.type === 'tool_result') this.#running.delete(block.tool_use_id);
      }
      this.#holdIfQuiet();
    }
    if (message.parent_tool_use_id) return;
    if (message.session_id) this.sessionId = message.session_id;

    if (message.type === 'user' && message.isReplay) {
      const id = this.#unread.get(message.uuid);
      if (!id) return;
      this.#unread.delete(message.uuid);
      if (this.#newRoles.has(id)) {
        this.role = this.#newRoles.get(id);
        this.#newRoles.delete(id);
        this.#event('role', { role: this.role });
      } else if (this.#gate) {
        this.#gate.before = 'working';
      } else {
        this.#setStatus('working');
      }
      this.#report(id, 'applied');
    } else if (message.type === 'assistant') {
      for (const block of message.message.content) {
        if (block.type === 'text') this.#event('message', { text: block.text });
        // Tool name only: inputs and outputs can hold secrets.
        if (block.type === 'tool_use') this.#event('step', { tool: block.name });
      }
    } else if (message.type === 'result') {
      if ((this.#gate?.before ?? this.status) === 'idle') return; // only took note of a role
      const ok = message.subtype === 'success' && !message.is_error;
      this.#event(ok ? 'finished' : 'failed', ok ? {} : { reason: message.subtype });
      if (this.#gate) {
        this.#gate.before = 'idle';
        this.#hold();
      } else {
        this.#setStatus('idle');
      }
    }
  }

  // Output

  #setStatus(status) {
    if (status === this.status) return;
    this.status = status;
    this.#event('status', { status });
  }

  #event(type, data = {}) {
    this.emit('event', { seq: ++this.#seq, at: new Date().toISOString(), agent: this.id, type, ...data });
  }

  #report(id, state, extra = {}) {
    const report = { ...this.#commands.get(id), id, agent: this.id, state, at: new Date().toISOString(), ...extra };
    this.#commands.set(id, report);
    this.emit('command', report);
    return report;
  }
}
