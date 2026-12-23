// Abuse cases found in the security review. Each one failed before its fix.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { gateway } from '../src/app.ts';
import { now } from '../src/core.ts';
import { payer } from '../src/payer.ts';

const owner = privateKeyToAccount(generatePrivateKey()), domain = { name: 'VEYTH Gateway', version: '1', chainId: 31337 };
const chain = { chainId: 31337, treasury: async () => ({ treasury: '0x1', owner: owner.address }), allowance: async () => ({ a: {}, n: 0n, view: {} }), spent: async () => false,
  evaluate: async (b: any) => ({ allowed: b.amount === '1', reasons: b.amount === '1' ? [] : ['Refused.'], recipient: b.recipient, allowance: { asset: 'ETH' }, transaction: {} }) } as any;
let g: ReturnType<typeof gateway>, url = '', session = '';
const post = async (path: string, body: any = {}, tok = session, headers = {}) => { const r = await fetch(url + path, { method: 'POST', headers: { authorization: `Bearer ${tok}`, ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; };
const login = async (acct = owner) => {
  const { nonce } = (await post('/session/nonce', { address: acct.address })).body, expiresAt = now() + 3600;
  const signature = await acct.signTypedData({ domain, types: { Login: [{ name: 'account', type: 'address' }, { name: 'expiresAt', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] }, primaryType: 'Login', message: { account: acct.address, expiresAt: BigInt(expiresAt), nonce: nonce ?? `0x${'0'.repeat(64)}` } });
  return post('/session/login', { address: acct.address, expiresAt, nonce, signature });
};
before(async () => {
  g = gateway({ dir: ':memory:', origins: [], chain, prices: async () => ({ prices: { ETH: 3000, BTC: 9e4, SOL: 200 }, at: now(), source: 'test' }), llmBase: 'http://127.0.0.1:9', adminPassword: 'open sesame', trustProxy: true });
  await new Promise<void>((d) => g.server.listen(0, '127.0.0.1', d));
  url = `http://127.0.0.1:${(g.server.address() as AddressInfo).port}`;
  session = (await login()).body.token;
});
after(() => g.close());

test('a stranger cannot keep an owner from signing in', async () => {
  for (let i = 0; i < 40; i++) await post('/session/nonce', { address: owner.address }, '', { 'x-forwarded-for': `198.51.100.${i}` });
  assert.equal((await login()).status, 200);
  assert.equal(Number(g.store.one('SELECT count(*) n FROM nonce')!.n) <= 2, true, 'asking for a nonce must not fill the disk');
});
test('one IPv6 network cannot guess the admin password without end', async () => {
  const st = [];
  for (let i = 0; i < 8; i++) st.push((await post('/admin/login', { password: `guess ${i}` }, '', { 'x-forwarded-for': `2001:db8:1:2:${i + 1}::${i + 7}` })).status);
  assert.deepEqual(st, [403, 403, 403, 403, 403, 429, 429, 429]);
  assert.equal((await post('/admin/login', { password: 'open sesame' }, '', { 'x-forwarded-for': '2001:db8:1:3::1' })).status, 200);
  assert.equal((await post('/admin/login', { password: 'open sesame' }, '', { 'x-forwarded-for': '::ffff:192.0.2.9' })).status, 200);
});
test('one account cannot fill the disk', async () => {
  const a = (await post('/agents/save', { name: 'A', model: 'm', maxTokens: 100, perRun: 1, budget: 1 })).body;
  for (let i = 0; i < 3000; i++) g.store.audit(owner.address, 'info', 'x', `${i}`);
  for (let i = 0; i < 400; i++) {
    g.store.run("INSERT INTO run(agent,idem,prompt,status,cost,created) VALUES(?,?,'p','failed',0,0)", a.id, `idem-${i}`);
    g.store.run("INSERT INTO payment(address,agent,idem,treasury,allowance,recipient,amount,symbol,reason,source,status,detail,created,updated) VALUES(?,?,?,'t',0,'r','2','ETH','','','refused','',0,0)", owner.address, a.id, `idem-${i}`);
    g.store.run("INSERT INTO paper_order(address,symbol,side,qty,kind,status,source,created) VALUES(?,'ETH','buy',1,'market','filled','',0)", owner.address);
  }
  (g as any).tidy();
  const n = (t: string) => Number(g.store.one(`SELECT count(*) n FROM ${t}`)!.n);
  assert.deepEqual([n('audit') <= 1000, n('run') <= 100, n('payment') <= 200, n('paper_order') <= 200], [true, true, true, true]);
  assert.equal(g.store.one('SELECT detail FROM audit ORDER BY id DESC LIMIT 1')!.detail, '2999');
  assert.equal((await post('/payments/request', { id: a.id, idem: 'long-amount', recipient: '0x1', amount: '9'.repeat(5000) })).status, 400);
  await post('/agents/delete', { id: a.id });
});
test('an emergency stop also ends a payment the payer took but could not sign', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'veyth-payer-'));
  let reads = 0;
  const rpc = createServer((q, r) => { let raw = ''; q.on('data', (d) => { raw += d; }); q.on('end', () => {
    const m = JSON.parse(raw); if (m.method !== 'eth_chainId') reads++;
    r.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...(m.method === 'eth_chainId' ? { result: '0x7a69' } : { error: { code: -32601, message: 'down' } }) }));
  }); });
  await new Promise<void>((d) => rpc.listen(0, '127.0.0.1', d));
  const a = (await post('/agents/save', { name: 'B', model: 'm', maxTokens: 100, perRun: 1, budget: 1 })).body, { token } = (await post('/agents/payer/connect', { id: a.id })).body;
  const p = await payer({ gateway: url, rpc: `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`, dir, password: 'a long password', token, deployments: new URL('../../web/public/deployments/', import.meta.url), log: () => {}, every: 100 } as any).catch((e) => e);
  try {
    assert.ok(p.stop, String(p));
    g.store.run("UPDATE agent SET treasury=?, allowance=0 WHERE id=?", '0x00000000000000000000000000000000000000aa', a.id);
    await post('/payments/request', { id: a.id, idem: 'payment-1', recipient: '0x00000000000000000000000000000000000000bb', amount: '1' });
    const status = async () => (await post('/payments/list', { id: a.id })).body.payments[0].status;
    for (let i = 0; i < 100 && (await status()) !== 'sending'; i++) await new Promise((d) => setTimeout(d, 50));
    assert.equal(await status(), 'sending');
    await post('/monitor/stop', { reason: 'test' });
    for (let i = 0; i < 60 && (await status()) === 'sending'; i++) await new Promise((d) => setTimeout(d, 50));
    assert.equal(await status(), 'failed');
    const before = reads; await new Promise((d) => setTimeout(d, 500)); assert.equal(reads, before);
  } finally { await p.stop?.(); rpc.close(); rmSync(dir, { recursive: true, force: true }); }
});
