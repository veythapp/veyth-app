import { createContext, use, useCallback, useEffect, useState, type ReactNode } from 'react';
import { getAddress, isAddress, type Address } from 'viem';
import { chain, loadDeployment, type Deployment } from './config.ts';
import { listTreasuries, loadTreasury, type Treasury } from './treasury.ts';
import { explain, useTx } from './tx.tsx';
import { useWallet } from './wallet.tsx';

interface Store {
  deployment: Deployment | null | undefined; error?: string; loading: boolean;
  /** Treasuries owned by the connected account, then ones opened by address. */
  treasuries: Treasury[]; reload(): Promise<void>; watch(a: Address): Promise<Treasury>;
}
const Ctx = createContext<Store>(null!);
export const useStore = () => use(Ctx);
const slot = `veyth.watch.${chain.id}`;
const readWatch = (): Address[] => {
  try { return (JSON.parse(localStorage.getItem(slot) ?? '[]') as unknown[]).filter((x): x is Address => typeof x === 'string' && isAddress(x)); } catch { return []; }
};

export function StoreProvider({ children }: { children: ReactNode }) {
  const { address } = useWallet();
  const { version } = useTx();
  const [deployment, setDeployment] = useState<Deployment | null>();
  const [treasuries, setTreasuries] = useState<Treasury[]>([]);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  useEffect(() => { loadDeployment().then(setDeployment, (e) => { setDeployment(null); setError(explain(e)); }); }, []);

  const load = useCallback(async (alive: () => boolean) => {
    if (!deployment || !address) { setTreasuries([]); return; }
    setLoading(true);
    try {
      const owned = [...new Set((await listTreasuries(deployment, address)).map((a) => getAddress(a)))];
      const watched = readWatch().filter((a) => !owned.includes(a));
      const [mine, others] = await Promise.all([
        Promise.all(owned.map((a) => loadTreasury(a, deployment))), Promise.allSettled(watched.map((a) => loadTreasury(a, deployment)))]);
      if (!alive()) return;
      setTreasuries([...mine, ...others.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))]);
      setError(undefined);
    } catch (e) { if (alive()) setError(explain(e)); } finally { if (alive()) setLoading(false); }
  }, [deployment, address]);

  useEffect(() => {
    let live = true;
    void load(() => live);
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(() => live); }, 20_000);
    return () => { live = false; clearInterval(t); };
  }, [load, version]);

  return (
    <Ctx value={{
      deployment, treasuries, error, loading, reload: () => load(() => true),
      watch: async (a) => {
        if (!deployment) throw new Error('VEYTH is not deployed on this network.');
        const t = await loadTreasury(a, deployment);
        try { localStorage.setItem(slot, JSON.stringify([...new Set([...readWatch(), a])].slice(-20))); } catch { /* storage unavailable */ }
        await load(() => true);
        return t;
      },
    }}>{children}</Ctx>
  );
}
