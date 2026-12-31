// Harmless work with visible proof: tick.js <n> <colour> <role code>
import { writeFileSync } from 'node:fs';
const [n, colour = '-', role = '-'] = process.argv.slice(2);
writeFileSync(`started-${n}`, '');
await new Promise(r => setTimeout(r, 3000));
writeFileSync(`done-${n}`, `${colour} ${role}`);
console.log(`tick ${n} done`);
