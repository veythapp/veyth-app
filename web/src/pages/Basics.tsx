import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useKeys } from '../chain/keys.tsx';
import { useStore } from '../chain/store.tsx';
import { useWallet } from '../chain/wallet.tsx';
import { describe, Feed } from '../ui/feed.tsx';
import { Addr, amount, Dialog, Empty, Meter, Note, Rolling, short } from '../ui/kit.tsx';
import { Meadow } from '../ui/motion.tsx';
import { ConnectButton, KeySetup, UnlockForm } from '../ui/panels.tsx';

export function Overview() {
  const { address } = useWallet();
  const { treasuries, deployment, loading } = useStore();
  const { key } = useKeys();
  const mine = treasuries.filter((t) => t.owner === address);
  if (!address) return <><div className="page-head"><div><h1>Overview</h1></div></div><Empty title="Connect to see your treasuries" action={<ConnectButton />}>VEYTH reads balances, limits and history straight from the network.</Empty></>;
  if (deployment && !loading && !mine.length)
    return <><div className="page-head"><div><h1>Overview</h1></div></div><Empty title="No treasury yet" action={<Link className="btn" to="/app/treasury/new">Create a treasury</Link>}>Create one to hold ETH and give agents a budget. If someone added you as an agent or guardian, open their treasury from the Treasuries page.</Empty></>;
  const total = mine.reduce((s, t) => s + t.assets[0]!.balance, 0n);
  const live = mine.flatMap((t) => t.allowances.filter((a) => !a.revoked && a.expiry >= t.now).map((a) => ({ t, a })));
  const ready = live.reduce((s, { t, a }) => s + (a.asset === t.assets[0]!.address ? a.spendable : 0n), 0n);
  const feed = mine.flatMap((t) => t.activity).sort((a, b) => b.time - a.time || Number(b.block - a.block) || b.index - a.index).slice(0, 6);
  return (
    <>
      <h1 className="sr">Overview</h1>
      <section className="vista on-sky">
        <div><span>Held in {mine.length === 1 ? 'your treasury' : `${mine.length} treasuries`}</span><p className="sum"><Rolling value={total} symbol="ETH" /></p></div>
        <dl><div><dt>Agents can spend now</dt><dd>{amount(ready, 18, 'ETH')}</dd></div><div><dt>Active allowances</dt><dd>{live.length}</dd></div><div><dt>Frozen</dt><dd>{mine.filter((t) => t.frozen).length} of {mine.length}</dd></div></dl>
        <Meadow className="ridge" posY={0.04} eager />
      </section>
      {!key && mine.length > 0 && <Note>Your post-quantum key is locked. You only need it to withdraw, change limits or unfreeze.</Note>}
      <div className="cols">
        <section className="card"><header><h3>Agent budgets</h3></header>
          {live.length === 0 ? <p className="muted">No active allowances. Open a treasury to create one.</p> : live.map(({ t, a }) => {
            const s = t.assets.find((x) => x.address === a.asset)!;
            const used = t.now >= a.periodStart + a.periodSeconds ? 0n : a.spentInPeriod;
            return <div className="allow" key={`${t.address}${a.id}`}><div className="rowx" style={{ justifyContent: 'space-between' }}><Link to={`/app/treasury/${t.address}`}>Allowance {Number(a.id) + 1}</Link><Addr value={a.agent} /></div>
              <div className="budget" style={{ gridTemplateColumns: '1fr' }}><Meter label="This period" used={used} cap={a.periodCap} decimals={s.decimals} symbol={s.symbol} /></div></div>;
          })}</section>
        <section className="card"><header><h3>Latest activity</h3><Link className="link small" to="/app/activity">See all</Link></header><Feed items={feed} treasuries={mine} /></section>
      </div>
    </>
  );
}

export function ActivityPage() {
  const { treasuries } = useStore();
  const { address } = useWallet();
  const [kind, setKind] = useState('all');
  const all = treasuries.flatMap((t) => t.activity).sort((a, b) => b.time - a.time || Number(b.block - a.block) || b.index - a.index);
  const groups: Record<string, string[]> = { money: ['Deposited', 'Withdrawn', 'AgentSpent'], control: ['AllowanceSet', 'AllowanceRevoked', 'Frozen', 'Unfrozen', 'GuardianSet', 'AssetAdded', 'KeyRotated', 'RecoverySet', 'RecoveryStarted', 'RecoveryCancelled', 'RecoveryFinished'] };
  const items = kind === 'all' ? all : all.filter((a) => groups[kind]!.includes(a.name));
  const csv = () => {
    const rows = [['time', 'treasury', 'event', 'description', 'transaction'], ...items.map((a) => [new Date(a.time * 1000).toISOString(), a.treasury, a.name, describe(a, treasuries.find((t) => t.address === a.treasury))[0], a.tx])];
    const url = URL.createObjectURL(new Blob([rows.map((r) => r.map((c) => `"${c.replaceAll('"', '""')}"`).join(',')).join('\n')], { type: 'text/csv' }));
    Object.assign(document.createElement('a'), { href: url, download: 'veyth-activity.csv' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <>
      <div className="page-head"><div><h1>Activity</h1><p>Every event of your treasuries, read from the network.</p></div>{items.length > 0 && <button type="button" className="btn line" onClick={csv}>Download CSV</button>}</div>
      {!address ? <Empty title="Connect to see activity" action={<ConnectButton />}>History belongs to a treasury, so VEYTH needs to know which ones are yours.</Empty> :
        <section className="card"><header><div className="rowx">{([['all', 'All'], ['money', 'Payments'], ['control', 'Controls']] as const).map(([k, l]) => <button key={k} type="button" className={`btn small ${kind === k ? '' : 'line'}`} aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>)}</div></header>
          <Feed items={items} treasuries={treasuries} showTreasury={treasuries.length > 1} /></section>}
    </>
  );
}

export function KeysPage() {
  const { key, lock } = useKeys();
  const { treasuries } = useStore();
  const [unlock, setUnlock] = useState(false);
  const used = key ? treasuries.filter((t) => t.pkFingerprint === key.fingerprint) : [];
  return (
    <>
      <div className="page-head"><div><h1>Your key</h1><p>This ML-DSA-44 key is the second signature on your treasury. It lives in this tab’s memory and locks after 15 minutes without use.</p></div></div>
      {key?.proven ? <section className="card stack"><header style={{ margin: 0 }}><h3>Unlocked</h3><span className="badge good">Backup proven</span></header>
        <dl className="dl"><div><dt>Fingerprint</dt><dd><Addr value={key.fingerprint} /></dd></div><div><dt>Used by</dt><dd>{used.length ? used.map((t) => short(t.address)).join(', ') : 'No treasury yet'}</dd></div></dl>
        <div className="actions">{!used.length && <Link className="btn" to="/app/treasury/new">Create a treasury</Link>}<button type="button" className="btn line" onClick={lock}>Lock now</button></div></section>
        : <div className="cols"><section className="card"><header><h3>New key</h3></header><KeySetup /></section>
          <section className="card stack"><h3>I have a backup</h3><p className="muted">Open your encrypted file to sign withdrawals, limits and unfreezes.</p><div className="actions"><button type="button" className="btn line" onClick={() => setUnlock(true)}>Open a backup</button></div></section></div>}
      <Note tone="warn">If you lose the backup file or its password, only a recovery wallet you set up beforehand can get the funds back. Set it up in the Safety tab of your treasury.</Note>
      {unlock && <Dialog title="Unlock your key" onClose={() => setUnlock(false)}><UnlockForm onDone={() => setUnlock(false)} /></Dialog>}
    </>
  );
}

export function SecurityPage() {
  const { deployment } = useStore();
  return (
    <>
      <div className="page-head"><div><h1>Security</h1><p>What protects your funds, and what does not.</p></div></div>
      <Note tone="warn"><b>Unaudited.</b> The contracts pass their automated tests, but no independent firm has reviewed them.</Note>
      <div className="cols">
        <section className="card stack"><h3>Protected by the contract</h3><ul className="stack muted"><li>Withdrawals, limits, guardian, recovery and key changes, and unfreezing need both owner signatures.</li><li>Each signature is tied to one network, treasury, action and nonce, so it can’t be reused.</li><li>Recovery needs the recovery wallet, its own post-quantum key and a waiting period that you can cancel.</li><li>Agent limits, recipients and end dates are checked on every payment.</li><li>There is no admin, upgrade or pause key.</li></ul></section>
        <section className="card stack"><h3>Your responsibility</h3><ul className="stack muted"><li>Without recovery, losing the key backup or the owner wallet locks the funds permanently.</li><li>During a recovery, you have to notice and cancel it yourself if it is not yours.</li><li>Deposits, freezing and revoking use your wallet signature only.</li><li>Agents use ordinary wallet keys. Someone who steals one can spend up to its limits.</li><li>A payer keeps the agent’s key on your computer, encrypted with your password. Protect that computer.</li><li>A tampered copy of this website could ask you to sign something harmful. Read what your wallet shows.</li></ul></section>
      </div>
      {deployment && <section className="card"><header><h3>Contracts</h3></header><dl className="dl">{(['factory', 'verifier', 'registry'] as const).map((k) => <div key={k}><dt>{{ factory: 'Treasury factory', verifier: 'ML-DSA-44 verifier', registry: 'Key registry' }[k]}</dt><dd><Addr value={deployment[k]} /></dd></div>)}</dl></section>}
      <section className="card stack"><h3>Licences</h3><p className="muted">The treasury contracts and the cryptography library are adapted from the MIT-licensed Qyron Post-Quantum repositories. The on-chain verifier is by Fireblocks. The original licence notices ship with the source code.</p></section>
    </>
  );
}
