import {
  STATS_API_VERSION,
  isStatsMetricKey,
  statsMetricKeysFor,
  type StatsAudience,
  type StatsMetricKey,
  type StatsMetricValues,
  type StatsResponse
} from '../../../models/stats';
import {
  aiStatusMix,
  flowInOut,
  flowRemovalReasons,
  impactCo2,
  impactItemsProcessed,
  impactWeight,
  loadImpactRows,
  loadStockRows,
  stockByCategory,
  stockQualityMix,
  stockValueByCategory,
  stockWeightByCategory,
  type StatsScope
} from './metrics';
import type { StatsRange } from './range';

export type { StatsScope } from './metrics';
export { parseStatsRange } from './range';

/**
 * Resolves the `metrics` query param against what the audience may see. Omitted/empty = all allowed.
 * A key the audience may not see is reported as unknown, so the public endpoint doesn't reveal
 * which internal metrics exist.
 */
export function resolveMetricKeys(raw: string | null | undefined, audience: StatsAudience): { value: StatsMetricKey[] } | { error: string; valid: StatsMetricKey[] } {
  const allowed = statsMetricKeysFor(audience);
  const requested = (raw ?? '').split(',').map((k) => k.trim()).filter(Boolean);
  if (requested.length === 0) return { value: allowed };
  const unknown = requested.filter((k) => !isStatsMetricKey(k) || !allowed.includes(k));
  if (unknown.length) return { error: `unknown metrics: ${unknown.join(', ')}`, valid: allowed };
  return { value: Array.from(new Set(requested)) as StatsMetricKey[] };
}

/**
 * Computes the requested metrics. Stock, impact and flow metrics share one load each. A failing
 * metric is reported in `errors` instead of failing the whole response, so one bad query doesn't
 * blank a consumer's page.
 */
export async function computeStats(
  keys: StatsMetricKey[],
  scope: StatsScope,
  range: StatsRange,
  now: Date = new Date()
): Promise<StatsResponse> {
  const metrics: Partial<StatsMetricValues> = {};
  const errors: Partial<Record<StatsMetricKey, string>> = {};

  let stockRows: ReturnType<typeof loadStockRows> | null = null;
  let impactRows: ReturnType<typeof loadImpactRows> | null = null;
  const stock = () => (stockRows ??= loadStockRows(scope));
  const impact = () => (impactRows ??= loadImpactRows(scope));
  let flowValue: ReturnType<typeof flowInOut> | null = null;
  const flow = () => (flowValue ??= flowInOut(scope, range));

  const compute: { [K in StatsMetricKey]: () => Promise<StatsMetricValues[K]> } = {
    'stock.byCategory': async () => stockByCategory(await stock()),
    'stock.weightByCategory': async () => stockWeightByCategory(await stock()),
    'stock.valueByCategory': async () => stockValueByCategory(await stock()),
    'stock.qualityMix': async () => stockQualityMix(await stock()),
    'flow.inOut': () => flow(),
    'flow.removalReasons': async () => flowRemovalReasons(await flow()),
    'impact.co2': async () => impactCo2(await impact(), range),
    'impact.weight': async () => impactWeight(await impact(), range),
    'impact.itemsProcessed': async () => impactItemsProcessed(await impact()),
    'ai.statusMix': () => aiStatusMix(scope)
  };

  for (const key of keys) {
    try {
      (metrics as Record<string, unknown>)[key] = await compute[key]();
    } catch (err) {
      console.error('[stats] Metric failed', { key, tenant: scope.tenant, error: err });
      errors[key] = 'failed to compute';
    }
  }

  return {
    version: STATS_API_VERSION,
    tenant: scope.unrestricted ? null : scope.tenant,
    generatedAt: now.toISOString(),
    range: { from: range.from, to: range.to, bucket: range.bucket },
    metrics,
    ...(Object.keys(errors).length ? { errors } : {})
  };
}

// --- Public response cache -------------------------------------------------------------------
// The public endpoint is unauthenticated, so identical requests are served from memory for a while
// instead of re-running every aggregate. Per process; several app instances each keep their own.

export const PUBLIC_STATS_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const cache = new Map<string, { expires: number; body: StatsResponse }>();

export async function cachedPublicStats(
  cacheKey: string,
  produce: () => Promise<StatsResponse>,
  nowMs: number = Date.now()
): Promise<StatsResponse> {
  const hit = cache.get(cacheKey);
  if (hit && hit.expires > nowMs) return hit.body;
  const body = await produce();
  // Partial results (a metric failed) aren't cached, so a transient DB error doesn't stick for 15 min.
  if (!body.errors) {
    if (cache.size >= MAX_CACHE_ENTRIES) {
      for (const [k, v] of cache) if (v.expires <= nowMs) cache.delete(k);
      if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
    }
    cache.set(cacheKey, { expires: nowMs + PUBLIC_STATS_TTL_MS, body });
  }
  return body;
}

/** Drops cached public responses of one tenant (or all) — called when its public switch changes. */
export function clearPublicStatsCache(tenant?: string): void {
  if (!tenant) { cache.clear(); return; }
  for (const k of cache.keys()) if (k.startsWith(`${tenant}|`)) cache.delete(k);
}
