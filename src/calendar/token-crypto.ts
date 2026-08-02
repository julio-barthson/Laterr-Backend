import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * Authenticated encryption for stored OAuth tokens.
 *
 * A Google refresh token is a long-lived credential to somebody's calendar, and
 * unlike a password it cannot be hashed — it has to be replayed to Google, so
 * it must be recoverable. The next best thing is that a database leak alone is
 * not enough to use it: the key lives in the environment, not in Postgres.
 *
 * AES-256-GCM rather than CBC because GCM authenticates as well as encrypts. A
 * tampered ciphertext fails to open instead of decrypting to a different token.
 *
 * Wire format, base64: [12-byte IV][16-byte auth tag][ciphertext].
 */

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;

/**
 * Parse the configured key.
 *
 * Accepts base64 or hex, but insists on a full 32 bytes: a short key would
 * silently weaken every token in the table, so it is a startup error rather
 * than something padded to length.
 */
export function parseEncryptionKey(raw: string): Buffer {
  const trimmed = raw.trim();

  const candidates: Buffer[] = [];

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    candidates.push(Buffer.from(trimmed, 'hex'));
  }

  candidates.push(Buffer.from(trimmed, 'base64'));

  const key = candidates.find((buffer) => buffer.length === KEY_LENGTH);

  if (!key) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY must be 32 bytes, as 64 hex characters or base64. ' +
        "Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"",
    );
  }

  return key;
}

export function encryptToken(plaintext: string, key: Buffer): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);

  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
    'base64',
  );
}

export function decryptToken(encoded: string, key: Buffer): string {
  const raw = Buffer.from(encoded, 'base64');

  if (raw.length <= IV_LENGTH + TAG_LENGTH) {
    throw new Error('Stored token is malformed');
  }

  const iv = raw.subarray(0, IV_LENGTH);
  const tag = raw.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const ciphertext = raw.subarray(IV_LENGTH + TAG_LENGTH);

  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);

  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString('utf8');
}

/**
 * Constant-time equality, for comparing OAuth `state` values.
 *
 * `===` on a secret leaks its prefix through timing. Length is compared first
 * because timingSafeEqual throws on a mismatch — that leak is unavoidable and
 * harmless, since the length here is fixed by our own signing.
 */
export function safeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);

  if (left.length !== right.length) return false;

  return timingSafeEqual(left, right);
}
