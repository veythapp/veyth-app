import { now, num, Refusal, type Row, type Store } from './core.ts';

export const SYMBOLS = ['ETH', 'BTC', 'SOL'] as const;
export const START_CASH = 10_000, FEE = 0.0005, MAX_LEVERAGE = 2;
export type Prices = Record<string, number>;
export type PriceSource = () => Promise<{ prices: Prices; at: number; source: string }>;

/** Coinbase Exchange public tickers. A price older than a minute is never used to fill an order. */
export function coinbase(): PriceSource {
  let cache: Awaited<ReturnType<PriceSource>> | undefined;
  let inflight: ReturnType<PriceSource> | undefined;
  const load: PriceSource = async () => {
    const rows = await Promise.all(SYMBOLS.map(async (s) => {
      const r = await fetch(`https://api.exchange.coinbase.com/products/${s}-USD/ticker`, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'paper-trading' } });
      const p = r.ok ? Number(((await r.json()) as Row).price) : NaN;
      if (!(p > 0)) throw new Error('bad price');
      return [s, p] as const;
    }));
    return (cache = { prices: Object.fromEntries(rows), at: now(), source: 'Coinbase Exchange' });
  };
  return async () => {
    if (cache && now() - cache.at < 10) return cache;
    try { return await (inflight ??= load().finally(() => { inflight = undefined; })); } catch {
      if (cache && now() - cache.at < 60) return cache;
      throw new Refusal('Market prices are not available right now. No order was filled.', 503);
    }
  };
}

/** Applies a signed fill to a position. Returns the new position and the profit realised on the closed part. */
export function applyFill(qty: number, avg: number, fill: number, price: number) {
  const next = Math.abs(qty + fill) < 1e-9 ? 0 : qty + fill;
  if (qty === 0 || Math.sign(qty) === Math.sign(fill)) return { qty: next, avg: (qty * avg + fill * price) / (qty + fill), realized: 0 };
  const closed = Math.min(Math.abs(fill), Math.abs(qty));
  return { qty: next, avg: next === 0 ? 0 : Math.sign(next) === Math.sign(qty) ? avg : price, realized: closed * (price - avg) * Math.sign(qty) };
}

export function paper(s: Store, source: PriceSource) {
  const account = (address: string, prices: Prices) => {
    const t = s.one('SELECT * FROM tenant WHERE address=?', address)!;
    const positions = s.all('SELECT symbol,qty,avg FROM position WHERE address=? AND qty<>0', address).map((p) => ({ ...p, price: prices[p.symbol]!, pnl: p.qty * (prices[p.symbol]! - p.avg) })) as Row[];
    const equity = t.cash + positions.reduce((x, p) => x + p.pnl, 0);
    return { cash: t.cash, realized: t.realized, fees: t.fees, equity, exposure: positions.reduce((x, p) => x + Math.abs(p.qty * p.price), 0), positions };
  };
  /** Must run inside a transaction. Returns the fee, or the reason the fill was refused. */
  const fill = (o: { address: string; symbol: string; side: string; qty: number }, price: number, prices: Prices): number | string => {
    const p = s.one('SELECT qty,avg FROM position WHERE address=? AND symbol=?', o.address, o.symbol) ?? { qty: 0, avg: 0 };
    const signed = o.side === 'buy' ? o.qty : -o.qty;
    const next = applyFill(p.qty, p.avg, signed, price), fee = o.qty * price * FEE;
    const acc = account(o.address, prices);
    const others = acc.exposure - Math.abs(p.qty * prices[o.symbol]!), after = others + Math.abs(next.qty * price);
    if (after > acc.exposure && after > (acc.equity - fee) * MAX_LEVERAGE) return `This order would put more than ${MAX_LEVERAGE} times your equity in the market.`;
    s.run('INSERT INTO position(address,symbol,qty,avg) VALUES(?,?,?,?) ON CONFLICT DO UPDATE SET qty=excluded.qty, avg=excluded.avg', o.address, o.symbol, next.qty, next.avg);
    s.run('UPDATE tenant SET cash=cash+?, realized=realized+?, fees=fees+? WHERE address=?', next.realized - fee, next.realized, fee, o.address);
    return fee;
  };
  /** Fills resting limit orders whose price was reached. */
  const sweep = async (only?: string) => {
    if (!s.one("SELECT 1 FROM paper_order WHERE status='open' AND address=coalesce(?,address) LIMIT 1", only ?? null)) return;
    const { prices } = await source();
    s.tx(() => {
      for (const o of s.all("SELECT o.* FROM paper_order o JOIN tenant t ON t.address=o.address WHERE o.status='open' AND t.stopped=0 AND o.address=coalesce(?,o.address) ORDER BY o.id", only ?? null)) {
        const m = prices[o.symbol]!;
        if (o.side === 'buy' ? m > o.limit_price : m < o.limit_price) continue;
        const r = fill(o as any, m, prices);
        if (typeof r === 'string') { s.run("UPDATE paper_order SET status='refused' WHERE id=?", o.id); s.audit(o.address, 'warn', 'Paper order refused', r); } else {
          s.run("UPDATE paper_order SET status='filled', price=?, fee=? WHERE id=?", m, r, o.id);
          s.audit(o.address, 'info', 'Paper order filled', `${o.side} ${o.qty} ${o.symbol} at ${m} USD`);
        }
      }
    });
  };
  const history = (address: string, limit = 50) => s.all('SELECT id,symbol,side,qty,kind,limit_price,status,price,fee,source,created FROM paper_order WHERE address=? ORDER BY id DESC LIMIT ?', address, limit);
  return {
    sweep, history, source,
    async get(address: string) { const q = await source(); await sweep(address); return { ...account(address, q.prices), prices: q.prices, at: q.at, source: q.source, orders: history(address) }; },
    async order(address: string, b: Row, from: string) {
      const symbol = String(b.symbol), side = String(b.side), kind = String(b.kind ?? 'market');
      if (!(SYMBOLS as readonly string[]).includes(symbol)) throw new Refusal(`Choose one of ${SYMBOLS.join(', ')}.`);
      if (side !== 'buy' && side !== 'sell') throw new Refusal('Choose buy or sell.');
      if (kind !== 'market' && kind !== 'limit') throw new Refusal('Choose a market or limit order.');
      const qty = num(b.qty, 'Quantity', 0.0001, 1_000_000), limit = kind === 'limit' ? num(b.limit, 'Limit price', 0.01, 10_000_000) : null;
      const q = await source();
      return s.tx(() => {
        if (s.one('SELECT stopped FROM tenant WHERE address=?', address)!.stopped) throw new Refusal('Agent activity is stopped. Resume it on the Monitor page.', 409);
        const price = q.prices[symbol]!;
        const instant = kind === 'market' || (side === 'buy' ? price <= limit! : price >= limit!);
        if (!instant) {
          if (Number(s.one("SELECT count(*) n FROM paper_order WHERE address=? AND status='open'", address)!.n) >= 50) throw new Refusal('You already have 50 open orders.');
          const id = Number(s.run("INSERT INTO paper_order(address,symbol,side,qty,kind,limit_price,status,source,created) VALUES(?,?,?,?,?,?,'open',?,?)", address, symbol, side, qty, kind, limit, from, now()).lastInsertRowid);
          s.audit(address, 'info', 'Paper order placed', `${side} ${qty} ${symbol} at ${limit} USD or better`);
          return { id, status: 'open' };
        }
        const fee = fill({ address, symbol, side, qty }, price, q.prices);
        if (typeof fee === 'string') throw new Refusal(fee);
        const id = Number(s.run("INSERT INTO paper_order(address,symbol,side,qty,kind,limit_price,status,price,fee,source,created) VALUES(?,?,?,?,?,?,'filled',?,?,?,?)", address, symbol, side, qty, kind, limit, price, fee, from, now()).lastInsertRowid);
        s.audit(address, 'info', 'Paper order filled', `${side} ${qty} ${symbol} at ${price} USD`);
        return { id, status: 'filled', price, fee };
      });
    },
    cancel(address: string, id: unknown) {
      if (!s.run("UPDATE paper_order SET status='cancelled' WHERE id=? AND address=? AND status='open'", Number(id), address).changes) throw new Refusal('That order is no longer open.', 409);
      s.audit(address, 'info', 'Paper order cancelled', `Order ${Number(id)}`);
      return { ok: true };
    },
    reset(address: string) {
      s.tx(() => { s.run('DELETE FROM position WHERE address=?', address); s.run("UPDATE paper_order SET status='cancelled' WHERE address=? AND status='open'", address); s.run('UPDATE tenant SET cash=?, realized=0, fees=0 WHERE address=?', START_CASH, address); s.audit(address, 'info', 'Paper account reset', `Cash is ${START_CASH} USD`); });
      return { ok: true };
    },
    async closeAll(address: string) {
      const { prices } = await source();
      s.tx(() => { for (const p of s.all('SELECT symbol,qty FROM position WHERE address=? AND qty<>0', address)) {
        const o = { address, symbol: p.symbol, side: p.qty > 0 ? 'sell' : 'buy', qty: Math.abs(p.qty) }, m = prices[p.symbol]!, fee = fill(o, m, prices);
        s.run("INSERT INTO paper_order(address,symbol,side,qty,kind,status,price,fee,source,created) VALUES(?,?,?,?,'market','filled',?,?,'Emergency stop',?)", address, o.symbol, o.side, o.qty, m, fee as number, now());
      } });
    },
  };
}
