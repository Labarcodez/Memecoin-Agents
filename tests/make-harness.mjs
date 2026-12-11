// Build a test copy of the engine with the network loops and HTTP server removed, then append a test script.
import fs from 'fs';
let s = fs.readFileSync(process.env.ENGINE || '/home/claude/arena/arena.mjs', 'utf8');
s = s.replace(/\/\/ @node-tail-begin[\s\S]*?\/\/ @node-tail-end/g, '');
s = s.replace('if (CFG.FEED) feedLoop(feedOnNewToken, feedOnMigration);', '');
s = s.replace(/gtLoop\(\); migrationLoop\(\); solPriceLoop\(\);( feeLoop\(\);)? mainLoop\(\);/, '');
fs.writeFileSync(process.env.HARNESS || '/tmp/harness.mjs', s + '\n' + fs.readFileSync(process.argv[2], 'utf8'));
