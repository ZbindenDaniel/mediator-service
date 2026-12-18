import React, { useEffect, useMemo, useState } from 'react';
import type { Box, Item } from '../../../models';
import { formatShelfLabel } from '../lib/shelfLabel';
import { logError, logger } from '../utils/logger';

// TODO(agent): Validate LocationTag fetch resolution once shelf labels are updated in production data.

type ItemLocationSource = Pick<Item, 'ItemUUID' | 'BoxID' | 'Location' | 'ShelfLabel'>;

interface LocationTagProps {
  item?: ItemLocationSource | null;
  itemId?: string | null;
  locationKey?: string | null;
  labelOverride?: string | null;
  className?: string;
  showId?: boolean;
}

interface ResolvedLocation {
  displayLabel: string | null;
  secondaryLabel: string | null;
  rawLocation: string | null;
  status: 'loading' | 'resolved' | 'missing';
}

// TODO(agent): Confirm secondary labels only render when fallback differs from the primary display label.
function normalizeTagValue(
  value: string | null | undefined,
  context: string,
  itemId?: string | null
): string {
  if (value == null) {
    return '';
  }

  try {
    return value.trim();
  } catch (error) {
    logError(`Failed to normalize ${context} for location tag`, error, { value, itemId });
    return '';
  }
}

function resolveFallbackLabel(locationKey: string, context: string, itemId?: string | null): string | null {
  if (!locationKey) {
    return null;
  }

  try {
    return formatShelfLabel(locationKey);
  } catch (error) {
    logError(`Failed to format fallback shelf label for ${context}`, error, { locationKey, itemId });
    return null;
  }
}

function buildLocationDisplay(
  locationKey: string | null,
  labelOverride: string | null,
  context: string,
  itemId?: string | null
): ResolvedLocation {
  const normalizedLocation = normalizeTagValue(locationKey, context, itemId);
  const normalizedLabel = normalizeTagValue(labelOverride, `${context} label override`, itemId);
  const fallbackLabel = resolveFallbackLabel(normalizedLocation, context, itemId);
  const displayLabel = normalizedLabel || fallbackLabel || normalizedLocation || null;
  const secondaryLabel = fallbackLabel && fallbackLabel !== displayLabel ? fallbackLabel : null;

  if (normalizedLocation && !fallbackLabel) {
    logger.warn('Shelf label formatter returned empty label for location tag', {
      locationKey: normalizedLocation,
      itemId: itemId ?? null,
      context
    });
  }

  if (!displayLabel) {
    logger.warn('Missing location for location tag', {
      locationKey,
      itemId: itemId ?? null,
      context
    });
    return {
      displayLabel: null,
      secondaryLabel: null,
      rawLocation: normalizedLocation || null,
      status: 'missing'
    };
  }

  return {
    displayLabel,
    secondaryLabel,
    rawLocation: normalizedLocation || null,
    status: 'resolved'
  };
}

async function fetchJson<T>(
  path: string,
  context: string,
  itemId: string | null,
  signal?: AbortSignal
): Promise<T | null> {
  try {
    const response = await fetch(path, { signal });
    if (!response.ok) {
      logger.warn('LocationTag fetch failed', { context, status: response.status, itemId, path });
      return null;
    }
    return (await response.json()) as T;
  } catch (error) {
    logError('LocationTag fetch failed', error, { context, itemId, path });
    return null;
  }
}

async function fetchItemById(itemId: string, signal?: AbortSignal): Promise<ItemLocationSource | null> {
  const data = await fetchJson<{ item?: Item }>(
    `/api/items/${encodeURIComponent(itemId)}`,
    'item',
    itemId,
    signal
  );
  if (!data?.item) {
    logger.warn('LocationTag failed to load item payload', { itemId });
    return null;
  }
  return data.item;
}

// Deduplicates concurrent box fetches: many list rows share the same box/shelf ID.
const boxFetchInFlight = new Map<string, Promise<Box | null>>();

async function fetchBoxById(boxId: string, itemId: string | null): Promise<Box | null> {
  if (boxFetchInFlight.has(boxId)) {
    return boxFetchInFlight.get(boxId)!;
  }
  const promise = fetchJson<{ box?: Box }>(
    `/api/boxes/${encodeURIComponent(boxId)}`, 'box', itemId
  ).then(data => {
    if (!data?.box) {
      logger.warn('LocationTag failed to load box payload', { itemId, boxId });
      return null;
    }
    return data.box;
  }).finally(() => boxFetchInFlight.delete(boxId));
  boxFetchInFlight.set(boxId, promise);
  return promise;
}

async function resolveLocationForItem(
  itemData: ItemLocationSource | null,
  itemId: string | null,
  signal?: AbortSignal
): Promise<ResolvedLocation> {
  const resolvedItemId = itemId ?? itemData?.ItemUUID ?? null;
  if (!itemData) {
    logger.warn('LocationTag missing item payload for location resolution', { itemId: resolvedItemId });
    return {
      displayLabel: null,
      secondaryLabel: null,
      rawLocation: null,
      status: 'missing'
    };
  }

  const directLocation = normalizeTagValue(itemData.Location, 'item location', resolvedItemId);
  const directShelfLabel = normalizeTagValue(itemData.ShelfLabel, 'item shelf label', resolvedItemId);
  if (directLocation) {
    return buildLocationDisplay(directLocation, directShelfLabel || null, 'item location', resolvedItemId);
  }
  // The list query already joins the box's shelf label; use it rather than a per-row box fetch that can fail.
  if (directShelfLabel) {
    return buildLocationDisplay(null, directShelfLabel, 'item shelf label', resolvedItemId);
  }

  const normalizedBoxId = normalizeTagValue(itemData.BoxID, 'item box id', resolvedItemId);
  if (!normalizedBoxId) {
    logger.warn('LocationTag missing item shelf and box placement', { itemId: resolvedItemId });
    return {
      displayLabel: null,
      secondaryLabel: null,
      rawLocation: null,
      status: 'missing'
    };
  }

  const box = await fetchBoxById(normalizedBoxId, resolvedItemId);
  if (!box) {
    logger.warn('LocationTag failed to resolve box for item', { itemId: resolvedItemId, boxId: normalizedBoxId });
    return {
      displayLabel: null,
      secondaryLabel: null,
      rawLocation: null,
      status: 'missing'
    };
  }

  // Item placed directly on a shelf: its "box" is the shelf, which has no LocationId of its own.
  if (normalizedBoxId.toUpperCase().startsWith('S-')) {
    return buildLocationDisplay(normalizedBoxId, normalizeTagValue(box.Label, 'shelf label', resolvedItemId) || null, 'direct shelf', resolvedItemId);
  }

  const shelfId = normalizeTagValue(box.LocationId, 'box location', resolvedItemId);
  if (!shelfId) {
    logger.warn('LocationTag missing shelf location for box', { itemId: resolvedItemId, boxId: normalizedBoxId });
    return {
      displayLabel: null,
      secondaryLabel: null,
      rawLocation: null,
      status: 'missing'
    };
  }

  const shelfBox = await fetchBoxById(shelfId, resolvedItemId);
  const shelfLabel = normalizeTagValue(
    shelfBox?.Label ?? shelfBox?.ShelfLabel,
    'shelf label',
    resolvedItemId
  );
  if (!shelfLabel) {
    logger.warn('LocationTag missing shelf label for resolved location', { itemId: resolvedItemId, shelfId });
  }

  return buildLocationDisplay(shelfId, shelfLabel || null, 'shelf location', resolvedItemId);
}

export default function LocationTag({
  item,
  itemId,
  locationKey,
  labelOverride,
  className,
  showId = false
}: LocationTagProps) {
  const resolvedItemId = useMemo(() => itemId ?? item?.ItemUUID ?? null, [itemId, item?.ItemUUID]);
  // Keyed on the fields, not the object: list rows pass a fresh literal each render, which re-ran the lookup every time.
  const itemUUID = item?.ItemUUID;
  const itemBoxId = item?.BoxID;
  const itemLocation = item?.Location;
  const itemShelfLabel = item?.ShelfLabel;
  const stableItem = useMemo<ItemLocationSource | null>(
    () => (item ? { ItemUUID: itemUUID ?? '', BoxID: itemBoxId ?? null, Location: itemLocation ?? null, ShelfLabel: itemShelfLabel ?? null } as ItemLocationSource : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [Boolean(item), itemUUID, itemBoxId, itemLocation, itemShelfLabel]
  );
  const hasDirectLocation = locationKey !== undefined || labelOverride !== undefined;
  const [resolved, setResolved] = useState<ResolvedLocation>({
    displayLabel: null,
    secondaryLabel: null,
    rawLocation: null,
    status: 'loading'
  });

  useEffect(() => {
    if (hasDirectLocation) {
      return;
    }

    let isActive = true;
    const controller = new AbortController();

    const resolve = async () => {
      setResolved({
        displayLabel: null,
        secondaryLabel: null,
        rawLocation: null,
        status: 'loading'
      });

      const baseItem = stableItem ?? (resolvedItemId ? await fetchItemById(resolvedItemId, controller.signal) : null);
      if (!isActive) {
        return;
      }
      const resolvedLocation = await resolveLocationForItem(baseItem, resolvedItemId, controller.signal);
      if (!isActive) {
        return;
      }
      setResolved(resolvedLocation);
    };

    void resolve();

    return () => {
      isActive = false;
      controller.abort();
    };
  }, [hasDirectLocation, stableItem, resolvedItemId]);

  const directDisplay = useMemo(() => {
    if (!hasDirectLocation) {
      return null;
    }
    return buildLocationDisplay(locationKey ?? null, labelOverride ?? null, 'direct location', resolvedItemId);
  }, [hasDirectLocation, locationKey, labelOverride, resolvedItemId]);

  const displayState = directDisplay ?? resolved;
  const showRawId = Boolean(
    showId &&
      displayState.rawLocation &&
      displayState.displayLabel &&
      displayState.displayLabel !== displayState.rawLocation
  );

  if (displayState.status === 'loading' && !displayState.displayLabel) {
    return <span className={className}>…</span>;
  }

  if (!displayState.displayLabel) {
    return <span className={className}>(nicht gesetzt)</span>;
  }

  return (
    <span
      className={className}
      style={{
        display: 'inline-flex',
        flexDirection: 'column',
        gap: '0.125rem'
      }}
    >
      <span>{displayState.displayLabel}</span>
      {displayState.secondaryLabel ? <span className="muted">{displayState.secondaryLabel}</span> : null}
      {showRawId ? <span className="mono">{displayState.rawLocation}</span> : null}
    </span>
  );
}
