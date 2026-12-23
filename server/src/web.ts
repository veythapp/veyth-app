import { readdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, relative } from 'node:path';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };

/** The built website, read once at start. Only files found then can be served, so a request can never reach another path. */
export function webFiles(dir: string, rpc: string[]) {
  let names: string[];
  try { names = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)); } catch { names = []; }
  const files = new Map(names.map((f) => [`/${relative(dir, f).replaceAll('\\', '/')}`, readFileSync(f)]));
  const index = files.get('/index.html');
  if (!index) throw new Error('The website is not built. Run: npm run online');
  const headers = {
    'content-security-policy': `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ${rpc.map((u) => new URL(u).origin).join(' ')}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'strict-transport-security': 'max-age=31536000',
  };
  return (req: IncomingMessage, res: ServerResponse, path: string) => {
    const hit = files.get(path), page = !hit && !extname(path), body = hit ?? (page ? index : undefined);
    res.writeHead(body ? 200 : 404, { ...headers, 'content-type': TYPES[page ? '.html' : extname(path)] ?? 'application/octet-stream', 'cache-control': hit && path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
}
