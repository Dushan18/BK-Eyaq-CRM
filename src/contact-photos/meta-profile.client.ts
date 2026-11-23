import { Injectable } from '@nestjs/common';
import { InstagramConfig } from '../instagram/instagram.config';
import { MessengerConfig } from '../messenger/messenger.config';
import type { PhotoChannel } from './contact-photos.config';

// What a profile lookup gave, already classified for the sync service. Never carries
// Meta's error text, the token or the user's name.
export type ProfileLookup =
  | { kind: 'photo'; url: string; expiresAt: Date }
  | { kind: 'no-photo' }
  // The token cannot read this profile (permission, App Review, blocked user, gone).
  | { kind: 'unavailable'; errorCode: string }
  // Meta asks us to slow down.
  | { kind: 'rate-limited'; errorCode: string; retryAfterMs: number }
  // Worth retrying later: 5xx, timeout, network, unexpected body.
  | { kind: 'transient'; errorCode: string };

// Meta serves profile pictures from its own CDNs only.
const PHOTO_HOSTS = /(^|\.)(cdninstagram\.com|fbcdn\.net|fbsbx\.com)$/i;
// A signed CDN URL carries its expiry in "oe" (hex Unix seconds). Without it, assume a day.
const DEFAULT_TTL_MS = 24 * 3600 * 1000;
const MAX_TTL_MS = 14 * 24 * 3600 * 1000;
// Graph codes: 4, 17, 32 and 613 are rate limits; 10, 200-299 are permissions, 190 a bad
// token; 100/33 is "object does not exist, missing permission or unsupported".
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);

export function photoExpiry(url: URL, now: Date): Date {
  const oe = url.searchParams.get('oe');
  const seconds = oe && /^[0-9a-f]{1,12}$/i.test(oe) ? parseInt(oe, 16) : NaN;
  const ceiling = now.getTime() + MAX_TTL_MS;
  if (!Number.isFinite(seconds))
    return new Date(now.getTime() + DEFAULT_TTL_MS);
  return new Date(Math.min(seconds * 1000, ceiling));
}

// Pure: a Graph response (status + parsed body) to a lookup result.
export function classifyProfileResponse(
  status: number,
  body: unknown,
  externalId: string,
  now: Date,
  retryAfter?: string | null,
): ProfileLookup {
  const record =
    typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  if (status >= 200 && status < 300) {
    if (record.id !== undefined && record.id !== externalId)
      return { kind: 'transient', errorCode: 'ID_MISMATCH' };
    const raw = record.profile_pic;
    if (raw === undefined || raw === null || raw === '')
      return { kind: 'no-photo' };
    if (typeof raw !== 'string' || raw.length > 2048)
      return { kind: 'transient', errorCode: 'INVALID_PHOTO_URL' };
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return { kind: 'transient', errorCode: 'INVALID_PHOTO_URL' };
    }
    if (url.protocol !== 'https:' || !PHOTO_HOSTS.test(url.hostname))
      return { kind: 'transient', errorCode: 'INVALID_PHOTO_URL' };
    const expiresAt = photoExpiry(url, now);
    // Already expired: as good as no photo until the next lookup.
    if (expiresAt.getTime() <= now.getTime())
      return { kind: 'transient', errorCode: 'PHOTO_ALREADY_EXPIRED' };
    return { kind: 'photo', url: url.toString(), expiresAt };
  }
  const error =
    typeof record.error === 'object' && record.error !== null
      ? (record.error as Record<string, unknown>)
      : {};
  const code = typeof error.code === 'number' ? error.code : undefined;
  const subcode =
    typeof error.error_subcode === 'number' ? error.error_subcode : undefined;
  const errorCode =
    code === undefined
      ? `HTTP_${status}`
      : `META_${code}${subcode === undefined ? '' : `_${subcode}`}`;
  if (status === 429 || (code !== undefined && RATE_LIMIT_CODES.has(code))) {
    const seconds = Number(retryAfter);
    return {
      kind: 'rate-limited',
      errorCode,
      retryAfterMs:
        Number.isFinite(seconds) && seconds > 0
          ? Math.min(seconds * 1000, 3600 * 1000)
          : 15 * 60 * 1000,
    };
  }
  if (status >= 500 || status === 408) return { kind: 'transient', errorCode };
  // 400 (e.g. 100/33), 401, 403 and 404: retrying soon cannot fix a missing permission.
  return { kind: 'unavailable', errorCode };
}

@Injectable()
export class MetaProfileClient {
  constructor(
    private readonly instagram: InstagramConfig,
    private readonly messenger: MessengerConfig,
  ) {}
  // The configured account of each channel: a stored identity of another account (an old
  // page or Instagram account) is never looked up with this token.
  accountId(channel: PhotoChannel): string | null {
    if (channel === 'INSTAGRAM')
      return this.instagram.enabled && this.instagram.accessToken
        ? this.instagram.accountId
        : null;
    return this.messenger.enabled && this.messenger.accessToken
      ? this.messenger.pageId
      : null;
  }
  // Instagram API with Facebook Login and Messenger both answer the User Profile API on
  // graph.facebook.com with the token the CRM already uses to reply.
  async lookup(
    channel: PhotoChannel,
    externalId: string,
    now = new Date(),
  ): Promise<ProfileLookup> {
    const config = channel === 'INSTAGRAM' ? this.instagram : this.messenger;
    if (!/^\d{1,80}$/.test(externalId))
      return { kind: 'unavailable', errorCode: 'INVALID_ID' };
    let response: Response;
    try {
      response = await fetch(
        `https://graph.facebook.com/${config.version}/${externalId}?fields=profile_pic`,
        {
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
          headers: { Authorization: `Bearer ${config.accessToken}` },
        },
      );
    } catch (error) {
      return {
        kind: 'transient',
        errorCode:
          error instanceof Error && error.name === 'TimeoutError'
            ? 'TIMEOUT'
            : 'NETWORK',
      };
    }
    let body: unknown;
    try {
      const text = await response.text();
      body = text.length > 16384 ? undefined : (JSON.parse(text) as unknown);
    } catch {
      body = undefined;
    }
    return classifyProfileResponse(
      response.status,
      body,
      externalId,
      now,
      response.headers.get('retry-after'),
    );
  }
}
