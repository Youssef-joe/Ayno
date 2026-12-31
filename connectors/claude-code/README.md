# Claude Code connector (prototype)

Starts one Claude Code agent and lets a program watch and steer it: `instruct`, `set_role`, `pause`, `resume`, `stop`. It is not connected to the Ayno server yet.

```bash
npm ci --omit=optional   # skips the SDK's own 318 MB copy of Claude Code
npm test                 # fake agent: free, no login
npm run prove            # real agent: uses your installed `claude` and its login
```

Without `--omit=optional` you don't need Claude Code installed. With it, pass `pathToClaudeCodeExecutable`.

If you offer this to other people, they need their own API key. Anthropic does not let third-party products offer claude.ai login without approval.

## What we learned

Measured on Claude Code 2.1.358 with Agent SDK 0.3.358.

| Command | How it works | "Applied" means |
|---|---|---|
| `instruct` | Read after the running tool call, in the same turn | The agent has read it, not that it obeyed |
| `set_role` | Same as `instruct`; an idle agent takes note without starting work | The agent has read it |
| `pause` | A `PreToolUse` hook holds the next tool call once parallel calls have finished | Nothing is running in the foreground |
| `resume` | Lets the held call go | Released |
| `stop` | Ends the Claude Code process and what it started, including the running command | The process has exited |

- **Receipts:** with `--replay-user-messages`, Claude Code sends each message back when it reads it. That is the receipt.
- **Don't restart to change a role.** The resumed agent kept its old role and lost the tool call that was being held.
- **The agent's permission rules still decide.** The hook never approves a tool call, and there is no command for running shell commands.

## Limits

- Pause does not stop text the agent is writing, or commands it started in the background.
- `stop` cannot reach a command that moved itself into another process group.
- A pause lasts at most 24 hours. Then the held tool call is blocked, not run.
- Steps carry the tool name only. The agent's own messages are passed on as written, and could contain a secret.
- Permission prompts and questions are not passed on yet. Tools that need approval are refused.
- Nothing is saved. If this process dies, its events and command states are gone.
