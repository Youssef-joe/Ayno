// Stands in for Claude Code: free, and needs no login.
export function fakeClaude(onRun = () => {}) {
  const runs = [];
  const query = ({ prompt, options }) => {
    const out = [], got = [];
    let wake = () => {}, closed = false;
    const run = {
      options, got,
      emit: (m) => { out.push({ session_id: 's1', parent_tool_use_id: null, ...m }); wake(); },
      read: (i) => run.emit({ type: 'user', isReplay: true, uuid: got[i].uuid }),
      tool: (id = 't') => options.hooks.PreToolUse.at(-1).hooks[0]({ tool_name: 'Bash' }, id, {}),
      ask: (tool, input, id = 't', signal) => options.canUseTool(tool, input, { toolUseID: id, signal }),
      toolResult: (id = 't') => run.emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } }),
      result: (subtype = 'success') => run.emit({ type: 'result', subtype }),
      crash: () => { closed = true; wake(); },
    };
    (async () => { for await (const m of prompt) { got.push(m); run.onMessage?.(m, got.length - 1); } })();
    const stream = (async function* () {
      for (;;) {
        while (out.length) yield out.shift();
        if (closed) return;
        await new Promise((r) => (wake = r));
      }
    })();
    stream.close = () => { closed = true; run.closed = true; wake(); };
    runs.push(run);
    onRun(run);
    return stream;
  };
  return { query, runs };
}
