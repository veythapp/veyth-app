import { decodeEventLog, encodeFunctionData, erc20Abi, getAbiItem, getAddress, hashTypedData, recoverTypedDataAddress, zeroAddress, type Address, type Hex, type PublicClient, type WalletClient } from 'viem';
import { encodeStartRecovery, encodeTreasuryPqMessage, normalizeTreasuryOperation, toHex, treasuryStructHash, treasuryTypedData, TREASURY_OP, type TreasuryOperation } from '../crypto/index.ts';
import { factoryAbi, treasuryAbi } from './abi.ts';
import { chain, client, quorumRead, type Deployment } from './config.ts';

export interface Asset { address: Address; symbol: string; decimals: number; balance: bigint; cap: bigint }
export interface Allowance {
  id: bigint; agent: Address; asset: Address; revoked: boolean; maxPerTx: bigint; periodCap: bigint; periodSeconds: bigint;
  totalCap: bigint; expiry: bigint; periodStart: bigint; spentInPeriod: bigint; spentTotal: bigint; recipients: readonly Address[]; spendable: bigint;
}
export interface Activity { name: string; args: Record<string, unknown>; tx: Hex; block: bigint; index: number; time: number; treasury: Address }
export interface Treasury {
  address: Address; owner: Address; guardian: Address; frozen: boolean; freezeEpoch: bigint; nonce: bigint; pkFingerprint: Hex;
  ethCap: bigint; maxTokenCap: bigint; assets: Asset[]; allowances: Allowance[]; activity: Activity[]; now: bigint;
  /** The zero address when recovery is not set up. recoveryReadyAt is zero unless a recovery is running. */
  recovery: Address; recoveryKeyFingerprint: Hex; recoveryDelay: bigint; recoveryReadyAt: bigint;
}

export const listTreasuries = (d: Deployment, owner: Address) =>
  client.readContract({ address: d.factory, abi: factoryAbi, functionName: 'treasuriesOf', args: [owner] });

/** The contract only accepts signatures made by a wallet key. A contract wallet, such as a Safe, could deposit but never withdraw. */
export async function requireKeyWallet(a: Address, message: string) {
  const code = await client.getCode({ address: a });
  if (code && !code.toLowerCase().startsWith('0xef0100')) throw new Error(message); // 0xef0100 marks a normal account with EIP-7702
}

type Logs = Awaited<ReturnType<PublicClient['getLogs']>>;
const SPAN = 9_000_000n; // Robinhood Chain serves up to 10 million blocks per request, about 13 days
const RESCAN = 600n; // the newest blocks are read again, in case the network replaced them
const seen = new Map<Address, { to: bigint; logs: Logs; times: Map<bigint, number> }>();

/** Reads the whole history once, then only what is new. */
export async function loadActivity(address: Address, d: Deployment): Promise<Activity[]> {
  const head = await client.getBlockNumber({ cacheTime: 0 }), start = BigInt(d.deployBlock);
  let old = seen.get(address);
  if (old && old.to > head) old = undefined; // the test network was restarted
  const from = old && old.to - RESCAN > start ? old.to - RESCAN : start;
  const parts: Promise<Logs>[] = [];
  for (let a = from; a <= head; a += SPAN) parts.push(client.getLogs({ address, fromBlock: a, toBlock: a + SPAN - 1n < head ? a + SPAN - 1n : head }));
  const logs = [...(old?.logs.filter((l) => l.blockNumber! < from) ?? []), ...(await Promise.all(parts)).flat()];
  const times = new Map(old?.times);
  for (const n of times.keys()) if (n >= from) times.delete(n);
  await Promise.all([...new Set(logs.map((l) => l.blockNumber!))].filter((n) => !times.has(n)).map(async (n) => times.set(n, Number((await client.getBlock({ blockNumber: n })).timestamp))));
  seen.set(address, { to: head, logs, times });
  return logs.map((l) => {
    const e = decodeEventLog({ abi: treasuryAbi, data: l.data, topics: l.topics });
    return { name: e.eventName, args: e.args as Record<string, unknown>, tx: l.transactionHash!, block: l.blockNumber!, index: l.logIndex!, time: times.get(l.blockNumber!)!, treasury: address };
  }).reverse();
}

export async function loadTreasury(address: Address, d: Deployment): Promise<Treasury> {
  const known = await client.readContract({ address: d.factory, abi: factoryAbi, functionName: 'isTreasury', args: [address] });
  if (!known) throw new Error('This address is not a VEYTH treasury on this network.');
  const c = { address, abi: treasuryAbi } as const;
  const [owner, guardian, frozen, freezeEpoch, nonce, pkFingerprint, ethCap, maxTokenCap, count, eth, block, activity, recovery, recoveryKeyFingerprint, recoveryDelay, recoveryReadyAt] = await Promise.all([
    client.readContract({ ...c, functionName: 'owner' }), client.readContract({ ...c, functionName: 'guardian' }),
    client.readContract({ ...c, functionName: 'frozen' }), client.readContract({ ...c, functionName: 'freezeEpoch' }),
    client.readContract({ ...c, functionName: 'nonce' }), client.readContract({ ...c, functionName: 'pkFingerprint' }),
    client.readContract({ ...c, functionName: 'ethCap' }), client.readContract({ ...c, functionName: 'maxTokenCap' }),
    client.readContract({ ...c, functionName: 'allowanceCount' }), client.getBalance({ address }), client.getBlock(), loadActivity(address, d),
    client.readContract({ ...c, functionName: 'recovery' }), client.readContract({ ...c, functionName: 'recoveryKeyFingerprint' }),
    client.readContract({ ...c, functionName: 'recoveryDelay' }), client.readContract({ ...c, functionName: 'recoveryReadyAt' }),
  ]);
  const tokens = activity.filter((a) => a.name === 'AssetAdded').map((a) => ({ token: a.args.token as Address, cap: a.args.cap as bigint })).reverse();
  const [assets, allowances] = await Promise.all([
    Promise.all(tokens.map(async ({ token, cap }): Promise<Asset> => {
      const t = { address: token, abi: erc20Abi } as const;
      const [symbol, decimals, balance] = await Promise.all([
        client.readContract({ ...t, functionName: 'symbol' }).catch(() => 'TOKEN'), client.readContract({ ...t, functionName: 'decimals' }).catch(() => 18),
        client.readContract({ ...c, functionName: 'balanceOf', args: [token] })]);
      return { address: token, symbol: symbol.slice(0, 12), decimals, balance, cap };
    })),
    Promise.all(Array.from({ length: Number(count) }, async (_, i): Promise<Allowance> => {
      const id = BigInt(i);
      const [a, spendable] = await Promise.all([client.readContract({ ...c, functionName: 'getAllowance', args: [id] }), client.readContract({ ...c, functionName: 'spendable', args: [id] })]);
      return { id, ...a, spendable };
    })),
  ]);
  return {
    address, owner, guardian, frozen, freezeEpoch, nonce, pkFingerprint, ethCap, maxTokenCap, allowances, activity, now: block.timestamp, recovery, recoveryKeyFingerprint, recoveryDelay, recoveryReadyAt,
    assets: [{ address: zeroAddress, symbol: 'ETH', decimals: 18, balance: eth, cap: ethCap }, ...assets],
  };
}

type Distribute<T> = T extends unknown ? Omit<T, 'chainId' | 'treasury' | 'nonce' | 'deadline'> : never;
export type OwnerAction = Distribute<TreasuryOperation>;
const FN = { Withdraw: 'withdraw', SetAllowance: 'setAllowance', SetGuardian: 'setGuardian', AddAsset: 'addAsset', Unfreeze: 'unfreeze', SetRecovery: 'setRecovery', RotateKey: 'rotateKey' } as const;
const OP = { Withdraw: TREASURY_OP.withdraw, SetAllowance: TREASURY_OP.setAllowance, SetGuardian: TREASURY_OP.setGuardian, AddAsset: TREASURY_OP.addAsset, Unfreeze: TREASURY_OP.unfreeze, SetRecovery: TREASURY_OP.setRecovery, RotateKey: TREASURY_OP.rotateKey } as const;
export const DEADLINE_SECONDS = 1200n;

/** Builds one owner operation and collects both signatures. The digest and the PQ message are checked against the contract before anything is signed. */
export async function signOwnerAction(o: {
  action: OwnerAction; treasury: Address; owner: Address; wallet: WalletClient; signPq: (m: Uint8Array) => Uint8Array; step: (s: string) => void;
  /** RotateKey only: the new key signs the same message. */
  newKey?: { publicKey: Hex; sign(m: Uint8Array): Hex };
}): Promise<{ to: Address; data: Hex; value: bigint }> {
  const c = { address: o.treasury, abi: treasuryAbi } as const;
  o.step('Reading treasury state');
  const { nonce, time } = await quorumRead(async (r, blockNumber) => {
    const [n, b] = await Promise.all([r.readContract({ ...c, functionName: 'nonce', blockNumber }), r.getBlock({ blockNumber })]);
    return { nonce: n, time: b.timestamp };
  });
  const op = normalizeTreasuryOperation({ ...o.action, chainId: BigInt(chain.id), treasury: o.treasury, nonce, deadline: time + DEADLINE_SECONDS } as TreasuryOperation);
  const typed = treasuryTypedData(op) as unknown as Parameters<typeof hashTypedData>[0];
  const structHash = treasuryStructHash(op);
  const message = encodeTreasuryPqMessage(op);
  o.step('Checking the message with the contract');
  const [digest, pqMessage] = await quorumRead((r, blockNumber) => Promise.all([
    r.readContract({ ...c, functionName: 'authDigest', args: [structHash], blockNumber }),
    r.readContract({ ...c, functionName: 'authPqMessage', args: [OP[op.kind], structHash], blockNumber })]));
  if (digest !== hashTypedData(typed) || pqMessage !== toHex(message)) throw new Error('The contract expects a different message. Nothing was signed.');
  o.step('Signing with your post-quantum key');
  const pqSig = toHex(o.signPq(message));
  o.step('Waiting for your wallet signature');
  const ecdsa = await o.wallet.signTypedData({ ...typed, account: o.owner } as Parameters<WalletClient['signTypedData']>[0]);
  const signer = await recoverTypedDataAddress({ ...typed, signature: ecdsa } as Parameters<typeof recoverTypedDataAddress>[0]);
  if (getAddress(signer) !== getAddress(o.owner)) throw new Error('The signature came from a different account than the treasury owner.');
  const { chainId: _c, treasury: _t, kind, ...struct } = op;
  return { to: o.treasury, value: 0n, data: encodeFunctionData({ abi: [getAbiItem({ abi: treasuryAbi, name: FN[kind] })], functionName: FN[kind], args: kind === 'RotateKey' ? [struct, o.newKey!.publicKey, ecdsa, pqSig, o.newKey!.sign(message)] : [struct, ecdsa, pqSig] } as never) };
}

/** The recovery key signs; the recovery wallet sends the result as an ordinary transaction. */
export async function prepareStartRecovery(o: { treasury: Address; newOwner: Address; publicKey: Hex; fingerprint: Hex; signPq: (m: Uint8Array) => Uint8Array; step: (s: string) => void }) {
  const c = { address: o.treasury, abi: treasuryAbi } as const;
  o.step('Reading treasury state');
  const { epoch, time } = await quorumRead(async (r, blockNumber) => {
    const [e, b] = await Promise.all([r.readContract({ ...c, functionName: 'recoveryEpoch', blockNumber }), r.getBlock({ blockNumber })]);
    return { epoch: e, time: b.timestamp };
  });
  const s = { newOwner: o.newOwner, newKeyFingerprint: o.fingerprint, recoveryEpoch: epoch, deadline: time + DEADLINE_SECONDS };
  const { structHash, message } = encodeStartRecovery({ ...s, chainId: BigInt(chain.id), treasury: o.treasury });
  o.step('Checking the message with the contract');
  const expected = await quorumRead((r, blockNumber) => r.readContract({ ...c, functionName: 'authPqMessage', args: [TREASURY_OP.startRecovery, structHash], blockNumber }));
  if (expected !== toHex(message)) throw new Error('The contract expects a different message. Nothing was signed.');
  o.step('Signing with the recovery key');
  return { to: o.treasury, value: 0n, data: encodeFunctionData({ abi: treasuryAbi, functionName: 'startRecovery', args: [s, o.publicKey, toHex(o.signPq(message))] }) };
}
