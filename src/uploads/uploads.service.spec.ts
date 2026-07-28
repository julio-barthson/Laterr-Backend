import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { MAX_AVATAR_BYTES, UploadsService } from './uploads.service';

/**
 * Presigning is a local computation — the AWS SDK derives the signature from the
 * credentials without contacting R2 — so the whole thing is testable with fake
 * credentials and no network.
 *
 * That matters because the signature is the security boundary: it is what stops
 * a browser holding an upload URL from writing anywhere it likes in the bucket.
 */

const ACTOR = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const R2_ENV: Record<string, string> = {
  R2_ACCOUNT_ID: 'acct123',
  R2_ACCESS_KEY_ID: 'AKIAFAKE',
  R2_SECRET_ACCESS_KEY: 'secret-not-real',
  R2_BUCKET: 'laterr-test',
  R2_PUBLIC_URL: 'https://cdn.laterr.test',
};

function makeService(env: Record<string, string> = R2_ENV) {
  const config = {
    get: (key: string) => env[key],
  } as unknown as ConfigService;

  return new UploadsService(config);
}

describe('UploadsService', () => {
  describe('when R2 is not configured', () => {
    it('reports itself unconfigured rather than throwing at construction', () => {
      // The app has to boot without R2, so the constructor must not fail.
      expect(makeService({}).configured).toBe(false);
    });

    it('treats a partial configuration as unconfigured', () => {
      const partial = { ...R2_ENV };
      delete partial.R2_PUBLIC_URL;

      // Without a public URL there is nowhere to serve the object from, so a
      // signed upload would succeed and then be unreachable.
      expect(makeService(partial).configured).toBe(false);
    });

    it('answers 503 rather than signing with missing credentials', async () => {
      await expect(
        makeService({}).presignAvatar(ACTOR, 'image/png', 1024),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('still rejects a bad request as a bad request', async () => {
      // Validation before the configuration check, so a client gets the
      // actionable error rather than a misleading "not configured".
      await expect(
        makeService({}).presignAvatar(ACTOR, 'application/pdf', 1024),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('input validation', () => {
    it.each([
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/gif',
      'image/avif',
    ])('accepts %s', async (type) => {
      await expect(
        makeService().presignAvatar(ACTOR, type, 1024),
      ).resolves.toBeDefined();
    });

    it.each([
      ['application/pdf', 'a document'],
      ['text/html', 'markup'],
      ['application/x-msdownload', 'an executable'],
      // SVG is an image but can carry script, and it would be served from the
      // same origin as the avatars.
      ['image/svg+xml', 'SVG'],
      ['', 'a missing type'],
    ])('rejects %s (%s)', async (type) => {
      await expect(
        makeService().presignAvatar(ACTOR, type, 1024),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([
      [0, 'zero bytes'],
      [-1, 'a negative length'],
      [MAX_AVATAR_BYTES + 1, 'one byte over the cap'],
    ])('rejects %s (%s)', async (length) => {
      await expect(
        makeService().presignAvatar(ACTOR, 'image/png', length),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('accepts exactly the cap', async () => {
      await expect(
        makeService().presignAvatar(ACTOR, 'image/png', MAX_AVATAR_BYTES),
      ).resolves.toBeDefined();
    });
  });

  describe('the signed URL', () => {
    it('namespaces the key under the calling user', async () => {
      const { key } = await makeService().presignAvatar(
        ACTOR,
        'image/png',
        1024,
      );

      expect(key.startsWith(`avatars/${ACTOR}/`)).toBe(true);
      expect(key.endsWith('.png')).toBe(true);
    });

    it('gives two users disjoint prefixes', async () => {
      const service = makeService();

      const mine = await service.presignAvatar(ACTOR, 'image/png', 1024);
      const theirs = await service.presignAvatar(OTHER, 'image/png', 1024);

      expect(mine.key).not.toEqual(theirs.key);
      expect(mine.key).not.toContain(OTHER);
      expect(theirs.key).not.toContain(ACTOR);
    });

    it('never reuses a key, so a replaced photo cannot be served from cache', async () => {
      const service = makeService();

      const first = await service.presignAvatar(ACTOR, 'image/png', 1024);
      const second = await service.presignAvatar(ACTOR, 'image/png', 1024);

      expect(first.key).not.toEqual(second.key);
    });

    it('picks the extension from the content type, not from a filename', async () => {
      const service = makeService();

      const jpeg = await service.presignAvatar(ACTOR, 'image/jpeg', 1024);
      const webp = await service.presignAvatar(ACTOR, 'image/webp', 1024);

      expect(jpeg.key).toMatch(/\.jpg$/);
      expect(webp.key).toMatch(/\.webp$/);
    });

    it('signs against the R2 endpoint and bucket', async () => {
      const { uploadUrl } = await makeService().presignAvatar(
        ACTOR,
        'image/png',
        1024,
      );

      const url = new URL(uploadUrl);

      // Virtual-hosted style: the bucket is a subdomain, not a path segment.
      expect(url.host).toBe('laterr-test.acct123.r2.cloudflarestorage.com');
      expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
    });

    it('does not attach a checksum computed over an empty body', async () => {
      const { uploadUrl } = await makeService().presignAvatar(
        ACTOR,
        'image/png',
        1024,
      );

      // The SDK defaults to CRC32, computed at signing time when there is no
      // body yet. R2 would then reject the real upload for not matching it.
      expect(uploadUrl).not.toContain('x-amz-checksum');
    });

    it('binds the content type and length into the signature', async () => {
      const { uploadUrl } = await makeService().presignAvatar(
        ACTOR,
        'image/png',
        2048,
      );

      // These are the headers R2 will require the PUT to reproduce. Without them
      // in the signed set, a holder of the URL could upload anything of any size.
      const signed =
        new URL(uploadUrl).searchParams.get('X-Amz-SignedHeaders') ?? '';

      expect(signed).toContain('content-type');
      expect(signed).toContain('content-length');
    });

    it('expires, so a leaked URL is not a permanent write grant', async () => {
      const { uploadUrl, expiresIn } = await makeService().presignAvatar(
        ACTOR,
        'image/png',
        1024,
      );

      expect(expiresIn).toBeGreaterThan(0);
      expect(expiresIn).toBeLessThanOrEqual(900);
      expect(new URL(uploadUrl).searchParams.get('X-Amz-Expires')).toBe(
        String(expiresIn),
      );
    });

    it('returns a public URL on the CDN host, not the credentialed S3 host', async () => {
      const { publicUrl, key } = await makeService().presignAvatar(
        ACTOR,
        'image/png',
        1024,
      );

      expect(publicUrl).toBe(`https://cdn.laterr.test/${key}`);
      expect(publicUrl).not.toContain('r2.cloudflarestorage.com');
    });

    it('tolerates a trailing slash on the configured public URL', async () => {
      const service = makeService({
        ...R2_ENV,
        R2_PUBLIC_URL: 'https://cdn.laterr.test/',
      });

      const { publicUrl } = await service.presignAvatar(
        ACTOR,
        'image/png',
        1024,
      );

      expect(publicUrl).not.toContain('//avatars');
    });
  });

  describe('deleting an old avatar', () => {
    /** Captures what would be sent without touching the network. */
    function withCapturedSend(service: UploadsService) {
      const sent: unknown[] = [];

      (service as unknown as { client: { send: unknown } }).client = {
        send: (command: unknown) => {
          sent.push(command);
          return Promise.resolve({});
        },
      };

      return sent;
    }

    it("deletes an object under the caller's own prefix", async () => {
      const service = makeService();
      const sent = withCapturedSend(service);

      await service.deleteAvatar(
        ACTOR,
        `https://cdn.laterr.test/avatars/${ACTOR}/abc.png`,
      );

      expect(sent).toHaveLength(1);
    });

    // The important one: the URL reaching this method comes from a database row,
    // but the prefix check means even a tampered row cannot delete elsewhere.
    it('refuses a key belonging to another user', async () => {
      const service = makeService();
      const sent = withCapturedSend(service);

      await service.deleteAvatar(
        ACTOR,
        `https://cdn.laterr.test/avatars/${OTHER}/abc.png`,
      );

      expect(sent).toHaveLength(0);
    });

    it('refuses a key outside the avatars prefix entirely', async () => {
      const service = makeService();
      const sent = withCapturedSend(service);

      await service.deleteAvatar(
        ACTOR,
        'https://cdn.laterr.test/backups/database.sql',
      );

      expect(sent).toHaveLength(0);
    });

    it('ignores a URL from a different host', async () => {
      const service = makeService();
      const sent = withCapturedSend(service);

      await service.deleteAvatar(
        ACTOR,
        `https://evil.test/avatars/${ACTOR}/abc.png`,
      );

      expect(sent).toHaveLength(0);
    });

    it('does not throw when a delete fails', async () => {
      const service = makeService();

      (service as unknown as { client: { send: unknown } }).client = {
        send: () => Promise.reject(new Error('R2 unavailable')),
      };

      // The profile row is the source of truth; a storage failure must not fail
      // the update that triggered it.
      await expect(
        service.deleteAvatar(
          ACTOR,
          `https://cdn.laterr.test/avatars/${ACTOR}/abc.png`,
        ),
      ).resolves.toBeUndefined();
    });

    it('does nothing at all when R2 is unconfigured', async () => {
      await expect(
        makeService({}).deleteAvatar(ACTOR, 'https://cdn.laterr.test/x.png'),
      ).resolves.toBeUndefined();
    });
  });
});
