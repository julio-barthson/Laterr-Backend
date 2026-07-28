import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomBytes } from 'node:crypto';

import { isR2Configured } from '../config/env.validation';

/** Image types accepted for an avatar, mapped to the extension used in the key. */
const ALLOWED_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

/** 5 MB. An avatar has no business being larger, and the limit is signed in. */
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

/** How long a presigned PUT stays valid. Long enough to upload, short enough to matter. */
const URL_TTL_SECONDS = 300;

export interface PresignedUpload {
  /** PUT the bytes here, with exactly the Content-Type that was requested. */
  uploadUrl: string;
  /** Where the object will be readable once the PUT succeeds. */
  publicUrl: string;
  key: string;
  expiresIn: number;
}

/**
 * Presigned uploads to Cloudflare R2.
 *
 * Presigned PUT rather than proxying the bytes through the API: an avatar would
 * otherwise occupy a Node process for the whole upload, and R2 is a better place
 * to terminate that than a request handler.
 *
 * The trade is that the browser talks to R2 directly, so the *signature* has to
 * carry the constraints — see `presignAvatar`. A signed URL that did not pin the
 * content type and length would let a caller upload anything of any size to the
 * bucket.
 *
 * The original had no upload path at all: `avatar_url` was a column it only ever
 * read. This is new work, per the brief's "for image upload, use cloudflare".
 */
@Injectable()
export class UploadsService {
  private readonly logger = new Logger(UploadsService.name);
  private readonly client: S3Client | null;
  private readonly bucket: string;
  private readonly publicBase: string;

  constructor(private readonly config: ConfigService) {
    const accountId = this.config.get<string>('R2_ACCOUNT_ID');
    const accessKeyId = this.config.get<string>('R2_ACCESS_KEY_ID');
    const secretAccessKey = this.config.get<string>('R2_SECRET_ACCESS_KEY');

    this.bucket = this.config.get<string>('R2_BUCKET') ?? '';
    this.publicBase = (this.config.get<string>('R2_PUBLIC_URL') ?? '').replace(
      /\/$/,
      '',
    );

    const configured = isR2Configured({
      R2_ACCOUNT_ID: accountId,
      R2_ACCESS_KEY_ID: accessKeyId,
      R2_SECRET_ACCESS_KEY: secretAccessKey,
      R2_BUCKET: this.bucket,
      R2_PUBLIC_URL: this.publicBase,
    });

    this.client = configured
      ? new S3Client({
          // R2 is S3-compatible but has no regions; 'auto' is what it expects.
          region: 'auto',
          endpoint: `https://${accountId!}.r2.cloudflarestorage.com`,
          credentials: {
            accessKeyId: accessKeyId!,
            secretAccessKey: secretAccessKey!,
          },
          // Without this the SDK adds `x-amz-checksum-crc32` to the presigned
          // URL, computed over the *empty* body it has at signing time. The
          // browser then PUTs real bytes, R2 checks them against that checksum,
          // and rejects every upload. WHEN_REQUIRED omits it for operations
          // that do not need one.
          requestChecksumCalculation: 'WHEN_REQUIRED',
        })
      : null;

    if (!this.client) {
      this.logger.warn(
        'Cloudflare R2 is not configured — uploads will answer 503.',
      );
    }
  }

  get configured(): boolean {
    return this.client !== null;
  }

  private require(): S3Client {
    if (!this.client) {
      throw new ServiceUnavailableException(
        'Image uploads are not configured on this deployment.',
      );
    }

    return this.client;
  }

  /**
   * Signs a one-off PUT for the caller's own avatar.
   *
   * Three things make the signature safe to hand to a browser:
   *
   *  - the key is built here and includes the caller's user id, so the URL
   *    cannot be pointed at another user's object;
   *  - `ContentType` and `ContentLength` are part of what is signed, so the
   *    upload must match the type and exact size that were declared — a client
   *    that lies about either gets a signature mismatch from R2;
   *  - the random suffix means a new avatar is a new object, which sidesteps CDN
   *    caching on a reused URL.
   *
   * Note the size is *declared* by the client and then bound into the signature.
   * That is not the client being trusted: whatever it declares is checked against
   * the cap here, and R2 then enforces that the body matches it exactly.
   */
  async presignAvatar(
    actorId: string,
    contentType: string,
    contentLength: number,
  ): Promise<PresignedUpload> {
    const extension = ALLOWED_TYPES[contentType];

    if (!extension) {
      throw new BadRequestException(
        `Unsupported image type. Use one of: ${Object.keys(ALLOWED_TYPES).join(', ')}`,
      );
    }

    if (contentLength <= 0 || contentLength > MAX_AVATAR_BYTES) {
      throw new BadRequestException(
        `Images must be between 1 byte and ${MAX_AVATAR_BYTES / (1024 * 1024)} MB.`,
      );
    }

    const key = `avatars/${actorId}/${randomBytes(8).toString('hex')}.${extension}`;

    const uploadUrl = await getSignedUrl(
      this.require(),
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: contentLength,
      }),
      {
        expiresIn: URL_TTL_SECONDS,
        // Both must be named explicitly. The presigner's default signs only
        // `host` plus whatever it cannot hoist into the query string, which
        // left `content-type` unsigned — a holder of the URL could then upload
        // `text/html` at the declared length, and anything served from the
        // bucket's domain would execute it. Verified by a test asserting both
        // appear in X-Amz-SignedHeaders.
        signableHeaders: new Set(['content-type', 'content-length']),
      },
    );

    return {
      uploadUrl,
      publicUrl: `${this.publicBase}/${key}`,
      key,
      expiresIn: URL_TTL_SECONDS,
    };
  }

  /**
   * Deletes a previous avatar object.
   *
   * Best-effort and never fatal: the profile row is the source of truth, so a
   * failed delete leaves an orphaned object rather than a user stuck with an
   * avatar they cannot change.
   *
   * The prefix check is the security boundary — a caller cannot pass a key
   * belonging to someone else, because the only keys that will be deleted are
   * ones under this user's own prefix.
   */
  async deleteAvatar(actorId: string, publicUrl: string): Promise<void> {
    if (!this.client || !publicUrl.startsWith(`${this.publicBase}/`)) {
      return;
    }

    const key = publicUrl.slice(this.publicBase.length + 1);

    if (!key.startsWith(`avatars/${actorId}/`)) {
      this.logger.warn(
        `Refusing to delete ${key}: outside the caller's own prefix.`,
      );
      return;
    }

    try {
      await this.client.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
      );
    } catch (error) {
      this.logger.warn(
        `Could not delete old avatar ${key}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
