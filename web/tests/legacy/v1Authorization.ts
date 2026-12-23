import { encodeAbiParameters, getAddress, hashTypedData, stringToHex, zeroAddress, type Address } from 'viem';
import { fail } from '../../src/crypto/errors.js';
import { fromHex, type Hex } from '../../src/crypto/bytes.js';
import { signMessage, verifySignature } from '../../src/crypto/signatures.js';

/**
 * QYRON withdrawal authorization v1 — normative spec: docs/WITHDRAWAL_AUTHORIZATION_SPEC.md.
 * Solidity mirror: contracts/src/QyronWithdrawalAuth.sol (cross-checked by test vectors).
 */
export const PQ_AUTH_DOMAIN_TAG: Hex = stringToHex('QYRON.QuantumVault.PQAuth', { size: 32 });
export const AUTH_VERSION = 1n;
export const OP_WITHDRAW = 1;
export const NATIVE_ASSET: Address = zeroAddress;
export const PQ_AUTH_MESSAGE_BYTES = 320;

export const EIP712_DOMAIN_NAME = 'QYRON Quantum Vault';
export const EIP712_DOMAIN_VERSION = '1';
export const EIP712_TYPES = {
  Withdrawal: [
    { name: 'operation', type: 'uint8' },
    { name: 'asset', type: 'address' },
    { name: 'recipient', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export interface WithdrawalIntent {
  chainId: bigint;
  vault: Address;
  asset: Address; // 0x0 = native ETH
  recipient: Address;
  amount: bigint; // wei
  nonce: bigint;
  deadline: bigint; // unix seconds; valid while block.timestamp <= deadline
}

const U256_MAX = (1n << 256n) - 1n;
const u256 = (v: unknown, name: string, min = 0n) => {
  if (typeof v !== 'bigint' || v < min || v > U256_MAX) fail('INVALID_AUTHORIZATION', `${name} must be a bigint in [${min}, 2^256)`);
};
/** EIP-55: all-lowercase or all-uppercase hex is accepted; mixed case must carry a valid checksum. */
const addr = (v: unknown, name: string, allowZero: boolean) => {
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(v)) return fail('INVALID_AUTHORIZATION', `${name} is not an address`);
  const body = v.slice(2);
  if (body !== body.toLowerCase() && body !== body.toUpperCase() && getAddress(v) !== v)
    fail('INVALID_AUTHORIZATION', `${name} has an invalid EIP-55 checksum`);
  if (!allowZero && body.toLowerCase() === zeroAddress.slice(2)) fail('INVALID_AUTHORIZATION', `${name} must not be zero`);
};
const norm = (a: Address): Address => getAddress(a.toLowerCase());

export function validateIntent(i: WithdrawalIntent): void {
  u256(i.chainId, 'chainId', 1n);
  addr(i.vault, 'vault', false);
  addr(i.asset, 'asset', true);
  addr(i.recipient, 'recipient', false);
  u256(i.amount, 'amount', 1n);
  u256(i.nonce, 'nonce');
  u256(i.deadline, 'deadline', 1n);
}

/** The exact 320 bytes the ML-DSA-44 key signs: ten 32-byte ABI words, no dynamic types. */
export function encodePqAuthorizationMessage(i: WithdrawalIntent): Uint8Array {
  validateIntent(i);
  const enc = encodeAbiParameters(
    [
      { type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' },
      { type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' },
    ],
    [PQ_AUTH_DOMAIN_TAG, AUTH_VERSION, BigInt(OP_WITHDRAW), i.chainId, norm(i.vault), norm(i.asset), norm(i.recipient), i.amount, i.nonce, i.deadline],
  );
  return fromHex(enc, PQ_AUTH_MESSAGE_BYTES);
}

/** EIP-712 typed data for the classical (ECDSA) half. Classical only — not post-quantum secure. */
export function withdrawalTypedData(i: WithdrawalIntent) {
  validateIntent(i);
  return {
    domain: { name: EIP712_DOMAIN_NAME, version: EIP712_DOMAIN_VERSION, chainId: i.chainId, verifyingContract: norm(i.vault) },
    types: EIP712_TYPES,
    primaryType: 'Withdrawal' as const,
    message: { operation: OP_WITHDRAW, asset: norm(i.asset), recipient: norm(i.recipient), amount: i.amount, nonce: i.nonce, deadline: i.deadline },
  };
}

export const withdrawalEip712Digest = (i: WithdrawalIntent): Hex => hashTypedData(withdrawalTypedData(i));

export const signWithdrawalPq = (seed: Uint8Array, i: WithdrawalIntent): Uint8Array =>
  signMessage(seed, encodePqAuthorizationMessage(i));

export const verifyWithdrawalPq = (publicKey: Uint8Array, i: WithdrawalIntent, signature: Uint8Array): boolean =>
  verifySignature(publicKey, encodePqAuthorizationMessage(i), signature);

export const OP_REGISTER_KEY = 2;

/** Proof-of-possession message for QuantumVaultFactory.createVault: eight 32-byte ABI words (256 bytes). */
export function encodeRegistrationMessage(r: { chainId: bigint; factory: Address; owner: Address; pkFingerprint: Hex; vaultIndex: bigint }): Uint8Array {
  u256(r.chainId, 'chainId', 1n);
  u256(r.vaultIndex, 'vaultIndex');
  addr(r.factory, 'factory', false);
  addr(r.owner, 'owner', false);
  if (!/^0x[0-9a-fA-F]{64}$/.test(r.pkFingerprint)) fail('INVALID_AUTHORIZATION', 'pkFingerprint must be 32 bytes');
  const enc = encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'bytes32' }, { type: 'uint256' }],
    [PQ_AUTH_DOMAIN_TAG, AUTH_VERSION, BigInt(OP_REGISTER_KEY), r.chainId, norm(r.factory), norm(r.owner), r.pkFingerprint, r.vaultIndex],
  );
  return fromHex(enc, 256);
}
