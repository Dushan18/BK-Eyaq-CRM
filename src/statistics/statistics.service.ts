import { Injectable } from '@nestjs/common';
import {
  ContactChannel,
  ReservationRequestStatus,
} from '../../generated/prisma/enums';
import { PrismaService } from '../database/prisma.service';
import {
  periodWindow,
  type PeriodWindow,
  type StatisticsPeriod,
} from './statistics-period';

// Aggregates for the statistics screen (M12). Everything is counted in PostgreSQL over
// the period computed in the restaurant's time zone; no customer data is returned.
//
// Dates used by each metric (never mixed):
// - Reservations: createdAt of the reservation, i.e. when it was confirmed (approving a
//   request or creating it in the CRM creates it as CONFIRMED). Cancelled ones are left out.
// - Requests: createdAt of the request.
// - Samanta replies: createdAt of the message she sent (the outbound message of the draft).
// - Handoffs: assistantPausedAt of the conversation.

const MAX_SERVICES = 5;
const DECIDED = new Set<ReservationRequestStatus>([
  ReservationRequestStatus.ACCEPTED,
  ReservationRequestStatus.REJECTED,
  ReservationRequestStatus.CANCELLED,
]);

interface CountRow {
  key: string;
  count: number;
}

export interface SeriesPoint {
  key: string;
  start: string;
  count: number;
}

export interface ChannelCount {
  channel: ContactChannel;
  count: number;
}

@Injectable()
export class StatisticsService {
  constructor(private readonly prisma: PrismaService) {}

  async reservations(period: StatisticsPeriod, now = new Date()) {
    const w = periodWindow(period, now, await this.timeZone());
    const current = { gte: w.start, lt: w.end };
    const previous = { gte: w.previousStart, lt: w.previousEnd };
    const confirmed = { status: { not: 'CANCELLED' as const } };

    const [
      total,
      previousTotal,
      seriesRows,
      channelRows,
      requests,
      previousRequests,
      statusGroups,
      serviceGroups,
    ] = await Promise.all([
      this.prisma.reservation.count({
        where: { createdAt: current, ...confirmed },
      }),
      this.prisma.reservation.count({
        where: { createdAt: previous, ...confirmed },
      }),
      this.prisma.$queryRaw<CountRow[]>`
        SELECT to_char(r."createdAt" AT TIME ZONE ${w.timeZone}, ${keyFormat(w)}) AS key,
               count(*)::int AS count
          FROM reservations r
         WHERE r."createdAt" >= ${w.start} AND r."createdAt" < ${w.end}
           AND r.status <> 'CANCELLED'
         GROUP BY 1`,
      // Channel of a reservation: the one its request came from; a reservation created in
      // the CRM without a request takes the customer's source channel.
      this.prisma.$queryRaw<CountRow[]>`
        SELECT COALESCE(rr."sourceChannel", c."sourceChannel")::text AS key,
               count(*)::int AS count
          FROM reservations r
          JOIN customers c ON c.id = r."customerId"
          LEFT JOIN reservation_requests rr ON rr.id = r."reservationRequestId"
         WHERE r."createdAt" >= ${w.start} AND r."createdAt" < ${w.end}
           AND r.status <> 'CANCELLED'
         GROUP BY 1`,
      this.prisma.reservationRequest.count({ where: { createdAt: current } }),
      this.prisma.reservationRequest.count({ where: { createdAt: previous } }),
      this.prisma.reservationRequest.groupBy({
        by: ['status'],
        where: { createdAt: current },
        _count: { _all: true },
      }),
      this.prisma.reservationRequest.groupBy({
        by: ['commercialItemId'],
        where: { createdAt: current },
        _count: { _all: true },
      }),
    ]);

    const byStatus = new Map(
      statusGroups.map((g) => [g.status, g._count._all]),
    );
    const status = (s: ReservationRequestStatus) => byStatus.get(s) ?? 0;
    // Pending = no final decision yet: everything but accepted, rejected and cancelled.
    // MODIFICATION_REQUESTED counts as pending (the owner proposed a change and the team
    // still has to settle it); it is also reported on its own.
    const pending = statusGroups
      .filter((g) => !DECIDED.has(g.status))
      .reduce((sum, g) => sum + g._count._all, 0);

    const withService = serviceGroups.filter((g) => g.commercialItemId);
    const top = withService
      .sort((a, b) => b._count._all - a._count._all)
      .slice(0, MAX_SERVICES);
    const items = top.length
      ? await this.prisma.commercialItem.findMany({
          where: { id: { in: top.map((g) => g.commercialItemId!) } },
          select: { id: true, nameEs: true, nameEn: true },
        })
      : [];
    const names = new Map(items.map((i) => [i.id, i.nameEs ?? i.nameEn]));

    return {
      ...periodInfo(w),
      reservations: {
        total,
        previousTotal,
        series: series(w, seriesRows),
        byChannel: channels(channelRows),
      },
      requests: {
        total: requests,
        previousTotal: previousRequests,
        approvals: {
          accepted: status(ReservationRequestStatus.ACCEPTED),
          rejected: status(ReservationRequestStatus.REJECTED),
          pending,
          modificationRequested: status(
            ReservationRequestStatus.MODIFICATION_REQUESTED,
          ),
          cancelled: status(ReservationRequestStatus.CANCELLED),
        },
        services: {
          top: top.map((g) => ({
            commercialItemId: g.commercialItemId!,
            name: names.get(g.commercialItemId!) ?? null,
            count: g._count._all,
          })),
          withService: withService.reduce((sum, g) => sum + g._count._all, 0),
          withoutService:
            serviceGroups.find((g) => g.commercialItemId === null)?._count
              ._all ?? 0,
        },
      },
    };
  }

  async samanta(period: StatisticsPeriod, now = new Date()) {
    const w = periodWindow(period, now, await this.timeZone());
    const sentIn = (range: { gte: Date; lt: Date }) => ({
      outboundMessageId: { not: null },
      outboundMessage: { createdAt: range },
    });
    const current = { gte: w.start, lt: w.end };
    const previous = { gte: w.previousStart, lt: w.previousEnd };

    const [
      replies,
      previousReplies,
      conversations,
      previousConversations,
      generated,
      previousGenerated,
      handoffs,
      previousHandoffs,
      seriesRows,
      channelRows,
    ] = await Promise.all([
      this.prisma.samantaDraft.count({ where: sentIn(current) }),
      this.prisma.samantaDraft.count({ where: sentIn(previous) }),
      this.prisma.samantaDraft.groupBy({
        by: ['conversationId'],
        where: sentIn(current),
      }),
      this.prisma.samantaDraft.groupBy({
        by: ['conversationId'],
        where: sentIn(previous),
      }),
      // Requests Samanta created when the customer confirmed her summary (M8.2).
      this.prisma.reservationRequest.count({
        where: { createdAt: current, samantaProposal: { isNot: null } },
      }),
      this.prisma.reservationRequest.count({
        where: { createdAt: previous, samantaProposal: { isNot: null } },
      }),
      // Only the current state is stored: a conversation she handed off and that was
      // later given back to her is no longer counted.
      this.prisma.conversation.count({
        where: {
          assistantPauseReason: 'SAMANTA_HANDOFF',
          assistantPausedAt: current,
        },
      }),
      this.prisma.conversation.count({
        where: {
          assistantPauseReason: 'SAMANTA_HANDOFF',
          assistantPausedAt: previous,
        },
      }),
      this.prisma.$queryRaw<CountRow[]>`
        SELECT to_char(m."createdAt" AT TIME ZONE ${w.timeZone}, ${keyFormat(w)}) AS key,
               count(*)::int AS count
          FROM samanta_drafts d
          JOIN messages m ON m.id = d."outboundMessageId"
         WHERE m."createdAt" >= ${w.start} AND m."createdAt" < ${w.end}
         GROUP BY 1`,
      this.prisma.$queryRaw<CountRow[]>`
        SELECT c.channel::text AS key, count(DISTINCT d."conversationId")::int AS count
          FROM samanta_drafts d
          JOIN messages m ON m.id = d."outboundMessageId"
          JOIN conversations c ON c.id = d."conversationId"
         WHERE m."createdAt" >= ${w.start} AND m."createdAt" < ${w.end}
         GROUP BY 1`,
    ]);

    return {
      ...periodInfo(w),
      replies: {
        total: replies,
        previousTotal: previousReplies,
        series: series(w, seriesRows),
      },
      conversations: {
        total: conversations.length,
        previousTotal: previousConversations.length,
        byChannel: channels(channelRows),
      },
      generatedRequests: { total: generated, previousTotal: previousGenerated },
      handoffs: { total: handoffs, previousTotal: previousHandoffs },
      // There is no reliable record of a conversation solved without a person yet.
      resolvedWithoutHuman: null,
    };
  }

  private async timeZone(): Promise<string> {
    const config = await this.prisma.restaurantConfig.findUnique({
      where: { scope: 'GLOBAL' },
      select: { timeZone: true },
    });
    return config?.timeZone ?? 'America/Lima';
  }
}

const keyFormat = (w: PeriodWindow) =>
  w.unit === 'hour' ? 'YYYY-MM-DD HH24' : 'YYYY-MM-DD';

function periodInfo(w: PeriodWindow) {
  return {
    period: w.period,
    timeZone: w.timeZone,
    unit: w.unit,
    from: w.start.toISOString(),
    to: w.end.toISOString(),
    previousFrom: w.previousStart.toISOString(),
    previousTo: w.previousEnd.toISOString(),
  };
}

// Every bucket of the period, with 0 where nothing happened.
function series(w: PeriodWindow, rows: CountRow[]): SeriesPoint[] {
  const counts = new Map(rows.map((r) => [r.key, r.count]));
  return w.buckets.map((b) => ({
    key: b.key,
    start: b.start.toISOString(),
    count: counts.get(b.key) ?? 0,
  }));
}

// Channels with at least one record, from most to least.
function channels(rows: CountRow[]): ChannelCount[] {
  return rows
    .filter((r) => r.count > 0)
    .map((r) => ({ channel: r.key as ContactChannel, count: r.count }))
    .sort((a, b) => b.count - a.count || a.channel.localeCompare(b.channel));
}
