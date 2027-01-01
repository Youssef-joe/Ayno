// The real connector with a fake agent that notes what it is given: fake-connector.js <config json>
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Connector } from '../../connector.js';
import { Journal } from '../../journal.js';
import { Link } from '../../link.js';
import { fakeClaude } from '../fake-claude.js';

const { dir, ...where } = JSON.parse(process.argv[2]);
const run = randomUUID().slice(0, 8);
const { query } = fakeClaude((claude) => {
  claude.onMessage = (message, index) => {
    if (index) appendFileSync(join(dir, 'ran'), `${message.message.content}\n`);
    setTimeout(() => claude.read(index), Math.random() * 30);
  };
  let n = 0;
  setInterval(() => claude.emit({ type: 'assistant', message: { content: [{ type: 'text', text: `${run} ${n++}` }] } }), 70);
});
const link = new Link({ ...where, alive: () => connector.alive(), heartbeatMs: 1_000 });
const connector = new Connector({ journal: new Journal(join(dir, 'home')), link });
link.once('up', () => {
  const agent = connector.add({ name: 'review-1', role: 'tester', task: 'talk', query });
  agent.on('event', ({ type, data }) => type === 'message' && appendFileSync(join(dir, 'said'), `${data.text}\n`));
});
link.run();
