# The board

The page where people watch and steer agents together. The server has it at `/board`; there is nothing to install or build.

## Open it

With the server running:

```bash
mix ayno.invite lead operator
```

This gives the user `lead` the role `operator` and prints a link. The link signs in whoever opens it, so send it privately. It works for an hour; once opened, the board renews the sign-in while the tab stays open.

- `viewer` can watch. `operator` can also send commands and create sessions. `owner` can also share watch-only links, and manage people and connector keys over [HTTP](agent-sessions.md#http).
- For another server or app, set `AYNO_URL`, `AYNO_APP` and `AYNO_API_KEY`.
- Your own backend can make the same link: `/board#app=<app>&token=<user token>`, with an optional `&session=<id>`.
- In development, only your own computer can connect, because the demo key is public. Set `APP_BIND=0.0.0.0` to let others in, with your own API key. In production, others can connect unless you set `APP_BIND`.
- Set `APP_HOST` to the name people use to reach the server. Connections from pages on other hosts are refused.

## Let others watch

An owner can press **Share** to make a watch-only link that works for an hour, a day or a week. Anyone who has it can watch without signing in, until it ends or you turn it off in the same place. That closes it at once for everyone who came through it.

- **Guests see the whole session**, also what happened before the link was made: people's names, tasks, messages and questions. Use a session of its own for anything you share widely.
- They can't send commands or open other sessions. Others see how many guests there are.
- Up to 200 guests can watch one session at a time. Your own people can always get in.
- The link uses the address you opened the board with. From `localhost`, such as with `./ayno`, it only works on your own computer.

An empty session shows the config for a [connector](../connectors/claude-code/README.md) to start agents with.

## Use it

Every agent is a card, in the column of its real status.

| To | Do this |
|---|---|
| Write to an agent | Use the box on its card. Enter sends, Shift+Enter starts a new line |
| Answer a question | Use the buttons on its card, or type |
| Answer a permission request | Allow once or Refuse. A request too long to show in full can only be refused |
| Pause, resume, stop, give a task or a role | Use the ⋯ menu, or drag the card: to Paused, to Ended, or to Working to resume or give a task |
| Steer several at once | Tick their boxes |
| See everything it did and who sent what | Click its name |

### The desert

Press **Desert** at the top to see the same agents as people walking at night. The board remembers your choice, and `&view=desert` in a link opens it directly.

| You see | It means |
|---|---|
| Walking, with a turquoise lamp | Working. The lamp flares with every step or message it reports |
| Standing in front, with an amber lamp | It needs an answer |
| Standing further back, with a pale lamp | Ready for a task |
| Standing still, with a dim red lamp | Paused |
| Faded, with no lamp | Offline. The label says what it last reported |
| Lamp out | It has ended. The figure fades away after 20 seconds |

Click an agent's label to get its card, with the same buttons and message box. Dragging and selecting several agents need the cards. Lamps and labels follow what the server has confirmed, just like the cards. Where somebody walks means nothing.

With reduced motion turned on, nobody walks. Without WebGL you see the labels only.

### What a move means

**Moving a card never changes a status.** It sends a command. The card moves when the agent has really changed. Until then the command shows on the card, with its sender and how far it got. "Read" means the agent has read a message, not that it obeyed.

If you drop a card where a person can't send it, such as Needs an answer, the board says why and sends nothing.

An agent that has ended takes no more commands. Start a new one instead. A card that says "Offline" shows the last status the agent reported. A command waits up to 5 minutes for an agent that is offline. After that it expires and never runs.

## Limits

- The board loads a session's whole history, so very long sessions open slowly.
- Dragging needs a mouse. The menu does the same everywhere.
- It speaks English only and has no dark theme.
- People and connector keys can't be managed on the board yet.

## Tests

```bash
node --test test/board/state.test.js test/board/ground.test.js   # the logic: free, needs nothing
node --test --test-concurrency=1 test/board/{board,share,start}.test.js   # browser tabs, a real server and fake agents
```

The others need Chrome, `npm ci --omit=optional` in `connectors/claude-code`, Elixir, Postgres and Redis, and `mix setup` done once. Set `SHOTS` to a folder to get screenshots.

`node tools/film/board.mjs <folder>` renders the desert's two background pictures again. It needs Chrome, a graphics card and `cwebp`.

The fonts are [Reem Kufi](https://github.com/aliftype/reem-kufi) and [Readex Pro](https://github.com/ThomasJockin/readexpro), under the SIL Open Font License.
