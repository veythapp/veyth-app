import { encodeAbiParameters, getAddress, hashStruct, hashTypedData, stringToHex, zeroAddress, type Address } from 'viem';
import { fail } from './errors.js';
import { fromHex, type Hex } from './bytes.js';
import { signMessage } from './signatures.js';

/**
 * VEYTH owner authorization v2. Solidity mirror: contracts/src/VeythAuth.sol
 * (parity: contracts/test/v2/TreasuryAuth.t.sol, fixtures from scripts/gen-treasury-fixtures.ts).
 * The ECDSA half signs EIP-712 (domain "VEYTH Treasury" / "2").
 * The ML-DSA-44 half signs 192 bytes: tag, version, operation, chainId, treasury, EIP-712 structHash.
 */
export const TREASURY_PQ_TAG: Hex = stringToHex('VEYTH.Treasury.PQAuth', { size: 32 });
export const TREASURY_AUTH_VERSION = 2n;
export const TREASURY_PQ_MESSAGE_BYTES = 192;
export const TREASURY_MAX_RECIPIENTS = 8;
export const TREASURY_OP = { withdraw: 1, setAllowance: 2, setGuardian: 3, addAsset: 4, unfreeze: 5, setRecovery: 6, rotateKey: 7, startRecovery: 8, registerKey: 16 } as const;
export const TREASURY_EIP712_NAME = 'VEYTH Treasury';
export const TREASURY_EIP712_VERSION = '2';

export const TREASURY_EIP712_TYPES = {
  Withdraw: [
    { name: 'operation', type: 'uint8' }, { name: 'asset', type: 'address' }, { name: 'recipient', type: 'address' },
    { name: 'amount', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
  ],
  SetAllowance: [
    { name: 'operation', type: 'uint8' }, { name: 'allowanceId', type: 'uint256' }, { name: 'agent', type: 'address' },
    { name: 'asset', type: 'address' }, { name: 'maxPerTx', type: 'uint256' }, { name: 'periodCap', type: 'uint256' },
    { name: 'periodSeconds', type: 'uint256' }, { name: 'totalCap', type: 'uint256' }, { name: 'expiry', type: 'uint256' },
    { name: 'recipients', type: 'address[]' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
  ],
  SetGuardian: [
    { name: 'operation', type: 'uint8' }, { name: 'guardian', type: 'address' },
    { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
  ],
  AddAsset: [
    { name: 'operation', type: 'uint8' }, { name: 'token', type: 'address' }, { name: 'cap', type: 'uint256' },
    { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
  ],
  Unfreeze: [
    { name: 'operation', type: 'uint8' }, { name: 'freezeEpoch', type: 'uint256' },
    { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
  ],
  SetRecovery: [
    { name: 'operation', type: 'uint8' }, { name: 'recovery', type: 'address' }, { name: 'keyFingerprint', type: 'bytes32' },
    { name: 'delay', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
  ],
  RotateKey: [
    { name: 'operation', type: 'uint8' }, { name: 'newKeyFingerprint', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
  ],
} as const;

type Ctx = { chainId: bigint; treasury: Address; nonce: bigint; deadline: bigint };
export type TreasuryOperation =
  | (Ctx & { kind: 'Withdraw'; asset: Address; recipient: Address; amount: bigint })
  | (Ctx & {
      kind: 'SetAllowance'; allowanceId: bigint; agent: Address; asset: Address; maxPerTx: bigint; periodCap: bigint;
      periodSeconds: bigint; totalCap: bigint; expiry: bigint; recipients: Address[];
    })
  | (Ctx & { kind: 'SetGuardian'; guardian: Address })
  | (Ctx & { kind: 'AddAsset'; token: Address; cap: bigint })
  | (Ctx & { kind: 'Unfreeze'; freezeEpoch: bigint })
  | (Ctx & { kind: 'SetRecovery'; recovery: Address; keyFingerprint: Hex; delay: bigint })
  | (Ctx & { kind: 'RotateKey'; newKeyFingerprint: Hex });

const OP_OF = { Withdraw: 1, SetAllowance: 2, SetGuardian: 3, AddAsset: 4, Unfreeze: 5, SetRecovery: 6, RotateKey: 7 } as const;
const U256_MAX = (1n << 256n) - 1n;
const u256 = (v: unknown, name: string, min = 0n) => {
  if (typeof v !== 'bigint' || v < min || v > U256_MAX) fail('INVALID_AUTHORIZATION', `${name} must be a bigint in [${min}, 2^256)`);
};
const word = (v: unknown, name: string): Hex => {
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(v)) return fail('INVALID_AUTHORIZATION', `${name} must be 32 bytes`);
  return v.toLowerCase() as Hex;
};
const addr = (v: unknown, name: string, allowZero: boolean): Address => {
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(v)) return fail('INVALID_AUTHORIZATION', `${name} is not an address`);
  const body = v.slice(2);
  if (body !== body.toLowerCase() && body !== body.toUpperCase() && getAddress(v) !== v)
    fail('INVALID_AUTHORIZATION', `${name} has an invalid EIP-55 checksum`);
  if (!allowZero && BigInt(v) === 0n) fail('INVALID_AUTHORIZATION', `${name} must not be zero`);
  return getAddress(v.toLowerCase());
};

/**
 * Validates and normalizes an operation. It mirrors only the stateless contract checks; the contract
 * re-checks everything, including the stateful ones.
 */
export function normalizeTreasuryOperation(o: TreasuryOperation): TreasuryOperation {
  u256(o.chainId, 'chainId', 1n);
  u256(o.nonce, 'nonce');
  u256(o.deadline, 'deadline', 1n);
  const base = { chainId: o.chainId, treasury: addr(o.treasury, 'treasury', false), nonce: o.nonce, deadline: o.deadline };
  switch (o.kind) {
    case 'Withdraw':
      u256(o.amount, 'amount', 1n);
      return { ...base, kind: o.kind, asset: addr(o.asset, 'asset', true), recipient: addr(o.recipient, 'recipient', false), amount: o.amount };
    case 'SetAllowance': {
      for (const k of ['allowanceId', 'periodCap', 'totalCap', 'expiry'] as const) u256(o[k], k);
      u256(o.maxPerTx, 'maxPerTx', 1n);
      u256(o.periodSeconds, 'periodSeconds', 1n);
      if (o.maxPerTx > o.periodCap || o.periodCap > o.totalCap) fail('INVALID_AUTHORIZATION', 'require maxPerTx <= periodCap <= totalCap');
      if (!Array.isArray(o.recipients) || o.recipients.length < 1 || o.recipients.length > TREASURY_MAX_RECIPIENTS)
        fail('INVALID_AUTHORIZATION', `recipients must hold 1..${TREASURY_MAX_RECIPIENTS} addresses`);
      const recipients = o.recipients.map((r, i) => addr(r, `recipients[${i}]`, false));
      for (let i = 1; i < recipients.length; i++)
        if (BigInt(recipients[i]!) <= BigInt(recipients[i - 1]!)) fail('INVALID_AUTHORIZATION', 'recipients must be strictly increasing');
      return { ...o, ...base, agent: addr(o.agent, 'agent', false), asset: addr(o.asset, 'asset', true), recipients };
    }
    case 'SetGuardian':
      return { ...base, kind: o.kind, guardian: addr(o.guardian, 'guardian', true) };
    case 'AddAsset':
      u256(o.cap, 'cap', 1n);
      return { ...base, kind: o.kind, token: addr(o.token, 'token', false), cap: o.cap };
    case 'Unfreeze':
      u256(o.freezeEpoch, 'freezeEpoch', 1n);
      return { ...base, kind: o.kind, freezeEpoch: o.freezeEpoch };
    case 'SetRecovery': {
      const recovery = addr(o.recovery, 'recovery', true), keyFingerprint = word(o.keyFingerprint, 'keyFingerprint');
      u256(o.delay, 'delay');
      const none = [BigInt(recovery) === 0n, BigInt(keyFingerprint) === 0n, o.delay === 0n];
      if (none.some((x) => x !== none[0])) fail('INVALID_AUTHORIZATION', 'recovery, keyFingerprint and delay must be set or empty together');
      return { ...base, kind: o.kind, recovery, keyFingerprint, delay: o.delay };
    }
    case 'RotateKey':
      return { ...base, kind: o.kind, newKeyFingerprint: word(o.newKeyFingerprint, 'newKeyFingerprint') };
    default:
      return fail('INVALID_AUTHORIZATION', 'unknown operation');
  }
}

/** EIP-712 typed data for the owner's ECDSA half. Classical only: it is not post-quantum secure on its own. */
export function treasuryTypedData(op: TreasuryOperation) {
  const o = normalizeTreasuryOperation(op);
  const { chainId, treasury, kind, ...fields } = o;
  return {
    domain: { name: TREASURY_EIP712_NAME, version: TREASURY_EIP712_VERSION, chainId, verifyingContract: treasury },
    types: TREASURY_EIP712_TYPES,
    primaryType: kind,
    message: { operation: OP_OF[kind], ...fields },
  } as const;
}

export const treasuryStructHash = (op: TreasuryOperation): Hex => {
  const t = treasuryTypedData(op);
  return hashStruct({ data: t.message, primaryType: t.primaryType, types: t.types } as Parameters<typeof hashStruct>[0]);
};

export const treasuryEip712Digest = (op: TreasuryOperation): Hex =>
  hashTypedData(treasuryTypedData(op) as Parameters<typeof hashTypedData>[0]);

/** The exact 192 bytes the ML-DSA-44 key signs. */
export function encodeTreasuryPqMessage(op: TreasuryOperation): Uint8Array {
  const o = normalizeTreasuryOperation(op);
  const enc = encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'bytes32' }],
    [TREASURY_PQ_TAG, TREASURY_AUTH_VERSION, BigInt(OP_OF[o.kind]), o.chainId, o.treasury, treasuryStructHash(o)],
  );
  return fromHex(enc, TREASURY_PQ_MESSAGE_BYTES);
}

const START_RECOVERY_TYPES = {
  StartRecovery: [
    { name: 'operation', type: 'uint8' }, { name: 'newOwner', type: 'address' }, { name: 'newKeyFingerprint', type: 'bytes32' },
    { name: 'recoveryEpoch', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
  ],
} as const;
/** What the recovery key signs to start a recovery. The wallet half is the transaction itself, sent by newOwner. */
export function encodeStartRecovery(r: { chainId: bigint; treasury: Address; newOwner: Address; newKeyFingerprint: Hex; recoveryEpoch: bigint; deadline: bigint }) {
  u256(r.chainId, 'chainId', 1n); u256(r.recoveryEpoch, 'recoveryEpoch', 1n); u256(r.deadline, 'deadline', 1n);
  const newOwner = addr(r.newOwner, 'newOwner', false), newKeyFingerprint = word(r.newKeyFingerprint, 'newKeyFingerprint');
  const structHash = hashStruct({ types: START_RECOVERY_TYPES, primaryType: 'StartRecovery', data: { operation: TREASURY_OP.startRecovery, newOwner, newKeyFingerprint, recoveryEpoch: r.recoveryEpoch, deadline: r.deadline } });
  const message = fromHex(encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'bytes32' }],
    [TREASURY_PQ_TAG, TREASURY_AUTH_VERSION, BigInt(TREASURY_OP.startRecovery), r.chainId, addr(r.treasury, 'treasury', false), structHash],
  ), TREASURY_PQ_MESSAGE_BYTES);
  return { structHash, message };
}

export const signTreasuryPq = (seed: Uint8Array, op: TreasuryOperation): Uint8Array =>
  signMessage(seed, encodeTreasuryPqMessage(op));

/** Proof of possession for QuantumTreasuryPlusFactory.createTreasury: 8 words (256 bytes). */
export function encodeTreasuryRegistrationMessage(r: { chainId: bigint; factory: Address; owner: Address; pkFingerprint: Hex; index: bigint }): Uint8Array {
  u256(r.chainId, 'chainId', 1n);
  u256(r.index, 'index');
  if (!/^0x[0-9a-fA-F]{64}$/.test(r.pkFingerprint)) fail('INVALID_AUTHORIZATION', 'pkFingerprint must be 32 bytes');
  const enc = encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'bytes32' }, { type: 'uint256' }],
    [TREASURY_PQ_TAG, TREASURY_AUTH_VERSION, BigInt(TREASURY_OP.registerKey), r.chainId, addr(r.factory, 'factory', false), addr(r.owner, 'owner', false), r.pkFingerprint, r.index],
  );
  return fromHex(enc, 256);
}

export { zeroAddress as TREASURY_NATIVE_ASSET };
