// Runs the three browser test parts at the same time.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const codes = await Promise.all(['core', 'payer', 'recovery'].map((p) => new Promise((d) => spawn(process.execPath, [fileURLToPath(new URL('./e2e.mjs', import.meta.url)), p], { stdio: 'inherit' }).on('exit', d))));
process.exit(codes.some(Boolean) ? 1 : 0);
