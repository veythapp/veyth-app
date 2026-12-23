// Starts a private Anvil chain (31337), deploys VEYTH and writes public/deployments/31337.json.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createPublicClient, createWalletClient, http, parseEther, toHex, zeroHash } from 'viem';

const PORT = Number(process.env.CHAIN_PORT ?? 8545);
const RPC = `http://127.0.0.1:${PORT}`;
const root = new URL('../../contracts/', import.meta.url);
const exe = process.platform === 'win32' ? '.exe' : '';
const local = join(homedir(), '.foundry', 'bin', `anvil${exe}`);
const art = (file, name) => {
  const p = new URL(`out/${file}.sol/${name}.json`, root);
  if (!existsSync(p)) throw new Error('Contracts are not built. Run: npm run contracts');
  return JSON.parse(readFileSync(p, 'utf8'));
};

const anvil = spawn(existsSync(local) ? local : 'anvil',
  ['--port', String(PORT), '--chain-id', '31337', '--hardfork', 'osaka', '--gas-limit', '100000000', '--silent'], { stdio: 'inherit' });
anvil.on('exit', (c) => process.exit(c ?? 0));
for (const s of ['SIGINT', 'SIGTERM', 'exit']) process.on(s, () => { anvil.kill(); if (s !== 'exit') process.exit(0); });

const chain = { id: 31337, name: 'Local', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC), pollingInterval: 50 });
for (let i = 0; ; i++) {
  try { await pub.getChainId(); break; } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 100)); }
}
const accounts = await pub.request({ method: 'eth_accounts' });
const deployer = accounts[9];
const wallet = createWalletClient({ account: deployer, chain, transport: http(RPC) });
const mined = async (hash) => {
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`deployment failed: ${hash}`);
  return r.contractAddress;
};
const deploy = async (file, name, args = []) => {
  const a = art(file, name);
  return mined(await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args }));
};
const runtime = readFileSync(new URL('helpers/f1600_170.hex', root), 'utf8').trim();
const helper = await mined(await wallet.sendTransaction({ data: `0x61${toHex(runtime.length / 2, { size: 2 }).slice(2)}80600a5f395ff3${runtime}` }));
const verifier = await deploy('MLDSA44Verifier', 'MLDSA44Verifier', [helper]);
const registry = await deploy('KeyRegistry', 'KeyRegistry', [helper]);
const factory = await deploy('VeythTreasuryFactory', 'VeythTreasuryFactory', [verifier, registry, parseEther('10'), parseEther('1000000')]);
const token = await deploy('DevContracts', 'TestToken');
const identity = await deploy('DevContracts', 'TestIdentityRegistry');
const tAbi = art('DevContracts', 'TestToken').abi;
await mined(await wallet.writeContract({ address: token, abi: tAbi, functionName: 'mint', args: [accounts[0], parseEther('10000')] }));

const dir = new URL('../public/deployments/', import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL('31337.json', dir), JSON.stringify({
  chainId: 31337, factory, verifier, registry, identity, testToken: token, deployBlock: 0,
  factoryCodeHash: (await pub.getProof({ address: factory, storageKeys: [zeroHash] })).codeHash,
}, null, 2) + '\n');
console.log(`Chain ready on ${RPC}\n  factory ${factory}\n  token   ${token}\n  owner   ${accounts[0]}`);
