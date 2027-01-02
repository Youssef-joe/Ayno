// Everything needed to watch one agent: a server in Docker, a session, a key and a sign-in link.
// Then run.js takes over. Used through ./ayno in the main folder.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HELP = `Usage:
  ./ayno [folder] [task]   Start an agent in a folder (this one if left out) and open the board
  ./ayno link [folder]     Print a new sign-in link for a folder's board
  ./ayno stop              Stop the server. Sessions are kept

Options:
  --name <name>    What the agent is called (build-1)
  --model <model>  Which model it uses, such as haiku
  --no-open        Don't open the browser

To use a server that is already running, set AYNO_URL, AYNO_APP and AYNO_API_KEY.`;
const PERSON = 'you';
const fail = (message) => { console.error(message); process.exit(1); };

let args;
try {
  args = parseArgs({ allowPositionals: true, options: { name: { type: 'string', default: 'build-1' }, model: { type: 'string' }, 'no-open': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
} catch (error) { fail(`${error.message}\n\n${HELP}`); }
const { values: options, positionals } = args;
if (options.help) { console.log(HELP); process.exit(); }
const action = ['link', 'stop'].includes(positionals[0]) ? positionals.shift() : 'start';
if (positionals.length > 2) fail(`Put the task in quotes, so it stays one piece.\n\n${HELP}`);
const [where = '.', task = ''] = positionals;

// Keys and sessions, readable only by this user
const home = process.env.AYNO_HOME ?? join(homedir(), '.ayno'), file = join(home, 'start.json');
mkdirSync(home, { recursive: true, mode: 0o700 });
const write = (path, text) => { writeFileSync(`${path}.new`, text, { mode: 0o600 }); renameSync(`${path}.new`, path); };
const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const save = () => write(file, JSON.stringify(saved, null, 2));
const secret = () => randomBytes(48).toString('base64url');
saved.server ??= { SECRET_KEY_BASE: secret(), JWT_SECRET: secret(), AYNO_API_KEY: secret() };
saved.port ??= 4000;
save();

// Out of the environment before the agent starts
const given = { url: process.env.AYNO_URL, app: process.env.AYNO_APP ?? 'ayno', key: process.env.AYNO_API_KEY };
delete process.env.AYNO_API_KEY;
if (given.url && !given.key) fail('AYNO_URL also needs AYNO_API_KEY');
const server = given.url ? { ...given, url: given.url.replace(/\/+$/, '') } : { app: 'ayno', key: saved.server.AYNO_API_KEY, get url() { return `http://localhost:${saved.port}`; } };

const compose = (...command) => spawnSync('docker', ['compose', '-f', fileURLToPath(new URL('./compose.yml', import.meta.url)), ...command], { stdio: 'inherit', env: { ...process.env, ...saved.server, AYNO_PORT: String(saved.port) } });

if (action === 'stop') {
  if (given.url) fail('That server was not started by this command, so it is left alone');
  process.exit(compose('down').status ?? 1);
}

let folder;
try { folder = realpathSync(where); } catch { fail(`There is no folder ${where}`); }
if (!statSync(folder).isDirectory()) fail(`${where} is not a folder`);

/** Calls the server. Returns { status, body }, with status 0 if it can't be reached. */
async function call(method, path, body) {
  try {
    const response = await fetch(`${server.url}/apps/${encodeURIComponent(server.app)}${path}`, { method, headers: { 'x-api-key': server.key, 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    return { status: response.status, body: await response.json().catch(() => null) };
  } catch { return { status: 0 }; }
}
async function must(...request) {
  const { status, body } = await call(...request);
  if (status < 200 || status > 299) fail(status ? `The server answered ${status}: ${body?.error ?? 'no reason given'}` : `Can't reach ${server.url}`);
  return body;
}
const isUp = async () => (await call('GET', '/agents/sessions')).status === 200;
// On every address, because macOS lets two programs share a port when only one of them names an address
const canListen = (port, host) => new Promise((resolve) => {
  const probe = createServer().once('error', ({ code }) => resolve(code !== 'EADDRINUSE')).listen(port, host, () => probe.close(() => resolve(true)));
});
const isFree = async (port) => (await canListen(port, '127.0.0.1')) && (await canListen(port, '::1')) && canListen(port);

async function startServer() {
  if (spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }).status !== 0) fail('Ayno runs its server in Docker. Install it from https://docs.docker.com/get-docker');
  if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) fail('Docker is installed but not running. Start it and try again.');
  console.log('Starting the Ayno server. The first time, this downloads about 400 MB and builds it, which takes a few minutes.');
  compose('down'); // frees the port if an older one is half up
  for (let n = 0; !(await isFree(saved.port)); n++) { if (n === 50) fail('No free port found'); saved.port++; }
  save();
  if (compose('up', '--build', '--wait').status !== 0) fail('The server did not start. The lines above say why.');
  if (!(await isUp())) fail(`The server started but does not answer at ${server.url}`);
}

if (action === 'start') {
  const claude = process.env.CLAUDE_PATH ?? 'claude';
  try { execFileSync(claude, ['--version'], { stdio: 'ignore' }); } catch { fail('Claude Code is not installed: https://code.claude.com/docs'); }
}
if (!(await isUp())) {
  if (given.url) fail(`${server.url} does not answer, or does not accept AYNO_APP and AYNO_API_KEY`);
  if (action === 'link') fail('The server is not running. Start an agent first: ./ayno [folder] [task]');
  await startServer();
}

// One session per folder, so what an earlier run could not send still arrives
const places = ((saved.places ??= {})[`${server.url} ${server.app}`] ??= { sessions: {} });
const { sessions } = await must('GET', '/agents/sessions');
if (!sessions.some((s) => s.id === places.sessions[folder])) {
  if (action === 'link') fail('This folder has no board yet. Start an agent first: ./ayno [folder] [task]');
  places.sessions[folder] = (await must('POST', '/agents/sessions', { name: basename(folder).slice(0, 64) || 'Agents' })).id;
}
const session = places.sessions[folder];
const { keys } = await must('GET', '/agents/connector-keys');
if (!keys.some((k) => k.id === places.key?.id)) places.key = await must('POST', '/agents/connector-keys', { name: 'ayno start' });
save();

await must('PUT', `/agents/members/${PERSON}`, { role: 'owner' });
const { token } = await must('POST', '/tokens', { user_id: PERSON });
const link = `${server.url}/board#${new URLSearchParams({ app: server.app, session, token, view: 'desert' })}`;
console.log(`\nYour board, for the next hour (./ayno link makes a new one). Whoever has this link can steer the agent:\n\n  ${link}\n`);

if (!options['no-open']) {
  // Through a file: a link given to a program can be read by everyone on this computer
  const page = join(home, 'open.html');
  write(page, `<!doctype html><meta http-equiv="refresh" content="0;url=${link.replaceAll('&', '&amp;')}">`);
  spawnSync(process.platform === 'darwin' ? 'open' : 'xdg-open', [page], { stdio: 'ignore' });
}
if (action === 'link') process.exit();

const config = join(home, 'agents.json');
write(config, JSON.stringify({ url: server.url, app: server.app, session, agents: [{ name: options.name, role: 'builder', task, cwd: folder, model: options.model }] }));
console.log(`${options.name} works in ${folder}${task ? '' : ' and waits for a task. Give it one on the board'}. Ctrl-C ends it${given.url ? '' : '; the server keeps running until ./ayno stop'}.\n`);
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']) delete process.env[name]; // when started from inside Claude Code
process.env.AYNO_CONNECTOR_KEY = places.key.key;
process.argv[2] = config;
await import('./run.js');
