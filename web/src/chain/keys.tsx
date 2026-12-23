import { createContext, use, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createKeyBackup, generateKeyPair, publicKeyFingerprint, restoreKeyBackup, signMessage, toHex, wipe, type Hex, type KeyBackupV1, type PqKeyPair } from '../crypto/index.ts';

const IDLE_MS = 15 * 60_000;
export interface KeyInfo { fingerprint: Hex; publicKey: Hex; /** true once the backup file was decrypted back in this session */ proven: boolean }
interface KeyState {
  key: KeyInfo | null;
  generate(): KeyInfo; backup(password: string): Promise<KeyBackupV1>;
  /** Decrypts a backup file. With expect set, any other key is refused. */
  restore(file: string, password: string, expect?: Hex): Promise<KeyInfo>;
  sign(message: Uint8Array): Uint8Array; lock(): void;
}
const Ctx = createContext<KeyState>(null!);
export const useKeys = () => use(Ctx);

/** The post-quantum seed exists only in this ref: never in React state, storage, logs or a request. */
export function KeyProvider({ children }: { children: ReactNode }) {
  const pair = useRef<PqKeyPair | null>(null);
  const idle = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [key, setKey] = useState<KeyInfo | null>(null);

  const lock = useCallback(() => {
    if (pair.current) wipe(pair.current.seed);
    pair.current = null;
    clearTimeout(idle.current);
    setKey(null);
  }, []);
  const touch = useCallback(() => { clearTimeout(idle.current); idle.current = setTimeout(lock, IDLE_MS); }, [lock]);
  useEffect(() => { addEventListener('pagehide', lock); return () => { removeEventListener('pagehide', lock); lock(); }; }, [lock]);

  const hold = (p: PqKeyPair, proven: boolean) => {
    if (pair.current && pair.current !== p) wipe(pair.current.seed);
    pair.current = p;
    const info = { fingerprint: publicKeyFingerprint(p.publicKey), publicKey: toHex(p.publicKey), proven };
    setKey(info);
    touch();
    return info;
  };
  const need = () => { if (!pair.current) throw new Error('Unlock your post-quantum key first.'); touch(); return pair.current; };

  return (
    <Ctx value={{
      key, lock,
      generate: () => hold(generateKeyPair(), false),
      backup: (password) => createKeyBackup(need(), password),
      restore: async (file, password, expect) => {
        const p = await restoreKeyBackup(file, password);
        if (expect && publicKeyFingerprint(p.publicKey).toLowerCase() !== expect.toLowerCase()) {
          wipe(p.seed);
          throw new Error('This backup holds a different key from the one needed here.');
        }
        return hold(p, true);
      },
      sign: (m) => signMessage(need().seed, m),
    }}>{children}</Ctx>
  );
}
