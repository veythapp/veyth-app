/** ML-DSA-44 (FIPS 204, NIST security category 2). Sizes are fixed by the standard. */
export const ALGORITHM = 'ML-DSA-44' as const;
export type Algorithm = typeof ALGORITHM;

export const SEED_BYTES = 32; // KeyGen seed xi (FIPS 204 Alg. 1) — our private-key format
export const PUBLIC_KEY_BYTES = 1312;
export const SECRET_KEY_BYTES = 2560; // expanded sk; derived on demand, never stored
export const SIGNATURE_BYTES = 2420;

export const Q = 8380417;
export const N = 256;
export const K = 4;
export const L = 4;
export const D = 13;
export const GAMMA2 = (Q - 1) / 88;

/** Size of the prepared public-key blob consumed by the on-chain MLDSA44Verifier (0x00 || tr || t1hat || Ahat). */
export const VERIFIER_KEY_BLOB_BYTES = 20545;
