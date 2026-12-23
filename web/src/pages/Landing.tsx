import '@fontsource-variable/newsreader/opsz.css';
import { ArrowRight, Bot, CircleCheck, KeyRound, LayoutGrid, Plus, ShieldCheck, Snowflake, Vault, Wallet } from 'lucide-react';
import { useEffect, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { useSite } from '../site.ts';
import { ContractAddress, Social } from '../ui/social.tsx';
import { Meadow, MotionToggle, useMotion, useSeen, Words } from '../ui/motion.tsx';

const RULES = [
  ['Pay more than the per-payment limit', 'PerTxCapExceeded'],
  ['Go over the budget for the day, week or month', 'PeriodCapExceeded'],
  ['Go over the lifetime budget, even after a new period starts', 'TotalCapExceeded'],
  ['Pay an address you did not approve', 'BadRecipient'],
  ['Spend after the end date', 'AllowanceExpired'],
  ['Spend while the treasury is frozen', 'TreasuryFrozen'],
] as const;

const FAQ = [
  ['Why two signatures?', 'Your wallet signs with ECDSA, which a large enough quantum computer could forge. The second signature uses ML-DSA-44, a post-quantum standard published by NIST as FIPS 204. The contract checks both, so breaking one is not enough to withdraw.'],
  ['What happens if I lose my key file or password?', 'If you set up recovery beforehand, a second wallet with its own key file can take over after a waiting period of 3 to 30 days. Without it the funds stay locked: there is no admin and no support override. VEYTH makes you restore every backup file once before you rely on it.'],
  ['Can an agent empty the treasury?', 'An agent can spend up to its limits, to the addresses you approved, until its end date. It cannot raise its limits, add recipients or withdraw. Agents sign with a normal wallet key, so treat each limit as money you could lose.'],
  ['Has the contract been audited?', 'No. The contracts have automated tests, including invalid signatures and hostile tokens, but no independent audit. The balance limit for each treasury is deliberately small.'],
] as const;

/* The hero window plays four moments: rest, two payments inside the limits, one refusal. */
const SCENES = [
  { balance: 640, research: 30, hosting: 8, line: null },
  { balance: 628, research: 42, hosting: 8, line: ['Agent paid for data', '0.12'] },
  { balance: 620, research: 42, hosting: 16, line: ['Agent paid hosting', '0.08'] },
  { balance: 620, research: 42, hosting: 16, line: ['Refused, over daily limit', '0.08'] },
] as const;

function HeroWindow() {
  const on = useMotion();
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!on) { setN(0); return; }
    const t = setTimeout(() => setN((n + 1) % SCENES.length), n === 3 ? 4000 : 2600);
    return () => clearTimeout(t);
  }, [n, on]);
  const s = SCENES[n]!, no = n === 3;
  const lines = SCENES.slice(1, n + 1).map((x) => x.line!).reverse();
  return (
    <div className="window" aria-hidden="true">
      <aside>
        <b>VEYTH</b>
        <span className="on"><LayoutGrid /> Overview</span><span><Vault /> Treasury</span><span><KeyRound /> Key</span><span><Bot /> Agents</span><span><ShieldCheck /> Monitor</span>
      </aside>
      <main>
        <div className="pane wide"><span>Operations treasury</span><span key={String(no)} className={`badge swap ${no ? 'bad' : 'good'}`}>{no ? 'Payment refused' : 'Agents can spend'}</span></div>
        <div className="pane">
          <span className="muted">Balance</span><p className="big">{(s.balance / 100).toFixed(2)} ETH</p>
          <div className="row"><span>Research agent</span><span>{(s.research / 100).toFixed(2)} of 1 ETH today</span></div>
          <div className="meter"><i style={{ width: `${s.research}%` }} /></div>
          <div className="row" style={{ marginTop: 10 }}><span>Hosting agent</span><span>{(s.hosting / 100).toFixed(2)} of 0.2 ETH today</span></div>
          <div className={`meter ${no ? 'full' : ''}`}><i style={{ width: `${s.hosting * 5}%` }} /></div>
        </div>
        <div className="pane">
          <span className="muted">Latest</span>
          <div className="log">
            {lines.map(([a, b], i) => <div className={`row new ${a.startsWith('Refused') ? 'no' : ''}`} key={lines.length - i}><span>{a}</span><span>{b}</span></div>)}
            <div className="row"><span>Agent paid hosting</span><span>0.08</span></div>
            <div className="row"><span>Allowance created</span><span>#2</span></div>
            <div className="row"><span>Deposit</span><span>2.00</span></div>
          </div>
        </div>
      </main>
    </div>
  );
}

export default function Landing() {
  const site = useSite();
  const [bento, bentoSeen] = useSeen<HTMLDivElement>();
  const [guard, guardSeen] = useSeen<HTMLElement>('0px 0px -30% 0px');
  const [steps, stepsSeen] = useSeen<HTMLOListElement>();
  const [rules, rulesSeen] = useSeen<HTMLTableElement>();
  const [close, closeSeen] = useSeen<HTMLDivElement>();
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <div className="hero on-sky">
        <header className="top">
          <Link className="brand" to="/"><img src="/mark-light.svg" alt="" />VEYTH</Link>
          <nav aria-label="Main"><a href="#controls">Controls</a><a href="#start">How it works</a><a href="#limits">Limits</a><a href="#questions">Questions</a></nav>
          <div className="end"><Social site={site} /><Link className="btn white" to="/app">Open the app</Link></div>
        </header>
        <div className="hero-copy" id="main">
          <h1><Words>A treasury your AI agents can’t overspend</Words></h1>
          <p>Hold ETH behind two owner signatures, one of them post-quantum. Give each agent a budget that the contract enforces.</p>
          <div className="hero-act"><Link className="btn" to="/app/treasury">Create a treasury</Link><a className="btn line" href="#start">See how it works</a></div>
          <div className="ca-slot">{site && <ContractAddress ca={site.ca} />}</div>
        </div>
        <div className="stage">
          <HeroWindow />
          <Meadow className="hills" eager />
          <div className="facts"><span>ML-DSA-44</span><span>EIP-712</span><span>Argon2id backups</span><span>ERC-8004</span><span>MCP</span></div>
          <MotionToggle />
        </div>
      </div>

      <main>
        <section className="section" id="controls">
          <div className="section-head"><h2>Controls for everyone who touches the money</h2><p>The owner decides, agents spend within limits, and a guardian can stop everything.</p></div>
          <div className={`bento ${bentoSeen}`} ref={bento}>
            <article className="tile">
              <div className="keys-art" aria-hidden="true"><i><Wallet size={36} /></i><i><KeyRound size={28} /></i></div>
              <img className="turf" src="/art/hills.webp" alt="" loading="lazy" />
              <div className="tile-copy"><h3>Owner</h3><p>Withdrawals and new limits need your wallet and your post-quantum key.</p></div>
            </article>
            <article className="tile flowtile">
              <div className="flow" aria-hidden="true">
                <div><b><Bot size={18} /> Agent</b><span>Asks to pay 0.08 ETH</span></div><hr />
                <div><b><ShieldCheck size={18} /> Contract</b><span>Checks limit, recipient and end date</span></div><hr />
                <div><b><CircleCheck size={18} /> Recipient</b><span>Paid, on your list</span></div>
              </div>
              <img className="turf" src="/art/hills.webp" alt="" loading="lazy" />
              <div className="tile-copy"><h3>Agents</h3><p>Each agent has its own limits per payment, per period and in total, with up to eight approved recipients.</p></div>
            </article>
            <article className={`tile wide ${guardSeen}`} ref={guard}>
              <img className="reeds" src="/art/reeds.webp" alt="" loading="lazy" />
              <svg className="trend" viewBox="0 0 1200 400" preserveAspectRatio="none" aria-hidden="true"><path d="M400 330C540 322 660 280 800 192L1200 192" fill="none" stroke="#fff" strokeWidth="1.5" vectorEffect="non-scaling-stroke" /></svg>
              <span className="trend-tag" aria-hidden="true"><Snowflake size={14} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 6 }} />Frozen at 0.9 ETH</span>
              <div className="tile-copy"><h3>Guardian</h3><p>A second account that can freeze agent spending at any time. It can’t move funds, and only you can unfreeze.</p></div>
            </article>
          </div>
        </section>

        <section className="section band" id="start">
          <div className="section-head"><h2>From a new key to a working agent</h2><p>Your post-quantum key is made in your browser. It is never sent to a server.</p></div>
          <ol className={`steps ${stepsSeen}`} ref={steps}>
            <li><b>1</b><h3>Make your key</h3><p>Choose a password, download the encrypted backup, then restore it once to prove it works.</p></li>
            <li><b>2</b><h3>Create the treasury</h3><p>Your wallet deploys a contract tied to both keys. Nobody else has access, including us.</p></li>
            <li><b>3</b><h3>Deposit ETH</h3><p>Only the owner can deposit, up to the balance limit of the treasury.</p></li>
            <li><b>4</b><h3>Set an allowance</h3><p>Pick the agent, its limits, its recipients and an end date. Sign twice and it can start.</p></li>
          </ol>
        </section>

        <section className="section" id="limits">
          <div className="section-head"><h2>What the contract refuses</h2><p>These checks run on-chain, so they hold even if the agent or its prompt is compromised.</p></div>
          <table className={`rules ${rulesSeen}`} ref={rules}><thead><tr><th>When an agent tries to</th><th>Contract error</th></tr></thead>
            <tbody>{RULES.map(([a, b], i) => <tr key={b} style={{ '--i': i } as CSSProperties}><td>{a}</td><td><code>{b}</code></td></tr>)}</tbody></table>
        </section>

        <section className="section" id="questions" style={{ paddingTop: 0 }}>
          <div className="faq"><h2>Before you deposit</h2><div>{FAQ.map(([q, a]) => <details key={q}><summary>{q}<Plus size={20} aria-hidden /></summary><p>{a}</p></details>)}</div></div>
        </section>
      </main>

      <div className={`close on-sky ${closeSeen}`} ref={close}>
        <h2><Words>Give your first agent a budget</Words></h2>
        <Link className="btn white" to="/app/treasury">Create a treasury <ArrowRight size={17} /></Link>
        <Meadow className="hills" />
        <footer><span>VEYTH. Experimental and unaudited.</span><Link to="/app/security">Security and licences</Link></footer>
      </div>
    </>
  );
}
