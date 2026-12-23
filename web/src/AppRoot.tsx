import '@fontsource-variable/newsreader/opsz.css';
import { Activity as Pulse, Bot, CandlestickChart, KeyRound, LayoutGrid, Menu, PlugZap, ScanEye, ShieldCheck, Vault, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { chain, isLocal } from './chain/config.ts';
import { GatewayProvider } from './chain/gateway.tsx';
import { KeyProvider } from './chain/keys.tsx';
import { StoreProvider, useStore } from './chain/store.tsx';
import { explain, TxProvider } from './chain/tx.tsx';
import { useWallet, WalletProvider } from './chain/wallet.tsx';
import { amount, Dialog, Empty, Note, short } from './ui/kit.tsx';
import { useSite } from './site.ts';
import { Social } from './ui/social.tsx';
import { MotionToggle } from './ui/motion.tsx';
import { ConnectButton, PendingBanner, TxDialog } from './ui/panels.tsx';
import Agents from './pages/Agents.tsx';
import Mcp from './pages/Mcp.tsx';
import Monitor from './pages/Monitor.tsx';
import Trading from './pages/Trading.tsx';
import { ActivityPage, KeysPage, Overview, SecurityPage } from './pages/Basics.tsx';
import { TreasuryDetail, TreasuryNew, TreasuryPage } from './pages/Treasury.tsx';

const NAV: [string, [path: string, label: string, icon: LucideIcon][]][] = [
  ['Treasury', [['', 'Overview', LayoutGrid], ['treasury', 'Treasuries', Vault], ['activity', 'Activity', Pulse], ['key', 'Your key', KeyRound]]],
  ['Agents', [['agents', 'Agents', Bot], ['mcp', 'MCP access', PlugZap], ['trading', 'Paper trading', CandlestickChart], ['monitor', 'Monitor', ScanEye]]],
  ['About', [['security', 'Security', ShieldCheck]]],
];

function Account() {
  const w = useWallet();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  if (!w.address) return <ConnectButton className="btn small" />;
  return (
    <>
      {w.chainId !== chain.id && <button type="button" className="btn small danger" onClick={() => w.switchChain().catch((e) => { setError(explain(e)); setOpen(true); })}>Switch network</button>}
      <button type="button" className="btn small line" onClick={() => setOpen(true)}><span className="mono">{short(w.address)}</span></button>
      {open && <Dialog title="Your wallet" onClose={() => { setOpen(false); setError(''); }}>
        <dl className="dl"><div><dt>Wallet</dt><dd>{w.walletName}</dd></div><div><dt>Account</dt><dd className="mono">{w.address}</dd></div>
          <div><dt>Balance</dt><dd>{w.balance === undefined ? 'Not available' : amount(w.balance, 18, 'ETH')}</dd></div><div><dt>Network</dt><dd>{w.chainId === chain.id ? chain.name : `Wrong network (${w.chainId})`}</dd></div></dl>
        {w.testAccounts.length > 0 && <div className="stack" style={{ gap: 8 }}><h3>Test accounts</h3>
          {w.testAccounts.map((a, i) => <button key={a} type="button" className="opt" style={{ minHeight: 44 }} aria-pressed={a === w.address} onClick={() => { w.useTestAccount(a); setOpen(false); }}>
            <span style={{ flex: 1 }}>Account {i + 1} <span className="muted mono">{short(a)}</span></span>{a === w.address && <span className="badge sky">In use</span>}</button>)}</div>}
        {error && <Note tone="bad">{error}</Note>}
        <button type="button" className="btn line" onClick={() => { w.disconnect(); setOpen(false); }}>Disconnect</button>
      </Dialog>}
    </>
  );
}

function Shell() {
  const [nav, setNav] = useState(false);
  const site = useSite();
  const loc = useLocation();
  const { deployment, error } = useStore();
  const title = NAV.flatMap(([, items]) => items).find(([p]) => p && loc.pathname.startsWith(`/app/${p}`))?.[1] ?? 'Overview';
  useEffect(() => { setNav(false); window.scrollTo(0, 0); document.title = `${title} | VEYTH`; }, [loc.pathname, title]);
  useEffect(() => {
    if (!nav) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setNav(false);
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [nav]);
  return (
    <div className="shell">
      <a className="skip" href="#content">Skip to content</a>
      <nav className={`side ${nav ? 'open' : ''}`} aria-label="App" id="side">
        <Link className="brand" to="/"><img src="/mark.svg" alt="" />VEYTH</Link>
        {NAV.map(([group, items]) => <div key={group}><h4>{group}</h4>{items.map(([p, l, Icon]) => <NavLink key={p} to={`/app/${p}`.replace(/\/$/, '')} end={!p}><Icon aria-hidden />{l}</NavLink>)}</div>)}
        <MotionToggle className="foot" />
        <p>Experimental and unaudited. Only deposit what you can afford to lose.</p>
      </nav>
      <div onClick={() => nav && setNav(false)}>
        <header className="bar">
          <button type="button" className="menu-btn" aria-label="Menu" aria-expanded={nav} aria-controls="side" onClick={(e) => { e.stopPropagation(); setNav(true); }}><Menu size={21} /></button>
          <b style={{ fontWeight: 500 }}>{title}</b>
          <div className="end"><span className={`badge net ${isLocal ? 'warn' : 'sky'}`}>{chain.name}</span><Account /><Social site={site} /></div>
        </header>
        <PendingBanner />
        <main className="page" id="content" key={loc.pathname.split('/').slice(0, 4).join('/')}>
          {error && <Note tone="bad">{error}</Note>}
          {deployment === null && <Empty title="Not on this network yet">VEYTH has no contracts on {chain.name}. {isLocal ? 'Start the local network with “npm run chain”, then reload.' : 'Pages that read a treasury stay empty until they are deployed.'}</Empty>}
          <Routes>
            <Route index element={<Overview />} />
            <Route path="treasury" element={<TreasuryPage />} />
            <Route path="treasury/new" element={<TreasuryNew />} />
            <Route path="treasury/:address" element={<TreasuryDetail />} />
            <Route path="activity" element={<ActivityPage />} />
            <Route path="key" element={<KeysPage />} />
            <Route path="agents/*" element={<Agents />} />
            <Route path="mcp" element={<Mcp />} />
            <Route path="trading" element={<Trading />} />
            <Route path="monitor" element={<Monitor />} />
            <Route path="security" element={<SecurityPage />} />
            <Route path="*" element={<Empty title="Page not found" action={<Link className="btn" to="/app">Go to overview</Link>}>This address does not exist in VEYTH.</Empty>} />
          </Routes>
        </main>
      </div>
      <TxDialog />
    </div>
  );
}

export default function AppRoot() {
  return <WalletProvider><KeyProvider><TxProvider><StoreProvider><GatewayProvider><Shell /></GatewayProvider></StoreProvider></TxProvider></KeyProvider></WalletProvider>;
}
