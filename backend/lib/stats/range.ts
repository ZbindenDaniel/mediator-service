import type { StatsBucket } from '../../../models/stats';

// Time range + bucketing for the stats API. Buckets are computed in TS (not generate_series) so empty
// buckets come back as zeros with the same start dates Postgres' date_trunc produces (UTC, weeks
// start Monday).

export interface StatsRange {
  /** Inclusive, YYYY-MM-DD (already snapped to the start of its bucket). */
  from: string;
  /** Inclusive, YYYY-MM-DD. */
  to: string;
  bucket: StatsBucket;
}

// 10 years of weeks; anything bigger is a mistake or an attempt to make the server work for nothing.
export const MAX_BUCKETS = 520;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseDate(value: string): Date | null {
  if (!DATE_RE.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : d;
}

const iso = (d: Date): string => d.toISOString().slice(0, 10);

export function bucketStart(date: Date, bucket: StatsBucket): Date {
  if (bucket === 'month') return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  const day = date.getUTCDay(); // 0 = Sunday
  const back = (day + 6) % 7;
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - back));
}

function nextBucket(date: Date, bucket: StatsBucket): Date {
  if (bucket === 'month') return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 7));
}

/** All bucket start dates from `range.from` through `range.to`. */
export function bucketStarts(range: StatsRange): string[] {
  const out: string[] = [];
  const end = parseDate(range.to)!;
  for (let d = parseDate(range.from)!; d <= end; d = nextBucket(d, range.bucket)) out.push(iso(d));
  return out;
}

/** Exclusive upper bound for SQL (`< toExclusive`). */
export function toExclusive(range: StatsRange): string {
  const d = parseDate(range.to)!;
  return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)));
}

/**
 * Parses `from`/`to`/`bucket` query params. Defaults: monthly buckets over the last 12 months.
 * `from` is snapped to the start of its bucket so the first bucket is never partial-by-accident.
 */
export function parseStatsRange(
  params: { from?: string | null; to?: string | null; bucket?: string | null },
  now: Date = new Date()
): { value: StatsRange } | { error: string } {
  const bucketRaw = (params.bucket ?? '').trim() || 'month';
  if (bucketRaw !== 'week' && bucketRaw !== 'month') return { error: 'bucket must be "week" or "month"' };
  const bucket: StatsBucket = bucketRaw;

  const toRaw = (params.to ?? '').trim();
  const to = toRaw ? parseDate(toRaw) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (!to) return { error: 'to must be a date (YYYY-MM-DD)' };

  const fromRaw = (params.from ?? '').trim();
  let from: Date | null;
  if (fromRaw) {
    from = parseDate(fromRaw);
    if (!from) return { error: 'from must be a date (YYYY-MM-DD)' };
  } else {
    from = bucket === 'month'
      ? new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() - 11, 1))
      : new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate() - 7 * 11));
  }
  if (from > to) return { error: 'from must not be after to' };
  // Cheap pre-check so an absurd range (year 0001) is refused before enumerating its buckets.
  if ((to.getTime() - from.getTime()) / 86_400_000 > MAX_BUCKETS * 31) return { error: `range too large (max ${MAX_BUCKETS} buckets)` };

  const range: StatsRange = { from: iso(bucketStart(from, bucket)), to: iso(to), bucket };
  if (bucketStarts(range).length > MAX_BUCKETS) return { error: `range too large (max ${MAX_BUCKETS} buckets)` };
  return { value: range };
}
