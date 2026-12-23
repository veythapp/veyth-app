import { createHash, timingSafeEqual } from 'node:crypto';
import { getAddress, isAddress } from 'viem';
import { now, Refusal, sha, token, type Row, type Store } from './core.ts';

const HOUR = 3600, TRIES = 5, LOCK = 900;
const digest = (v: string) => createHash('sha256').update(v).digest();

/** Public details of the website (contract address and links), and the admin who may change them. It has no power over treasuries. */
export function site(s: Store, password?: string) {
  const sessions = new Map<string, number>(), misses = new Map<string, { n: number; until: number }>();
  const get = () => {
    const v = Object.fromEntries(s.all("SELECT name,value FROM setting WHERE name IN ('ca','x','github')").map((r) => [r.name, r.value]));
    return { ca: v.ca ?? '', x: v.x ?? '', github: v.github ?? '' };
  };
  const field = (v: unknown, name: string) => { if (typeof v !== 'string' || v.length > 200) throw new Refusal(`${name} is not valid.`); return v.trim(); };
  const parse = {
    ca(v: unknown) {
      const t = field(v, 'Contract address');
      if (!t) return '';
      if (/^0x/i.test(t)) { if (!isAddress(t)) throw new Refusal('This contract address has a typing mistake. Copy it again.'); return getAddress(t); }
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t)) throw new Refusal('Enter a contract address, such as 0x followed by 40 characters.');
      return t;
    },
    // Links are rebuilt from the name, so nothing but these two sites can ever be linked.
    x(v: unknown) {
      const t = field(v, 'X link');
      if (!t) return '';
      const m = /^(?:(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/)?@?(\w{1,15})\/?(?:\?.*)?$/i.exec(t);
      if (!m) throw new Refusal('Enter an X account, such as https://x.com/name.');
      return `https://x.com/${m[1]}`;
    },
    github(v: unknown) {
      const t = field(v, 'GitHub link');
      if (!t) return '';
      const m = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/)?@?([a-z\d](?:[a-z\d-]{0,38}))(\/[\w.-]{1,100})?\/?$/i.exec(t);
      if (!m) throw new Refusal('Enter a GitHub account or repository, such as https://github.com/name.');
      return `https://github.com/${m[1]}${m[2] ?? ''}`;
    },
  };
  const admin = (auth: string) => { if (!((sessions.get(sha(auth)) ?? 0) > now())) throw new Refusal('Your session ended. Sign in again.', 401); };

  const routes: Record<string, (b: Row, auth: string, ip: string) => unknown> = {
    '/site': get,
    '/admin/login': (b, _auth, ip) => {
      if (!password) throw new Refusal('Set ADMIN_PASSWORD on the gateway first.', 503);
      if (misses.size > 10_000) for (const [k, v] of misses) if (v.until <= now()) misses.delete(k);
      const m = misses.get(ip);
      if (m && m.until <= now()) misses.delete(ip);
      else if (m && m.n >= TRIES) throw new Refusal('Too many wrong passwords. Try again in 15 minutes.', 429);
      if (!timingSafeEqual(digest(String(b.password ?? '')), digest(password))) {
        misses.set(ip, { n: (misses.get(ip)?.n ?? 0) + 1, until: now() + LOCK });
        throw new Refusal('Wrong password.', 403);
      }
      misses.delete(ip);
      for (const [k, e] of sessions) if (e <= now()) sessions.delete(k);
      const t = token('adm_');
      sessions.set(sha(t), now() + HOUR);
      return { token: t };
    },
    '/admin/save': (b, auth) => {
      admin(auth);
      const next = { ca: parse.ca(b.ca), x: parse.x(b.x), github: parse.github(b.github) }; // all valid, or nothing changes
      s.tx(() => { for (const [k, v] of Object.entries(next)) s.run('INSERT INTO setting VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value', k, v); });
      return next;
    },
    '/admin/logout': (_b, auth) => { sessions.delete(sha(auth)); return { ok: true }; },
  };
  return routes;
}
