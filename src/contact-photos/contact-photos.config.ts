import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ContactChannel } from '../../generated/prisma/enums';

// Channels whose profile photo Meta can give through the official User Profile API.
// WhatsApp is not one of them: the Cloud API never returns a profile picture.
export const PHOTO_CHANNELS = ['INSTAGRAM', 'FACEBOOK'] as const;
export type PhotoChannel = (typeof PHOTO_CHANNELS)[number];

// Off by default. Messenger is opt-in: without "Business Asset User Profile Access" Meta
// answers every PSID lookup with error 100/33 (verified on 11/11/2026), so it would only
// spend calls until the app passes App Review.
@Injectable()
export class ContactPhotosConfig {
  readonly enabled: boolean;
  readonly channels: readonly PhotoChannel[];
  // Only customers who wrote within this many days are looked up or refreshed.
  readonly activeDays: number;
  // Meta lookups per minute across channels.
  readonly perMinute: number;
  readonly tickMs = 5000;
  constructor(config: ConfigService) {
    const value = (key: string) => {
      const raw = config.get<string | number | boolean>(key);
      const text = raw === undefined || raw === null ? '' : String(raw).trim();
      return text || undefined;
    };
    const flag = value('CONTACT_PHOTOS_ENABLED') ?? 'false';
    if (!['true', 'false'].includes(flag))
      throw new Error('CONTACT_PHOTOS_ENABLED debe ser true o false');
    this.enabled = flag === 'true';
    const integer = (
      key: string,
      fallback: number,
      min: number,
      max: number,
    ) => {
      const raw = value(key);
      if (raw === undefined || !this.enabled) return fallback;
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max)
        throw new Error(`${key} fuera de rango`);
      return parsed;
    };
    this.activeDays = integer('CONTACT_PHOTOS_ACTIVE_DAYS', 30, 1, 365);
    this.perMinute = integer('CONTACT_PHOTOS_PER_MINUTE', 20, 1, 120);
    const channels = (value('CONTACT_PHOTOS_CHANNELS') ?? 'INSTAGRAM')
      .split(',')
      .map((channel) => channel.trim().toUpperCase())
      .filter(Boolean);
    if (
      this.enabled &&
      !channels.every((channel) =>
        (PHOTO_CHANNELS as readonly string[]).includes(channel),
      )
    )
      throw new Error(
        `CONTACT_PHOTOS_CHANNELS solo admite ${PHOTO_CHANNELS.join(', ')}`,
      );
    this.channels = [...new Set(channels)] as PhotoChannel[];
  }
  isPhotoChannel(channel: ContactChannel): channel is PhotoChannel {
    return (this.channels as readonly string[]).includes(channel);
  }
}
