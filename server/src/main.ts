import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gateway } from './app.ts';
import { chainReader } from './chain.ts';
import { now } from './core.ts';
import { webFiles } from './web.ts';
import { coinbase, type PriceSource } from './paper.ts';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile); // variables already set win
const env = process.env, chainId = Number(env.CHAIN_ID ?? 31337), port = Number(env.PORT ?? 8787), host = env.HOST ?? '127.0.0.1';
// FIXED_PRICES="ETH:3000,BTC:90000,SOL:200" replaces live prices, for tests only.
const fixed = env.FIXED_PRICES && Object.fromEntries(env.FIXED_PRICES.split(',').map((x) => { const [k, v] = x.split(':'); return [k!, Number(v)]; }));
const prices: PriceSource = fixed ? async () => ({ prices: fixed, at: now(), source: 'Fixed test prices' }) : coinbase();
const origins = (env.WEB_ORIGINS ?? 'http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:4173,http://localhost:4173').split(',');
const rpc = env.RPC_URL ?? (chainId === 4663 ? 'https://rpc.mainnet.chain.robinhood.com' : 'http://127.0.0.1:8545');
const deployments = env.DEPLOYMENTS_DIR ? pathToFileURL(`${env.DEPLOYMENTS_DIR}/`) : new URL('../../web/public/deployments/', import.meta.url);
const web = process.argv.includes('--web'); // also serve web/dist
if (web) origins.push(`http://127.0.0.1:${port}`, `http://localhost:${port}`);
const g = gateway({
  web: web ? webFiles(env.WEB_DIST ?? fileURLToPath(new URL('../../web/dist', import.meta.url)), chainId === 4663 ? ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com', ...(env.WEB_RPC_URLS?.split(',') ?? [])] : ['http://127.0.0.1:8545']) : undefined,
  trustProxy: env.TRUST_PROXY === '1',
  dir: env.DATA_DIR ?? fileURLToPath(new URL(chainId === 31337 ? '../data' : `../data/${chainId}`, import.meta.url)), secret: env.GATEWAY_SECRET, prices,
  origins,
  chain: chainReader(chainId, rpc, deployments),
  llmBase: env.LLM_BASE_URL ?? 'https://openrouter.ai/api/v1',
  adminPassword: env.ADMIN_PASSWORD || undefined,
  llmKey: chainId === 31337 ? env.OPENROUTER_API_KEY || undefined : undefined, // never shared between accounts on a public gateway
});
g.server.listen(port, host, () => console.log(`Gateway ready on http://${host}:${port}`));
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void g.close().then(() => process.exit(0)));
