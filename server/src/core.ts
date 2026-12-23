import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** An error whose message is safe to show to the caller. */
export class Refusal extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
export type Row = Record<string, any>;
export const now = () => Math.floor(Date.now() / 1000);
export const token = (prefix: string) => prefix + randomBytes(32).toString('base64url');
export const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function text(v: unknown, name: string, max: number, min = 1): string {
  if (typeof v !== 'string') throw new Refusal(`${name} is missing.`);
  const s = v.trim();
  if (s.length < min) throw new Refusal(`${name} is missing.`);
  if (s.length > max) throw new Refusal(`${name} can have at most ${max} characters.`);
  return s;
}
export function num(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Refusal(`${name} must be between ${min} and ${max}.`);
  return v;
}

export function openStore(dir: string) {
  if (dir !== ':memory:') mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(dir === ':memory:' ? dir : join(dir, 'gateway.db'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS nonce(nonce TEXT PRIMARY KEY, address TEXT NOT NULL, purpose TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS session(hash TEXT PRIMARY KEY, address TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tenant(address TEXT PRIMARY KEY, stopped INTEGER NOT NULL DEFAULT 0, reason TEXT, cash REAL NOT NULL DEFAULT 10000, realized REAL NOT NULL DEFAULT 0, fees REAL NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS credential(id INTEGER PRIMARY KEY, address TEXT NOT NULL, label TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, scopes TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, used INTEGER);
    CREATE TABLE IF NOT EXISTS agent(id INTEGER PRIMARY KEY, address TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, instructions TEXT NOT NULL, model TEXT NOT NULL, max_tokens INTEGER NOT NULL, per_run REAL NOT NULL, budget REAL NOT NULL, spent REAL NOT NULL DEFAULT 0, wallet TEXT, identity TEXT, treasury TEXT, allowance INTEGER, secret TEXT, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS run(id INTEGER PRIMARY KEY, agent INTEGER NOT NULL REFERENCES agent(id) ON DELETE CASCADE, idem TEXT NOT NULL, prompt TEXT NOT NULL, output TEXT, status TEXT NOT NULL, cost REAL NOT NULL, created INTEGER NOT NULL, UNIQUE(agent, idem));
    CREATE TABLE IF NOT EXISTS position(address TEXT NOT NULL, symbol TEXT NOT NULL, qty REAL NOT NULL, avg REAL NOT NULL, PRIMARY KEY(address, symbol));
    CREATE TABLE IF NOT EXISTS paper_order(id INTEGER PRIMARY KEY, address TEXT NOT NULL, symbol TEXT NOT NULL, side TEXT NOT NULL, qty REAL NOT NULL, kind TEXT NOT NULL, limit_price REAL, status TEXT NOT NULL, price REAL, fee REAL, source TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, address TEXT NOT NULL, at INTEGER NOT NULL, level TEXT NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS setting(name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS audit_by ON audit(address, id);
    CREATE TABLE IF NOT EXISTS payment(id INTEGER PRIMARY KEY, address TEXT NOT NULL, agent INTEGER NOT NULL REFERENCES agent(id) ON DELETE CASCADE, idem TEXT NOT NULL, treasury TEXT NOT NULL, allowance INTEGER NOT NULL, recipient TEXT NOT NULL, amount TEXT NOT NULL, symbol TEXT NOT NULL, reason TEXT NOT NULL, source TEXT NOT NULL, status TEXT NOT NULL, detail TEXT NOT NULL, tx TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, UNIQUE(agent, idem));`);
  const cols = new Set((db.prepare('PRAGMA table_info(agent)').all() as Row[]).map((c) => c.name));
  for (const [c, type] of [['payer_hash', 'TEXT'], ['payer_instance', 'TEXT'], ['payer_seen', 'INTEGER NOT NULL DEFAULT 0'], ['may_pay', 'INTEGER NOT NULL DEFAULT 0']] as const)
    if (!cols.has(c)) db.exec(`ALTER TABLE agent ADD COLUMN ${c} ${type}`);
  db.exec("UPDATE run SET status='unknown' WHERE status='running'"); // a crash leaves the reserved cost counted
  const all = (sql: string, ...p: any[]) => db.prepare(sql).all(...p) as Row[];
  const one = (sql: string, ...p: any[]) => db.prepare(sql).get(...p) as Row | undefined;
  const run = (sql: string, ...p: any[]) => db.prepare(sql).run(...p);
  const tx = <T>(f: () => T): T => { db.exec('BEGIN IMMEDIATE'); try { const r = f(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const audit = (address: string, level: 'info' | 'warn', event: string, detail: string) => run('INSERT INTO audit(address,at,level,event,detail) VALUES(?,?,?,?,?)', address, now(), level, event, detail.slice(0, 500));
  return { db, all, one, run, tx, audit, close: () => db.close() };
}
export type Store = ReturnType<typeof openStore>;

/** Encrypts provider API keys at rest. The master key comes from GATEWAY_SECRET or a file outside version control. */
export function vault(dir: string, env?: string) {
  let secret = env;
  if (!secret && dir === ':memory:') secret = randomBytes(32).toString('hex');
  if (!secret) {
    const file = join(dir, 'secret.key');
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
    secret = readFileSync(file, 'utf8').trim();
  }
  const key = createHash('sha256').update(secret).digest();
  return {
    seal(v: string, aad: string) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); c.setAAD(Buffer.from(aad)); return Buffer.concat([iv, c.update(v, 'utf8'), c.final(), c.getAuthTag()]).toString('base64'); },
    open(v: string, aad: string) { const b = Buffer.from(v, 'base64'), d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); d.setAAD(Buffer.from(aad)); d.setAuthTag(b.subarray(-16)); return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString('utf8'); },
  };
}
