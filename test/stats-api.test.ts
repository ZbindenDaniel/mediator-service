// Stats API (docs/detailed/stats-api.md). Pure parts always run; the SQL runs against a real Postgres
// only when TEST_DATABASE_URL points at a throwaway database (the suite drops and recreates tables):
//   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/stats_test npx jest test/stats-api.test.ts
const TEST_DB = process.env.TEST_DATABASE_URL || '';
if (TEST_DB) process.env.DATABASE_URL = TEST_DB;

import { parseStatsRange, bucketStarts } from '../backend/lib/stats/range';
import { resolveMetricKeys } from '../backend/lib/stats';
import { isRequestAllowed } from '../backend/utils/require-identity';
import { statsMetricKeysFor } from '../models/stats';

describe('stats range parsing', () => {
  const now = new Date('2026-12-17T10:00:00Z');

  it('defaults to 12 monthly buckets ending today', () => {
    const r = parseStatsRange({}, now);
    expect(r).toEqual({ value: { from: '2026-01-01', to: '2026-12-17', bucket: 'month' } });
    if ('value' in r) expect(bucketStarts(r.value)).toHaveLength(12);
  });

  it('snaps weekly from to Monday (UTC, like date_trunc)', () => {
    const r = parseStatsRange({ from: '2026-12-17', to: '2026-12-31', bucket: 'week' }, now);
    expect(r).toEqual({ value: { from: '2026-12-14', to: '2026-12-31', bucket: 'week' } });
    if ('value' in r) expect(bucketStarts(r.value)).toEqual(['2026-12-14', '2026-12-21', '2026-12-28']);
  });

  it('rejects bad input', () => {
    expect(parseStatsRange({ bucket: 'day' }, now)).toHaveProperty('error');
    expect(parseStatsRange({ from: '2026-13-01' }, now)).toHaveProperty('error');
    expect(parseStatsRange({ from: '2026-12-01', to: '2026-11-01' }, now)).toHaveProperty('error');
    expect(parseStatsRange({ from: '0001-01-01', bucket: 'week' }, now)).toHaveProperty('error');
  });
});

describe('metric selection', () => {
  it('public audience never gets internal metrics, and they read as unknown', () => {
    expect(statsMetricKeysFor('public')).not.toContain('ai.statusMix');
    expect(statsMetricKeysFor('internal')).toContain('ai.statusMix');
    const r = resolveMetricKeys('stock.byCategory,ai.statusMix', 'public');
    expect(r).toHaveProperty('error', 'unknown metrics: ai.statusMix');
  });

  it('empty = all allowed; duplicates collapse', () => {
    expect(resolveMetricKeys('', 'public')).toEqual({ value: statsMetricKeysFor('public') });
    expect(resolveMetricKeys('flow.inOut, flow.inOut', 'internal')).toEqual({ value: ['flow.inOut'] });
  });
});

describe('identity gate', () => {
  const opts = { required: true, adminSecret: '', intakeToken: '' };
  it('lets only the exact public stats path through without login', () => {
    expect(isRequestAllowed({ headers: {} }, '/api/public/stats', opts)).toBe(true);
    expect(isRequestAllowed({ headers: {} }, '/api/public/stats/', opts)).toBe(false);
    expect(isRequestAllowed({ headers: {} }, '/api/public/other', opts)).toBe(false);
    expect(isRequestAllowed({ headers: {} }, '/api/stats', opts)).toBe(false);
  });
});

const dbDescribe = TEST_DB ? describe : describe.skip;

dbDescribe('stats SQL against Postgres', () => {
  // Loaded lazily so the pure tests above never open a pool.
  let db: typeof import('../backend/db');
  let client: typeof import('../backend/db-client');
  let stats: typeof import('../backend/lib/stats');
  let ownership: typeof import('../backend/lib/ownership');
  let identity: typeof import('../backend/lib/identity');
  const range = { from: '2026-01-01', to: '2026-12-31', bucket: 'month' as const };
  const scopeA = { unrestricted: false, tenant: 'a', defaultTenant: 'a' };
  const scopeB = { unrestricted: false, tenant: 'b', defaultTenant: 'a' };

  beforeAll(async () => {
    process.env.TENANT_GROUP_MAP = JSON.stringify({ platformAdminGroup: 'mediator-admin', tenants: [], defaultTenant: 'a' });
    client = await import('../backend/db-client');
    await client.execute(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
    db = await import('../backend/db');
    stats = await import('../backend/lib/stats');
    ownership = await import('../backend/lib/ownership');
    identity = await import('../backend/lib/identity');
    identity.resetTenantGroupMapCache();
    await db.initDb();

    const q = client.execute;
    await q(`INSERT INTO taxonomy_categories (code,label_internal,label_external) VALUES (20,'Computer','Computer') ON CONFLICT (code) DO NOTHING`);
    await q(`INSERT INTO taxonomy_subcategories (code,parent_code,label_internal,label_external) VALUES (201,20,'Laptop','Laptops') ON CONFLICT (code) DO NOTHING`);
    await q(`INSERT INTO tenants ("Id","Label","Active","PublicStats") VALUES ('a','A',TRUE,TRUE),('b','B',TRUE,FALSE)`);
    await q(`INSERT INTO item_refs ("Artikel_Nummer","Unterkategorien_A","Hauptkategorien_A","Gewicht_kg","Verkaufspreis") VALUES
      ('100','201','20',2.5,200),('200','201.0',NULL,NULL,NULL),('300','abc',NULL,1,NULL)`);
    // Tenant a: two laptops (one NULL TenantId → default org a), one gone; tenant b: one laptop.
    await q(`INSERT INTO items ("ItemUUID","Artikel_Nummer","UpdatedAt","Datum_erfasst","Auf_Lager","Quality","TenantId","BoxID") VALUES
      ('I-1','100','x','2026-03-05T10:00:00Z',1,5,'a',NULL),
      ('I-2','200','x','2026-03-20',2,NULL,NULL,NULL),
      ('I-3','100','x','2025-06-01',0,3,'a',NULL),
      ('I-4','300','x','not a date',1,4,'a',NULL),
      ('I-9','100','x','2026-04-01',1,4,'b',NULL)`);
    await q(`INSERT INTO events ("CreatedAt","EntityType","EntityId","Event","Level","Meta") VALUES
      ('2026-04-10T09:00:00.000Z','Item','I-3','Removed','info','{"before":1,"after":0}'),
      ('2026-04-11T09:00:00.000Z','Item','I-2','Added','info','{"before":1,"after":2}'),
      ('2026-04-12T09:00:00.000Z','Item','I-9','Removed','info','{"before":2,"after":1}'),
      ('2026-05-02T09:00:00.000Z','Item','I-1','Removed','info','{"quantityBefore":1,"quantityAfter":0,"reason":"sold","note":"private"}'),
      ('2026-05-03T09:00:00.000Z','Item','I-2','Removed','info','{"before":2,"after":1,"reason":"disposed"}'),
      ('2026-05-04T09:00:00.000Z','Item','I-2','Removed','info','{"before":1,"after":0,"reason":"toString"}'),
      ('2026-05-05T09:00:00.000Z','Item','I-4','Removed','info','{"before":1,"after":0,"reason":"wrong-entry"}'),
      ('2026-05-06T09:00:00.000Z','Item','I-4','Deleted','info','{"quantityBefore":1,"reason":"wrong-entry"}')`);
    await q(`INSERT INTO agentic_runs ("Artikel_Nummer","Status","LastModified") VALUES ('100','approved','x'),('200','review','x'),('300','failed','x')`);
  });

  afterAll(async () => {
    await client?.getPoolInstance().end();
  });

  it('stock metrics count only the org\'s units, categorised via the taxonomy', async () => {
    const res = await stats.computeStats(['stock.byCategory', 'stock.weightByCategory', 'stock.valueByCategory', 'stock.qualityMix'], scopeA, range);
    expect(res.errors).toBeUndefined();
    expect(res.metrics['stock.byCategory']!.rows).toEqual([
      { category: { code: 20, label: 'Computer' }, subcategory: { code: 201, label: 'Laptops' }, instances: 2, quantity: 3 },
      { category: { code: null, label: null }, subcategory: { code: null, label: null }, instances: 1, quantity: 1 }
    ]);
    const weight = res.metrics['stock.weightByCategory']!;
    expect(weight.rows[0]).toMatchObject({ weightKg: 2.5, quantity: 3, quantityWithoutWeight: 2 });
    expect(weight.totalWeightKg).toBe(3.5);
    expect(res.metrics['stock.valueByCategory']!.rows[0]).toMatchObject({ quantity: 3, quantityWithoutPrice: 2 });
    expect(res.metrics['stock.valueByCategory']!.rows[0].valueChf).toBeGreaterThan(0);
    expect(res.metrics['stock.qualityMix']!.rows[0].grades).toEqual({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 1, unrated: 2 });

    const resB = await stats.computeStats(['stock.byCategory'], scopeB, range);
    expect(resB.metrics['stock.byCategory']!.rows).toEqual([
      { category: { code: 20, label: 'Computer' }, subcategory: { code: 201, label: 'Laptops' }, instances: 1, quantity: 1 }
    ]);
  });

  it('flow buckets catalogued by intake date and units from Added/Removed events', async () => {
    const res = await stats.computeStats(['flow.inOut'], scopeA, range);
    const buckets = res.metrics['flow.inOut']!.buckets;
    expect(buckets).toHaveLength(12);
    const none = { sold: 0, disposed: 0, 'used-internally': 0, lost: 0, other: 0, unspecified: 0 };
    expect(buckets.find((b) => b.start === '2026-03-01')).toEqual({ start: '2026-03-01', catalogued: 2, restocked: 0, removed: 0, removedByReason: none });
    // I-9's removal belongs to org b and must not show up here; I-3's predates reasons.
    expect(buckets.find((b) => b.start === '2026-04-01')).toEqual({
      start: '2026-04-01', catalogued: 0, restocked: 1, removed: 1, removedByReason: { ...none, unspecified: 1 }
    });
    // Instance meta (quantityBefore/After) counts; an unknown reason is "unspecified"; wrong-entry never counts.
    expect(buckets.find((b) => b.start === '2026-05-01')).toEqual({
      start: '2026-05-01', catalogued: 0, restocked: 0, removed: 3, removedByReason: { ...none, sold: 1, disposed: 1, unspecified: 1 }
    });
  });

  it('removal reasons total the range in fixed order and never expose notes', async () => {
    const res = await stats.computeStats(['flow.removalReasons'], scopeA, range);
    const value = res.metrics['flow.removalReasons']!;
    expect(value.total).toBe(4);
    expect(value.rows.map((r) => r.reason)).toEqual(['sold', 'disposed', 'used-internally', 'lost', 'other', 'unspecified']);
    expect(value.rows.find((r) => r.reason === 'sold')).toEqual({ reason: 'sold', label: 'Verkauft', units: 1 });
    expect(value.rows.find((r) => r.reason === 'unspecified')!.units).toBe(2);
    expect(JSON.stringify(res)).not.toContain('private');
  });

  it('impact counts every catalogued unit, cumulative includes earlier intake', async () => {
    const res = await stats.computeStats(['impact.co2', 'impact.weight', 'impact.itemsProcessed'], scopeA, range);
    expect(res.metrics['impact.itemsProcessed']).toEqual({ total: 4, inStock: 3, gone: 1 });
    const weight = res.metrics['impact.weight']!;
    expect(weight).toMatchObject({ totalWeightKg: 6, unitsCounted: 3, unitsWithoutWeight: 1 });
    // I-3 (2025) is before the range: it's in the first cumulative value but not in any bucket value.
    expect(weight.series[0]).toEqual({ start: '2026-01-01', value: 0, cumulative: 2.5 });
    expect(weight.series.find((b) => b.start === '2026-03-01')).toEqual({ start: '2026-03-01', value: 2.5, cumulative: 5 });
    // I-4 has no parseable intake date: counted in the total, not in the series.
    expect(weight.series[11].cumulative).toBe(5);
    const co2 = res.metrics['impact.co2']!;
    expect(co2.method).toMatch(/Estimate/);
    expect(co2.unitsCounted + co2.unitsWithoutFactor).toBe(4);
  });

  it('AI mix counts runs for refs the org holds units of', async () => {
    const resA = await stats.computeStats(['ai.statusMix'], scopeA, range);
    expect(resA.metrics['ai.statusMix']).toEqual({ counts: { approved: 1, review: 1, failed: 1 }, total: 3 });
    const resB = await stats.computeStats(['ai.statusMix'], scopeB, range);
    expect(resB.metrics['ai.statusMix']).toEqual({ counts: { approved: 1 }, total: 1 });
  });

  it('dashboard aggregates are scoped to the requester\'s org (Phase 0)', async () => {
    const asB = { authenticated: true, username: 'u', groups: [], tenant: 'b', role: 'normal' as const };
    await ownership.runWithIdentity(asB, async () => {
      expect(await db.countItems()).toBe(1);
      expect(await db.countItemsNoBox()).toBe(1);
      expect(await db.sumInventoryWeightKg()).toBe(2.5);
      expect(await db.listItemsForCo2()).toHaveLength(1);
    });
    // No login = unrestricted, as before.
    expect(await db.countItems()).toBe(5);
  });

  it('public switch: only active orgs that opted in', async () => {
    expect(await db.isPublicStatsEnabled('a')).toBe(true);
    expect(await db.isPublicStatsEnabled('b')).toBe(false);
    expect(await db.isPublicStatsEnabled('nope')).toBe(false);
  });
});
