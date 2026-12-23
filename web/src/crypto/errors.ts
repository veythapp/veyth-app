/** Every failure the engine raises is a CryptoError with a stable machine-readable code. */
export type CryptoErrorCode =
  | 'INVALID_LENGTH'
  | 'INVALID_ENCODING'
  | 'INVALID_PUBLIC_KEY'
  | 'DEGENERATE_PUBLIC_KEY'
  | 'KEY_MISMATCH'
  | 'INVALID_SIGNATURE'
  | 'INVALID_AUTHORIZATION'
  | 'UNSUPPORTED_ALGORITHM'
  | 'UNSUPPORTED_VERSION'
  | 'UNSAFE_KDF_PARAMS'
  | 'BACKUP_MALFORMED'
  | 'BACKUP_DECRYPTION_FAILED'
  | 'RANDOMNESS_UNAVAILABLE';

export class CryptoError extends Error {
  readonly code: CryptoErrorCode;
  constructor(code: CryptoErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'CryptoError';
    this.code = code;
  }
}

export const fail = (code: CryptoErrorCode, message: string): never => {
  throw new CryptoError(code, message);
};
