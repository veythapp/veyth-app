import { describe, expect, it } from 'vitest';
import { shake256 } from '@noble/hashes/sha3.js';
import { keyPairFromSeed, ntt, prepareVerifierKeyBlob, Q, VERIFIER_KEY_BLOB_BYTES, CryptoError } from '../src/crypto/index.js';

// Negacyclic schoolbook product in Z_q[X]/(X^256+1): independent oracle for the NTT port.
const negacyclic = (a: number[], b: number[]) => {
  const r = new Array<bigint>(256).fill(0n);
  for (let i = 0; i < 256; i++) for (let j = 0; j < 256; j++) {
    const p = BigInt(a[i]!) * BigInt(b[j]!);
    if (i + j < 256) r[i + j]! += p; else r[i + j - 256]! -= p;
  }
  return r.map((x) => Number(((x % BigInt(Q)) + BigInt(Q)) % BigInt(Q)));
};
const rnd = (s: number) => Array.from({ length: 256 }, (_, i) => (i * 7919 + s * 104729) % Q);

describe('verifier key blob (port of prepare.py)', () => {
  const kp = keyPairFromSeed(new Uint8Array(32).fill(1));
  const blob = prepareVerifierKeyBlob(kp.publicKey);
  it('has the exact size, 0x00 EIP-3541 prefix and tr = SHAKE256(pk, 64)', () => {
    expect(blob.length).toBe(VERIFIER_KEY_BLOB_BYTES);
    expect(blob[0]).toBe(0);
    expect(blob.subarray(1, 65)).toEqual(shake256(kp.publicKey, { dkLen: 64 }));
  });
  it('NTT is a ring homomorphism (NTT(a*b) = NTT(a) o NTT(b))', () => {
    const a = rnd(1), b = rnd(2);
    const lhs = ntt(negacyclic(a, b));
    const ra = ntt(a), rb = ntt(b);
    expect(lhs).toEqual(ra.map((x, i) => Number((BigInt(x) * BigInt(rb[i]!)) % BigInt(Q))));
  });
  it('all packed coefficients are canonical (< q)', () => {
    const dv = new DataView(blob.buffer, blob.byteOffset + 65);
    for (let off = 0; off < VERIFIER_KEY_BLOB_BYTES - 65; off += 4) expect(dv.getUint32(off)).toBeLessThan(Q);
  });
  it('is deterministic and key-specific', () => {
    expect(prepareVerifierKeyBlob(kp.publicKey)).toEqual(blob);
    expect(prepareVerifierKeyBlob(keyPairFromSeed(new Uint8Array(32).fill(2)).publicKey)).not.toEqual(blob);
  });
  it('refuses degenerate and wrong-length keys', () => {
    const bad = Uint8Array.from(kp.publicKey); bad.fill(0, 32);
    expect(() => prepareVerifierKeyBlob(bad)).toThrow(CryptoError);
    expect(() => prepareVerifierKeyBlob(kp.publicKey.subarray(0, 1311))).toThrow(CryptoError);
  });
});
