// Starts the test chain, the gateway and the web app together. Ctrl+C stops all three.
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const kids = [];
Object.assign(process.env, { CHAIN_ID: '31337', VITE_CHAIN_ID: '31337' }); // always the test chain, whatever server/.env says
const run = (args) => { const k = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'], cwd: at('..') }); k.stdout.pipe(process.stdout); k.on('exit', (c) => stop(c ?? 0)); kids.push(k); return k; };
let done = false;
const stop = (c) => { if (done) return; done = true; for (const k of kids) process.platform === 'win32' ? spawnSync('taskkill', ['/pid', String(k.pid), '/T', '/F'], { stdio: 'ignore' }) : k.kill(); process.exit(c); };
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => stop(0));
run([at('./dev-chain.mjs')]).stdout.on('data', (d) => {
  if (!String(d).includes('Chain ready')) return;
  run([at('../../server/src/main.ts')]);
  run([at('../node_modules/vite/bin/vite.js')]);
});
