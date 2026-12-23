import type { Hex } from 'viem';
import { toHex } from '../crypto/index.ts';
import { useKeys } from './keys.tsx';
import { signOwnerAction, type OwnerAction, type Treasury } from './treasury.ts';
import { useTx, type Job } from './tx.tsx';
import { useWallet } from './wallet.tsx';

/** A key that is about to take over. Its holder signs the same message as proof. */
export interface NewKey { publicKey: Hex; sign(m: Uint8Array): Uint8Array }

/** Opens the review dialog for an owner action that needs the wallet and the post-quantum key. */
export function useOwnerJob(t: Treasury) {
  const { wallet } = useWallet();
  const { sign } = useKeys();
  const { open } = useTx();
  return (action: OwnerAction, job: Omit<Job, 'prepare'>, newKey?: NewKey) => open({
    ...job, prepare: (step) => signOwnerAction({
      action, treasury: t.address, owner: t.owner, wallet: wallet!, signPq: sign, step,
      newKey: newKey && { publicKey: newKey.publicKey, sign: (m) => toHex(newKey.sign(m)) },
    }),
  });
}
