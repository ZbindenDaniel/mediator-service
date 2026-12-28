import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GoContainer, GoFilter, GoSearch } from 'react-icons/go';
import { useSearchParams } from 'react-router-dom';
import { usePanelContext } from '../context/PanelContext';
import { useSetBulkSelection } from '../context/BulkSelectionContext';
import type { AgenticRunStatus, Item } from '../../../models';
import {
  AGENTIC_RUN_STATUS_NOT_STARTED,
  AGENTIC_RUN_STATUSES
} from '../../../models';
import { describeQuality, normalizeQuality, QUALITY_LABELS, QUALITY_MIN } from '../../../models/quality';
import { hasMissingMeasurements } from '../../../models/measurements';
import { describeAgenticStatus } from '../lib/agenticStatusLabels';
import {
  clearItemListFilters,
  buildItemListQueryParams,
  getActiveFilterDescriptions,
  getDefaultItemListFilters,
  hasNonDefaultFilters,
  ITEM_LIST_FILTERS_CHANGED_EVENT,
  ITEM_LIST_FILTERS_RESET_REQUESTED_EVENT,
  ItemListFilterChangeDetail,
  ItemListFilters,
  ItemListSortKey,
  loadItemListFilters,
  persistItemListFilters
} from '../lib/itemListFiltersStorage';
import { groupItemsForDisplay, GroupedItemDisplay, resolveGroupPrice, resolveGroupUpdatedAt } from '../lib/itemGrouping';
import {
  ITEM_LIST_COLUMN_OPTIONS,
  ItemListColumnKey,
  loadItemListColumns,
  saveItemListColumns
} from '../lib/itemListColumns';
import { buildSearchHaystack, matchesSearchTokens, normalizeSearchText, tokenizeSearch } from '../lib/itemSearch';
import { logError, logger } from '../utils/logger';
import { useUserMarks } from '../context/UserMarksContext';
import { useTaxonomy } from '../context/TaxonomyContext';
import ItemList from './ItemList';
import LoadingPage from './LoadingPage';
import { useFeatures } from '../context/FeaturesContext';
import { useIdentity } from '../context/IdentityContext';

// TODO(agentic): Extend item list page sorting and filtering controls for enriched inventory views.
// TODO(agentic-status-ui): Replace single-select status filtering with quick filters once reviewer workflows expand.
// TODO(storage-sync): Persist list filters to localStorage so returning users keep their preferences across sessions.
// TODO(item-entity-filter): Confirm UX for reference-only rows when enriching the item repository view.
// TODO(subcategory-filter): Confirm whether Unterkategorien_B should be matched alongside Unterkategorien_A.
// TODO(subcategory-input): Validate the subcategory filter options against updated taxonomy definitions.
// TODO(subcategory-input-logging): Confirm datalist input logging after feedback from warehouse users.
// TODO(grouped-item-list): Confirm grouping keys and filter behavior once backend grouped payloads are live.
// TODO(entrydate-sort): Confirm entry date ordering expectations for the list view.
// TODO(placement-filter-ui): Validate whether placement filter should expose shelf-level placement states in future.
// TODO(filter-order-ui): Keep quality slider rendered after categorical filters unless UX feedback changes.
// TODO(item-list-url-filters): Extend URL parsing beyond box filter after deep-link requirements are confirmed.
// TODO(item-list-deeplink-indicator): Revisit whether deep-link indicator should persist after users clear all active filters.

const ITEM_LIST_DEFAULT_FILTERS = getDefaultItemListFilters();

function parseItemListFiltersFromUrl(searchParams: URLSearchParams): Partial<ItemListFilters> {
  const parsed: Partial<ItemListFilters> = {};
  try {
    const qValue = searchParams.get('q');
    if (qValue !== null && qValue.trim()) {
      parsed.searchTerm = qValue.trim();
    }
    const boxValues = searchParams.getAll('box');
    const boxAliasValues = searchParams.getAll('boxFilter');
    if (boxValues.length > 1 || boxAliasValues.length > 1) {
      logger.warn?.('Ignoring extra box query param values for item list filters', {
        boxValues,
        boxAliasValues
      });
    }
    if (boxValues.length > 0 && boxAliasValues.length > 0 && boxValues[0] !== boxAliasValues[0]) {
      logger.warn?.('Item list URL contains conflicting box query params; preferring box over boxFilter', {
        box: boxValues[0],
        boxFilter: boxAliasValues[0]
      });
    }
    const rawBox = boxValues[0] ?? boxAliasValues[0] ?? null;
    if (rawBox !== null) {
      parsed.boxFilter = rawBox;
    }
  } catch (error) {
    logError('Failed to parse item list filters from URL', error);
  }
  return parsed;
}

function hasItemListUrlFilterParams(searchParams: URLSearchParams): boolean {
  try {
    return searchParams.has('box') || searchParams.has('boxFilter') || searchParams.has('q');
  } catch (error) {
    logError('Failed to detect item list URL filter params', error);
    return false;
  }
}

const resolveItemQuality = (value: unknown) => normalizeQuality(value, console) ?? QUALITY_MIN;
const resolveEntryTimestamp = (
  value: unknown,
  context: { field: string; itemId: string | null }
): number | null => {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  try {
    const parsed = Date.parse(String(value));
    if (Number.isNaN(parsed)) {
      logger.warn?.('Invalid item date for entry sort', {
        field: context.field,
        value,
        itemId: context.itemId
      });
      return null;
    }
    return parsed;
  } catch (error) {
    logError('Failed to parse item entry date for sorting', error, {
      field: context.field,
      value,
      itemId: context.itemId
    });
    return null;
  }
};

export interface ItemListComputationOptions {
  items: Item[];
  placementFilter: ItemListFilters['placementFilter'];
  normalizedSearch: string;
  normalizedSubcategoryFilter: string;
  normalizedBoxFilter: string;
  stockFilter: 'any' | 'instock' | 'outofstock';
  // null = no filter (show all); array = the set of statuses to show (empty = show none).
  normalizedAgenticFilter: AgenticRunStatus[] | null;
  shopPublicationFilter: ItemListFilters['shopPublicationFilter'];
  imageFilter: ItemListFilters['imageFilter'];
  priceFilter: ItemListFilters['priceFilter'];
  // Optional (defaults to 'all') so existing callers/tests that predate it keep compiling.
  measurementFilter?: ItemListFilters['measurementFilter'];
  sortKey: ItemListSortKey;
  sortDirection: 'asc' | 'desc';
  qualityThreshold: number;
  qualityFilter: ItemListFilters['qualityFilter'];
  // Subcategory code → normalized "subcategory category" names, so the Unterkategorie filter also
  // matches by name ("laptop"). Optional: without it only the code is matched.
  subcategoryNames?: Map<string, string>;
}

/** Code → normalized names for the Unterkategorie filter (see ItemListComputationOptions). */
export function buildSubcategoryNameLookup(
  categories: { label: string; subcategories: { code: number; label: string }[] }[]
): Map<string, string> {
  const lookup = new Map<string, string>();
  for (const category of categories) {
    for (const subcategory of category.subcategories) {
      lookup.set(
        String(subcategory.code).padStart(4, '0'),
        normalizeSearchText(`${subcategory.label} ${category.label}`)
      );
    }
  }
  return lookup;
}

function resolveBinaryFlag(value: unknown, context: { field: 'Shopartikel' | 'Veröffentlicht_Status'; itemId: string | null }): 0 | 1 | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  try {
    if (typeof value === 'number') {
      return value === 1 ? 1 : value === 0 ? 0 : null;
    }
    if (typeof value === 'boolean') {
      return value ? 1 : 0;
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === '1' || normalized === 'true' || normalized === 'yes') {
        return 1;
      }
      if (normalized === '0' || normalized === 'false' || normalized === 'no') {
        return 0;
      }
    }
    logger.warn?.('Item list filter received unexpected binary flag value', {
      field: context.field,
      value,
      itemId: context.itemId
    });
    return null;
  } catch (error) {
    logError('Failed to normalize shop/publication flag for item list filtering', error, {
      field: context.field,
      value,
      itemId: context.itemId
    });
    return null;
  }
}

function matchesShopPublicationFilter(
  group: GroupedItemDisplay,
  filter: ItemListFilters['shopPublicationFilter']
): boolean {
  if (filter === 'all') {
    return true;
  }
  if (filter === 'ordered') {
    // Picking list: units the shop-order poller reserved (still in stock, waiting to ship).
    return group.items.some((it) => Boolean(it.ShopOrderNumber));
  }
  const representative = group.representative;
  const itemId = group.summary.representativeItemId ?? representative?.ItemUUID ?? null;
  const shopartikelFlag = resolveBinaryFlag(representative?.Shopartikel, {
    field: 'Shopartikel',
    itemId
  });
  const publicationFlag = resolveBinaryFlag(representative?.Veröffentlicht_Status, {
    field: 'Veröffentlicht_Status',
    itemId
  });

  if (filter === 'inShop') {
    return shopartikelFlag === 1 && publicationFlag === 1;
  }
  if (filter === 'notPublished') {
    return shopartikelFlag === 1 && publicationFlag === 0;
  }
  return shopartikelFlag === 0;
}

interface SubcategoryOption {
  value: string;
  label: string;
  categoryLabel: string;
}

function groupHasImages(group: GroupedItemDisplay): boolean {
  const rep = group.representative;
  if (!rep) return false;
  const hasImageNames = rep.ImageNames !== null && rep.ImageNames !== undefined && rep.ImageNames !== '';
  const hasGrafikname = rep.Grafikname !== null && rep.Grafikname !== undefined && rep.Grafikname !== '';
  return hasImageNames || hasGrafikname;
}

// Positive price or null; 0/empty/garbage all mean "no price" (ERP exports 0 for unpriced refs).
export function filterAndSortItems(options: ItemListComputationOptions): GroupedItemDisplay[] {
  const {
    items,
    placementFilter,
    normalizedSearch,
    normalizedSubcategoryFilter,
    normalizedBoxFilter,
    stockFilter,
    normalizedAgenticFilter,
    shopPublicationFilter,
    imageFilter,
    priceFilter,
    measurementFilter = 'all',
    sortKey,
    sortDirection,
    qualityThreshold,
    qualityFilter,
    subcategoryNames
  } = options;
  const searchTokens = tokenizeSearch(normalizedSearch);
  const normalizedSubcategoryName = normalizeSearchText(normalizedSubcategoryFilter);

  const placedItems = placementFilter === 'unplaced'
    ? items.filter((it) => !it.BoxID)
    : placementFilter === 'placed'
      ? items.filter((it) => Boolean(it.BoxID))
      : items;
  // Per unit, before grouping: a ref's group mixes ordered and free units, the picking list wants only the ordered.
  const baseItems = shopPublicationFilter === 'ordered'
    ? placedItems.filter((it) => Boolean(it.ShopOrderNumber))
    : placedItems;
  const groupedItems = groupItemsForDisplay(baseItems, { logContext: 'item-list-grouping' });
  const searched = groupedItems.filter((group) => {
    const representative = group.representative;
    const matchesSearch = searchTokens.length
      ? matchesSearchTokens(buildSearchHaystack(group.items), searchTokens)
      : true;
    const groupCategory = group.summary.Category
      ?? (typeof representative?.Unterkategorien_A === 'number'
        ? String(representative.Unterkategorien_A).padStart(4, '0')
        : typeof representative?.Unterkategorien_A === 'string'
          ? representative.Unterkategorien_A
          : null)
      ?? '';
    const matchesSubcategory = normalizedSubcategoryFilter
      ? groupCategory.toLowerCase().includes(normalizedSubcategoryFilter)
        || Boolean(subcategoryNames?.get(groupCategory)?.includes(normalizedSubcategoryName))
      : true;
    // Box, shelf and shelf label of every instance: a box ID used to hide the shelf from the match.
    const matchesBox = normalizedBoxFilter
      ? group.items.some((it) => [it.BoxID, it.Location, it.ShelfLabel]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(normalizedBoxFilter)))
      : true;
    const stockValue = group.totalStock;
    const matchesStock =
      stockFilter === 'instock'
        ? stockValue > 0
        : stockFilter === 'outofstock'
          ? stockValue <= 0
          : true;
    const agenticStatus = group.agenticStatusSummary ?? AGENTIC_RUN_STATUS_NOT_STARTED;
    // null = no filter; otherwise the status must be in the selected set (empty set → matches none).
    const matchesAgenticStatus = normalizedAgenticFilter
      ? normalizedAgenticFilter.includes(agenticStatus)
      : true;
    const matchesShopPublication = matchesShopPublicationFilter(group, shopPublicationFilter);
    const groupQuality = group.summary.Quality ?? representative?.Quality;
    const rawGroupQuality = typeof groupQuality === 'number' ? groupQuality : null;
    const matchesQuality =
      qualityFilter === 'all' ? true :
      qualityFilter === 'missing' ? rawGroupQuality === null :
      rawGroupQuality !== null; // 'rated': must have a value
    const matchesImageFilter = imageFilter === 'all'
      ? true
      : imageFilter === 'noImages'
        ? !groupHasImages(group)
        : groupHasImages(group);
    const matchesPriceFilter = priceFilter === 'all'
      ? true
      : priceFilter === 'noPrice'
        ? resolveGroupPrice(group) === null
        : priceFilter === 'suggested'
          // Ladder pricing: an AI price suggestion waits for confirmation (the state lives on the ref's run).
          ? representative?.PriceState === 'suggested' && resolveGroupPrice(group) === null
          : resolveGroupPrice(group) !== null;
    // Dimensions/weight live on the ref, so the representative speaks for the whole group.
    const matchesMeasurementFilter = measurementFilter === 'all'
      ? true
      : measurementFilter === 'missing'
        ? hasMissingMeasurements(representative)
        : !hasMissingMeasurements(representative);

    return matchesSearch
      && matchesSubcategory
      && matchesBox
      && matchesStock
      && matchesAgenticStatus
      && matchesShopPublication
      && matchesQuality
      && matchesImageFilter
      && matchesPriceFilter
      && matchesMeasurementFilter;
  });

  const sorted = [...searched].sort((a, b) => {
    const direction = sortDirection === 'asc' ? 1 : -1;
    if (sortKey === 'stock') {
      const aStock = Number.isFinite(a.totalStock) ? a.totalStock : -Infinity;
      const bStock = Number.isFinite(b.totalStock) ? b.totalStock : -Infinity;
      if (aStock === bStock) {
        return (a.summary.representativeItemId ?? '').localeCompare(b.summary.representativeItemId ?? '') * direction;
      }
      return (aStock - bStock) * direction;
    }

    if (sortKey === 'agenticStatus') {
      const statusOrder = (status: AgenticRunStatus | null | undefined) => {
        const resolved = status ?? AGENTIC_RUN_STATUS_NOT_STARTED;
        const idx = AGENTIC_RUN_STATUSES.indexOf(resolved);
        return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
      };
      const aStatusOrder = statusOrder(a.agenticStatusSummary);
      const bStatusOrder = statusOrder(b.agenticStatusSummary);
      if (aStatusOrder === bStatusOrder) {
        return (a.summary.representativeItemId ?? '').localeCompare(b.summary.representativeItemId ?? '') * direction;
      }
      return (aStatusOrder - bStatusOrder) * direction;
    }

    if (sortKey === 'quality') {
      const aQuality = resolveItemQuality(a.summary.Quality ?? a.representative?.Quality);
      const bQuality = resolveItemQuality(b.summary.Quality ?? b.representative?.Quality);
      if (aQuality === bQuality) {
        return (a.summary.representativeItemId ?? '').localeCompare(b.summary.representativeItemId ?? '') * direction;
      }
      return (aQuality - bQuality) * direction;
    }

    if (sortKey === 'price') {
      const aPrice = resolveGroupPrice(a);
      const bPrice = resolveGroupPrice(b);
      if (aPrice === bPrice) {
        return (a.summary.representativeItemId ?? '').localeCompare(b.summary.representativeItemId ?? '') * direction;
      }
      // Unpriced rows always sink to the bottom: in asc they'd otherwise bury every real price under the 0s.
      if (aPrice === null) return 1;
      if (bPrice === null) return -1;
      return (aPrice - bPrice) * direction;
    }

    if (sortKey === 'entryDate') {
      const entryTimestampFor = (group: GroupedItemDisplay) => {
        const representative = group.representative;
        const itemId = group.summary.representativeItemId ?? representative?.ItemUUID ?? null;
        const primary = resolveEntryTimestamp(representative?.Datum_erfasst, {
          field: 'Datum_erfasst',
          itemId
        });
        if (primary !== null) {
          return primary;
        }
        return resolveEntryTimestamp(representative?.UpdatedAt ?? '', {
          field: 'UpdatedAt',
          itemId
        });
      };
      const aEntry = entryTimestampFor(a);
      const bEntry = entryTimestampFor(b);
      if (aEntry === bEntry) {
        return (a.summary.representativeItemId ?? '').localeCompare(b.summary.representativeItemId ?? '') * direction;
      }
      const aValue = aEntry ?? Number.NEGATIVE_INFINITY;
      const bValue = bEntry ?? Number.NEGATIVE_INFINITY;
      return (aValue - bValue) * direction;
    }

    if (sortKey === 'lastModified') {
      const aTime = Date.parse(resolveGroupUpdatedAt(a) ?? '');
      const bTime = Date.parse(resolveGroupUpdatedAt(b) ?? '');
      const aValue = Number.isNaN(aTime) ? Number.NEGATIVE_INFINITY : aTime;
      const bValue = Number.isNaN(bTime) ? Number.NEGATIVE_INFINITY : bTime;
      if (aValue === bValue) {
        return (a.summary.representativeItemId ?? '').localeCompare(b.summary.representativeItemId ?? '') * direction;
      }
      return (aValue - bValue) * direction;
    }

    if (sortKey === 'lastSynced') {
      const syncedTimestampFor = (group: GroupedItemDisplay) => {
        const val = group.representative?.LastSyncedAt;
        const itemId = group.summary.representativeItemId ?? group.representative?.ItemUUID ?? null;
        return resolveEntryTimestamp(val ?? '', { field: 'LastSyncedAt' as any, itemId });
      };
      const aSync = syncedTimestampFor(a);
      const bSync = syncedTimestampFor(b);
      if (aSync === bSync) {
        return (a.summary.representativeItemId ?? '').localeCompare(b.summary.representativeItemId ?? '') * direction;
      }
      // null (never synced) sorts to bottom in desc, top in asc
      const aValue = aSync ?? Number.NEGATIVE_INFINITY;
      const bValue = bSync ?? Number.NEGATIVE_INFINITY;
      return (aValue - bValue) * direction;
    }

    if (sortKey === 'agenticLastRun') {
      const lastRunTimestampFor = (group: GroupedItemDisplay) => {
        const val = group.representative?.AgenticLastRunAt;
        const itemId = group.summary.representativeItemId ?? group.representative?.ItemUUID ?? null;
        return resolveEntryTimestamp(val ?? '', { field: 'AgenticLastRunAt' as any, itemId });
      };
      const aRun = lastRunTimestampFor(a);
      const bRun = lastRunTimestampFor(b);
      if (aRun === bRun) {
        return (a.summary.representativeItemId ?? '').localeCompare(b.summary.representativeItemId ?? '') * direction;
      }
      // null (never run) sorts to bottom in desc, top in asc
      const aValue = aRun ?? Number.NEGATIVE_INFINITY;
      const bValue = bRun ?? Number.NEGATIVE_INFINITY;
      return (aValue - bValue) * direction;
    }

    const valueFor = (group: GroupedItemDisplay) => {
      switch (sortKey) {
        case 'artikelnummer':
          return group.summary.Artikel_Nummer?.trim().toLowerCase()
            ?? group.representative?.Artikel_Nummer?.trim().toLowerCase()
            ?? '';
        case 'box':
          return group.summary.BoxID?.trim().toLowerCase()
            ?? group.summary.Location?.trim().toLowerCase()
            ?? group.representative?.BoxID?.trim().toLowerCase()
            ?? group.representative?.Location?.trim().toLowerCase()
            ?? '';
        case 'uuid':
          return group.summary.representativeItemId?.trim().toLowerCase() ?? '';
        case 'subcategory':
          return group.summary.Category?.toLowerCase()
            ?? group.representative?.Unterkategorien_A?.toString().toLowerCase()
            ?? '';
        case 'artikelbeschreibung':
        default:
          return group.representative?.Artikelbeschreibung?.trim().toLowerCase() ?? '';
      }
    };
    const aVal = valueFor(a);
    const bVal = valueFor(b);
    if (aVal === bVal) {
      return (a.summary.representativeItemId ?? '').localeCompare(b.summary.representativeItemId ?? '') * direction;
    }
    return aVal.localeCompare(bVal) * direction;
  });

  return sorted;
}

export default function ItemListPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { setEntity, setMultiSelection, clearSelection, clearMultiSelection, entityType, entityId } = usePanelContext();
  const setBulkSelection = useSetBulkSelection();
  const features = useFeatures();
  const { isViewer } = useIdentity();
  const [items, setItems] = useState<Item[]>([]);
  const [placementFilter, setPlacementFilter] = useState<ItemListFilters['placementFilter']>(ITEM_LIST_DEFAULT_FILTERS.placementFilter);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // TODO(item-list-search): Stage search input until we explicitly commit the filter on Enter.
  const [searchTerm, setSearchTerm] = useState(ITEM_LIST_DEFAULT_FILTERS.searchTerm);
  const [searchInput, setSearchInput] = useState(ITEM_LIST_DEFAULT_FILTERS.searchTerm);
  const [sortKey, setSortKey] = useState<ItemListSortKey>(ITEM_LIST_DEFAULT_FILTERS.sortKey);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>(ITEM_LIST_DEFAULT_FILTERS.sortDirection);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // TODO(subcategory-input-staging): Confirm whether we should surface an explicit apply button next to the input.
  const [subcategoryFilter, setSubcategoryFilter] = useState(ITEM_LIST_DEFAULT_FILTERS.subcategoryFilter);
  const [subcategoryInput, setSubcategoryInput] = useState(ITEM_LIST_DEFAULT_FILTERS.subcategoryFilter);
  const [stockFilter, setStockFilter] = useState<'any' | 'instock' | 'outofstock'>('any');
  const [boxFilter, setBoxFilter] = useState(ITEM_LIST_DEFAULT_FILTERS.boxFilter);
  const [boxInput, setBoxInput] = useState(ITEM_LIST_DEFAULT_FILTERS.boxFilter);
  const [agenticStatusFilter, setAgenticStatusFilter] = useState<AgenticRunStatus[]>(ITEM_LIST_DEFAULT_FILTERS.agenticStatusFilter);
  // Draft selection shown while the "Ki-Status" multiselect is open; only committed to agenticStatusFilter on close so the list doesn't re-filter on every checkbox click.
  const [agenticStatusDraft, setAgenticStatusDraft] = useState<AgenticRunStatus[]>(ITEM_LIST_DEFAULT_FILTERS.agenticStatusFilter);
  // TODO(shop-publication-filter-ui): Consider replacing dropdown with segmented quick filter if additional states are introduced.
  const [shopPublicationFilter, setShopPublicationFilter] = useState<ItemListFilters['shopPublicationFilter']>(ITEM_LIST_DEFAULT_FILTERS.shopPublicationFilter);
  const [entityFilter, setEntityFilter] = useState<ItemListFilters['entityFilter']>(ITEM_LIST_DEFAULT_FILTERS.entityFilter);
  const [imageFilter, setImageFilter] = useState<ItemListFilters['imageFilter']>(ITEM_LIST_DEFAULT_FILTERS.imageFilter);
  const [priceFilter, setPriceFilter] = useState<ItemListFilters['priceFilter']>(ITEM_LIST_DEFAULT_FILTERS.priceFilter);
  const [measurementFilter, setMeasurementFilter] = useState<ItemListFilters['measurementFilter']>(ITEM_LIST_DEFAULT_FILTERS.measurementFilter);
  const [qualityThreshold, setQualityThreshold] = useState(ITEM_LIST_DEFAULT_FILTERS.qualityThreshold);
  const [qualityFilter, setQualityFilter] = useState<ItemListFilters['qualityFilter']>(ITEM_LIST_DEFAULT_FILTERS.qualityFilter);
  const [marksFilter, setMarksFilter] = useState(ITEM_LIST_DEFAULT_FILTERS.marksFilter);
  const { allMarkedUUIDs } = useUserMarks();
  const { categories } = useTaxonomy();
  const [filtersReady, setFiltersReady] = useState(false);
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState<Set<ItemListColumnKey>>(() => loadItemListColumns());
  const latestFiltersRef = useRef<ItemListFilters>(ITEM_LIST_DEFAULT_FILTERS);
  const persistTimeoutRef = useRef<number | null>(null);
  const [isDeepLinkFilterSession, setIsDeepLinkFilterSession] = useState(false);

  // Only watch filter-relevant URL params (box, q) — not panel params (entity/id/tab).
  // Panel params change on every tab/entity switch; including searchParams directly caused
  // loadItems to fire on each navigation, which was the main list-reload regression.
  const boxParam = searchParams.get('box');
  const qParam = searchParams.get('q');

  useEffect(() => {
    try {
      const hasUrlFilterParams = hasItemListUrlFilterParams(searchParams);
      const urlFilters = parseItemListFiltersFromUrl(searchParams);
      const storedFilters = hasUrlFilterParams ? null : loadItemListFilters(ITEM_LIST_DEFAULT_FILTERS);
      const mergedFilters: ItemListFilters = {
        ...ITEM_LIST_DEFAULT_FILTERS,
        ...(storedFilters || {}),
        ...urlFilters
      };

      setSearchTerm(mergedFilters.searchTerm);
      setSearchInput(mergedFilters.searchTerm);
      setSubcategoryFilter(mergedFilters.subcategoryFilter);
      setSubcategoryInput(mergedFilters.subcategoryFilter);
      setBoxFilter(mergedFilters.boxFilter);
      setBoxInput(mergedFilters.boxFilter);
      setAgenticStatusFilter(mergedFilters.agenticStatusFilter);
      setShopPublicationFilter(mergedFilters.shopPublicationFilter);
      setPlacementFilter(mergedFilters.placementFilter);
      setSortKey(mergedFilters.sortKey);
      setSortDirection(mergedFilters.sortDirection);
      setEntityFilter(mergedFilters.entityFilter);
      setImageFilter(mergedFilters.imageFilter);
      setPriceFilter(mergedFilters.priceFilter);
      setMeasurementFilter(mergedFilters.measurementFilter);
      setQualityThreshold(mergedFilters.qualityThreshold);
      setQualityFilter(mergedFilters.qualityFilter);
      setMarksFilter(mergedFilters.marksFilter);
      setIsDeepLinkFilterSession(hasUrlFilterParams);

      if (storedFilters) {
        logger.info?.('Restored item list filters from localStorage');
      }
      if (hasUrlFilterParams) {
        logger.info?.('Skipping stored item list filters because URL deep-link params are present');
      }
      const appliedUrlKeys = Object.keys(urlFilters);
      if (appliedUrlKeys.length > 0) {
        logger.info?.('Applied item list filters from URL query params', { keys: appliedUrlKeys });
      }

      latestFiltersRef.current = mergedFilters;
    } catch (error) {
      logError('Failed to initialize item list filters', error);
      latestFiltersRef.current = ITEM_LIST_DEFAULT_FILTERS;
      setIsDeepLinkFilterSession(false);
    } finally {
      setFiltersReady(true);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxParam, qParam]);

  useEffect(() => {
    const handleFilterReset = () => {
      setSearchTerm(ITEM_LIST_DEFAULT_FILTERS.searchTerm);
      setSearchInput(ITEM_LIST_DEFAULT_FILTERS.searchTerm);
      setSubcategoryFilter(ITEM_LIST_DEFAULT_FILTERS.subcategoryFilter);
      setSubcategoryInput(ITEM_LIST_DEFAULT_FILTERS.subcategoryFilter);
      setBoxFilter(ITEM_LIST_DEFAULT_FILTERS.boxFilter);
      setBoxInput(ITEM_LIST_DEFAULT_FILTERS.boxFilter);
      setAgenticStatusFilter(ITEM_LIST_DEFAULT_FILTERS.agenticStatusFilter);
      setShopPublicationFilter(ITEM_LIST_DEFAULT_FILTERS.shopPublicationFilter);
      setPlacementFilter(ITEM_LIST_DEFAULT_FILTERS.placementFilter);
      setSortKey(ITEM_LIST_DEFAULT_FILTERS.sortKey);
      setSortDirection(ITEM_LIST_DEFAULT_FILTERS.sortDirection);
      setEntityFilter(ITEM_LIST_DEFAULT_FILTERS.entityFilter);
      setImageFilter(ITEM_LIST_DEFAULT_FILTERS.imageFilter);
      setPriceFilter(ITEM_LIST_DEFAULT_FILTERS.priceFilter);
      setMeasurementFilter(ITEM_LIST_DEFAULT_FILTERS.measurementFilter);
      setQualityThreshold(ITEM_LIST_DEFAULT_FILTERS.qualityThreshold);
      setQualityFilter(ITEM_LIST_DEFAULT_FILTERS.qualityFilter);
      setMarksFilter(ITEM_LIST_DEFAULT_FILTERS.marksFilter);
      clearItemListFilters();
      setSelectedIds(new Set());
      console.info('Item list filters reset to defaults via header');
    };

    window.addEventListener(ITEM_LIST_FILTERS_RESET_REQUESTED_EVENT, handleFilterReset);
    return () => window.removeEventListener(ITEM_LIST_FILTERS_RESET_REQUESTED_EVENT, handleFilterReset);
  }, []);

  useEffect(() => {
    setAgenticStatusDraft(agenticStatusFilter);
  }, [agenticStatusFilter]);

  const currentFilters: ItemListFilters = useMemo(() => ({
    searchTerm,
    subcategoryFilter,
    boxFilter,
    agenticStatusFilter,
    shopPublicationFilter,
    placementFilter,
    imageFilter,
    priceFilter,
    measurementFilter,
    entityFilter,
    sortKey,
    sortDirection,
    qualityThreshold,
    qualityFilter,
    marksFilter
  }), [
    searchTerm,
    subcategoryFilter,
    boxFilter,
    agenticStatusFilter,
    shopPublicationFilter,
    placementFilter,
    imageFilter,
    priceFilter,
    measurementFilter,
    entityFilter,
    sortKey,
    sortDirection,
    qualityThreshold,
    qualityFilter,
    marksFilter
  ]);

  useEffect(() => {
    latestFiltersRef.current = currentFilters;
  }, [currentFilters]);

  const handleSearchInputChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    setSearchInput(event.target.value);
    // Clearing (✕ or backspace) applies at once — waiting for Enter on an empty field felt broken.
    if (!event.target.value.trim()) {
      setSearchTerm('');
    }
  }, []);

  const handleSearchInputKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') {
      return;
    }
    event.preventDefault();
    const nextValue = event.currentTarget.value;
    try {
      setSearchTerm(nextValue);
      logger.info?.('Applied item list search filter', {
        length: nextValue.trim().length
      });
    } catch (error) {
      logError('Failed to apply item list search filter', error, {
        value: nextValue
      });
    }
  }, []);

  const loadItems = useCallback(async ({ silent = false, filters }: { silent?: boolean; filters?: ItemListFilters } = {}) => {
    const effectiveFilters = filters || latestFiltersRef.current;
    latestFiltersRef.current = effectiveFilters;
    if (silent) {
      setIsRefreshing(true);
    } else {
      setIsLoading(true);
    }
    try {
      setError(null);
      const query = buildItemListQueryParams(effectiveFilters);
      const response = await fetch(`/api/items?${query.toString()}`);
      if (!response.ok) {
        console.error('load items failed', response.status);
        try {
          const problem = await response.json();
          setError(problem?.error || 'Fehler beim Laden der Artikel.');
        } catch (jsonErr) {
          console.error('Failed to parse error response for items', jsonErr);
          setError('Fehler beim Laden der Artikel.');
        }
        return;
      }
      const data = await response.json();
      const nextItems: Item[] = Array.isArray(data.items) ? data.items : [];
      setItems(nextItems);
      console.log('loaded items', nextItems.length);
    } catch (err) {
      console.error('fetch items failed', err);
      setError('Fehler beim Laden der Artikel.');
    } finally {
      if (silent) {
        setIsRefreshing(false);
      } else {
        setIsLoading(false);
      }
    }
  }, []);

  // Reload only when a param the server filters on changes; everything else is filtered client-side.
  const serverQueryKey = useMemo(() => buildItemListQueryParams(currentFilters).toString(), [currentFilters]);
  useEffect(() => {
    if (!filtersReady) {
      return;
    }
    loadItems({ filters: latestFiltersRef.current });
  }, [serverQueryKey, filtersReady, loadItems]);

  useEffect(() => {
    const validIds = new Set(items.map((item) => item.ItemUUID));
    setSelectedIds((prev) => {
      const stillValid = Array.from(prev).filter((id) => validIds.has(id));
      if (stillValid.length === prev.size) {
        return prev;
      }
      return new Set(stillValid);
    });
  }, [items]);

  const normalizedSearch = searchTerm.trim().toLowerCase();
  const normalizedSubcategoryFilter = subcategoryFilter.trim().toLowerCase();
  const normalizedBoxFilter = boxFilter.trim().toLowerCase();
  // All statuses selected = no filtering (null); memoized so the filter recompute stays stable.
  const normalizedAgenticFilter = useMemo<AgenticRunStatus[] | null>(
    () => (agenticStatusFilter.length === AGENTIC_RUN_STATUSES.length ? null : agenticStatusFilter),
    [agenticStatusFilter]
  );

  const subcategoryOptions = useMemo<SubcategoryOption[]>(() => {
    try {
      return categories.flatMap((category) => (
        category.subcategories.map((subcategory) => ({
          value: subcategory.code.toString(),
          label: `${subcategory.code} · ${subcategory.label}`,
          categoryLabel: category.label
        }))
      ));
    } catch (error) {
      logError('Failed to build subcategory filter options', error, {
        itemCategoriesCount: Array.isArray(categories) ? categories.length : 0
      });
      return [];
    }
  }, [categories]);

  const subcategoryNames = useMemo(() => buildSubcategoryNameLookup(categories), [categories]);

  const subcategoryLookup = useMemo(() => {
    try {
      return new Map(subcategoryOptions.map((option) => [option.value, option]));
    } catch (error) {
      logError('Failed to build subcategory filter lookup', error, {
        optionCount: subcategoryOptions.length
      });
      return new Map<string, SubcategoryOption>();
    }
  }, [subcategoryOptions]);

  const subcategorySelectOptions = useMemo(() => {
    try {
      const trimmedValue = subcategoryInput.trim();
      const options = [...subcategoryOptions];
      if (trimmedValue && !subcategoryLookup.has(trimmedValue)) {
        options.unshift({
          value: trimmedValue,
          label: `Unbekannte Unterkategorie (${trimmedValue})`,
          categoryLabel: 'unknown'
        });
      }
      return options;
    } catch (error) {
      logError('Failed to build subcategory select options', error, {
        selectedValue: subcategoryFilter
      });
      return [];
    }
  }, [subcategoryInput, subcategoryLookup, subcategoryOptions]);

  const handleSubcategoryInputChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    setSubcategoryInput(event.target.value);
  }, []);

  const commitSubcategoryFilter = useCallback((nextValue: string) => {
    try {
      setSubcategoryFilter(nextValue);
      logger.info?.('Applied item list subcategory filter', {
        value: nextValue.trim(),
        length: nextValue.trim().length
      });
    } catch (error) {
      logError('Failed to apply item list subcategory filter', error, {
        value: nextValue
      });
    }
  }, []);

  const handleSubcategoryInputKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') {
      return;
    }
    event.preventDefault();
    commitSubcategoryFilter(event.currentTarget.value);
  }, [commitSubcategoryFilter]);

  const handleSubcategoryInputBlur = useCallback((event: React.FocusEvent<HTMLInputElement>) => {
    const typedValue = event.currentTarget.value.trim();
    if (!typedValue) {
      return;
    }
    try {
      if (!subcategoryLookup.has(typedValue)) {
        logger.info?.('Subcategory filter typed value not in options', {
          value: typedValue,
          optionCount: subcategoryOptions.length
        });
      }
    } catch (error) {
      logError('Failed to log subcategory filter input mismatch', error, {
        value: typedValue
      });
    }
  }, [subcategoryLookup, subcategoryOptions.length]);

  useEffect(() => {
    if (!filtersReady) {
      return undefined;
    }

    const activeFilters = getActiveFilterDescriptions(currentFilters, ITEM_LIST_DEFAULT_FILTERS);
    const hasOverrides = hasNonDefaultFilters(currentFilters, ITEM_LIST_DEFAULT_FILTERS);
    const detail: ItemListFilterChangeDetail = {
      activeFilters,
      hasOverrides,
      isDeepLinkFilterSession
    };
    window.dispatchEvent(new CustomEvent<ItemListFilterChangeDetail>(ITEM_LIST_FILTERS_CHANGED_EVENT, { detail }));

    if (persistTimeoutRef.current) {
      window.clearTimeout(persistTimeoutRef.current);
      persistTimeoutRef.current = null;
    }
    if (!hasOverrides) {
      clearItemListFilters();
      return undefined;
    }
    persistTimeoutRef.current = window.setTimeout(() => {
      persistItemListFilters(currentFilters);
    }, 250);

    return () => {
      if (persistTimeoutRef.current) {
        window.clearTimeout(persistTimeoutRef.current);
        persistTimeoutRef.current = null;
      }
    };
  }, [currentFilters, filtersReady, isDeepLinkFilterSession]);

  const filtered = useMemo(() => {
    const sorted = filterAndSortItems({
      items,
      placementFilter,
      normalizedSearch,
      normalizedSubcategoryFilter,
      normalizedBoxFilter,
      stockFilter,
      // Hidden filters must not keep filtering (e.g. a saved KI filter after AI was switched off).
      normalizedAgenticFilter: features.agentic ? normalizedAgenticFilter : null,
      shopPublicationFilter: features.shopware ? shopPublicationFilter : 'all',
      imageFilter,
      priceFilter,
      measurementFilter,
      sortKey,
      sortDirection,
      qualityThreshold,
      qualityFilter,
      subcategoryNames
    });
    if (marksFilter === 'all' || !features['item-marks']) return sorted;
    const wantMarked = marksFilter === 'marked';
    return sorted.filter((group) =>
      group.items.some((item) => Boolean(item.ItemUUID && allMarkedUUIDs.has(item.ItemUUID))) === wantMarked
    );
  }, [
    items,
    normalizedBoxFilter,
    normalizedAgenticFilter,
    normalizedSearch,
    normalizedSubcategoryFilter,
    placementFilter,
    imageFilter,
    priceFilter,
    measurementFilter,
    sortDirection,
    sortKey,
    stockFilter,
    shopPublicationFilter,
    qualityThreshold,
    qualityFilter,
    subcategoryNames,
    features.agentic,
    features.shopware,
    features['item-marks'],
    marksFilter,
    allMarkedUUIDs
  ]);

  const visibleIds = useMemo(() => {
    const ids = new Set<string>();
    filtered.forEach((group) => {
      group.items.forEach((item) => {
        if (item.ItemUUID) {
          ids.add(item.ItemUUID);
        }
      });
    });
    return Array.from(ids);
  }, [filtered]);
  const agenticStatusOptions = useMemo(
    () => AGENTIC_RUN_STATUSES.map((status) => ({ value: status, label: describeAgenticStatus(status) })),
    []
  );
  const agenticStatusSummaryLabel = useMemo(() => {
    if (agenticStatusFilter.length === 0) return 'Keine';
    if (agenticStatusFilter.length === AGENTIC_RUN_STATUSES.length) return 'Alle';
    if (agenticStatusFilter.length <= 2) {
      return agenticStatusFilter.map(describeAgenticStatus).join(', ');
    }
    return `${agenticStatusFilter.length} ausgewählt`;
  }, [agenticStatusFilter]);
  const allVisibleSelected = useMemo(() => (
    visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id))
  ), [selectedIds, visibleIds]);
  const someVisibleSelected = useMemo(() => (
    visibleIds.some((id) => selectedIds.has(id))
  ), [selectedIds, visibleIds]);

  const handleToggleItem = useCallback((itemIds: string[], nextValue: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      itemIds.forEach((itemId) => {
        if (!itemId) {
          return;
        }
        if (nextValue) {
          next.add(itemId);
        } else {
          next.delete(itemId);
        }
      });
      return next;
    });
  }, []);

  const handleToggleAll = useCallback((nextValue: boolean) => {
    setSelectedIds((prev) => {
      if (!nextValue) {
        if (!prev.size) {
          return prev;
        }
        const next = new Set(prev);
        visibleIds.forEach((id) => next.delete(id));
        return next;
      }
      const next = new Set(prev);
      visibleIds.forEach((id) => next.add(id));
      return next;
    });
  }, [visibleIds]);

  const handleClearSelection = useCallback(() => {
    setSelectedIds(new Set());
    clearSelection();
  }, [clearSelection]);

  // Neighbours for ItemDetail as ids=prev,current,next (it skips its own /api/items fetch then). ItemDetail
  // applies the sequence only when it contains the shown item, so — unlike the former prev/next params —
  // it never hands stale neighbours to an item opened via arrow keys or from elsewhere; refreshed here
  // for every selection, whatever made it.
  const writeNeighborIds = useCallback((id: string) => {
    const index = filtered.findIndex((g) => g.summary.representativeItemId === id);
    if (index < 0) return;
    const sequence = [
      index > 0 ? filtered[index - 1].summary.representativeItemId : null,
      id,
      filtered[index + 1]?.summary.representativeItemId ?? null
    ].filter(Boolean).join(',');
    if (searchParams.get('ids') === sequence && !searchParams.has('prev') && !searchParams.has('next')) return;
    setSearchParams((p) => {
      const n = new URLSearchParams(p);
      n.set('ids', sequence);
      n.delete('prev');
      n.delete('next');
      return n;
    }, { replace: true });
  }, [filtered, searchParams, setSearchParams]);

  useEffect(() => {
    if (entityType === 'item' && entityId) writeNeighborIds(entityId);
  }, [entityType, entityId, writeNeighborIds]);

  const handleItemSelect = useCallback((id: string) => {
    // Written together with the selection (same render) so ItemDetail's first effect already sees it.
    writeNeighborIds(id);
    setEntity('item', id);
  }, [setEntity, writeNeighborIds]);

  const selectedItems = useMemo(() => {
    const selectedLookup = new Set(selectedIds);
    return items.filter((item) => selectedLookup.has(item.ItemUUID));
  }, [items, selectedIds]);

  // Sync checkbox selection into PanelContext (multiSelection) and BulkSelectionContext.
  // Uses clearMultiSelection (not clearSelection) so that deselecting all checkboxes — including
  // as a side-effect of filter/sort changes — never empties the single-entity detail panel.
  useEffect(() => {
    const ids = Array.from(selectedIds);
    if (ids.length > 0) {
      setMultiSelection(ids);
      setBulkSelection?.({
        selectedItems,
        onClearSelection: handleClearSelection,
        onActionComplete: () => loadItems({ silent: true })
      });
    } else {
      clearMultiSelection();
      setBulkSelection?.(null);
    }
  }, [selectedIds, selectedItems, setMultiSelection, clearMultiSelection, setBulkSelection, handleClearSelection, loadItems]);

  // Clear only multi-selection when this page unmounts so stale bulk state doesn't persist across routes.
  useEffect(() => {
    return () => {
      clearMultiSelection();
      setBulkSelection?.(null);
    };
  }, [clearMultiSelection, setBulkSelection]);

  const handleAgenticStatusToggle = useCallback((status: AgenticRunStatus, checked: boolean) => {
    setAgenticStatusDraft((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(status);
      } else {
        next.delete(status);
      }
      // Preserve canonical status order regardless of toggle sequence.
      return AGENTIC_RUN_STATUSES.filter((candidate) => next.has(candidate));
    });
  }, []);
  const handleAgenticStatusSelectAll = useCallback(() => {
    setAgenticStatusDraft([...AGENTIC_RUN_STATUSES]);
  }, []);
  const handleAgenticStatusSelectNone = useCallback(() => {
    setAgenticStatusDraft([]);
  }, []);
  // Apply the draft selection only when the multiselect closes, not on every checkbox click.
  const handleAgenticStatusDetailsToggle = useCallback((event: React.SyntheticEvent<HTMLDetailsElement>) => {
    if (!event.currentTarget.open) {
      setAgenticStatusFilter(agenticStatusDraft);
    }
  }, [agenticStatusDraft]);

  const handleClearFiltersClick = useCallback(() => {
    window.dispatchEvent(new Event(ITEM_LIST_FILTERS_RESET_REQUESTED_EVENT));
  }, []);

  const hasActiveFilters = hasNonDefaultFilters(currentFilters, ITEM_LIST_DEFAULT_FILTERS);
  const defaults = ITEM_LIST_DEFAULT_FILTERS;
  const advancedFilterCount = [
    entityFilter !== defaults.entityFilter,
    placementFilter !== defaults.placementFilter,
    qualityFilter !== defaults.qualityFilter,
    imageFilter !== defaults.imageFilter,
    priceFilter !== defaults.priceFilter,
    measurementFilter !== defaults.measurementFilter,
    features.agentic && normalizedAgenticFilter !== null,
    features.shopware && shopPublicationFilter !== defaults.shopPublicationFilter,
    features['item-marks'] && marksFilter !== defaults.marksFilter
  ].filter(Boolean).length;

  // Open "Weitere Filter" when restored filters include one of them — once, so it never snaps shut while editing.
  useEffect(() => {
    if (filtersReady && advancedFilterCount > 0) setMoreFiltersOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtersReady]);

  const columnOptions = useMemo(
    () => ITEM_LIST_COLUMN_OPTIONS.filter((option) =>
      (!option.feature || features[option.feature]) && !(isViewer && option.staffOnly)),
    [features, isViewer]
  );
  // Header click: same column flips the direction; a new column starts with the newest/highest
  // first for dates and numbers, A→Z for text.
  const handleHeaderSort = useCallback((key: ItemListSortKey) => {
    if (key === sortKey) {
      setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      return;
    }
    const descFirst: ItemListSortKey[] = ['price', 'stock', 'quality', 'lastModified', 'entryDate', 'lastSynced', 'agenticLastRun'];
    setSortKey(key);
    setSortDirection(descFirst.includes(key) ? 'desc' : 'asc');
  }, [sortKey]);

  const handleColumnToggle = useCallback((key: ItemListColumnKey, visible: boolean) => {
    setVisibleColumns((prev) => {
      const next = new Set(prev);
      if (visible) next.add(key); else next.delete(key);
      saveItemListColumns(next);
      return next;
    });
  }, []);

  if (isLoading) {
    return (
      <LoadingPage message="Lade Artikelübersicht…">
        <p className="muted">Die vollständige Artikelliste wird vorbereitet.</p>
      </LoadingPage>
    );
  }

  return (
    // <div className="container item">
    <div className="list-container item">
      <div className="list-header">
        <h2>Alle Artikel</h2>
        {hasActiveFilters && (
          <button
            type="button"
            className="filter-reset-btn"
            onClick={handleClearFiltersClick}
            title="Aktive Filter zurücksetzen"
            aria-label="Aktive Filter zurücksetzen"
          >
            <GoFilter aria-hidden="true" />
            <span>Filter zurücksetzen</span>
          </button>
        )}
      </div>
      <div className="filter-bar filter-bar--stacked">
        <div className="filter-panel filter-grid">
          <div className="filter-grid__item">
            <label className="sort-control sort-control--box">
              <span>Suche</span>
              <div className="sort-control__input">
                <GoSearch aria-hidden="true" />
                <input
                  aria-label="Artikel suchen"
                  id="item-list-search"
                  onChange={handleSearchInputChange}
                  onKeyDown={handleSearchInputKeyDown}
                  placeholder="Name, Nummer, Hersteller, Seriennr., Spezifikation"
                  type="search"
                  value={searchInput}
                  autoFocus
                />
              </div>
            </label>
          </div>
          <div className="filter-grid__item">
            <label className="filter-control">
              <span>Unterkategorie</span>
              <input
                aria-label="Unterkategorie filtern"
                list="subcategory-filter-options"
                onBlur={handleSubcategoryInputBlur}
                onChange={handleSubcategoryInputChange}
                onKeyDown={handleSubcategoryInputKeyDown}
                placeholder="Name oder Nummer"
                type="search"
                value={subcategoryInput}
              />
              <datalist id="subcategory-filter-options">
                {subcategorySelectOptions.map((option) => (
                  <option
                    key={`${option.categoryLabel}-${option.value}`}
                    label={option.label}
                    value={option.value}
                  />
                ))}
              </datalist>
            </label>
          </div>
          {!isViewer && <div className="filter-grid__item">
            <label className="sort-control sort-control--box">
              <span>Behälter</span>
              <div className="sort-control__input">
                <GoContainer aria-hidden="true" />
                <input
                  aria-label="Behälter filtern"
                  onBlur={() => setBoxFilter(boxInput)}
                  onChange={(event) => setBoxInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      setBoxFilter(event.currentTarget.value);
                    }
                  }}
                  placeholder="Box-ID oder Standort"
                  type="search"
                  value={boxInput}
                />
              </div>
            </label>
          </div>}
          <div className="filter-grid__item">
            <label className="sort-control">
              <span>Sortieren nach</span>
              <select
                aria-label="Sortierkriterium wählen"
                onChange={(event) => setSortKey(event.target.value as ItemListSortKey)}
                value={sortKey}
              >
                <option value="artikelbeschreibung">Artikel</option>
                <option value="artikelnummer">Artikelnummer</option>
                {!isViewer && <option value="box">Behälter</option>}
                <option value="entryDate">Erfasst am</option>
                <option value="lastModified">Zuletzt geändert</option>
                {features['erp-sync'] && <option value="lastSynced">Zuletzt synchronisiert</option>}
                {features.agentic && <option value="agenticLastRun">KI-Datum</option>}
                {features.agentic && <option value="agenticStatus">Ki-Status</option>}
                <option value="quality">Qualität</option>
                {!isViewer && <option value="uuid">UUID</option>}
                <option value="stock">Bestand</option>
                <option value="price">Preis</option>
                <option value="subcategory">Unterkategorie</option>
              </select>
            </label>
          </div>
          <div className="filter-grid__item">
            <label className="sort-direction-control">
              <span>Reihenfolge</span>
              <select
                aria-label="Sortierreihenfolge"
                onChange={(event) => setSortDirection(event.target.value as 'asc' | 'desc')}
                value={sortDirection}
              >
                <option value="desc">Absteigend</option>
                <option value="asc">Aufsteigend</option>
              </select>
            </label>
          </div>
        </div>
        {/* Rarely used / staff-internal filters stay collapsed; the count keeps active ones from being forgotten.
            Customers get the ones about the article itself (quality, images, price), not the warehouse work ones. */}
        <details
          className="filter-panel filter-more"
          open={moreFiltersOpen}
          onToggle={(event) => setMoreFiltersOpen(event.currentTarget.open)}
        >
          <summary>Weitere Filter{advancedFilterCount > 0 ? ` (${advancedFilterCount} aktiv)` : ''}</summary>
          <div className="filter-grid">
            {!isViewer && <div className="filter-grid__item">
              <label className="filter-control">
                <span>Typ</span>
                <select
                  aria-label="Instanzen oder Referenzen anzeigen"
                  onChange={(event) => setEntityFilter(event.target.value as ItemListFilters['entityFilter'])}
                  value={entityFilter}
                >
                  <option value="all">Alle</option>
                  <option value="instances">Instanzen</option>
                  <option value="references">Referenzen</option>
                </select>
              </label>
            </div>}
            {!isViewer && <div className="filter-grid__item">
              <label className="filter-control">
                <span>Platzierung</span>
                <select
                  aria-label="Platzierung filtern"
                  onChange={(event) => setPlacementFilter(event.target.value as ItemListFilters['placementFilter'])}
                  value={placementFilter}
                >
                  <option value="all">Alle</option>
                  <option value="unplaced">unplatziert</option>
                  <option value="placed">platziert</option>
                </select>
              </label>
            </div>}
            <div className="filter-grid__item">
              <label className="filter-control">
                <span>Qualität</span>
                <select
                  aria-label="Qualitätsbewertung filtern"
                  value={qualityFilter}
                  onChange={(e) => setQualityFilter(e.target.value as ItemListFilters['qualityFilter'])}
                >
                  <option value="all">Alle</option>
                  <option value="rated">Mit Bewertung</option>
                  <option value="missing">Ohne Bewertung</option>
                </select>
              </label>
            </div>
            <div className="filter-grid__item">
              <label className="filter-control">
                <span>Bilder</span>
                <select
                  aria-label="Bilderstatus filtern"
                  onChange={(event) => setImageFilter(event.target.value as ItemListFilters['imageFilter'])}
                  value={imageFilter}
                >
                  <option value="all">Alle</option>
                  <option value="noImages">Ohne Bilder</option>
                  <option value="hasImages">Mit Bildern</option>
                </select>
              </label>
            </div>
            <div className="filter-grid__item">
              <label className="filter-control">
                <span>Preis</span>
                <select
                  aria-label="Preisstatus filtern"
                  onChange={(event) => setPriceFilter(event.target.value as ItemListFilters['priceFilter'])}
                  value={priceFilter}
                >
                  <option value="all">Alle</option>
                  <option value="noPrice">Ohne Preis</option>
                  {features.agentic && <option value="suggested">Vorschlag offen</option>}
                  <option value="hasPrice">Mit Preis</option>
                </select>
              </label>
            </div>
            {!isViewer && <div className="filter-grid__item">
              <label className="filter-control">
                <span>Maße</span>
                <select
                  aria-label="Maße und Gewicht filtern"
                  onChange={(event) => setMeasurementFilter(event.target.value as ItemListFilters['measurementFilter'])}
                  value={measurementFilter}
                >
                  <option value="all">Alle</option>
                  <option value="missing">Maße/Gewicht fehlen</option>
                  <option value="complete">Vollständig</option>
                </select>
              </label>
            </div>}
            {features.agentic && (
            <div className="filter-grid__item">
              <div className="filter-control">
                <span>Ki-Status</span>
                <details className="filter-multiselect" onToggle={handleAgenticStatusDetailsToggle}>
                  <summary aria-label="Ki-Status filtern">{agenticStatusSummaryLabel}</summary>
                  <div className="filter-multiselect__panel" role="group" aria-label="Ki-Status Auswahl">
                    <div className="filter-multiselect__actions">
                      <button type="button" onClick={handleAgenticStatusSelectAll}>Alle</button>
                      <button type="button" onClick={handleAgenticStatusSelectNone}>Keine</button>
                    </div>
                    {agenticStatusOptions.map((option) => (
                      <label key={option.value} className="filter-multiselect__option">
                        <input
                          type="checkbox"
                          checked={agenticStatusDraft.includes(option.value)}
                          onChange={(event) => handleAgenticStatusToggle(option.value, event.target.checked)}
                        />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </div>
                </details>
              </div>
            </div>
            )}
            {features.shopware && (
            <div className="filter-grid__item">
              <label className="filter-control">
                <span>Shopstatus</span>
                <select
                  aria-label="Shopstatus filtern"
                  onChange={(event) => setShopPublicationFilter(event.target.value as ItemListFilters['shopPublicationFilter'])}
                  value={shopPublicationFilter}
                >
                  <option value="all">Alle</option>
                  <option value="inShop">im Shop</option>
                  <option value="notPublished">nicht veröffentlicht</option>
                  <option value="noShopArticle">kein Shopartikel</option>
                  <option value="ordered">bestellt (bereitstellen)</option>
                </select>
              </label>
            </div>
            )}
            {features['item-marks'] && (
            <div className="filter-grid__item">
              <label className="filter-control">
                <span>Markierung</span>
                <select
                  aria-label="Markierung filtern"
                  onChange={(event) => setMarksFilter(event.target.value as ItemListFilters['marksFilter'])}
                  value={marksFilter}
                >
                  <option value="all">Alle</option>
                  <option value="marked">markiert</option>
                  <option value="unmarked">nicht markiert</option>
                </select>
              </label>
            </div>
            )}
          </div>
        </details>
      </div>
      {error ? (
        <div aria-live="assertive" className="alert alert-error" role="alert">
          {error}
        </div>
      ) : null}
      {isRefreshing ? (
        <p className="muted" data-testid="item-list-refresh-status">Aktualisiere Liste…</p>
      ) : null}
      {/* BulkItemActionBar moved to ActionPanel (right panel) when multi-selection is active */}
      <div className="item-list-toolbar">
        <details className="filter-multiselect column-picker">
          <summary aria-label="Spalten auswählen">Spalten</summary>
          <div className="filter-multiselect__panel" role="group" aria-label="Sichtbare Spalten">
            {columnOptions.map((option) => (
              <label key={option.key} className="filter-multiselect__option">
                <input
                  type="checkbox"
                  checked={visibleColumns.has(option.key)}
                  onChange={(event) => handleColumnToggle(option.key, event.target.checked)}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        </details>
        <span className="muted" data-testid="item-list-count">{filtered.length} Einträge</span>
      </div>
      <ItemList
        allVisibleSelected={allVisibleSelected}
        items={filtered}
        onSelect={handleItemSelect}
        onToggleAll={handleToggleAll}
        onToggleItem={handleToggleItem}
        selectedItemIds={selectedIds}
        someVisibleSelected={someVisibleSelected}
        searchTerm={searchTerm}
        sortKey={sortKey}
        sortDirection={sortDirection}
        onSort={handleHeaderSort}
        visibleColumns={visibleColumns}
      />
    </div>
  );
}
