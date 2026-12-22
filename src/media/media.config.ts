import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isAbsolute, join, resolve } from 'node:path';
import { envValue } from '../common/env-values';

export const DEFAULT_MEDIA_DIR = './uploads';
export const DEFAULT_MEDIA_PUBLIC_BASE_URL = 'http://localhost:3000/media';

// Base URL under which GET /media/* is reachable from outside (Meta downloads the photos
// it sends from here). http(s), no query or fragment; stored without the trailing slash.
export function parseMediaBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('MEDIA_PUBLIC_BASE_URL debe ser una URL http(s)');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new Error('MEDIA_PUBLIC_BASE_URL debe ser una URL http(s)');
  return url.toString().replace(/\/+$/, '');
}

// Where uploaded files live (MEDIA_DIR, a persistent volume in production) and how they
// are addressed publicly (MEDIA_PUBLIC_BASE_URL).
@Injectable()
export class MediaConfig {
  readonly dir: string;
  readonly publicBaseUrl: string;
  constructor(config: ConfigService) {
    const dir = envValue(config, 'MEDIA_DIR') ?? DEFAULT_MEDIA_DIR;
    this.dir = isAbsolute(dir) ? dir : resolve(process.cwd(), dir);
    const base = envValue(config, 'MEDIA_PUBLIC_BASE_URL');
    this.publicBaseUrl = parseMediaBaseUrl(
      base ?? DEFAULT_MEDIA_PUBLIC_BASE_URL,
    );
    // Not required to start (photos are optional), but without it uploaded photos get a
    // localhost URL Meta cannot download.
    if (!base && process.env.NODE_ENV === 'production')
      new Logger(MediaConfig.name).warn(
        JSON.stringify({ code: 'MEDIA_PUBLIC_BASE_URL_MISSING' }),
      );
  }
  get catalogDir() {
    return join(this.dir, 'catalog');
  }
  get catalogBaseUrl() {
    return `${this.publicBaseUrl}/catalog`;
  }
}
