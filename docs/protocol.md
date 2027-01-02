# Ayno agent protocol, version 1

> **Status: draft.** The server, a [Claude Code connector](../connectors/claude-code/README.md) and a [board](board.md) are built.

This is how people watch and steer AI agents through Ayno. It covers what connectors, the server and boards send each other. It works for any kind of agent.

**Must**, **must not** and **may** are requirements.

## 1. Terms

| Term | Meaning |
|---|---|
| Workspace | One Ayno app. People and keys belong to it |
| Session | One piece of work with its own agents, people watching and log |
| Agent | One running AI agent. Belongs to one session |
| Connector | The program next to the agents. It reports what they do and carries out commands |
| Person | Someone using a board or the API |
| Log | The session's permanent, numbered list of everything that happened |

A connector **must** connect outwards only and open no port.

An agent has these fields:

| Field | Notes |
|---|---|
| `id` | UUID chosen by the connector. Never reused |
| `name` | Up to 64 characters |
| `role` | Short label such as `reviewer`, up to 64 characters. Commands can target it |
| `instructions` | What the role means for this agent. Optional |
| `task` | What it is working on. Optional |
| `status` | See section 4 |
| `can` | The commands it supports, such as `["instruct", "stop"]`. The server refuses all others |
| `ended` | True once the agent is gone for good. An ended agent is never online |
| `online` | Whether its connector is connected. Set by the server |
| `last_seen` | Last sign of life. Set by the server |

## 2. Connection

Everything goes over the WebSocket at `/agents`, opened with `app_id` and `token`, on the Phoenix channel `session:<session_id>`. A client joins with:

```json
{ "v": 1, "after": 0 }
```

`after` is the last log number the client has; `0` means none. The server replies with `head`, the newest number, the agents as they are at `head`, who is watching, `you` (your own id and role), how many `guests` came by link, and up to 500 log entries. If `more` is true, the client sends `catch_up` with its new `after` until it is false.

```json
{ "v": 1, "head": 1042, "agents": [], "people": ["lead"], "guests": 0, "you": { "id": "lead", "role": "operator" }, "entries": [], "more": false }
```

`catch_up` gets the same kind of reply. Its `agents` already include every change up to `head`, so entries up to `head` are history to show, not changes to apply.

New entries then arrive as `entry` messages. A board **must** apply them in order, ignore numbers it already has, and send `catch_up` if it sees a gap.

**Connectors don't read the log.** A connector joins without `after`, and the reply holds its open `deliveries` (section 6) instead of `agents` and `entries`.

Creating sessions, people and keys is done over HTTP and isn't covered here.

## 3. The log

Events and command changes share one log, so one number is enough to catch up.

```json
{
  "seq": 1042,
  "id": "5b0c7f0e-8a51-4f0e-9d0c-1f5f8f2f7a10",
  "at": "2027-01-04T10:15:00.000Z",
  "agent": "a1f4c2d8-2f0b-4b53-9a53-0f4c1f6f0b11",
  "by": { "kind": "connector", "id": "3f0d6c1e-5b1a-4a0e-9d55-2f1c8e0b7a44", "name": "mac-studio" },
  "type": "step",
  "data": { "summary": "Ran the tests", "tool": "Bash" }
}
```

- The server sets `seq`, `at` and `by`. `seq` starts at 1 and has no gaps.
- `by.kind` is `connector`, `person` or `server`.
- `id` is a UUID chosen by the sender.
- The server **must** store an entry before it sends it to anyone.
- Entries are never changed. A session's log is kept until an owner deletes the session.

Live information is not in the log. It arrives as `people`, the list of who is watching and the number of `guests`, and `seen`, the agents that just gave a sign of life.

## 4. Status

| Status | Meaning |
|---|---|
| `idle` | Ready, no task yet |
| `working` | Doing something |
| `waiting` | Needs an answer from a person |
| `paused` | Held by a `pause` command |
| `done` | Finished its last task. Takes new ones |
| `failed` | Its last task failed. Takes new ones, unless `ended` is true |
| `stopped` | Ended by a `stop` command. Final |

Only the connector sets a status, and only with a `status` event. The server and boards **must not** guess one.

**Being offline is not a status.** Every 10 seconds, and right after joining, a connector sends `heartbeat` with the ids of its `agents`. Events count as a sign of life too. The server marks an agent offline after 30 seconds without either, or as soon as the connection closes. A board then shows, for example, "offline, last known: working".

## 5. Events

A connector sends `events` with 1 to 100 events, each with `id`, `agent`, `type` and `data`. It keeps them until the server confirms them, sends one batch at a time, and sends unconfirmed ones again after reconnecting. The server stores a repeated `id` once.

The reply lists the `accepted` ids and the `rejected` events, each with an error code. Only `slow_down` is worth sending again, after `retry_after_ms`. The others will never be accepted.

| Type | Data | When |
|---|---|---|
| `registered` | `name`, optional `role`, `instructions`, `task`, `status`, `can` | First event of every agent |
| `status` | `status`, optional `ended` | The status changed. `ended` is true if a failed agent is gone for good. `stopped` always ends it, and nothing is accepted after that |
| `step` | `summary`, optional `tool` | The agent used a tool or moved on |
| `message` | `text` | The agent wrote something |
| `finding` | `text`, optional `level`: `info`, `warning`, `problem` | A result worth keeping |
| `needs_input` | `request_id`, `kind`, `prompt`, optional `choices` | The agent waits for a person. Each `request_id` is used once per agent. `kind` is `permission` or `question`. A permission has the choices `allow` and `deny`. If `truncated` is set, the connector refuses `allow` as `too_large` |
| `input_closed` | `request_id`, `reason` | The question no longer needs an answer |
| `changed` | any of `role`, `instructions`, `task` | The agent has taken on the new value. A role without instructions sends `None` to replace old ones |
| `finished` | optional `summary` | The task ended well |
| `failed` | `reason` | The task failed |

If a connector restarts and an agent didn't survive, it **must** report the status `failed` with `ended: true` for that agent.

The server writes `agent_online`, `agent_offline` and `command` entries itself.

## 6. Commands

A person sends `command`. The reply lists the state for each agent:

```json
{
  "id": "0f7b3c52-6f3e-4b36-8a0f-7b1f0a3a9c21",
  "type": "instruct",
  "target": { "role": "reviewer" },
  "data": { "text": "Check the login page first." },
  "expires_in": 300
}
```

| Type | Data | Applied when |
|---|---|---|
| `instruct` | `text` | The agent has read it. This does not mean it obeyed |
| `assign_task` | `task` | The agent has read it |
| `set_role` | `role`, optional `instructions` | The agent has read it. An idle agent doesn't start working |
| `answer` | `request_id`, and `choice` or `text`. For one agent only | The agent has the answer |
| `pause` | none | The agent is held at a safe point. A running command is never frozen |
| `resume` | none | The agent is released |
| `stop` | none | The agent's process has ended |

There is no command to run a shell command, approve future tool calls or change an agent's permission settings. A connector **must** refuse command types it doesn't know.

### Targets

`target` is `{ "agents": ["<id>", "..."] }` or `{ "role": "<role>" }`. A role matches the whole label, ignoring case. The server works out the agents once, when it accepts the command. If a role matches no live agent, or an id is unknown, the whole command is refused as `not_found`. Agents that take the role later don't get it.

Each agent then has its own **delivery** with its own state. One can be applied while another is refused.

### States

```
sent ──> received ──> applied
  │          ├──────> refused
  │          └──────> unknown ──> applied or refused
  ├──> refused
  └──> expired
```

| State | Set by | Meaning |
|---|---|---|
| `sent` | Server | Stored, not yet taken by the connector |
| `received` | Connector, confirmed by the server | The connector has it and may run it |
| `applied` | Connector | Confirmed, as defined in the table above |
| `refused` | Server or connector | It will not run. Has a `reason` |
| `expired` | Server | Not received in time. It will never run |
| `unknown` | Connector or server | It may or may not have run |

Every change is a `command` entry in the log. The first one holds the whole command, the person who sent it and the chosen agents. Later ones are about one agent each:

```json
{
  "seq": 1050,
  "id": "c2a4d7de-93a1-4d0f-8a53-6b1f0c9e7d02",
  "at": "2027-01-04T10:15:04.000Z",
  "agent": "a1f4c2d8-2f0b-4b53-9a53-0f4c1f6f0b11",
  "by": { "kind": "connector", "id": "3f0d6c1e-5b1a-4a0e-9d55-2f1c8e0b7a44", "name": "mac-studio" },
  "type": "command",
  "data": { "command": "0f7b3c52-6f3e-4b36-8a0f-7b1f0a3a9c21", "state": "applied" }
}
```

A board **must not** show `applied` until that entry arrives.

`expires_in` is in seconds: 300 by default, 86,400 at most. It only limits the time until `received`.

### Running a command at most once

1. The server stores the command as `sent` and gives it to the connector as a `delivery`. The same delivery can arrive more than once.
2. The connector writes it to its own journal on disk, then reports `received`.
3. The server confirms, or replies with an error such as `expired`. The connector **must not** run it without that confirmation.
4. The connector notes in its journal that it is starting, runs it, notes the result and reports it.

A connector reports with `report`, and repeats a report until it gets a reply:

```json
{
  "command": "0f7b3c52-6f3e-4b36-8a0f-7b1f0a3a9c21",
  "agent": "a1f4c2d8-2f0b-4b53-9a53-0f4c1f6f0b11",
  "state": "applied"
}
```

`refused` and `unknown` may add a `reason`.

A repeated command id **must not** run again; the sender gets the current states back. The same id with different content is refused as `id_reused`.

When a connector joins, the reply holds every delivery still in `sent` or `received`, and those the server marked `unknown`. For each one the connector looks in its journal:

- **Not there:** treat it as new.
- **Finished:** report the result again.
- **Received but not started:** ask for confirmation again, then run it.
- **Started, with no result:** report `unknown`. It **must not** run it again.

If a connector stays away for 10 minutes, the server marks its `received` deliveries `unknown`. If the connector returns and its journal has the answer, `unknown` becomes `applied` or `refused`. If it had not started yet, it is too late: the server replies `expired` and marks the delivery `refused`. An `unknown` reported by the connector itself is final, like all other end states.

### Order

A connector handles one agent's commands in log order, with one exception: **`stop` goes first.** Commands the agent was never given are then refused as `agent_ended`. Those it was given but didn't confirm become `unknown`. When an agent ends for any other reason, the server refuses what was still `sent`, and the connector reports on the rest.

### Answers

The first `answer` for a `request_id` wins. While it is on its way or applied, others are refused as `already_answered`. If it is refused or expires, the question is open again. An answer to a permission request covers that one tool call only.

## 7. Who may do what

| | Viewer | Operator | Owner | Connector |
|---|---|---|---|---|
| Watch sessions and read logs | Yes | Yes | Yes | No |
| Send commands | No | Yes | Yes | No |
| Create sessions | No | Yes | Yes | No |
| Manage people and connector keys, delete sessions | No | No | Yes | No |
| Send events, report on commands | No | No | No | Own agents only |

- A person's role applies to the whole workspace.
- The server **must** look up the role for every command, not trust the token. Removing someone works at once and closes their connections.
- People and connectors use different kinds of token. Both last one hour. `renew` returns a new token and keeps the channel open for another hour. Otherwise the server sends `closing` and closes it.
- An owner can make a link that lets anyone who has it watch one session, without a name or a role. It ends by itself after at most seven days, can be turned off at once, and can't be renewed. A guest's commands are refused and, unlike a person's, not logged.
- An owner creates a named key for each connector. It can only be exchanged for connector tokens, and can be revoked.
- Refused attempts to send a command are logged too.
- Session events travel only through this protocol. The server **must** reject `session:` channels in the general publish API, so nobody can forge an event.

## 8. Private data

- A connector **must** remove secrets it recognises before anything leaves the machine. This can't catch everything.
- So by default, a `step` carries the tool's name and a short summary, not its input or output.
- A `needs_input` for a permission **must** show what the agent wants to run, with recognised secrets removed. Nobody can approve what they can't see.
- Boards **must** show all text from agents as plain text, never as HTML.

## 9. Limits

Starting values, to be adjusted after real use.

| Limit | Value |
|---|---|
| One event or command | 16 KB |
| Events from one agent | 20 per second, bursts of 100 |
| Commands from one person | 5 per second |
| Live agents in one session | 200 |
| Guests watching one session | 200 |

A connector shortens long text and sets `truncated: true`. Over the rate, the server replies `slow_down` with `retry_after_ms`. A connector that falls behind may drop `step` events only, and reports how many in the next step's `skipped`.

## 10. Errors

Failed requests get `{ "error": "<code>", "message": "<text>" }`. Refused deliveries use the same codes in `reason`.

| Code | Meaning |
|---|---|
| `unsupported_version` | Includes `supported`, such as `[1]` |
| `not_allowed` | The role or token doesn't permit this |
| `not_found` | No such session, agent or question |
| `invalid` | Missing or wrong fields |
| `too_large` | Over the size limit |
| `slow_down` | Over the rate limit |
| `too_many_agents` | The session has as many agents as it can |
| `full` | As many guests as it can take are watching |
| `token_expired` | Connect again with a new token |
| `unavailable` | The server can't do it right now. Safe to send again |
| `id_reused` | This id was used with different content |
| `unsupported` | This agent can't do that |
| `wrong_state` | Such as `resume` when it isn't paused |
| `already_answered` | Someone answered first |
| `agent_ended` | The agent is stopped or gone |
| `expired` | Too late. The connector must not run it |
| `connector_away` | Reason for `unknown`: the connector stayed away too long |

## 11. Versions

Clients say which version they speak when joining. New event types and optional fields may be added within a version, so clients **must** ignore what they don't recognise. Removing something, or changing what it means, needs a new version.

## 12. Example

The lead asks both reviewers to check the login page. One is offline.

| `seq` | Entry |
|---|---|
| 210 | Command `0f7b…` from `lead`: `sent` to `review-1` and `review-2` |
| 211 | `review-1`: `received` |
| 212 | `review-1`: `applied`, meaning read |
| 213 | `review-1`, step: "Opened the login page" |
| 214 | `review-2`: `expired`, after 5 minutes offline |

`review-2` never runs it, even after coming back a minute later. The lead sees that and can send it again as a new command.

## 13. What the tests must prove

1. An instruction reaches a running agent and shows as applied.
2. Two people see the same agents, statuses and log.
3. A viewer's command is refused and logged.
4. Killing the server at any point loses no confirmed event.
5. Killing the connector at each step of section 6 never runs a command twice.
6. An expired command never runs, even when `received` and the expiry cross.
7. A client that reconnects gets every missed entry once, in order.
8. Two answers at the same moment: one applied, one refused.
9. One agent crashing changes nothing for the others.
10. An event reaches a board within one second on one machine.
