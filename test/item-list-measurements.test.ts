import { filterAndSortItems, ItemListComputationOptions } from '../frontend/src/components/ItemListPage';
import { getMissingMeasurements, hasMissingMeasurements } from '../models/measurements';
import type { Item } from '../models';

function buildOptions(overrides: Partial<ItemListComputationOptions> = {}): ItemListComputationOptions {
  return {
    items: [],
    placementFilter: 'all',
    normalizedSearch: '',
    normalizedSubcategoryFilter: '',
    normalizedBoxFilter: '',
    stockFilter: 'any',
    normalizedAgenticFilter: null,
    shopPublicationFilter: 'all',
    imageFilter: 'all',
    priceFilter: 'all',
    sortKey: 'artikelnummer',
    sortDirection: 'asc',
    qualityThreshold: 0,
    qualityFilter: 'all',
    ...overrides
  };
}

const full = { Länge_mm: 300, Breite_mm: 200, Höhe_mm: 20, Gewicht_kg: 1.4 };

describe('measurement completeness rule', () => {
  test('all four present → nothing missing', () => {
    expect(getMissingMeasurements(full)).toEqual([]);
    expect(hasMissingMeasurements(full)).toBe(false);
  });

  test('null, empty, 0 and garbage all count as missing; numeric strings count as present', () => {
    expect(getMissingMeasurements({ Länge_mm: null, Breite_mm: '', Höhe_mm: 0, Gewicht_kg: 'abc' }))
      .toEqual(['Länge_mm', 'Breite_mm', 'Höhe_mm', 'Gewicht_kg']);
    expect(hasMissingMeasurements({ ...full, Gewicht_kg: '0.8' })).toBe(false);
  });

  test('missing ref → everything missing', () => {
    expect(getMissingMeasurements(null)).toHaveLength(4);
  });
});

describe('item list measurement filter', () => {
  const items = [
    { ItemUUID: 'I-full', Artikel_Nummer: '1', ...full, UpdatedAt: '2024-01-01' },
    { ItemUUID: 'I-noweight', Artikel_Nummer: '2', ...full, Gewicht_kg: null, UpdatedAt: '2024-01-01' },
    { ItemUUID: 'I-nodims', Artikel_Nummer: '3', Gewicht_kg: 2, UpdatedAt: '2024-01-01' },
    { ItemUUID: 'I-zero', Artikel_Nummer: '4', ...full, Höhe_mm: 0, UpdatedAt: '2024-01-01' }
  ] as unknown as Item[];

  const ids = (options: ItemListComputationOptions) =>
    filterAndSortItems(options).map((group) => group.summary.representativeItemId);

  test('missing keeps every row with any dimension or the weight absent', () => {
    expect(ids(buildOptions({ items, measurementFilter: 'missing' }))).toEqual(['I-noweight', 'I-nodims', 'I-zero']);
  });

  test('complete keeps only fully measured rows', () => {
    expect(ids(buildOptions({ items, measurementFilter: 'complete' }))).toEqual(['I-full']);
  });

  test('omitted filter behaves like all', () => {
    expect(ids(buildOptions({ items }))).toHaveLength(4);
  });
});
