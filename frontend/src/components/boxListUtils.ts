import type { Box } from '../../../models';
import { logError, logger } from '../utils/logger';
import type { BoxSortKey } from './BoxList';

// TODO(agent): Revisit whether box list sorting should expose ascending/descending controls alongside the selected date field.
export type BoxTypeFilter = 'all' | 'shelves' | 'boxes' | 'unkatalogisiert';
export type BoxInventoryFilter = 'all' | 'pending';

export interface PrepareBoxesOptions {
  searchText: string;
  sortKey: BoxSortKey;
  typeFilter?: BoxTypeFilter;
  locationFilter?: string;
  inventoryFilter?: BoxInventoryFilter;
}

function compareBoxId(a: Box, b: Box): number {
  return (a.BoxID || '').localeCompare(b.BoxID || '');
}

function parseTimestamp(value: unknown, context: { boxId: string; field: string }): number {
  if (typeof value !== 'string' || !value.trim()) {
    return Number.NEGATIVE_INFINITY;
  }

  try {
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) {
      logger.warn?.('Invalid date value for box sorting; using fallback', { ...context, value });
      return Number.NEGATIVE_INFINITY;
    }
    return parsed;
  } catch (error) {
    logError('Failed to parse date for box sorting; using fallback', error, { ...context, value });
    return Number.NEGATIVE_INFINITY;
  }
}

function buildSearchCandidates(box: Box): string[] {
  try {
    // Notes included so unkatalogisiert (U-) boxes are found by their contents text.
    return [box.BoxID, box.LocationId, box.Label, box.ShelfLabel, box.Notes]
      .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .map((value) => value.toLowerCase());
  } catch (error) {
    logError('Failed to build box search candidates; returning empty candidates', error, {
      boxId: box?.BoxID ?? null
    });
    return [];
  }
}

export function prepareBoxesForDisplay(boxes: Box[], options: PrepareBoxesOptions): Box[] {
  const { searchText, sortKey, typeFilter = 'all', locationFilter = 'all', inventoryFilter = 'all' } = options;
  const normalizedQuery = searchText.trim().toLowerCase();

  let filtered = boxes;

  if (typeFilter === 'shelves') {
    filtered = filtered.filter((box) => box.BoxID.slice(0, 2).toUpperCase() === 'S-');
  } else if (typeFilter === 'boxes') {
    filtered = filtered.filter((box) => !['S-', 'U-'].includes(box.BoxID.slice(0, 2).toUpperCase()));
  } else if (typeFilter === 'unkatalogisiert') {
    filtered = filtered.filter((box) => box.BoxID.slice(0, 2).toUpperCase() === 'U-');
  }

  if (locationFilter !== 'all') {
    const prefix = `S-${locationFilter.toUpperCase()}-`;
    filtered = filtered.filter((box) =>
      box.LocationId != null && box.LocationId.toUpperCase().startsWith(prefix)
    );
  }

  if (inventoryFilter === 'pending') {
    filtered = filtered.filter((box) => box.InventoryPending === true);
  }

  if (normalizedQuery) {
    filtered = filtered.filter((box) => {
      const candidates = buildSearchCandidates(box);
      return candidates.some((candidate) => candidate.includes(normalizedQuery));
    });
  }

  const sorted = [...filtered].sort((a, b) => {
    switch (sortKey) {
      case 'location': {
        const locationA = (a.ShelfLabel || a.Label || a.LocationId || '').toLowerCase();
        const locationB = (b.ShelfLabel || b.Label || b.LocationId || '').toLowerCase();
        return locationA.localeCompare(locationB) || compareBoxId(a, b);
      }
      case 'updatedAt': {
        const dateA = parseTimestamp(a.UpdatedAt, { boxId: a.BoxID, field: 'UpdatedAt' });
        const dateB = parseTimestamp(b.UpdatedAt, { boxId: b.BoxID, field: 'UpdatedAt' });
        if (dateA === dateB) {
          return compareBoxId(a, b);
        }
        return dateB - dateA;
      }
      case 'createdAt': {
        const dateA = parseTimestamp(a.CreatedAt, { boxId: a.BoxID, field: 'CreatedAt' });
        const dateB = parseTimestamp(b.CreatedAt, { boxId: b.BoxID, field: 'CreatedAt' });
        if (dateA === dateB) {
          return compareBoxId(a, b);
        }
        return dateB - dateA;
      }
      case 'lastInventory': {
        // oldest check first; never-checked boxes (-Infinity) lead — that's the work queue order
        const dateA = parseTimestamp(a.LastInventoryDate, { boxId: a.BoxID, field: 'LastInventoryDate' });
        const dateB = parseTimestamp(b.LastInventoryDate, { boxId: b.BoxID, field: 'LastInventoryDate' });
        if (dateA === dateB) {
          return compareBoxId(a, b);
        }
        return dateA - dateB;
      }
      case 'boxId':
      default:
        return compareBoxId(a, b);
    }
  });

  return sorted;
}
