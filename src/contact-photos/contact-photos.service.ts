import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import {
  ContactPhotosConfig,
  type PhotoChannel,
} from './contact-photos.config';
import { MetaProfileClient, type ProfileLookup } from './meta-profile.client';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
// Refresh a photo this long before Meta's URL expires.
const REFRESH_MARGIN = 12 * HOUR;
// No photo, or no permission: ask again only after a week (and only if the customer writes).
const QUIET_PERIOD = 7 * DAY;
const MAX_ATTEMPTS = 5;
const LEASE_MS = 60 * 1000;
const DISCOVER_BATCH = 50;

interface Identity {
  customerId: string;
  channel: PhotoChannel;
  providerAccountId: string;
  externalContactId: string;
}

// Keeps the Meta profile photo of Instagram (and, opt-in, Messenger) customers. It runs on
// its own timer, apart from the webhooks, the message workers, Samanta and reservations:
// a slow or failing Meta call never delays a message. Every lookup is leased per customer,
// so concurrent ticks or instances never ask Meta twice for the same identity.
@Injectable()
export class ContactPhotosService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ContactPhotosService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  // Channel paused after a rate limit, until this time (ms).
  private readonly pausedUntil = new Map<PhotoChannel, number>();
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ContactPhotosConfig,
    private readonly client: MetaProfileClient,
  ) {}
  onModuleInit() {
    if (!this.config.enabled) return;
    this.logger.log(
      JSON.stringify({
        code: 'CONTACT_PHOTOS_MODE',
        channels: this.config.channels.filter((channel) =>
          this.client.accountId(channel),
        ),
        perMinute: this.config.perMinute,
        activeDays: this.config.activeDays,
      }),
    );
    this.timer = setInterval(() => this.tick(), this.config.tickMs);
    this.timer.unref();
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }
  private tick() {
    if (this.running) return;
    this.running = this.runOnce()
      .then(() => undefined)
      .catch(() =>
        this.logger.warn(
          JSON.stringify({ code: 'CONTACT_PHOTOS_UNAVAILABLE' }),
        ),
      )
      .finally(() => {
        this.running = undefined;
      });
  }

  // One pass: clear expired URLs, register new active identities, then look up the due
  // ones within the per-minute budget. Returns how many Meta calls it made.
  async runOnce(now = new Date()): Promise<number> {
    if (!this.config.enabled) return 0;
    await this.expire(now);
    const channels = this.config.channels.filter(
      (channel) =>
        this.client.accountId(channel) &&
        (this.pausedUntil.get(channel) ?? 0) <= now.getTime(),
    );
    if (!channels.length) return 0;
    await this.discover(channels, now);
    const budget = Math.max(
      1,
      Math.round((this.config.perMinute * this.config.tickMs) / 60000),
    );
    const due = await this.prisma.contactProfilePhoto.findMany({
      where: {
        channel: { in: channels },
        nextSyncAt: { lte: now },
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
        customer: { lastContactAt: { gte: this.activeSince(now) } },
      },
      orderBy: [{ nextSyncAt: 'asc' }, { customerId: 'asc' }],
      take: budget,
      select: {
        customerId: true,
        channel: true,
        providerAccountId: true,
        externalContactId: true,
      },
    });
    const outcomes: Record<string, number> = {};
    let calls = 0;
    for (const row of due as Identity[]) {
      if ((this.pausedUntil.get(row.channel) ?? 0) > now.getTime()) continue;
      const kind = await this.sync(row, now);
      if (!kind) continue;
      calls++;
      outcomes[kind] = (outcomes[kind] ?? 0) + 1;
    }
    // Counts only: identifiers and names are personal data.
    if (calls)
      this.logger.log(
        JSON.stringify({ code: 'CONTACT_PHOTOS_SYNC', calls, ...outcomes }),
      );
    return calls;
  }

  private activeSince(now: Date) {
    return new Date(now.getTime() - this.config.activeDays * DAY);
  }

  // A Meta CDN URL stops working at its expiry: it is not kept past it (and the API never
  // returns it), so the CRM shows initials until the customer writes again.
  private expire(now: Date) {
    return this.prisma.contactProfilePhoto.updateMany({
      where: { status: 'AVAILABLE', expiresAt: { lte: now } },
      data: { status: 'EXPIRED', url: null, nextSyncAt: now },
    });
  }

  // Active provider identities of the configured accounts that have no row yet. Idempotent:
  // the primary key and the identity key make concurrent passes insert each one once.
  private async discover(channels: PhotoChannel[], now: Date) {
    for (const channel of channels) {
      const accountId = this.client.accountId(channel)!;
      const customers = await this.prisma.customer.findMany({
        where: {
          sourceChannel: channel,
          providerAccountId: accountId,
          externalContactId: { not: null },
          lastContactAt: { gte: this.activeSince(now) },
          profilePhoto: { is: null },
        },
        orderBy: { lastContactAt: 'desc' },
        take: DISCOVER_BATCH,
        select: { id: true, externalContactId: true },
      });
      if (customers.length)
        await this.prisma.contactProfilePhoto.createMany({
          data: customers.map((customer) => ({
            customerId: customer.id,
            channel,
            providerAccountId: accountId,
            externalContactId: customer.externalContactId!,
            nextSyncAt: now,
          })),
          skipDuplicates: true,
        });
    }
  }

  private async sync(row: Identity, now: Date): Promise<string | null> {
    const claimed = await this.prisma.contactProfilePhoto.updateMany({
      where: {
        customerId: row.customerId,
        nextSyncAt: { lte: now },
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
      },
      data: { leaseUntil: new Date(now.getTime() + LEASE_MS) },
    });
    if (!claimed.count) return null;
    // The photo belongs to the identity, not to whoever holds the customer row now.
    const customer = await this.prisma.customer.findUnique({
      where: { id: row.customerId },
      select: {
        sourceChannel: true,
        providerAccountId: true,
        externalContactId: true,
      },
    });
    if (
      !customer ||
      customer.sourceChannel !== row.channel ||
      customer.providerAccountId !== row.providerAccountId ||
      customer.externalContactId !== row.externalContactId ||
      this.client.accountId(row.channel) !== row.providerAccountId
    ) {
      await this.prisma.contactProfilePhoto.deleteMany({
        where: { customerId: row.customerId },
      });
      return null;
    }
    const result = await this.client.lookup(
      row.channel,
      row.externalContactId,
      now,
    );
    const data = await this.outcome(row, result, now);
    // Written only for the identity that was looked up.
    await this.prisma.contactProfilePhoto.updateMany({
      where: {
        customerId: row.customerId,
        externalContactId: row.externalContactId,
      },
      data: { ...data, leaseUntil: null },
    });
    if (result.kind === 'unavailable' || result.kind === 'rate-limited')
      this.logger.warn(
        JSON.stringify({
          code: 'CONTACT_PHOTO_LOOKUP_FAILED',
          channel: row.channel,
          kind: result.kind,
          errorCode: result.errorCode,
        }),
      );
    return result.kind;
  }

  private async outcome(
    row: Identity,
    result: ProfileLookup,
    now: Date,
  ): Promise<Prisma.ContactProfilePhotoUpdateManyMutationInput> {
    switch (result.kind) {
      case 'photo':
        return {
          status: 'AVAILABLE',
          url: result.url,
          expiresAt: result.expiresAt,
          errorCode: null,
          attempts: 0,
          fetchedAt: now,
          nextSyncAt: new Date(
            Math.max(
              now.getTime() + HOUR,
              result.expiresAt.getTime() - REFRESH_MARGIN,
            ),
          ),
        };
      case 'no-photo':
      case 'unavailable':
        return {
          status: result.kind === 'no-photo' ? 'NO_PHOTO' : 'UNAVAILABLE',
          url: null,
          expiresAt: null,
          errorCode: result.kind === 'no-photo' ? null : result.errorCode,
          attempts: 0,
          fetchedAt: now,
          nextSyncAt: new Date(now.getTime() + QUIET_PERIOD),
        };
      case 'rate-limited':
        this.pausedUntil.set(row.channel, now.getTime() + result.retryAfterMs);
        // The current photo, if any, stays: it is still valid until it expires.
        return {
          errorCode: result.errorCode,
          nextSyncAt: new Date(now.getTime() + result.retryAfterMs),
        };
      case 'transient': {
        const current = await this.prisma.contactProfilePhoto.findUnique({
          where: { customerId: row.customerId },
          select: { attempts: true, status: true },
        });
        const attempts = (current?.attempts ?? 0) + 1;
        if (attempts < MAX_ATTEMPTS)
          return {
            attempts,
            errorCode: result.errorCode,
            nextSyncAt: new Date(
              now.getTime() + Math.min(6 * HOUR, 60000 * 4 ** (attempts - 1)),
            ),
          };
        // Gives up for a day; a still-valid photo is kept until it expires.
        return {
          attempts: 0,
          errorCode: result.errorCode,
          ...(current?.status === 'AVAILABLE' ? {} : { status: 'FAILED' }),
          nextSyncAt: new Date(now.getTime() + DAY),
        };
      }
    }
  }
}
