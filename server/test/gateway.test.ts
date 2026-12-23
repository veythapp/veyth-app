import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { gateway } from '../src/app.ts';
import { now, Refusal, vault } from '../src/core.ts';
import { seal, unseal } from '../src/payer.ts';
import { applyFill } from '../src/paper.ts';

const owner = privateKeyToAccount(generatePrivateKey()), other = privateKeyToAccount(generatePrivateKey());
const prices: Record<string, number> = { ETH: 3000, BTC: 90_000, SOL: 200 };
const chain = { chainId: 31337, owns: async () => 'id', treasury: async () => ({ treasury: '0x1', owner: owner.address }), allowance: async () => ({ a: { agent: other.address }, n: 0n, view: {} }),
  evaluate: async (b: any) => ({ allowed: b.amount === '1', reasons: b.amount === '1' ? [] : ['The amount is above the per-payment limit.'], recipient: b.recipient, allowance: { asset: 'ETH' }, transaction: { to: '0x1' } }), spent: async (tx: string) => tx === PAID } as any;
const PAID = `0x${'a'.repeat(64)}`;
let llmMessage: any = { content: 'hello' }, llmBody: any, llmCalls = 0, llmStatus = 200, llmAuth = '';
const llm = createServer((q, r) => { let raw = ''; q.on('data', (d) => { raw += d; }); q.on('end', () => {
  if (q.url === '/models') return r.end(JSON.stringify({ data: [{ id: 'm/one', name: 'One', pricing: { prompt: '0.000001', completion: '0.00001' } }] }));
  llmBody = JSON.parse(raw); llmCalls++; llmAuth = q.headers.authorization ?? ''; r.statusCode = llmStatus;
  r.end(JSON.stringify({ choices: [{ message: llmMessage }], usage: { cost: 0.002 } }));
}); });
let g: ReturnType<typeof gateway>, url = '', session = '';
const domain = { name: 'VEYTH Gateway', version: '1', chainId: 31337 };
const post = async (path: string, body: any = {}, tok = session, headers = {}) => { const r = await fetch(url + path, { method: 'POST', headers: { authorization: `Bearer ${tok}`, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }); return { status: r.status, body: (r.status === 202 ? null : await r.json()) as any }; };
const login = async (acct = owner, claim = acct.address) => {
  const { nonce } = (await post('/session/nonce', { address: claim })).body, expiresAt = now() + 3600;
  const signature = await acct.signTypedData({ domain, types: { Login: [{ name: 'account', type: 'address' }, { name: 'expiresAt', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] }, primaryType: 'Login', message: { account: claim, expiresAt: BigInt(expiresAt), nonce } });
  const body = { address: claim, expiresAt, nonce, signature };
  return { body, r: await post('/session/login', body) };
};
before(async () => {
  await new Promise<void>((d) => llm.listen(0, '127.0.0.1', d));
  g = gateway({ dir: ':memory:', origins: ['http://ok.test'], chain, prices: async () => ({ prices: { ...prices }, at: now(), source: 'test' }), llmBase: `http://127.0.0.1:${(llm.address() as AddressInfo).port}`, adminPassword: 'open sesame' });
  await new Promise<void>((d) => g.server.listen(0, '127.0.0.1', d));
  url = `http://127.0.0.1:${(g.server.address() as AddressInfo).port}`;
  session = (await login()).r.body.token;
});
after(async () => { await g.close(); llm.close(); });

test('login: rejects replay, a forged account and unknown sessions', async () => {
  const { body, r } = await login();
  assert.equal(r.status, 200);
  assert.equal((await post('/session/login', body)).status, 401);
  assert.equal((await login(other, owner.address)).r.status, 401);
  assert.equal((await post('/agents/list', {}, 'nope')).status, 401);
  await post('/session/revoke', {}, r.body.token);
  assert.equal((await post('/session/me', {}, r.body.token)).status, 401);
});
test('http: refuses other origins, bad JSON, huge bodies and prototype routes', async () => {
  assert.equal((await post('/session/me', {}, session, { origin: 'http://evil.test' })).status, 403);
  assert.equal((await post('/session/me', '{')).status, 400);
  assert.equal((await post('/session/me', 'x'.repeat(70_000))).status, 413);
  assert.equal((await post('/constructor')).status, 404);
});
test('paper: position maths', () => {
  assert.deepEqual(applyFill(0, 0, 2, 100), { qty: 2, avg: 100, realized: 0 });
  assert.deepEqual(applyFill(2, 100, 2, 200), { qty: 4, avg: 150, realized: 0 });
  assert.deepEqual(applyFill(4, 150, -1, 170), { qty: 3, avg: 150, realized: 20 });
  assert.deepEqual(applyFill(1, 100, -3, 90), { qty: -2, avg: 90, realized: -10 });
  assert.deepEqual(applyFill(-2, 90, 2, 80), { qty: 0, avg: 0, realized: 20 });
});
test('paper: orders, limits, leverage, cancel and reset', async () => {
  assert.equal((await post('/paper/order', { symbol: 'ETH', side: 'buy', qty: 100 })).status, 400);
  assert.equal((await post('/paper/order', { symbol: 'ETH', side: 'buy', qty: -1 })).status, 400);
  assert.equal((await post('/paper/order', { symbol: 'ETH', side: 'buy', qty: 2 })).body.status, 'filled');
  const rest = (await post('/paper/order', { symbol: 'ETH', side: 'sell', qty: 2, kind: 'limit', limit: 3100 })).body;
  assert.equal(rest.status, 'open');
  prices.ETH = 3150;
  const a = (await post('/paper/get')).body;
  assert.equal(a.positions.length, 0);
  assert.ok(Math.abs(a.realized - 300) < 1e-6);
  assert.ok(Math.abs(a.equity - (10_000 + 300 - 2 * 3000 * 0.0005 - 2 * 3150 * 0.0005)) < 1e-6);
  assert.equal((await post('/paper/cancel', { id: rest.id })).status, 409);
  await post('/paper/reset');
  assert.equal((await post('/paper/get')).body.equity, 10_000);
});
test('agents: cost limits, idempotent runs, secret never returned, isolation', async () => {
  const a = (await post('/agents/save', { name: 'A', model: 'm/one', maxTokens: 100, perRun: 0.01, budget: 0.004 })).body;
  assert.equal((await post('/agents/run', { id: a.id, prompt: 'hi', idem: 'aaaaaaaa1' })).status, 400);
  const k = await post('/agents/key', { id: a.id, key: 'sk-secret-value' });
  assert.equal(k.body.hasKey, true);
  assert.ok(!JSON.stringify(k.body).includes('secret'));
  assert.ok(!JSON.stringify(g.store.all('SELECT * FROM agent')).includes('sk-secret-value'));
  const r = (await post('/agents/run', { id: a.id, prompt: 'hi', idem: 'aaaaaaaa1' })).body;
  assert.deepEqual([r.status, r.output, r.cost, llmAuth], ['done', 'hello', 0.002, 'Bearer sk-secret-value']);
  await post('/agents/run', { id: a.id, prompt: 'hi', idem: 'aaaaaaaa1' });
  assert.equal(llmCalls, 1);
  llmStatus = 401;
  assert.equal((await post('/agents/run', { id: a.id, prompt: 'hi', idem: 'aaaaaaaa2' })).body.status, 'failed');
  assert.ok(Math.abs((await post('/agents/list')).body.agents[0].spent - 0.002) < 1e-9);
  llmStatus = 500;
  assert.equal((await post('/agents/run', { id: a.id, prompt: 'hi', idem: 'aaaaaaaa3' })).body.status, 'unknown');
  assert.match((await post('/agents/run', { id: a.id, prompt: 'hi', idem: 'aaaaaaaa4' })).body.error, /total budget/);
  llmStatus = 200;
  const theirs = (await login(other)).r.body.token;
  assert.equal((await post('/agents/runs', { id: a.id }, theirs)).status, 404);
  assert.equal((await post('/agents/delete', { id: a.id }, theirs)).status, 404);
});
test('mcp: scopes, refusals, notifications, revocation', async () => {
  const c = (await post('/keys/create', { label: 'bot', scopes: ['treasury:prepare'], hours: 1 })).body;
  const rpc = (method: string, params?: any, id: any = 1) => post('/mcp', { jsonrpc: '2.0', id, method, params }, c.token);
  assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).body.result.serverInfo.name, 'veyth');
  assert.equal((await post('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, c.token)).status, 202);
  assert.deepEqual((await rpc('tools/list')).body.result.tools.map((t: any) => t.name), ['capabilities', 'treasury_spend_prepare']);
  assert.ok((await rpc('tools/call', { name: 'trade_order', arguments: {} })).body.error);
  assert.equal((await rpc('tools/call', { name: 'treasury_spend_prepare', arguments: { amount: '2' } })).body.result.isError, true);
  assert.ok((await rpc('tools/call', { name: 'treasury_spend_prepare', arguments: { amount: '1' } })).body.result.structuredContent.unsignedTransaction);
  assert.equal((await post('/session/me', {}, c.token)).status, 401);
  const id = (await post('/keys/list')).body.keys[0].id;
  await post('/keys/revoke', { id });
  assert.equal((await rpc('ping')).status, 401);
});
test('monitor: stop blocks activity and only a signature resumes it', async () => {
  await post('/paper/order', { symbol: 'SOL', side: 'buy', qty: 1 });
  assert.equal((await post('/monitor/stop', { reason: 'test', close: true })).body.closed, true);
  assert.equal((await post('/paper/get')).body.positions.length, 0);
  assert.equal((await post('/paper/order', { symbol: 'SOL', side: 'buy', qty: 1 })).status, 409);
  const types = { ResumeAgents: [{ name: 'account', type: 'address' }, { name: 'nonce', type: 'bytes32' }] } as const;
  const go = async (k: typeof owner) => { const { nonce } = (await post('/monitor/challenge')).body; return post('/monitor/resume', { nonce, signature: await k.signTypedData({ domain, types, primaryType: 'ResumeAgents', message: { account: owner.address, nonce } }) }); };
  assert.equal((await go(other)).status, 401);
  assert.equal((await go(owner)).status, 200);
  assert.equal((await post('/monitor/get')).body.stopped, false);
});
test('vault: a sealed key cannot move to another agent', () => {
  const v = vault(':memory:'), s = v.seal('k', 'agent:1');
  assert.equal(v.open(s, 'agent:1'), 'k');
  assert.throws(() => v.open(s, 'agent:2'));
  assert.ok(new Refusal('x') instanceof Error);
});

const linked = async () => {
  const a = (await post('/agents/save', { name: 'Payer agent', model: 'm/one', maxTokens: 100, perRun: 0.05, budget: 1 })).body;
  g.store.run("UPDATE agent SET treasury='0xT', allowance=0, wallet=? WHERE id=?", other.address, a.id);
  return a.id as number;
};
test('payer: needs its own token, one copy at a time, and reports only what the network shows', async () => {
  const id = await linked(), ask = { id, recipient: '0xR', amount: '1', idem: 'pay-00001' };
  assert.match((await post('/payments/request', ask)).body.error, /Connect a payer/);
  const t = (await post('/agents/payer/connect', { id })).body.token, as = (path: string, b = {}, instance = 'instance-1') => post(path, { instance, ...b }, t);
  assert.equal((await post('/payer/next', { instance: 'instance-1' })).status, 401); // a session is not a payer token
  assert.equal((await post('/agents/list', {}, t)).status, 401); // and the other way round
  assert.equal((await post('/payments/request', { ...ask, idem: 'pay-00000', amount: '2' })).body.status, 'refused');
  const p = (await post('/payments/request', ask)).body;
  assert.equal((await post('/payments/request', ask)).body.id, p.id); // a repeat is the same payment
  assert.equal((await as('/payer/next')).body.payment.id, p.id);
  assert.equal((await as('/payer/next')).body.payment, null); // handed out once
  assert.equal((await as('/payer/next', {}, 'instance-2')).status, 409);
  assert.equal((await post('/payments/cancel', { id, payment: p.id })).status, 409);
  assert.equal((await as('/payer/report', { id: p.id, status: 'paid', tx: `0x${'b'.repeat(64)}` })).status, 409);
  assert.equal((await as('/payer/report', { id: p.id, status: 'paid', tx: PAID })).status, 200);
  assert.equal((await as('/payer/report', { id: p.id, status: 'failed' })).status, 200);
  assert.equal((await post('/payments/list', { id })).body.payments[0].status, 'paid'); // a finished payment does not change
  // stop switch, age limit, removal
  await post('/payments/request', { ...ask, idem: 'pay-00002' });
  g.store.run('UPDATE tenant SET stopped=1 WHERE address=?', owner.address);
  assert.deepEqual((await as('/payer/next')).body, { stopped: true, payment: null });
  assert.equal((await post('/payments/request', { ...ask, idem: 'pay-00003' })).status, 409);
  g.store.run('UPDATE tenant SET stopped=0 WHERE address=?', owner.address);
  g.store.run("UPDATE payment SET created=created-4000 WHERE status='waiting'");
  assert.equal((await as('/payer/next')).body.payment, null);
  assert.equal((await post('/payments/list', { id })).body.payments[0].status, 'expired');
  await post('/agents/payer/remove', { id });
  assert.equal((await as('/payer/next')).status, 401);
});
test('payer: the model may ask only with permission, and refusals are shown', async () => {
  const id = await linked();
  await post('/agents/key', { id, key: 'sk-secret-value' }); await post('/agents/payer/connect', { id });
  chain.allowance = async () => ({ a: { agent: other.address }, n: 0n, view: { recipients: ['0xR'], maxPerPayment: '1', spendableNow: '1', asset: 'ETH' } });
  const call = (amount: string) => ({ function: { name: 'request_payment', arguments: JSON.stringify({ recipient: '0xR', amount, reason: 'invoice' }) } });
  llmMessage = { content: null, tool_calls: [call('1'), call('2'), { function: { name: 'request_payment', arguments: '{' } }, call('1')] };
  assert.equal((await post('/agents/run', { id, prompt: 'pay', idem: 'bbbbbbbb1' })).body.status, 'unknown'); // no permission: tools are not offered or read
  assert.equal(llmBody.tools, undefined);
  await post('/agents/payer/allow', { id, allow: true });
  const r = (await post('/agents/run', { id, prompt: 'pay', idem: 'bbbbbbbb2' })).body;
  assert.equal(llmBody.tools.length, 1);
  assert.match(r.output, /first 3[^]*handed to the payer[^]*refused: The amount[^]*unusable request/);
  assert.deepEqual((await post('/payments/list', { id })).body.payments.map((x: any) => x.status), ['refused', 'waiting']);
  llmMessage = { content: 'hello' };
});
test('mcp: a payment needs the pay permission and is idempotent', async () => {
  const id = await linked(); await post('/agents/payer/connect', { id });
  const make = async (scopes: string[]) => { const c = (await post('/keys/create', { label: 'p', scopes, hours: 1 })).body; return async (name: string, args: any) => (await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, c.token)).body; };
  const args = { agentId: id, recipient: '0xR', amount: '1', requestId: 'invoice-1' }, no = await make(['treasury:read']), yes = await make(['treasury:pay']);
  assert.ok((await no('payment_request', args)).error);
  const one = (await yes('payment_request', args)).result.structuredContent;
  assert.deepEqual((await yes('payment_request', args)).result.structuredContent, one);
  assert.equal((await yes('payment_request', { ...args, amount: '2', requestId: 'invoice-2' })).result.isError, true);
});
test('payer: the wallet file opens only with its password', () => {
  const s = seal('0xkey', 'a long password');
  assert.equal(unseal(s, 'a long password'), '0xkey');
  assert.throws(() => unseal(s, 'a wrong password'), /Wrong password/);
});
test('agents: the shared key is used only without an own key, and is never shown', async () => {
  const h = gateway({ dir: ':memory:', origins: [], chain, prices: async () => ({ prices: {}, at: 0, source: '' }), llmBase: `http://127.0.0.1:${(llm.address() as AddressInfo).port}`, llmKey: 'sk-shared' });
  await new Promise<void>((d) => h.server.listen(0, '127.0.0.1', d));
  const keep = url; url = `http://127.0.0.1:${(h.server.address() as AddressInfo).port}`;
  try {
    const t = (await login(owner)).r.body.token, a = (await post('/agents/save', { name: 'S', model: 'm/one', maxTokens: 100, perRun: 0.05, budget: 1 }, t)).body;
    assert.deepEqual([a.hasKey, a.ownKey], [true, false]);
    assert.equal((await post('/agents/run', { id: a.id, prompt: 'x', idem: 'shared-01' }, t)).body.status, 'done'); assert.equal(llmAuth, 'Bearer sk-shared');
    await post('/agents/key', { id: a.id, key: 'sk-own-000000' }, t);
    await post('/agents/run', { id: a.id, prompt: 'x', idem: 'shared-02' }, t); assert.equal(llmAuth, 'Bearer sk-own-000000');
    assert.ok(!JSON.stringify((await post('/agents/list', {}, t)).body).includes('sk-'));
  } finally { url = keep; await h.close(); }
});
test('admin: password, lockout, strict values, public read', async () => {
  const save = (b: any, t: string) => post('/admin/save', { ca: '', x: '', github: '', ...b }, t), ca = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65';
  assert.deepEqual((await post('/site', {}, '')).body, { ca: '', x: '', github: '' });
  assert.equal((await save({ ca }, '')).status, 401);
  assert.equal((await save({ ca }, session)).status, 401); // a wallet session is not an admin
  assert.equal((await post('/admin/login', { password: 'nope' })).status, 403);
  const t = (await post('/admin/login', { password: 'open sesame' })).body.token;
  assert.equal((await post('/agents/list', {}, t)).status, 401); // and an admin is not an account
  assert.deepEqual((await save({ ca: ca.toLowerCase(), x: '@veyth', github: 'github.com/veyth/app/' }, t)).body, { ca, x: 'https://x.com/veyth', github: 'https://github.com/veyth/app' });
  for (const bad of [{ ca: ca.replace('AA', 'Aa') }, { ca: '0x12' }, { ca: '<b>' }, { x: 'https://evil.test/x.com/a' }, { x: 'javascript:alert(1)' }, { github: 'https://github.com.evil.test/a' }, { github: 7 }])
    assert.equal((await save({ x: 'other', ...bad }, t)).status, 400, JSON.stringify(bad));
  assert.equal((await post('/site', {}, '')).body.x, 'https://x.com/veyth'); // a refused save changes nothing
  await post('/admin/logout', {}, t); assert.equal((await save({}, t)).status, 401);
  for (let i = 0; i < 5; i++) await post('/admin/login', { password: `guess ${i}` });
  assert.equal((await post('/admin/login', { password: 'open sesame' })).status, 429);
});

test('site details survive a restart, and reading them is never rate limited', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'veyth-site-'));
  const start = async () => {
    const x = gateway({ dir, origins: [], chain, prices: async () => ({ prices: {}, at: now(), source: 'test' }), llmBase: 'http://127.0.0.1:1', adminPassword: 'pw' });
    await new Promise<void>((r) => x.server.listen(0, '127.0.0.1', r));
    const at = `http://127.0.0.1:${(x.server.address() as AddressInfo).port}`;
    return { x, call: async (path: string, b: unknown = {}, t = '') => { const r = await fetch(at + path, { method: 'POST', headers: { authorization: `Bearer ${t}` }, body: JSON.stringify(b) }); return { status: r.status, body: (await r.json()) as any }; } };
  };
  try {
    const a = await start(), t = (await a.call('/admin/login', { password: 'pw' })).body.token;
    assert.equal((await a.call('/admin/save', { ca: '', x: 'veyth', github: '' }, t)).status, 200);
    for (let i = 0; i < 320; i++) assert.equal((await a.call('/site')).status, 200);
    assert.equal((await a.call('/admin/logout', {}, t)).status, 200); // and it used up nobody's allowance
    await a.x.close();
    const b = await start(); assert.equal((await b.call('/site')).body.x, 'https://x.com/veyth'); await b.x.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
