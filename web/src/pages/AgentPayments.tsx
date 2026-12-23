import { useEffect, useState } from 'react';
import { type Address, type Hex } from 'viem';
import { chain, client, explorer } from '../chain/config.ts';
import { useAct, useGateway, useLoad } from '../chain/gateway.tsx';
import { gatewayUrl } from '../chain/config.ts';
import { useStore } from '../chain/store.tsx';
import { useTx } from '../chain/tx.tsx';
import { amount, Field, Note, parseAmount, short, when } from '../ui/kit.tsx';
import type { Agent } from './Agents.tsx';

interface Payment { id: number; recipient: Address; amount: string; symbol: string; reason: string; source: string; status: string; detail: string; tx: Hex | null; created: number }
const STATUS: Record<string, [string, string]> = { waiting: ['Waiting', 'sky'], sending: ['Sending', 'sky'], paid: ['Paid', 'good'], refused: ['Refused', 'bad'], failed: ['Not paid', 'bad'], cancelled: ['Cancelled', ''], expired: ['Expired', ''] };
const PAYER = { none: ['Not connected', ''], new: ['Not started yet', 'warn'], online: ['Running', 'good'], offline: ['Not running', 'warn'] } as const;

export default function AgentPayments({ a, reload }: { a: Agent; reload(): Promise<void> }) {
  const { call } = useGateway();
  const list = useLoad<{ payments: Payment[] }>('/payments/list', { id: a.id }, 4000);
  const { busy, error, act } = useAct();
  // The badge and the wallet change while the payer starts on the user's machine.
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState === 'visible') void reload(); }, 4000); return () => clearInterval(t); }, [reload]);
  return (
    <>
      <Payer a={a} reload={reload} />
      {a.payer !== 'none' && a.treasury && <Ask a={a} done={list.reload} />}
      {a.payer !== 'none' && <section className="card stack"><h3>Who may ask for payments</h3>
        <label className="check"><input type="checkbox" checked={!!a.may_pay} disabled={busy} onChange={(e) => { const allow = e.target.checked; void act(async () => { await call('/agents/payer/allow', { id: a.id, allow }); await reload(); }); }} /><span>Let the model ask for payments during a run. The payer sends them without asking you, within the allowance.</span></label>
        <p className="muted">You can always ask here. An MCP client can ask if its credential has that permission.</p>{error && <Note tone="bad">{error}</Note>}</section>}
      <section className="card"><header><h3>Payments</h3></header>{list.error && <Note tone="bad">{list.error}</Note>}
        {list.data && !list.data.payments.length && <p className="muted">No payments yet.</p>}
        {list.data?.payments.map((p) => { const [label, tone] = STATUS[p.status] ?? [p.status, '']; const url = p.tx && explorer('tx', p.tx); return (
          <article className="allow" key={p.id}><div className="rowx"><b>{p.amount} {p.symbol}</b><span className={`badge ${tone}`}>{label}</span><span className="muted small">{when(p.created)}, {p.source}</span>
            {p.status === 'waiting' && <button type="button" className="btn small line" onClick={() => void act(async () => { await call('/payments/cancel', { id: a.id, payment: p.id }); await list.reload(); })}>Cancel</button>}</div>
            <p className="muted" style={{ overflowWrap: 'anywhere' }}>To <span className="mono">{p.recipient}</span>{p.reason && `. ${p.reason}`}</p>{p.detail && <p>{p.detail}</p>}{url && <a className="link small" href={url} target="_blank" rel="noreferrer">See transaction</a>}</article>); })}</section>
    </>
  );
}

function Payer({ a, reload }: { a: Agent; reload(): Promise<void> }) {
  const { call } = useGateway();
  const { busy, error, act } = useAct();
  const { open } = useTx();
  const [token, setToken] = useState('');
  const [copied, setCopied] = useState(false);
  const [gas, setGas] = useState<bigint>();
  const [fund, setFund] = useState('0.01');
  const { version } = useTx();
  useEffect(() => { if (a.wallet) void client.getBalance({ address: a.wallet }).then(setGas, () => setGas(undefined)); }, [a, version]);
  const [label, tone] = PAYER[a.payer];
  const cmd = `node src/payer.ts ${token} ${gatewayUrl}`, n = parseAmount(fund, 18);
  const connect = () => act(async () => { setToken((await call<{ token: string }>('/agents/payer/connect', { id: a.id })).token); setCopied(false); await reload(); });
  return (
    <section className="card stack"><header style={{ margin: 0 }}><h3>Payer</h3><span className={`badge ${tone}`}>{label}</span></header>
      <p className="muted">A small program on your computer that holds the agent’s wallet and pays by itself. The key never leaves that computer, and the contract still enforces every limit.</p>
      {token && a.payer !== 'online' && <><Note tone="warn">Run this in the <span className="mono">server</span> folder. It is shown only once. Choose a password when it asks.</Note><pre className="secret" style={{ margin: 0 }}>{cmd}</pre>
        <div className="actions"><button type="button" className="btn" onClick={() => navigator.clipboard.writeText(cmd).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy command'}</button></div></>}
      {a.payer !== 'none' && !token && a.payer !== 'online' && <Note>To start it again, run <span className="mono">node src/payer.ts</span> in the server folder and enter its password.</Note>}
      {a.payer !== 'none' && a.wallet && <>
        <dl className="dl small"><div><dt>Agent wallet</dt><dd className="mono" style={{ overflowWrap: 'anywhere' }}>{a.wallet}</dd></div><div><dt>For network fees</dt><dd>{gas === undefined ? 'Unknown' : amount(gas, 18, 'ETH')}</dd></div><div><dt>Allowance</dt><dd>{a.treasury ? `${short(a.treasury)}, allowance ${a.allowance! + 1}` : 'Not linked'}</dd></div></dl>
        {!a.treasury && <Note tone="warn">Next: create an allowance for this wallet in your treasury, then link it under Connections.</Note>}
        {gas === 0n && <Note tone="warn">The agent wallet has no ETH for network fees, so it can’t pay yet.</Note>}
        <form className="cols" style={{ alignItems: 'end' }} onSubmit={(e) => { e.preventDefault(); if (n) open({ title: 'Send ETH for fees', confirm: 'Send', done: 'Sent', review: [['Amount', amount(n, 18, 'ETH')], ['To', <span className="mono">{a.wallet}</span>]], warning: 'This comes from your connected wallet, not from the treasury. Send only a little.', prepare: async () => ({ to: a.wallet!, value: n, data: '0x' }) }); }}>
          <Field label="Send ETH for fees" inputMode="decimal" unit="ETH" value={fund} onChange={(e) => setFund(e.target.value)} /><div className="actions"><button className="btn line" disabled={!n}>Send to agent wallet</button></div></form></>}
      {error && <Note tone="bad">{error}</Note>}
      <div className="actions">{a.payer === 'none' ? <button type="button" className="btn" disabled={busy} onClick={() => void connect()}>Connect a payer</button> : <>
        <button type="button" className="btn line" disabled={busy} onClick={() => { if (confirm('The running payer stops until you start it with the new command. Continue?')) void connect(); }}>New command</button>
        <button type="button" className="btn line" disabled={busy} onClick={() => { if (confirm('Remove the payer and cancel waiting payments?')) void act(async () => { await call('/agents/payer/remove', { id: a.id }); setToken(''); await reload(); }); }}>Remove payer</button></>}</div>
    </section>
  );
}

function Ask({ a, done }: { a: Agent; done(): Promise<void> }) {
  const { call } = useGateway();
  const { treasuries } = useStore();
  const { busy, error, act } = useAct();
  const t = treasuries.find((x) => x.address === a.treasury), al = t?.allowances.find((x) => Number(x.id) === a.allowance), s = t?.assets.find((x) => x.address === al?.asset);
  const [f, setF] = useState({ to: '', v: '', reason: '' });
  const [idem, setIdem] = useState(() => crypto.randomUUID());
  if (!al || !s) return null;
  const to = f.to || al.recipients[0]!;
  return (
    <form className="card stack" onSubmit={(e) => { e.preventDefault(); void act(async () => { const p = await call<Payment>('/payments/request', { id: a.id, recipient: to, amount: f.v.trim(), reason: f.reason, idem }); setIdem(crypto.randomUUID()); await done(); if (p.status === 'refused') throw new Error(p.detail); setF({ to, v: '', reason: '' }); }); }}>
      <h3>Ask for a payment</h3>
      <div className="cols"><Field label="Amount" inputMode="decimal" required unit={s.symbol} value={f.v} hint={`${amount(al.spendable, s.decimals, s.symbol)} available`} onChange={(e) => setF({ ...f, v: e.target.value })} />
        <Field label="Recipient">{(id) => <select id={id} value={to} onChange={(e) => setF({ ...f, to: e.target.value })}>{al.recipients.map((r) => <option key={r}>{r}</option>)}</select>}</Field></div>
      <Field label="Reason" maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
      {error && <Note tone="bad">{error}</Note>}
      <div className="actions"><button className="btn" disabled={busy}>Hand to payer</button></div>
      {chain.id !== 31337 && <p className="muted small">The payer sends real funds as soon as it sees this.</p>}
    </form>
  );
}
