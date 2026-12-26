import React, { ChangeEvent, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Box } from '../../../models/box';
import { formatDate } from '../lib/format';
import { logError, logger } from '../utils/logger';
import LocationTag from './LocationTag';
import type { BoxInventoryFilter, BoxTypeFilter } from './boxListUtils';
import { getShelfLocations } from '../data/shelfLocations';
import { useFeature } from '../context/FeaturesContext';

// TODO(agent): Confirm shelf label formatting stays aligned with box list expectations.
// TODO(agent): Review LocationTag label override coverage if new box metadata fields are added.
// TODO(agent): Revisit box list ARIA labels if location label formatting changes.

export type BoxSortKey = 'boxId' | 'location' | 'createdAt' | 'updatedAt' | 'lastInventory';

interface Props {
  boxes: Box[];
  searchValue: string;
  sortKey: BoxSortKey;
  typeFilter: BoxTypeFilter;
  locationFilter: string;
  inventoryFilter: BoxInventoryFilter;
  pendingCount: number;
  onSearchChange: (value: string) => void;
  onSortChange: (value: BoxSortKey) => void;
  onTypeFilterChange: (value: BoxTypeFilter) => void;
  onLocationFilterChange: (value: string) => void;
  onInventoryFilterChange: (value: BoxInventoryFilter) => void;
  onSelect?: (id: string) => void;
}

const SORT_LABELS: Record<BoxSortKey, string> = {
  boxId: 'Box-ID',
  location: 'Standort',
  updatedAt: 'Zuletzt aktualisiert',
  createdAt: 'Erstellt am',
  lastInventory: 'Letzte Inventur (älteste zuerst)',
};

// TODO(agent): Revisit shelf label normalization once shelf labels are editable.
function normalizeLabelValue(
  value: string | null | undefined,
  context: string,
  boxId?: string | null
): string {
  if (value == null) {
    return '';
  }

  try {
    return value.trim();
  } catch (error) {
    logError(`Failed to normalize ${context}`, error, { value, boxId });
    return '';
  }
}

function shouldIgnoreInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }

  const interactiveSelector = 'button, input, select, textarea, label, a';
  return Boolean(target.closest(interactiveSelector));
}

export default function BoxList({ boxes, searchValue, sortKey, typeFilter, locationFilter, inventoryFilter, pendingCount, onSearchChange, onSortChange, onTypeFilterChange, onLocationFilterChange, onInventoryFilterChange, onSelect }: Props) {
  logger.info?.('[BoxList] rendering boxes', { count: boxes.length });

  const navigate = useNavigate();
  const inventoryEnabled = useFeature('inventory');
  const navigateToBoxDetail = useCallback((boxId: string, source: 'click' | 'keyboard') => {
    try {
      if (onSelect) {
        onSelect(boxId);
        return;
      }
      logger.info?.('Navigating to box detail from box list row', { boxId, source });
      navigate(`/boxes/${encodeURIComponent(boxId)}`);
    } catch (navigationError) {
      logError('Failed to navigate to box detail from box list row', navigationError, {
        boxId,
        source,
      });
    }
  }, [navigate, onSelect]);

  const safeBoxes = useMemo(() => boxes ?? [], [boxes]);

  const handleSearchChange = (event: ChangeEvent<HTMLInputElement>) => {
    try {
      const nextValue = event.target.value;
      logger.info?.('[BoxList] search changed', { nextValue });
      onSearchChange(nextValue);
    } catch (err) {
      logError('Failed to handle box search change', err);
    }
  };

  const handleSortChange = (event: ChangeEvent<HTMLSelectElement>) => {
    try {
      const nextKey = event.target.value as BoxSortKey;
      logger.info?.('[BoxList] sort changed', { nextKey });
      onSortChange(nextKey);
    } catch (err) {
      logError('Failed to handle box sort change', err);
    }
  };

  const handleTypeFilterChange = (event: ChangeEvent<HTMLSelectElement>) => {
    try {
      const nextFilter = event.target.value as BoxTypeFilter;
      logger.info?.('[BoxList] type filter changed', { nextFilter });
      onTypeFilterChange(nextFilter);
    } catch (err) {
      logError('Failed to handle box type filter change', err);
    }
  };

  const handleLocationFilterChange = (event: ChangeEvent<HTMLSelectElement>) => {
    try {
      const nextLocation = event.target.value;
      logger.info?.('[BoxList] location filter changed', { nextLocation });
      onLocationFilterChange(nextLocation);
    } catch (err) {
      logError('Failed to handle box location filter change', err);
    }
  };

  return (
    <div className="box-list-wrapper">
      <div className="filter-bar" aria-label="Behälterwerkzeuge">
        <div className="filter-panel">
          <div className="filter-grid">
            <div className="filter-grid__item">
              <label className="filter-control" htmlFor="box-search">
                <span>Suche</span>
                <input
                  id="box-search"
                  type="search"
                  placeholder="Box-ID suchen"
                  value={searchValue}
                  onChange={handleSearchChange}
                  autoFocus
                />
              </label>
            </div>
            <div className="filter-grid__item">
              <label className="filter-control" htmlFor="box-type-filter">
                <span>Typ</span>
                <select id="box-type-filter" value={typeFilter} onChange={handleTypeFilterChange}>
                  <option value="all">Alle</option>
                  <option value="shelves">Regale</option>
                  <option value="boxes">Behälter</option>
                  <option value="unkatalogisiert">Unkatalogisiert</option>
                </select>
              </label>
            </div>
            <div className="filter-grid__item">
              <label className="filter-control" htmlFor="box-location-filter">
                <span>Standort</span>
                <select id="box-location-filter" value={locationFilter} onChange={handleLocationFilterChange}>
                  <option value="all">Alle Standorte</option>
                  {getShelfLocations().map((loc) => (
                    <option key={loc.id} value={loc.id}>{loc.label}</option>
                  ))}
                </select>
              </label>
            </div>
            {inventoryEnabled && <div className="filter-grid__item">
              <label className="filter-control" htmlFor="box-inventory-filter">
                <span>Inventur</span>
                <select
                  id="box-inventory-filter"
                  value={inventoryFilter}
                  onChange={(event) => onInventoryFilterChange(event.target.value as BoxInventoryFilter)}
                >
                  <option value="all">Alle</option>
                  <option value="pending">Fällig ({pendingCount})</option>
                </select>
              </label>
            </div>}
            <div className="filter-grid__item">
              <label className="filter-control" htmlFor="box-sort">
                <span>Sortieren nach</span>
                <select id="box-sort" value={sortKey} onChange={handleSortChange}>
                  {Object.entries(SORT_LABELS).filter(([key]) => inventoryEnabled || key !== 'lastInventory').map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </div>
      </div>
      <table className="box-list">
        <thead>
          <tr className="box-list-header">
            <th className="col-box-id">Behälter</th>
            <th className="col-location">Standort</th>
            <th className="col-item-count">Artikel</th>
            <th className="col-box-count">Behälter</th>
            <th className="col-total-weight">Gewicht gesamt (kg)</th>
            <th className="col-updated">Aktualisiert</th>
            {inventoryEnabled && <th className="col-inventory">Inventur</th>}
          </tr>
        </thead>
        <tbody>
          {safeBoxes.map((box) => {
            try {
              const normalizedLabel = normalizeLabelValue(box.Label, 'box label', box.BoxID);
              const normalizedShelfLabel = normalizeLabelValue(box.ShelfLabel, 'box shelf label', box.BoxID);
              const isShelf = box.BoxID.slice(0, 2).toUpperCase() === 'S-';
              // Re-check the format client-side too: old/imported rows never went through move-box validation.
              const shelfColor = typeof box.Color === 'string' && /^#[0-9a-f]{6}$/i.test(box.Color) ? box.Color : null;
              if (box.LocationId && !normalizedShelfLabel) {
                logger.warn('Missing shelf label for box list row', {
                  boxId: box.BoxID,
                  locationId: box.LocationId
                });
              }
              const rowLabelLabel = normalizedShelfLabel || normalizedLabel;
              const rowLabel = rowLabelLabel
                ? `Details für Box ${box.BoxID} in ${rowLabelLabel} öffnen`
                : `Details für Box ${box.BoxID} öffnen`;
              return (
                <tr
                  key={box.BoxID}
                  data-box-id={box.BoxID}
                  className={['box-list-row', isShelf ? 'box-list-row--shelf' : ''].filter(Boolean).join(' ')}
                  // Picked colour rides a CSS var so the stylesheet keeps owning the marker's shape.
                  style={isShelf && shelfColor ? ({ '--shelf-color': shelfColor } as React.CSSProperties) : undefined}
                  role="button"
                  tabIndex={0}
                  aria-label={rowLabel}
                  onClick={(event) => {
                    if (shouldIgnoreInteractiveTarget(event.target)) {
                      return;
                    }
                    event.preventDefault();
                    navigateToBoxDetail(box.BoxID, 'click');
                  }}
                  onKeyDown={(event) => {
                    if (shouldIgnoreInteractiveTarget(event.target)) {
                      return;
                    }
                    if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
                      event.preventDefault();
                      navigateToBoxDetail(box.BoxID, 'keyboard');
                    }
                  }}
                >
                  <td className="col-box-id">{box.BoxID}</td>
                  <td className="col-location">
                    <LocationTag
                      locationKey={box.LocationId}
                      labelOverride={normalizedShelfLabel || null}
                    />
                  </td>
                  <td className="col-item-count">{isShelf ? '—' : (Number.isFinite(box.ItemCount) ? box.ItemCount : 0)}</td>
                  <td className="col-box-count">{isShelf ? (Number.isFinite(box.BoxCount) ? box.BoxCount : 0) : '—'}</td>
                  <td className="col-total-weight">
                    {Number.isFinite(box.TotalWeightKg) ? Number(box.TotalWeightKg).toFixed(3) : '0.000'}
                  </td>
                  <td className="col-updated">{box.UpdatedAt ? formatDate(box.UpdatedAt) : ''}</td>
                  {inventoryEnabled && <td className="col-inventory">
                    {box.LastInventoryDate ? formatDate(box.LastInventoryDate) : 'nie'}
                    {box.InventoryPending && <span className="box-list-inventory-due">fällig</span>}
                  </td>}
                </tr>
              );
            } catch (err) {
              logError('Failed to render box row', err, { box });
              return null;
            }
          })}
        </tbody>
      </table>
    </div>
  );
}
