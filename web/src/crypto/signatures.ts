import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { requireBytes, wipe } from './bytes.js';
import { PUBLIC_KEY_BYTES, SEED_BYTES, SIGNATURE_BYTES } from './params.js';

/**
 * ML-DSA-44 sign, FIPS 204 external/pure interface, empty context — the exact mode the on-chain
 * MLDSA44Verifier implements (M' = 0x00 || 0x00 || M). Hedged (randomized) by default per FIPS 204;
 * pass deterministic only for known-answer tests.
 */
export function signMessage(seed: Uint8Array, message: Uint8Array, opts: { deterministic?: boolean } = {}): Uint8Array {
  requireBytes(seed, SEED_BYTES, 'seed');
  if (!(message instanceof Uint8Array)) throw new TypeError('message must be a Uint8Array');
  const { secretKey } = ml_dsa44.keygen(seed);
  try {
    return ml_dsa44.sign(message, secretKey, opts.deterministic ? { extraEntropy: false } : {});
  } finally {
    wipe(secretKey);
  }
}

/**
 * Returns true only for a valid signature. Wrong-length signature or public key throws
 * INVALID_LENGTH (caller bug / malformed input); well-formed but invalid signatures return false.
 */
export function verifySignature(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  requireBytes(publicKey, PUBLIC_KEY_BYTES, 'ML-DSA-44 public key');
  requireBytes(signature, SIGNATURE_BYTES, 'ML-DSA-44 signature');
  if (!(message instanceof Uint8Array)) throw new TypeError('message must be a Uint8Array');
  try {
    return ml_dsa44.verify(signature, message, publicKey);
  } catch {
    return false;
  }
}
