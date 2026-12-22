import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { GoFilter } from 'react-icons/go';
import type { Box } from '../../../models';
import BoxList, { BoxSortKey } from './BoxList';
import { useSearchParams } from 'react-router-dom';
import { prepareBoxesForDisplay, type BoxInventoryFilter, type BoxTypeFilter } from './boxListUtils';
import { logError, logger } from '../utils/logger';
import { usePanelContext } from '../context/PanelContext';
import { useFeature } from '../context/FeaturesContext';

export default function BoxListPage() {
  const { setEntity } = usePanelContext();
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [searchText, setSearchText] = useState('');
  // ?inventur=faellig opens the list as the inventory work queue (linkable, e.g. from a bookmark)
  const [searchParams] = useSearchParams();
  const linkedPending = useFeature('inventory') && searchParams.get('inventur') === 'faellig';
  const [sortKey, setSortKey] = useState<BoxSortKey>(linkedPending ? 'lastInventory' : 'updatedAt');
  const [inventoryFilter, setInventoryFilter] = useState<BoxInventoryFilter>(linkedPending ? 'pending' : 'all');
  const [typeFilter, setTypeFilter] = useState<BoxTypeFilter>('all');
  const [locationFilter, setLocationFilter] = useState('all');
  // TODO: Evaluate server-side pagination when the number of boxes grows.

  useEffect(() => {
    let isMounted = true;

    async function load(): Promise<void> {
      try {
        const response = await fetch('/api/boxes');
        if (!response.ok) {
          logger.error?.('load boxes failed', { status: response.status });
          if (isMounted) {
            setError('Behälter konnten nicht geladen werden.');
          }
          return;
        }

        const data = await response.json();
        const nextBoxes: Box[] = Array.isArray(data.boxes) ? data.boxes : [];
        if (!Array.isArray(data.boxes)) {
          logger.error?.('Unexpected boxes payload shape', data);
        }
        if (isMounted) {
          setBoxes(nextBoxes);
          setError(null);
        }
        logger.info?.('loaded boxes', { count: nextBoxes.length });
      } catch (err) {
        logError('fetch boxes failed', err);
        if (isMounted) {
          setError('Behälter konnten nicht geladen werden.');
        }
      }
    }

    load();

    return () => {
      isMounted = false;
    };
  }, []);

  const preparedBoxes = useMemo(() => {
    try {
      const result = prepareBoxesForDisplay(boxes, { searchText, sortKey, typeFilter, locationFilter, inventoryFilter });
      logger.info?.('[BoxListPage] prepared boxes', {
        originalCount: boxes.length,
        filteredCount: result.length,
        sortKey,
        typeFilter,
        locationFilter,
      });
      return result;
    } catch (err) {
      logError('Failed to prepare box list', err);
      return boxes;
    }
  }, [boxes, searchText, sortKey, typeFilter, locationFilter, inventoryFilter]);

  const pendingCount = useMemo(() => boxes.filter((box) => box.InventoryPending === true).length, [boxes]);

  const handleInventoryFilterChange = (value: BoxInventoryFilter) => {
    setInventoryFilter(value);
    // "Fällig" is a work queue: oldest/never-checked first unless the user picked a sort
    if (value === 'pending' && sortKey === 'updatedAt') setSortKey('lastInventory');
    if (value === 'all' && sortKey === 'lastInventory') setSortKey('updatedAt');
  };

  const handleSearchChange = (value: string) => {
    try {
      setSearchText(value);
    } catch (err) {
      logError('Failed to update box search text', err);
    }
  };

  const handleSortChange = (key: BoxSortKey) => {
    try {
      setSortKey(key);
    } catch (err) {
      logError('Failed to update box sort key', err);
    }
  };

  const handleTypeFilterChange = (filter: BoxTypeFilter) => {
    try {
      setTypeFilter(filter);
    } catch (err) {
      logError('Failed to update box type filter', err);
    }
  };

  const handleLocationFilterChange = (value: string) => {
    try {
      setLocationFilter(value);
    } catch (err) {
      logError('Failed to update box location filter', err);
    }
  };

  const handleBoxSelect = useCallback((id: string) => {
    try {
      setEntity('box', id);
    } catch (err) {
      logError('Failed to set box entity in panel context', err, { id });
    }
  }, [setEntity]);

  const hasActiveFilters = searchText !== '' || sortKey !== 'updatedAt' || typeFilter !== 'all' || locationFilter !== 'all' || inventoryFilter !== 'all';

  const handleResetFilters = useCallback(() => {
    setSearchText('');
    setSortKey('updatedAt');
    setTypeFilter('all');
    setLocationFilter('all');
    setInventoryFilter('all');
  }, []);

  return (
    <div className="list-container box">
      <div className="list-header">
        <h2>Alle Behälter</h2>
        {hasActiveFilters && (
          <button
            type="button"
            className="filter-reset-btn"
            onClick={handleResetFilters}
            title="Filter zurücksetzen"
            aria-label="Behälter-Filter zurücksetzen"
          >
            <GoFilter aria-hidden="true" />
            <span>Filter zurücksetzen</span>
          </button>
        )}
      </div>
      {error ? (
        <div className="muted">{error}</div>
      ) : boxes.length ? (
        <BoxList
          boxes={preparedBoxes}
          searchValue={searchText}
          sortKey={sortKey}
          typeFilter={typeFilter}
          locationFilter={locationFilter}
          inventoryFilter={inventoryFilter}
          pendingCount={pendingCount}
          onSearchChange={handleSearchChange}
          onSortChange={handleSortChange}
          onTypeFilterChange={handleTypeFilterChange}
          onLocationFilterChange={handleLocationFilterChange}
          onInventoryFilterChange={handleInventoryFilterChange}
          onSelect={handleBoxSelect}
        />
      ) : (
        <div className="muted">Noch keine Behälter vorhanden.</div>
      )}
    </div>
  );
}
