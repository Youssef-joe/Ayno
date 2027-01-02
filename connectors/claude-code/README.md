# Claude Code connector

Starts Claude Code agents on your machine and connects them to an [Ayno agent session](../../docs/agent-sessions.md). People in that session see what each agent does and can instruct it, give it a new task or role, answer its questions, pause it, resume it or stop it.

It only connects outwards and opens no port. People watch and send commands on the [board](../../docs/board.md).

## Start

From the main folder, with Docker running:

```bash
./ayno ~/my-project "Fix the failing tests"   # or without a task, and give it one on the board
./ayno link ~/my-project                      # a new sign-in link, they last an hour
./ayno stop                                   # stops the server and keeps the sessions
```

- It starts Ayno, Postgres and Redis in Docker, reachable only from your computer, on port 4000 or the next free one.
- The agent works in that folder itself, like `claude` would. Its permission questions come to the board.
- Each folder keeps its own board. One agent per folder; `--name` and `--model` change the agent.
- Keys are kept in `~/.ayno`, readable only by you. The agent runs as you, so if you allow it to read that folder, it could approve its own requests.
- To use a server that already runs, set `AYNO_URL`, `AYNO_APP` and `AYNO_API_KEY`.

## Start several agents, or use your own config

You need Node 20 or newer, Claude Code, and an Ayno server with a session and a connector key. [Agent sessions](../../docs/agent-sessions.md) shows how to make both.

```bash
npm ci --omit=optional   # skips the SDK's own 318 MB copy of Claude Code
AYNO_CONNECTOR_KEY=... node run.js agents.json
```

```json
{
  "url": "http://localhost:4000",
  "app": "demo-app",
  "session": "<session id>",
  "agents": [
    { "name": "review-1", "role": "reviewer", "instructions": "Only read, never edit.", "task": "Review the login page.", "cwd": "/work/app-review" },
    { "name": "build-1", "role": "builder", "cwd": "/work/app-build", "model": "haiku" }
  ]
}
```

- Every agent needs its own `cwd`, for example a `git worktree`. An agent without a `task` waits for one.
- `options`, next to `agents`, is passed to the [Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript) for all of them.
- Agents use your normal Claude Code settings and permission rules.
- Use one key per connector. Ctrl-C ends the agents.

If you offer this to other people, they need their own API key. Anthropic does not let third-party products offer claude.ai login without approval.

## Commands

| Command | How it works | "Applied" means |
|---|---|---|
| `instruct`, `assign_task` | Read after the running tool call, in the same turn | The agent has read it, not that it obeyed |
| `set_role` | Same; an idle agent takes note without starting work | The agent has read it |
| `answer` | Answers a question or a permission request | The agent has the answer |
| `pause` | Holds the next tool call once parallel calls have finished | Nothing is running in the foreground |
| `resume` | Lets the held call go | Released |
| `stop` | Ends the Claude Code process and what it started, including the running command | The process has exited |

**Permissions.** Claude Code's own rules decide first. Only what it would ask you about is sent to the session. Allowing covers that one call. A request too long to show in full can only be refused.

## When something crashes

Events and command states are written to a journal in `~/.ayno` before they are sent.

- **The server or network goes away:** the agents carry on. Everything they did is sent when the server is back. After 2,000 waiting events, steps are left out and counted.
- **The connector crashes:** its agents end. Start it again with the same config and it sends what was missing, reports the old agents as failed, and marks commands as `unknown` if they may have run. It never runs them again. The new agents start from the beginning.

## What leaves your machine

- Steps carry the tool's name and a short summary, such as `Edit login.ts`. Not the input or output.
- The agents' own messages, questions and permission requests are sent as written.
- Before anything is sent or journaled, known kinds of secrets are replaced with `[removed]`: common key formats, passwords in commands and addresses, and values of secret-looking environment variables. **This can't catch everything.**
- Agents don't get the connector key in their environment.

## Limits

- Pause does not stop text the agent is writing, or commands it started in the background.
- `stop` cannot reach a command that moved itself into another process group. The same goes for a background command that outlives a connector crash.
- A pause lasts at most 24 hours. Then the held tool call is blocked, not run.
- A power cut can lose the last events. Command states are flushed to disk, so commands still don't run twice.
- macOS and Linux only.

## Tests

```bash
npm test                 # fake agent, no server: free
npm run test:server      # fake agent, real server, with crashes: free
npm run prove            # two real agents, real server: uses your Claude login
```

The last two start the server from this repository on port 4010. They need Elixir, Postgres and Redis running, and `mix setup` done once.

Last proven with Claude Code 2.1.358 and Agent SDK 0.3.358.
