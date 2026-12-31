// Runs one Claude Code agent and lets a caller watch and steer it.
// Knows nothing about the server: connector.js passes its events on and hands it commands.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { basename } from 'node:path';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { brief, clean, redact } from './private.js';

const KILL_AFTER_MS = 8_000;
// Longest pause. When a hook times out Claude Code blocks the tool call, it does not run it.
const MAX_PAUSE_SECONDS = 24 * 60 * 60;

/** The commands this agent supports. */
export const CAN = ['instruct', 'assign_task', 'set_role', 'answer', 'pause', 'resume', 'stop'];

/**
 * Emits 'event' ({ type, data }), 'command' ({ id, state, reason }) and 'process' (pid).
 * Event types, statuses and command states are those of docs/protocol.md.
 *
 *   applied  Claude Code confirmed it. For an instruction this means the agent has read it,
 *            not that it obeyed.
 *   unknown  the process ended before confirming. Never retried automatically.
 */
export class Agent extends EventEmitter {
  status = 'idle';
  ended = false;

  #phase = 'idle'; // the status without pauses and questions: idle, working, done or failed
  #commands = new Map(); // command id -> latest report
  #unread = new Map(); // message uuid -> { id, onRead }
  #run = null;
  #gate = null; // set while pausing or paused
  #running = new Set(); // tool calls let through that have not returned yet
  #questions = new Map(); // request id -> what a person has to answer
  #options;
  #query;
  #killAfterMs;

  constructor({ id = randomUUID(), name, role = '', instructions = '', task = '', options = {}, query = sdkQuery, killAfterMs = KILL_AFTER_MS }) {
    super();
    Object.assign(this, { id, name, role, instructions, task });
    this.#options = options;
    this.#query = query;
    this.#killAfterMs = killAfterMs;
  }

  start() {
    if (this.#run) throw new Error('Agent already started');
    const { name, role, instructions, task } = this;
    this.#event('registered', { name, role, instructions, task, status: 'idle', can: CAN });
    this.#launch();
  }

  /** Runs a command once per id. A repeated id returns the first report. */
  async command({ id, type, data = {} }) {
    if (this.#commands.has(id)) return this.#commands.get(id);
    this.#report(id, 'received');
    const handlers = {
      instruct: () => this.#say(id, data.text, data.text, () => this.#setPhase('working')),
      assign_task: () => this.#assignTask(id, data),
      set_role: () => this.#setRole(id, data),
      answer: () => this.#answer(id, data),
      pause: () => this.#pause(id),
      resume: () => this.#resume(id),
      stop: () => this.#stop(id),
    };
    if (!Object.hasOwn(handlers, type)) return this.#report(id, 'refused', 'unsupported');
    if (!this.#run || this.#run.ending) return this.#report(id, 'refused', 'agent_ended');
    await handlers[type]();
    return this.#commands.get(id);
  }

  /** Ends the agent because the connector is closing, not because someone asked for it. */
  async close(reason) {
    if (!this.#run || this.#run.ending) return;
    await this.#end();
    this.#fail(reason);
  }

  // Commands

  /** Puts a message in the agent's conversation. Applied when Claude Code sends it back as read. */
  #say(id, required, text, onRead, startTurn = true) {
    if (typeof required !== 'string' || !required.trim()) return this.#report(id, 'refused', 'invalid');
    const uuid = randomUUID();
    this.#unread.set(uuid, { id, onRead });
    this.#run.send(text, uuid, startTurn);
  }

  #assignTask(id, { task }) {
    this.#say(id, task, `Your new task: ${task}`, () => {
      this.task = task;
      this.#event('changed', { task });
      this.#setPhase('working');
    });
  }

  // Sent as a message, because its receipt is real. Restarting with a new system prompt was tried:
  // the agent kept its old role, and the tool call held during the restart was lost.
  #setRole(id, { role, instructions }) {
    const text = ['Your role has changed. It replaces any earlier role.', `New role: ${role}`, instructions].filter(Boolean).join('\n');
    this.#say(id, role, text, () => {
      // Old instructions no longer count, and the protocol has no empty value to say so
      this.#event('changed', { role, instructions: instructions || (this.instructions && 'None') });
      Object.assign(this, { role, instructions });
    }, this.#phase === 'working'); // an idle agent only takes note of it
  }

  #pause(id) {
    if (this.#gate) return this.#report(id, 'refused', 'wrong_state');
    const gate = { commandId: id, held: false, waiting: 0 };
    gate.opened = new Promise((r) => (gate.open = r));
    this.#gate = gate;
    this.#holdIfQuiet();
  }

  #resume(id) {
    if (!this.#gate) return this.#report(id, 'refused', 'wrong_state');
    if (!this.#gate.held) this.#report(this.#gate.commandId, 'refused', 'resumed before it took effect');
    this.#openGate();
    this.#refresh();
    this.#report(id, 'applied');
  }

  async #stop(id) {
    await this.#end();
    this.ended = true;
    this.status = 'stopped';
    this.#event('status', { status: 'stopped' });
    this.#report(id, 'applied');
  }

  // Pause gate: every tool call passes through a PreToolUse hook, including pre-approved ones.

  #openGate() {
    this.#gate?.open();
    this.#gate = null;
  }

  // A safe point: between turns, or every open tool call is waiting here or for a person.
  #holdIfQuiet() {
    const gate = this.#gate;
    if (!gate || gate.held || this.#running.size) return;
    if (this.#phase === 'working' && !gate.waiting && !this.#questions.size) return;
    gate.held = true;
    this.#refresh();
    this.#report(gate.commandId, 'applied');
  }

  /** Waits until nobody holds the agent. False if the call was cancelled meanwhile. */
  async #pass(signal) {
    while (this.#gate) {
      const gate = this.#gate;
      gate.waiting++;
      this.#holdIfQuiet();
      await Promise.race([gate.opened, aborted(signal)]);
      gate.waiting--;
      if (signal?.aborted) return false;
    }
    return !signal?.aborted;
  }

  #beforeTool = async ({ tool_name }, toolUseId, { signal } = {}) => {
    if (!await this.#pass(signal)) return {};
    // A subagent's own calls are tracked one by one; the call that started it stays open throughout.
    if (toolUseId && !['Agent', 'Task'].includes(tool_name)) this.#running.add(toolUseId);
    return {}; // no opinion: the agent's own permission rules still decide
  };

  // Questions. Claude Code only asks when its own rules don't already allow or forbid the call.

  #canUseTool = async (tool, input, { signal, toolUseID, title, decisionReason } = {}) => {
    this.#running.delete(toolUseID); // it waits for a person, so it isn't running
    let result;
    if (tool === 'AskUserQuestion') {
      const answers = {};
      for (const { question, options = [], multiSelect } of input.questions) {
        const lines = options.map((o) => `- ${o.label}: ${o.description}`);
        if (multiSelect) lines.push('More than one can be chosen. Send them as text.');
        const reply = await this.#ask({ kind: 'question', prompt: [question, ...lines].join('\n'), choices: options.map((o) => redact(o.label)) }, signal);
        if (!reply) break;
        const chosen = options.find((o) => redact(o.label) === reply.choice)?.label ?? reply.choice;
        answers[question] = [chosen, reply.text].filter(Boolean).join('. ');
      }
      if (Object.keys(answers).length === input.questions.length) result = { behavior: 'allow', updatedInput: { ...input, answers } };
    } else {
      const reply = await this.#ask({ kind: 'permission', prompt: describe(tool, input, title, decisionReason), choices: ['allow', 'deny'] }, signal);
      // Covers this one call. The rules that would allow later calls are never passed on.
      if (reply?.choice === 'allow') result = { behavior: 'allow', updatedInput: input };
      else if (reply) result = { behavior: 'deny', message: reply.text || 'A person refused this.' };
    }
    if (result?.behavior === 'allow') this.#running.add(toolUseID);
    return result ?? { behavior: 'deny', message: 'Nobody answered.' };
  };

  /** Resolves to the answer once the agent may have it, or null if it is no longer needed. */
  async #ask(data, signal) {
    if (this.#run.ending || signal?.aborted) return null;
    const requestId = randomUUID();
    const sent = clean(data);
    const question = { kind: data.kind, truncated: sent.truncated, commandId: null };
    const answered = new Promise((r) => (question.resolve = r));
    this.#questions.set(requestId, question);
    this.#event('needs_input', { request_id: requestId, ...sent });
    this.#holdIfQuiet();
    this.#refresh();

    const reply = await Promise.race([answered, aborted(signal)]);
    if (reply && await this.#pass(signal) && !this.#run.ending) {
      this.#questions.delete(requestId);
      this.#refresh();
      this.#report(question.commandId, 'applied');
      return reply;
    }
    this.#dropQuestion(requestId, 'withdrawn');
    this.#refresh();
    return null;
  }

  #answer(id, { request_id, choice, text }) {
    const question = this.#questions.get(request_id);
    if (!question) return this.#report(id, 'refused', 'not_found');
    if (question.commandId) return this.#report(id, 'refused', 'already_answered');
    if (question.kind === 'permission') {
      if (!['allow', 'deny'].includes(choice)) return this.#report(id, 'refused', 'invalid');
      // Nobody can approve what they couldn't see
      if (choice === 'allow' && question.truncated) return this.#report(id, 'refused', 'too_large');
    }
    question.commandId = id;
    question.resolve({ choice, text });
  }

  #dropQuestion(requestId, reason) {
    const question = this.#questions.get(requestId);
    if (!question) return;
    this.#questions.delete(requestId);
    if (question.commandId) this.#report(question.commandId, 'refused', 'not_found');
    this.#event('input_closed', { request_id: requestId, reason });
    question.resolve(null);
  }

  // Process

  #launch() {
    const inbox = [];
    let wake = () => {};
    const run = { ending: false, child: null, errors: '' };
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
    if (this.task) {
      run.send(this.task);
      this.#setPhase('working');
    }
    run.stream = this.#query({
      prompt: input(),
      options: {
        ...rest,
        systemPrompt: { type: 'preset', preset: 'claude_code', append: this.role && [`Your starting role: ${this.role}`, this.instructions, 'A later message may give you a new role. The latest one counts.'].filter(Boolean).join('\n') },
        canUseTool: this.#canUseTool,
        // Makes Claude Code send each message back at the moment it reads it.
        extraArgs: { ...extraArgs, 'replay-user-messages': null },
        hooks: {
          ...hooks,
          PreToolUse: [...(hooks.PreToolUse ?? []), { hooks: [this.#beforeTool], timeout: MAX_PAUSE_SECONDS, onFailure: 'block' }],
        },
        spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
          // Own process group, so stopping also reaches commands the agent started.
          run.child = spawn(command, args, { cwd, env, signal, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
          run.child.stderr.on('data', (chunk) => { run.errors = (run.errors + chunk).slice(-2_000); });
          if (run.child.pid) this.emit('process', run.child.pid);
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
    await this.#end();
    this.#fail([error?.message ?? 'Claude Code exited', run.errors.trim()].filter(Boolean).join('\n'));
  }

  #fail(reason) {
    this.#event('failed', { reason });
    this.ended = true;
    this.status = 'failed';
    this.#event('status', { status: 'failed', ended: true });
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
    // The agent was given these. Whether it read them, nobody knows.
    for (const { id } of this.#unread.values()) this.#report(id, 'unknown', 'agent_ended');
    this.#unread.clear();
    for (const id of [...this.#questions.keys()]) this.#dropQuestion(id, 'agent_ended');
    if (this.#gate && !this.#gate.held) this.#report(this.#gate.commandId, 'refused', 'agent_ended');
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

    if (message.type === 'user' && message.isReplay) {
      const read = this.#unread.get(message.uuid);
      if (!read) return;
      this.#unread.delete(message.uuid);
      read.onRead();
      this.#report(read.id, 'applied');
    } else if (message.type === 'assistant') {
      for (const block of message.message.content) {
        if (block.type === 'text' && block.text.trim()) this.#event('message', { text: block.text });
        if (block.type === 'tool_use' && block.name !== 'AskUserQuestion') this.#event('step', { tool: block.name, summary: summarise(block) });
      }
    } else if (message.type === 'result') {
      if (this.#phase !== 'working') return; // only took note of a role
      const ok = message.subtype === 'success' && !message.is_error;
      this.#event(ok ? 'finished' : 'failed', ok ? {} : { reason: message.is_error && message.result ? message.result : message.subtype });
      this.#setPhase(ok ? 'done' : 'failed');
      this.#holdIfQuiet();
    }
  }

  // Output

  #setPhase(phase) {
    this.#phase = phase;
    this.#refresh();
  }

  #refresh() {
    if (this.#run?.ending) return;
    const open = [...this.#questions.values()].some((q) => !q.commandId);
    const status = this.#gate?.held ? 'paused' : open ? 'waiting' : this.#phase;
    if (status === this.status) return;
    this.status = status;
    this.#event('status', { status });
  }

  #event(type, data) {
    this.emit('event', { type, data: clean(data) });
  }

  #report(id, state, reason) {
    const report = { id, state, ...(reason && { reason }) };
    this.#commands.set(id, report);
    this.emit('command', report);
    return report;
  }
}

const aborted = (signal) => new Promise((resolve) => {
  if (signal?.aborted) resolve(null);
  signal?.addEventListener('abort', () => resolve(null), { once: true });
});

/** Everything the agent wants to do, so a person can judge it. */
function describe(tool, input, title, reason) {
  const fields = Object.entries(input).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
  return [title ?? `Claude wants to use ${tool}`, ...fields, reason && `Why it asks: ${reason}`].filter(Boolean).join('\n');
}

/** What a step was about, without its input: that can hold private data. */
function summarise({ name, input = {} }) {
  const file = input.file_path ?? input.notebook_path;
  if (typeof file === 'string') return brief(`${name} ${basename(file)}`);
  if (typeof input.description === 'string' && input.description.trim()) return brief(input.description);
  return brief(`Used ${name}`);
}
