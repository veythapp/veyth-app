import { argon2idAsync } from '@noble/hashes/argon2.js';
import { fail, CryptoError } from './errors.js';
import { fromHex, randomBytes, toHex, wipe, type Hex } from './bytes.js';
import { keyPairFromSeed, publicKeyFingerprint, type PqKeyPair } from './keys.js';
import { ALGORITHM, SEED_BYTES } from './params.js';

/** Normative spec: docs/KEY_BACKUP_FORMAT.md */
export const BACKUP_FORMAT = 'veyth-pq-key-backup';
export const BACKUP_VERSION = 1;
export const KEY_FORMAT = 'fips204-keygen-seed';

export interface KdfParams { memoryKiB: number; iterations: number; parallelism: number }
/** Default: Argon2id m=64 MiB, t=3, p=1 (above OWASP's m=19 MiB/t=2 floor). */
export const DEFAULT_KDF: KdfParams = { memoryKiB: 65536, iterations: 3, parallelism: 1 };
/** Bounds applied to untrusted backups BEFORE running the KDF: floor = OWASP minimum, ceiling = DoS limit. */
export const KDF_LIMITS = { minMemoryKiB: 19456, maxMemoryKiB: 262144, minIterations: 2, maxIterations: 10 } as const;
export const MIN_PASSWORD_LENGTH = 12;
const MAX_BACKUP_JSON_BYTES = 4096;

export interface KeyBackupV1 {
  format: typeof BACKUP_FORMAT;
  version: 1;
  algorithm: typeof ALGORITHM;
  keyFormat: typeof KEY_FORMAT;
  publicKeyFingerprint: Hex;
  kdf: { name: 'argon2id'; memoryKiB: number; iterations: number; parallelism: number; salt: Hex };
  cipher: { name: 'AES-256-GCM'; iv: Hex };
  ciphertext: Hex;
}

function checkKdf(k: KdfParams): void {
  const int = (v: unknown) => Number.isSafeInteger(v);
  if (!int(k.memoryKiB) || !int(k.iterations) || !int(k.parallelism)) fail('BACKUP_MALFORMED', 'kdf parameters must be integers');
  if (k.parallelism !== 1) fail('UNSAFE_KDF_PARAMS', 'parallelism must be 1');
  if (k.memoryKiB < KDF_LIMITS.minMemoryKiB || k.iterations < KDF_LIMITS.minIterations)
    fail('UNSAFE_KDF_PARAMS', 'kdf parameters below the security floor');
  if (k.memoryKiB > KDF_LIMITS.maxMemoryKiB || k.iterations > KDF_LIMITS.maxIterations)
    fail('UNSAFE_KDF_PARAMS', 'kdf parameters above the resource limit');
}

/** Associated data: every header field, in a fixed order, so any metadata edit breaks GCM authentication. */
function aad(b: Omit<KeyBackupV1, 'ciphertext'>): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    JSON.stringify([b.format, b.version, b.algorithm, b.keyFormat, b.publicKeyFingerprint.toLowerCase(), b.kdf.name,
      b.kdf.memoryKiB, b.kdf.iterations, b.kdf.parallelism, b.kdf.salt.toLowerCase(), b.cipher.name, b.cipher.iv.toLowerCase()]),
  );
}

async function deriveKey(password: string, salt: Uint8Array, k: KdfParams, usage: KeyUsage): Promise<CryptoKey> {
  const pw = new TextEncoder().encode(password.normalize('NFC'));
  const raw = await argon2idAsync(pw, salt, { m: k.memoryKiB, t: k.iterations, p: k.parallelism, dkLen: 32, asyncTick: 50 });
  try {
    return await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, [usage]);
  } finally {
    wipe(raw, pw);
  }
}

export async function createKeyBackup(keyPair: PqKeyPair, password: string, kdf: KdfParams = DEFAULT_KDF): Promise<KeyBackupV1> {
  if (typeof password !== 'string' || [...password.normalize('NFC')].length < MIN_PASSWORD_LENGTH)
    fail('BACKUP_MALFORMED', `password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  checkKdf(kdf);
  keyPairFromSeed(keyPair.seed); // refuse to back up a seed that does not produce a valid key
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const header: Omit<KeyBackupV1, 'ciphertext'> = {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, algorithm: ALGORITHM, keyFormat: KEY_FORMAT,
    publicKeyFingerprint: publicKeyFingerprint(keyPair.publicKey),
    kdf: { name: 'argon2id', ...kdf, salt: toHex(salt) },
    cipher: { name: 'AES-256-GCM', iv: toHex(iv) },
  };
  const key = await deriveKey(password, salt, kdf, 'encrypt');
  const pt = new Uint8Array(keyPair.seed);
  let ct: Uint8Array;
  try {
    ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(header) }, key, pt));
  } finally {
    wipe(pt);
  }
  return { ...header, ciphertext: toHex(ct) };
}

/** Strict structural validation of an untrusted backup (JSON string or object). Runs no KDF. */
export function parseKeyBackup(input: string | unknown): KeyBackupV1 {
  let o: any = input;
  if (typeof input === 'string') {
    if (input.length > MAX_BACKUP_JSON_BYTES) fail('BACKUP_MALFORMED', 'backup too large');
    try { o = JSON.parse(input); } catch { fail('BACKUP_MALFORMED', 'not valid JSON'); }
  }
  const keys = (x: any, want: string[]) =>
    x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).sort().join() === [...want].sort().join();
  if (!keys(o, ['format', 'version', 'algorithm', 'keyFormat', 'publicKeyFingerprint', 'kdf', 'cipher', 'ciphertext']))
    fail('BACKUP_MALFORMED', 'unexpected top-level fields');
  if (o.format !== BACKUP_FORMAT) fail('BACKUP_MALFORMED', 'not a VEYTH key backup');
  if (o.version !== BACKUP_VERSION) fail('UNSUPPORTED_VERSION', `unsupported backup version ${String(o.version)}`);
  if (o.algorithm !== ALGORITHM) fail('UNSUPPORTED_ALGORITHM', `unsupported algorithm ${String(o.algorithm)}`);
  if (o.keyFormat !== KEY_FORMAT) fail('UNSUPPORTED_ALGORITHM', `unsupported key format ${String(o.keyFormat)}`);
  if (!keys(o.kdf, ['name', 'memoryKiB', 'iterations', 'parallelism', 'salt']) || o.kdf.name !== 'argon2id')
    fail('UNSUPPORTED_ALGORITHM', 'unsupported kdf');
  if (!keys(o.cipher, ['name', 'iv']) || o.cipher.name !== 'AES-256-GCM') fail('UNSUPPORTED_ALGORITHM', 'unsupported cipher');
  checkKdf(o.kdf);
  fromHex(o.publicKeyFingerprint, 32);
  fromHex(o.kdf.salt, 16);
  fromHex(o.cipher.iv, 12);
  fromHex(o.ciphertext, SEED_BYTES + 16);
  return o as KeyBackupV1;
}

/**
 * Decrypts a backup and re-derives the key pair from the recovered seed. Wrong password, any
 * tampering with header or ciphertext → BACKUP_DECRYPTION_FAILED; a decrypted seed whose public
 * key does not match the recorded fingerprint → KEY_MISMATCH.
 */
export async function restoreKeyBackup(input: string | unknown, password: string): Promise<PqKeyPair> {
  const b = parseKeyBackup(input);
  const { ciphertext, ...header } = b;
  const key = await deriveKey(password, fromHex(b.kdf.salt), b.kdf, 'decrypt');
  let seed: Uint8Array;
  try {
    seed = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromHex(b.cipher.iv), additionalData: aad(header) }, key, fromHex(ciphertext)));
  } catch {
    return fail('BACKUP_DECRYPTION_FAILED', 'wrong password or corrupted/modified backup');
  }
  try {
    const kp = keyPairFromSeed(seed);
    if (publicKeyFingerprint(kp.publicKey) !== b.publicKeyFingerprint.toLowerCase()) fail('KEY_MISMATCH', 'restored key does not match backup fingerprint');
    return kp;
  } catch (e) {
    throw e instanceof CryptoError ? e : new CryptoError('BACKUP_MALFORMED', 'restored seed invalid');
  } finally {
    wipe(seed);
  }
}
