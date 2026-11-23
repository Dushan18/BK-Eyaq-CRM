import { zonedTimeToUtc } from '../common/zoned-time';

// Periods of the statistics screen, always in the restaurant's time zone:
// today (00:00 → 00:00 of the next day), week (Monday → next Monday) and month
// (day 1 → day 1 of the next month). The previous period has the same length in
// calendar terms: yesterday, the previous week, the previous calendar month.
export const STATISTICS_PERIODS = ['today', 'week', 'month'] as const;
export type StatisticsPeriod = (typeof STATISTICS_PERIODS)[number];

// Buckets of the evolution chart: hours for a day, days for a week or a month.
export type BucketUnit = 'hour' | 'day';

export interface StatisticsBucket {
  // Local wall-clock key, the same text PostgreSQL produces with to_char:
  // 'YYYY-MM-DD HH24' for hours and 'YYYY-MM-DD' for days.
  key: string;
  start: Date;
}

export interface PeriodWindow {
  period: StatisticsPeriod;
  timeZone: string;
  unit: BucketUnit;
  start: Date;
  end: Date;
  previousStart: Date;
  previousEnd: Date;
  buckets: StatisticsBucket[];
}

interface LocalDay {
  year: number;
  // 1-12
  month: number;
  day: number;
}

// Calendar date that the restaurant's clock shows at `instant`, and its weekday (0 = Sunday).
export function localDay(
  instant: Date,
  timeZone: string,
): LocalDay & { weekday: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
    })
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  );
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: weekdays.indexOf(parts.weekday),
  };
}

// Day `offset` days after `day` (calendar arithmetic, no time zone involved).
function addDays(day: LocalDay, offset: number): LocalDay {
  const d = new Date(Date.UTC(day.year, day.month - 1, day.day + offset));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function addMonths(day: LocalDay, offset: number): LocalDay {
  const d = new Date(Date.UTC(day.year, day.month - 1 + offset, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: 1 };
}

// Local midnight of `day` as an instant. Midnight always exists in the zones the CRM
// accepts; if a zone skipped it, the first valid hour of that day is used.
function midnight(day: LocalDay, timeZone: string): Date {
  for (let hour = 0; hour < 24; hour++) {
    const instant = zonedTimeToUtc({ ...day, hour, minute: 0 }, timeZone);
    if (instant) return instant;
  }
  throw new Error(`No se pudo calcular el inicio del día en ${timeZone}`);
}

const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (day: LocalDay) =>
  `${day.year}-${pad(day.month)}-${pad(day.day)}`;

export function periodWindow(
  period: StatisticsPeriod,
  now: Date,
  timeZone: string,
): PeriodWindow {
  const today = localDay(now, timeZone);
  let first: LocalDay;
  let next: LocalDay;
  let previous: LocalDay;
  if (period === 'today') {
    first = today;
    next = addDays(today, 1);
    previous = addDays(today, -1);
  } else if (period === 'week') {
    first = addDays(today, -((today.weekday + 6) % 7));
    next = addDays(first, 7);
    previous = addDays(first, -7);
  } else {
    first = { ...today, day: 1 };
    next = addMonths(first, 1);
    previous = addMonths(first, -1);
  }
  const start = midnight(first, timeZone);
  const end = midnight(next, timeZone);

  const buckets: StatisticsBucket[] = [];
  if (period === 'today') {
    for (let hour = 0; hour < 24; hour++) {
      const instant = zonedTimeToUtc({ ...first, hour, minute: 0 }, timeZone);
      // An hour skipped by a daylight-saving change has no bucket.
      if (instant)
        buckets.push({ key: `${dayKey(first)} ${pad(hour)}`, start: instant });
    }
  } else {
    for (let day = first; dayKey(day) !== dayKey(next); day = addDays(day, 1))
      buckets.push({ key: dayKey(day), start: midnight(day, timeZone) });
  }

  return {
    period,
    timeZone,
    unit: period === 'today' ? 'hour' : 'day',
    start,
    end,
    previousStart: midnight(previous, timeZone),
    previousEnd: start,
    buckets,
  };
}
