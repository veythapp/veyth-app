import { KeyRound, LifeBuoy, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { encodeFunctionData, zeroAddress, zeroHash } from 'viem';
import { treasuryAbi } from '../chain/abi.ts';
import { client, isLocal } from '../chain/config.ts';
import { KeyProvider, useKeys, type KeyInfo } from '../chain/keys.tsx';
import { useOwnerJob, type NewKey } from '../chain/ownerJob.tsx';
import { useStore } from '../chain/store.tsx';
import { prepareStartRecovery, requireKeyWallet, type Treasury } from '../chain/treasury.ts';
import { explain, useTx } from '../chain/tx.tsx';
import { useWallet } from '../chain/wallet.tsx';
import { Addr, Field, Note, parseAddress, short, span, when } from './kit.tsx';
import { KeyGate, KeySetup } from './panels.tsx';

const DAY = 86_400n;
const WAITS = [3n * DAY, 7n * DAY, 14n * DAY, 30n * DAY];

type WithKey = { kind?: 'key' | 'recovery'; children: (k: KeyInfo & NewKey) => ReactNode };
function Wizard({ kind, children }: WithKey) {
  const { key, sign } = useKeys();
  return <><KeySetup kind={kind} />{key?.proven && children({ ...key, sign })}</>;
}
/** The key wizard for a second key, kept apart from the unlocked one and wiped when it closes. */
const SecondKey = (p: WithKey) => <KeyProvider><Wizard {...p} /></KeyProvider>;

export function KeyCard({ t }: { t: Treasury }) {
  const { address } = useWallet();
  const [busy, setBusy] = useState(false);
  const owner = address === t.owner;
  return (
    <section className="card stack"><header style={{ margin: 0 }}><h3>Post-quantum key</h3><Addr value={t.pkFingerprint} /></header>
      <p className="muted">Replace it if someone may have seen your backup file or its password. The old key stops working at once.</p>
      {owner && !busy && <div className="actions"><button type="button" className="btn line" onClick={() => setBusy(true)}><KeyRound size={16} /> Replace key</button></div>}
      {owner && busy && <><KeyGate fingerprint={t.pkFingerprint}><Replace t={t} done={() => setBusy(false)} /></KeyGate>
        <button type="button" className="link small" style={{ justifySelf: 'start' }} onClick={() => setBusy(false)}>Keep the current key</button></>}
    </section>
  );
}
function Replace({ t, done }: { t: Treasury; done(): void }) {
  const job = useOwnerJob(t);
  return <SecondKey>{(k) => <div className="actions"><button type="button" className="btn" onClick={() => job({ kind: 'RotateKey', newKeyFingerprint: k.fingerprint }, {
    title: 'Replace key', confirm: 'Sign and replace', done: 'Key replaced', after: done, warning: 'From now on only the new backup file works for this treasury. Other treasuries keep their key.',
    review: [['Current key', <span className="mono">{short(t.pkFingerprint)}</span>], ['New key', <span className="mono">{short(k.fingerprint)}</span>], ['Signatures', 'Both keys and your wallet']],
  }, k)}>Review key change</button></div>}</SecondKey>;
}

const has = (t: Treasury) => t.recovery !== zeroAddress;

export function RecoveryCard({ t }: { t: Treasury }) {
  const { address } = useWallet();
  const job = useOwnerJob(t);
  const [edit, setEdit] = useState(false);
  const owner = address === t.owner;
  return (
    <section className="card stack"><header style={{ margin: 0 }}><h3>Recovery</h3><span className={`badge ${t.recoveryReadyAt ? 'bad' : has(t) ? 'good' : 'warn'}`}>{t.recoveryReadyAt ? 'Running' : has(t) ? 'Ready' : 'Not set up'}</span></header>
      <p className="muted">A second wallet with its own key file can take over if you lose yours. It has to wait first, and you can cancel during that time.</p>
      {has(t) && <dl className="dl small"><div><dt>Recovery wallet</dt><dd><Addr value={t.recovery} /></dd></div><div><dt>Recovery key</dt><dd className="mono">{short(t.recoveryKeyFingerprint)}</dd></div><div><dt>Waiting period</dt><dd>{span(t.recoveryDelay)}</dd></div></dl>}
      {address === t.recovery && <TakeOver t={t} />}
      {owner && !edit && <div className="actions"><button type="button" className={has(t) ? 'btn line' : 'btn'} onClick={() => setEdit(true)}><LifeBuoy size={16} /> {has(t) ? 'Change recovery' : 'Set up recovery'}</button>
        {has(t) && !t.recoveryReadyAt && <KeyGate fingerprint={t.pkFingerprint}><button type="button" className="btn line" onClick={() => remove(job, false)}>Remove</button></KeyGate>}</div>}
      {owner && edit && <><Setup t={t} done={() => setEdit(false)} /><button type="button" className="link small" style={{ justifySelf: 'start' }} onClick={() => setEdit(false)}>Cancel setup</button></>}
    </section>
  );
}
const remove = (job: ReturnType<typeof useOwnerJob>, running: boolean) => job({ kind: 'SetRecovery', recovery: zeroAddress, keyFingerprint: zeroHash, delay: 0n }, {
  title: running ? 'Cancel recovery' : 'Remove recovery', confirm: 'Sign and save', done: running ? 'Recovery cancelled' : 'Recovery removed',
  review: [['Recovery wallet', 'None']], warning: 'Until you set up recovery again, losing your key file or wallet locks the funds.',
});

function Setup({ t, done }: { t: Treasury; done(): void }) {
  const job = useOwnerJob(t);
  const [who, setWho] = useState('');
  const [wait, setWait] = useState(String(7n * DAY));
  const [ok, setOk] = useState<{ recovery: `0x${string}`; delay: bigint }>();
  const [error, setError] = useState('');
  if (!ok) return (
    <form className="stack" noValidate onSubmit={(e) => {
      e.preventDefault();
      const a = parseAddress(who);
      if (!a || a === t.owner || a === t.address || a === zeroAddress) return setError('Enter a wallet other than the owner.');
      requireKeyWallet(a, 'That is a smart contract wallet. It could take over but never withdraw. Use a normal wallet.').then(() => setOk({ recovery: a, delay: BigInt(wait) }), (x) => setError(explain(x)));
    }}>
      <Field label="Recovery wallet address" placeholder="0x…" value={who} error={error} hint="A normal wallet on a different device, not a smart contract wallet." onChange={(e) => { setWho(e.target.value); setError(''); }} />
      <Field label="Waiting period" hint="Longer gives you more time to notice and cancel.">{(id) => <select id={id} value={wait} onChange={(e) => setWait(e.target.value)}>{WAITS.map((w) => <option key={String(w)} value={String(w)}>{span(w)}</option>)}</select>}</Field>
      <div className="actions"><button className="btn">Continue</button></div>
    </form>
  );
  return (
    <><p>Now make the recovery key. Store its file and password with the recovery wallet, not with your own backup.</p>
      <SetupSign ok={ok} job={job} t={t} done={done} /></>
  );
}
function SetupSign({ ok, job, t, done }: { ok: { recovery: `0x${string}`; delay: bigint }; job: ReturnType<typeof useOwnerJob>; t: Treasury; done(): void }) {
  const [k, setK] = useState<KeyInfo>();
  if (!k) return <SecondKey kind="recovery">{(x) => <div className="actions"><button type="button" className="btn" onClick={() => setK({ fingerprint: x.fingerprint, publicKey: x.publicKey, proven: true })}>Use this recovery key</button></div>}</SecondKey>;
  return <div className="actions"><KeyGate fingerprint={t.pkFingerprint}><button type="button" className="btn" onClick={() => job({ kind: 'SetRecovery', recovery: ok.recovery, keyFingerprint: k.fingerprint, delay: ok.delay }, {
    title: 'Set up recovery', confirm: 'Sign and save', done: 'Recovery is ready', after: done, warning: 'Whoever holds both the recovery wallet and its key file can take this treasury after the waiting period, unless you cancel.',
    review: [['Recovery wallet', <span className="mono">{ok.recovery}</span>], ['Recovery key', <span className="mono">{short(k.fingerprint)}</span>], ['Waiting period', span(ok.delay)]],
  })}>Review recovery</button></KeyGate></div>;
}

/** What the recovery wallet sees. */
function TakeOver({ t }: { t: Treasury }) {
  const { address } = useWallet();
  const { sign, key } = useKeys();
  const { open } = useTx();
  const { reload } = useStore();
  const ready = t.recoveryReadyAt > 0n && t.now >= t.recoveryReadyAt;
  if (!t.recoveryReadyAt) return (
    <div className="actions"><KeyGate fingerprint={t.recoveryKeyFingerprint}><button type="button" className="btn" onClick={() => open({
      title: 'Start recovery', confirm: 'Start the clock', done: 'Recovery started', warning: 'The owner can cancel until you finish.',
      review: [['Treasury', <span className="mono">{short(t.address)}</span>], ['New owner', <span className="mono">{short(address!)}</span>], ['Waiting period', span(t.recoveryDelay)]],
      prepare: (step) => prepareStartRecovery({ treasury: t.address, newOwner: address!, publicKey: key!.publicKey, fingerprint: key!.fingerprint, signPq: sign, step }),
    })}>Start recovery</button></KeyGate></div>
  );
  return (
    <><Note tone={ready ? 'good' : undefined}>{ready ? 'The waiting period is over. You can take over now.' : <>You can finish on {when(t.recoveryReadyAt)}.</>}</Note>
      <div className="actions"><button type="button" className="btn" disabled={!ready} onClick={() => open({
        title: 'Finish recovery', confirm: 'Take over', done: 'You are the owner now', warning: 'Agent payments stay frozen until you check the allowances and unfreeze.',
        review: [['New owner', <span className="mono">{address}</span>], ['New key', <span className="mono">{short(t.recoveryKeyFingerprint)}</span>]],
        prepare: async () => ({ to: t.address, value: 0n, data: encodeFunctionData({ abi: treasuryAbi, functionName: 'finishRecovery' }) }),
      })}>Finish recovery</button>
        {isLocal && !ready && <button type="button" className="btn line" onClick={() => void (async () => {
          const rpc = client.request as (r: { method: string; params: unknown[] }) => Promise<unknown>;
          await rpc({ method: 'evm_increaseTime', params: [Number(t.recoveryReadyAt - t.now) + 1] }); await rpc({ method: 'evm_mine', params: [] }); await reload();
        })()}>Skip the wait (test network)</button>}</div></>
  );
}

/** Shown to the owner on every tab while someone else's clock is running. */
export function RecoveryAlert({ t }: { t: Treasury }) {
  const { address } = useWallet();
  const job = useOwnerJob(t);
  if (!t.recoveryReadyAt || address !== t.owner) return null;
  return (
    <div className="note bad" role="alert"><TriangleAlert aria-hidden /><div className="stack" style={{ gap: 10 }}><p><b>A recovery is running.</b> The wallet <span className="mono">{short(t.recovery)}</span> can take this treasury over on {when(t.recoveryReadyAt)}. If you did not ask for this, cancel it now.</p>
      <div className="actions"><KeyGate fingerprint={t.pkFingerprint}><button type="button" className="btn danger" onClick={() => remove(job, true)}>Cancel recovery</button></KeyGate></div></div></div>
  );
}
