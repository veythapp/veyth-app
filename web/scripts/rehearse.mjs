// Dress rehearsal for Robinhood Chain: copies the live network into a private fork, deploys there with the real script,
// and drives the production build with a wallet that signs like a browser extension. Nothing reaches the real network.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createPublicClient, createWalletClient, http, parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const at = (p) => fileURLToPath(new URL(p, import.meta.url)), tmp = mkdtempSync(join(tmpdir(), 'veyth-rehearse-')), t0 = Date.now();
const RPC = 'http://127.0.0.1:18575', SITE = 'http://127.0.0.1:18817', dist = join(tmp, 'dist'), kids = [];
const ok = (m) => console.log(`ok ${((Date.now() - t0) / 1000).toFixed(1)}s  ${m}`);
const run = (cmd, args, env, ready) => new Promise((d, no) => { const k = spawn(cmd, args, { cwd: at('..'), env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; for (const s of [k.stdout, k.stderr]) s.on('data', (x) => { o += x; if (ready && o.includes(ready)) d(o); }); k.on('exit', (c) => (c ? no(new Error(o.slice(-900))) : d(o))); kids.push(k); });
const end = () => { for (const k of kids) if (k.exitCode === null) process.platform === 'win32' ? spawnSync('taskkill', ['/pid', String(k.pid), '/T', '/F'], { stdio: 'ignore' }) : k.kill(); };
setTimeout(() => { console.error('Took longer than 110 seconds.'); end(); process.exit(1); }, 110_000).unref();
let browser, page;
try {
  const anvil = join(homedir(), '.foundry', 'bin', process.platform === 'win32' ? 'anvil.exe' : 'anvil');
  const build = run(process.execPath, [at('../node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { VITE_CHAIN_ID: '4663', VITE_RPC_URLS: `${RPC},${RPC}`, VITE_GATEWAY_URL: SITE });
  await run(existsSync(anvil) ? anvil : 'anvil', ['--fork-url', 'https://rpc.mainnet.chain.robinhood.com', '--port', '18575', '--hardfork', 'osaka', '--block-time', '1', '--mixed-mining'], {}, 'Listening on');
  const pub = createPublicClient({ transport: http(RPC, { timeout: 60_000 }) }), rpc = (method, params = []) => pub.request({ method, params });
  assert.equal(await pub.getChainId(), 4663);
  const [funder] = await rpc('eth_accounts');
  await run(process.execPath, [at('./deploy.mjs'), '--send'], { DEPLOY_RPC: RPC, DEPLOYMENTS_DIR: join(tmp, 'dep'), DEPLOY_UNLOCKED: funder });
  ok('factory deployed on a private copy of Robinhood Chain, with the live verifier and key registry');
  await build; cpSync(join(tmp, 'dep', '4663.json'), join(dist, 'deployments', '4663.json'));
  await run(process.execPath, [at('../../server/src/main.ts'), '--web'], { PORT: '18817', CHAIN_ID: '4663', RPC_URL: RPC, WEB_RPC_URLS: RPC, WEB_DIST: dist, DEPLOYMENTS_DIR: join(tmp, 'dep'), DATA_DIR: join(tmp, 'gw'), WEB_ORIGINS: SITE, OPENROUTER_API_KEY: 'sk-must-not-be-shared', ADMIN_PASSWORD: 'x' }, 'Gateway ready');

  // The extension: its own key, starts on another network, refuses typed data for a network it is not on.
  const me = privateKeyToAccount(generatePrivateKey()), wallet = createWalletClient({ account: me, transport: http(RPC) });
  await rpc('anvil_setBalance', [me.address, '0xde0b6b3a7640000']);
  const w = { chain: 1, known: false, decline: false, calls: [] }, err = (code, message) => ({ error: { code, message } });
  const answer = async (method, params) => {
    w.calls.push(method);
    if (['eth_requestAccounts', 'eth_accounts'].includes(method)) return { result: [me.address.toLowerCase()] };
    if (method === 'eth_chainId') return { result: `0x${w.chain.toString(16)}` };
    if (method === 'wallet_switchEthereumChain') { if (Number(params[0].chainId) === 4663 && !w.known) return err(4902, 'Unrecognized chain ID'); w.chain = Number(params[0].chainId); return { result: null, event: w.chain }; }
    if (method === 'wallet_addEthereumChain') { assert.ok(params[0].rpcUrls.length && params[0].blockExplorerUrls[0].startsWith('https://') && params[0].nativeCurrency.decimals === 18); w.known = true; w.chain = 4663; return { result: null, event: w.chain }; }
    if (w.decline) { w.decline = false; return err(4001, 'User rejected the request.'); }
    if (method === 'eth_signTypedData_v4') {
      const d = JSON.parse(params[1]); if (params[0].toLowerCase() !== me.address.toLowerCase()) return err(-32602, 'Wrong account');
      if (Number(d.domain.chainId) !== w.chain) return err(-32603, `Provided chainId "${d.domain.chainId}" must match the active chainId "${w.chain}"`);
      if (!d.types.EIP712Domain) return err(-32602, 'EIP712Domain is missing'); const { EIP712Domain: _, ...types } = d.types;
      return { result: await me.signTypedData({ ...d, types }) };
    }
    if (method === 'eth_sendTransaction') { const t = params[0]; assert.equal(w.chain, 4663); w.gas = Number(t.gas); if (w.gas > 32_000_000) return err(-32000, 'above the 32 million gas limit of Robinhood Chain'); return { result: await wallet.sendTransaction({ to: t.to, data: t.data, value: BigInt(t.value ?? 0), gas: BigInt(t.gas), chain: null }) }; }
    return err(-32601, `${method} is not supported`);
  };
  const exe = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));
  browser = await chromium.launch({ executablePath: exe });
  page = await (await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } })).newPage(); page.setDefaultTimeout(20_000);
  const problems = []; page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  await page.exposeFunction('__wallet', (m, p) => answer(m, p).catch((e) => err(-32603, e.shortMessage ?? e.message)));
  await page.addInitScript(() => {
    const on = {}, provider = { on: (e, f) => { (on[e] ??= []).push(f); }, removeListener: (e, f) => { on[e] = (on[e] ?? []).filter((x) => x !== f); },
      async request({ method, params }) { const r = await window.__wallet(method, params ?? []); if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code }); if (r.event) for (const f of on.chainChanged ?? []) f(`0x${r.event.toString(16)}`); return r.result; } };
    const say = () => dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: { uuid: '1', name: 'Test extension', icon: 'data:image/svg+xml,<svg/>', rdns: 'test' }, provider }) }));
    addEventListener('eip6963:requestProvider', say); say();
  });
  const btn = (n, s = page) => s.getByRole('button', { name: n, exact: true }), dlg = () => page.getByRole('dialog');
  const confirmTx = async (l, done) => { await btn(l, dlg()).click(); await dlg().getByRole('heading', { name: done, exact: true }).waitFor(); await btn('Close', dlg().locator('.actions')).click(); };

  await page.goto(SITE); await page.getByText('Not published yet').waitFor();
  await page.goto(`${SITE}/app/treasury/new`);
  await btn('Connect wallet', page.locator('.bar')).click(); assert.equal(await dlg().getByRole('button', { name: /Local test wallet/ }).count(), 0);
  await dlg().getByRole('button', { name: /Test extension/ }).click();
  await btn('Switch network').click(); await btn('Switch network').waitFor({ state: 'detached' });
  assert.ok(w.calls.includes('wallet_addEthereumChain'));
  ok('production website, extension connected, network added and switched');
  const pw = 'correct horse battery';
  await btn('Make a new key').click(); await page.getByLabel('Password', { exact: true }).fill(pw); await page.getByLabel('Repeat password').fill(pw);
  const [dl] = await Promise.all([page.waitForEvent('download'), btn('Download backup').click()]); await dl.saveAs(join(tmp, 'k.json'));
  await page.getByLabel('Backup file', { exact: true }).setInputFiles(join(tmp, 'k.json')); await page.getByLabel('Backup password').fill(pw); await btn('Unlock key').click();
  await page.getByText('its backup works').waitFor(); await page.getByRole('checkbox').check(); await btn('Review and create').click();
  w.decline = true; await btn('Create treasury', dlg()).click(); await dlg().getByText(/You declined the request/).waitFor(); await btn('Close', dlg().locator('.actions')).click();
  await btn('Review and create').click(); await confirmTx('Create treasury', 'Treasury created');
  await page.getByRole('tab', { name: 'Funds' }).waitFor(); const treasury = page.url().split('/').pop();
  ok('declined once without harm, then treasury created');
  await page.getByLabel('Amount').first().fill('0.002'); await btn('Review deposit').click(); await page.getByText(/can hold up to 0.001 ETH/).waitFor();
  await page.getByLabel('Amount').first().fill('0.001'); await btn('Review deposit').click(); await confirmTx('Deposit', 'Deposit confirmed');
  assert.equal(await pub.getBalance({ address: treasury }), parseEther('0.001'));
  const to = privateKeyToAccount(generatePrivateKey()).address;
  await page.getByLabel('Amount').nth(1).fill('0.0004'); await page.getByLabel('Recipient', { exact: true }).fill(to); await btn('Review withdrawal').click(); await confirmTx('Sign and withdraw', 'Withdrawal confirmed');
  assert.equal(await pub.getBalance({ address: to }), parseEther('0.0004'));
  await page.getByRole('tab', { name: 'History' }).click(); await page.getByText(/^Withdrew 0.0004 ETH/).waitFor();
  ok('0.001 ETH limit held, deposit and dual-signed withdrawal, history read');
  await page.getByRole('tab', { name: 'Safety' }).click(); await btn('Replace key').click();
  await btn('Make a new key').click(); await page.getByLabel('Password', { exact: true }).fill(pw); await page.getByLabel('Repeat password').fill(pw);
  const [d2] = await Promise.all([page.waitForEvent('download'), btn('Download backup').click()]); await d2.saveAs(join(tmp, 'k2.json'));
  await page.getByLabel('Backup file', { exact: true }).setInputFiles(join(tmp, 'k2.json')); await page.getByLabel('Backup password').fill(pw); await btn('Unlock key').click();
  await btn('Review key change').click(); await confirmTx('Sign and replace', 'Key replaced');
  ok(`key replaced with a gas limit of ${(w.gas / 1e6).toFixed(1)} million, under the 32 million the network allows`);

  await page.locator('.side').getByRole('link', { name: 'MCP access', exact: true }).click(); await btn('Sign in').click();
  await page.getByLabel('Name', { exact: true }).fill('SDK'); await btn('Create credential').click();
  const cfg = JSON.parse(await page.locator('pre.secret').textContent()).mcpServers.veyth;
  if (process.env.MCP_SDK) {
    const { Client } = await import(`${process.env.MCP_SDK}/client/index.js`), { StreamableHTTPClientTransport } = await import(`${process.env.MCP_SDK}/client/streamableHttp.js`);
    const c = new Client({ name: 'rehearsal', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } }));
    const { tools } = await c.listTools(), r = await c.callTool({ name: 'treasury_get', arguments: { treasury } });
    assert.ok(tools.length > 2 && !r.isError && JSON.stringify(r).toLowerCase().includes(me.address.toLowerCase())); await c.close();
    ok(`official MCP client connected, ${tools.length} tools, read the treasury`);
  }
  await page.locator('.side').getByRole('link', { name: 'Agents', exact: true }).click(); await page.getByRole('link', { name: 'Create an agent' }).click();
  await page.getByLabel('Name', { exact: true }).fill('A'); await page.getByLabel('Model', { exact: true }).fill('openai/gpt-4o-mini'); await btn('Create agent').click();
  await page.getByText(/needs an OpenRouter API key/).waitFor();
  ok('the operator’s OpenRouter key is not shared on a public network');
  const front = await (await fetch(SITE)).text();
  for (const p of ['/..%2f..%2fserver/.env', '/server/.env', '/.env', '/../package.json']) { const r = await fetch(SITE + p); assert.ok(r.status === 404 || (await r.text()) === front, p); } // never a file from outside the website
  assert.deepEqual(problems, []); ok('no browser errors under the content security policy');
} catch (e) { console.error((await page?.locator('dialog[open], .note.bad, .err').allTextContents().catch(() => []))?.join(' | ')); await page?.screenshot({ path: join(tmpdir(), 'rehearse-failure.png') }).catch(() => {}); console.error(e); process.exitCode = 1; }
finally { await browser?.close(); end(); setTimeout(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* in use */ } process.exit(); }, 400); }
