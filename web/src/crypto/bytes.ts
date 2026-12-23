import { bytesToHex, hexToBytes as nobleHexToBytes, randomBytes as nobleRandomBytes } from '@noble/hashes/utils.js';
import { fail } from './errors.js';

export type Hex = `0x${string}`;

export const toHex = (b: Uint8Array): Hex => `0x${bytesToHex(b)}`;

/** Strict hex decoding: requires 0x prefix, even length, hex digits only. */
export function fromHex(h: string, expectedLength?: number): Uint8Array<ArrayBuffer> {
  if (typeof h !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(h)) fail('INVALID_ENCODING', 'expected 0x-prefixed even-length hex');
  const b = new Uint8Array(nobleHexToBytes(h.slice(2)));
  if (expectedLength !== undefined && b.length !== expectedLength)
    fail('INVALID_LENGTH', `expected ${expectedLength} bytes, got ${b.length}`);
  return b;
}

/** CSPRNG bytes from crypto.getRandomValues (Web Crypto). Throws if unavailable; never falls back to Math.random. */
export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') fail('RANDOMNESS_UNAVAILABLE', 'crypto.getRandomValues is not available');
  return new Uint8Array(nobleRandomBytes(n));
}

export function requireBytes(b: unknown, len: number, what: string): Uint8Array {
  if (!(b instanceof Uint8Array)) return fail('INVALID_ENCODING', `${what} must be a Uint8Array`);
  if (b.length !== len) fail('INVALID_LENGTH', `${what} must be ${len} bytes, got ${b.length}`);
  return b;
}

/** Best-effort zeroization. JS engines may keep copies (GC, JIT, string interning); see docs/CRYPTOGRAPHY_ENGINE.md. */
export const wipe = (...bs: Uint8Array[]) => bs.forEach((b) => b.fill(0));
