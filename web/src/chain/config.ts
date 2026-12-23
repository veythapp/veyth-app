import { createPublicClient, defineChain, http, type Address, type Hex, type PublicClient } from 'viem';

const local = defineChain({
  id: 31337, name: 'Local test network', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [import.meta.env.VITE_LOCAL_RPC ?? 'http://127.0.0.1:8545'] } }, testnet: true,
});
const robinhood = defineChain({
  id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  // The first one also serves history, so it must keep old logs.
  rpcUrls: { default: { http: (import.meta.env.VITE_RPC_URLS as string | undefined)?.split(',') ?? ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com'] } },
  blockExplorers: { default: { name: 'Blockscout', url: 'https://robinhoodchain.blockscout.com' } },
});

export const chain = import.meta.env.VITE_CHAIN_ID === '4663' ? robinhood : local;
export const isLocal = chain.id === 31337;
export { gatewayUrl } from '../site.ts';
export const explorer = (kind: 'tx' | 'address', v: string) =>
  'blockExplorers' in chain && chain.blockExplorers ? `${chain.blockExplorers.default.url}/${kind}/${v}` : undefined;

export const clients: PublicClient[] = chain.rpcUrls.default.http.map((url) =>
  createPublicClient({ chain, transport: http(url), pollingInterval: isLocal ? 250 : 2000 }) as PublicClient);
export const client = clients[0]!;

export interface Deployment {
  chainId: number; factory: Address; verifier: Address; registry: Address; identity?: Address; testToken?: Address;
  deployBlock: number; factoryCodeHash: Hex;
}

/** null when VEYTH has no contracts on this network. */
export async function loadDeployment(): Promise<Deployment | null> {
  const r = await fetch(`/deployments/${chain.id}.json`);
  if (!r.ok || !r.headers.get('content-type')?.includes('json')) return null;
  const d = (await r.json()) as Deployment;
  if (d.chainId !== chain.id) throw new Error('The deployment file belongs to another network.');
  return d;
}

const stable = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `${x}n` : x));

/** Runs a read on every configured RPC at one block and refuses to continue when they disagree. */
export async function quorumRead<T>(read: (c: PublicClient, blockNumber: bigint) => Promise<T>): Promise<T> {
  const heads = await Promise.all(clients.map((c) => c.getBlockNumber({ cacheTime: 0 })));
  const block = heads.reduce((a, b) => (a < b ? a : b));
  const results = await Promise.all(clients.map((c) => read(c, block)));
  if (new Set(results.map(stable)).size !== 1) throw new Error('The network nodes returned different answers. Nothing was signed. Try again shortly.');
  return results[0]!;
}
