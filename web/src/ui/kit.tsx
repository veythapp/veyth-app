import { Check, CircleAlert, Copy, Info, TriangleAlert, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { formatUnits, getAddress, parseUnits, type Address } from 'viem';
import { explorer } from '../chain/config.ts';
import { useMotion } from './motion.tsx';

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export function amount(v: bigint, decimals = 18, symbol?: string) {
  const s = formatUnits(v, decimals);
  const [i, f = ''] = s.split('.');
  const lead = i === '0' ? f.search(/[1-9]/) : 0;
  const frac = f.slice(0, Math.max(4, lead + 3)).replace(/0+$/, '');
  const out = `${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac ? `.${frac}` : ''}`;
  return symbol ? `${out} ${symbol}` : out;
}
export const when = (t: number | bigint) => new Date(Number(t) * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export function span(s: bigint | number) {
  const n = Number(s);
  for (const [unit, size] of [['day', 86400], ['hour', 3600], ['minute', 60]] as const)
    if (n >= size && n % size === 0) return n === size ? unit : `${n / size} ${unit}s`;
  return `${n} seconds`;
}

export function parseAmount(v: string, decimals: number): bigint | null {
  if (!/^\d+(\.\d+)?$/.test(v.trim())) return null;
  if ((v.trim().split('.')[1] ?? '').length > decimals) return null;
  const n = parseUnits(v.trim(), decimals);
  return n > 0n ? n : null;
}
export function parseAddress(v: string): Address | null {
  try { return getAddress(v.trim()); } catch { return null; }
}

export function Addr({ value, full }: { value: string; full?: boolean }) {
  const [ok, setOk] = useState(false);
  const url = explorer('address', value);
  return (
    <span className="addr">
      {url ? <a className="mono" href={url} target="_blank" rel="noreferrer">{full ? value : short(value)}</a> : <span className="mono" title={value}>{full ? value : short(value)}</span>}
      <button type="button" aria-label={ok ? 'Copied' : `Copy ${short(value)}`} onClick={() => navigator.clipboard.writeText(value).then(() => { setOk(true); setTimeout(() => setOk(false), 1500); })}>
        {ok ? <Check /> : <Copy />}
      </button>
    </span>
  );
}

export function Note({ tone, children }: { tone?: 'warn' | 'bad' | 'good'; children: ReactNode }) {
  const Icon = tone === 'bad' ? CircleAlert : tone === 'warn' ? TriangleAlert : tone === 'good' ? Check : Info;
  return <div className={`note ${tone ?? ''}`} role={tone === 'bad' ? 'alert' : undefined}><Icon aria-hidden /><div>{children}</div></div>;
}

export function Field({ label, hint, error, unit, children, ...input }: { label: string; hint?: ReactNode; error?: string | null; unit?: string; children?: (id: string) => ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, 'children'>) {
  const id = useId();
  const field = children ? children(id) : <input id={id} aria-invalid={!!error} aria-describedby={error || hint ? `${id}-h` : undefined} autoComplete="off" {...input} />;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {unit ? <div className="unit">{field}<em>{unit}</em></div> : field}
      {(error || hint) && <small id={`${id}-h`} className={error ? 'err' : ''}>{error || hint}</small>}
    </div>
  );
}

export function Dialog({ title, onClose, children, locked }: { title: string; onClose(): void; children: ReactNode; locked?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => { const d = ref.current!; d.showModal(); return () => d.close(); }, []);
  // Outside the page's own markup, and its submits stay inside: a dialog may open from within another form.
  return createPortal(
    <dialog ref={ref} aria-labelledby={id} onSubmit={(e) => e.stopPropagation()} onCancel={(e) => { e.preventDefault(); if (!locked) onClose(); }}>
      <div className="dlg">
        <header><h2 id={id}>{title}</h2>{!locked && <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><X size={20} /></button>}</header>
        {children}
      </div>
    </dialog>, document.body,
  );
}

export function Tabs<T extends string>({ items, value, onChange, label }: { items: readonly (readonly [T, string])[]; value: NoInfer<T>; onChange: (v: NoInfer<T>) => void; label: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={(e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!d) return;
      const i = (items.findIndex(([k]) => k === value) + d + items.length) % items.length;
      onChange(items[i]![0]);
      (e.currentTarget.children[i] as HTMLElement).focus();
    }}>
      {items.map(([k, l]) => <button key={k} role="tab" type="button" aria-selected={k === value} tabIndex={k === value ? 0 : -1} onClick={() => onChange(k)}>{l}</button>)}
    </div>
  );
}

export function Meter({ label, used, cap, decimals, symbol }: { label: string; used: bigint; cap: bigint; decimals: number; symbol: string }) {
  const pct = cap > 0n ? Math.min(100, Number((used * 1000n) / cap) / 10) : 0;
  return (
    <div>
      <p><span>{label}</span><span className="muted">{amount(used, decimals)} of {amount(cap, decimals, symbol)}</span></p>
      <div className={`meter ${pct >= 80 ? 'hot' : ''}`} role="meter" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

export const Empty = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => (
  <div className="card empty"><h2>{title}</h2><p>{children}</p>{action}</div>
);

/** An amount that rolls to its new value. */
export function Rolling({ value, decimals = 18, symbol }: { value: bigint; decimals?: number; symbol?: string }) {
  const on = useMotion();
  const [shown, setShown] = useState(on && !document.hidden ? 0n : value);
  const now = useRef(shown);
  useEffect(() => {
    const from = now.current;
    const set = (v: bigint) => { now.current = v; setShown(v); };
    if (from === value) return;
    if (!on || document.hidden) { set(value); return; }
    // Steps are rounded to a hundredth so the digits do not flicker in length.
    const unit = 10n ** BigInt(Math.max(0, decimals - 2));
    const start = performance.now();
    let raf = requestAnimationFrame(function tick(t) {
      const k = Math.min(1, Math.max(0, t - start) / 750);
      const eased = 1 - (1 - k) ** 4;
      if (k === 1) { set(value); return; }
      set(((from + ((value - from) * BigInt(Math.round(eased * 1000))) / 1000n) / unit) * unit);
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [value, on, decimals]);
  return <>{amount(shown, decimals, symbol)}</>;
}
