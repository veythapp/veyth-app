import { describe, expect, it } from 'vitest';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import {
  assertKeyBinding, generateKeyPair, isDegeneratePublicKey, keyPairFromSeed, publicKeyFingerprint, signMessage,
  validatePublicKey, verifySignature, CryptoError, PUBLIC_KEY_BYTES, SIGNATURE_BYTES,
} from '../src/crypto/index.js';

const code = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as CryptoError).code; } return 'NO_ERROR'; };
const seedA = new Uint8Array(32).fill(7);
const kp = keyPairFromSeed(seedA);
const msg = new TextEncoder().encode('qyron test message');

describe('key management', () => {
  it('generates distinct, well-formed keys from CSPRNG', () => {
    const a = generateKeyPair(), b = generateKeyPair();
    expect(a.algorithm).toBe('ML-DSA-44');
    expect(a.publicKey.length).toBe(PUBLIC_KEY_BYTES);
    expect(a.seed).not.toEqual(b.seed);
    expect(a.publicKey).not.toEqual(b.publicKey);
  });
  it('KeyGen is deterministic in the seed (serialization round trip via seed)', () => {
    expect(keyPairFromSeed(Uint8Array.from(kp.seed)).publicKey).toEqual(kp.publicKey);
  });
  it('public/private consistency: a signature by the seed verifies under the public key', () => {
    expect(verifySignature(kp.publicKey, msg, signMessage(kp.seed, msg))).toBe(true);
  });
  it('seed binding: rejects a public key that is not KeyGen(seed)', () => {
    expect(() => assertKeyBinding(seedA, kp.publicKey)).not.toThrow();
    expect(code(() => assertKeyBinding(new Uint8Array(32).fill(8), kp.publicKey))).toBe('KEY_MISMATCH');
  });
  it('rejects wrong-length seeds and keys', () => {
    expect(code(() => keyPairFromSeed(new Uint8Array(31)))).toBe('INVALID_LENGTH');
    expect(code(() => validatePublicKey(kp.publicKey.subarray(1)))).toBe('INVALID_LENGTH');
    expect(code(() => validatePublicKey(new Uint8Array([...kp.publicKey, 0])))).toBe('INVALID_LENGTH');
  });
  it('rejects a different parameter set (ML-DSA-65 key)', () => {
    const pk65 = ml_dsa65.keygen(seedA).publicKey;
    expect(code(() => validatePublicKey(pk65))).toBe('INVALID_LENGTH');
  });
  it('rejects degenerate key-free-forgeable keys (t1 = 0 and t1 = 1023)', () => {
    const zero = Uint8Array.from(kp.publicKey); zero.fill(0x00, 32);
    const ones = Uint8Array.from(kp.publicKey); ones.fill(0xff, 32);
    expect(isDegeneratePublicKey(zero)).toBe(true);
    expect(isDegeneratePublicKey(ones)).toBe(true);
    expect(code(() => validatePublicKey(ones))).toBe('DEGENERATE_PUBLIC_KEY');
    expect(isDegeneratePublicKey(kp.publicKey)).toBe(false);
  });
  it('fingerprint is keccak256(pk), 32 bytes, stable', () => {
    expect(publicKeyFingerprint(kp.publicKey)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(publicKeyFingerprint(kp.publicKey)).toBe(publicKeyFingerprint(keyPairFromSeed(seedA).publicKey));
  });
});

describe('signatures', () => {
  const sig = signMessage(kp.seed, msg);
  it('signature has FIPS 204 size', () => expect(sig.length).toBe(SIGNATURE_BYTES));
  it('hedged signing yields different valid signatures', () => {
    const s2 = signMessage(kp.seed, msg);
    expect(s2).not.toEqual(sig);
    expect(verifySignature(kp.publicKey, msg, s2)).toBe(true);
  });
  it('deterministic mode is reproducible', () => {
    expect(signMessage(kp.seed, msg, { deterministic: true })).toEqual(signMessage(kp.seed, msg, { deterministic: true }));
  });
  it('rejects modified message', () => {
    const m = Uint8Array.from(msg); m[0]! ^= 1;
    expect(verifySignature(kp.publicKey, m, sig)).toBe(false);
  });
  it('rejects incorrect public key', () => {
    expect(verifySignature(generateKeyPair().publicKey, msg, sig)).toBe(false);
  });
  it.each([0, 31, 32, 1000, 2335, 2336, 2419])('rejects signature with byte %i flipped', (i) => {
    const s = Uint8Array.from(sig); s[i]! ^= 0x01;
    expect(verifySignature(kp.publicKey, msg, s)).toBe(false);
  });
  it('rejects malformed hint encoding (non-zero padding)', () => {
    const s = Uint8Array.from(sig); s[2336 + 79] = 0xff; // last hint index slot; count bytes follow at 2416..2419
    expect(verifySignature(kp.publicKey, msg, s)).toBe(false);
  });
  it('rejects truncated and oversized signatures', () => {
    expect(code(() => verifySignature(kp.publicKey, msg, sig.subarray(0, 2419)))).toBe('INVALID_LENGTH');
    expect(code(() => verifySignature(kp.publicKey, msg, new Uint8Array([...sig, 0])))).toBe('INVALID_LENGTH');
    expect(code(() => verifySignature(kp.publicKey, msg, new Uint8Array(0)))).toBe('INVALID_LENGTH');
  });
  it('rejects all-zero signature and malformed public key', () => {
    expect(verifySignature(kp.publicKey, msg, new Uint8Array(SIGNATURE_BYTES))).toBe(false);
    expect(code(() => verifySignature(new Uint8Array(100), msg, sig))).toBe('INVALID_LENGTH');
  });
});
