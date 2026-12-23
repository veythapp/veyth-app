import { createContext, use, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Address, Hex, WalletClient } from 'viem';
import { ConnectButton } from '../ui/panels.tsx';
import { Empty, Note } from '../ui/kit.tsx';
import { chain, gatewayUrl } from './config.ts';
import { explain } from './tx.tsx';
import { useWallet } from './wallet.tsx';

const domain = { name: 'VEYTH Gateway', version: '1', chainId: chain.id } as const;
const types = {
  Login: [{ name: 'account', type: 'address' }, { name: 'expiresAt', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }],
  LinkAgentWallet: [{ name: 'account', type: 'address' }, { name: 'owner', type: 'address' }, { name: 'agentId', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }],
  ResumeAgents: [{ name: 'account', type: 'address' }, { name: 'nonce', type: 'bytes32' }],
} as const;
export const signLink = (w: WalletClient, account: Address, owner: Address, agentId: number, nonce: Hex) =>
  w.signTypedData({ account, domain, types, primaryType: 'LinkAgentWallet', message: { account, owner, agentId: BigInt(agentId), nonce } });
export const signResume = (w: WalletClient, account: Address, nonce: Hex) =>
  w.signTypedData({ account, domain, types, primaryType: 'ResumeAgents', message: { account, nonce } });

class SessionEnded extends Error {}
async function post<T>(path: string, body: unknown, token?: string): Promise<T> {
  const r = await fetch(gatewayUrl + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })
    .catch(() => { throw new Error('The gateway is not reachable. Check that it is running.'); });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && token) throw new SessionEnded(j.error ?? 'Your session ended.');
  if (!r.ok) throw new Error(j.error ?? 'The gateway could not finish this request.');
  return j as T;
}

interface Session { owner: Address; token: string }
interface GatewayState { owner?: Address; login(): Promise<void>; logout(): void; call<T>(path: string, body?: unknown): Promise<T> }
const Ctx = createContext<GatewayState>(null!);
export const useGateway = () => use(Ctx);

/** The session token stays in memory. It ends on logout, on reload, and when the account changes to one that is not being linked. */
export function GatewayProvider({ children }: { children: ReactNode }) {
  const { address, wallet, ready } = useWallet();
  const [session, setSession] = useState<Session>();
  const ref = useRef(session);
  ref.current = session;
  const logout = useCallback(() => { if (ref.current) void post('/session/revoke', {}, ref.current.token).catch(() => {}); setSession(undefined); }, []);
  useEffect(() => { if (!address) logout(); }, [address, logout]);
  const login = async () => {
    if (!wallet || !address || !ready) throw new Error(`Connect your wallet to ${chain.name} first.`);
    const { nonce } = await post<{ nonce: Hex }>('/session/nonce', { address });
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const signature = await wallet.signTypedData({ account: address, domain, types, primaryType: 'Login', message: { account: address, expiresAt: BigInt(expiresAt), nonce } });
    const { token } = await post<{ token: string }>('/session/login', { address, expiresAt, nonce, signature });
    setSession({ owner: address, token });
  };
  const call = useCallback(async <T,>(path: string, body: unknown = {}): Promise<T> => {
    if (!ref.current) throw new Error('Sign in first.');
    try { return await post<T>(path, body, ref.current.token); } catch (e) { if (e instanceof SessionEnded) setSession(undefined); throw e; }
  }, []);
  return <Ctx value={{ owner: session?.owner, login, logout, call }}>{children}</Ctx>;
}

export function GatewayGate({ children, why }: { children: ReactNode; why: string }) {
  const { address } = useWallet();
  const { owner, login, logout } = useGateway();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!address) return <Empty title="Connect to continue" action={<ConnectButton />}>{why}</Empty>;
  if (!owner) return <><Empty title="Sign in with your wallet" action={<button type="button" className="btn" disabled={busy} onClick={() => { setBusy(true); setError(''); login().catch((e) => setError(explain(e))).finally(() => setBusy(false)); }}>{busy ? 'Waiting for your wallet' : 'Sign in'}</button>}>{why} Signing in is free and lasts one hour.</Empty>{error && <Note tone="bad">{error}</Note>}</>;
  return <>{owner !== address && <Note tone="warn">You are signed in as <span className="mono">{owner.slice(0, 6)}…{owner.slice(-4)}</span>, but your wallet now uses another account. <button type="button" className="link" onClick={logout}>Sign out</button></Note>}{children}</>;
}

/** Loads gateway data and refreshes it on demand. */
export function useLoad<T>(path: string, body: unknown = {}, every?: number) {
  const { call } = useGateway();
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const key = JSON.stringify(body);
  const reload = useCallback(() => call<T>(path, JSON.parse(key)).then((d) => { setData(d); setError(''); }, (e) => setError(explain(e))), [call, path, key]);
  useEffect(() => {
    void reload();
    if (!every) return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') void reload(); }, every);
    return () => clearInterval(t);
  }, [reload, every]);
  return { data, error, reload };
}
/** Runs one action at a time and reports its error. */
export function useAct() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const act = (f: () => Promise<unknown>) => { setBusy(true); setError(''); return f().catch((e) => setError(explain(e))).finally(() => setBusy(false)); };
  return { busy, error, setError, act };
}
