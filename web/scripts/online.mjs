// Builds the website for the network in server/.env and serves it together with the gateway from one address.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
if (existsSync(at('../../server/.env'))) process.loadEnvFile(at('../../server/.env'));
const chain = process.env.CHAIN_ID || '31337';
if (!existsSync(at(`../public/deployments/${chain}.json`))) console.warn(`VEYTH has no contracts on network ${chain} yet, so treasuries cannot be opened. See "Deploy" in the README.`);
const env = { ...process.env, CHAIN_ID: chain, VITE_CHAIN_ID: chain, ...(process.env.WEB_RPC_URLS && { VITE_RPC_URLS: process.env.WEB_RPC_URLS }) };
const built = spawnSync(process.execPath, [at('../node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'], { cwd: at('..'), stdio: 'inherit', env });
if (built.status) process.exit(built.status);
const g = spawn(process.execPath, [at('../../server/src/main.ts'), '--web'], { stdio: 'inherit', env });
g.on('exit', (c) => process.exit(c ?? 0));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => g.kill(s));
