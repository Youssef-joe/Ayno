// Shows whether the agent's commands can see the connector key
import { writeFileSync } from 'node:fs';
writeFileSync('env', process.env.AYNO_CONNECTOR_KEY ? 'key visible' : 'no key');
