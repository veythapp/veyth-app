import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createWalletClient, custom, getAddress, numberToHex, type Address, type EIP1193Provider, type WalletClient } from 'viem';
import { chain, client, isLocal } from './config.ts';

export interface WalletOption { id: string; name: string; icon?: string; provider: EIP1193Provider }
interface WalletState {
  options: WalletOption[]; address?: Address; chainId?: number; walletName?: string; wallet?: WalletClient; balance?: bigint;
  testAccounts: Address[]; ready: boolean;
  connect(o: WalletOption): Promise<void>; disconnect(): void; switchChain(): Promise<void>; useTestAccount(a: Address): void; refreshBalance(): void;
}
const Ctx = createContext<WalletState>(null!);
export const useWallet = () => use(Ctx);

/** On the local chain Anvil holds the funded test accounts itself, so its RPC acts as a wallet. No keys live in this app. */
function localProvider() {
  let selected: Address | undefined;
  const provider = {
    async request({ method, params }: { method: string; params?: unknown }) {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') {
        const all = (await client.request({ method: 'eth_accounts' as never })) as Address[];
        selected ??= all[0]!;
        return [selected];
      }
      return client.request({ method, params } as never);
    },
    on() {}, removeListener() {},
  } as unknown as EIP1193Provider;
  return { provider, select: (a: Address) => { selected = a; } };
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [found, setFound] = useState<WalletOption[]>([]);
  const [current, setCurrent] = useState<WalletOption>();
  const [address, setAddress] = useState<Address>();
  const [chainId, setChainId] = useState<number>();
  const [balance, setBalance] = useState<bigint>();
  const [testAccounts, setTest] = useState<Address[]>([]);
  const local = useRef(isLocal ? localProvider() : null);

  useEffect(() => {
    const onAnnounce = (e: Event) => {
      const { info, provider } = (e as CustomEvent).detail ?? {};
      if (typeof info?.uuid !== 'string' || !provider) return;
      const icon = typeof info.icon === 'string' && info.icon.startsWith('data:image/') ? info.icon : undefined;
      setFound((f) => (f.some((x) => x.id === info.uuid) ? f : [...f, { id: info.uuid, name: String(info.name).slice(0, 40), icon, provider }]));
    };
    window.addEventListener('eip6963:announceProvider', onAnnounce);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    return () => window.removeEventListener('eip6963:announceProvider', onAnnounce);
  }, []);

  const disconnect = useCallback(() => { setCurrent(undefined); setAddress(undefined); setChainId(undefined); setBalance(undefined); }, []);

  const connect = useCallback(async (o: WalletOption) => {
    const accounts = (await o.provider.request({ method: 'eth_requestAccounts' })) as string[];
    if (!accounts[0]) throw new Error('The wallet did not share an account.');
    const id = Number(await o.provider.request({ method: 'eth_chainId' }));
    if (o.id === 'local') setTest(((await client.request({ method: 'eth_accounts' as never })) as string[]).slice(0, 8).map((a) => getAddress(a)));
    setCurrent(o); setAddress(getAddress(accounts[0])); setChainId(id);
  }, []);

  useEffect(() => {
    if (!current) return;
    const onAccounts = (a: string[]) => (a[0] ? setAddress(getAddress(a[0])) : disconnect());
    const onChain = (c: string) => setChainId(Number(c));
    current.provider.on('accountsChanged', onAccounts);
    current.provider.on('chainChanged', onChain);
    current.provider.on('disconnect', disconnect);
    return () => {
      current.provider.removeListener('accountsChanged', onAccounts);
      current.provider.removeListener('chainChanged', onChain);
      current.provider.removeListener('disconnect', disconnect);
    };
  }, [current, disconnect]);

  const refreshBalance = useCallback(() => {
    if (address) client.getBalance({ address }).then(setBalance, () => setBalance(undefined));
  }, [address]);
  useEffect(() => {
    setBalance(undefined);
    refreshBalance();
    const t = setInterval(refreshBalance, 12_000);
    return () => clearInterval(t);
  }, [refreshBalance]);

  const switchChain = useCallback(async () => {
    if (!current) return;
    const hex = numberToHex(chain.id);
    try {
      await current.provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] });
    } catch (e) {
      if ((e as { code?: number }).code !== 4902) throw e;
      await current.provider.request({
        method: 'wallet_addEthereumChain',
        params: [{ chainId: hex, chainName: chain.name, nativeCurrency: chain.nativeCurrency, rpcUrls: [...chain.rpcUrls.default.http],
          ...('blockExplorers' in chain && chain.blockExplorers ? { blockExplorerUrls: [chain.blockExplorers.default.url] } : {}) }],
      } as never);
    }
    setChainId(Number(await current.provider.request({ method: 'eth_chainId' })));
  }, [current]);

  const wallet = useMemo(
    () => (current && address ? createWalletClient({ account: address, chain, transport: custom(current.provider) }) : undefined), [current, address]);
  const options = useMemo(
    () => (local.current ? [...found, { id: 'local', name: 'Local test wallet', provider: local.current.provider }] : found), [found]);
  const value: WalletState = {
    options, address, chainId, walletName: current?.name, wallet, balance, ready: !!address && chainId === chain.id,
    testAccounts: current?.id === 'local' ? testAccounts : [], connect, disconnect, switchChain, refreshBalance,
    useTestAccount: (a) => { local.current?.select(a); setAddress(a); },
  };
  return <Ctx value={value}>{children}</Ctx>;
}
