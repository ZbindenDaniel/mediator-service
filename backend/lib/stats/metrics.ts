import { query } from '../../db-client';
import { calculateCo2Impact, getCo2ContractInfo } from '../co2Calculator';
import { getPricingConfig, instancePriceFor } from '../pricing';
import { QUALITY_LABELS } from '../../../models/quality';
import { normalizeAgenticRunStatus } from '../../../models/agentic-statuses';
import { REMOVAL_REASON_WRONG_ENTRY } from '../../../models/removal-reason';
import {
  STATS_REMOVAL_REASONS,
  emptyRemovalCounts,
  type FlowBucket,
  type ImpactSeriesBucket,
  type QualityMixRow,
  type StatsCategoryRef,
  type StatsMetricValues,
  type StockByCategoryRow,
  type StockValueRow,
  type StockWeightRow,
  type StatsRemovalReason
} from '../../../models/stats';
import { bucketStart, bucketStarts, toExclusive, type StatsRange } from './range';

/**
 * Whose rows a stats query counts. Same rule as the rest of tenancy (lib/ownership.ts):
 * owner = TenantId ?? defaultTenant; `unrestricted` counts everything. The public endpoint always
 * passes an explicit tenant with unrestricted=false, never the request identity.
 */
export interface StatsScope {
  unrestricted: boolean;
  tenant: string | null;
  defaultTenant: string | null;
}

/** Appends the scope params and returns `($u OR COALESCE(<ownerExpr>, $d) = $t)`. */
function ownerClause(params: unknown[], ownerExpr: string, scope: StatsScope): string {
  const base = params.length;
  params.push(scope.unrestricted, scope.tenant, scope.defaultTenant);
  return `($${base + 1} OR COALESCE(${ownerExpr}, $${base + 3}) = $${base + 2})`;
}

// Category columns on item_refs are TEXT and sometimes "201.0"; anything non-numeric counts as uncategorised.
const intOrNull = (col: string) => `CASE WHEN ${col} ~ '^\\s*[0-9]+(\\.0+)?\\s*$' THEN TRIM(${col})::numeric::int END`;

// Main category comes from the subcategory's parent when the taxonomy knows it, else from the ref's
// own Hauptkategorien_A — the ref column is stale more often than the taxonomy link.
const CATEGORY_JOINS = `
  LEFT JOIN taxonomy_subcategories ts ON ts.code = ${intOrNull('r."Unterkategorien_A"')}
  LEFT JOIN taxonomy_categories tc ON tc.code = COALESCE(ts.parent_code, ${intOrNull('r."Hauptkategorien_A"')})`;
const CATEGORY_COLS = `
  COALESCE(ts.parent_code, ${intOrNull('r."Hauptkategorien_A"')}) AS "mainCode", tc.label_external AS "mainLabel",
  ${intOrNull('r."Unterkategorien_A"')} AS "subCode", ts.label_external AS "subLabel"`;

interface CategoryCols { mainCode: number | null; mainLabel: string | null; subCode: number | null; subLabel: string | null }

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round = (v: number, digits = 2): number => Math.round(v * 10 ** digits) / 10 ** digits;
const ref = (code: number | null, label: string | null): StatsCategoryRef => ({
  code: code == null ? null : Number(code),
  label: label ?? null
});
const byCategory = <T extends { category: StatsCategoryRef }>(a: T, b: T): number =>
  (a.category.code ?? Number.MAX_SAFE_INTEGER) - (b.category.code ?? Number.MAX_SAFE_INTEGER);

// --- Stock -------------------------------------------------------------------------------------

interface StockRow extends CategoryCols {
  Auf_Lager: number | null;
  Gewicht_kg: number | null;
  Verkaufspreis: number | null;
  RefQuality: number | null;
  ItemQuality: number | null;
  PreisOverride: number | null;
}

/** All in-stock rows of the scope; the four stock metrics aggregate this one result. */
export async function loadStockRows(scope: StatsScope): Promise<StockRow[]> {
  const params: unknown[] = [];
  const owner = ownerClause(params, 'i."TenantId"', scope);
  return query<StockRow>(
    `SELECT i."Auf_Lager" AS "Auf_Lager", r."Gewicht_kg" AS "Gewicht_kg", r."Verkaufspreis" AS "Verkaufspreis",
            CAST(r."Quality" AS INTEGER) AS "RefQuality", CAST(i."Quality" AS INTEGER) AS "ItemQuality",
            i."PreisOverride" AS "PreisOverride", ${CATEGORY_COLS}
       FROM items i
       LEFT JOIN item_refs r ON r."Artikel_Nummer" = i."Artikel_Nummer"
       ${CATEGORY_JOINS}
      WHERE COALESCE(i."Auf_Lager", 0) > 0 AND ${owner}`,
    params
  );
}

export function stockByCategory(rows: StockRow[]): StatsMetricValues['stock.byCategory'] {
  const map = new Map<string, StockByCategoryRow>();
  for (const row of rows) {
    const key = `${row.mainCode ?? ''}|${row.subCode ?? ''}`;
    let entry = map.get(key);
    if (!entry) {
      entry = { category: ref(row.mainCode, row.mainLabel), subcategory: ref(row.subCode, row.subLabel), instances: 0, quantity: 0 };
      map.set(key, entry);
    }
    entry.instances += 1;
    entry.quantity += num(row.Auf_Lager);
  }
  const out = [...map.values()].sort((a, b) =>
    byCategory(a, b) || (a.subcategory.code ?? Number.MAX_SAFE_INTEGER) - (b.subcategory.code ?? Number.MAX_SAFE_INTEGER));
  return { rows: out };
}

function groupByMain<T extends { category: StatsCategoryRef }>(rows: StockRow[], init: (r: StockRow) => T, add: (entry: T, r: StockRow) => void): T[] {
  const map = new Map<string, T>();
  for (const row of rows) {
    const key = String(row.mainCode ?? '');
    let entry = map.get(key);
    if (!entry) { entry = init(row); map.set(key, entry); }
    add(entry, row);
  }
  return [...map.values()].sort(byCategory);
}

export function stockWeightByCategory(rows: StockRow[]): StatsMetricValues['stock.weightByCategory'] {
  const out = groupByMain<StockWeightRow>(
    rows,
    (r) => ({ category: ref(r.mainCode, r.mainLabel), weightKg: 0, quantity: 0, quantityWithoutWeight: 0 }),
    (e, r) => {
      const qty = num(r.Auf_Lager);
      const kg = num(r.Gewicht_kg);
      e.quantity += qty;
      if (kg > 0) e.weightKg += qty * kg; else e.quantityWithoutWeight += qty;
    }
  ).map((e) => ({ ...e, weightKg: round(e.weightKg) }));
  return { rows: out, totalWeightKg: round(out.reduce((s, e) => s + e.weightKg, 0)) };
}

export function stockValueByCategory(rows: StockRow[]): StatsMetricValues['stock.valueByCategory'] {
  const config = getPricingConfig();
  const out = groupByMain<StockValueRow>(
    rows,
    (r) => ({ category: ref(r.mainCode, r.mainLabel), valueChf: 0, quantity: 0, quantityWithoutPrice: 0 }),
    (e, r) => {
      const qty = num(r.Auf_Lager);
      // Same grade source as the dashboard total (db.sumInventoryPriceValue), so both numbers agree.
      const { price } = instancePriceFor({
        Verkaufspreis: r.Verkaufspreis != null ? Number(r.Verkaufspreis) : null,
        Quality: r.RefQuality ?? r.ItemQuality ?? null,
        PreisOverride: r.PreisOverride != null ? Number(r.PreisOverride) : null
      }, config);
      e.quantity += qty;
      if (price) e.valueChf += price * qty; else e.quantityWithoutPrice += qty;
    }
  ).map((e) => ({ ...e, valueChf: round(e.valueChf) }));
  return { rows: out, totalValueChf: round(out.reduce((s, e) => s + e.valueChf, 0)), currency: 'CHF' };
}

export function stockQualityMix(rows: StockRow[]): StatsMetricValues['stock.qualityMix'] {
  const out = groupByMain<QualityMixRow>(
    rows,
    (r) => ({ category: ref(r.mainCode, r.mainLabel), grades: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, unrated: 0 } }),
    (e, r) => {
      // The instance's own grade: the mix describes the units on the shelf, not the catalogue entry.
      const g = r.ItemQuality != null ? Math.round(Number(r.ItemQuality)) : null;
      const qty = num(r.Auf_Lager);
      if (g !== null && g >= 1 && g <= 5) e.grades[g as 1 | 2 | 3 | 4 | 5] += qty; else e.grades.unrated += qty;
    }
  );
  return { rows: out, gradeLabels: { 1: QUALITY_LABELS[1], 2: QUALITY_LABELS[2], 3: QUALITY_LABELS[3], 4: QUALITY_LABELS[4], 5: QUALITY_LABELS[5] } };
}

// --- Flow --------------------------------------------------------------------------------------

// Datum_erfasst is free TEXT (CSV imports); only rows that start with an ISO date are dated.
const INTAKE_DATE = `CASE WHEN i."Datum_erfasst" ~ '^\\d{4}-\\d{2}-\\d{2}' THEN substr(i."Datum_erfasst", 1, 10)::date END`;

export async function flowInOut(scope: StatsScope, range: StatsRange): Promise<StatsMetricValues['flow.inOut']> {
  const unit = range.bucket;
  const catParams: unknown[] = [range.from, toExclusive(range)];
  const catOwner = ownerClause(catParams, 'i."TenantId"', scope);
  const catalogued = await query<{ start: string; n: string }>(
    `SELECT to_char(date_trunc('${unit}', d), 'YYYY-MM-DD') AS start, COUNT(*) AS n
       FROM (SELECT ${INTAKE_DATE} AS d FROM items i WHERE ${catOwner}) x
      WHERE d >= $1::date AND d < $2::date
      GROUP BY 1`,
    catParams
  );

  // Units moved = |after - before| from the event's Meta (bulk/stock rows write before/after,
  // instance removals quantityBefore/quantityAfter); events without numbers count as one unit.
  const evParams: unknown[] = [range.from, toExclusive(range)];
  const evOwner = ownerClause(evParams, `COALESCE(i."TenantId", e."Meta"->>'tenantId')`, scope);
  const events = await query<{ start: string; event: string; reason: string | null; n: string }>(
    `SELECT to_char(date_trunc('${unit}', e."CreatedAt"::timestamptz AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS start,
            e."Event" AS event,
            e."Meta"->>'reason' AS reason,
            SUM(CASE
                  WHEN COALESCE(e."Meta"->>'before', e."Meta"->>'quantityBefore') ~ '^-?[0-9.]+$'
                   AND COALESCE(e."Meta"->>'after', e."Meta"->>'quantityAfter') ~ '^-?[0-9.]+$'
                    THEN ABS(COALESCE(e."Meta"->>'after', e."Meta"->>'quantityAfter')::numeric
                           - COALESCE(e."Meta"->>'before', e."Meta"->>'quantityBefore')::numeric)
                  ELSE 1
                END) AS n
       FROM events e
       LEFT JOIN items i ON i."ItemUUID" = e."EntityId"
      WHERE e."EntityType" = 'Item' AND e."Event" IN ('Added', 'Removed')
        AND e."CreatedAt"::timestamptz >= $1::date AND e."CreatedAt"::timestamptz < $2::date
        AND ${evOwner}
      GROUP BY 1, 2, 3`,
    evParams
  );

  const buckets = new Map<string, FlowBucket>(
    bucketStarts(range).map((start) => [start, { start, catalogued: 0, restocked: 0, removed: 0, removedByReason: emptyRemovalCounts() }])
  );
  for (const r of catalogued) {
    const b = buckets.get(r.start);
    if (b) b.catalogued += num(r.n);
  }
  for (const r of events) {
    const b = buckets.get(r.start);
    if (!b) continue;
    const n = num(r.n);
    if (r.event === 'Added') { b.restocked += n; continue; }
    // Defensive: "Falsch erfasst" should log `Deleted`, but a `Removed` carrying it is still a correction.
    if (r.reason === REMOVAL_REASON_WRONG_ENTRY) continue;
    b.removed += n;
    const key: StatsRemovalReason = r.reason && Object.prototype.hasOwnProperty.call(b.removedByReason, r.reason) ? (r.reason as StatsRemovalReason) : 'unspecified';
    b.removedByReason[key] += n;
  }
  return { buckets: [...buckets.values()] };
}

/** Range totals per reason, derived from the flow buckets so both metrics always agree. */
export function flowRemovalReasons(flow: StatsMetricValues['flow.inOut']): StatsMetricValues['flow.removalReasons'] {
  const totals = emptyRemovalCounts();
  for (const b of flow.buckets) for (const r of STATS_REMOVAL_REASONS) totals[r.value] += b.removedByReason[r.value];
  const rows = STATS_REMOVAL_REASONS.map((r) => ({ reason: r.value, label: r.label, units: totals[r.value] }));
  return { rows, total: rows.reduce((s, r) => s + r.units, 0) };
}

// --- Impact ------------------------------------------------------------------------------------

interface ImpactRow { Unterkategorien_A: string | null; Quality: number | null; Gewicht_kg: number | null; intake: string | null; Auf_Lager: number | null }

/** Every catalogued unit (in stock or gone) of the scope — impact counts what went through, not what's left. */
export async function loadImpactRows(scope: StatsScope): Promise<ImpactRow[]> {
  const params: unknown[] = [];
  const owner = ownerClause(params, 'i."TenantId"', scope);
  return query<ImpactRow>(
    `SELECT r."Unterkategorien_A" AS "Unterkategorien_A", CAST(i."Quality" AS INTEGER) AS "Quality",
            r."Gewicht_kg" AS "Gewicht_kg", i."Auf_Lager" AS "Auf_Lager",
            to_char(${INTAKE_DATE}, 'YYYY-MM-DD') AS intake
       FROM items i
       LEFT JOIN item_refs r ON r."Artikel_Nummer" = i."Artikel_Nummer"
      WHERE ${owner}`,
    params
  );
}

function series(values: Array<{ intake: string | null; value: number }>, range: StatsRange): ImpactSeriesBucket[] {
  const starts = bucketStarts(range);
  const inRange = new Map<string, number>(starts.map((s) => [s, 0]));
  let before = 0;
  for (const v of values) {
    if (!v.intake || v.intake > range.to) continue;
    if (v.intake < range.from) { before += v.value; continue; }
    const key = bucketStart(new Date(`${v.intake}T00:00:00Z`), range.bucket).toISOString().slice(0, 10);
    inRange.set(key, (inRange.get(key) ?? 0) + v.value);
  }
  let cumulative = before;
  return starts.map((start) => {
    const value = inRange.get(start) ?? 0;
    cumulative += value;
    return { start, value: round(value), cumulative: round(cumulative) };
  });
}

export function impactCo2(rows: ImpactRow[], range: StatsRange): StatsMetricValues['impact.co2'] {
  const info = getCo2ContractInfo();
  const values: Array<{ intake: string | null; value: number }> = [];
  let total = 0;
  let without = 0;
  for (const row of rows) {
    const result = calculateCo2Impact({
      unterkategorien: row.Unterkategorien_A != null ? [row.Unterkategorien_A] : [],
      quality: row.Quality != null ? Number(row.Quality) : null
    }, { debug: () => {}, info: () => {}, warn: console.warn, error: console.error });
    if (!result) { without += 1; continue; }
    total += result.score;
    values.push({ intake: row.intake, value: result.score });
  }
  return {
    method: info?.methodology
      ? `Estimate (category lookup): ${info.methodology}`
      : 'Estimate (category lookup): embodied CO2e of a new device × (quality grade / 5)',
    contractVersion: info?.version ?? null,
    totalCo2eKg: round(total),
    unitsCounted: rows.length - without,
    unitsWithoutFactor: without,
    series: series(values, range)
  };
}

export function impactWeight(rows: ImpactRow[], range: StatsRange): StatsMetricValues['impact.weight'] {
  const values: Array<{ intake: string | null; value: number }> = [];
  let total = 0;
  let without = 0;
  for (const row of rows) {
    const kg = num(row.Gewicht_kg);
    if (kg <= 0) { without += 1; continue; }
    total += kg;
    values.push({ intake: row.intake, value: kg });
  }
  return { totalWeightKg: round(total), unitsCounted: rows.length - without, unitsWithoutWeight: without, series: series(values, range) };
}

export function impactItemsProcessed(rows: ImpactRow[]): StatsMetricValues['impact.itemsProcessed'] {
  const inStock = rows.filter((r) => num(r.Auf_Lager) > 0).length;
  return { total: rows.length, inStock, gone: rows.length - inStock };
}

// --- AI ----------------------------------------------------------------------------------------

/**
 * Runs live on the shared catalogue, so "this org's" runs are those for references it holds units
 * of or contributed. Unrestricted scope counts all runs.
 */
export async function aiStatusMix(scope: StatsScope): Promise<StatsMetricValues['ai.statusMix']> {
  const params: unknown[] = [];
  const itemOwner = ownerClause(params, 'i."TenantId"', scope);
  // No default-org fallback here: an unattributed catalogue entry isn't the default org's contribution.
  params.push(scope.unrestricted, scope.tenant);
  const refOwner = `($${params.length - 1} OR r."ContributedByTenant" = $${params.length})`;
  const rows = await query<{ status: string | null; c: string }>(
    `SELECT ar."Status" AS status, COUNT(*) AS c
       FROM agentic_runs ar
       JOIN item_refs r ON r."Artikel_Nummer" = ar."Artikel_Nummer"
      WHERE ${refOwner}
         OR EXISTS (SELECT 1 FROM items i WHERE i."Artikel_Nummer" = ar."Artikel_Nummer" AND ${itemOwner})
      GROUP BY ar."Status"`,
    params
  );
  const counts: Record<string, number> = {};
  let total = 0;
  for (const row of rows) {
    const status = normalizeAgenticRunStatus(row.status ?? undefined);
    counts[status] = (counts[status] ?? 0) + num(row.c);
    total += num(row.c);
  }
  return { counts, total };
}
