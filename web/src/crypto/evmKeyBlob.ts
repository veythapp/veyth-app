import { shake128, shake256 } from '@noble/hashes/sha3.js';
import { requireBytes } from './bytes.js';
import { decodeT1, validatePublicKey } from './keys.js';
import { D, K, L, N, PUBLIC_KEY_BYTES, Q, VERIFIER_KEY_BLOB_BYTES } from './params.js';

// TypeScript port of fireblocks-labs/evm-ml-dsa-verifier prepare/prepare.py @ cca262b.
// Output layout: 0x00 || tr (64) || t1hat (4 polys) || Ahat (16 polys, row-major i*4+j),
// each poly 32 words of 8 x 32-bit LSB-first coefficient fields, big-endian per word.

const ZETAS = (() => {
  const z: bigint[] = [];
  const brv8 = (i: number) => parseInt(i.toString(2).padStart(8, '0').split('').reverse().join(''), 2);
  const modpow = (b: bigint, e: number) => {
    let r = 1n, x = b;
    for (let k = e; k > 0; k >>= 1, x = (x * x) % BigInt(Q)) if (k & 1) r = (r * x) % BigInt(Q);
    return r;
  };
  for (let i = 0; i < 256; i++) z.push(modpow(1753n, brv8(i)));
  return z.map(Number);
})();

const mulmod = (a: number, b: number) => Number((BigInt(a) * BigInt(b)) % BigInt(Q));

/** FIPS 204 Algorithm 41 (NTT), standard coefficient order, canonical [0, q) output. */
export function ntt(a: number[]): number[] {
  const w = a.slice();
  let m = 0;
  for (let len = 128; len >= 1; len >>= 1)
    for (let start = 0; start < N; start += 2 * len) {
      const z = ZETAS[++m]!;
      for (let j = start; j < start + len; j++) {
        const t = mulmod(z, w[j + len]!);
        w[j + len] = (w[j]! - t + Q) % Q;
        w[j] = (w[j]! + t) % Q;
      }
    }
  return w;
}

/** FIPS 204 Algorithm 30 (RejNTTPoly). XOF prefix property makes the retry deterministic. */
function rejNttPoly(seed: Uint8Array): number[] {
  for (let want = 3 * N + 96; ; want *= 2) {
    const buf = shake128(seed, { dkLen: want });
    const out: number[] = [];
    for (let i = 0; i + 3 <= buf.length && out.length < N; i += 3) {
      const v = buf[i]! | (buf[i + 1]! << 8) | ((buf[i + 2]! & 0x7f) << 16);
      if (v < Q) out.push(v);
    }
    if (out.length === N) return out;
  }
}

function compact32(coeffs: number[], out: Uint8Array, off: number): void {
  // word w holds coeffs 8w..8w+7, coeff 8w+s at bit 32s (LSB-first); word serialised big-endian
  for (let w = 0; w < 32; w++)
    for (let s = 0; s < 8; s++) {
      const c = coeffs[8 * w + s]!;
      const base = off + 32 * w + (31 - 4 * s); // least significant byte of field s
      out[base] = c & 0xff;
      out[base - 1] = (c >>> 8) & 0xff;
      out[base - 2] = (c >>> 16) & 0xff;
      out[base - 3] = (c >>> 24) & 0xff;
    }
}

/**
 * Builds the 20,545-byte key blob that is deployed as a data contract and passed to
 * MLDSA44Verifier.verify(pkBlob, ...). Validates the key first (exact length, degeneracy floor).
 */
export function prepareVerifierKeyBlob(publicKey: Uint8Array): Uint8Array {
  requireBytes(publicKey, PUBLIC_KEY_BYTES, 'ML-DSA-44 public key');
  validatePublicKey(publicKey);
  const rho = publicKey.subarray(0, 32);
  const blob = new Uint8Array(VERIFIER_KEY_BLOB_BYTES);
  blob.set(shake256(publicKey, { dkLen: 64 }), 1);
  let off = 65;
  for (const row of decodeT1(publicKey)) {
    compact32(ntt(row.map((c) => (c * 2 ** D) % Q)), blob, off);
    off += 1024;
  }
  const s = new Uint8Array(34);
  s.set(rho);
  for (let i = 0; i < K; i++)
    for (let j = 0; j < L; j++) {
      s[32] = j;
      s[33] = i;
      compact32(rejNttPoly(s), blob, off);
      off += 1024;
    }
  return blob;
}
