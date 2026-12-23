import { describe, expect, it } from 'vitest';
import { createKeyBackup, keyPairFromSeed, parseKeyBackup, restoreKeyBackup, KDF_LIMITS, type KeyBackupV1, CryptoError } from '../src/crypto/index.js';

const kp = keyPairFromSeed(new Uint8Array(32).fill(42));
const PW = 'correct horse battery staple';
const FAST = { memoryKiB: KDF_LIMITS.minMemoryKiB, iterations: KDF_LIMITS.minIterations, parallelism: 1 };
const errCode = async (p: Promise<unknown>) => p.then(() => 'NO_ERROR', (e) => (e as CryptoError).code);
const flipHex = (h: string, i = 10) => h.slice(0, i) + (h[i] === '0' ? '1' : '0') + h.slice(i + 1);

describe('encrypted key backup', async () => {
  const b = await createKeyBackup(kp, PW, FAST);
  const json = JSON.stringify(b);

  it('round trip with default (m=64MiB,t=3) parameters restores the same key', async () => {
    const d = await createKeyBackup(kp, PW);
    expect(d.kdf).toMatchObject({ name: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1 });
    const r = await restoreKeyBackup(JSON.stringify(d), PW);
    expect(r.seed).toEqual(kp.seed);
    expect(r.publicKey).toEqual(kp.publicKey);
  });
  it('uses fresh salt and IV per backup; never contains the plaintext seed', async () => {
    const c = await createKeyBackup(kp, PW, FAST);
    expect(c.kdf.salt).not.toBe(b.kdf.salt);
    expect(c.cipher.iv).not.toBe(b.cipher.iv);
    expect(json.toLowerCase()).not.toContain('2a2a2a2a2a2a2a2a');
  });
  it('rejects incorrect password', async () => expect(await errCode(restoreKeyBackup(json, PW + '!'))).toBe('BACKUP_DECRYPTION_FAILED'));
  it('rejects corrupted ciphertext', async () =>
    expect(await errCode(restoreKeyBackup({ ...b, ciphertext: flipHex(b.ciphertext) }, PW))).toBe('BACKUP_DECRYPTION_FAILED'));
  it('rejects modified GCM tag', async () =>
    expect(await errCode(restoreKeyBackup({ ...b, ciphertext: flipHex(b.ciphertext, b.ciphertext.length - 1) }, PW))).toBe('BACKUP_DECRYPTION_FAILED'));
  it.each([
    ['fingerprint', (x: KeyBackupV1) => ({ ...x, publicKeyFingerprint: flipHex(x.publicKeyFingerprint) })],
    ['iv', (x: KeyBackupV1) => ({ ...x, cipher: { ...x.cipher, iv: flipHex(x.cipher.iv) } })],
    ['salt', (x: KeyBackupV1) => ({ ...x, kdf: { ...x.kdf, salt: flipHex(x.kdf.salt) } })],
    ['kdf iterations', (x: KeyBackupV1) => ({ ...x, kdf: { ...x.kdf, iterations: x.kdf.iterations + 1 } })],
  ])('rejects modified metadata: %s', async (_n, mod) => expect(await errCode(restoreKeyBackup(mod(b) as KeyBackupV1, PW))).toBe('BACKUP_DECRYPTION_FAILED'));
  it.each([
    ['not JSON', '{oops', 'BACKUP_MALFORMED'],
    ['wrong format', { ...b, format: 'other' }, 'BACKUP_MALFORMED'],
    ['extra field', { ...b, note: 'x' }, 'BACKUP_MALFORMED'],
    ['missing field', (({ cipher, ...r }) => r)(b), 'BACKUP_MALFORMED'],
    ['truncated ciphertext', { ...b, ciphertext: b.ciphertext.slice(0, -2) }, 'INVALID_LENGTH'],
    ['non-hex salt', { ...b, kdf: { ...b.kdf, salt: '0xzz' } }, 'INVALID_ENCODING'],
    ['unsupported version', { ...b, version: 2 }, 'UNSUPPORTED_VERSION'],
    ['unsupported algorithm', { ...b, algorithm: 'ML-DSA-65' }, 'UNSUPPORTED_ALGORITHM'],
    ['unsupported kdf', { ...b, kdf: { ...b.kdf, name: 'pbkdf2' } }, 'UNSUPPORTED_ALGORITHM'],
    ['weak kdf memory', { ...b, kdf: { ...b.kdf, memoryKiB: 1024 } }, 'UNSAFE_KDF_PARAMS'],
    ['weak kdf iterations', { ...b, kdf: { ...b.kdf, iterations: 1 } }, 'UNSAFE_KDF_PARAMS'],
    ['DoS kdf memory (4 GiB)', { ...b, kdf: { ...b.kdf, memoryKiB: 4 * 1024 * 1024 } }, 'UNSAFE_KDF_PARAMS'],
    ['DoS kdf iterations', { ...b, kdf: { ...b.kdf, iterations: 1000 } }, 'UNSAFE_KDF_PARAMS'],
    ['parallelism != 1', { ...b, kdf: { ...b.kdf, parallelism: 4 } }, 'UNSAFE_KDF_PARAMS'],
    ['oversized input', ' '.repeat(5000), 'BACKUP_MALFORMED'],
  ])('rejects invalid backup format: %s', async (_n, input, code) => expect(await errCode(restoreKeyBackup(input, PW))).toBe(code));
  it('parse runs no KDF and returns the validated object', () => expect(parseKeyBackup(json).publicKeyFingerprint).toBe(b.publicKeyFingerprint));
  it('rejects short passwords and unsafe parameters at creation', async () => {
    expect(await errCode(createKeyBackup(kp, 'short'))).toBe('BACKUP_MALFORMED');
    expect(await errCode(createKeyBackup(kp, PW, { memoryKiB: 1024, iterations: 1, parallelism: 1 }))).toBe('UNSAFE_KDF_PARAMS');
  });
});
