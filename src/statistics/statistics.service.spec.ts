import type { PrismaService } from '../database/prisma.service';
import { StatisticsService } from './statistics.service';

jest.mock('../database/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

// Lunes 23/11/2026, 21:30 en Lima.
const NOW = new Date('2026-11-24T02:30:00.000Z');

function prismaMock() {
  return {
    restaurantConfig: {
      findUnique: jest.fn().mockResolvedValue({ timeZone: 'America/Lima' }),
    },
    reservation: { count: jest.fn() },
    reservationRequest: { count: jest.fn(), groupBy: jest.fn() },
    commercialItem: { findMany: jest.fn().mockResolvedValue([]) },
    samantaDraft: { count: jest.fn(), groupBy: jest.fn() },
    conversation: { count: jest.fn() },
    $queryRaw: jest.fn(),
  };
}

describe('StatisticsService', () => {
  it('reservas: totales, serie completa con ceros, canales y aprobaciones consistentes', async () => {
    const prisma = prismaMock();
    prisma.reservation.count
      .mockResolvedValueOnce(3) // periodo actual
      .mockResolvedValueOnce(2); // periodo anterior
    prisma.$queryRaw
      .mockResolvedValueOnce([
        { key: '2026-11-02', count: 2 },
        { key: '2026-11-20', count: 1 },
      ])
      .mockResolvedValueOnce([
        { key: 'WEBSITE', count: 1 },
        { key: 'WHATSAPP', count: 2 },
      ]);
    prisma.reservationRequest.count
      .mockResolvedValueOnce(7)
      .mockResolvedValueOnce(4);
    prisma.reservationRequest.groupBy
      .mockResolvedValueOnce([
        { status: 'ACCEPTED', _count: { _all: 3 } },
        { status: 'REJECTED', _count: { _all: 1 } },
        { status: 'WAITING_RESPONSE', _count: { _all: 1 } },
        { status: 'MODIFICATION_REQUESTED', _count: { _all: 1 } },
        { status: 'CANCELLED', _count: { _all: 1 } },
      ])
      .mockResolvedValueOnce([
        { commercialItemId: 'item-cena', _count: { _all: 4 } },
        { commercialItemId: null, _count: { _all: 2 } },
        { commercialItemId: 'item-almuerzo', _count: { _all: 1 } },
      ]);
    prisma.commercialItem.findMany.mockResolvedValue([
      { id: 'item-cena', nameEs: 'Cena', nameEn: 'Dinner' },
      { id: 'item-almuerzo', nameEs: null, nameEn: 'Lunch' },
    ]);

    const service = new StatisticsService(prisma as unknown as PrismaService);
    const result = await service.reservations('month', NOW);

    expect(result).toMatchObject({
      period: 'month',
      unit: 'day',
      from: '2026-11-01T05:00:00.000Z',
      to: '2026-12-01T05:00:00.000Z',
    });
    expect(result.reservations.total).toBe(3);
    expect(result.reservations.previousTotal).toBe(2);
    expect(result.reservations.series).toHaveLength(30);
    expect(
      result.reservations.series.reduce((sum, p) => sum + p.count, 0),
    ).toBe(3);
    expect(result.reservations.series[1]).toMatchObject({
      key: '2026-11-02',
      count: 2,
    });
    expect(result.reservations.byChannel).toEqual([
      { channel: 'WHATSAPP', count: 2 },
      { channel: 'WEBSITE', count: 1 },
    ]);
    // Cambio propuesto cuenta como pendiente; aprobadas + rechazadas + pendientes + canceladas = total.
    expect(result.requests.approvals).toEqual({
      accepted: 3,
      rejected: 1,
      pending: 2,
      modificationRequested: 1,
      cancelled: 1,
    });
    expect(result.requests.services).toEqual({
      top: [
        { commercialItemId: 'item-cena', name: 'Cena', count: 4 },
        { commercialItemId: 'item-almuerzo', name: 'Lunch', count: 1 },
      ],
      withService: 5,
      withoutService: 2,
    });
  });

  it('Samanta: respuestas enviadas, conversaciones atendidas y sin tasa de resolución inventada', async () => {
    const prisma = prismaMock();
    prisma.samantaDraft.count.mockResolvedValueOnce(5).mockResolvedValueOnce(0);
    prisma.samantaDraft.groupBy
      .mockResolvedValueOnce([{ conversationId: 'a' }, { conversationId: 'b' }])
      .mockResolvedValueOnce([]);
    prisma.reservationRequest.count
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);
    prisma.conversation.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    prisma.$queryRaw
      .mockResolvedValueOnce([{ key: '2026-11-23 10', count: 5 }])
      .mockResolvedValueOnce([
        { key: 'INSTAGRAM', count: 1 },
        { key: 'WHATSAPP', count: 1 },
      ]);

    const service = new StatisticsService(prisma as unknown as PrismaService);
    const result = await service.samanta('today', NOW);

    expect(result.unit).toBe('hour');
    expect(result.replies.total).toBe(5);
    expect(result.replies.series).toHaveLength(24);
    expect(result.replies.series[10]?.count).toBe(5);
    expect(result.conversations).toEqual({
      total: 2,
      previousTotal: 0,
      byChannel: [
        { channel: 'INSTAGRAM', count: 1 },
        { channel: 'WHATSAPP', count: 1 },
      ],
    });
    expect(result.generatedRequests).toEqual({ total: 1, previousTotal: 0 });
    expect(result.handoffs).toEqual({ total: 1, previousTotal: 0 });
    expect(result.resolvedWithoutHuman).toBeNull();
  });
});
