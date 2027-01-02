# Agent sessions

> **Status: early.** The server stores sessions, agents and their log, streams them live, and passes commands from people to connectors. The [Claude Code connector](../connectors/claude-code/README.md) uses it. People use the [board](board.md) or the channel described below.

## HTTP

All paths start with `/apps/:app_id/agents`. Your backend sends its `X-API-Key` and may do everything. People send `Authorization: Bearer <user token>`, and their role decides.

| Request | Body | Needs |
|---|---|---|
| `GET /sessions` | | viewer |
| `POST /sessions` | `name` | operator |
| `DELETE /sessions/:id` | | owner. Deletes its log too |
| `GET /sessions/:id/watch-links` | | owner. Only links that still work |
| `POST /sessions/:id/watch-links` | `expires_in`: seconds, from 60 to 604800 | owner. Shows the token once |
| `DELETE /watch-links/:id` | | owner. Closes its guests' connections |
| `GET /members` | | owner |
| `PUT /members/:user_id` | `role`: `viewer`, `operator` or `owner` | owner |
| `DELETE /members/:user_id` | | owner. Closes their connections |
| `GET /connector-keys` | | owner |
| `POST /connector-keys` | `name` | owner. Shows the key once |
| `DELETE /connector-keys/:id` | | owner. Closes its connections |
| `POST /connector-tokens` | | `X-Connector-Key` header |

Names can be up to 64 characters. User tokens come from `POST /apps/:app_id/tokens`. User and connector tokens last one hour. A watch-only link is `/board#app=<app>&token=<its token>`.

## Try it

With the demo app from `mix setup`:

```bash
AGENTS=http://localhost:4000/apps/demo-app/agents
KEY="X-API-Key: demo-app-local-key"
JSON="Content-Type: application/json"

curl -X POST $AGENTS/sessions -H "$KEY" -H "$JSON" -d '{"name": "Login page"}'
curl -X PUT $AGENTS/members/demo-user -H "$KEY" -H "$JSON" -d '{"role": "viewer"}'
curl -X POST $AGENTS/connector-keys -H "$KEY" -H "$JSON" -d '{"name": "my-laptop"}'
```

Then watch the session with a user token, using the official `phoenix` client:

```js
const socket = new Socket("ws://localhost:4000/agents", { params: { app_id: "demo-app", token } });
socket.connect();

const channel = socket.channel(`session:${sessionId}`, { v: 1, after: 0 });
channel.on("entry", (entry) => console.log(entry.seq, entry.type, entry.data));
channel.join().receive("ok", ({ agents, entries }) => console.log(agents, entries));
```

Operators and owners can send commands on the same channel:

```js
channel.push("command", {
  id: crypto.randomUUID(), // send the same id again if you get no reply; it runs once
  type: "instruct",
  target: { agents: [agentId] }, // or { role: "reviewer" }
  data: { text: "Check the login page first." },
  expires_in: 300
})
  .receive("ok", ({ deliveries }) => console.log(deliveries)) // one state per agent
  .receive("error", ({ error }) => console.error(error));
```

`sent` only means the server has it. Wait for the `command` entry that says `applied`.

| Type | `data` |
|---|---|
| `instruct` | `text` |
| `assign_task` | `task` |
| `set_role` | `role`, optional `instructions` |
| `answer` | `request_id`, and `choice` or `text` |
| `pause`, `resume`, `stop` | none |

An agent only gets the types it listed in `can` when it registered.
