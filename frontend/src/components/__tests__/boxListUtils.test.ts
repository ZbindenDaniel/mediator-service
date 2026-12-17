import type { Box } from '../../../../models';
import { prepareBoxesForDisplay } from '../boxListUtils';

function makeBox(overrides: Partial<Box>): Box {
  return {
    BoxID: 'B-DEFAULT',
    LocationId: null,
    UpdatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('prepareBoxesForDisplay', () => {
  it('filters by box id and location fields', () => {
    const boxes: Box[] = [
      makeBox({ BoxID: 'B-001', LocationId: 'S-AAA', Label: 'Nord Regal' }),
      makeBox({ BoxID: 'B-002', LocationId: 'S-BBB', Label: 'Sued Regal' }),
    ];

    expect(prepareBoxesForDisplay(boxes, { searchText: 'b-001', sortKey: 'boxId' })).toHaveLength(1);
    expect(prepareBoxesForDisplay(boxes, { searchText: 's-bbb', sortKey: 'boxId' })).toHaveLength(1);
    expect(prepareBoxesForDisplay(boxes, { searchText: 'sued', sortKey: 'boxId' })).toHaveLength(1);
  });

  it('sorts by updated date descending', () => {
    const boxes: Box[] = [
      makeBox({ BoxID: 'B-OLD', UpdatedAt: '2024-01-01T00:00:00.000Z' }),
      makeBox({ BoxID: 'B-NEW', UpdatedAt: '2024-05-01T00:00:00.000Z' }),
    ];

    const result = prepareBoxesForDisplay(boxes, { searchText: '', sortKey: 'updatedAt' });
    expect(result.map((box) => box.BoxID)).toEqual(['B-NEW', 'B-OLD']);
  });
});

describe('prepareBoxesForDisplay inventory queue', () => {
  const boxes = [
    { BoxID: 'B-FRESH', LocationId: null, UpdatedAt: '2026-01-01', LastInventoryDate: '2026-12-01T00:00:00Z', InventoryPending: false },
    { BoxID: 'B-OLD', LocationId: null, UpdatedAt: '2026-01-01', LastInventoryDate: '2025-01-01T00:00:00Z', InventoryPending: true },
    { BoxID: 'B-NEVER', LocationId: null, UpdatedAt: '2026-01-01', LastInventoryDate: null, InventoryPending: true },
  ] as any[];

  it('filters to pending boxes', () => {
    const result = prepareBoxesForDisplay(boxes, { searchText: '', sortKey: 'boxId', inventoryFilter: 'pending' });
    expect(result.map((b) => b.BoxID)).toEqual(['B-NEVER', 'B-OLD']);
  });

  it('sorts never-checked first, then oldest check', () => {
    const result = prepareBoxesForDisplay(boxes, { searchText: '', sortKey: 'lastInventory' });
    expect(result.map((b) => b.BoxID)).toEqual(['B-NEVER', 'B-OLD', 'B-FRESH']);
  });
});
