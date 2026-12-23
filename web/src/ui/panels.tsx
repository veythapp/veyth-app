import { Check, CircleX, Download, FileKey2, LoaderCircle, LockKeyhole } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Hex } from 'viem';
import { chain, explorer } from '../chain/config.ts';
import { useKeys } from '../chain/keys.tsx';
import { explain, useTx } from '../chain/tx.tsx';
import { useWallet } from '../chain/wallet.tsx';
import { MIN_PASSWORD_LENGTH } from '../crypto/index.ts';
import { Dialog, Field, Note, short } from './kit.tsx';

export function ConnectDialog({ onClose }: { onClose(): void }) {
  const { options, connect } = useWallet();
  const [error, setError] = useState('');
  return (
    <Dialog title="Connect a wallet" onClose={onClose}>
      {options.map((o) => (
        <button key={o.id} type="button" className="opt" onClick={() => connect(o).then(onClose, (e) => setError(explain(e)))}>
          {o.icon ? <img src={o.icon} alt="" /> : <img src="/mark.svg" alt="" />}
          <span>{o.name}{o.id === 'local' && <span className="muted small"><br />Funded accounts on your local network</span>}</span>
        </button>
      ))}
      {options.length === 0 && <Note>No browser wallet was found. Install one, such as MetaMask or Rabby, then reload this page.</Note>}
      {error && <Note tone="bad">{error}</Note>}
    </Dialog>
  );
}

export function ConnectButton({ className = 'btn' }: { className?: string }) {
  const [open, setOpen] = useState(false);
  return <><button type="button" className={className} onClick={() => setOpen(true)}>Connect wallet</button>{open && <ConnectDialog onClose={() => setOpen(false)} />}</>;
}

export function TxDialog() {
  const { run, start, close } = useTx();
  if (!run) return null;
  const { job, phase, steps } = run;
  const url = run.hash && explorer('tx', run.hash);
  return (
    <Dialog title={phase === 'done' ? job.done : job.title} onClose={close} locked={phase === 'working'}>
      {phase === 'review' && <>
        <dl className="dl">{job.review.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {job.warning && <Note tone="warn">{job.warning}</Note>}
        <div className="actions"><button type="button" className="btn" onClick={() => void start()}>{job.confirm}</button><button type="button" className="btn line" onClick={close}>Cancel</button></div>
      </>}
      {phase !== 'review' && <ul className="prog" aria-live="polite">{steps.map((s, i) => {
        const last = i === steps.length - 1;
        return <li key={i}>{last && phase === 'working' ? <LoaderCircle className="spin" /> : last && phase === 'failed' ? <CircleX style={{ color: 'var(--bad)' }} /> : <Check />}{s}</li>;
      })}</ul>}
      {phase === 'failed' && <Note tone="bad">{run.error}</Note>}
      {run.hash && <p className="small muted">Transaction {url ? <a href={url} target="_blank" rel="noreferrer" className="mono">{short(run.hash)}</a> : <span className="mono">{short(run.hash)}</span>}</p>}
      {(phase === 'done' || phase === 'failed') && <div className="actions">
        {phase === 'failed' && !run.hash && <button type="button" className="btn" onClick={() => void start()}>Try again</button>}
        <button type="button" className={phase === 'done' ? 'btn' : 'btn line'} onClick={close}>Close</button></div>}
    </Dialog>
  );
}

export function PendingBanner() {
  const { pending, run, recheck, clearPending } = useTx();
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  if (!pending || run?.phase === 'working') return null;
  return (
    <div className="banner"><Note tone="warn">
      <b>“{pending.label}” has no confirmed result.</b> New transactions are blocked until you know what happened to it.
      {msg && <p>{msg}</p>}
      <div className="actions" style={{ marginTop: 10 }}>
        <button type="button" className="btn small" disabled={busy} onClick={() => { setBusy(true); void recheck().then(setMsg).finally(() => setBusy(false)); }}>{busy ? 'Checking' : 'Check again'}</button>
        <button type="button" className="btn small line" onClick={() => { if (confirm('Clear this only if your wallet shows the transaction as failed, cancelled or never sent. Continue?')) clearPending(); }}>I checked my wallet, clear it</button>
      </div>
    </Note></div>
  );
}

export function UnlockForm({ expect, onDone }: { expect?: Hex; onDone(): void }) {
  const { restore } = useKeys();
  const [file, setFile] = useState<{ name: string; text: string }>();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form className="stack" onSubmit={(e) => {
      e.preventDefault();
      if (!file) { setError('Choose your backup file.'); return; }
      setBusy(true); setError('');
      restore(file.text, password, expect).then(() => { setPassword(''); onDone(); }, (x) => setError(explain(x).replace(/^[A-Z_]+: /, ''))).finally(() => setBusy(false));
    }}>
      <Field label="Backup file" type="file" accept=".json,application/json" onChange={async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        if (f.size > 4096) { setError('That file is too large to be a VEYTH backup.'); return; }
        setError(''); setFile({ name: f.name, text: await f.text() });
      }} />
      <Field label="Backup password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      {error && <Note tone="bad">{error}</Note>}
      <button className="btn" disabled={busy}>{busy ? <><LoaderCircle size={17} className="spin" /> Decrypting</> : 'Unlock key'}</button>
    </form>
  );
}

/** Shows children only while the matching post-quantum key is unlocked. */
export function KeyGate({ fingerprint, children }: { fingerprint: Hex; children: ReactNode }) {
  const { key } = useKeys();
  const [open, setOpen] = useState(false);
  if (key?.fingerprint.toLowerCase() === fingerprint.toLowerCase()) return <>{children}</>;
  return (
    <>
      <button type="button" className="btn line" onClick={() => setOpen(true)}><LockKeyhole size={16} /> Unlock key to sign</button>
      {open && <Dialog title="Unlock your key" onClose={() => setOpen(false)}>
        <p className="muted">This action needs the post-quantum key of this treasury. It is decrypted in this tab and locks again after 15 minutes without use.</p>
        <UnlockForm expect={fingerprint} onDone={() => setOpen(false)} />
      </Dialog>}
    </>
  );
}

export function KeySetup({ onReady, kind = 'key' }: { onReady?: () => void; kind?: 'key' | 'recovery' }) {
  const { key, generate, backup } = useKeys();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const stage = !key ? 0 : key.proven ? 3 : saved ? 2 : 1;
  const cls = (i: number) => (stage > i ? 'ok' : stage === i ? 'on' : 'later');
  const num = (i: number) => <span className="n">{stage > i ? <Check aria-label="Done" /> : i + 1}</span>;
  return (
    <ol className="wizard">
      <li className={cls(0)}>{num(0)}<div className="stack"><h3>Make a key in this browser</h3>
        {stage === 0 && <><p className="muted">The key is random and stays in this tab’s memory. It is never uploaded.</p><div className="actions"><button type="button" className="btn" onClick={() => { setSaved(false); generate(); }}>Make a new key</button></div></>}</div></li>
      <li className={cls(1)}>{num(1)}<div className="stack"><h3>Download the encrypted backup</h3>
        {stage === 1 && <form className="stack" onSubmit={(e) => {
          e.preventDefault();
          if ([...password.normalize('NFC')].length < MIN_PASSWORD_LENGTH) { setError(`Use at least ${MIN_PASSWORD_LENGTH} characters.`); return; }
          if (password !== again) { setError('The two passwords are different.'); return; }
          setBusy(true); setError('');
          backup(password).then((b) => {
            const url = URL.createObjectURL(new Blob([JSON.stringify(b, null, 2)], { type: 'application/json' }));
            const a = Object.assign(document.createElement('a'), { href: url, download: `veyth-${kind}-${b.publicKeyFingerprint.slice(2, 10)}.json` });
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 10_000);
            setPassword(''); setAgain(''); setSaved(true);
          }, (x) => setError(explain(x))).finally(() => setBusy(false));
        }}>
          <div className="cols">
            <Field label="Password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} hint={`At least ${MIN_PASSWORD_LENGTH} characters. Nobody can reset it.`} />
            <Field label="Repeat password" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
          </div>
          {error && <Note tone="bad">{error}</Note>}
          <div className="actions"><button className="btn" disabled={busy}>{busy ? <><LoaderCircle size={17} className="spin" /> Encrypting</> : <><Download size={17} /> Download backup</>}</button></div>
        </form>}</div></li>
      <li className={cls(2)}>{num(2)}<div className="stack"><h3>Restore it once</h3>
        {stage === 2 && <><p className="muted">Open the file you just downloaded. This proves that the file and the password work before any money depends on them.</p>
          <UnlockForm expect={key!.fingerprint} onDone={() => onReady?.()} />
          <button type="button" className="link small" style={{ justifySelf: 'start' }} onClick={() => setSaved(false)}>Download the backup again</button></>}</div></li>
      {stage === 3 && <li className="ok">{num(2)}<div className="stack"><h3>Your key is ready</h3><p className="muted"><FileKey2 size={16} style={{ display: 'inline', verticalAlign: '-3px' }} /> Keep the backup file in two places, away from the password. Network: {chain.name}.</p></div></li>}
    </ol>
  );
}
