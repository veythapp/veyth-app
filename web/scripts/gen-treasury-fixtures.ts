// Deterministic ML-DSA-44 signatures for contracts/test/v2/*.t.sol (Treasury+). Mirrors the fixed test world
// in contracts/test/v2/TreasuryBase.sol. Every message is built by @qyron/crypto's own encoders and every op
// carries the TS structHash / EIP-712 digest / PQ message, so the Forge suite re-checks TS <-> Solidity parity.
import { encodePqAuthorizationMessage } from '../tests/legacy/v1Authorization.js';
import { writeFileSync } from 'node:fs';
import { getContractAddress, keccak256, parseEther, zeroAddress, type Address } from 'viem';
import { privateKeyToAddress } from 'viem/accounts';
import {
  encodeStartRecovery, encodeTreasuryPqMessage, encodeTreasuryRegistrationMessage, keyPairFromSeed, signMessage,
  toHex, treasuryEip712Digest, treasuryStructHash, type TreasuryOperation,
} from '../src/crypto/index.js';

const CHAIN_ID = 31337n;
const TFACTORY: Address = '0xfac7000000000000000000000000000000000003';
const TOKEN: Address = '0x70ce000000000000000000000000000000000002';
const R1: Address = '0x000000000000000000000000000000000000beef';
const R2: Address = '0x000000000000000000000000000000000000cafe';
const NOW = 1_700_000_000n; // TreasuryBase warps here before bootstrapping
const EXPIRY = NOW + 30n * 86_400n;
const DEADLINE = 2_000_000_000n;
const pad = (k: number) => `0x${k.toString(16).padStart(64, '0')}` as const;
const ALICE = privateKeyToAddress(pad(0xa11ce));
const AGENT = privateKeyToAddress(pad(0xa9e47));
const GUARDIAN = privateKeyToAddress(pad(0x9a4d1a));
const RECOVERY = privateKeyToAddress(pad(0x5ec0));
const keyA = keyPairFromSeed(new Uint8Array(32).fill(0x0a));
const keyB = keyPairFromSeed(new Uint8Array(32).fill(0x0b));
const fp = keccak256(toHex(keyA.publicKey));
const fpB = keccak256(toHex(keyB.publicKey));
const T0 = getContractAddress({ from: TFACTORY, nonce: 1000n }); // alice/keyA idx0
const T1 = getContractAddress({ from: TFACTORY, nonce: 1001n }); // alice/keyA idx1

const sign = (seed: Uint8Array, m: Uint8Array) => toHex(signMessage(seed, m, { deterministic: true }));
const pop = (index: bigint) =>
  sign(keyA.seed, encodeTreasuryRegistrationMessage({ chainId: CHAIN_ID, factory: TFACTORY, owner: ALICE, pkFingerprint: fp, index }));
const str = (v: unknown): unknown =>
  typeof v === 'bigint' ? v.toString() : Array.isArray(v) ? v.map(str) : v;
const op = (o: TreasuryOperation, seed = keyA.seed) => {
  const { chainId, treasury, kind, ...fields } = o;
  return {
    ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, str(v)])),
    structHash: treasuryStructHash(o), digest: treasuryEip712Digest(o), pqMessage: toHex(encodeTreasuryPqMessage(o)),
    sig: sign(seed, encodeTreasuryPqMessage(o)),
  };
};
const ctx = (nonce: bigint, treasury: Address = T0, chainId = CHAIN_ID) => ({ chainId, treasury, nonce, deadline: DEADLINE });
const allowEth = (nonce: bigint, o: Partial<{ periodCap: bigint; totalCap: bigint; expiry: bigint }> = {}): TreasuryOperation => ({
  ...ctx(nonce), kind: 'SetAllowance', allowanceId: 0n, agent: AGENT, asset: zeroAddress, maxPerTx: parseEther('1'),
  periodCap: parseEther('2'), periodSeconds: 86_400n, totalCap: parseEther('5'), expiry: EXPIRY, recipients: [R1, R2], ...o,
});
const wdEth = (nonce: bigint, chainId = CHAIN_ID): TreasuryOperation =>
  ({ ...ctx(nonce, T0, chainId), kind: 'Withdraw', asset: zeroAddress, recipient: R1, amount: parseEther('1') });

const setRec = (nonce: bigint, o: Partial<{ recovery: Address; keyFingerprint: `0x${string}`; delay: bigint }> = {}): TreasuryOperation =>
  ({ ...ctx(nonce), kind: 'SetRecovery', recovery: RECOVERY, keyFingerprint: fpB, delay: 7n * 86_400n, ...o });
const start = (recoveryEpoch: bigint, seed = keyB.seed) => {
  const { structHash, message } = encodeStartRecovery({ chainId: CHAIN_ID, treasury: T0, newOwner: RECOVERY, newKeyFingerprint: fpB, recoveryEpoch, deadline: DEADLINE });
  return { newOwner: RECOVERY, newKeyFingerprint: fpB, recoveryEpoch: recoveryEpoch.toString(), deadline: DEADLINE.toString(), structHash, pqMessage: toHex(message), sig: sign(seed, message) };
};
const rotate: TreasuryOperation = { ...ctx(0n), kind: 'RotateKey', newKeyFingerprint: fpB };
const none = `0x${'0'.repeat(64)}` as const;

const out = {
  addresses: { TFACTORY, TOKEN, R1, R2, ALICE, AGENT, GUARDIAN, RECOVERY, T0, T1 },
  times: { NOW: NOW.toString(), EXPIRY: EXPIRY.toString(), DEADLINE: DEADLINE.toString() },
  pkA: toHex(keyA.publicKey),
  pkB: toHex(keyB.publicKey),
  popT0: pop(0n),
  popT1: pop(1n),
  // Bootstrap sequence on T0 (nonces 0..3)
  addToken: op({ ...ctx(0n), kind: 'AddAsset', token: TOKEN, cap: parseEther('1000000') }),
  allowEth: op(allowEth(1n)),
  allowTok: op({
    ...ctx(2n), kind: 'SetAllowance', allowanceId: 1n, agent: AGENT, asset: TOKEN, maxPerTx: parseEther('100'),
    periodCap: parseEther('200'), periodSeconds: 86_400n, totalCap: parseEther('500'), expiry: EXPIRY, recipients: [R1],
  }),
  setGuardian: op({ ...ctx(3n), kind: 'SetGuardian', guardian: GUARDIAN }),
  // Alternatives at nonce 4 (after bootstrap)
  modEth: op(allowEth(4n, { periodCap: parseEther('3'), totalCap: parseEther('10'), expiry: EXPIRY + 30n * 86_400n })),
  unfreeze1: op({ ...ctx(4n), kind: 'Unfreeze', freezeEpoch: 1n }),
  wdEth4: op(wdEth(4n)),
  wdTok4: op({ ...ctx(4n), kind: 'Withdraw', asset: TOKEN, recipient: R1, amount: parseEther('100') }),
  // Fresh-treasury alternatives at nonce 0
  wdEth0: op(wdEth(0n)),
  wdEth0Chain1: op(wdEth(0n, 1n)),
  wdEth0KeyB: op(wdEth(0n), keyB.seed), // right intent, wrong ML-DSA key
  // Key rotation and recovery on a fresh T0
  rotate0: op(rotate),
  rotate0New: op(rotate, keyB.seed),
  wdEth1KeyA: op(wdEth(1n)),
  wdEth1KeyB: op(wdEth(1n), keyB.seed),
  wdEth2KeyB: op(wdEth(2n), keyB.seed),
  setRec0: op(setRec(0n)),
  setRecShort0: op(setRec(0n, { delay: 2n * 86_400n - 1n })),
  setRecOwner0: op(setRec(0n, { recovery: ALICE })),
  clearRec1: op(setRec(1n, { recovery: zeroAddress, keyFingerprint: none, delay: 0n })),
  setRec2: op(setRec(2n)),
  startRec1: start(1n),
  startRec1KeyA: start(1n, keyA.seed),
  startRec3: start(3n),
  unfreezeB2: op({ ...ctx(2n), kind: 'Unfreeze', freezeEpoch: 1n }, keyB.seed),
  // v1 QuantumVault withdrawal format for the same fields, addressed to T0 (cross-version replay)
  v1FormatT0: sign(keyA.seed, encodePqAuthorizationMessage({
    chainId: CHAIN_ID, vault: T0, asset: zeroAddress, recipient: R1, amount: parseEther('1'), nonce: 0n, deadline: DEADLINE,
  })),
};
writeFileSync(new URL('../../contracts/test/fixtures/treasury.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
console.log('treasury fixtures:', Object.keys(out).length, 'entries; T0', T0);
