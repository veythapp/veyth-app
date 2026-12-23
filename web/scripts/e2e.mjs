// Drives the real app in Chrome against a private chain and gateway on their own ports.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// Three parts on separate ports, run side by side by `npm run test:e2e`.
const part = process.argv[2] ?? 'core', extra = part !== 'core', up = { core: 0, payer: 10, recovery: 20 }[part], port = (n) => n + up;
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const shots = process.env.SHOTS && join(process.env.SHOTS, part), tmp = mkdtempSync(join(tmpdir(), 'veyth-e2e-'));
if (shots) mkdirSync(shots, { recursive: true });
const kids = [];
const start = (args, env, ready) => new Promise((ok, no) => {
  const k = spawn(process.execPath, args, { cwd: at('..'), env: { ...process.env, NO_COLOR: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; k.log = () => out;
  for (const s of [k.stdout, k.stderr]) s.on('data', (d) => { out += d; if (out.includes(ready)) ok(k); });
  k.on('exit', () => no(new Error(`stopped early: ${out.slice(-600)}`)));
  kids.push(k);
});
// A plain kill on Windows would leave Anvil running under its parent.
const end = (k) => (process.platform === 'win32' ? spawnSync('taskkill', ['/pid', String(k.pid), '/T', '/F'], { stdio: 'ignore' }) : k.kill('SIGTERM'));
const llm = createServer((q, r) => { q.resume(); q.on('end', () => { r.end(JSON.stringify(q.url === '/models' ? { data: [{ id: 'test/model', name: 'Test model', pricing: { prompt: '0.000001', completion: '0.000002' } }] } : { choices: [{ message: { content: 'Pay the hosting invoice.' } }], usage: { cost: 0.001 } })); }); });
await new Promise((d) => llm.listen(port(18788), '127.0.0.1', d));

const RPC = `http://127.0.0.1:${port(18545)}`, WEB = `http://127.0.0.1:${port(15173)}`, GW = `http://127.0.0.1:${port(18787)}`;
let browser, page; const problems = [];
const t0 = Date.now();
setTimeout(() => { console.error('The test took longer than 100 seconds.'); for (const k of kids) end(k); process.exit(1); }, 100_000).unref();
const ok = (m) => console.log(`${part.padEnd(8)} ok ${((Date.now() - t0) / 1000).toFixed(1)}s  ${m}`);
try {
  await Promise.all([
    start([at('./dev-chain.mjs')], { CHAIN_PORT: String(port(18545)) }, 'Chain ready'),
    start([at('../../server/src/main.ts')], { CHAIN_ID: '31337', PORT: String(port(18787)), RPC_URL: RPC, DATA_DIR: join(tmp, 'gw'), WEB_ORIGINS: WEB, FIXED_PRICES: 'ETH:3000,BTC:90000,SOL:200', LLM_BASE_URL: `http://127.0.0.1:${port(18788)}`, OPENROUTER_API_KEY: '', ADMIN_PASSWORD: 'e2e admin' }, 'Gateway ready'),
    // Through Vite's API with its own cache, so this also runs while `npm run local` is open.
    start(['--input-type=module', '-e', `const { createServer } = await import('vite'); await (await createServer({ cacheDir: 'node_modules/.vite-e2e-${part}', server: { port: ${port(15173)}, strictPort: true } })).listen(); console.log('ready in');`], { VITE_LOCAL_RPC: RPC, VITE_GATEWAY_URL: GW }, 'ready in'),
  ]);
  const exe = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));
  browser = await chromium.launch({ executablePath: exe, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  page = await ctx.newPage();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('dialog', (d) => d.accept());

  const rpc = async (method, params = []) => (await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result;
  const accounts = await rpc('eth_accounts');
  const [owner, agent, guardian, , payee, payee2] = accounts;
  const bal = async (a) => BigInt(await rpc('eth_getBalance', [a, 'latest']));
  const shot = async (n, full = true) => { if (shots) { await page.waitForTimeout(350); await page.screenshot({ path: join(shots, `${n}.png`), fullPage: full }); } };
  const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const dlg = () => page.getByRole('dialog');
  const confirmTx = async (label, done) => { await btn(label, dlg()).click(); await dlg().getByRole('heading', { name: done, exact: true }).waitFor(); await btn('Close', dlg().locator('.actions')).click(); };
  const as = async (n) => { await page.locator('.bar .end .btn.line').click(); await dlg().getByRole('button', { name: new RegExp(`^Account ${n} `) }).click(); };
  const nav = (name) => page.locator('.side').getByRole('link', { name, exact: true }).click();
  const tab = (name) => page.getByRole('tab', { name, exact: true }).click();

  if (part === 'core') {
    const a = await ctx.newPage(), ca = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65'; a.setDefaultTimeout(12_000);
    await a.goto(WEB); await a.getByText('Not published yet').waitFor(); assert.equal(await a.locator('.social a[href]').count(), 0);
    await a.goto(`${WEB}/admin`);
    await a.getByLabel('Password').fill('wrong'); await btn('Sign in', a).click(); await a.getByText('Wrong password.').waitFor();
    await a.getByLabel('Password').fill('e2e admin'); await btn('Sign in', a).click();
    await a.getByLabel('Contract address (CA)').fill('0x123'); await btn('Save changes', a).click(); await a.getByText(/typing mistake/).waitFor();
    await a.getByLabel('Contract address (CA)').fill(ca); await a.getByLabel('X', { exact: true }).fill('@veyth_test'); await a.getByLabel('GitHub', { exact: true }).fill('https://github.com/veyth-test');
    const v = await ctx.newPage(); v.setDefaultTimeout(12_000); await v.goto(WEB); await v.getByText('Not published yet').waitFor(); await v.evaluate(() => { window.same = true; });
    await btn('Save changes', a).click(); await a.getByText(/^Saved and live\./).waitFor();
    await v.getByRole('button', { name: 'Copy contract address' }).waitFor(); await v.getByRole('link', { name: 'VEYTH on X' }).waitFor();
    assert.equal(await v.evaluate(() => window.same), true); await v.close(); ok('a page that was already open changed without a reload');
    if (shots) await a.screenshot({ path: join(shots, 'admin.png') });
    await a.getByRole('link', { name: 'See the front page' }).click();
    assert.equal(await a.getByRole('link', { name: 'VEYTH on X' }).getAttribute('href'), 'https://x.com/veyth_test');
    assert.equal(await a.getByRole('link', { name: 'VEYTH on GitHub' }).getAttribute('href'), 'https://github.com/veyth-test');
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: WEB });
    await a.getByRole('button', { name: 'Copy contract address' }).click(); await a.getByText('Copied').waitFor();
    assert.equal(await a.evaluate(() => navigator.clipboard.readText()), ca);
    for (const w of [1440, 390, 320]) { await a.setViewportSize({ width: w, height: w > 400 ? 900 : 844 }); await a.waitForTimeout(500); assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `front page at ${w}`); if (shots) await a.screenshot({ path: join(shots, `front-${w}.png`) }); }
    await a.close(); ok('admin set the contract address and links, the front page shows them');
  }
  await page.goto(WEB);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await shot('landing-1440');
  await page.getByRole('link', { name: 'Open the app' }).click();
  await btn('Connect wallet', page.locator('.bar')).click();
  await dlg().getByRole('button', { name: /Local test wallet/ }).click();
  await page.getByRole('link', { name: 'Create a treasury' }).click();
  ok('connected');

  const pw = 'correct horse battery';
  await btn('Make a new key').click();
  await page.getByLabel('Password', { exact: true }).fill(pw);
  await page.getByLabel('Repeat password').fill('different words here');
  await btn('Download backup').click();
  await page.getByText('The two passwords are different.').waitFor();
  await page.getByLabel('Repeat password').fill(pw);
  const [dl] = await Promise.all([page.waitForEvent('download'), btn('Download backup').click()]);
  const file = join(tmp, 'key.json');
  await dl.saveAs(file);
  await page.getByLabel('Backup file', { exact: true }).setInputFiles(file);
  await page.getByLabel('Backup password').fill('wrong password 123');
  await btn('Unlock key').click();
  await page.getByText(/wrong password/).waitFor();
  assert.equal(await btn('Review and create').isDisabled(), true);
  await page.getByLabel('Backup password').fill(pw);
  await btn('Unlock key').click();
  await page.getByText('its backup works').waitFor();
  await page.getByRole('checkbox').check();
  await rpc('anvil_setCode', [owner, '0x6001']);
  await btn('Review and create').click(); await btn('Create treasury', dlg()).click(); await dlg().getByText(/smart contract wallet/).waitFor(); await btn('Close', dlg().locator('.actions')).click();
  await rpc('anvil_setCode', [owner, '0x']);
  await btn('Review and create').click();
  await confirmTx('Create treasury', 'Treasury created');
  await page.getByRole('tab', { name: 'Funds' }).waitFor();
  const treasury = page.url().split('/').pop();
  ok(`treasury created ${treasury}`);

  await page.getByLabel('Amount').first().fill('11');
  await btn('Review deposit').click();
  await page.getByText(/can hold up to 10 ETH/).waitFor();
  await page.getByLabel('Amount').first().fill('5');
  await btn('Review deposit').click();
  await confirmTx('Deposit', 'Deposit confirmed');
  await page.getByRole('heading', { level: 1, name: '5 ETH' }).waitFor();
  assert.equal(await bal(treasury), 5n * 10n ** 18n);
  ok('deposit, and the balance limit is enforced');

  if (!extra) {
  await tab('Allowances');
  await btn('Create an allowance').click();
  await page.getByLabel('Agent address', { exact: true }).fill(agent);
  await page.getByLabel('Limit per payment').fill('0.5');
  await page.getByLabel('Budget per period').fill('0.3');
  await page.getByLabel('Lifetime budget').fill('2');
  await page.getByLabel('Recipient 1', { exact: true }).fill(payee);
  await btn('Add recipient').click();
  await page.getByLabel('Recipient 2', { exact: true }).fill(payee2);
  await btn('Review allowance').click();
  await page.getByText('This must be at least the per-payment limit.').waitFor();
  await page.getByLabel('Budget per period').fill('0.8');
  await shot('allowance-form');
  await btn('Review allowance').click();
  await shot('allowance-review', false);
  await confirmTx('Sign and create', 'Allowance created');
  ok('allowance with two recipients, dual signed');

  await as(2);
  const before = await bal(payee);
  await page.getByLabel('Amount').fill('0.6');
  await btn('Review payment').click();
  await page.getByText(/You can spend 0.5 ETH right now/).waitFor();
  await page.getByLabel('Amount').fill('0.5');
  await page.getByLabel('Recipient', { exact: true }).selectOption({ index: (await page.getByLabel('Recipient', { exact: true }).locator('option').allTextContents()).findIndex((x) => x.toLowerCase() === payee.toLowerCase()) });
  await btn('Review payment').click();
  await confirmTx('Pay', 'Payment confirmed');
  assert.equal((await bal(payee)) - before, 5n * 10n ** 17n);
  await page.getByText('0.5 of 0.8 ETH').waitFor();
  ok('agent paid within its limits');

  await as(1); await tab('Safety');
  await page.getByLabel('Guardian address').fill(guardian);
  await btn('Set guardian').click();
  await confirmTx('Sign and save', 'Guardian set');
  await as(3);
  await btn('Freeze').click();
  await confirmTx('Freeze now', 'Agent spending is frozen');
  await as(2); await tab('Allowances');
  assert.equal(await btn('Review payment').isDisabled(), true);
  await as(1); await tab('Safety');
  await shot('safety');
  await btn('Unfreeze').click();
  await confirmTx('Sign and unfreeze', 'Agents can spend again');
  ok('guardian froze, owner unfroze with both keys');

  await tab('Funds');
  await btn('Use the test token').click();
  await page.getByLabel('Balance limit').fill('1000');
  await btn('Review token').click();
  await confirmTx('Sign and add', 'Token added');
  await page.getByLabel('Asset').first().selectOption({ index: 1 });
  await page.getByLabel('Amount').first().fill('250');
  await btn('Review deposit').click();
  await confirmTx('Approve exact amount', 'Approved. Deposit again to finish.');
  await btn('Review deposit').click();
  await confirmTx('Deposit', 'Deposit confirmed');
  await page.getByText('250 of 1,000 limit').waitFor();
  ok('token added and deposited');

  const pre = await bal(payee2);
  await page.getByLabel('Amount').nth(1).fill('1.25');
  await page.getByLabel('Recipient', { exact: true }).fill(payee2);
  await btn('Review withdrawal').click();
  await confirmTx('Sign and withdraw', 'Withdrawal confirmed');
  assert.equal((await bal(payee2)) - pre, 125n * 10n ** 16n);
  await shot('funds');
  ok('withdrawal, dual signed');

  await tab('Allowances'); await shot('allowances');
  await btn('Change limits').click();
  assert.equal(await page.getByLabel('Lifetime budget').inputValue(), '2');
  await page.getByLabel('Lifetime budget').fill('3');
  await btn('Review allowance').click();
  await confirmTx('Sign and change', 'Allowance changed');
  await page.getByText('0.5 of 3 ETH').waitFor();
  ok('limits changed, spending kept');

  await nav('Your key'); await btn('Lock now').click();
  await nav('Treasuries'); await page.locator('a.card').first().click();
  assert.equal(await btn('Review withdrawal').count(), 0);
  await btn('Unlock key to sign').first().waitFor();
  ok('locked key blocks owner actions');

  await nav('Agents'); await btn('Sign in').click();
  await page.getByRole('link', { name: 'Create an agent' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Hosting agent');
  await page.getByLabel('Model', { exact: true }).fill('test/model');
  await btn('Create agent').click();
  await tab('Connections');
  await page.getByLabel('API key', { exact: true }).fill('sk-or-test-000000');
  await btn('Save key').click();
  await page.getByText('Saved', { exact: true }).waitFor();
  await as(2);
  await page.getByRole('button', { name: /^Link 0x/ }).click();
  await page.locator('.card', { hasText: 'Agent wallet' }).locator('.addr').waitFor();
  await as(1);
  await btn('Link allowance').click();
  await page.getByText(/, allowance 1$/).waitFor();
  await btn('Register new identity').click();
  await confirmTx('Register', 'Identity registered');
  await page.getByText('Number 1', { exact: true }).waitFor();
  await shot('agent-connections');
  await tab('Run');
  await page.getByLabel('Prompt', { exact: true }).fill('What should we do next?');
  await page.getByRole('checkbox').check();
  await btn('Run agent').click();
  await page.getByText('Pay the hosting invoice.').waitFor();
  ok('agent created, linked, registered and run');

  await nav('MCP access');
  await page.getByLabel('Name', { exact: true }).fill('Laptop');
  for (const l of ['Prepare unsigned payments', 'Place paper trades', 'Read the activity log']) await page.getByLabel(l).check();
  await btn('Create credential').click();
  const cfg = JSON.parse(await page.locator('pre.secret').textContent()).mcpServers.veyth;
  const tool = async (name, args) => (await (await fetch(cfg.url, { method: 'POST', headers: { ...cfg.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()).result;
  const ask = { treasury, allowanceId: 0, recipient: payee, amount: '0.2' };
  assert.equal((await tool('guard_evaluate', ask)).structuredContent.allowed, true);
  const no = (await tool('guard_evaluate', { ...ask, recipient: owner, amount: '0.4' })).structuredContent;
  assert.deepEqual(no.reasons, ['The period budget would be exceeded.', 'The recipient is not approved.']);
  const raw = (await tool('treasury_spend_prepare', ask)).structuredContent.unsignedTransaction;
  const h = await rpc('eth_sendTransaction', [{ from: raw.from, to: raw.to, data: raw.data, value: raw.value }]);
  assert.equal((await rpc('eth_getTransactionReceipt', [h])).status, '0x1');
  await tool('trade_order', { symbol: 'ETH', side: 'buy', qty: 1 });
  ok('MCP checked, prepared and refused payments');

  await btn('Hide it').click(); await shot('mcp');
  await nav('Paper trading'); await page.getByText('MCP: Laptop').waitFor();
  await page.getByLabel('Quantity', { exact: true }).fill('0.5'); await btn('Place paper order').click();
  await page.getByText('Buy 0.5 ETH').waitFor(); await shot('trading');
  await nav('Monitor'); await page.getByLabel('Reason', { exact: true }).fill('Checking the switch'); await btn('Stop agents').click();
  await btn('Sign and resume').waitFor();
  assert.equal((await tool('trade_order', { symbol: 'ETH', side: 'buy', qty: 1 })).isError, true);
  await shot('monitor'); await btn('Sign and resume').click(); await btn('Stop agents').waitFor();
  ok('paper trading and stop switch');

  await nav('Treasuries'); await page.locator('a.card').first().click(); await tab('Allowances');
  await btn('Revoke').click(); await confirmTx('Revoke permanently', 'Allowance revoked');
  await page.getByText('Revoked', { exact: true }).waitFor(); await tab('History'); await shot('history');
  await nav('Activity'); await page.getByText('Revoked allowance 1').waitFor();
  await nav('Overview'); await page.locator('.vista .sum').waitFor(); await shot('overview-1440', false);
  ok('revoked, history complete');

  const wide = async (name) => { const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(over <= 0, `${name} scrolls sideways by ${over}px`); };
  for (const w of [1024, 768, 390]) {
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 900 });
    for (const p of ['Overview', 'Treasuries', 'Activity', 'Your key', 'Agents', 'MCP access', 'Paper trading', 'Monitor', 'Security']) {
      if (w < 1024) await btn('Menu').click();
      await nav(p); await page.waitForTimeout(120); await wide(`${p} at ${w}`);
      if (w === 390 && ['Overview', 'Paper trading'].includes(p)) await shot(`${p.toLowerCase().replace(' ', '-')}-390`);
    }
    const l = await ctx.newPage(); await l.setViewportSize({ width: w, height: w === 390 ? 844 : 900 }); await l.goto(WEB); await l.waitForTimeout(1300);
    assert.ok(await l.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `landing at ${w}`);
    if (shots) await l.screenshot({ path: join(shots, `landing-${w}.png`), fullPage: true });
    await l.close();
  }
  ok('no sideways scroll at 1024, 768 and 390');
  } else {
  const until = async (f, what) => { for (let i = 0; i < 100; i++) { if (await f()) return; await page.waitForTimeout(150); } throw new Error(`waited too long for ${what}`); };
  if (part === 'payer') {
  const payerRun = (token) => start([at('../../server/src/payer.ts'), ...(token ? [token, GW] : [])], { PAYER_PASSWORD: 'a payer password', PAYER_DIR: join(tmp, 'payer'), RPC_URL: RPC }, 'Payer ready');
  const drop = async (k) => { k.removeAllListeners('exit'); end(k); kids.splice(kids.indexOf(k), 1); };
  await nav('Agents'); await btn('Sign in').click(); await page.getByRole('link', { name: 'Create an agent' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Hosting agent'); await page.getByLabel('Model', { exact: true }).fill('test/model'); await btn('Create agent').click();
  await tab('Payments');
  await btn('Connect a payer').click();
  let payer = await payerRun((await page.locator('pre.secret').textContent()).split(' ')[2]);
  await page.getByText('Running', { exact: true }).waitFor();
  const agentUrl = page.url();
  const paying = (await page.locator('.dl dd.mono').first().textContent()).trim();
  assert.ok(!accounts.includes(paying.toLowerCase()));
  await btn('Send to agent wallet').click(); await confirmTx('Send', 'Sent');
  assert.equal(await bal(paying), 10n ** 16n);
  await nav('Treasuries'); await page.locator('a.card').first().click();
  await tab('Allowances'); await btn('New allowance').or(btn('Create an allowance')).first().click();
  await page.getByLabel('Agent address', { exact: true }).fill(paying);
  await page.getByLabel('Limit per payment').fill('0.3'); await page.getByLabel('Budget per period').fill('1'); await page.getByLabel('Lifetime budget').fill('2');
  await page.getByLabel('Recipient 1', { exact: true }).fill(payee);
  await btn('Review allowance').click(); await confirmTx('Sign and create', 'Allowance created');
  await nav('Agents'); await page.locator('a.card').first().click(); await tab('Connections');
  await btn('Link allowance').click(); await page.getByText(/, allowance 1$/).waitFor();
  await tab('Payments');
  const p0 = await bal(payee), handOver = async (v) => { await page.getByLabel('Amount').fill(v); await btn('Hand to payer').click(); };
  await handOver('0.2'); await page.getByText('Paid', { exact: true }).waitFor();
  assert.equal((await bal(payee)) - p0, 2n * 10n ** 17n);
  await handOver('0.4'); await page.getByText('Refused', { exact: true }).waitFor();
  ok('payer made its wallet, was paid gas, paid by itself; over the limit refused');
  await shot('agent-payments');

  // The payer dies while its transaction is still in the air. A restart must finish it, not pay again.
  await rpc('evm_setAutomine', [false]);
  await handOver('0.1'); await page.getByText('Sending', { exact: true }).waitFor();
  await until(async () => (await rpc('txpool_status')).pending !== '0x0', 'the pending payment');
  await drop(payer);
  const again = payerRun(); again.catch(() => {});
  await page.waitForTimeout(1000); await rpc('evm_setAutomine', [true]); await rpc('evm_mine');
  payer = await again;
  await until(async () => (await page.getByText('Paid', { exact: true }).count()) === 2, 'the second payment');
  assert.equal((await bal(payee)) - p0, 3n * 10n ** 17n);
  ok('payer restarted in the middle of a payment and paid once');

  await nav('MCP access'); await page.getByLabel('Name', { exact: true }).fill('Payer client'); await page.getByLabel('Ask a payer to pay').check(); await btn('Create credential').click();
  const cfg2 = JSON.parse(await page.locator('pre.secret').textContent()).mcpServers.veyth;
  const paid = await (await fetch(cfg2.url, { method: 'POST', headers: { ...cfg2.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'payment_request', arguments: { agentId: Number(agentUrl.split('/').pop()), recipient: payee, amount: '0.05', requestId: 'e2e-invoice-1' } } }) })).json();
  assert.equal(paid.result.structuredContent.status, 'waiting');
  await until(async () => (await bal(payee)) - p0 === 35n * 10n ** 16n, 'the MCP payment');
  ok('MCP client had a payment made');
  } else {

  // Replace the key, then lose everything and recover.
  const wizard = async (name) => {
    await btn('Make a new key').click(); await page.getByLabel('Password', { exact: true }).fill(pw); await page.getByLabel('Repeat password').fill(pw);
    const [d] = await Promise.all([page.waitForEvent('download'), btn('Download backup').click()]), f = join(tmp, name); await d.saveAs(f);
    await page.getByLabel('Backup file', { exact: true }).setInputFiles(f); await page.getByLabel('Backup password').fill(pw); await btn('Unlock key').click();
    return f;
  };
  const unlock = async (f) => { await btn('Unlock key to sign').first().click(); await dlg().getByLabel('Backup file', { exact: true }).setInputFiles(f); await dlg().getByLabel('Backup password').fill(pw); await btn('Unlock key', dlg()).click(); await dlg().waitFor({ state: 'detached' }); };
  await nav('Treasuries'); await page.locator('a.card').first().click(); await tab('Safety');
  await btn('Replace key').click();
  const fileB = await wizard('key-b.json');
  await btn('Review key change').click(); await confirmTx('Sign and replace', 'Key replaced');
  await unlock(fileB);
  ok('key replaced, the new backup opens the treasury');
  const setup = async (name) => {
    await btn('Set up recovery').click(); await page.getByLabel('Recovery wallet address').fill(accounts[6]); await btn('Continue').click();
    const f = await wizard(name); await btn('Use this recovery key').click(); await btn('Review recovery').click(); await confirmTx('Sign and save', 'Recovery is ready'); return f;
  };
  const fileR = await setup('recovery.json');
  await shot('recovery-ready');
  await as(7); await unlock(fileR); await btn('Start recovery').click(); await confirmTx('Start the clock', 'Recovery started');
  assert.equal(await btn('Finish recovery').isDisabled(), true);
  await as(1); await page.getByText('A recovery is running.').waitFor(); await shot('recovery-running');
  await unlock(fileB); await btn('Cancel recovery').click(); await confirmTx('Sign and save', 'Recovery cancelled');
  ok('owner was warned and cancelled a recovery');
  const fileR2 = await setup('recovery-2.json');
  await as(7); await unlock(fileR2); await btn('Start recovery').click(); await confirmTx('Start the clock', 'Recovery started');
  await btn('Skip the wait (test network)').click();
  await btn('Finish recovery').click(); await confirmTx('Take over', 'You are the owner now');
  await tab('Funds'); await page.getByLabel('Amount').nth(1).fill('0.5'); await page.getByLabel('Recipient', { exact: true }).fill(payee2);
  const q0 = await bal(payee2); await btn('Review withdrawal').click(); await confirmTx('Sign and withdraw', 'Withdrawal confirmed');
  assert.equal((await bal(payee2)) - q0, 5n * 10n ** 17n);
  await nav('Treasuries'); await page.locator('a.card').first().waitFor();
  await as(1); assert.equal(await page.locator('a.card', { hasText: 'Owner' }).count(), 0);
  ok('recovery wallet took over after the wait and withdrew');
  }

  }
  assert.deepEqual(problems, []);
  ok('no browser errors');
} catch (e) {
  if (page) { console.error(problems.join('\n')); console.error((await page.locator('dialog[open], .note.bad, .err').allTextContents().catch(() => [])).join(' | ')); if (shots) await page.screenshot({ path: join(shots, 'failure.png') }).catch(() => {}); }
  console.error(e);
  console.error(kids.map((k) => k.log().slice(-700)).join('\n---\n'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const k of kids) { k.removeAllListeners('exit'); end(k); }
  llm.close();
  setTimeout(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* still in use */ } process.exit(); }, 400);
}
