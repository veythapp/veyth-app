// The payer: runs on the agent owner's machine, holds the agent's wallet key and pays what the gateway queued.
// Trust: a hostile gateway can at most make it spend within the allowance, to approved recipients. It only ever
// signs agentSpend with no value, on a treasury owned by the account it was connected to.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { BaseError, createPublicClient, encodeFunctionData, erc20Abi, formatUnits, getAddress, http, keccak256, parseUnits, zeroAddress, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { factoryAbi, treasuryAbi } from '../../web/src/chain/abi.ts';

interface Sealed { salt: string; iv: string; data: string }
interface Entry { id: number; created: number; hash: Hex; raw: Hex; nonce: number; status: 'sent' | 'paid' | 'failed'; detail?: string; reported: boolean }
interface State { version: 1; gateway: string; agentId: number; owner: Address; chainId: number; address: Address; key: Sealed; token: Sealed; journal: Entry[] }
interface Payment { id: number; treasury: Address; allowance: number; recipient: Address; amount: string; reason: string; created: number }

const N = 1 << 17;
export function seal(v: string, password: string): Sealed {
  const salt = randomBytes(16), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', scryptSync(password, salt, 32, { N, maxmem: 256 * N * 8 }), iv);
  return { salt: salt.toString('hex'), iv: iv.toString('hex'), data: Buffer.concat([c.update(v, 'utf8'), c.final(), c.getAuthTag()]).toString('hex') };
}
export function unseal(s: Sealed, password: string): string {
  const b = Buffer.from(s.data, 'hex'), d = createDecipheriv('aes-256-gcm', scryptSync(password, Buffer.from(s.salt, 'hex'), 32, { N, maxmem: 256 * N * 8 }), Buffer.from(s.iv, 'hex'));
  d.setAuthTag(b.subarray(-16));
  try { return Buffer.concat([d.update(b.subarray(0, -16)), d.final()]).toString('utf8'); } catch { throw new Error('Wrong password.'); }
}

const same = (e: Entry, p: Payment) => e.id === p.id && e.created === p.created;
class Stop extends Error {}
class Busy extends Error {}
export interface PayerOptions { gateway: string; rpc: string; dir: string; password: string; token?: string; deployments: URL; log?: (s: string) => void; every?: number }

export async function payer(o: PayerOptions) {
  const log = o.log ?? ((m) => console.log(`${new Date().toISOString().slice(11, 19)}  ${m}`));
  const instance = randomUUID();
  const client = createPublicClient({ transport: http(o.rpc, { timeout: 15_000 }), pollingInterval: 500 });
  mkdirSync(o.dir, { recursive: true });
  let auth = o.token ?? '';
  const call = async <T>(path: string, body: Record<string, unknown> = {}): Promise<T> => {
    const r = await fetch(o.gateway + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${auth}` }, body: JSON.stringify({ ...body, instance }), signal: AbortSignal.timeout(20_000) });
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    if (r.status === 401) throw new Stop(j.error ?? 'This payer was removed.');
    if (r.status === 409 && path === '/payer/hello') throw new Busy(j.error);
    if (!r.ok) throw new Error(j.error ?? `The gateway answered ${r.status}.`);
    return j as T;
  };
  type Hello = { agentId: number; name: string; owner: Address; chainId: number; wallet: Address | null; open: Payment[] };

  // ---- wallet and journal on disk
  let file: string, state: State, account: PrivateKeyAccount;
  const save = () => { writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 1), { mode: 0o600, flush: true }); renameSync(`${file}.tmp`, file); };
  if (!auth) {
    const saved = readdirSync(o.dir).filter((f) => /^agent-.+\.json$/.test(f));
    if (saved.length !== 1) throw new Stop(saved.length ? 'Several payers are saved here. Start one with its own token.' : 'Start it with the token from the agent page.');
    auth = unseal((JSON.parse(readFileSync(join(o.dir, saved[0]!), 'utf8')) as State).token, o.password);
  }
  // After a restart the gateway still counts the old run for a few seconds.
  const greet = async (): Promise<Hello> => { for (let i = 0; ; i++) try { return await call<Hello>('/payer/hello'); } catch (e) { if (!(e instanceof Busy) || i >= 10) throw e; if (!i) log('Waiting for the previous run to end.'); await new Promise((d) => setTimeout(d, 2000)); } };
  const hello = await greet();
  const beat = setInterval(() => void call('/payer/beat').catch(() => {}), 5000);
  const chainId = await client.getChainId();
  if (chainId !== hello.chainId) throw new Stop(`The gateway uses network ${hello.chainId}, but the RPC answers for ${chainId}.`);
  file = join(o.dir, `agent-${chainId}-${hello.agentId}-${hello.owner.slice(2, 10).toLowerCase()}.json`);
  if (existsSync(file)) {
    state = JSON.parse(readFileSync(file, 'utf8'));
    if (state.owner !== hello.owner || state.agentId !== hello.agentId || state.gateway !== o.gateway) throw new Stop('This wallet was made for a different owner, agent or gateway.');
    account = privateKeyToAccount(unseal(state.key, o.password) as Hex);
    if (o.token) { state.token = seal(o.token, o.password); save(); }
  } else {
    const key = generatePrivateKey();
    account = privateKeyToAccount(key);
    state = { version: 1, gateway: o.gateway, agentId: hello.agentId, owner: hello.owner, chainId, address: account.address, key: seal(key, o.password), token: seal(auth, o.password), journal: [] };
    save();
    log(`Made a new wallet for ${hello.name}: ${account.address}`);
  }
  if (hello.wallet !== account.address) {
    const { nonce } = await call<{ nonce: Hex }>('/payer/challenge', { wallet: account.address });
    const signature = await account.signTypedData({ domain: { name: 'VEYTH Gateway', version: '1', chainId }, primaryType: 'LinkAgentWallet',
      types: { LinkAgentWallet: [{ name: 'account', type: 'address' }, { name: 'owner', type: 'address' }, { name: 'agentId', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] },
      message: { account: account.address, owner: hello.owner, agentId: BigInt(hello.agentId), nonce } });
    await call('/payer/link', { wallet: account.address, nonce, signature });
    log('Linked the wallet to the agent.');
  }
  const { factory } = JSON.parse(readFileSync(new URL(`${chainId}.json`, o.deployments), 'utf8')) as { factory: Address };

  const report = async (e: Entry) => {
    await call('/payer/report', { id: e.id, status: e.status, tx: e.hash, detail: e.detail ?? '' });
    e.reported = true; save();
  };
  /** Follows one signed transaction to its end. It is sent again as is, never signed anew. */
  const settle = async (e: Entry) => {
    for (let i = 0, gone = 0; e.status === 'sent' && i < 240; i++) {
      const r = await client.getTransactionReceipt({ hash: e.hash }).catch(() => null);
      if (r) { e.status = r.status === 'success' ? 'paid' : 'failed'; if (e.status === 'failed') e.detail = 'The contract refused it. No funds moved.'; break; }
      if ((await client.getTransactionCount({ address: account.address })) > e.nonce) {
        // The count and the receipt can come from different nodes. Calling a paid one failed would invite a second payment.
        if (++gone < 10) { await new Promise((d) => setTimeout(d, 1000)); continue; }
        e.status = 'failed'; e.detail = 'Another transaction of this wallet took its place.'; break;
      }
      if (i % 20 === 0) await client.sendRawTransaction({ serializedTransaction: e.raw }).catch(() => {}); // already known is fine
      await new Promise((d) => setTimeout(d, i < 10 ? 500 : 3000));
    }
    if (e.status === 'sent') throw new Error('A payment is still waiting for the network. No new payment starts before it ends.');
    save();
    if (!e.reported) await report(e);
    log(e.status === 'paid' ? `Paid. Transaction ${e.hash}` : `Not paid. ${e.detail}`);
  };
  const refuse = (p: Payment, detail: string) => { log(`Refused payment ${p.id}. ${detail}`); return call('/payer/report', { id: p.id, status: 'refused', detail }); };

  async function pay(p: Payment) {
    const done = state.journal.find((e) => same(e, p));
    if (done) return settle(done);
    const treasury = getAddress(p.treasury), to = getAddress(p.recipient), c = { address: treasury, abi: treasuryAbi } as const, id = BigInt(p.allowance);
    const known = await client.readContract({ address: factory, abi: factoryAbi, functionName: 'isTreasury', args: [treasury] });
    if (!known) return refuse(p, 'That is not a VEYTH treasury.');
    const [owner, a, spendable] = await Promise.all([client.readContract({ ...c, functionName: 'owner' }), client.readContract({ ...c, functionName: 'getAllowance', args: [id] }), client.readContract({ ...c, functionName: 'spendable', args: [id] })]);
    if (owner !== state.owner) return refuse(p, 'The treasury belongs to another account now.');
    if (a.agent !== account.address) return refuse(p, 'The allowance names a different wallet.');
    const decimals = a.asset === zeroAddress ? 18 : await client.readContract({ address: a.asset, abi: erc20Abi, functionName: 'decimals' });
    const amount = parseUnits(p.amount, decimals);
    if (amount <= 0n || amount > spendable) return refuse(p, `The allowance allows ${formatUnits(spendable, decimals)} right now.`);
    if (!a.recipients.includes(to)) return refuse(p, 'The recipient is not approved.');
    const data = encodeFunctionData({ abi: treasuryAbi, functionName: 'agentSpend', args: [id, to, amount] });
    let gas: bigint;
    try { gas = ((await client.estimateGas({ account: account.address, to: treasury, data })) * 13n) / 10n; }
    catch (e) { return refuse(p, e instanceof BaseError ? e.shortMessage.slice(0, 200) : 'The contract refused it.'); }
    const [fees, balance, nonce] = await Promise.all([client.estimateFeesPerGas(), client.getBalance({ address: account.address }), client.getTransactionCount({ address: account.address })]);
    if (balance < gas * fees.maxFeePerGas) return refuse(p, `The agent wallet needs ETH for network fees. Send some to ${account.address}.`);
    const raw = await account.signTransaction({ chainId, type: 'eip1559', to: treasury, data, value: 0n, nonce, gas, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
    const e: Entry = { id: p.id, created: p.created, hash: keccak256(raw), raw, nonce, status: 'sent', reported: false };
    state.journal.push(e); // on disk before it leaves, so a crash can never lead to a second payment
    save();
    log(`Paying ${p.amount} to ${to}${p.reason ? ` for "${p.reason.replace(/[^\x20-\x7e]/g, '?')}"` : ''}`);
    await settle(e);
  }

  // ---- finish what an earlier run left behind
  for (const e of state.journal) if (e.status === 'sent' || !e.reported) await settle(e);
  for (const p of (await call<Hello>('/payer/hello')).open)
    if (!state.journal.some((e) => same(e, p))) await call('/payer/report', { id: p.id, status: 'failed', detail: 'The payer stopped before signing. Nothing was sent.' });

  let live = true, last = '', claimed: Payment | null = null;
  const say = (m: string) => { if (m !== last) log(m); last = m; };
  const loop = (async () => {
    while (live) {
      try {
        const open = state.journal.find((e) => e.status === 'sent' || !e.reported);
        if (open) await settle(open);
        if (claimed) { // the network failed earlier. Meanwhile the owner may have stopped everything.
          const p: Payment = claimed;
          if (!state.journal.some((e) => same(e, p))) {
            const h = await call<Hello & { stopped: boolean }>('/payer/hello');
            const why = h.stopped ? 'Agent activity was stopped before it was signed. Nothing was sent.' : p.created < Date.now() / 1000 - 3600 ? 'The network was away for too long. Nothing was sent.' : '';
            if (why || !h.open.some((x) => x.id === p.id)) { if (why) await call('/payer/report', { id: p.id, status: 'failed', detail: why }); claimed = null; continue; }
          }
          await pay(p); claimed = null;
        }
        const r = await call<{ stopped: boolean; payment: Payment | null }>('/payer/next');
        if (r.payment) { last = ''; claimed = r.payment; await pay(claimed); claimed = null; continue; }
        say(r.stopped ? 'Stopped from the Monitor page. Waiting.' : `Ready. Waiting for payments of ${hello.name}.`);
      } catch (e) {
        if (e instanceof Stop) { log(e.message); throw e; }
        say(e instanceof BaseError ? e.shortMessage : e instanceof Error ? e.message : 'Something went wrong. Trying again.');
      }
      await new Promise((d) => setTimeout(d, o.every ?? 3000));
    }
  })();
  loop.catch(() => {});
  return { address: account.address, file, loop, stop: async () => { live = false; clearInterval(beat); await loop.catch(() => {}); } };
}

const ask = (q: string) => new Promise<string>((done) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl.question(q, (a) => { rl.close(); process.stdout.write('\n'); done(a); });
  (rl as unknown as { _writeToOutput(s: string): void })._writeToOutput = () => {}; // do not echo the password
});

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
  if (existsSync(here('../.env'))) process.loadEnvFile(here('../.env'));
  const env = process.env, dir = env.PAYER_DIR ?? here('../payer-data'), token = process.argv[2] ?? env.PAYER_TOKEN;
  try {
    // node src/payer.ts <token> <address of the gateway>; the address is remembered for the next start.
    const saved = !token && existsSync(dir) ? readdirSync(dir).filter((f) => /^agent-.+\.json$/.test(f)) : [];
    const known = saved.length === 1 ? (JSON.parse(readFileSync(join(dir, saved[0]!), 'utf8')) as State).gateway : undefined;
    const gateway = (process.argv[3] ?? env.GATEWAY_URL ?? known ?? 'http://127.0.0.1:8787').replace(/\/+$/, '');
    if (!/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:|$))/.test(gateway)) throw new Stop('The gateway address must start with https://.');
    const chainId = await fetch(`${gateway}/healthz`, { signal: AbortSignal.timeout(20_000) }).then((r) => r.json()).then((j) => Number((j as { chainId: number }).chainId), () => { throw new Stop(`${gateway} is not reachable. Try again later.`); });
    const password = env.PAYER_PASSWORD ?? (process.stdin.isTTY ? await ask('Password for the agent wallet (at least 12 characters): ') : '');
    if (password.length < 12) throw new Stop('Use a password of at least 12 characters.');
    const p = await payer({ password, token, gateway, dir,
      rpc: env.RPC_URL ?? (chainId === 4663 ? 'https://rpc.mainnet.chain.robinhood.com' : 'http://127.0.0.1:8545'), deployments: new URL('../../web/public/deployments/', import.meta.url) });
    console.log(`Payer ready. Agent wallet ${p.address}\nKeep this window open. Press Ctrl+C to stop.`);
    await p.loop;
  } catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1); }
}
