import { ArrowLeft, Plus, Snowflake, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { encodeFunctionData, erc20Abi, formatUnits, isAddressEqual, keccak256, parseEventLogs, zeroAddress, type Address } from 'viem';
import { factoryAbi, tokenAbi, treasuryAbi } from '../chain/abi.ts';
import { chain, client, isLocal, quorumRead } from '../chain/config.ts';
import { useKeys } from '../chain/keys.tsx';
import { useOwnerJob } from '../chain/ownerJob.tsx';
import { useStore } from '../chain/store.tsx';
import { requireKeyWallet, type Allowance, type Treasury } from '../chain/treasury.ts';
import { explain, useTx, type Job } from '../chain/tx.tsx';
import { useWallet } from '../chain/wallet.tsx';
import { encodeTreasuryRegistrationMessage, toHex } from '../crypto/index.ts';
import { Feed } from '../ui/feed.tsx';
import { Addr, amount, Empty, Field, Meter, Note, parseAddress, parseAmount, short, span, Tabs, when } from '../ui/kit.tsx';
import { ConnectButton, KeyGate, KeySetup, UnlockForm } from '../ui/panels.tsx';
import { KeyCard, RecoveryAlert, RecoveryCard } from '../ui/recovery.tsx';

export function TreasuryPage() {
  const { address } = useWallet();
  const { treasuries, watch, deployment } = useStore();
  const go = useNavigate();
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  return (
    <>
      <div className="page-head"><div><h1>Treasuries</h1></div>{address && deployment && <Link className="btn" to="/app/treasury/new"><Plus size={17} /> New treasury</Link>}</div>
      {!address ? <Empty title="Connect to see your treasuries" action={<ConnectButton />}>Treasuries you own are listed automatically.</Empty> : <>
        {treasuries.length === 0 && deployment && <Empty title="No treasury yet" action={<Link className="btn" to="/app/treasury/new">Create a treasury</Link>}>It takes a new key, a backup you test once, and one transaction.</Empty>}
        {treasuries.length > 0 && <div className="cols">{treasuries.map((t) => (
          <Link key={t.address} to={`/app/treasury/${t.address}`} className="card stack" style={{ textDecoration: 'none' }}>
            <div className="rowx" style={{ justifyContent: 'space-between' }}><span className="mono">{short(t.address)}</span><span className="rowx"><span className="badge">{role(t, address)}</span><Status t={t} /></span></div>
            <p style={{ font: '300 38px/1 var(--serif)', letterSpacing: '-.03em' }}>{amount(t.assets[0]!.balance, 18, 'ETH')}</p>
            <span className="muted">{t.allowances.filter((a) => !a.revoked && a.expiry >= t.now).length} active allowances</span>
          </Link>))}</div>}
        <form className="card stack" onSubmit={(e) => {
          e.preventDefault();
          const a = parseAddress(q);
          if (!a) { setError('Enter a valid address.'); return; }
          watch(a).then(() => go(`/app/treasury/${a}`), (x) => setError(explain(x)));
        }}>
          <h3>Open someone else’s treasury</h3>
          <Field label="Treasury address" placeholder="0x…" value={q} error={error} hint="Use this when you are an agent, a guardian or the recovery wallet." onChange={(e) => { setQ(e.target.value); setError(''); }} />
          <div className="actions"><button className="btn line">Open treasury</button></div>
        </form></>}
    </>
  );
}

const role = (t: Treasury, me?: Address) =>
  t.owner === me ? 'Owner' : t.guardian === me ? 'Guardian' : t.recovery === me ? 'Recovery' : t.allowances.some((a) => a.agent === me) ? 'Agent' : 'View only';
const Status = ({ t }: { t: Treasury }) => (t.frozen ? <span className="badge bad"><Snowflake size={13} /> Frozen</span> : <span className="badge good">Not frozen</span>);

export function TreasuryNew() {
  const { address, ready } = useWallet();
  const { deployment } = useStore();
  const { key, sign } = useKeys();
  const { open } = useTx();
  const go = useNavigate();
  const [have, setHave] = useState(false);
  const [accept, setAccept] = useState(false);
  if (!address) return <Empty title="Connect to create a treasury" action={<ConnectButton />}>The account you connect becomes the owner.</Empty>;
  if (!deployment) return null;
  const create = (): Job => {
    let made: Address | undefined;
    return {
      title: 'Create treasury', confirm: 'Create treasury', done: 'Treasury created',
      review: [['Owner', <span className="mono">{address}</span>], ['Key fingerprint', <span className="mono">{short(key!.fingerprint)}</span>], ['Network', chain.name]],
      warning: 'Set up recovery in the Safety tab before you deposit. Without it, a lost key file or wallet locks the funds.',
      prepare: async (step) => {
        step('Checking your wallet type');
        await requireKeyWallet(address, 'This account is a smart contract wallet. It could deposit but never withdraw, so use a normal wallet account.');
        step('Checking the factory contract');
        const { index, message } = await quorumRead(async (c, blockNumber) => {
          const code = await c.getCode({ address: deployment.factory, blockNumber });
          if (!code || keccak256(code) !== deployment.factoryCodeHash) throw new Error('The factory contract is not the expected one. Nothing was signed.');
          const list = await c.readContract({ address: deployment.factory, abi: factoryAbi, functionName: 'treasuriesOf', args: [address], blockNumber });
          const idx = BigInt(list.length);
          return { index: idx, message: await c.readContract({ address: deployment.factory, abi: factoryAbi, functionName: 'registrationMessage', args: [address, key!.fingerprint, idx], blockNumber }) };
        });
        const mine = encodeTreasuryRegistrationMessage({ chainId: BigInt(chain.id), factory: deployment.factory, owner: address, pkFingerprint: key!.fingerprint, index });
        if (toHex(mine) !== message) throw new Error('The contract expects a different message. Nothing was signed.');
        step('Signing with your post-quantum key');
        return { to: deployment.factory, value: 0n, data: encodeFunctionData({ abi: factoryAbi, functionName: 'createTreasury', args: [key!.publicKey, toHex(sign(mine))] }) };
      },
      after: (r) => {
        made = parseEventLogs({ abi: factoryAbi, eventName: 'TreasuryCreated', logs: r.logs })[0]?.args.treasury;
        if (made) go(`/app/treasury/${made}`);
      },
    };
  };
  return (
    <>
      <div className="page-head"><div><Link className="link small" to="/app/treasury"><ArrowLeft size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /> Treasuries</Link><h1 style={{ marginTop: 10 }}>New treasury</h1></div></div>
      <section className="card stack">
        <h3>Post-quantum key</h3>
        {key?.proven ? <Note tone="good">Key <span className="mono">{short(key.fingerprint)}</span> is unlocked and its backup works.</Note>
          : have ? <><UnlockForm onDone={() => setHave(false)} /><button type="button" className="link small" style={{ justifySelf: 'start' }} onClick={() => setHave(false)}>Make a new key instead</button></>
            : <><KeySetup />{!key && <button type="button" className="link small" style={{ justifySelf: 'start' }} onClick={() => setHave(true)}>I already have a backup file</button>}</>}
      </section>
      <section className="card stack">
        <h3>Create</h3>
        <label className="check"><input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} /><span>I understand that the contract is unaudited, and that losing my backup file, its password or my wallet locks the funds unless I set up recovery.</span></label>
        <div className="actions"><button type="button" className="btn" disabled={!key?.proven || !accept || !ready} onClick={() => open(create())}>Review and create</button></div>
        {!ready && <Note tone="warn">Switch your wallet to {chain.name} first.</Note>}
      </section>
    </>
  );
}

const TABS = [['funds', 'Funds'], ['allowances', 'Allowances'], ['safety', 'Safety'], ['history', 'History']] as const;

export function TreasuryDetail() {
  const { address: param } = useParams();
  const { address } = useWallet();
  const { treasuries, loading, watch, deployment } = useStore();
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('funds');
  const [error, setError] = useState('');
  const t = treasuries.find((x) => x.address.toLowerCase() === param?.toLowerCase());
  const missing = !t && !!address && !!deployment && !loading ? parseAddress(param ?? '') : null;
  useEffect(() => { // agents, guardians and viewers arrive by link
    if (!missing) return;
    let live = true;
    watch(missing).catch((e) => { if (live) setError(explain(e)); });
    return () => { live = false; };
  }, [missing]);
  if (!address) return <Empty title="Connect to open this treasury" action={<ConnectButton />}>VEYTH shows the controls that your account is allowed to use.</Empty>;
  if (!t) return error || !parseAddress(param ?? '') ? <Empty title="Treasury not found" action={<Link className="btn" to="/app/treasury">See your treasuries</Link>}>{error || 'This is not a valid address.'}</Empty> : <p className="muted">Loading treasury</p>;
  return (
    <>
      <div className="page-head"><div><Link className="link small" to="/app/treasury"><ArrowLeft size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /> Treasuries</Link><h1 style={{ marginTop: 10 }}>{amount(t.assets[0]!.balance, 18, 'ETH')}</h1></div>
        <div className="rowx"><Addr value={t.address} /><span className="badge">{role(t, address)}</span><Status t={t} /></div></div>
      <RecoveryAlert t={t} />
      <Tabs label="Treasury" items={TABS} value={tab} onChange={setTab} />
      {tab === 'funds' && <Funds t={t} />}
      {tab === 'allowances' && <Allowances t={t} />}
      {tab === 'safety' && <Safety t={t} />}
      {tab === 'history' && <section className="card"><Feed items={t.activity} treasuries={[t]} /></section>}
    </>
  );
}

function Funds({ t }: { t: Treasury }) {
  const { address, balance } = useWallet();
  const { open } = useTx();
  const { deployment } = useStore();
  const ownerJob = useOwnerJob(t);
  const owner = address === t.owner;
  const [assetIn, setIn] = useState<string>(zeroAddress);
  const [assetOut, setOut] = useState<string>(zeroAddress);
  const [dep, setDep] = useState('');
  const [wd, setWd] = useState('');
  const [to, setTo] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [token, setToken] = useState('');
  const [cap, setCap] = useState('');
  const pick = (a: string) => t.assets.find((x) => x.address === a)!;
  const select = (v: string, set: (s: string) => void, label: string) => t.assets.length > 1 &&
    <Field label={label}>{(id) => <select id={id} value={v} onChange={(e) => set(e.target.value)}>{t.assets.map((a) => <option key={a.address} value={a.address}>{a.symbol} {a.address !== zeroAddress && `(${short(a.address)})`}</option>)}</select>}</Field>;

  const deposit = async (e: FormEvent) => {
    e.preventDefault();
    const a = pick(assetIn);
    const v = parseAmount(dep, a.decimals);
    if (!v) return setErrs({ dep: 'Enter an amount above zero.' });
    if (a.balance + v > a.cap) return setErrs({ dep: `This treasury can hold up to ${amount(a.cap, a.decimals, a.symbol)}. ${amount(a.cap - a.balance, a.decimals, a.symbol)} still fits.` });
    if (a.address === zeroAddress && balance !== undefined && v > balance) return setErrs({ dep: 'Your wallet does not hold that much.' });
    setErrs({});
    const review: Job['review'] = [['Amount', amount(v, a.decimals, a.symbol)], ['From', <span className="mono">{short(address!)}</span>], ['Into treasury', <span className="mono">{short(t.address)}</span>]];
    if (a.address === zeroAddress)
      return open({ title: 'Deposit', confirm: 'Deposit', done: 'Deposit confirmed', review, after: () => setDep(''), prepare: async () => ({ to: t.address, value: v, data: encodeFunctionData({ abi: treasuryAbi, functionName: 'depositETH' }) }) });
    const allowed = await client.readContract({ address: a.address, abi: erc20Abi, functionName: 'allowance', args: [address!, t.address] });
    if (allowed < v)
      return open({ title: `Approve ${a.symbol}`, confirm: 'Approve exact amount', done: 'Approved. Deposit again to finish.', review: [...review, ['Step', '1 of 2']], prepare: async () => ({ to: a.address, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [t.address, v] }) }) });
    open({ title: 'Deposit', confirm: 'Deposit', done: 'Deposit confirmed', review, after: () => setDep(''), prepare: async () => ({ to: t.address, value: 0n, data: encodeFunctionData({ abi: treasuryAbi, functionName: 'depositToken', args: [a.address, v] }) }) });
  };
  const withdraw = (e: FormEvent) => {
    e.preventDefault();
    const a = pick(assetOut);
    const v = parseAmount(wd, a.decimals);
    const r = parseAddress(to);
    const bad: Record<string, string> = {};
    if (!v) bad.wd = 'Enter an amount above zero.'; else if (v > a.balance) bad.wd = `The treasury holds ${amount(a.balance, a.decimals, a.symbol)}.`;
    if (!r || r === t.address) bad.to = 'Enter a valid recipient address.';
    setErrs(bad);
    if (!v || !r || Object.keys(bad).length) return;
    ownerJob({ kind: 'Withdraw', asset: a.address, recipient: r, amount: v }, {
      title: 'Withdraw', confirm: 'Sign and withdraw', done: 'Withdrawal confirmed', after: () => { setWd(''); },
      review: [['Amount', amount(v, a.decimals, a.symbol)], ['To', <span className="mono">{r}</span>], ['Signatures', 'Post-quantum key and wallet'], ['Valid for', '20 minutes']],
    });
  };
  const addAsset = async (e: FormEvent) => {
    e.preventDefault();
    const a = parseAddress(token);
    if (!a) return setErrs({ token: 'Enter a valid token address.' });
    try {
      const [symbol, decimals] = await Promise.all([client.readContract({ address: a, abi: erc20Abi, functionName: 'symbol' }), client.readContract({ address: a, abi: erc20Abi, functionName: 'decimals' })]);
      const c = parseAmount(cap, decimals);
      if (!c || c > t.maxTokenCap) return setErrs({ cap: 'Enter a limit above zero that the factory allows.' });
      setErrs({});
      ownerJob({ kind: 'AddAsset', token: a, cap: c }, { title: 'Add token', confirm: 'Sign and add', done: 'Token added', warning: 'A token can’t be removed later. Only add tokens you trust.', after: () => { setToken(''); setCap(''); },
        review: [['Token', `${symbol.slice(0, 12)} ${short(a)}`], ['Balance limit', amount(c, decimals, symbol.slice(0, 12))]] });
    } catch { setErrs({ token: 'No token was found at this address.' }); }
  };
  const inA = pick(assetIn), outA = pick(assetOut);
  return (
    <>
      <section className="card"><header><h3>Balances</h3></header><dl className="dl">{t.assets.map((a) => <div key={a.address}><dt>{a.symbol}</dt><dd>{amount(a.balance, a.decimals)} <span className="muted">of {amount(a.cap, a.decimals)} limit</span></dd></div>)}</dl></section>
      {!owner && <Note>Only the owner can deposit and withdraw.</Note>}
      {owner && <div className="cols">
        <form className="card stack" onSubmit={(e) => void deposit(e)} noValidate><h3>Deposit</h3>{select(assetIn, setIn, 'Asset')}
          <Field label="Amount" inputMode="decimal" unit={inA.symbol} value={dep} error={errs.dep} hint={`Up to ${amount(inA.cap - inA.balance, inA.decimals, inA.symbol)}`} onChange={(e) => setDep(e.target.value)} />
          <div className="actions"><button className="btn">Review deposit</button></div></form>
        <form className="card stack" onSubmit={withdraw} noValidate><h3>Withdraw</h3>{select(assetOut, setOut, 'Asset')}
          <Field label="Amount" inputMode="decimal" unit={outA.symbol} value={wd} error={errs.wd} hint={`${amount(outA.balance, outA.decimals, outA.symbol)} available`} onChange={(e) => setWd(e.target.value)} />
          <Field label="Recipient" placeholder="0x…" value={to} error={errs.to} onChange={(e) => setTo(e.target.value)} />
          <div className="actions"><KeyGate fingerprint={t.pkFingerprint}><button className="btn">Review withdrawal</button></KeyGate></div></form>
      </div>}
      {owner && t.maxTokenCap > 0n && <form className="card stack" onSubmit={(e) => void addAsset(e)} noValidate><h3>Add a token</h3>
        <div className="cols"><Field label="Token address" placeholder="0x…" value={token} error={errs.token} onChange={(e) => setToken(e.target.value)} />
          <Field label="Balance limit" inputMode="decimal" value={cap} error={errs.cap} hint={`Up to ${amount(t.maxTokenCap, 18)}`} onChange={(e) => setCap(e.target.value)} /></div>
        <div className="actions"><KeyGate fingerprint={t.pkFingerprint}><button className="btn">Review token</button></KeyGate>
          {isLocal && deployment?.testToken && <button type="button" className="btn line" onClick={() => setToken(deployment.testToken!)}>Use the test token</button>}
          {isLocal && deployment?.testToken && <button type="button" className="btn line" onClick={() => open({ title: 'Mint test tokens', confirm: 'Mint 1,000 tUSD', done: 'Minted', review: [['Amount', '1,000 tUSD']], prepare: async () => ({ to: deployment.testToken!, value: 0n, data: encodeFunctionData({ abi: tokenAbi, functionName: 'mint', args: [address!, 10n ** 21n] }) }) })}>Mint test tokens</button>}</div></form>}
    </>
  );
}

const DAY = 86400n;
const PERIODS = [3600n, DAY, 7n * DAY, 30n * DAY], ENDS = [DAY, 7n * DAY, 30n * DAY, 90n * DAY, 364n * DAY];

function Allowances({ t }: { t: Treasury }) {
  const { address } = useWallet();
  const { open } = useTx();
  const [edit, setEdit] = useState<Allowance | 'new' | null>(null);
  const owner = address === t.owner;
  if (edit) return <AllowanceForm t={t} current={edit === 'new' ? undefined : edit} close={() => setEdit(null)} />;
  if (!t.allowances.length) return <Empty title="No allowances yet" action={owner && <button type="button" className="btn" onClick={() => setEdit('new')}>Create an allowance</button>}>An allowance lets one agent pay approved addresses within limits you set.</Empty>;
  return (
    <section className="card"><header><h3>{t.allowances.length} {t.allowances.length === 1 ? 'allowance' : 'allowances'}</h3>{owner && <button type="button" className="btn small" onClick={() => setEdit('new')}><Plus size={16} /> New allowance</button>}</header>
      {t.allowances.map((a) => {
        const s = t.assets.find((x) => x.address === a.asset)!;
        const over = a.expiry < t.now;
        const used = t.now >= a.periodStart + a.periodSeconds ? 0n : a.spentInPeriod;
        return (
          <article className="allow" key={String(a.id)}>
            <div className="rowx"><b style={{ fontWeight: 500 }}>Allowance {Number(a.id) + 1}</b>{a.revoked ? <span className="badge bad">Revoked</span> : over ? <span className="badge">Expired</span> : t.frozen ? <span className="badge bad">Frozen</span> : <span className="badge good">Active</span>}<span className="muted">Agent</span><Addr value={a.agent} /></div>
            <div className="budget"><Meter label={`Per ${span(a.periodSeconds)}`} used={used} cap={a.periodCap} decimals={s.decimals} symbol={s.symbol} /><Meter label="Lifetime" used={a.spentTotal} cap={a.totalCap} decimals={s.decimals} symbol={s.symbol} /></div>
            <dl className="dl small"><div><dt>Per payment</dt><dd>{amount(a.maxPerTx, s.decimals, s.symbol)}</dd></div><div><dt>Can spend now</dt><dd>{amount(a.spendable, s.decimals, s.symbol)}</dd></div><div><dt>Ends</dt><dd>{when(a.expiry)}</dd></div><div><dt>Recipients</dt><dd>{a.recipients.map((r) => <div key={r}><Addr value={r} /></div>)}</dd></div></dl>
            {owner && !a.revoked && <div className="actions"><button type="button" className="btn small line" onClick={() => setEdit(a)}>Change limits</button>
              <button type="button" className="btn small line" onClick={() => open({ title: `Revoke allowance ${Number(a.id) + 1}`, confirm: 'Revoke permanently', done: 'Allowance revoked', warning: 'A revoked allowance can’t be restored. You would create a new one.', review: [['Agent', <span className="mono">{short(a.agent)}</span>], ['Spent so far', amount(a.spentTotal, s.decimals, s.symbol)]], prepare: async () => ({ to: t.address, value: 0n, data: encodeFunctionData({ abi: treasuryAbi, functionName: 'revokeAllowance', args: [a.id] }) }) })}>Revoke</button></div>}
            {address === a.agent && !a.revoked && !over && <AgentPay t={t} a={a} />}
          </article>);
      })}
    </section>
  );
}

function AgentPay({ t, a }: { t: Treasury; a: Allowance }) {
  const { open } = useTx();
  const s = t.assets.find((x) => x.address === a.asset)!;
  const [v, setV] = useState('');
  const [to, setTo] = useState<string>(a.recipients[0]!);
  const [error, setError] = useState('');
  return (
    <form className="stack" style={{ background: 'var(--mist)', padding: 16, borderRadius: 4 }} noValidate onSubmit={(e) => {
      e.preventDefault();
      const n = parseAmount(v, s.decimals);
      if (!n) return setError('Enter an amount above zero.');
      if (n > a.spendable) return setError(`You can spend ${amount(a.spendable, s.decimals, s.symbol)} right now.`);
      setError('');
      open({ title: 'Pay from allowance', confirm: 'Pay', done: 'Payment confirmed', after: () => setV(''), review: [['Amount', amount(n, s.decimals, s.symbol)], ['To', <span className="mono">{to}</span>]],
        prepare: async () => ({ to: t.address, value: 0n, data: encodeFunctionData({ abi: treasuryAbi, functionName: 'agentSpend', args: [a.id, to as Address, n] }) }) });
    }}>
      <h3>Pay as this agent</h3>
      <div className="cols"><Field label="Amount" inputMode="decimal" unit={s.symbol} value={v} error={error} hint={`${amount(a.spendable, s.decimals, s.symbol)} available`} onChange={(e) => setV(e.target.value)} />
        <Field label="Recipient">{(id) => <select id={id} value={to} onChange={(e) => setTo(e.target.value)}>{a.recipients.map((r) => <option key={r}>{r}</option>)}</select>}</Field></div>
      <div className="actions"><button className="btn" disabled={t.frozen}>Review payment</button></div>
    </form>
  );
}

function AllowanceForm({ t, current, close }: { t: Treasury; current?: Allowance; close(): void }) {
  const ownerJob = useOwnerJob(t);
  const a0 = t.assets.find((x) => x.address === current?.asset) ?? t.assets[0]!;
  const plain = (v: bigint) => formatUnits(v, a0.decimals);
  const [asset, setAsset] = useState<string>(a0.address);
  const [agent, setAgent] = useState<string>(current?.agent ?? '');
  const [per, setPer] = useState(current ? plain(current.maxPerTx) : '');
  const [period, setPeriod] = useState(current ? plain(current.periodCap) : '');
  const [total, setTotal] = useState(current ? plain(current.totalCap) : '');
  const [secs, setSecs] = useState(String(current?.periodSeconds ?? DAY));
  const [end, setEnd] = useState(String(30n * DAY));
  const [rec, setRec] = useState<string[]>(current ? [...current.recipients] : ['']);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const s = t.assets.find((x) => x.address === asset)!;
  const periods = PERIODS.includes(BigInt(secs)) ? PERIODS : [BigInt(secs), ...PERIODS];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const bad: Record<string, string> = {};
    const who = parseAddress(agent);
    if (!who) bad.agent = 'Enter a valid agent address.'; else if (who === t.owner || who === t.address) bad.agent = 'The agent must be a different account from the owner.';
    const [m, p, l] = [per, period, total].map((v) => parseAmount(v, s.decimals));
    if (!m) bad.per = 'Enter an amount above zero.';
    if (!p) bad.period = 'Enter an amount above zero.'; else if (m && m > p) bad.period = 'This must be at least the per-payment limit.';
    if (!l) bad.total = 'Enter an amount above zero.'; else if (p && p > l) bad.total = 'This must be at least the period budget.';
    const list = rec.map(parseAddress);
    list.forEach((r, i) => { if (!r || r === t.address) bad[`r${i}`] = 'Enter a valid address.'; else if (list.findIndex((x) => x && isAddressEqual(x, r)) !== i) bad[`r${i}`] = 'This address is already listed.'; });
    setErrs(bad);
    if (Object.keys(bad).length) return;
    const recipients = (list as Address[]).sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1));
    const expiry = t.now + BigInt(end);
    ownerJob({ kind: 'SetAllowance', allowanceId: current?.id ?? BigInt(t.allowances.length), agent: who!, asset: s.address, maxPerTx: m!, periodCap: p!, periodSeconds: BigInt(secs), totalCap: l!, expiry, recipients }, {
      title: current ? `Change allowance ${Number(current.id) + 1}` : 'Create allowance', confirm: current ? 'Sign and change' : 'Sign and create', done: current ? 'Allowance changed' : 'Allowance created', after: close,
      review: [['Agent', <span className="mono">{who}</span>], ['Per payment', amount(m!, s.decimals, s.symbol)], [`Per ${span(BigInt(secs))}`, amount(p!, s.decimals, s.symbol)], ['Lifetime', amount(l!, s.decimals, s.symbol)], ['Ends', when(expiry)], ['Recipients', recipients.map((r) => <div className="mono" key={r}>{short(r)}</div>)]],
      warning: 'The agent can spend up to these limits without asking you again.',
    });
  };
  return (
    <form className="card stack" onSubmit={submit} noValidate>
      <header style={{ margin: 0 }}><h3>{current ? `Change allowance ${Number(current.id) + 1}` : 'New allowance'}</h3></header>
      <div className="cols">
        <Field label="Agent address" placeholder="0x…" value={agent} disabled={!!current} error={errs.agent} hint={current ? 'The agent of an allowance can’t change.' : 'The wallet account your agent signs with.'} onChange={(e) => setAgent(e.target.value)} />
        <Field label="Asset">{(id) => <select id={id} value={asset} disabled={!!current} onChange={(e) => setAsset(e.target.value)}>{t.assets.map((a) => <option key={a.address} value={a.address}>{a.symbol}</option>)}</select>}</Field>
        <Field label="Limit per payment" inputMode="decimal" unit={s.symbol} value={per} error={errs.per} onChange={(e) => setPer(e.target.value)} />
        <Field label="Budget per period" inputMode="decimal" unit={s.symbol} value={period} error={errs.period} onChange={(e) => setPeriod(e.target.value)} />
        <Field label="Period length">{(id) => <select id={id} value={secs} onChange={(e) => setSecs(e.target.value)}>{periods.map((p) => <option key={String(p)} value={String(p)}>{span(p).replace(/^(day|hour|minute)$/, '1 $1')}</option>)}</select>}</Field>
        <Field label="Lifetime budget" inputMode="decimal" unit={s.symbol} value={total} error={errs.total} hint={current ? `${amount(current.spentTotal, s.decimals, s.symbol)} already counts towards this.` : 'Never resets.'} onChange={(e) => setTotal(e.target.value)} />
        <Field label="Ends in">{(id) => <select id={id} value={end} onChange={(e) => setEnd(e.target.value)}>{ENDS.map((p) => <option key={String(p)} value={String(p)}>{span(p).replace(/^day$/, '1 day')}</option>)}</select>}</Field>
      </div>
      <div className="stack" style={{ gap: 10 }}><h3>Approved recipients</h3>
        {rec.map((r, i) => <div key={i} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 8, alignItems: 'end' }}>
          <Field label={`Recipient ${i + 1}`} placeholder="0x…" value={r} error={errs[`r${i}`]} onChange={(e) => setRec(rec.map((x, j) => (j === i ? e.target.value : x)))} />
          {rec.length > 1 && <button type="button" className="icon-btn" style={{ margin: 0 }} aria-label={`Remove recipient ${i + 1}`} onClick={() => setRec(rec.filter((_, j) => j !== i))}><X size={18} /></button>}</div>)}
        {rec.length < 8 && <button type="button" className="btn small line" style={{ justifySelf: 'start' }} onClick={() => setRec([...rec, ''])}><Plus size={16} /> Add recipient</button>}</div>
      <div className="actions"><KeyGate fingerprint={t.pkFingerprint}><button className="btn">Review allowance</button></KeyGate><button type="button" className="btn line" onClick={close}>Cancel</button></div>
    </form>
  );
}

function Safety({ t }: { t: Treasury }) {
  const { address } = useWallet();
  const { open } = useTx();
  const ownerJob = useOwnerJob(t);
  const [g, setG] = useState('');
  const [error, setError] = useState('');
  const owner = address === t.owner;
  const canFreeze = owner || (address === t.guardian && t.guardian !== zeroAddress);
  const has = t.guardian !== zeroAddress;
  const setGuardian = (guardian: Address) => ownerJob({ kind: 'SetGuardian', guardian }, {
    title: guardian === zeroAddress ? 'Remove guardian' : 'Set guardian', confirm: 'Sign and save', done: guardian === zeroAddress ? 'Guardian removed' : 'Guardian set', after: () => setG(''),
    review: [['Guardian', guardian === zeroAddress ? 'None' : <span className="mono">{guardian}</span>], ['Can do', guardian === zeroAddress ? 'Nothing' : 'Freeze agent spending']],
  });
  return (
    <div className="cols">
      <section className="card stack"><header style={{ margin: 0 }}><h3>Agent spending</h3><Status t={t} /></header>
        <p className="muted">{t.frozen ? 'Every agent payment is blocked. The owner can still withdraw.' : 'Freezing stops every agent payment at once. The owner can still withdraw while frozen.'}</p>
        <div className="actions">
          {!t.frozen && <button type="button" className="btn danger" disabled={!canFreeze} onClick={() => open({ title: 'Freeze agent spending', confirm: 'Freeze now', done: 'Agent spending is frozen', review: [['Treasury', <span className="mono">{short(t.address)}</span>], ['Blocks', 'All agent payments'], ['To unfreeze', 'Owner wallet and post-quantum key']], prepare: async () => ({ to: t.address, value: 0n, data: encodeFunctionData({ abi: treasuryAbi, functionName: 'freeze' }) }) })}><Snowflake size={16} /> Freeze</button>}
          {t.frozen && owner && <KeyGate fingerprint={t.pkFingerprint}><button type="button" className="btn" onClick={() => ownerJob({ kind: 'Unfreeze', freezeEpoch: t.freezeEpoch }, { title: 'Unfreeze agent spending', confirm: 'Sign and unfreeze', done: 'Agents can spend again', review: [['Allowances that resume', String(t.allowances.filter((a) => !a.revoked && a.expiry >= t.now).length)]], warning: 'Revoke any allowance you no longer trust before you unfreeze.' })}>Unfreeze</button></KeyGate>}
        </div>
        {!canFreeze && !t.frozen && <small className="muted">Only the owner or the guardian can freeze.</small>}
        {t.frozen && !owner && <small className="muted">Only the owner can unfreeze.</small>}
      </section>
      <form className="card stack" noValidate onSubmit={(e) => {
        e.preventDefault();
        const a = parseAddress(g);
        if (!a || a === t.owner || a === t.address || a === zeroAddress) return setError('Enter an account other than the owner.');
        setError(''); setGuardian(a);
      }}><header style={{ margin: 0 }}><h3>Guardian</h3>{has && <Addr value={t.guardian} />}</header>
        <p className="muted">A second account that can freeze, and nothing else. Use one kept on a different device.</p>
        {owner && <><Field label={has ? 'New guardian address' : 'Guardian address'} placeholder="0x…" value={g} error={error} onChange={(e) => setG(e.target.value)} />
          <div className="actions"><KeyGate fingerprint={t.pkFingerprint}><button className="btn">{has ? 'Replace guardian' : 'Set guardian'}</button>{has && <button type="button" className="btn line" onClick={() => setGuardian(zeroAddress)}>Remove guardian</button>}</KeyGate></div></>}
        {!owner && !has && <p>No guardian is set.</p>}
      </form>
      <RecoveryCard t={t} />
      <KeyCard t={t} />
    </div>
  );
}
