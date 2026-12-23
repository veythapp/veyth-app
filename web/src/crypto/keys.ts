import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { fail } from './errors.js';
import { randomBytes, requireBytes, toHex, type Hex } from './bytes.js';
import { ALGORITHM, D, GAMMA2, K, N, PUBLIC_KEY_BYTES, Q, SEED_BYTES, type Algorithm } from './params.js';

/**
 * A post-quantum key pair. The private key is the 32-byte FIPS 204 KeyGen seed xi.
 * Storing xi (not the 2560-byte expanded sk) lets every holder re-run KeyGen and prove the
 * public key is honestly generated, which is the only complete defence against
 * key-free-forgeable (degenerate) keys — see docs/THREAT_MODEL.md T-PQ-DEGEN.
 */
export interface PqKeyPair {
  readonly algorithm: Algorithm;
  readonly seed: Uint8Array;
  readonly publicKey: Uint8Array;
}

export function generateKeyPair(): PqKeyPair {
  return keyPairFromSeed(randomBytes(SEED_BYTES));
}

export function keyPairFromSeed(seed: Uint8Array): PqKeyPair {
  requireBytes(seed, SEED_BYTES, 'seed');
  const { publicKey, secretKey } = ml_dsa44.keygen(seed);
  secretKey.fill(0);
  validatePublicKey(publicKey);
  return { algorithm: ALGORITHM, seed: Uint8Array.from(seed), publicKey };
}

/** Re-runs KeyGen(seed) and requires the result to equal publicKey byte for byte. */
export function assertKeyBinding(seed: Uint8Array, publicKey: Uint8Array): void {
  const derived = keyPairFromSeed(seed);
  if (!equalBytes(derived.publicKey, publicKey)) fail('KEY_MISMATCH', 'public key is not KeyGen(seed)');
}

/** pkDecode t1 coefficients (FIPS 204 Alg. 23), each in [0, 2^10). */
export function decodeT1(publicKey: Uint8Array): number[][] {
  const t1: number[][] = [];
  for (let i = 0; i < K; i++) {
    const row = new Array<number>(N);
    const off = 32 + 320 * i;
    for (let j = 0; j < N; j++) {
      const bit = 10 * j;
      const b = off + (bit >> 3);
      row[j] = ((publicKey[b]! | (publicKey[b + 1]! << 8)) >> (bit & 7)) & 0x3ff;
    }
    t1.push(row);
  }
  return t1;
}

/**
 * Degeneracy floor (vendored verifier docs/SAFETY.md §3.1 (2)(i)): refuse keys where fewer than
 * half of the t1 coefficients have a centred lift larger than gamma2. Honest keys pass with
 * overwhelming probability (~97.7% of coefficients qualify). A floor, not a proof of safety —
 * the seed binding is the complete check.
 */
export function isDegeneratePublicKey(publicKey: Uint8Array): boolean {
  let big = 0;
  for (const row of decodeT1(publicKey))
    for (const v of row) {
      let t = (v * 2 ** D) % Q;
      if (t > (Q - 1) / 2) t -= Q;
      if (Math.abs(t) > GAMMA2) big++;
    }
  return big < (K * N) / 2;
}

export function validatePublicKey(publicKey: Uint8Array): void {
  requireBytes(publicKey, PUBLIC_KEY_BYTES, 'ML-DSA-44 public key');
  if (isDegeneratePublicKey(publicKey)) fail('DEGENERATE_PUBLIC_KEY', 'public key fails the t1 centred-lift floor');
}

/** keccak256 of the canonical 1312-byte public key; equals Solidity keccak256(pk). */
export const publicKeyFingerprint = (publicKey: Uint8Array): Hex =>
  toHex(keccak_256(requireBytes(publicKey, PUBLIC_KEY_BYTES, 'ML-DSA-44 public key')));

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}
