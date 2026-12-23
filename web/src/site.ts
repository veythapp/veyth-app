import { useEffect, useState } from 'react';

// Kept apart from chain/config.ts, so the landing page does not load the wallet libraries.
export const gatewayUrl: string = import.meta.env.VITE_GATEWAY_URL ?? (import.meta.env.DEV ? 'http://127.0.0.1:8787' : location.origin);
export interface Site { ca: string; x: string; github: string }

export async function sitePost<T>(path: string, body: unknown = {}, token = ''): Promise<T> {
  const r = await fetch(gatewayUrl + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })
    .catch(() => { throw new Error('The gateway is not reachable. Check that it is running.'); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error ?? 'The gateway could not finish this request.'), { status: r.status });
  return j as T;
}

const EVERY = 5_000;

/** The public details, or undefined while they are unknown. An open page picks up what the admin saves, without a reload. */
export function useSite() {
  const [site, setSite] = useState<Site>();
  useEffect(() => {
    let on = true, busy = false;
    const read = () => {
      if (busy || document.hidden) return; // a tab in the background asks nothing, and catches up when it is shown
      busy = true;
      sitePost<Site>('/site').then((s) => { if (on) setSite((o) => (o && o.ca === s.ca && o.x === s.x && o.github === s.github ? o : s)); }, () => {}).finally(() => { busy = false; });
    };
    read();
    const t = setInterval(read, EVERY);
    document.addEventListener('visibilitychange', read);
    return () => { on = false; clearInterval(t); document.removeEventListener('visibilitychange', read); };
  }, []);
  return site;
}
