import { useState } from 'react';
import { GatewayGate, useAct, useGateway, useLoad } from '../chain/gateway.tsx';
import { Field, Note, when } from '../ui/kit.tsx';

interface Paper {
  cash: number; realized: number; fees: number; equity: number; exposure: number; prices: Record<string, number>; at: number; source: string;
  positions: { symbol: string; qty: number; avg: number; price: number; pnl: number }[];
  orders: { id: number; symbol: string; side: string; qty: number; kind: string; limit_price: number | null; status: string; price: number | null; source: string; created: number }[];
}
const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const STATUS: Record<string, string> = { filled: 'good', open: 'sky', refused: 'bad', cancelled: '' };

export default function Trading() {
  return (
    <>
      <div className="page-head"><div><h1>Paper trading</h1><p>Test an agent’s trading with simulated money and live prices. Nothing here touches your treasury.</p></div></div>
      <GatewayGate why="Your paper account is tied to your wallet."><Desk /></GatewayGate>
    </>
  );
}

function Desk() {
  const { call } = useGateway();
  const { data: p, error, reload } = useLoad<Paper>('/paper/get', {}, 15_000);
  const { busy, error: bad, act } = useAct();
  const [o, setO] = useState({ symbol: 'ETH', side: 'buy', kind: 'market', qty: '', limit: '' });
  const set = (k: keyof typeof o) => (e: { target: { value: string } }) => setO({ ...o, [k]: e.target.value });
  if (!p) return error ? <Note tone="bad">{error}</Note> : <p className="muted">Loading account</p>;
  const est = Number(o.qty) * (o.kind === 'limit' ? Number(o.limit) : p.prices[o.symbol]!);
  return (
    <>
      {error && <Note tone="bad">{error}</Note>}
      <section className="vista on-sky" style={{ paddingBottom: 100 }}><div><span>Account value</span><p className="sum">{usd(p.equity)}</p></div>
        <dl><div><dt>Cash</dt><dd>{usd(p.cash)}</dd></div><div><dt>Realised profit</dt><dd>{usd(p.realized)}</dd></div><div><dt>In the market</dt><dd>{usd(p.exposure)}</dd></div></dl><img src="/art/hills.webp" alt="" /></section>
      <div className="cols">
        <form className="card stack" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call('/paper/order', { symbol: o.symbol, side: o.side, kind: o.kind, qty: Number(o.qty), ...(o.kind === 'limit' ? { limit: Number(o.limit) } : {}) }); setO({ ...o, qty: '', limit: '' }); await reload(); }); }}>
          <h3>New order</h3>
          <div className="cols"><Field label="Market">{(id) => <select id={id} value={o.symbol} onChange={set('symbol')}>{Object.keys(p.prices).map((s) => <option key={s}>{s}</option>)}</select>}</Field>
            <Field label="Side">{(id) => <select id={id} value={o.side} onChange={set('side')}><option value="buy">Buy</option><option value="sell">Sell</option></select>}</Field>
            <Field label="Type">{(id) => <select id={id} value={o.kind} onChange={set('kind')}><option value="market">Market</option><option value="limit">Limit</option></select>}</Field>
            <Field label="Quantity" inputMode="decimal" required pattern="\d+(\.\d+)?" unit={o.symbol} value={o.qty} onChange={set('qty')} />
            {o.kind === 'limit' && <Field label="Limit price" inputMode="decimal" required pattern="\d+(\.\d+)?" unit="USD" value={o.limit} onChange={set('limit')} />}</div>
          <p className="muted small">{est > 0 ? `About ${usd(est)}. ` : ''}Simulated fee 0.05%. Exposure is limited to twice your account value.</p>
          {bad && <Note tone="bad">{bad}</Note>}
          <div className="actions"><button className="btn" disabled={busy}>Place paper order</button></div>
        </form>
        <section className="card stack"><header style={{ margin: 0 }}><h3>Prices</h3><span className="muted small">{p.source}, {when(p.at)}</span></header>
          <dl className="dl">{Object.entries(p.prices).map(([s, v]) => <div key={s}><dt>{s}</dt><dd>{usd(v)}</dd></div>)}</dl>
          <button type="button" className="btn small line" style={{ justifySelf: 'start' }} disabled={busy} onClick={() => { if (confirm('Reset the paper account to $10,000 and close every position?')) void act(async () => { await call('/paper/reset'); await reload(); }); }}>Reset account</button></section>
      </div>
      <section className="card"><header><h3>Positions</h3></header>{!p.positions.length ? <p className="muted">No open positions.</p> :
        <div className="table-wrap"><table className="table"><thead><tr><th>Market</th><th className="num">Quantity</th><th className="num">Entry</th><th className="num">Price</th><th className="num">Profit</th></tr></thead><tbody>{p.positions.map((x) => <tr key={x.symbol}><td>{x.symbol} {x.qty < 0 ? 'short' : 'long'}</td><td className="num">{Math.abs(x.qty)}</td><td className="num">{usd(x.avg)}</td><td className="num">{usd(x.price)}</td><td className="num">{usd(x.pnl)}</td></tr>)}</tbody></table></div>}</section>
      <section className="card"><header><h3>Orders</h3></header>{!p.orders.length ? <p className="muted">No orders yet. Agents place them through MCP, or you can place one here.</p> :
        <div className="table-wrap"><table className="table"><thead><tr><th>Time</th><th>Order</th><th className="num">Price</th><th>Placed by</th><th>Status</th><th><span className="sr">Actions</span></th></tr></thead><tbody>{p.orders.map((x) => <tr key={x.id}><td>{when(x.created)}</td><td>{x.side === 'buy' ? 'Buy' : 'Sell'} {x.qty} {x.symbol}</td><td className="num">{x.price ? usd(x.price) : x.limit_price ? `Limit ${usd(x.limit_price)}` : ''}</td><td>{x.source}</td><td><span className={`badge ${STATUS[x.status] ?? ''}`}>{x.status[0]!.toUpperCase() + x.status.slice(1)}</span></td>
          <td className="num">{x.status === 'open' && <button type="button" className="btn small line" disabled={busy} onClick={() => void act(async () => { await call('/paper/cancel', { id: x.id }); await reload(); })}>Cancel</button>}</td></tr>)}</tbody></table></div>}</section>
    </>
  );
}
