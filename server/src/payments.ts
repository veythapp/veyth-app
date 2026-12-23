import type { Chain } from './chain.ts';
import { now, Refusal, sha, text, token, type Row, type Store } from './core.ts';

const FRESH = 3600; // a request nobody picked up within an hour is dropped, so an old one is never paid by surprise
const LEASE = 15; // the payer calls every 5 seconds

/** Payment requests. The gateway only queues and checks them; the payer program on the user's machine signs. */
export function payments(s: Store, chain: Chain, active: (me: string) => void) {
  const agentById = (id: number) => s.one('SELECT * FROM agent WHERE id=?', id)!;
  const set = (id: number, status: string, detail: string, tx?: string) => s.run('UPDATE payment SET status=?, detail=?, tx=coalesce(?,tx), updated=? WHERE id=?', status, detail.slice(0, 300), tx ?? null, now(), id);
  const expire = () => s.run("UPDATE payment SET status='expired', detail='No payer picked it up within an hour.', updated=? WHERE status='waiting' AND created<?", now(), now() - FRESH);
  const label = (p: Row) => `${p.amount} ${p.symbol} to ${p.recipient}`;

  async function request(me: string, a: Row, b: Row, source: string, idem: string) {
    active(me);
    if (!a.payer_hash) throw new Refusal('Connect a payer to this agent first.');
    if (!a.treasury) throw new Refusal('Link an allowance to this agent first.');
    const earlier = s.one('SELECT * FROM payment WHERE agent=? AND idem=?', a.id, idem);
    if (earlier) return earlier;
    const reason = text(b.reason ?? '', 'Reason', 300, 0);
    if (String(b.amount).length > 80) throw new Refusal('The amount is too long.');
    const r = await chain.evaluate({ treasury: a.treasury, allowanceId: a.allowance, recipient: b.recipient, amount: b.amount });
    expire();
    if (Number(s.one("SELECT count(*) n FROM payment WHERE agent=? AND status IN ('waiting','sending')", a.id)!.n) >= 20) throw new Refusal('This agent already has 20 payments waiting.', 429);
    active(me);
    const status = r.allowed ? 'waiting' : 'refused', detail = r.reasons.join(' ');
    const id = Number(s.run('INSERT OR IGNORE INTO payment(address,agent,idem,treasury,allowance,recipient,amount,symbol,reason,source,status,detail,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      me, a.id, idem, a.treasury, a.allowance, r.recipient, b.amount, r.allowance.asset, reason, source, status, detail, now(), now()).lastInsertRowid);
    const p = s.one('SELECT * FROM payment WHERE agent=? AND idem=?', a.id, idem)!;
    if (p.id === id) s.audit(me, r.allowed ? 'info' : 'warn', r.allowed ? 'Payment requested' : 'Payment refused', `${a.name}: ${label(p)}. ${detail}`);
    return p;
  }

  const payer = (auth: string, b: Row) => {
    const a = auth && s.one('SELECT * FROM agent WHERE payer_hash=?', sha(auth));
    if (!a) throw new Refusal('This payer was removed. Connect it again on the agent page.', 401);
    const instance = text(b.instance, 'Instance', 80, 8);
    if (a.payer_instance !== instance && a.payer_seen > now() - LEASE) throw new Refusal('Another copy of this payer is already running.', 409);
    s.run('UPDATE agent SET payer_instance=?, payer_seen=? WHERE id=?', instance, now(), a.id);
    return a;
  };
  const show = (p: Row) => ({ id: p.id, treasury: p.treasury, allowance: p.allowance, recipient: p.recipient, amount: p.amount, reason: p.reason, created: p.created });
  const stopped = (me: string) => !!s.one('SELECT stopped FROM tenant WHERE address=?', me)!.stopped;

  /** Endpoints the payer calls with its own token. */
  const payerRoutes: Record<string, (a: Row, b: Row) => unknown> = {
    '/payer/hello': (a) => ({ agentId: a.id, name: a.name, owner: a.address, chainId: chain.chainId, wallet: a.wallet, stopped: stopped(a.address),
      // Claimed earlier but never reported: the payer settles these from its own journal before it takes new work.
      open: s.all("SELECT * FROM payment WHERE agent=? AND status='sending' ORDER BY id", a.id).map(show) }),
    '/payer/beat': () => ({ ok: true }),
    '/payer/next': (a) => {
      expire();
      if (stopped(a.address)) return { stopped: true, payment: null };
      const p = s.one("SELECT * FROM payment WHERE agent=? AND status='waiting' ORDER BY id LIMIT 1", a.id);
      if (!p) return { stopped: false, payment: null };
      set(p.id, 'sending', '');
      return { stopped: false, payment: show(p) };
    },
    '/payer/report': async (a, b) => {
      const p = s.one('SELECT * FROM payment WHERE id=? AND agent=?', Number(b.id), a.id);
      if (!p) throw new Refusal('That payment does not exist.', 404);
      if (['paid', 'failed', 'refused'].includes(p.status)) return { ok: true };
      if (b.status === 'paid') {
        if (!(await chain.spent(String(b.tx), p))) throw new Refusal('The network does not show that payment yet.', 409);
        set(p.id, 'paid', '', String(b.tx));
        s.audit(a.address, 'info', 'Payment sent', `${a.name}: ${label(p)}`);
      } else {
        const refused = b.status === 'refused', why = text(b.detail ?? '', 'Detail', 300, 0);
        set(p.id, refused ? 'refused' : 'failed', why, typeof b.tx === 'string' && /^0x[0-9a-f]{64}$/i.test(b.tx) ? b.tx : undefined);
        s.audit(a.address, 'warn', refused ? 'Payment refused' : 'Payment failed', `${a.name}: ${label(p)}. ${why}`);
      }
      return { ok: true };
    },
  };

  return {
    request, payer, payerRoutes,
    list: (agent: number) => { expire(); return s.all('SELECT id,recipient,amount,symbol,reason,source,status,detail,tx,created FROM payment WHERE agent=? ORDER BY id DESC LIMIT 50', agent); },
    cancel(a: Row, id: unknown) {
      if (!s.run("UPDATE payment SET status='cancelled', updated=? WHERE id=? AND agent=? AND status='waiting'", now(), Number(id), a.id).changes) throw new Refusal('This payment is already on its way or finished.', 409);
      return { ok: true };
    },
    connect(a: Row) { const t = token('vyp_'); s.run('UPDATE agent SET payer_hash=?, payer_instance=NULL, payer_seen=0 WHERE id=?', sha(t), a.id); s.audit(a.address, 'info', 'Payer connected', a.name); return { token: t }; },
    remove(a: Row) {
      s.tx(() => { s.run('UPDATE agent SET payer_hash=NULL, payer_seen=0, may_pay=0 WHERE id=?', a.id); s.run("UPDATE payment SET status='cancelled', updated=? WHERE agent=? AND status='waiting'", now(), a.id); });
      s.audit(a.address, 'info', 'Payer removed', a.name);
      return agentById(a.id);
    },
  };
}
export type Payments = ReturnType<typeof payments>;
