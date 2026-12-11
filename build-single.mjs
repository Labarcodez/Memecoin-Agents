// Builds jarvis-arena.mjs: the engine with the dashboard embedded, so one file runs everything.
import fs from 'node:fs';
const src = fs.readFileSync('arena.mjs', 'utf8');
const html = fs.readFileSync('dashboard.html', 'utf8');
const marker = 'const EMBEDDED_DASHBOARD = null;';
if (!src.includes(marker)) throw new Error('marker missing');
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/jarvis-arena.mjs', src.replace(marker, () => `const EMBEDDED_DASHBOARD = ${JSON.stringify(html)};`));
console.log('dist/jarvis-arena.mjs', fs.statSync('dist/jarvis-arena.mjs').size, 'bytes');
