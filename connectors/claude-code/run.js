// Starts the agents in a config file and connects them to an Ayno session. See README.md.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const fail = (message) => { console.error(message); process.exit(1); };
const say = (...words) => console.log(new Date().toLocaleTimeString(), ...words);

// Out of the environment before anything starts, so the agents can't read it
const key = process.env.AYNO_CONNECTOR_KEY;
delete process.env.AYNO_CONNECTOR_KEY;
if (!key) fail('Set AYNO_CONNECTOR_KEY to a connector key of your workspace');
if (!process.argv[2]) fail('Usage: AYNO_CONNECTOR_KEY=... node run.js agents.json');

let config;
try { config = JSON.parse(readFileSync(process.argv[2], 'utf8')); } catch (error) { fail(`Can't read ${process.argv[2]}: ${error.message}`); }
const { url, app, session, agents } = config;
if (![url, app, session].every((v) => typeof v === 'string' && v) || !Array.isArray(agents) || !agents.length) fail('The config needs url, app, session and at least one agent');

const folders = new Set();
for (const agent of agents) {
  const { name, role = '', cwd } = agent;
  if (typeof name !== 'string' || !name || name.length > 64 || role.length > 64) fail('Every agent needs a name. Names and roles can be up to 64 characters');
  try { agent.cwd = realpathSync(cwd); } catch { fail(`${name}: cwd must be an existing folder`); }
  if (folders.has(agent.cwd)) fail(`${name}: another agent already works in ${agent.cwd}. Give each one its own, for example with git worktree`);
  folders.add(agent.cwd);
}

let claude = process.env.CLAUDE_PATH;
try { claude ??= execFileSync('which', ['claude'], { encoding: 'utf8' }).trim(); } catch { fail('Claude Code is not installed, or set CLAUDE_PATH'); }

// Loaded late: they read the environment
const { Connector } = await import('./connector.js');
const { Journal } = await import('./journal.js');
const { Link } = await import('./link.js');

const place = createHash('sha256').update([url, app, session, key].join('\n')).digest('hex').slice(0, 16);
let connector, link, journal;
try {
  link = new Link({ url, app, session, key, alive: () => connector.alive() });
  journal = new Journal(join(process.env.AYNO_HOME ?? join(homedir(), '.ayno'), place));
  connector = new Connector({ journal, link });
} catch (error) { fail(error.message); }

let last, connected = false;
const problem = ({ code, message }) => {
  if (message !== last) say(`${message} (${code})`);
  last = message;
  // Before the agents have started there is nothing to lose
  if (!connected && ['not_allowed', 'not_found', 'unsupported_version'].includes(code)) quit(1);
};
link.on('problem', problem);
connector.on('problem', problem);
link.on('down', () => say('Connection lost, trying again. The agents carry on.'));

let quitting = false;
async function quit(code = 0) {
  if (quitting) return;
  quitting = true;
  await connector.close('the connector was closed');
  if (!connector.settled) say('Not everything reached the server. The rest is sent when you start this again.');
  journal.close();
  process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => quit());

link.once('up', () => {
  connected = true;
  for (const { name, role, instructions, task, cwd, model } of agents) {
    const agent = connector.add({ name, role, instructions, task, options: { cwd, model, pathToClaudeCodeExecutable: claude, ...config.options } });
    say(`${name} started`);
    agent.on('event', ({ type, data }) => { if (type === 'status') say(`${name}: ${data.status}`); });
  }
  setInterval(() => { if (!connector.alive().length && connector.settled) quit(); }, 500);
});
link.on('up', () => { last = null; say('Connected'); });
link.run();
