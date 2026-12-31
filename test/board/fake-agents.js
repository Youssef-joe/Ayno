// The real connector with fake agents that tick along: fake-agents.js <config json>
// A message with "ask permission", "ask a question", "finish" or "fail" makes an agent do that.
import { join } from 'node:path';
import { Connector } from '../../connectors/claude-code/connector.js';
import { Journal } from '../../connectors/claude-code/journal.js';
import { Link } from '../../connectors/claude-code/link.js';
import { fakeClaude } from '../../connectors/claude-code/test/fake-claude.js';

const { dir, agents, ...where } = JSON.parse(process.argv[2]);
const link = new Link({ ...where, alive: () => connector.alive(), heartbeatMs: 1_000 });
const connector = new Connector({ journal: new Journal(join(dir, 'home')), link });

function start({ steps, ...config }) {
  const { query } = fakeClaude((claude) => {
    let working = !!config.task, n = 0;
    claude.onMessage = (message, index) => setTimeout(() => {
      claude.read(index);
      const text = message.message.content;
      if (message.shouldQuery !== false) working = true;
      if (/ask permission/.test(text)) claude.ask('Bash', { command: 'npm publish --tag next', description: 'Publish the package' }, 'p').then(() => claude.toolResult('p'));
      if (/ask a question/.test(text)) claude.ask('AskUserQuestion', { questions: [{ question: 'Which database should the tests use?', options: [{ label: 'Postgres', description: 'Same as production' }, { label: 'SQLite', description: 'Faster to start' }] }] }, 'q').then(() => claude.toolResult('q'));
      if (/finish/.test(text)) { working = false; claude.result(); }
      if (/fail/.test(text)) { working = false; claude.result('error_max_turns'); }
    }, 40);
    setInterval(async () => {
      if (!working || claude.busy) return;
      claude.busy = true;
      const id = `t${n}`, [name, input] = steps[n++ % steps.length];
      if (name === 'say') claude.emit({ type: 'assistant', message: { content: [{ type: 'text', text: input }] } });
      else {
        claude.emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
        await claude.tool(id);
        setTimeout(() => claude.toolResult(id), 100);
      }
      claude.busy = false;
    }, 700);
  });
  connector.add({ ...config, query });
}
link.once('up', () => agents.forEach(start));
link.run();
