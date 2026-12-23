import { OctagonX } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Hex } from 'viem';
import { GatewayGate, signResume, useAct, useGateway, useLoad } from '../chain/gateway.tsx';
import { useStore } from '../chain/store.tsx';
import { useWallet } from '../chain/wallet.tsx';
import { Field, Note, short, when } from '../ui/kit.tsx';

interface Entry { id: number; at: number; level: 'info' | 'warn'; event: string; detail: string }
interface Data { stopped: boolean; reason: string | null; log: Entry[]; more: boolean }

export default function Monitor() {
  return (
    <>
      <div className="page-head"><div><h1>Monitor</h1><p>Warnings from your treasuries, and a stop switch for agent runs, payers, MCP payments and paper trades.</p></div></div>
      <Warnings />
      <GatewayGate why="The stop switch and the log belong to your account."><Console /></GatewayGate>
    </>
  );
}

function Warnings() {
  const { treasuries } = useStore();
  const { address } = useWallet();
  const list = treasuries.filter((t) => t.owner === address).flatMap((t) => {
    const out: [string, string][] = [];
    if (t.recoveryReadyAt) out.push([`${t.address}r`, `A recovery of treasury ${short(t.address)} is running. It can finish ${when(t.recoveryReadyAt)}.`]);
    else if (BigInt(t.recovery) === 0n) out.push([`${t.address}n`, `Treasury ${short(t.address)} has no recovery wallet. A lost key file or wallet would lock its funds.`]);
    if (t.frozen) out.push([`${t.address}f`, `Treasury ${short(t.address)} is frozen. Agents cannot spend.`]);
    for (const a of t.allowances) {
      if (a.revoked || a.expiry < t.now) continue;
      const n = `Allowance ${Number(a.id) + 1} in ${short(t.address)}`;
      if (a.spentTotal * 10n >= a.totalCap * 8n) out.push([`${t.address}${a.id}t`, `${n} has used ${Number((a.spentTotal * 100n) / a.totalCap)}% of its lifetime budget.`]);
      if (a.expiry - t.now < 86_400n) out.push([`${t.address}${a.id}e`, `${n} ends ${when(a.expiry)}.`]);
    }
    if (!t.frozen && BigInt(t.guardian) === 0n && t.allowances.some((a) => !a.revoked && a.expiry >= t.now)) out.push([`${t.address}g`, `Treasury ${short(t.address)} has active agents but no guardian.`]);
    return out.map(([k, m]) => ({ k, m, to: `/app/treasury/${t.address}` }));
  });
  if (!address) return null;
  return <section className="card stack"><h3>Treasury warnings</h3>{list.length ? list.map((x) => <Note key={x.k} tone="warn">{x.m} <Link to={x.to}>Open treasury</Link></Note>) : <p className="muted">No warnings.</p>}</section>;
}

function Console() {
  const { call, owner } = useGateway();
  const { wallet, address } = useWallet();
  const [before, setBefore] = useState<number>();
  const [level, setLevel] = useState<'all' | 'warn'>('all');
  const { data, error, reload } = useLoad<Data>('/monitor/get', { before, level }, 20_000);
  const { busy, error: bad, act } = useAct();
  const [reason, setReason] = useState('');
  const [close, setClose] = useState(false);
  const resume = () => act(async () => {
    if (!wallet || address !== owner) throw new Error('Switch your wallet back to the account you signed in with.');
    const { nonce } = await call<{ nonce: Hex }>('/monitor/challenge');
    await call('/monitor/resume', { nonce, signature: await signResume(wallet, owner!, nonce) });
    await reload();
  });
  return (
    <>
      {error && <Note tone="bad">{error}</Note>}
      <section className="card stack"><header style={{ margin: 0 }}><h3>Stop switch</h3>{data && <span className={`badge ${data.stopped ? 'bad' : 'good'}`}>{data.stopped ? 'Stopped' : 'Running'}</span>}</header>
        {data?.stopped ? <><p>Stopped: {data.reason}</p><div className="actions"><button type="button" className="btn" disabled={busy} onClick={() => void resume()}>Sign and resume</button></div></>
          : <form className="stack" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await call<{ closed: boolean }>('/monitor/stop', { reason, close }); setReason(''); await reload(); if (close && !r.closed) throw new Error('Agents are stopped, but paper positions stayed open because prices were not available.'); }); }}>
            <Field label="Reason" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
            <label className="check"><input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} /><span>Also close paper positions</span></label>
            <div className="actions"><button className="btn danger" disabled={busy}><OctagonX size={17} /> Stop agents</button></div></form>}
        {bad && <Note tone="bad">{bad}</Note>}
        <Note>This does not freeze a treasury. A payer stops taking new payments, but anyone who holds the agent’s key can still spend on the network. To block that, use Freeze in the Safety tab of the treasury.</Note></section>
      <section className="card"><header><h3>Log</h3><div className="rowx">{(['all', 'warn'] as const).map((l) => <button key={l} type="button" className={`btn small ${level === l ? '' : 'line'}`} aria-pressed={level === l} onClick={() => { setLevel(l); setBefore(undefined); }}>{l === 'all' ? 'All' : 'Warnings'}</button>)}</div></header>
        {data && !data.log.length && <p className="muted">Nothing logged.</p>}
        {!!data?.log.length && <div className="table-wrap"><table className="table"><thead><tr><th>Time</th><th>Event</th><th>Detail</th></tr></thead><tbody>{data.log.map((x) => <tr key={x.id}><td>{when(x.at)}</td><td>{x.level === 'warn' ? <span className="badge warn">{x.event}</span> : x.event}</td><td style={{ whiteSpace: 'normal', minWidth: 240, overflowWrap: 'anywhere' }}>{x.detail}</td></tr>)}</tbody></table></div>}
        <div className="actions" style={{ marginTop: 14 }}>{before && <button type="button" className="btn small line" onClick={() => setBefore(undefined)}>Newest</button>}{data?.more && <button type="button" className="btn small line" onClick={() => setBefore(data.log.at(-1)!.id)}>Older</button>}</div></section>
    </>
  );
}
