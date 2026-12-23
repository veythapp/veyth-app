import { useState } from 'react';
import { GatewayGate, useAct, useGateway, useLoad } from '../chain/gateway.tsx';
import { gatewayUrl } from '../chain/config.ts';
import { Field, Note, when } from '../ui/kit.tsx';

const SCOPES = [['treasury:read', 'Read treasuries and allowances'], ['treasury:prepare', 'Prepare unsigned payments'], ['treasury:pay', 'Ask a payer to pay'], ['trade:paper', 'Place paper trades'], ['audit:read', 'Read the activity log']] as const;
interface Key { id: number; label: string; scopes: string[]; expires: number; revoked: number; used: number | null }

export default function Mcp() {
  return (
    <>
      <div className="page-head"><div><h1>MCP access</h1><p>Connect an AI client to VEYTH. It can read limits, check payments and trade on paper. It never gets a key. It can only make payments if you let it ask a payer.</p></div></div>
      <GatewayGate why="Credentials belong to your account, so sign in to manage them."><Keys /></GatewayGate>
    </>
  );
}

function Keys() {
  const { call } = useGateway();
  const { data, error, reload } = useLoad<{ keys: Key[] }>('/keys/list');
  const make = useAct(), act = useAct();
  const [label, setLabel] = useState('');
  const [scopes, setScopes] = useState<string[]>(['treasury:read']);
  const [hours, setHours] = useState('24');
  const [made, setMade] = useState<{ token: string; expires: number }>();
  const [copied, setCopied] = useState(false);
  const config = made && JSON.stringify({ mcpServers: { veyth: { type: 'http', url: `${gatewayUrl}/mcp`, headers: { Authorization: `Bearer ${made.token}` } } } }, null, 2);
  const now = Date.now() / 1000;
  return (
    <>
      {made && <section className="card stack"><h3>Copy this now</h3><Note tone="warn">This is the only time the credential is shown. It expires {when(made.expires)}.</Note>
        <pre className="secret" style={{ margin: 0 }}>{config}</pre>
        <div className="actions"><button type="button" className="btn" onClick={() => navigator.clipboard.writeText(config!).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy configuration'}</button><button type="button" className="btn line" onClick={() => { setMade(undefined); setCopied(false); }}>Hide it</button></div></section>}
      <form className="card stack" onSubmit={(e) => { e.preventDefault(); void make.act(async () => { setMade(await call('/keys/create', { label, scopes, hours: Number(hours) })); setCopied(false); setLabel(''); await reload(); }); }}>
        <h3>New credential</h3>
        <div className="cols"><Field label="Name" placeholder="Laptop assistant" maxLength={60} required value={label} onChange={(e) => setLabel(e.target.value)} />
          <Field label="Expires after">{(id) => <select id={id} value={hours} onChange={(e) => setHours(e.target.value)}><option value="1">1 hour</option><option value="24">1 day</option><option value="168">7 days</option><option value="720">30 days</option></select>}</Field></div>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 10 }}><legend style={{ marginBottom: 10 }}>Permissions</legend>
          {SCOPES.map(([k, l]) => <label className="check" key={k}><input type="checkbox" checked={scopes.includes(k)} onChange={(e) => setScopes(e.target.checked ? [...scopes, k] : scopes.filter((x) => x !== k))} /><span>{l}</span></label>)}</fieldset>
        {scopes.includes('treasury:pay') && <Note tone="warn">With this permission, the client can spend up to the limits of any agent that has a running payer, without asking you.</Note>}
        {make.error && <Note tone="bad">{make.error}</Note>}
        <div className="actions"><button className="btn" disabled={make.busy || !scopes.length}>Create credential</button></div>
      </form>
      <section className="card"><header><h3>Credentials</h3></header>
        {(error || act.error) && <Note tone="bad">{error || act.error}</Note>}
        {data?.keys.length === 0 && <p className="muted">No credentials yet.</p>}
        {!!data?.keys.length && <div className="table-wrap"><table className="table"><thead><tr><th>Name</th><th>Permissions</th><th>Expires</th><th>Last used</th><th>Status</th><th><span className="sr">Actions</span></th></tr></thead>
          <tbody>{data.keys.map((k) => { const live = !k.revoked && k.expires > now; return <tr key={k.id}><td>{k.label}</td><td className="mono">{k.scopes.join(', ')}</td><td>{when(k.expires)}</td><td>{k.used ? when(k.used) : 'Never'}</td><td><span className={`badge ${live ? 'good' : ''}`}>{live ? 'Active' : k.revoked ? 'Revoked' : 'Expired'}</span></td>
            <td className="num">{live && <button type="button" className="btn small line" disabled={act.busy} onClick={() => void act.act(async () => { await call('/keys/revoke', { id: k.id }); await reload(); })}>Revoke</button>}</td></tr>; })}</tbody></table></div>}
      </section>
    </>
  );
}
