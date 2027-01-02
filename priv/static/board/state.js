// What the board knows, worked out from the session's log. No drawing and no network here.

export const COLUMNS = [
  { id: 'ready', title: 'Ready' },
  { id: 'working', title: 'Working' },
  { id: 'asking', title: 'Needs an answer' },
  { id: 'paused', title: 'Paused' },
  { id: 'ended', title: 'Ended' },
];

export function columnOf(agent) {
  if (agent.ended) return 'ended';
  return { working: 'working', waiting: 'asking', paused: 'paused' }[agent.status] ?? 'ready';
}

/** Commands on their way. The others have reached an end state. */
export const isOpen = (state) => state === 'sent' || state === 'received';

export class Session {
  head = 0;
  agents = new Map(); // id -> fields from the server plus: log, last, question
  commands = new Map(); // id -> { id, type, data, by, at, states: Map(agent id -> { state, reason, by, at }) }
  people = [];
  guests = 0; // people with a watch-only link
  you = { id: '', role: 'viewer' };

  get canCommand() { return this.you.role !== 'viewer'; }

  /** A reply to joining or catching up: the agents as they are now, and history to show. */
  page({ agents, people, guests = 0, you, entries, head }) {
    this.people = people;
    this.guests = guests;
    this.you = you;
    for (const entry of entries) if (entry.seq === this.head + 1) this.#read(entry);
    if (this.head === head) for (const agent of agents) Object.assign(this.#agent(agent.id), agent);
  }

  /** A new entry. Returns false if one before it is missing. */
  entry(entry) {
    if (entry.seq <= this.head) return true;
    if (entry.seq !== this.head + 1) return false;
    this.#read(entry);
    return true;
  }

  /** The commands for one agent, newest first. */
  commandsFor(id) {
    return [...this.commands.values()].filter((c) => c.states.has(id)).reverse();
  }

  #agent(id) {
    if (!this.agents.has(id)) this.agents.set(id, { id, name: '', status: 'idle', can: [], online: false, ended: false, log: [], last: null, question: null });
    return this.agents.get(id);
  }

  #read(entry) {
    this.head = entry.seq;
    const { type, data, at } = entry;
    if (type === 'command') return this.#readCommand(entry);
    if (!entry.agent) return;
    const agent = this.#agent(entry.agent);
    agent.log.push(entry);
    if (entry.by.kind === 'connector') { agent.last_seen = at; agent.online = !agent.ended; }

    if (type === 'registered') {
      const { name, role, instructions, task, status = 'idle', can = [] } = data;
      Object.assign(agent, { name, role, instructions, task, status, can, online: true });
    } else if (type === 'status') {
      agent.status = data.status;
      if (data.status === 'stopped' || data.ended) Object.assign(agent, { ended: true, online: false, question: null });
    } else if (type === 'changed') for (const key of ['role', 'instructions', 'task']) { if (data[key]) agent[key] = data[key]; }
    else if (type === 'agent_online') agent.online = true;
    else if (type === 'agent_offline') agent.online = false;
    else if (type === 'needs_input') agent.question = { ...data, at };
    else if (type === 'input_closed' && agent.question?.request_id === data.request_id) agent.question = null;
    if (['step', 'message', 'finding', 'failed'].includes(type)) agent.last = entry;
  }

  #readCommand(entry) {
    const { command: id, state, reason } = entry.data;
    if (!entry.agent) {
      // The first entry of a command, or a refused attempt, which reaches nobody
      const states = new Map((entry.data.agents ?? []).map((agent) => [agent, { state: 'sent', by: entry.by, at: entry.at }]));
      if (!states.size) return;
      const command = { id, type: entry.data.type, data: entry.data.data, by: entry.by, at: entry.at, expires_at: entry.data.expires_at, states };
      this.commands.set(id, command);
      for (const agent of states.keys()) this.#agent(agent).log.push({ ...entry, command });
      return;
    }
    const command = this.commands.get(id);
    if (!command) return;
    command.states.set(entry.agent, { state, reason, by: entry.by, at: entry.at });
    const agent = this.#agent(entry.agent);
    if (command.type === 'answer' && state === 'applied' && agent.question?.request_id === command.data.request_id) agent.question = null;
  }
}

/** An answer to this question that is on its way, or may have arrived. */
export function answerFor(session, agent) {
  if (!agent.question) return null;
  return session.commandsFor(agent.id).find((c) => c.type === 'answer' && c.data.request_id === agent.question.request_id && ['sent', 'received', 'unknown'].includes(c.states.get(agent.id).state)) ?? null;
}

/** What you can ask of an agent right now, in menu order. */
export function actionsFor(agent) {
  if (agent.ended) return [];
  return ['assign_task', 'set_role', agent.status === 'paused' ? 'resume' : 'pause', 'stop'].filter((type) => agent.can.includes(type));
}

/**
 * What dropping a card on a column asks for: { type }, or { why } if a person can't cause that.
 * It only ever sends a command. The card moves when the agent really changes.
 */
export function drop(agent, column) {
  const from = columnOf(agent);
  if (from === column) return {};
  if (agent.ended) return { why: `${agent.name} has ended. Start a new agent instead.` };
  const type = {
    paused: 'pause',
    ended: 'stop',
    working: { paused: 'resume', ready: 'assign_task' }[from],
  }[column];
  if (type) return agent.can.includes(type) ? { type } : { why: `${agent.name} doesn't support that.` };
  if (column === 'asking') return { why: 'Only the agent can ask for an answer.' };
  if (column === 'working') return { why: `${agent.name} carries on once someone answers.` };
  return { why: `${agent.name} becomes ready when the task is finished.` };
}

const APPLIED = { instruct: 'read', assign_task: 'read', set_role: 'read', answer: 'answered', pause: 'paused', resume: 'resumed', stop: 'stopped' };
const REASONS = {
  agent_ended: 'the agent had ended', already_answered: 'someone answered first', not_found: 'the question was withdrawn',
  unsupported: "this agent can't do that", wrong_state: 'it was not in the right state', too_large: 'too long to approve unseen',
  invalid: 'the answer did not fit the question', connector_away: 'its computer was away too long', expired: 'it was too late',
};

/** The state of a command in words. Never says more than the server has confirmed. */
export function stateText(type, { state, reason }) {
  const why = reason ? REASONS[reason] ?? reason : '';
  switch (state) {
    case 'sent': return 'waiting for the agent';
    case 'received': return 'delivered, not confirmed yet';
    case 'applied': return APPLIED[type] ?? 'done';
    case 'refused': return why ? `did not run: ${why}` : 'did not run';
    case 'expired': return 'expired, never ran';
    default: return why ? `may or may not have run: ${why}` : 'may or may not have run';
  }
}

export function commandText({ type, data }) {
  switch (type) {
    case 'instruct': return data.text;
    case 'assign_task': return `New task: ${data.task}`;
    case 'set_role': return `New role: ${data.role}${data.instructions ? `. ${data.instructions}` : ''}`;
    case 'answer': return `Answer: ${[{ allow: 'Allow', deny: 'Refuse' }[data.choice] ?? data.choice, data.text].filter(Boolean).join('. ')}`;
    default: return { pause: 'Pause', resume: 'Resume', stop: 'Stop' }[type] ?? type;
  }
}

/** One line of the timeline, or null for entries that say nothing new. */
export function entryText({ type, data }) {
  switch (type) {
    case 'registered': return 'Joined the session';
    case 'step': return data.skipped ? `${data.summary} (${data.skipped} steps before this were not recorded)` : data.summary;
    case 'message': case 'finding': return data.text;
    case 'needs_input': return `Asked: ${data.prompt}`;
    case 'input_closed': return 'The question no longer needs an answer';
    case 'changed': return data.task ? `Took on the task: ${data.task}` : `Took on the role: ${data.role ?? data.instructions}`;
    case 'finished': return data.summary ?? 'Finished the task';
    case 'failed': return `Failed: ${data.reason}`;
    case 'agent_online': return 'Back online';
    case 'agent_offline': return 'Went offline';
    case 'status': return data.ended || data.status === 'stopped' ? 'Ended' : { paused: 'Paused', working: 'Working', waiting: 'Waiting for an answer' }[data.status] ?? null;
    default: return null;
  }
}
