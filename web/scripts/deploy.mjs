// Deploys the VEYTH factory to Robinhood Chain (4663). Without --send it only checks and shows the cost.
//   npm run deploy                        check, nothing is sent
//   npm run deploy -- --send              sends with the Foundry account "veyth" (asks for its password)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, encodeDeployData, formatEther, getAddress, http, keccak256, parseEther, size } from 'viem';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const send = process.argv.includes('--send'), env = process.env;
const RPC = env.DEPLOY_RPC ?? 'https://rpc.mainnet.chain.robinhood.com', dir = env.DEPLOYMENTS_DIR ?? at('../public/deployments');
const VERIFIER = '0x24D4bCd682dc47b081Cfe49281B7E6E6b5A53FD7', REGISTRY = '0x6985bF95a702CDc20e4D0C56cafA55d6B907D557', IDENTITY = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
const CAP = '0.001', ANY = '0x1111111111111111111111111111111111111111';
const forge = join(homedir(), '.foundry', 'bin', process.platform === 'win32' ? 'forge.exe' : 'forge');
const pub = createPublicClient({ transport: http(RPC, { timeout: 60_000 }) });
const fail = (m) => { console.error(m); process.exit(1); };

if (await pub.getChainId() !== 4663) fail('This RPC is not Robinhood Chain.');
const out = join(dir, '4663.json');
if (send && existsSync(out)) fail(`${out} already exists. A second factory would hide the treasuries of the first one. Move the file away if you really want that.`);
if (spawnSync(existsSync(forge) ? forge : 'forge', ['build', 'src'], { cwd: at('../../contracts'), stdio: 'inherit' }).status) fail('The contracts do not compile.');
const art = JSON.parse(readFileSync(at('../../contracts/out/VeythTreasuryFactory.sol/VeythTreasuryFactory.json'), 'utf8'));
const data = encodeDeployData({ abi: art.abi, bytecode: art.bytecode.object, args: [VERIFIER, REGISTRY, parseEther(CAP), 0n] });
// The real network runs the constructor here, including its checks of the verifier and the key registry.
const { data: runtime } = await pub.call({ account: ANY, data });
const [gas, price] = await Promise.all([pub.estimateGas({ account: ANY, data, stateOverride: [{ address: ANY, balance: 10n ** 20n }] }).catch(() => pub.estimateGas({ account: ANY, data })), pub.getGasPrice()]);
const identity = ((await pub.getCode({ address: IDENTITY })) ?? '0x').length > 2;
console.log(`Network accepts the factory: ${size(runtime)} bytes, cost about ${formatEther(gas * price)} ETH.\nLimit per treasury: ${CAP} ETH, ETH only. Not audited.`);
if (!send) { console.log('Nothing was sent. To deploy: npm run deploy -- --send'); process.exit(0); }

// Forge signs, so the key stays in its encrypted file and never enters this script.
const signer = env.DEPLOY_UNLOCKED ? ['--unlocked', '--from', env.DEPLOY_UNLOCKED] : ['--account', 'veyth'];
const r = spawnSync(existsSync(forge) ? forge : 'forge', ['create', 'src/VeythTreasuryFactory.sol:VeythTreasuryFactory', '--rpc-url', RPC, '--broadcast', ...signer, '--constructor-args', VERIFIER, REGISTRY, parseEther(CAP).toString(), '0'],
  { cwd: at('../../contracts'), stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8' });
process.stdout.write(r.stdout ?? '');
const hash = /Transaction hash: (0x[0-9a-f]{64})/i.exec(r.stdout ?? '')?.[1];
if (!hash) fail('Forge did not report a transaction. Check the account on the explorer before trying again.');
const receipt = await pub.waitForTransactionReceipt({ hash });
if (receipt.status !== 'success') fail(`The deployment failed: ${hash}`);
const factory = getAddress(receipt.contractAddress), code = await pub.getCode({ address: factory });
if (code !== runtime) fail(`The code at ${factory} is not the code that was checked. Do not use it.`);
mkdirSync(dir, { recursive: true });
writeFileSync(out, JSON.stringify({ chainId: 4663, factory, verifier: VERIFIER, registry: REGISTRY, ...(identity && { identity: IDENTITY }), deployBlock: Number(receipt.blockNumber), factoryCodeHash: keccak256(code), transaction: hash }, null, 2) + '\n');
console.log(`Deployed: ${factory}\nWritten: ${out}`);
