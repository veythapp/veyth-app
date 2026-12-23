import '@fontsource-variable/newsreader/opsz.css';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { sitePost, useSite, type Site } from '../site.ts';
import { Field, Note } from '../ui/kit.tsx';

const why = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

/** Changes public details of the website. It cannot reach treasuries, agents or keys. The session lives in this tab's memory. */
export default function Admin() {
  const [token, setToken] = useState('');
  useEffect(() => {
    document.title = 'Admin | VEYTH';
    const m = Object.assign(document.createElement('meta'), { name: 'robots', content: 'noindex' });
    document.head.append(m);
    return () => m.remove();
  }, []);
  return (
    <div className="admin">
      <header><Link className="brand" to="/"><img src="/mark.svg" alt="" />VEYTH</Link>
        {token && <button type="button" className="btn small line" onClick={() => { void sitePost('/admin/logout', {}, token).catch(() => {}); setToken(''); }}>Sign out</button>}</header>
      <main className="stack"><h1>Admin</h1>{token ? <Edit token={token} ended={() => setToken('')} /> : <Login done={setToken} />}</main>
    </div>
  );
}

function Login({ done }: { done(t: string): void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form className="card stack" onSubmit={(e) => { e.preventDefault(); setBusy(true); setError(''); sitePost<{ token: string }>('/admin/login', { password }).then((r) => done(r.token), (x) => { setError(why(x)); setBusy(false); }); }}>
      <Field label="Password" type="password" autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
      {error && <Note tone="bad">{error}</Note>}
      <div className="actions"><button className="btn" disabled={busy}>Sign in</button></div>
    </form>
  );
}

function Edit({ token, ended }: { token: string; ended(): void }) {
  const site = useSite();
  const [f, setF] = useState<Site>();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (site) setF((x) => x ?? site); }, [site]);
  if (!f) return <p className="muted">Loading</p>;
  const set = (k: keyof Site) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setSaved(false); };
  return (
    <form className="card stack" noValidate onSubmit={(e) => {
      e.preventDefault(); setBusy(true); setError(''); setSaved(false);
      sitePost<Site>('/admin/save', f, token).then((r) => { setF(r); setSaved(true); }, (x) => { if (x.status === 401) ended(); else setError(why(x)); }).finally(() => setBusy(false));
    }}>
      <Field label="Contract address (CA)" className="mono" spellCheck={false} placeholder="0x…" value={f.ca} hint="Visitors copy this and may send money based on it. Check every character." onChange={set('ca')} />
      <Field label="X" placeholder="https://x.com/name" value={f.x} onChange={set('x')} />
      <Field label="GitHub" placeholder="https://github.com/name" value={f.github} onChange={set('github')} />
      <p className="muted small">Leave a field empty to take it off the website.</p>
      {error && <Note tone="bad">{error}</Note>}
      {saved && <Note tone="good">Saved and live. Pages that are already open change within a few seconds. <Link to="/">See the front page</Link></Note>}
      <div className="actions"><button className="btn" disabled={busy}>Save changes</button></div>
    </form>
  );
}
