import { periodWindow } from './statistics-period';

const LIMA = 'America/Lima';
// Monday 23/11/2026, 21:30 in Lima (UTC-5) is already Tuesday 02:30 in UTC.
const NOW = new Date('2026-11-24T02:30:00.000Z');

describe('periodWindow', () => {
  it('month: the calendar month of the restaurant, compared with the previous month', () => {
    const w = periodWindow('month', NOW, LIMA);
    expect(w.start.toISOString()).toBe('2026-11-01T05:00:00.000Z');
    expect(w.end.toISOString()).toBe('2026-12-01T05:00:00.000Z');
    expect(w.previousStart.toISOString()).toBe('2026-10-01T05:00:00.000Z');
    expect(w.previousEnd).toEqual(w.start);
    expect(w.unit).toBe('day');
    expect(w.buckets).toHaveLength(30);
    expect(w.buckets[0]).toEqual({
      key: '2026-11-01',
      start: new Date('2026-11-01T05:00:00.000Z'),
    });
    expect(w.buckets.at(-1)?.key).toBe('2026-11-30');
  });

  it('week: Monday to Monday in the restaurant zone, compared with the previous week', () => {
    const w = periodWindow('week', NOW, LIMA);
    expect(w.start.toISOString()).toBe('2026-11-23T05:00:00.000Z');
    expect(w.end.toISOString()).toBe('2026-11-30T05:00:00.000Z');
    expect(w.previousStart.toISOString()).toBe('2026-11-16T05:00:00.000Z');
    expect(w.buckets.map((b) => b.key)).toEqual([
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
    ]);
  });

  it('today: 24 hourly buckets of the local day, compared with yesterday', () => {
    const w = periodWindow('today', NOW, LIMA);
    expect(w.start.toISOString()).toBe('2026-11-23T05:00:00.000Z');
    expect(w.end.toISOString()).toBe('2026-11-24T05:00:00.000Z');
    expect(w.previousStart.toISOString()).toBe('2026-11-22T05:00:00.000Z');
    expect(w.unit).toBe('hour');
    expect(w.buckets).toHaveLength(24);
    expect(w.buckets[0]?.key).toBe('2026-11-23 00');
    expect(w.buckets[23]?.key).toBe('2026-11-23 23');
  });

  it('crosses the year and handles February', () => {
    const jan = periodWindow('month', new Date('2027-01-10T12:00:00Z'), LIMA);
    expect(jan.previousStart.toISOString()).toBe('2026-12-01T05:00:00.000Z');
    const feb = periodWindow('month', new Date('2028-02-10T12:00:00Z'), LIMA);
    expect(feb.buckets).toHaveLength(29);
  });

  it('a week that starts in one month and ends in the next', () => {
    const w = periodWindow('week', new Date('2026-12-02T15:00:00Z'), LIMA);
    expect(w.buckets[0]?.key).toBe('2026-11-30');
    expect(w.buckets[6]?.key).toBe('2026-12-06');
  });
});
