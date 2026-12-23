import { ArrowLeft, Plus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { encodeFunctionData, parseEventLogs, type Address, type Hex } from 'viem';
import { identityAbi } from '../chain/abi.ts';
import { GatewayGate, signLink, useAct, useGateway, useLoad } from '../chain/gateway.tsx';
import { useStore } from '../chain/store.tsx';
import { useTx } from '../chain/tx.tsx';
import { useWallet } from '../chain/wallet.tsx';
import AgentPayments from './AgentPayments.tsx';
import { Addr, amount, Empty, Field, Note, short, Tabs, when } from '../ui/kit.tsx';

export interface Agent { id: number; name: string; description: string; instructions: string; model: string; max_tokens: number; per_run: number; budget: number; spent: number; wallet: Address | null; identity: string | null; treasury: Address | null; allowance: number | null; hasKey: boolean; ownKey: boolean; payer: 'none' | 'new' | 'online' | 'offline'; may_pay: number }
interface Run { id: number; prompt: string; output: string | null; status: string; cost: number; created: number }
interface Model { id: string; name: string; prompt: number; completion: number }
const usd = (n: number) => `$${n.toFixed(n < 0.1 && n > 0 ? 4 : 2)}`;

export default function Agents() {
  return (
    <GatewayGate why="Agents, their instructions and their API keys are stored for your account.">
      <Routes><Route index element={<List />} /><Route path="new" element={<Edit />} /><Route path=":id" element={<Detail />} /></Routes>
    </GatewayGate>
  );
}

function List() {
  const { data, error } = useLoad<{ agents: Agent[] }>('/agents/list');
  return (
    <>
      <div className="page-head"><div><h1>Agents</h1><p>Give an agent a model, a spending limit and its own wallet.</p></div>{!!data?.agents.length && <Link className="btn" to="/app/agents/new"><Plus size={17} /> New agent</Link>}</div>
      {error && <Note tone="bad">{error}</Note>}
      {data && !data.agents.length && <Empty title="No agents yet" action={<Link className="btn" to="/app/agents/new">Create an agent</Link>}>You need an OpenRouter API key to run one.</Empty>}
      <div className="cols">{data?.agents.map((a) => <Link key={a.id} to={`/app/agents/${a.id}`} className="card stack" style={{ textDecoration: 'none' }}><div className="rowx" style={{ justifyContent: 'space-between' }}><h3>{a.name}</h3><span className={`badge ${a.hasKey ? 'good' : 'warn'}`}>{a.hasKey ? 'Ready to run' : 'Needs API key'}</span></div><p className="muted">{a.description || a.model}</p><span className="small">{usd(a.spent)} of {usd(a.budget)} spent</span></Link>)}</div>
    </>
  );
}

function Edit({ agent, onSaved }: { agent?: Agent; onSaved?: () => void }) {
  const { call } = useGateway();
  const go = useNavigate();
  const { busy, error, act } = useAct();
  const { data: models, error: modelError } = useLoad<{ models: Model[] }>('/agents/models');
  const [f, setF] = useState({ name: agent?.name ?? '', description: agent?.description ?? '', instructions: agent?.instructions ?? '', model: agent?.model ?? '', maxTokens: String(agent?.max_tokens ?? 1000), perRun: String(agent?.per_run ?? 0.25), budget: String(agent?.budget ?? 5) });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const m = models?.models.find((x) => x.id === f.model);
  return (
    <>
      {!agent && <div className="page-head"><div><Link className="link small" to="/app/agents"><ArrowLeft size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /> Agents</Link><h1 style={{ marginTop: 10 }}>New agent</h1></div></div>}
      <form className="card stack" onSubmit={(e) => { e.preventDefault(); void act(async () => { const a = await call<Agent>('/agents/save', { ...f, id: agent?.id, maxTokens: Number(f.maxTokens), perRun: Number(f.perRun), budget: Number(f.budget) }); if (agent) onSaved?.(); else go(`/app/agents/${a.id}`); }); }}>
        <div className="cols"><Field label="Name" required maxLength={64} value={f.name} onChange={set('name')} /><Field label="Description" maxLength={1000} hint="Public if you register an identity." value={f.description} onChange={set('description')} /></div>
        <Field label="Instructions" hint="Private. Sent to the model with every run.">{(id) => <textarea id={id} maxLength={8000} value={f.instructions} onChange={set('instructions')} />}</Field>
        <div className="cols">
          <Field label="Model" required list="models" placeholder="provider/model" value={f.model} error={modelError} hint={m ? `${usd(m.prompt * 1e6)} in and ${usd(m.completion * 1e6)} out per million tokens` : 'Type to search the OpenRouter catalogue.'} onChange={set('model')} />
          <Field label="Maximum answer length" type="number" min={16} max={32000} required unit="tokens" value={f.maxTokens} onChange={set('maxTokens')} />
          <Field label="Limit per run" type="number" min={0.001} max={100} step="any" required unit="USD" value={f.perRun} onChange={set('perRun')} />
          <Field label="Total budget" type="number" min={0.001} max={10000} step="any" required unit="USD" value={f.budget} onChange={set('budget')} /></div>
        <datalist id="models">{models?.models.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</datalist>
        {error && <Note tone="bad">{error}</Note>}
        <div className="actions"><button className="btn" disabled={busy}>{agent ? 'Save changes' : 'Create agent'}</button></div>
      </form>
    </>
  );
}

const TABS = [['run', 'Run'], ['payments', 'Payments'], ['connections', 'Connections'], ['settings', 'Settings']] as const;
function Detail() {
  const { id } = useParams();
  const { data, error, reload } = useLoad<{ agents: Agent[] }>('/agents/list');
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('run');
  const { call } = useGateway();
  const go = useNavigate();
  const { error: bad, act } = useAct();
  const a = data?.agents.find((x) => x.id === Number(id));
  if (!a) return error ? <Note tone="bad">{error}</Note> : data ? <Empty title="Agent not found" action={<Link className="btn" to="/app/agents">See all agents</Link>}>It may have been deleted.</Empty> : <p className="muted">Loading agent</p>;
  return (
    <>
      <div className="page-head"><div><Link className="link small" to="/app/agents"><ArrowLeft size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /> Agents</Link><h1 style={{ marginTop: 10 }}>{a.name}</h1></div><span className="muted">{usd(a.spent)} of {usd(a.budget)} spent</span></div>
      <Tabs label="Agent" items={TABS} value={tab} onChange={setTab} />
      {tab === 'run' && <RunPanel a={a} reload={reload} needsKey={() => setTab('connections')} />}
      {tab === 'payments' && <AgentPayments a={a} reload={reload} />}
      {tab === 'connections' && <Connections a={a} reload={reload} />}
      {tab === 'settings' && <><Edit agent={a} onSaved={() => void reload()} /><section className="card stack"><h3>Delete agent</h3><p className="muted">Removes the agent, its API key and its run history. Allowances on the network stay active until you revoke them.</p>{bad && <Note tone="bad">{bad}</Note>}
        <div className="actions"><button type="button" className="btn danger" onClick={() => { if (confirm(`Delete ${a.name}?`)) void act(async () => { await call('/agents/delete', { id: a.id }); go('/app/agents'); }); }}>Delete agent</button></div></section></>}
    </>
  );
}

function RunPanel({ a, reload, needsKey }: { a: Agent; reload(): Promise<void>; needsKey(): void }) {
  const { call } = useGateway();
  const runs = useLoad<{ runs: Run[] }>('/agents/runs', { id: a.id });
  const { busy, error, act } = useAct();
  const [prompt, setPrompt] = useState('');
  const [ok, setOk] = useState(false);
  const [idem, setIdem] = useState(() => crypto.randomUUID());
  return (
    <>
      {!a.hasKey ? <Note tone="warn">This agent needs an OpenRouter API key before it can run. <button type="button" className="link" onClick={needsKey}>Add a key</button></Note> :
        <form className="card stack" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call('/agents/run', { id: a.id, prompt, idem }); setIdem(crypto.randomUUID()); setPrompt(''); await Promise.all([runs.reload(), reload()]); }); }}>
          <Field label="Prompt">{(id) => <textarea id={id} required maxLength={16000} value={prompt} onChange={(e) => setPrompt(e.target.value)} />}</Field>
          <label className="check"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /><span>This sends one paid request to OpenRouter, up to {usd(a.per_run)}.</span></label>
          {error && <Note tone="bad">{error}</Note>}
          <div className="actions"><button className="btn" disabled={busy || !ok}>{busy ? 'Running' : 'Run agent'}</button></div></form>}
      <section className="card"><header><h3>Runs</h3></header>{runs.error && <Note tone="bad">{runs.error}</Note>}{runs.data && !runs.data.runs.length && <p className="muted">No runs yet.</p>}
        {runs.data?.runs.map((r) => <article className="allow" key={r.id}><div className="rowx"><span className={`badge ${r.status === 'done' ? 'good' : r.status === 'running' ? 'sky' : 'bad'}`}>{{ done: 'Done', failed: 'Failed', unknown: 'No result', running: 'Running' }[r.status]}</span><span className="muted small">{when(r.created)}, {usd(r.cost)}</span></div><p className="muted" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.prompt}</p>{r.output && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.output}</p>}</article>)}</section>
    </>
  );
}

function Connections({ a, reload }: { a: Agent; reload(): Promise<void> }) {
  const { call, owner } = useGateway();
  const { address, wallet } = useWallet();
  const { treasuries, deployment } = useStore();
  const { open } = useTx();
  const key = useAct(), link = useAct(), ident = useAct(), allow = useAct();
  const [secret, setSecret] = useState('');
  const [idNo, setIdNo] = useState('');
  const options = useMemo(() => treasuries.flatMap((t) => t.allowances.filter((x) => !x.revoked && x.agent === a.wallet).map((x) => ({ v: `${t.address}:${x.id}`, l: `${short(t.address)}, allowance ${Number(x.id) + 1}, ${amount(x.spendable, t.assets.find((s) => s.address === x.asset)!.decimals)} available` }))), [treasuries, a.wallet]);
  const [pick, setPick] = useState('');
  useEffect(() => { setPick(options[0]?.v ?? ''); }, [options]);
  const other = address && address !== owner;
  return (
    <div className="cols">
      <form className="card stack" onSubmit={(e) => { e.preventDefault(); void key.act(async () => { await call('/agents/key', { id: a.id, key: secret }); setSecret(''); await reload(); }); }}>
        <header style={{ margin: 0 }}><h3>OpenRouter API key</h3><span className={`badge ${a.hasKey ? 'good' : ''}`}>{a.ownKey ? 'Saved' : a.hasKey ? 'From gateway' : 'Missing'}</span></header>
        {a.hasKey && !a.ownKey && <p className="muted">This agent uses the key in the gateway’s settings. Add one here to use another.</p>}
        <Field label={a.ownKey ? 'Replace key' : 'API key'} type="password" required value={secret} hint="Encrypted on the gateway. It is never shown again." onChange={(e) => setSecret(e.target.value)} />
        {key.error && <Note tone="bad">{key.error}</Note>}
        <div className="actions"><button className="btn" disabled={key.busy}>Save key</button>{a.ownKey && <button type="button" className="btn line" onClick={() => void key.act(async () => { await call('/agents/key', { id: a.id, key: null }); await reload(); })}>Remove key</button>}</div></form>
      <section className="card stack"><header style={{ margin: 0 }}><h3>Agent wallet</h3>{a.wallet ? <Addr value={a.wallet} /> : <span className="badge">Not linked</span>}</header>
        <p className="muted">Use a separate account from the owner. A payer (see Payments) makes and links one for you. To use your own, switch your wallet to the agent’s account and sign.</p>
        {link.error && <Note tone="bad">{link.error}</Note>}
        <div className="actions"><button type="button" className="btn line" disabled={!other || link.busy} onClick={() => void link.act(async () => { const { nonce } = await call<{ nonce: Hex }>('/agents/wallet/challenge', { id: a.id, wallet: address }); await call('/agents/wallet/verify', { id: a.id, wallet: address, nonce, signature: await signLink(wallet!, address!, owner!, a.id, nonce) }); await reload(); })}>{other ? `Link ${short(address)}` : 'Switch account to link'}</button></div></section>
      <section className="card stack"><header style={{ margin: 0 }}><h3>Allowance</h3><span className={`badge ${a.treasury ? 'good' : ''}`}>{a.treasury ? `${short(a.treasury)}, allowance ${a.allowance! + 1}` : 'Not linked'}</span></header>
        {!a.wallet ? <p className="muted">Link the agent wallet first.</p> : options.length ? <Field label="Allowance for this wallet">{(id) => <select id={id} value={pick} onChange={(e) => setPick(e.target.value)}>{options.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}</select>}</Field> : <p className="muted">No allowance names this wallet yet. Create one in your treasury.</p>}
        {allow.error && <Note tone="bad">{allow.error}</Note>}
        <div className="actions">{options.length > 0 && <button type="button" className="btn line" disabled={allow.busy || !pick} onClick={() => void allow.act(async () => { const [treasury, n] = pick.split(':'); await call('/agents/allowance', { id: a.id, treasury, allowance: Number(n) }); await reload(); })}>Link allowance</button>}
          {a.treasury && <button type="button" className="btn line" onClick={() => void allow.act(async () => { await call('/agents/allowance', { id: a.id, treasury: null }); await reload(); })}>Unlink</button>}</div></section>
      <section className="card stack"><header style={{ margin: 0 }}><h3>ERC-8004 identity</h3><span className={`badge ${a.identity ? 'good' : ''}`}>{a.identity ? `Number ${a.identity.split('/').pop()}` : 'None'}</span></header>
        {!deployment?.identity ? <p className="muted">No identity registry is configured on this network.</p> : <>
          <p className="muted">Publishes the agent’s name and description on the network, for good.</p>
          <div className="actions"><button type="button" className="btn line" disabled={address !== owner} onClick={() => {
            const card = { type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1', name: a.name, description: a.description, services: a.wallet ? [{ name: 'agentWallet', endpoint: `eip155:${deployment.chainId}:${a.wallet}` }] : [], active: true };
            const uri = `data:application/json;base64,${btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(card))))}`;
            open({ title: 'Register identity', confirm: 'Register', done: 'Identity registered', warning: 'This text becomes public and can’t be erased.', review: [['Name', a.name], ['Description', a.description || 'None']],
              prepare: async () => ({ to: deployment.identity!, value: 0n, data: encodeFunctionData({ abi: identityAbi, functionName: 'register', args: [uri] }) }),
              after: async (r) => { const n = parseEventLogs({ abi: identityAbi, eventName: 'Registered', logs: r.logs })[0]!.args.agentId; await call('/agents/identity', { id: a.id, identity: Number(n) }); await reload(); } });
          }}>Register new identity</button></div>
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void ident.act(async () => { await call('/agents/identity', { id: a.id, identity: Number(idNo) }); setIdNo(''); await reload(); }); }}><Field label="Or use one you own" type="number" min={1} required placeholder="Identity number" value={idNo} onChange={(e) => setIdNo(e.target.value)} />{ident.error && <Note tone="bad">{ident.error}</Note>}<div className="actions"><button className="btn line" disabled={ident.busy}>Link identity</button></div></form></>}</section>
    </div>
  );
}
