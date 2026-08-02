import { randomBytes } from 'node:crypto';

import {
  decryptToken,
  encryptToken,
  parseEncryptionKey,
  safeEquals,
} from './token-crypto';

const KEY = randomBytes(32);

describe('parseEncryptionKey', () => {
  it('accepts base64', () => {
    expect(parseEncryptionKey(KEY.toString('base64'))).toEqual(KEY);
  });

  it('accepts hex', () => {
    expect(parseEncryptionKey(KEY.toString('hex'))).toEqual(KEY);
  });

  it('tolerates surrounding whitespace from a copied .env value', () => {
    expect(parseEncryptionKey(`  ${KEY.toString('base64')}\n`)).toEqual(KEY);
  });

  it.each([
    ['too short', randomBytes(16).toString('base64')],
    ['too long', randomBytes(48).toString('base64')],
    ['empty', ''],
    ['not a key at all', 'hunter2'],
  ])('rejects a key that is %s', (_label, value) => {
    expect(() => parseEncryptionKey(value)).toThrow(/32 bytes/);
  });
});

describe('encryptToken / decryptToken', () => {
  const secret = '1//0eXaMpLe-refresh-token_value';

  it('round-trips', () => {
    expect(decryptToken(encryptToken(secret, KEY), KEY)).toBe(secret);
  });

  it('never stores the plaintext', () => {
    const encrypted = encryptToken(secret, KEY);

    expect(encrypted).not.toContain(secret);
    expect(Buffer.from(encrypted, 'base64').toString('utf8')).not.toContain(
      secret,
    );
  });

  it('produces a different ciphertext each time', () => {
    // A fresh IV per call, so identical tokens are not identifiable in the
    // table by matching ciphertext.
    expect(encryptToken(secret, KEY)).not.toBe(encryptToken(secret, KEY));
  });

  it('handles unicode', () => {
    const value = 'tøken–with…unicode 🫶🏾';

    expect(decryptToken(encryptToken(value, KEY), KEY)).toBe(value);
  });

  it('refuses a ciphertext encrypted under another key', () => {
    const other = randomBytes(32);

    expect(() => decryptToken(encryptToken(secret, KEY), other)).toThrow();
  });

  it('refuses a tampered ciphertext rather than returning something else', () => {
    // This is the reason for GCM over CBC: authentication, not just secrecy.
    const raw = Buffer.from(encryptToken(secret, KEY), 'base64');
    raw[raw.length - 1] ^= 0xff;

    expect(() => decryptToken(raw.toString('base64'), KEY)).toThrow();
  });

  it('refuses a tampered auth tag', () => {
    const raw = Buffer.from(encryptToken(secret, KEY), 'base64');
    raw[13] ^= 0xff;

    expect(() => decryptToken(raw.toString('base64'), KEY)).toThrow();
  });

  it('rejects a truncated payload', () => {
    expect(() => decryptToken(Buffer.alloc(8).toString('base64'), KEY)).toThrow(
      /malformed/,
    );
  });
});

describe('safeEquals', () => {
  it('is true for identical strings', () => {
    expect(safeEquals('abc123', 'abc123')).toBe(true);
  });

  it('is false for different strings of equal length', () => {
    expect(safeEquals('abc123', 'abc124')).toBe(false);
  });

  it('is false for different lengths without throwing', () => {
    expect(safeEquals('abc', 'abcdef')).toBe(false);
  });
});
