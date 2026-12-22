import { normalizeArtikelNummer, isNonCanonicalArtikelNummer } from '../../../models/artikel-nummer';
import { planReconciliation, variantRunWins, type RefRow, type RunRow } from '../artikel-nummer-reconcile';

describe('normalizeArtikelNummer', () => {
  it('pads short numeric numbers to 6 digits and trims', () => {
    expect(normalizeArtikelNummer('14002')).toBe('014002');
    expect(normalizeArtikelNummer(' 14002 ')).toBe('014002');
    expect(normalizeArtikelNummer('014002')).toBe('014002');
  });

  it('leaves long and non-numeric numbers alone', () => {
    expect(normalizeArtikelNummer('1234567')).toBe('1234567');
    expect(normalizeArtikelNummer('A-2000')).toBe('A-2000');
    expect(normalizeArtikelNummer('')).toBe('');
    expect(normalizeArtikelNummer(null)).toBeNull();
  });

  it('flags non-canonical values', () => {
    expect(isNonCanonicalArtikelNummer('14002')).toBe(true);
    expect(isNonCanonicalArtikelNummer('014002')).toBe(false);
    expect(isNonCanonicalArtikelNummer('A-2000')).toBe(false);
  });
});

const ref = (nr: string, fields: Record<string, unknown> = {}): RefRow => ({ Artikel_Nummer: nr, ...fields });
const run = (nr: string, Status: string, LastModified = '2026-01-01T00:00:00Z', Id = 1): RunRow => ({ Id, Artikel_Nummer: nr, Status, LastModified });

describe('planReconciliation', () => {
  it('does nothing when every number is canonical', () => {
    expect(planReconciliation([ref('014002'), ref('A-1')], [], new Map()).steps).toEqual([]);
  });

  it('renames a lone unpadded ref', () => {
    const plan = planReconciliation([ref('14002')], [], new Map([['14002', 2]]));
    expect(plan.steps).toEqual([{ kind: 'rename', from: '14002', to: '014002', instances: 2 }]);
    expect(plan.needsReview).toEqual([]);
  });

  it('merges into the padded ref: fills gaps, keeps its values, reports conflicts', () => {
    const plan = planReconciliation(
      [
        ref('014002', { Artikelbeschreibung: 'Laptop X', Hersteller: null, Verkaufspreis: 120, LastSyncedAt: 'x' }),
        ref('14002', { Artikelbeschreibung: 'Laptop X1', Hersteller: 'Lenovo', Verkaufspreis: 120, LastSyncedAt: 'y' })
      ],
      [],
      new Map([['14002', 3]])
    );
    expect(plan.steps).toHaveLength(1);
    const step = plan.steps[0];
    if (step.kind !== 'merge') throw new Error('expected merge');
    expect(step.fill).toEqual({ Hersteller: 'Lenovo' });
    expect(step.conflicts).toEqual([{ column: 'Artikelbeschreibung', kept: 'Laptop X', dropped: 'Laptop X1' }]);
    expect(step.instances).toBe(3);
    expect(step.keepRun).toBe('none');
    expect(plan.needsReview).toEqual(['014002']);
  });

  it('keeps the better agentic run and flags it when it comes from the variant', () => {
    const refs = [ref('014002'), ref('14002')];
    const keepsVariant = planReconciliation(refs, [run('014002', 'review'), run('14002', 'approved')], new Map());
    expect(keepsVariant.steps[0]).toMatchObject({ keepRun: 'from' });
    expect(keepsVariant.needsReview).toEqual(['014002']);

    const keepsCanonical = planReconciliation(refs, [run('014002', 'approved'), run('14002', 'approved', '2025-01-01T00:00:00Z')], new Map());
    expect(keepsCanonical.steps[0]).toMatchObject({ keepRun: 'to' });
    expect(keepsCanonical.needsReview).toEqual([]);
  });

  it('reports a second Shopware product instead of overwriting', () => {
    const plan = planReconciliation(
      [ref('014002', { ShopwareProductId: 'aaa' }), ref('14002', { ShopwareProductId: 'bbb' })],
      [],
      new Map()
    );
    expect(plan.steps[0]).toMatchObject({ shopwareOrphan: 'bbb', conflicts: [] });
  });

  it('renames the busiest variant when there is no padded ref, then merges the rest into it', () => {
    const plan = planReconciliation(
      [ref('14002', { Hersteller: null }), ref(' 14002', { Hersteller: 'HP' })],
      [],
      new Map([['14002', 1], [' 14002', 5]])
    );
    expect(plan.steps.map((s) => [s.kind, s.from])).toEqual([['rename', ' 14002'], ['merge', '14002']]);
    expect(plan.steps[1]).toMatchObject({ fill: {} });
  });
});

describe('variantRunWins', () => {
  it('ranks approved > auto_approved > review > other, then newer', () => {
    expect(variantRunWins(undefined, run('a', 'failed'))).toBe(true);
    expect(variantRunWins(run('a', 'failed'), undefined)).toBe(false);
    expect(variantRunWins(run('a', 'auto_approved'), run('b', 'approved'))).toBe(true);
    expect(variantRunWins(run('a', 'review', '2026-02-01'), run('b', 'failed', '2026-03-01'))).toBe(false);
    expect(variantRunWins(run('a', 'failed', '2026-02-01'), run('b', 'failed', '2026-03-01'))).toBe(true);
  });
});
