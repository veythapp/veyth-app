import { existsSync, readFileSync } from 'node:fs';
import { createPublicClient, encodeFunctionData, parseEventLogs, erc20Abi, formatUnits, getAddress, http, isAddress, parseUnits, zeroAddress, type Address, type Hex } from 'viem';
import { factoryAbi, identityAbi, treasuryAbi } from '../../web/src/chain/abi.ts';
import { num, Refusal, type Row } from './core.ts';

export const addr = (v: unknown, name: string): Address => {
  if (typeof v !== 'string' || !isAddress(v)) throw new Refusal(`${name} is not a valid address.`);
  return getAddress(v);
};

/** Read-only network access. The gateway holds no wallet key and can never move funds. */
export function chainReader(chainId: number, rpc: string, deploymentDir: URL) {
  const client = createPublicClient({ transport: http(rpc, { timeout: 10_000 }) });
  const deployment = () => {
    const f = new URL(`${chainId}.json`, deploymentDir);
    if (!existsSync(f)) throw new Refusal('VEYTH is not deployed on this network.', 503);
    return JSON.parse(readFileSync(f, 'utf8')) as { factory: Address; identity?: Address };
  };
  const known = async (v: unknown) => {
    const address = addr(v, 'Treasury');
    if (!(await client.readContract({ address: deployment().factory, abi: factoryAbi, functionName: 'isTreasury', args: [address] }))) throw new Refusal('That is not a VEYTH treasury.');
    return { address, abi: treasuryAbi } as const;
  };
  const token = async (asset: Address) => asset === zeroAddress ? { symbol: 'ETH', decimals: 18 } : {
    symbol: await client.readContract({ address: asset, abi: erc20Abi, functionName: 'symbol' }), decimals: await client.readContract({ address: asset, abi: erc20Abi, functionName: 'decimals' }) };
  const allowance = async (treasury: unknown, id: unknown) => {
    const c = await known(treasury), n = BigInt(num(id, 'Allowance number', 0, 1e9));
    const [count, frozen, block] = await Promise.all([client.readContract({ ...c, functionName: 'allowanceCount' }), client.readContract({ ...c, functionName: 'frozen' }), client.getBlock()]);
    if (n >= count) throw new Refusal('That allowance does not exist.');
    const [a, spendable] = await Promise.all([client.readContract({ ...c, functionName: 'getAllowance', args: [n] }), client.readContract({ ...c, functionName: 'spendable', args: [n] })]);
    const t = await token(a.asset), f = (v: bigint) => formatUnits(v, t.decimals);
    const used = block.timestamp >= a.periodStart + a.periodSeconds ? 0n : a.spentInPeriod;
    return { c, a, t, n, frozen, spendable, used, time: block.timestamp, view: {
      allowanceId: Number(n), agent: a.agent, asset: t.symbol, assetAddress: a.asset, revoked: a.revoked, frozen, maxPerPayment: f(a.maxPerTx), periodSeconds: Number(a.periodSeconds), periodBudget: f(a.periodCap), spentThisPeriod: f(used),
      lifetimeBudget: f(a.totalCap), spentLifetime: f(a.spentTotal), spendableNow: f(spendable), expires: new Date(Number(a.expiry) * 1000).toISOString(), recipients: a.recipients } };
  };
  return {
    chainId,
    /** True when the transaction holds exactly this payment. */
    async spent(tx: string, p: Row) {
      if (!/^0x[0-9a-f]{64}$/i.test(tx)) return false;
      const r = await client.getTransactionReceipt({ hash: tx as Hex }).catch(() => null);
      if (r?.status !== 'success') return false;
      return Promise.any(parseEventLogs({ abi: treasuryAbi, eventName: 'AgentSpent', logs: r.logs }).map(async (l) => {
        const ok = getAddress(l.address) === p.treasury && Number(l.args.allowanceId) === p.allowance && getAddress(l.args.recipient) === p.recipient && l.args.amount === parseUnits(p.amount, (await token(l.args.asset)).decimals);
        if (!ok) throw new Error('other payment');
        return true;
      })).catch(() => false);
    },
    async owns(id: unknown, who: Address) {
      const reg = deployment().identity;
      if (!reg) throw new Refusal('No identity registry is configured on this network.');
      const agentId = BigInt(num(id, 'Identity number', 1, 1e12));
      const owner = await client.readContract({ address: reg, abi: identityAbi, functionName: 'ownerOf', args: [agentId] }).catch(() => zeroAddress);
      if (getAddress(owner) !== who) throw new Refusal('Your account does not own that identity.');
      return `eip155:${chainId}:${reg}/${agentId}`;
    },
    async treasury(v: unknown) {
      const c = await known(v);
      const [owner, guardian, frozen, count, eth] = await Promise.all([client.readContract({ ...c, functionName: 'owner' }), client.readContract({ ...c, functionName: 'guardian' }), client.readContract({ ...c, functionName: 'frozen' }), client.readContract({ ...c, functionName: 'allowanceCount' }), client.getBalance({ address: c.address })]);
      return { treasury: c.address, chainId, owner, guardian: guardian === zeroAddress ? null : guardian, frozen, allowances: Number(count), balanceEth: formatUnits(eth, 18) };
    },
    allowance,
    async evaluate(b: Row) {
      const { c, a, t, n, frozen, used, time, view } = await allowance(b.treasury, b.allowanceId);
      const to = addr(b.recipient, 'Recipient');
      if (typeof b.amount !== 'string' || !/^\d+(\.\d+)?$/.test(b.amount) || (b.amount.split('.')[1] ?? '').length > t.decimals) throw new Refusal('Amount must be a decimal string, such as "0.05".');
      const v = parseUnits(b.amount, t.decimals);
      const balance = await client.readContract({ ...c, functionName: 'balanceOf', args: [a.asset] });
      const reasons = [
        frozen && 'The treasury is frozen.', a.revoked && 'The allowance is revoked.', time > a.expiry && 'The allowance has expired.', v === 0n && 'The amount is zero.', v > a.maxPerTx && 'The amount is above the per-payment limit.',
        used + v > a.periodCap && 'The period budget would be exceeded.', a.spentTotal + v > a.totalCap && 'The lifetime budget would be exceeded.', !a.recipients.some((r) => getAddress(r) === to) && 'The recipient is not approved.', v > balance && 'The treasury balance is too low.',
      ].filter((x): x is string => !!x);
      return { allowed: reasons.length === 0, reasons, recipient: to, allowance: view, transaction: { chainId, from: a.agent, to: c.address, value: '0x0', data: encodeFunctionData({ abi: treasuryAbi, functionName: 'agentSpend', args: [n, to, v] }) } };
    },
  };
}
export type Chain = ReturnType<typeof chainReader>;
