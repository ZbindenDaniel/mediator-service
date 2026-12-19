// Stats API contract (docs/detailed/stats-api.md). External consumers (shop, websites) code against
// these shapes, so a breaking change bumps STATS_API_VERSION; adding a metric or a field does not.

import { REMOVAL_REASONS, REMOVAL_REASON_WRONG_ENTRY, type RemovalReason } from './removal-reason';

export const STATS_API_VERSION = 1 as const;

/** `public`: served by the public endpoint too. `internal`: logged-in only. */
export type StatsAudience = 'public' | 'internal';
export type StatsBucket = 'week' | 'month';

export const STATS_METRICS = {
  'stock.byCategory': { audience: 'public', description: 'Units in stock per subcategory' },
  'stock.weightByCategory': { audience: 'public', description: 'Weight of the stock per main category' },
  'stock.valueByCategory': { audience: 'public', description: 'Sales value of the stock per main category (instance prices)' },
  'stock.qualityMix': { audience: 'public', description: 'Units in stock per main category and quality grade' },
  'flow.inOut': { audience: 'public', description: 'Units catalogued, restocked and removed per time bucket, removals split by reason' },
  'flow.removalReasons': { audience: 'public', description: 'Units removed in the range per removal reason' },
  'impact.co2': { audience: 'public', description: 'Estimated CO2e potential of all catalogued units, total and per time bucket' },
  'impact.weight': { audience: 'public', description: 'Weight of all catalogued units, total and per time bucket' },
  'impact.itemsProcessed': { audience: 'public', description: 'Catalogued units: total, still in stock, gone' },
  'ai.statusMix': { audience: 'internal', description: 'AI enrichment runs per status for the references this org uses' }
} as const satisfies Record<string, { audience: StatsAudience; description: string }>;

export type StatsMetricKey = keyof typeof STATS_METRICS;
export const STATS_METRIC_KEYS = Object.keys(STATS_METRICS) as StatsMetricKey[];

export function isStatsMetricKey(value: string): value is StatsMetricKey {
  return Object.prototype.hasOwnProperty.call(STATS_METRICS, value);
}

export function statsMetricKeysFor(audience: StatsAudience): StatsMetricKey[] {
  return STATS_METRIC_KEYS.filter((k) => audience === 'internal' || STATS_METRICS[k].audience === 'public');
}

export interface StatsCategoryRef {
  /** Taxonomy code; null = not categorised. */
  code: number | null;
  /** External (customer-facing) label; null when the code is unknown to the taxonomy. */
  label: string | null;
}

export interface StockByCategoryRow {
  category: StatsCategoryRef;
  subcategory: StatsCategoryRef;
  /** Item rows with stock > 0. */
  instances: number;
  /** Sum of `Auf_Lager` (bulk rows count their full quantity). */
  quantity: number;
}

export interface StockWeightRow {
  category: StatsCategoryRef;
  weightKg: number;
  quantity: number;
  /** Units counted in `quantity` whose reference has no weight. */
  quantityWithoutWeight: number;
}

export interface StockValueRow {
  category: StatsCategoryRef;
  valueChf: number;
  quantity: number;
  /** Units counted in `quantity` without any price (no base price, no override). */
  quantityWithoutPrice: number;
}

export interface QualityMixRow {
  category: StatsCategoryRef;
  /** Units per grade 1..5 (1 Ersatzteil … 5 Neuwertig), plus `unrated`. */
  grades: { 1: number; 2: number; 3: number; 4: number; 5: number; unrated: number };
}

/**
 * Removal reasons as reported by the stats. `wrong-entry` is left out on purpose: "Falsch erfasst"
 * deletes the row and logs `Deleted`, so it is a correction, not an outflow. `unspecified` covers
 * removals without a reason (optional in the dialog, absent on events before the reason existed).
 */
export type StatsRemovalReason = Exclude<RemovalReason, typeof REMOVAL_REASON_WRONG_ENTRY> | 'unspecified';
export const STATS_REMOVAL_REASONS: ReadonlyArray<{ value: StatsRemovalReason; label: string }> = [
  ...REMOVAL_REASONS.filter(
    (r): r is Extract<(typeof REMOVAL_REASONS)[number], { value: StatsRemovalReason }> => r.value !== REMOVAL_REASON_WRONG_ENTRY
  ),
  { value: 'unspecified', label: 'Ohne Angabe' }
];

export function emptyRemovalCounts(): Record<StatsRemovalReason, number> {
  return Object.fromEntries(STATS_REMOVAL_REASONS.map((r) => [r.value, 0])) as Record<StatsRemovalReason, number>;
}

export interface FlowBucket {
  /** ISO date (YYYY-MM-DD) of the bucket's first day, UTC. */
  start: string;
  /** New item rows by intake date (`Datum_erfasst`). */
  catalogued: number;
  /** Units added to existing rows (`Added` events). */
  restocked: number;
  /** Units taken out of stock (`Removed` events). */
  removed: number;
  /** `removed` split by reason; every key of STATS_REMOVAL_REASONS is present, summing to `removed`. */
  removedByReason: Record<StatsRemovalReason, number>;
}

export interface ImpactSeriesBucket {
  start: string;
  value: number;
  cumulative: number;
}

export interface StatsMetricValues {
  'stock.byCategory': { rows: StockByCategoryRow[] };
  'stock.weightByCategory': { rows: StockWeightRow[]; totalWeightKg: number };
  'stock.valueByCategory': { rows: StockValueRow[]; totalValueChf: number; currency: 'CHF' };
  'stock.qualityMix': { rows: QualityMixRow[]; gradeLabels: Record<1 | 2 | 3 | 4 | 5, string> };
  'flow.inOut': { buckets: FlowBucket[] };
  'flow.removalReasons': {
    /** Fixed order (STATS_REMOVAL_REASONS), zeros included, so consumers can pin colours per reason. */
    rows: Array<{ reason: StatsRemovalReason; label: string; units: number }>;
    total: number;
  };
  'impact.co2': {
    /** How the number is made; consumers should show it as an estimate. */
    method: string;
    contractVersion: number | null;
    totalCo2eKg: number;
    /** Units with a subcategory that the CO2 table covers / doesn't. */
    unitsCounted: number;
    unitsWithoutFactor: number;
    /** By intake date; `cumulative` includes everything before the range. */
    series: ImpactSeriesBucket[];
  };
  'impact.weight': {
    totalWeightKg: number;
    unitsCounted: number;
    unitsWithoutWeight: number;
    series: ImpactSeriesBucket[];
  };
  'impact.itemsProcessed': { total: number; inStock: number; gone: number };
  'ai.statusMix': { counts: Record<string, number>; total: number };
}

export interface StatsResponse {
  version: typeof STATS_API_VERSION;
  tenant: string | null;
  generatedAt: string;
  range: { from: string; to: string; bucket: StatsBucket };
  metrics: Partial<StatsMetricValues>;
  /** Metrics that failed to compute; the rest of the response is still valid. */
  errors?: Partial<Record<StatsMetricKey, string>>;
}
