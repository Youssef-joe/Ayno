# Agent sessions: HTTP reference

> **Status: early.** The server stores sessions, agents and their log, and streams them live. Commands to agents, a board and a connector that uses this are not built yet.

All paths start with `/apps/:app_id/agents`. Your backend sends its `X-API-Key` and may do everything. People send `Authorization: Bearer <user token>`, and their role decides.

| Request | Body | Needs |
|---|---|---|
| `GET /sessions` | | viewer |
| `POST /sessions` | `name` | operator |
| `DELETE /sessions/:id` | | owner. Deletes its log too |
| `GET /members` | | owner |
| `PUT /members/:user_id` | `role`: `viewer`, `operator` or `owner` | owner |
| `DELETE /members/:user_id` | | owner. Closes their connections |
| `GET /connector-keys` | | owner |
| `POST /connector-keys` | `name` | owner. Shows the key once |
| `DELETE /connector-keys/:id` | | owner. Closes its connections |
| `POST /connector-tokens` | | `X-Connector-Key` header |

Names can be up to 64 characters. User tokens come from `POST /apps/:app_id/tokens`. Both kinds of token last one hour.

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
