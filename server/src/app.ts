import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { addr, type Chain } from './chain.ts';
import { network, now, num, openStore, Refusal, sha, text, token, vault, type Row } from './core.ts';
import { payments } from './payments.ts';
import { site } from './site.ts';
import type { webFiles } from './web.ts';
import { paper, SYMBOLS, type PriceSource } from './paper.ts';

export const SCOPES = { 'treasury:read': 'Read treasuries and allowances', 'treasury:prepare': 'Prepare unsigned payments', 'treasury:pay': 'Ask a payer to pay', 'trade:paper': 'Place paper trades', 'audit:read': 'Read the activity log' } as const;
type Scope = keyof typeof SCOPES;
export interface Options { dir: string; secret?: string; origins: string[]; chain: Chain; prices: PriceSource; llmBase: string;
  /** Used by agents without a key of their own. For a gateway with one user: everyone who can sign in spends from it. */
  llmKey?: string;
  /** Opens /admin, where the public contract address and links are changed. */
  adminPassword?: string;
  /** Serves the built website from the same address. */
  web?: ReturnType<typeof webFiles>;
  /** Behind a reverse proxy: take the visitor's address from the last X-Forwarded-For entry. */
  trustProxy?: boolean;
  /** Above this size the gateway takes no new accounts, so strangers cannot fill the disk. */
  maxMb?: number }

const TYPES = {
  Login: [{ name: 'account', type: 'address' }, { name: 'expiresAt', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }],
  LinkAgentWallet: [{ name: 'account', type: 'address' }, { name: 'owner', type: 'address' }, { name: 'agentId', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }],
  ResumeAgents: [{ name: 'account', type: 'address' }, { name: 'nonce', type: 'bytes32' }],
} as const;

const PAY_TOOL = { type: 'function', function: { name: 'request_payment', description: 'Ask for one payment from the treasury to an approved recipient.', parameters: { type: 'object', properties: { recipient: { type: 'string', description: 'Address, exactly as listed' }, amount: { type: 'string', description: 'Decimal amount, such as "0.05"' }, reason: { type: 'string' } }, required: ['recipient', 'amount', 'reason'] } } };

export function gateway(o: Options) {
  const s = openStore(o.dir), keys = vault(o.dir, o.secret), book = paper(s, o.prices), hits = new Map<string, { n: number; reset: number }>();

  // A nonce proves itself (expiry, random part, HMAC), so nothing is stored until it is used. Anyone may ask for one
  // for any address, and must not be able to use up the attempts of its owner that way.
  const nonceKey = randomBytes(32);
  const mac = (head: Buffer, address: string, purpose: string) => createHmac('sha256', nonceKey).update(head).update(`${address}|${purpose}`).digest().subarray(0, 16);
  const nonce = (address: string, purpose: string) => {
    const head = Buffer.alloc(16);
    head.writeUInt32BE(now() + 300); randomBytes(12).copy(head, 4);
    return `0x${Buffer.concat([head, mac(head, address, purpose)]).toString('hex')}`;
  };
  const signed = async (kind: keyof typeof TYPES, address: Address, purpose: string, message: Row, signature: unknown) => {
    const old = () => new Refusal('This request expired. Try again.', 401), n = String(message.nonce);
    if (!/^0x[0-9a-f]{64}$/.test(n)) throw old();
    const raw = Buffer.from(n.slice(2), 'hex'), head = raw.subarray(0, 16), expires = head.readUInt32BE();
    if (expires < now() || !timingSafeEqual(raw.subarray(16), mac(head, address, purpose))) throw old();
    const who = await recoverTypedDataAddress({ domain: { name: 'VEYTH Gateway', version: '1', chainId: o.chain.chainId }, types: TYPES, primaryType: kind, message, signature: signature as Hex } as any).catch(() => null);
    if (who !== address) throw new Refusal('The signature does not match this account.', 401);
    if (!s.run('INSERT OR IGNORE INTO nonce VALUES(?,?,?,?)', n, address, purpose, expires).changes) throw old(); // each one works once
  };
  const agentOf = (me: string, id: unknown) => s.one('SELECT * FROM agent WHERE id=? AND address=?', Number(id), me) ?? (() => { throw new Refusal('That agent does not exist.', 404); })();
  const show = ({ secret, address: _a, payer_hash, payer_instance: _i, payer_seen, ...a }: Row) => ({ ...a, hasKey: !!secret || !!o.llmKey, ownKey: !!secret, payer: !payer_hash ? 'none' : payer_seen > now() - 20 ? 'online' : payer_seen ? 'offline' : 'new' });
  const active = (me: string) => { if (s.one('SELECT stopped FROM tenant WHERE address=?', me)!.stopped) throw new Refusal('Agent activity is stopped. Resume it on the Monitor page.', 409); };

  const pay = payments(s, o.chain, active), web = site(s, o.adminPassword);
  const linkWallet = async (me: Address, a: Row, b: Row) => {
    const w = addr(b.wallet, 'Agent wallet');
    await signed('LinkAgentWallet', w, `wallet:${me}:${a.id}`, { account: w, owner: me, agentId: BigInt(a.id), nonce: b.nonce }, b.signature);
    // An allowance names one wallet, so a new wallet needs a new link.
    s.run('UPDATE agent SET treasury=CASE WHEN wallet=? THEN treasury END, allowance=CASE WHEN wallet=? THEN allowance END, wallet=? WHERE id=?', w, w, w, a.id);
    s.audit(me, 'info', 'Agent wallet linked', `${a.name}: ${w}`);
  };
  const linkNonce = (me: string, a: Row, wallet: unknown) => { const w = addr(wallet, 'Agent wallet'); if (w === me) throw new Refusal('Use a different account from the treasury owner.'); return { nonce: nonce(w, `wallet:${me}:${a.id}`) }; };

  let models: { at: number; list: Row[] } | undefined;
  const modelList = async () => {
    if (models && now() - models.at < 3600) return models.list;
    const r = await fetch(`${o.llmBase}/models`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!r?.ok) throw new Refusal('The model list is not available right now.', 503);
    const list = ((await r.json()) as Row).data.map((m: Row) => ({ id: String(m.id), name: String(m.name ?? m.id), prompt: Number(m.pricing?.prompt), completion: Number(m.pricing?.completion), request: Number(m.pricing?.request ?? 0) }))
      .filter((m: Row) => m.prompt >= 0 && m.completion >= 0 && m.request >= 0);
    models = { at: now(), list };
    return list as Row[];
  };

  async function runAgent(me: string, b: Row) {
    active(me);
    const a = agentOf(me, b.id), prompt = text(b.prompt, 'Prompt', 16_000), idem = text(b.idem, 'Request id', 80, 8);
    if (!a.secret && !o.llmKey) throw new Refusal('Add an OpenRouter API key to this agent first.');
    const earlier = s.one('SELECT id,status,output,cost FROM run WHERE agent=? AND idem=?', a.id, idem);
    if (earlier) return earlier;
    const m = (await modelList()).find((x) => x.id === a.model);
    if (!m) throw new Refusal('This model is not offered any more. Choose another in the agent settings.');
    // With permission to pay, the model sees the limits and may ask for payments. It never gets a key.
    let limits = '';
    if (a.may_pay && a.payer_hash && a.treasury) {
      const { view } = await o.chain.allowance(a.treasury, a.allowance);
      limits = `You can ask for payments with the request_payment tool. Only these recipients are possible: ${view.recipients.join(', ')}. Up to ${view.maxPerPayment} ${view.asset} per payment and ${view.spendableNow} ${view.asset} right now. Ask only when the task calls for it.`;
    }
    // Every token covers at least one byte, so the byte count is an upper bound for the prompt.
    const worst = (Buffer.byteLength(prompt) + Buffer.byteLength(a.instructions) + (limits ? Buffer.byteLength(limits) + Buffer.byteLength(JSON.stringify(PAY_TOOL)) + 400 : 0) + 200) * m.prompt + a.max_tokens * m.completion + m.request;
    if (worst > a.per_run) throw new Refusal(`This run could cost up to $${worst.toFixed(4)}, above the limit of $${a.per_run} per run.`);
    const id = s.tx(() => {
      active(me);
      if (!s.run('UPDATE agent SET spent=spent+? WHERE id=? AND spent+?<=budget', worst, a.id, worst).changes) throw new Refusal('This run could go over the total budget of the agent.');
      return Number(s.run("INSERT INTO run(agent,idem,prompt,status,cost,created) VALUES(?,?,?,'running',?,?)", a.id, idem, prompt, worst, now()).lastInsertRowid);
    });
    const finish = (status: string, output: string, cost: number) => {
      s.tx(() => { s.run('UPDATE run SET status=?, output=?, cost=? WHERE id=?', status, output, cost, id); s.run('UPDATE agent SET spent=max(0,spent-?+?) WHERE id=?', worst, cost, a.id); s.audit(me, status === 'done' ? 'info' : 'warn', status === 'done' ? 'Agent run finished' : 'Agent run failed', `${a.name}: $${cost.toFixed(5)}`); });
      return { id, status, output, cost };
    };
    try {
      const r = await fetch(`${o.llmBase}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(120_000), headers: { 'content-type': 'application/json', authorization: `Bearer ${a.secret ? keys.open(a.secret, `agent:${a.id}`) : o.llmKey}` },
        body: JSON.stringify({ model: a.model, max_tokens: a.max_tokens, usage: { include: true }, ...(limits ? { tools: [PAY_TOOL] } : {}), messages: [...(a.instructions || limits ? [{ role: 'system', content: [a.instructions, limits].filter(Boolean).join('\n\n') }] : []), { role: 'user', content: prompt }] }) });
      if (r.status >= 400 && r.status < 500) return finish('failed', r.status === 401 ? 'OpenRouter refused the API key.' : r.status === 402 ? 'The OpenRouter account has no credit left.' : r.status === 429 ? 'OpenRouter is limiting requests. Try again shortly.' : `OpenRouter refused the request (${r.status}).`, 0);
      const j = r.ok ? ((await r.json()) as Row) : null, said = j?.choices?.[0]?.message, asks = limits && Array.isArray(said?.tool_calls) ? said.tool_calls.filter((c: Row) => c?.function?.name === 'request_payment') : [];
      const out = typeof said?.content === 'string' ? said.content : asks.length ? '' : undefined;
      if (out === undefined) return finish('unknown', 'The provider gave no usable answer. The full reserved cost stays counted.', worst);
      const notes: string[] = asks.length > 3 ? ['Only the first 3 payment requests were used.'] : [];
      for (const [i, c] of asks.slice(0, 3).entries()) try {
        const q = JSON.parse(c.function.arguments) as Row, p = await pay.request(me, a, { recipient: q.recipient, amount: String(q.amount), reason: String(q.reason ?? '').slice(0, 300) }, 'Agent run', `run:${id}:${i}`);
        notes.push(p.status === 'refused' ? `Payment of ${p.amount} ${p.symbol} refused: ${p.detail}` : `Payment of ${p.amount} ${p.symbol} to ${p.recipient} handed to the payer.`);
      } catch (e) { notes.push(`Payment not requested: ${e instanceof Refusal ? e.message : 'the model sent an unusable request.'}`); }
      return finish('done', [out, ...notes].filter(Boolean).join('\n\n'), Number.isFinite(j!.usage?.cost) && j!.usage.cost >= 0 ? j!.usage.cost : worst);
    } catch { return finish('unknown', 'The connection to the provider broke. The full reserved cost stays counted.', worst); }
  }

  type Handler = (me: Address, b: Row) => unknown;
  const routes: Record<string, Handler> = {
    '/session/revoke': (_me, b) => { s.run('DELETE FROM session WHERE hash=?', b._session); return { ok: true }; },
    '/session/me': (me) => ({ address: me }),
    '/agents/list': (me) => ({ agents: s.all('SELECT * FROM agent WHERE address=? ORDER BY id', me).map(show) }),
    '/agents/models': async () => ({ models: await modelList() }),
    '/agents/save': async (me, b) => {
      const v = [text(b.name, 'Name', 64), text(b.description ?? '', 'Description', 1000, 0), text(b.instructions ?? '', 'Instructions', 8000, 0), text(b.model, 'Model', 120), Math.round(num(b.maxTokens, 'Maximum answer length', 16, 32_000)), num(b.perRun, 'Limit per run', 0.001, 100), num(b.budget, 'Total budget', 0.001, 10_000)] as const;
      if (b.id) { const a = agentOf(me, b.id); s.run('UPDATE agent SET name=?,description=?,instructions=?,model=?,max_tokens=?,per_run=?,budget=? WHERE id=?', ...v, a.id); s.audit(me, 'info', 'Agent changed', v[0]); return show(agentOf(me, a.id)); }
      if (Number(s.one('SELECT count(*) n FROM agent WHERE address=?', me)!.n) >= 20) throw new Refusal('You can have up to 20 agents.');
      const id = Number(s.run('INSERT INTO agent(name,description,instructions,model,max_tokens,per_run,budget,address,created) VALUES(?,?,?,?,?,?,?,?,?)', ...v, me, now()).lastInsertRowid);
      s.audit(me, 'info', 'Agent created', v[0]);
      return show(agentOf(me, id));
    },
    '/agents/delete': (me, b) => { const a = agentOf(me, b.id); s.run('DELETE FROM agent WHERE id=?', a.id); s.audit(me, 'info', 'Agent deleted', a.name); return { ok: true }; },
    '/agents/key': (me, b) => {
      const a = agentOf(me, b.id), k = b.key === null ? null : text(b.key, 'API key', 300, 10);
      s.run('UPDATE agent SET secret=? WHERE id=?', k && keys.seal(k, `agent:${a.id}`), a.id);
      s.audit(me, 'info', k ? 'API key saved' : 'API key removed', a.name);
      return show(agentOf(me, a.id));
    },
    '/agents/wallet/challenge': (me, b) => linkNonce(me, agentOf(me, b.id), b.wallet),
    '/agents/wallet/verify': async (me, b) => {
      const a = agentOf(me, b.id);
      await linkWallet(me, a, b);
      return show(agentOf(me, a.id));
    },
    '/agents/payer/connect': (me, b) => pay.connect(agentOf(me, b.id)),
    '/agents/payer/remove': (me, b) => show(pay.remove(agentOf(me, b.id))),
    '/agents/payer/allow': (me, b) => {
      const a = agentOf(me, b.id);
      if (b.allow && !a.payer_hash) throw new Refusal('Connect a payer to this agent first.');
      s.run('UPDATE agent SET may_pay=? WHERE id=?', b.allow ? 1 : 0, a.id);
      s.audit(me, 'info', b.allow ? 'Agent may request payments' : 'Agent may no longer request payments', a.name);
      return show(agentOf(me, a.id));
    },
    '/payments/list': (me, b) => ({ payments: pay.list(agentOf(me, b.id).id) }),
    '/payments/request': (me, b) => pay.request(me, agentOf(me, b.id), b, 'You', `you:${text(b.idem, 'Request id', 80, 8)}`),
    '/payments/cancel': (me, b) => pay.cancel(agentOf(me, b.id), b.payment),
    '/agents/identity': async (me, b) => { const a = agentOf(me, b.id), id = await o.chain.owns(b.identity, me); s.run('UPDATE agent SET identity=? WHERE id=?', id, a.id); s.audit(me, 'info', 'Identity linked', `${a.name}: ${id}`); return show(agentOf(me, a.id)); },
    '/agents/allowance': async (me, b) => {
      const a = agentOf(me, b.id);
      if (b.treasury === null) s.run('UPDATE agent SET treasury=NULL, allowance=NULL WHERE id=?', a.id);
      else {
        const [t, x] = await Promise.all([o.chain.treasury(b.treasury), o.chain.allowance(b.treasury, b.allowance)]);
        if (t.owner !== me) throw new Refusal('You can only link allowances of a treasury you own.');
        if (a.wallet !== x.a.agent) throw new Refusal('That allowance belongs to a different wallet from the one linked to this agent.');
        s.run('UPDATE agent SET treasury=?, allowance=? WHERE id=?', t.treasury, Number(x.n), a.id);
      }
      s.audit(me, 'info', b.treasury === null ? 'Allowance unlinked' : 'Allowance linked', a.name);
      return show(agentOf(me, a.id));
    },
    '/agents/run': runAgent,
    '/agents/runs': (me, b) => ({ runs: s.all('SELECT id,prompt,output,status,cost,created FROM run WHERE agent=? ORDER BY id DESC LIMIT 50', agentOf(me, b.id).id) }),
    '/keys/list': (me) => ({ keys: s.all('SELECT id,label,scopes,created,expires,revoked,used FROM credential WHERE address=? ORDER BY id DESC LIMIT 50', me).map((k) => ({ ...k, scopes: JSON.parse(k.scopes) })) }),
    '/keys/create': (me, b) => {
      const label = text(b.label, 'Name', 60), scopes = Array.isArray(b.scopes) ? [...new Set(b.scopes)] : [];
      if (!scopes.length || scopes.some((x) => !(String(x) in SCOPES))) throw new Refusal('Choose at least one permission.');
      if (Number(s.one('SELECT count(*) n FROM credential WHERE address=? AND revoked=0 AND expires>?', me, now())!.n) >= 10) throw new Refusal('You already have 10 active credentials. Revoke one first.');
      const t = token('vyt_'), expires = now() + Math.round(num(b.hours, 'Lifetime', 1, 720) * 3600);
      s.run('INSERT INTO credential(address,label,hash,scopes,created,expires) VALUES(?,?,?,?,?,?)', me, label, sha(t), JSON.stringify(scopes), now(), expires);
      s.audit(me, 'info', 'MCP credential created', `${label}: ${scopes.join(', ')}`);
      return { token: t, expires };
    },
    '/keys/revoke': (me, b) => { if (!s.run('UPDATE credential SET revoked=1 WHERE id=? AND address=? AND revoked=0', Number(b.id), me).changes) throw new Refusal('That credential is already revoked.', 409); s.audit(me, 'info', 'MCP credential revoked', `Credential ${Number(b.id)}`); return { ok: true }; },
    '/paper/get': (me) => book.get(me),
    '/paper/order': (me, b) => book.order(me, b, 'You'),
    '/paper/cancel': (me, b) => book.cancel(me, b.id),
    '/paper/reset': (me) => book.reset(me),
    '/monitor/get': (me, b) => {
      const before = b.before ? num(b.before, 'Page', 1, Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER, t = s.one('SELECT stopped,reason FROM tenant WHERE address=?', me)!;
      const rows = s.all(`SELECT id,at,level,event,detail FROM audit WHERE address=? AND id<? ${b.level === 'warn' ? "AND level='warn'" : ''} ORDER BY id DESC LIMIT 31`, me, before);
      return { stopped: !!t.stopped, reason: t.reason, log: rows.slice(0, 30), more: rows.length > 30 };
    },
    '/monitor/stop': async (me, b) => {
      const reason = text(b.reason, 'Reason', 200);
      s.tx(() => { s.run('UPDATE tenant SET stopped=1, reason=? WHERE address=?', reason, me); s.run("UPDATE paper_order SET status='cancelled' WHERE address=? AND status='open'", me); s.audit(me, 'warn', 'Emergency stop', reason); });
      if (b.close) try { await book.closeAll(me); } catch { s.audit(me, 'warn', 'Positions not closed', 'Market prices were not available.'); return { ok: true, closed: false }; }
      return { ok: true, closed: !!b.close };
    },
    '/monitor/challenge': (me) => ({ nonce: nonce(me, 'resume') }),
    '/monitor/resume': async (me, b) => { await signed('ResumeAgents', me, 'resume', { account: me, nonce: b.nonce }, b.signature); s.run('UPDATE tenant SET stopped=0, reason=NULL WHERE address=?', me); s.audit(me, 'info', 'Agent activity resumed', 'Signed by the owner'); return { ok: true }; },
  };

  // ---- MCP (Streamable HTTP, JSON responses)
  const T = { treasury: { type: 'string', description: 'Treasury address' }, allowanceId: { type: 'integer', minimum: 0, description: 'Allowance number, starting at 0' } };
  const payInput = { type: 'object', properties: { ...T, recipient: { type: 'string' }, amount: { type: 'string', description: 'Decimal amount, such as "0.05"' } }, required: ['treasury', 'allowanceId', 'recipient', 'amount'] };
  const tools: Record<string, { scope?: Scope; description: string; input?: Row; run(me: Address, a: Row, label: string): unknown }> = {
    capabilities: { description: 'What this credential may do', run: () => ({ network: o.chain.chainId, custody: 'none', note: 'This server never signs. Payments are signed by the payer program of the account owner, or by the wallet that receives an unsigned transaction.' }) },
    agents_list: { scope: 'treasury:pay', description: 'Agents that have a payer, with their allowance', run: (me) => ({ agents: s.all('SELECT * FROM agent WHERE address=? AND payer_hash IS NOT NULL ORDER BY id', me).map(show).map((a: Row) => ({ id: a.id, name: a.name, payer: a.payer, treasury: a.treasury, allowanceId: a.allowance })) }) },
    payment_request: { scope: 'treasury:pay', description: 'Ask the payer of an agent to pay an approved recipient. The contract enforces the limits. Use a new requestId for each payment; repeating one returns the first result.', input: { type: 'object', properties: { agentId: { type: 'integer' }, recipient: { type: 'string' }, amount: { type: 'string', description: 'Decimal amount, such as "0.05"' }, reason: { type: 'string', maxLength: 300 }, requestId: { type: 'string', minLength: 8, maxLength: 80 } }, required: ['agentId', 'recipient', 'amount', 'requestId'] }, run: async (me, a, label) => { const p = await pay.request(me, agentOf(me, a.agentId), a, `MCP: ${label}`, `mcp:${text(a.requestId, 'Request id', 80, 8)}`); if (p.status === 'refused') throw new Refusal(p.detail); return { id: p.id, status: p.status }; } },
    payment_get: { scope: 'treasury:pay', description: 'Latest payments of an agent and their status', input: { type: 'object', properties: { agentId: { type: 'integer' } }, required: ['agentId'] }, run: (me, a) => ({ payments: pay.list(agentOf(me, a.agentId).id) }) },
    treasury_get: { scope: 'treasury:read', description: 'Owner, balance and status of a treasury', input: { type: 'object', properties: { treasury: T.treasury }, required: ['treasury'] }, run: (_m, a) => o.chain.treasury(a.treasury) },
    allowance_get: { scope: 'treasury:read', description: 'Limits, spending and recipients of one allowance', input: { type: 'object', properties: T, required: ['treasury', 'allowanceId'] }, run: async (_m, a) => (await o.chain.allowance(a.treasury, a.allowanceId)).view },
    guard_evaluate: { scope: 'treasury:read', description: 'Check whether a payment would be accepted, with the reasons if not', input: payInput, run: async (_m, a) => { const { transaction: _t, ...r } = await o.chain.evaluate(a); return r; } },
    treasury_spend_prepare: { scope: 'treasury:prepare', description: 'Build an unsigned payment for the agent wallet to sign and send', input: payInput, run: async (me, a) => { active(me); const r = await o.chain.evaluate(a); if (!r.allowed) throw new Refusal(r.reasons.join(' ')); return { unsignedTransaction: r.transaction }; } },
    market_get: { scope: 'trade:paper', description: 'Current market prices in USD', run: () => o.prices() },
    paper_account_get: { scope: 'trade:paper', description: 'Paper trading balance, positions and orders', run: (me) => book.get(me) },
    trade_order: { scope: 'trade:paper', description: 'Place a simulated order. No real money is used.', input: { type: 'object', properties: { symbol: { enum: SYMBOLS }, side: { enum: ['buy', 'sell'] }, qty: { type: 'number' }, kind: { enum: ['market', 'limit'] }, limit: { type: 'number' } }, required: ['symbol', 'side', 'qty'] }, run: (me, a, label) => book.order(me, a, `MCP: ${label}`) },
    trade_cancel: { scope: 'trade:paper', description: 'Cancel an open paper order', input: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] }, run: (me, a) => book.cancel(me, a.id) },
    trade_history: { scope: 'trade:paper', description: 'Latest paper orders', run: (me) => ({ orders: book.history(me) }) },
    audit_history: { scope: 'audit:read', description: 'Latest entries of the activity log', run: (me) => ({ entries: s.all('SELECT at,level,event,detail FROM audit WHERE address=? ORDER BY id DESC LIMIT 50', me) }) },
    radar_status: { scope: 'audit:read', description: 'Whether agent activity is stopped, and why', run: (me) => { const t = s.one('SELECT stopped,reason FROM tenant WHERE address=?', me)!; return { stopped: !!t.stopped, reason: t.reason }; } },
    radar_incidents: { scope: 'audit:read', description: 'Latest warnings', run: (me) => ({ incidents: s.all("SELECT at,event,detail FROM audit WHERE address=? AND level='warn' ORDER BY id DESC LIMIT 50", me) }) },
  };
  async function mcp(auth: string, m: any) {
    const c = s.one('SELECT * FROM credential WHERE hash=? AND revoked=0 AND expires>?', sha(auth), now());
    if (!c) throw new Refusal('This credential is not valid or has expired.', 401);
    if (!m || Array.isArray(m) || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } };
    if (m.id === undefined) return null;
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: m.id, result }), scopes = JSON.parse(c.scopes) as Scope[];
    const allowed = Object.entries(tools).filter(([, t]) => !t.scope || scopes.includes(t.scope));
    if (m.method === 'initialize') return ok({ protocolVersion: ['2025-03-26', '2025-06-18', '2025-11-25'].includes(m.params?.protocolVersion) ? m.params.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'veyth', version: '0.1.0' } });
    if (m.method === 'ping') return ok({});
    if (m.method === 'tools/list') return ok({ tools: allowed.map(([name, t]) => ({ name, description: t.description, inputSchema: t.input ?? { type: 'object', properties: {} } })) });
    if (m.method !== 'tools/call') return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } };
    const t = allowed.find(([n]) => n === m.params?.name)?.[1];
    if (!t) return { jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'Unknown tool, or this credential lacks the permission' } };
    s.run('UPDATE credential SET used=? WHERE id=?', now(), c.id);
    try {
      const r = await t.run(c.address, m.params.arguments ?? {}, c.label);
      return ok({ content: [{ type: 'text', text: JSON.stringify(r) }], structuredContent: r });
    } catch (e) {
      const msg = e instanceof Refusal ? e.message : 'The request could not be completed.';
      s.audit(c.address, 'warn', 'MCP call refused', `${c.label}: ${m.params.name}. ${msg}`);
      return ok({ isError: true, content: [{ type: 'text', text: msg }] });
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const origin = req.headers.origin, path = (req.url ?? '/').split('?')[0]!;
    const send = (status: number, body?: unknown) => { res.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' }); res.end(body === undefined ? undefined : JSON.stringify(body)); };
    res.setHeader('vary', 'origin'); res.setHeader('cache-control', 'no-store'); res.setHeader('x-content-type-options', 'nosniff');
    if (origin) { if (!o.origins.includes(origin)) return send(403, { error: 'This website is not allowed to use the gateway.' }); res.setHeader('access-control-allow-origin', origin); }
    if (req.method === 'OPTIONS') { res.setHeader('access-control-allow-methods', 'POST'); res.setHeader('access-control-allow-headers', 'authorization, content-type'); res.setHeader('access-control-max-age', '600'); return send(204); }
    if (path === '/healthz') return send(200, { ok: true, chainId: o.chain.chainId });
    if (o.web && (req.method === 'GET' || req.method === 'HEAD') && path !== '/mcp') return o.web(req, res, path);
    if (req.method !== 'POST') return send(405, { error: 'Use POST.' });
    const ip = network((o.trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',').pop()!.trim()) || (req.socket.remoteAddress ?? '')), h = hits.get(ip);
    // Every open page reads /site again and again, and many visitors can share one address, so it does not count.
    if (path === '/site') { /* free */ } else if (!h || h.reset < now()) { if (hits.size > 10_000) hits.clear(); hits.set(ip, { n: 1, reset: now() + 60 }); } else if (++h.n > 300) return send(429, { error: 'Too many requests. Wait a minute.' });
    try {
      let raw = '';
      req.setEncoding('utf8');
      for await (const c of req) { raw += c; if (raw.length > 65_536) throw new Refusal('The request is too large.', 413); }
      let b: any;
      try { b = raw ? JSON.parse(raw) : {}; } catch { throw new Refusal('The request is not valid JSON.'); }
      const auth = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      if (path === '/mcp') { const r = await mcp(auth, b); return r === null ? send(202) : send(200, r); }
      if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Refusal('The request is not valid.');
      if (Object.hasOwn(web, path)) return send(200, web[path]!(b, auth, ip));
      if (path === '/session/nonce') return send(200, { nonce: nonce(addr(b.address, 'Account'), 'login') });
      if (path === '/session/login') {
        const a = addr(b.address, 'Account'), exp = num(b.expiresAt, 'Session end', now() + 5, now() + 43_260);
        await signed('Login', a, 'login', { account: a, expiresAt: BigInt(exp), nonce: b.nonce }, b.signature);
        if (s.megabytes() > (o.maxMb ?? 1024) && !s.one('SELECT 1 FROM tenant WHERE address=?', a)) throw new Refusal('This gateway takes no new accounts right now.', 503);
        const t = token('s_');
        s.run('INSERT INTO session VALUES(?,?,?)', sha(t), a, exp); s.run('INSERT OR IGNORE INTO tenant(address) VALUES(?)', a); s.audit(a, 'info', 'Signed in', 'Wallet signature');
        return send(200, { token: t, expires: exp });
      }
      if (Object.hasOwn(pay.payerRoutes, path) || path === '/payer/challenge' || path === '/payer/link') {
        const a = pay.payer(auth, b);
        if (path === '/payer/challenge') return send(200, linkNonce(a.address, a, b.wallet));
        if (path === '/payer/link') { await linkWallet(a.address, a, b); return send(200, { ok: true }); }
        return send(200, await pay.payerRoutes[path]!(a, b));
      }
      const f = Object.hasOwn(routes, path) ? routes[path] : undefined;
      if (!f) return send(404, { error: 'Not found.' });
      const me = s.one('SELECT address,hash FROM session WHERE hash=? AND expires>?', sha(auth), now());
      if (!me) throw new Refusal('Your session ended. Sign in again.', 401);
      return send(200, await f(me.address, { ...b, _session: me.hash }));
    } catch (e) {
      if (e instanceof Refusal) return send(e.status, { error: e.message });
      console.error(path, e instanceof Error ? e.message.split('\n')[0] : e);
      return send(500, { error: 'The gateway could not finish this request.' });
    }
  }
  const server = createServer((q, r) => void handle(q, r));
  const timer = setInterval(() => void book.sweep().catch(() => {}), 15_000);
  timer.unref();
  s.tidy();
  const cleaner = setInterval(() => { try { s.tidy(); } catch (e) { console.error('tidy', e instanceof Error ? e.message : e); } }, 600_000);
  cleaner.unref();
  return { server, store: s, tidy: s.tidy, close: () => new Promise<void>((done) => { clearInterval(timer); clearInterval(cleaner); server.closeAllConnections(); server.close(() => { s.close(); done(); }); }) };
}
