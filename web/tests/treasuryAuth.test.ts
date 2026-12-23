import { encodePqAuthorizationMessage } from './legacy/v1Authorization.js';
import { describe, expect, it } from 'vitest';
import { recoverTypedDataAddress, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  encodeStartRecovery, encodeTreasuryPqMessage, keyPairFromSeed, signTreasuryPq, treasuryEip712Digest,
  treasuryStructHash, treasuryTypedData, verifySignature, CryptoError, type TreasuryOperation,
} from '../src/crypto/index.js';

const T = '0x2222222222222222222222222222222222222222';
const ctx = { chainId: 46630n, treasury: T, nonce: 4n, deadline: 2_000_000_000n } as const;
const ALLOW: TreasuryOperation = {
  ...ctx, kind: 'SetAllowance', allowanceId: 0n, agent: '0x3333333333333333333333333333333333333333', asset: zeroAddress,
  maxPerTx: 1n, periodCap: 2n, periodSeconds: 86_400n, totalCap: 5n, expiry: 1_800_000_000n,
  recipients: ['0x000000000000000000000000000000000000beef', '0x000000000000000000000000000000000000cafe'],
};

describe('Treasury+ v2 authorization', () => {
  it('produces a 192-byte PQ message that commits to the EIP-712 struct hash', () => {
    const m = encodeTreasuryPqMessage(ALLOW);
    expect(m.length).toBe(192);
    expect(Buffer.from(m.slice(160)).toString('hex')).toBe(treasuryStructHash(ALLOW).slice(2));
  });

  it('binds chain, treasury, nonce and every allowance field to both halves', () => {
    const base = treasuryEip712Digest(ALLOW);
    const pq = Buffer.from(encodeTreasuryPqMessage(ALLOW)).toString('hex');
    const variants: Partial<Record<string, unknown>>[] = [
      { chainId: 1n }, { treasury: '0x4444444444444444444444444444444444444444' }, { nonce: 5n }, { totalCap: 6n },
      { expiry: 1_800_000_001n }, { recipients: ['0x000000000000000000000000000000000000beef'] }, { allowanceId: 1n },
    ];
    for (const v of variants) {
      const o = { ...ALLOW, ...v } as TreasuryOperation;
      expect(treasuryEip712Digest(o)).not.toBe(base);
      expect(Buffer.from(encodeTreasuryPqMessage(o)).toString('hex')).not.toBe(pq);
    }
  });

  it('round-trips both signature halves', async () => {
    const owner = privateKeyToAccount(`0x${'11'.repeat(32)}`);
    const td = treasuryTypedData(ALLOW);
    const sig = await owner.signTypedData(td as Parameters<typeof owner.signTypedData>[0]);
    expect(await recoverTypedDataAddress({ ...td, signature: sig } as Parameters<typeof recoverTypedDataAddress>[0])).toBe(owner.address);
    const k = keyPairFromSeed(new Uint8Array(32).fill(7));
    expect(verifySignature(k.publicKey, encodeTreasuryPqMessage(ALLOW), signTreasuryPq(k.seed, ALLOW))).toBe(true);
  });

  it('keeps every operation and the v1 format disjoint', () => {
    const w: TreasuryOperation = { ...ctx, kind: 'Withdraw', asset: zeroAddress, recipient: '0x000000000000000000000000000000000000beef', amount: 1n };
    const v1 = encodePqAuthorizationMessage({ chainId: ctx.chainId, vault: T, asset: zeroAddress, recipient: '0x000000000000000000000000000000000000beef', amount: 1n, nonce: 4n, deadline: ctx.deadline });
    expect(v1.length).toBe(320);
    const g: TreasuryOperation = { ...ctx, kind: 'SetGuardian', guardian: zeroAddress };
    const u: TreasuryOperation = { ...ctx, kind: 'Unfreeze', freezeEpoch: 1n };
    const hashes = new Set([w, g, u, ALLOW].map(treasuryStructHash));
    expect(hashes.size).toBe(4);
  });

  it('rejects malformed allowances before anything is signed', () => {
    const bad: Partial<Record<string, unknown>>[] = [
      { recipients: [] },
      { recipients: Array.from({ length: 9 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`) },
      { recipients: ['0x000000000000000000000000000000000000cafe', '0x000000000000000000000000000000000000beef'] },
      { recipients: ['0x000000000000000000000000000000000000beef', '0x000000000000000000000000000000000000beef'] },
      { recipients: [zeroAddress] },
      { agent: zeroAddress }, { maxPerTx: 0n }, { maxPerTx: 3n }, { periodCap: 6n }, { periodSeconds: 0n },
      { chainId: 0n }, { treasury: zeroAddress }, { nonce: -1n }, { totalCap: 1.5 },
    ];
    for (const b of bad) expect(() => encodeTreasuryPqMessage({ ...ALLOW, ...b } as TreasuryOperation)).toThrow(CryptoError);
    expect(() => encodeTreasuryPqMessage({ ...ctx, kind: 'Unfreeze', freezeEpoch: 0n })).toThrow(CryptoError);
  });
});

describe('recovery and key rotation', () => {
  const fp = `0x${'ab'.repeat(32)}` as const, zero = `0x${'00'.repeat(32)}` as const, R = '0x3333333333333333333333333333333333333333' as const;
  it('refuses half-filled recovery settings and bad fingerprints', () => {
    const base = { ...ctx, kind: 'SetRecovery', recovery: R, keyFingerprint: fp, delay: 7n } as const;
    expect(() => encodeTreasuryPqMessage(base)).not.toThrow();
    expect(() => encodeTreasuryPqMessage({ ...base, recovery: zeroAddress, keyFingerprint: zero, delay: 0n })).not.toThrow();
    for (const v of [{ keyFingerprint: zero }, { delay: 0n }, { recovery: zeroAddress }, { keyFingerprint: '0x12' }])
      expect(() => encodeTreasuryPqMessage({ ...base, ...v } as TreasuryOperation)).toThrow(CryptoError);
    expect(() => encodeTreasuryPqMessage({ ...ctx, kind: 'RotateKey', newKeyFingerprint: '0xzz' })).toThrow(CryptoError);
  });
  it('binds a start to one treasury, owner, key and epoch', () => {
    const s = { chainId: 1n, treasury: T, newOwner: R, newKeyFingerprint: fp, recoveryEpoch: 1n, deadline: 9n } as const;
    const all = [s, { ...s, treasury: R }, { ...s, newOwner: T }, { ...s, recoveryEpoch: 2n }, { ...s, chainId: 2n }].map((x) => Buffer.from(encodeStartRecovery(x).message).toString('hex'));
    expect(new Set(all).size).toBe(5);
  });
});
