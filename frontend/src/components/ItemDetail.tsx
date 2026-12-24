import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import PrintLabelButton from './PrintLabelButton';
import RelocateItemCard from './RelocateItemCard';
// TODO(agent): Validate instance navigation UX once instance detail reload behavior is reviewed.
// TODO(agent): Align default relocation hints with backend-provided data to avoid drift from canonical locations.
// TODO(agent): Confirm instance inventory ordering requirements once detail UI feedback arrives.
// TODO(agentic-run-delete): Validate the agentic deletion UX against backend guarantees once the reset API stabilizes.
// TODO(agentic-close): Confirm close action copy and upsert payload once backend wiring lands.
// TODO(agentic-close-decision): Revisit derived final-decision mapping if checklist semantics change.
// TODO(agentic-edit-lock): Confirm messaging for edit restrictions while agentic runs are active.
// TODO(agentic-status-labels): Keep queued label aligned with shared status labels.
import type {
  Item,
  EventLog,
  AgenticRun,
  ItemDetailResponse,
  ItemInstanceSummary,
  ItemDetailReviewAutomationSignal,
  ItemPermissions
} from '../../../models';
import type { AgenticSnapshotFields } from '../../../models';
import { REMOVAL_REASON_WRONG_ENTRY } from '../../../models/removal-reason';
import type { Co2ImpactLabel } from '../../../models/co2';
import { CO2_IMPACT_LABEL_DE } from '../../../models/co2';
import {
  AGENTIC_RUN_ACTIVE_STATUSES,
  AGENTIC_RUN_RESTARTABLE_STATUSES,
  AGENTIC_RUN_STATUS_NOT_STARTED,
  AGENTIC_RUN_STATUS_QUEUED,
  AGENTIC_RUN_STATUS_REVIEW,
  AGENTIC_RUN_STATUS_RUNNING,
  AGENTIC_RUN_STATUSES,
  ItemEinheit,
  normalizeAgenticRunStatus
} from '../../../models';
import { describeQuality } from '../../../models/quality';
import { formatQualityScoreRange } from '../../../models/quality-score';
import { formatDateTime } from '../lib/format';
import { ensureUser } from '../lib/user';
import { filterVisibleEvents } from '../utils/eventLogTopics';
import { useTaxonomy } from '../context/TaxonomyContext';
import {
  buildAgenticItemRefPath,
  buildAgenticRestartRequestPayload,
  describeAgenticFailureReason,
  extractAgenticFailureReason,
  performItemDetailAgenticCancel,
  persistAgenticRunClose,
  persistAgenticRunCancellation,
  persistAgenticRunDeletion,
  persistAgenticSearchLinkDeletion,
  triggerAgenticRun
} from '../lib/agentic';
import { parseLangtext } from '../lib/langtext';
import {
  buildItemListQueryParams,
  getDefaultItemListFilters,
  loadItemListFilters
} from '../lib/itemListFiltersStorage';
import { logger, logError } from '../utils/logger';
import { mapReviewAnswersToInput, buildAgenticReviewSubmissionPayload, type AgenticReviewInput } from '../lib/agenticReviewMapping';
import { buildSubcategoryNameLookup, filterAndSortItems } from './ItemListPage';

// TODO(agentic-start-flow): Consolidate agentic start and restart handling into a shared helper once UI confirms the UX.
// TODO(suchbegriff-override): Revisit Suchbegriff override logging once UI formalizes edit intent.
// TODO(media-controls): Validate media add/remove slot mapping once details UX feedback lands.
// TODO(touch-handlers): Validate touch navigation UX after removing root container touch bindings.
// TODO(agentic-restart-queue): Confirm restart responses include queued metadata for UI sync.

// TODO(agentic-failure-reason): Ensure agentic restart errors expose backend reasons in UI.
// TODO(agentic-review-checklist): Revisit checklist prompt UX if operators request multi-field modal editing.
// TODO(agentic-review-preview): Revalidate review modal preview compactness after operator feedback on readability.
// TODO(agentic-review-dialog): Reconfirm section/question emphasis styling in the review modal after reviewer validation.
// TODO(agentic-review-spec-fields): Revisit field normalization if Langtext parsing contracts change.
// TODO(shop-badge-detail): Revisit ShopBadge placement if detail rows move to grouped metadata cards.
// TODO(shop-badge-detail-header): Reconfirm compact header badge spacing if title layout changes.
// TODO(agentic-review-price): Add localized currency formatting/parsing if operators request stricter price validation.
// TODO(agentic-review-spec-input): Keep single spec modal copy aligned with reviewer workflow wording.
// TODO(agentic-review-wrong-information): Add dedicated wrong-information prompt before mapping once checklist UX requires it.
// TODO(agentic-review-positive-criteria): Keep review-positive gating aligned with checklist blocking criteria and explicit wrong-information signals only.
// TODO(markdown-langtext): Extract markdown rendering into a shared component when additional fields use Markdown content.
import type { AgenticRunTriggerPayload } from '../lib/agentic';
import { ShopStatusForm, type ShopStatusValues } from './BulkItemActionBar';
import { usePanelContext } from '../context/PanelContext';
import ItemMediaGallery, { normalizeGalleryAssets, type GalleryAsset } from './ItemMediaGallery';
import { dialogService, useDialog } from './dialog';
import LoadingPage from './LoadingPage';
import QualityBadge from './QualityBadge';
import ShopBadge from './ShopBadge';
import ZubehoerBadge, { type ZubehoerMode } from './ZubehoerBadge';
import { buildAgenticReviewMetricRows } from './AgenticReviewMetricsRows';
import DetailTabBar from './DetailTabBar';
import PurchaseRequestButton from './PurchaseRequestButton';
import ItemReferenceTab from './item-tabs/ItemReferenceTab';
import ItemKiTab from './item-tabs/ItemKiTab';
import { type AgenticReviewWizardData, type AgenticReviewWizardResult, type ReviewWizardSpecField } from './AgenticReviewWizard';
import { PriceSuggestionPanel } from './PriceSuggestionPanel';
import { describePriceTrace, parsePriceTrace } from '../../../models/price-suggestion';
import type { Finding } from '../../../models/agentic-findings';
import ItemInstanceTab from './item-tabs/ItemInstanceTab';
import type { RemovalChoice } from './item-tabs/RemovalReasonForm';
import ItemImagesTab from './item-tabs/ItemImagesTab';
import ItemAttachmentsTab from './item-tabs/ItemAttachmentsTab';
import ItemAccessoriesTab from './item-tabs/ItemAccessoriesTab';
import ItemEventsTab from './item-tabs/ItemEventsTab';
import ItemMarkierungTab from './item-tabs/ItemMarkierungTab';
import { useUserMarks } from '../context/UserMarksContext';
import { type AgenticSpecFieldReviewResult } from './AgenticSpecFieldReviewModal';
import {
  agenticStatusDisplay,
  isAgenticRunInProgress,
  type AgenticBadgeVariant,
  type AgenticStatusDisplay,
  type AgenticStatusCardProps
} from './AgenticStatusCard';
import { AgenticSearchSources, parseAgenticSearchSources } from './AgenticSearchSources';
import {
  type NormalizedDetailValue,
  DETAIL_PLACEHOLDER_TEXT,
  buildPlaceholder,
  normalizeDetailValue,
  humanizeCategoryLabel,
  renderLangtextInlineSegments,
  buildLangtextMarkdown,
  resolveDetailEinheit,
  resolveQuantityEinheit,
} from '../lib/itemDetailFormatting';
import { useFeatures } from '../context/FeaturesContext';
import { useIdentity } from '../context/IdentityContext';
import { readAdminToken, requestShopSync } from '../lib/shopSync';
import { openOrgInfo } from '../lib/orgInfo';
import { ITEM_TAB_FEATURES, resolveTab } from '../lib/tabFeatures';
import { fetchSpecContract } from '../lib/contractsApi';

interface Props {
  itemId: string;
}


const ITEM_LIST_DEFAULT_FILTERS = getDefaultItemListFilters();

// The API computes the unit's price (models/pricing.ts); the UI only says where it comes from.
function formatInstancePrice(item: Item): string | null {
  const price = item.InstancePrice;
  if (typeof price !== 'number' || !Number.isFinite(price)) return null;
  const amount = `CHF ${price.toFixed(2)}`;
  return item.InstancePriceSource === 'override' ? `${amount} (fixer Preis)` : `${amount} (nach Zustand)`;
}



// TODO(agentic-search-term): Verify Suchbegriff hydration ordering once persisted edits are enabled.
function resolveAgenticSearchTerm(item: Item | null): string {
  try {
    const candidate = item?.Suchbegriff;
    if (typeof candidate === 'string') {
      return candidate.trim();
    }
  } catch (error) {
    logError('ItemDetail: Failed to resolve agentic search term', error, {
      artikelNummer: item?.Artikel_Nummer ?? null
    });
  }

  return '';
}

export default function ItemDetail({ itemId }: Props) {
  const [item, setItem] = useState<Item | null>(null);
  const [events, setEvents] = useState<EventLog[]>([]);
  const [agentic, setAgentic] = useState<AgenticRun | null>(null);
  const [agenticError, setAgenticError] = useState<string | null>(null);
  const [agenticActionPending, setAgenticActionPending] = useState(false);
  const [agenticReviewIntent, setAgenticReviewIntent] = useState<'review' | null>(null);
  const [reviewWizardModalState, setReviewWizardModalState] = useState<{
    data: AgenticReviewWizardData;
    resolve: (result: AgenticReviewWizardResult | null) => void;
  } | null>(null);
  const [agenticReviewAutomation, setAgenticReviewAutomation] = useState<ItemDetailReviewAutomationSignal | null>(null);
  const [agenticCardWarning, setAgenticCardWarning] = useState<string | null>(null);
  // TODO(agentic-search-term): Align editable agentic search term handling with backend suggestions once available.
  const [agenticSearchTerm, setAgenticSearchTerm] = useState<string>('');
  const [agenticSearchError, setAgenticSearchError] = useState<string | null>(null);
  // URL of the stored search result currently being removed (curation) — disables just that row's control.
  const [deletingSearchLinkUrl, setDeletingSearchLinkUrl] = useState<string | null>(null);
  const [mediaAssets, setMediaAssets] = useState<string[]>([]);
  const [isMediaSaving, setIsMediaSaving] = useState(false);
  const [instances, setInstances] = useState<ItemInstanceSummary[]>([]);
  const [connectedAccessories, setConnectedAccessories] = useState<any[]>([]);
  const [connectedToDevices, setConnectedToDevices] = useState<any[]>([]);
  const [compatibleAccessoryRefs, setCompatibleAccessoryRefs] = useState<any[]>([]);
  const [compatibleParentRefs, setCompatibleParentRefs] = useState<any[]>([]);
  const [attachments, setAttachments] = useState<any[]>([]);
  const [co2Impact, setCo2Impact] = useState<{ label: Co2ImpactLabel; score?: number } | null>(null);
  const features = useFeatures();
  const identity = useIdentity();
  const statisticsEnabled = features.statistics;
  // Missing (older backend) = everything allowed, as before tenancy.
  const [permissions, setPermissions] = useState<ItemPermissions>({ canEditItem: true, canEditReference: true, canDeleteReference: false });
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [neighborIds, setNeighborIds] = useState<{ previousId: string | null; nextId: string | null }>({
    previousId: null,
    nextId: null
  });
  const [neighborsLoading, setNeighborsLoading] = useState(false);
  const [neighborSource, setNeighborSource] = useState<'query' | 'fetch' | 'storage' | null>(null);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const dialog = useDialog();
  const [showRelocate, setShowRelocate] = useState(false);
  const [showEditInstance, setShowEditInstance] = useState(false);
  const [showQualityReview, setShowQualityReview] = useState(false);
  const mediaFileInputRef = useRef<HTMLInputElement | null>(null);
  const relocateCardRef = useRef<HTMLDivElement | null>(null);
  const agenticOverrideLogRef = useRef<{ itemId: string | null; active: boolean }>({
    itemId: null,
    active: false
  });
  const { setEntity, activeTab, setMobileShowDetail, setPanelDetailLabel } = usePanelContext();
  const { isMarked } = useUserMarks();

  // Only set the entity — don't switch the main view. The detail panel shows the box
  // without displacing whatever list is currently in the left column.
  const handleBoxNavigation = useCallback((boxId: string) => {
    setEntity('box', boxId);
  }, [setEntity]);

  const { lookups: categoryLookups, categories } = useTaxonomy();

  const qualitySummary = useMemo(() => describeQuality(item?.Quality ?? null), [item?.Quality]);

  const { unter: unterCategoryLookup } = categoryLookups;

  const neighborContext = useMemo(() => {
    // TODO(filter-aware-navigation): Validate filter-aware neighbor resolution against list pagination once it lands.
    // TODO(navigation-context): Move adjacent navigation derivation into a shared list-aware provider once pagination is available.
    const normalized = {
      previousId: null as string | null,
      nextId: null as string | null,
      source: null as 'query' | null
    };

    const sequenceParam = searchParams.get('ids');
    if (sequenceParam) {
      const sequence = sequenceParam
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      const currentIndex = sequence.indexOf(itemId);
      if (currentIndex >= 0) {
        normalized.previousId = sequence[currentIndex - 1] ?? null;
        normalized.nextId = sequence[currentIndex + 1] ?? null;
        normalized.source = 'query';
        return normalized;
      }
    }

    const previousParam = searchParams.get('prev');
    const nextParam = searchParams.get('next');
    if ((previousParam && previousParam.trim()) || (nextParam && nextParam.trim())) {
      normalized.previousId = previousParam?.trim() || null;
      normalized.nextId = nextParam?.trim() || null;
      normalized.source = 'query';
    }

    return normalized;
  }, [itemId, searchParams]);

  useEffect(() => {
    let cancelled = false;

    setNeighborSource(neighborContext.source);
    setNeighborIds({ previousId: neighborContext.previousId, nextId: neighborContext.nextId });

    // Skip fetch when neighbors come from the live filtered list — null prev/next at boundaries is final.
    const shouldFetchNeighbors = neighborContext.source !== 'query';

    if (!shouldFetchNeighbors) {
      return undefined;
    }

    const fetchNeighbors = async () => {
      setNeighborsLoading(true);
      const storedFilters = neighborContext.source !== 'query'
        ? loadItemListFilters(ITEM_LIST_DEFAULT_FILTERS, logger)
        : null;
      const effectiveFilters = storedFilters ?? ITEM_LIST_DEFAULT_FILTERS;
      const resolvedSource = storedFilters ? 'storage' : 'fetch';

      try {
        logger.info?.('ItemDetail: Fetching adjacent items', {
          itemId,
          source: neighborContext.source ?? resolvedSource
        });
      } catch (logError) {
        console.error('ItemDetail: Failed to log adjacent fetch start', logError);
      }

      try {
        const query = buildItemListQueryParams(effectiveFilters);
        const response = await fetch(`/api/items?${query.toString()}`);
        if (!response.ok) {
          if (!cancelled) {
            console.error('ItemDetail: Failed to fetch filtered items', response.status);
          }
          try {
            const problem = await response.json();
            if (!cancelled) {
              console.error('ItemDetail: Filtered items fetch returned error payload', problem);
            }
          } catch (jsonErr) {
            if (!cancelled) {
              console.error('ItemDetail: Failed to parse filtered items error response', jsonErr);
            }
          }
          return;
        }

        const data = await response.json();
        if (cancelled) {
          return;
        }

        const items: Item[] = Array.isArray(data.items) ? data.items : [];
        const filtered = filterAndSortItems({
          items,
          placementFilter: effectiveFilters.placementFilter,
          normalizedSearch: effectiveFilters.searchTerm.trim().toLowerCase(),
          normalizedSubcategoryFilter: effectiveFilters.subcategoryFilter.trim().toLowerCase(),
          normalizedBoxFilter: effectiveFilters.boxFilter.trim().toLowerCase(),
          stockFilter: 'any',
          normalizedAgenticFilter: effectiveFilters.agenticStatusFilter.length === AGENTIC_RUN_STATUSES.length
            ? null
            : effectiveFilters.agenticStatusFilter,
          // TODO(shop-publication-neighbors): Revisit adjacent navigation semantics if detail page gets independent shop-status controls.
          shopPublicationFilter: effectiveFilters.shopPublicationFilter,
          imageFilter: effectiveFilters.imageFilter,
          priceFilter: effectiveFilters.priceFilter,
          measurementFilter: effectiveFilters.measurementFilter,
          sortKey: effectiveFilters.sortKey,
          sortDirection: effectiveFilters.sortDirection,
          qualityThreshold: effectiveFilters.qualityThreshold,
          qualityFilter: 'all',
          // Same name matching as the list, so prev/next follows what the list shows.
          subcategoryNames: buildSubcategoryNameLookup(categories)
        });

        const currentIndex = filtered.findIndex((entry) => entry.summary.representativeItemId === itemId);
        if (currentIndex === -1) {
          logger.warn?.('ItemDetail: Current item missing from filtered list', {
            itemId,
            total: filtered.length,
            source: resolvedSource
          });
        }

        const fetchedPrevious = currentIndex > 0 ? filtered[currentIndex - 1]?.summary.representativeItemId ?? null : null;
        const fetchedNext = currentIndex >= 0 ? filtered[currentIndex + 1]?.summary.representativeItemId ?? null : null;

        setNeighborIds({
          previousId: neighborContext.previousId ?? fetchedPrevious,
          nextId: neighborContext.nextId ?? fetchedNext
        });
        setNeighborSource(neighborContext.source ?? resolvedSource);
      } catch (error) {
        if (!cancelled) {
          logError('ItemDetail: Failed to load filtered adjacent items', error, { itemId });
        }
      } finally {
        if (!cancelled) {
          setNeighborsLoading(false);
        }
      }
    };

    void fetchNeighbors();

    return () => {
      cancelled = true;
    };
  }, [itemId, neighborContext]);

  useEffect(() => {
    try {
      setAgenticSearchTerm('');
      setAgenticSearchError(null);
      agenticOverrideLogRef.current = { itemId, active: false };
      logger.info?.('ItemDetail: Reset agentic search term for item change', { itemId });
    } catch (error) {
      logError('ItemDetail: Failed to reset agentic search term on item change', error, { itemId });
    }
  }, [itemId]);

  useEffect(() => {
    if (!item) {
      return;
    }
    try {
      const resolved = resolveAgenticSearchTerm(item);
      setAgenticSearchTerm(resolved);
      logger.info?.('ItemDetail: Hydrated agentic search term from persisted Suchbegriff', {
        itemId,
        hasValue: Boolean(resolved)
      });
    } catch (error) {
      logError('ItemDetail: Failed to hydrate agentic search term from persisted Suchbegriff', error, { itemId });
    }
  }, [item, itemId]);

  // TODO(spezifikationen-ui): Confirm Spezifikationen label copy once UI text review completes.
  const langtextRows = useMemo<[string, React.ReactNode][]>(() => {
    if (!item) {
      return [];
    }

    const parsed = parseLangtext(item.Langtext ?? '');
    if (parsed.kind === 'json') {
      if (parsed.entries.length === 0) {
        return [];
      }

      return parsed.entries.map<[string, React.ReactNode]>((entry) => {
        const trimmedValue = entry.value.trim();
        if (!trimmedValue) {
          return [entry.key, null];
        }

        try {
          const rendered = buildLangtextMarkdown(entry.value);
          if (rendered) {
            return [entry.key, rendered];
          }
          return [entry.key, entry.value];
        } catch (error) {
          console.error('ItemDetail: Failed to render Langtext JSON markdown', {
            error,
            key: entry.key
          });
          return [entry.key, entry.value];
        }
      });
    }

    const legacyText = parsed.text;
    if (!legacyText || !legacyText.trim()) {
      return [];
    }

    try {
      const rendered = buildLangtextMarkdown(legacyText);
      if (!rendered) {
        return [];
      }
      return [['Spezifikationen', rendered]];
    } catch (error) {
      console.error('ItemDetail: Failed to render Langtext markdown', {
        error,
        value: legacyText
      });
      return [['Spezifikationen', legacyText]];
    }
  }, [item?.Langtext]);

  const instanceSpecRows = useMemo<[string, React.ReactNode][]>(() => {
    if (!item?.InstanceSpecs) return [];
    const parsed = parseLangtext(item.InstanceSpecs);
    if (parsed.kind === 'json') {
      return parsed.entries
        .filter((e) => e.value.trim())
        .map<[string, React.ReactNode]>((entry) => {
          try {
            const rendered = buildLangtextMarkdown(entry.value);
            return [entry.key, rendered || entry.value];
          } catch {
            return [entry.key, entry.value];
          }
        });
    }
    return [];
  }, [item?.InstanceSpecs]);

  // Field options for the "KI Überarbeitung" (targeted rework) modal: the two description texts plus
  // every Langtext spec key. The operator ticks which ones to rework.
  const reworkFieldOptions = useMemo<{ value: string; label: string }[]>(() => {
    const options: { value: string; label: string }[] = [
      { value: 'Artikelbeschreibung', label: 'Artikelbeschreibung' },
      { value: 'Kurzbeschreibung', label: 'Kurzbeschreibung' }
    ];
    const parsed = parseLangtext(item?.Langtext ?? '');
    if (parsed.kind === 'json') {
      for (const entry of parsed.entries) {
        if (entry.key && entry.key.trim()) {
          options.push({ value: entry.key, label: entry.key });
        }
      }
    }
    return options;
  }, [item?.Langtext]);

  const handleNeighborNavigation = useCallback(
    (direction: 'previous' | 'next') => {
      const targetId = direction === 'previous' ? neighborIds.previousId : neighborIds.nextId;
      if (!targetId) {
        console.warn('ItemDetail: Neighbor navigation attempted without target', { direction, itemId });
        return;
      }

      try {
        console.info('ItemDetail: Navigating to neighbor item', {
          direction,
          targetId,
          itemId,
          source: neighborSource
        });
      } catch (logError) {
        console.error('ItemDetail: Failed to log neighbor navigation', logError);
      }

      // In shell mode (activeTab set), stay in the shell; in full-page mode navigate normally.
      if (activeTab !== null) {
        setEntity('item', targetId);
      } else {
        const search = window.location.search || '';
        navigate(`/items/${encodeURIComponent(targetId)}${search}`);
      }
    },
    [activeTab, itemId, navigate, neighborIds.nextId, neighborIds.previousId, neighborSource, setEntity]
  );

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName?.toLowerCase();

      if (tagName === 'input' || tagName === 'textarea' || target?.isContentEditable) {
        return;
      }

      if (event.key === 'ArrowUp' && neighborIds.previousId) {
        event.preventDefault();
        handleNeighborNavigation('previous');
      } else if (event.key === 'ArrowDown' && neighborIds.nextId) {
        event.preventDefault();
        handleNeighborNavigation('next');
      }
    };

    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [handleNeighborNavigation, neighborIds.nextId, neighborIds.previousId]);

  const resolveUnterkategorieLabel = useCallback(
    (code?: number | null): React.ReactNode => {
      if (typeof code !== 'number' || Number.isNaN(code)) {
        return null;
      }

      const subCategory = unterCategoryLookup.get(code);
      if (!subCategory) {
        console.warn('Missing Unterkategorie mapping for item detail view', { code });
        return `Unbekannte Unterkategorie (${code})`;
      }

      const label = humanizeCategoryLabel(subCategory.label);
      const parentLabel = humanizeCategoryLabel(subCategory.parentLabel);

      return (
        <span className="details-category" aria-label={`${parentLabel} > ${label} (${subCategory.code})`}>
          <span className="details-category__name">
            {parentLabel ? `${parentLabel} – ${label}` : label}
          </span>
          <span className="details-category__code">({subCategory.code})</span>
        </span>
      );
    },
    [unterCategoryLookup]
  );

  // TODO: Revisit optional category rendering once backend schema clarifies optional Haupt-/Unterkategorien fields.
  const detailRows = useMemo<[string, React.ReactNode][]>(() => {
    if (!item) {
      return [];
    }

    const createdDisplay = item.Datum_erfasst ? formatDateTime(item.Datum_erfasst) : null;
    let updatedDisplay: React.ReactNode = null;
    if (item.UpdatedAt) {
      let showUpdated = true;
      if (item.Datum_erfasst) {
        try {
          const createdTime = Date.parse(String(item.Datum_erfasst));
          const updatedTime = Date.parse(String(item.UpdatedAt));
          if (!Number.isNaN(createdTime) && !Number.isNaN(updatedTime)) {
            showUpdated = updatedTime !== createdTime;
          } else if (item.Datum_erfasst === item.UpdatedAt) {
            showUpdated = false;
          }
        } catch (error) {
          console.warn('ItemDetail: Failed to compare timestamps', {
            created: item.Datum_erfasst,
            updated: item.UpdatedAt,
            error
          });
        }
      }
      if (showUpdated) {
        updatedDisplay = formatDateTime(item.UpdatedAt);
      }
    }

    const scoreRange = item.QualityScoreMin != null && item.QualityScoreMax != null
      ? { min: Number(item.QualityScoreMin), max: Number(item.QualityScoreMax) }
      : null;
    const qualityBadge = (
      <span style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
        <QualityBadge compact value={qualitySummary.value} labelPrefix="Qualität" />
        {scoreRange && (
          <span
            className="muted"
            title="Anteil der ursprünglichen Qualität: sicher erreicht – bestenfalls (ungeprüfte Teile sind Unsicherheit)"
          >
            {formatQualityScoreRange(scoreRange)}
          </span>
        )}
        {scoreRange && qualitySummary.value == null && (
          <span className="muted">zu wenig bewertet für eine Note</span>
        )}
        {item.QualityManual && (
          <span className="muted" title="Note von Hand gesetzt – die nächste Bewertung berechnet sie neu">manuell</span>
        )}
      </span>
    );
    const rows: [string, React.ReactNode][] = [
      // ['Erstellt von', creator],
      ['ItemUUID', item.ItemUUID ?? null],
      ['Artikelbeschreibung', item.Artikelbeschreibung ?? null],
      ['Artikelnummer', item.Artikel_Nummer ?? null],
      [
        'Behälter',
        item.LocationRedacted ? (
          // Another org's item: its box is hidden, the owner org is shown instead (tenancy 3b).
          <button
            type="button"
            className="link-btn"
            onClick={() => { void openOrgInfo(item.TenantId, item.Location); }}
          >
            {item.Location ?? 'Andere Organisation'}
          </button>
        ) : item.BoxID ? (
          <button
            type="button"
            className="link-btn"
            onClick={() => { handleBoxNavigation(String(item.BoxID)); }}
          >
            {item.BoxID}
          </button>
        ) : null
      ],
      ['Seriennummer', item.SerialNumber ?? null],
      ['MAC-Adresse', item.MacAddress ?? null],
      ['Kurzbeschreibung', item.Kurzbeschreibung ?? null],
      ['Kategorie', resolveUnterkategorieLabel(item.Unterkategorien_A)],
      ['Qualität', qualityBadge]
    ];
    if (features.agentic) {
      rows.push(['Ki Status', agenticStatusDisplay(agentic).label]);
    }

    const quantityEinheit = resolveQuantityEinheit(item.Einheit, item.ItemUUID);
    if (quantityEinheit === ItemEinheit.Menge) {
      rows.push(['Menge', item.Auf_Lager ?? null]);
    }

    const unterkategorieB = resolveUnterkategorieLabel(item.Unterkategorien_B);
    if (unterkategorieB !== null) {
      rows.push(['Unterkategorie B', unterkategorieB]);
    }


    if (langtextRows.length > 0) {
      rows.push(...langtextRows);
    }

    rows.push(
      ['Hersteller', item.Hersteller ?? null],
      ['EAN', item.EAN ?? null],
      ['Länge (mm)', item.Länge_mm ?? null],
      ['Breite (mm)', item.Breite_mm ?? null],
      ['Höhe (mm)', item.Höhe_mm ?? null],
      ['Gewicht (kg)', item.Gewicht_kg ?? null],
      ['Einheit', resolveDetailEinheit(item.Einheit)]
    );

    rows.push(
      ['Erfasst am', item.Datum_erfasst ? formatDateTime(item.Datum_erfasst) : null],
      ['Aktualisiert am', item.UpdatedAt ? formatDateTime(item.UpdatedAt) : null],
      ['Basispreis (neuwertig)', item.Verkaufspreis ?? null],
      ['Preis', formatInstancePrice(item)]
    );
    // Mietware only exists as a shop tag (item-lifecycle #1075), so it goes with the shop.
    if (features.shopware) rows.push(['Mietware', item.Mietware ? 'Ja' : null]);

    if (statisticsEnabled && co2Impact && co2Impact.label !== 'irrelevant') {
      const co2Label = CO2_IMPACT_LABEL_DE[co2Impact.label];
      const co2Display = typeof co2Impact.score === 'number'
        ? `${co2Label} (~${Math.round(co2Impact.score)} kg CO₂)`
        : co2Label;
      rows.push(['CO₂ Potenzial', co2Display]);
    }

    return rows;
  }, [agentic, co2Impact, events, features.agentic, features.shopware, item, langtextRows, qualitySummary.value, resolveUnterkategorieLabel, statisticsEnabled]);

  const { referenceDetailRows, instanceDetailRows } = useMemo(() => {
    const referenceRows: [string, React.ReactNode][] = [];
    const instanceRows: [string, React.ReactNode][] = [];
    try {
      // TODO(agent): Re-validate instance/reference row keys if additional fields move between cards.
      const instanceKeys = new Set([
        'ItemUUID',
        'Seriennummer',
        'MAC-Adresse',
        'EAN',
        'Behälter',
        'Qualität',
        'Ki Status',
        'Menge',
        'Erfasst am',
        'Aktualisiert am',
        'Preis',
        'CO₂ Einsparung'
      ]);
      for (const row of detailRows) {
        if (instanceKeys.has(row[0])) {
          instanceRows.push(row);
        } else {
          referenceRows.push(row);
        }
      }
    } catch (error) {
      logError('ItemDetail: Failed to partition detail rows', error, {
        rowCount: detailRows.length
      });
      return {
        referenceDetailRows: detailRows,
        instanceDetailRows: []
      };
    }
    return { referenceDetailRows: referenceRows, instanceDetailRows: instanceRows };
  }, [detailRows]);

  // TODO(agent): Validate Behälter column rendering in the Vorrat table once UI review confirms linking rules.
  // TODO(agent): Confirm instance stock filtering stays aligned with instance payload contract updates.
  // TODO(agent): Reconfirm safe stock fallback behavior once instance payloads stabilize for Stück items.
  const { filteredInstances, skippedInstanceCount } = useMemo(() => {
    try {
      let skippedCount = 0;
      const visibleInstances = instances.filter((instance) => {
        const stock = typeof instance.Auf_Lager === 'number' ? instance.Auf_Lager : 1;
        if (stock > 0) {
          return true;
        }
        skippedCount += 1;
        return false;
      });
      return { filteredInstances: visibleInstances, skippedInstanceCount: skippedCount };
    } catch (error) {
      logError('ItemDetail: Failed to filter instance rows for Vorrat table', error, {
        itemId,
        instanceCount: instances.length
      });
      return { filteredInstances: instances, skippedInstanceCount: 0 };
    }
  }, [instances, itemId]);

  const instanceFilterLogRef = useRef<{
    itemId: string;
    filtered: number;
    skipped: number;
    total: number;
  } | null>(null);

  useEffect(() => {
    try {
      const totalInstances = instances.length;
      const filteredCount = filteredInstances.length;
      const skippedCount = skippedInstanceCount;
      const lastLog = instanceFilterLogRef.current;
      if (
        lastLog
        && lastLog.itemId === itemId
        && lastLog.filtered === filteredCount
        && lastLog.skipped === skippedCount
        && lastLog.total === totalInstances
      ) {
        return;
      }
      logger.info?.('ItemDetail: Filtered instance rows for Vorrat table', {
        itemId,
        totalInstances,
        filteredInstances: filteredCount,
        skippedInstances: skippedCount
      });
      instanceFilterLogRef.current = {
        itemId,
        filtered: filteredCount,
        skipped: skippedCount,
        total: totalInstances
      };
    } catch (error) {
      logError('ItemDetail: Failed to log Vorrat filtering stats', error, {
        itemId
      });
    }
  }, [filteredInstances.length, instances.length, itemId, skippedInstanceCount]);

  const instanceRows = useMemo(() => {
    try {
      return filteredInstances.map((instance) => {
        const qualityValue = typeof instance.Quality === 'number' ? instance.Quality : null;
        const rawBoxId = typeof instance.BoxID === 'string' ? instance.BoxID.trim() : '';
        if (!rawBoxId) {
          logger.warn?.('ItemDetail: Missing BoxID for instance row', {
            itemId,
            itemUUID: instance.ItemUUID
          });
        }
        return {
          id: instance.ItemUUID,
          qualityValue,
          boxId: instance.LocationRedacted ? (
            <button
              type="button"
              className="link-btn"
              onClick={(e) => { e.stopPropagation(); void openOrgInfo(instance.TenantId, instance.Location); }}
            >
              {instance.Location ?? 'Andere Organisation'}
            </button>
          ) : rawBoxId ? (
            <button
              type="button"
              className="link-btn"
              onClick={() => { handleBoxNavigation(rawBoxId); }}
            >
              {rawBoxId}
            </button>
          ) : null,
          location: instance.Location ?? null,
          updatedAt: instance.UpdatedAt ? formatDateTime(instance.UpdatedAt) : null,
          createdAt: instance.Datum_erfasst ? formatDateTime(instance.Datum_erfasst) : null
        };
      });
    } catch (error) {
      logError('ItemDetail: Failed to map instance rows for Vorrat table', error, {
        itemId,
        instanceCount: filteredInstances.length
      });
      return [];
    }
  }, [filteredInstances, itemId]);

  const latestAgenticReviewNote = useMemo(() => {
    let latestNote: string | null = null;
    let latestTimestamp = -Infinity;

    for (const ev of events) {
      if (ev.Event !== 'AgenticReviewApproved' && ev.Event !== 'AgenticReviewRejected') {
        continue;
      }
      let parsed: Record<string, unknown> | null = null;
      if (typeof ev.Meta === 'object' && ev.Meta !== null) {
        parsed = ev.Meta as Record<string, unknown>;
      } else if (typeof ev.Meta === 'string' && ev.Meta.trim()) {
        try {
          parsed = JSON.parse(ev.Meta);
        } catch (parseError) {
          console.error('Failed to parse agentic review meta for note display', parseError);
          continue;
        }
      }
      if (!parsed) continue;

      const candidate = typeof parsed.notes === 'string' ? parsed.notes.trim() : '';
      if (!candidate) {
        continue;
      }

      const createdAt = Date.parse(ev.CreatedAt);
      const timestamp = Number.isNaN(createdAt) ? Date.now() : createdAt;
      if (timestamp >= latestTimestamp) {
        latestTimestamp = timestamp;
        latestNote = candidate;
      }
    }

    return latestNote;
  }, [events]);

  const handleAgenticSearchTermChange = useCallback((value: string) => {
    try {
      const persistedSearch = resolveAgenticSearchTerm(item);
      const normalizedValue = value.trim();
      const isOverrideActive =
        Boolean(persistedSearch) && Boolean(normalizedValue) && normalizedValue !== persistedSearch;
      const overrideState = agenticOverrideLogRef.current;
      if (overrideState.itemId !== itemId) {
        overrideState.itemId = itemId;
        overrideState.active = false;
      }
      if (isOverrideActive && !overrideState.active) {
        overrideState.active = true;
        logger.info?.('ItemDetail: Using temporary Suchbegriff override for agentic run', {
          itemId,
          persistedSuchbegriff: persistedSearch,
          overrideSuchbegriff: normalizedValue
        });
      } else if (!isOverrideActive && overrideState.active) {
        overrideState.active = false;
        logger.info?.('ItemDetail: Cleared temporary Suchbegriff override for agentic run', { itemId });
      }
      setAgenticSearchTerm(value);
      if (value.trim()) {
        setAgenticSearchError(null);
      }
    } catch (error) {
      console.error('ItemDetail: Failed to update agentic search term input', error);
      setAgenticError('Suchbegriff konnte nicht aktualisiert werden.');
    }
  }, [item, itemId]);

  const getNormalizedAgenticSearchTerm = useCallback((): string => {
    try {
      const normalized = (agenticSearchTerm ?? '').trim();
      if (!normalized) {
        setAgenticSearchError('Suchbegriff darf nicht leer sein.');
        console.warn('Agentic search term validation failed: empty input');
        return '';
      }
      setAgenticSearchError(null);
      return normalized;
    } catch (error) {
      console.error('Failed to normalize agentic search term input', error);
      setAgenticError('Suchbegriff konnte nicht verarbeitet werden.');
      return '';
    }
  }, [agenticSearchTerm]);

  // The item's current AI-written fields, for the run-history diff (snapshot vs current). Langtext is
  // parsed to the same object shape the snapshots store so the key-by-key diff lines up.
  const snapshotCurrentFields: AgenticSnapshotFields = React.useMemo(() => ({
    Artikelbeschreibung: item?.Artikelbeschreibung ?? null,
    Kurzbeschreibung: item?.Kurzbeschreibung ?? null,
    Langtext: item?.Langtext ? parseLangtext(item.Langtext) ?? {} : {},
    Hersteller: item?.Hersteller ?? null,
    Länge_mm: item?.Länge_mm ?? null,
    Breite_mm: item?.Breite_mm ?? null,
    Höhe_mm: item?.Höhe_mm ?? null,
    Gewicht_kg: item?.Gewicht_kg ?? null,
    Verkaufspreis: item?.Verkaufspreis ?? null,
    Hauptkategorien_A: item?.Hauptkategorien_A ?? null,
    Unterkategorien_A: item?.Unterkategorien_A ?? null,
    Hauptkategorien_B: item?.Hauptkategorien_B ?? null,
    Unterkategorien_B: item?.Unterkategorien_B ?? null
  }), [item]);

  const agenticRows: [string, React.ReactNode][] = [];
  // TODO(agentic-transcript-ui): Keep the transcript link visible regardless of agentic run state once backend exposes it.
  if (agentic?.SearchQuery) {
    agenticRows.push(['Suchbegriff', agentic.SearchQuery]);
  }
  // Surface stored search evidence (LastSearchLinksJson) so operators can see whether an item already
  // has search results, what was consulted, and that a rerun reuses them — previously persisted but
  // never shown (todo #21).
  const agenticSearchSources = parseAgenticSearchSources(agentic?.LastSearchLinksJson);
  if (agenticSearchSources.length > 0) {
    agenticRows.push([
      `Suchergebnisse (${agenticSearchSources.length})`,
      <AgenticSearchSources
        sources={agenticSearchSources}
        onDelete={handleAgenticSearchLinkDelete}
        deletingUrl={deletingSearchLinkUrl}
        disabled={agenticActionPending}
      />
    ]);
  }
  if (agentic?.LastModified) {
    agenticRows.push(['Zuletzt aktualisiert', formatDateTime(agentic.LastModified)]);
  }
  if (typeof agentic?.RetryCount === 'number') {
    agenticRows.push(['Anzahl Versuche', agentic.RetryCount]);
  }
  if (agentic?.LastAttemptAt) {
    agenticRows.push(['Letzter Versuch', formatDateTime(agentic.LastAttemptAt)]);
  }
  if (agentic?.NextRetryAt) {
    agenticRows.push(['Nächster Versuch geplant', formatDateTime(agentic.NextRetryAt)]);
  }
  if (agentic?.LastError) {
    agenticRows.push(['Letzter Fehler', agentic.LastError]);
  }
  if (agentic?.Confidence != null) {
    agenticRows.push(['Konfidenz', `${Math.round(agentic.Confidence * 100)} %`]);
  }
  if (agentic?.TranscriptUrl) {
    agenticRows.push([
      'Agenten-Transkript',
      <a href={agentic.TranscriptUrl} target="_blank" rel="noreferrer">Protokoll öffnen</a>
    ]);
  }
  if (agentic?.ReviewState) {
    const reviewStateNormalized = agentic.ReviewState.toLowerCase();
    let reviewLabel = 'Nicht erforderlich';
    if (reviewStateNormalized === 'pending') reviewLabel = 'Ausstehend';
    else if (reviewStateNormalized === 'approved') reviewLabel = 'Freigegeben';
    else if (reviewStateNormalized === 'rejected') reviewLabel = 'Abgelehnt';
    else if (reviewStateNormalized && reviewStateNormalized !== 'not_required') {
      reviewLabel = agentic.ReviewState;
    }
  }
  if (agentic?.ReviewedBy) {
    agenticRows.push(['Geprüft von', agentic.ReviewedBy]);
  }
  if (latestAgenticReviewNote) {
    agenticRows.push(['Kommentar', latestAgenticReviewNote]);
  }

  agenticRows.push(...buildAgenticReviewMetricRows(agenticReviewAutomation, agenticCardWarning));


  const normalizeInstanceList = useCallback(
    (payload: ItemDetailResponse['instances'] | unknown): ItemInstanceSummary[] => {
      try {
        if (!Array.isArray(payload)) {
          logger.warn?.('ItemDetail: Instances payload missing or invalid', {
            itemId,
            payloadType: typeof payload
          });
          return [];
        }

        const normalized: ItemInstanceSummary[] = [];
        payload.forEach((entry, index) => {
          const itemUUID = typeof (entry as ItemInstanceSummary)?.ItemUUID === 'string'
            ? (entry as ItemInstanceSummary).ItemUUID.trim()
            : '';
          if (!itemUUID) {
            logger.warn?.('ItemDetail: Instance entry missing ItemUUID', { itemId, index });
            return;
          }

          const qualityRaw = (entry as ItemInstanceSummary)?.Quality;
          const parsedQuality =
            typeof qualityRaw === 'number'
              ? qualityRaw
              : typeof qualityRaw === 'string'
                ? Number(qualityRaw)
                : null;
          const rawAgenticStatus = (entry as ItemInstanceSummary)?.AgenticStatus;
          const parsedAgenticStatus =
            typeof rawAgenticStatus === 'string'
              && AGENTIC_RUN_STATUSES.includes(rawAgenticStatus as (typeof AGENTIC_RUN_STATUSES)[number])
              ? rawAgenticStatus
              : null;
          const rawStock = (entry as ItemInstanceSummary)?.Auf_Lager;
          const parsedStock =
            typeof rawStock === 'number'
              ? rawStock
              : typeof rawStock === 'string'
                ? Number(rawStock)
                : null;
          const normalizedStock = Number.isNaN(parsedStock ?? NaN) ? null : parsedStock;

          normalized.push({
            ItemUUID: itemUUID,
            AgenticStatus: parsedAgenticStatus,
            Quality: Number.isNaN(parsedQuality ?? NaN) ? null : parsedQuality,
            Auf_Lager: normalizedStock,
            Location: (entry as ItemInstanceSummary)?.Location ?? null,
            BoxID: (entry as ItemInstanceSummary)?.BoxID ?? null,
            TenantId: (entry as ItemInstanceSummary)?.TenantId ?? null,
            LocationRedacted: (entry as ItemInstanceSummary)?.LocationRedacted === true,
            UpdatedAt: (entry as ItemInstanceSummary)?.UpdatedAt ?? null,
            Datum_erfasst: (entry as ItemInstanceSummary)?.Datum_erfasst ?? null
          });
        });

        return normalized;
      } catch (error) {
        logError('ItemDetail: Failed to normalize instance list payload', error, { itemId });
        return [];
      }
    },
    [itemId]
  );

  const load = useCallback(async ({ showSpinner = false }: { showSpinner?: boolean } = {}) => {
    if (showSpinner) {
      setIsLoading(true);
    }
    setLoadError(null);
    setShowRelocate(false);
    console.info('Loading item details', { itemId, showSpinner });
    try {
      const res = await fetch(`/api/items/${encodeURIComponent(itemId)}`);
      if (res.ok) {
        const data = (await res.json()) as ItemDetailResponse;
        setItem(data.item);
        const desc = data.item?.Artikelbeschreibung?.trim();
        const nr = data.item?.Artikel_Nummer?.trim();
        setPanelDetailLabel(desc && nr ? `${desc} – ${nr}` : desc || nr || null);
        setEvents(Array.isArray(data.events) ? filterVisibleEvents(data.events) : []);
        setAgentic(data.agentic ?? null);
        try {
          setAgenticReviewAutomation(data.agenticReviewAutomation ?? null);
          setAgenticCardWarning(null);
        } catch (error) {
          logError('ItemDetail: Failed to apply agent card metrics from payload', error, { itemId });
          setAgenticReviewAutomation(null);
          setAgenticCardWarning('Metriken konnten nicht geladen werden.');
        }
        const media = Array.isArray(data.media)
          ? data.media.filter((src: unknown): src is string => typeof src === 'string' && src.trim() !== '')
          : [];
        setMediaAssets(media);
        setInstances(normalizeInstanceList(data.instances));
        setPermissions({
          canEditItem: data.permissions?.canEditItem !== false,
          canEditReference: data.permissions?.canEditReference !== false,
          // Delete is opt-in (tenant-admin only): hidden unless the server explicitly grants it.
          canDeleteReference: data.permissions?.canDeleteReference === true
        });
        setConnectedAccessories(Array.isArray((data as any).connectedAccessories) ? (data as any).connectedAccessories : []);
        setConnectedToDevices(Array.isArray((data as any).connectedToDevices) ? (data as any).connectedToDevices : []);
        setCompatibleAccessoryRefs(Array.isArray((data as any).compatibleAccessoryRefs) ? (data as any).compatibleAccessoryRefs : []);
        setCompatibleParentRefs(Array.isArray((data as any).compatibleParentRefs) ? (data as any).compatibleParentRefs : []);
        setAttachments(Array.isArray((data as any).attachments) ? (data as any).attachments : []);
        const rawCo2 = (data as any).co2Impact;
        setCo2Impact(rawCo2 && typeof rawCo2.label === 'string'
          ? { label: rawCo2.label, score: typeof rawCo2.score === 'number' ? rawCo2.score : undefined }
          : null);
        setAgenticError(null);
        setAgenticReviewIntent(null);
        setLoadError(null);
      } else {
        console.error('Failed to fetch item', res.status);
        setItem(null);
        setEvents([]);
        setAgentic(null);
        setAgenticReviewAutomation(null);
        setAgenticCardWarning('Metriken sind derzeit nicht verfügbar.');
        setAgenticError('Ki-Status konnte nicht geladen werden.');
        setMediaAssets([]);
        setInstances([]);
        setAgenticReviewIntent(null);
        setLoadError(res.status === 404 ? 'Artikel wurde nicht gefunden.' : 'Artikel konnte nicht geladen werden.');
      }
    } catch (err) {
      console.error('Failed to fetch item', err);
      setItem(null);
      setEvents([]);
      setAgentic(null);
      setAgenticReviewAutomation(null);
      setAgenticCardWarning('Metriken sind derzeit nicht verfügbar.');
      setAgenticError('Ki-Status konnte nicht geladen werden.');
      setMediaAssets([]);
      setInstances([]);
      setAgenticReviewIntent(null);
      setLoadError('Artikel konnte nicht geladen werden.');
    } finally {
      if (showSpinner) {
        setIsLoading(false);
      }
    }
  }, [itemId]);

  const galleryAssets = useMemo(
    () => normalizeGalleryAssets(itemId, item?.Grafikname ?? null, mediaAssets),
    [itemId, item?.Grafikname, mediaAssets]
  );

  const normalizeMediaPayload = useCallback(
    (payload: unknown): string[] => {
      if (!Array.isArray(payload)) {
        logger.warn?.('ItemDetail: Media payload missing from save response', {
          itemId,
          payloadType: typeof payload
        });
        return [];
      }

      const normalized = payload
        .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
        .map((value) => value.trim());

      if (normalized.length !== payload.length) {
        logger.warn?.('ItemDetail: Dropped invalid media entries from save response', { itemId });
      }

      return normalized;
    },
    [itemId]
  );

  const resolveNextMediaSlot = useCallback(() => {
    const nextSlot = galleryAssets.length;
    if (nextSlot >= 3) {
      logger.warn?.('ItemDetail: Media slots already filled; cannot add.', {
        itemId,
        slotCount: galleryAssets.length
      });
      return null;
    }
    return nextSlot;
  }, [galleryAssets.length, itemId]);

  const readFileAsDataUrl = useCallback((file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      try {
        const reader = new FileReader();
        reader.onerror = () => {
          reject(reader.error ?? new Error('FileReader failed'));
        };
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            resolve(reader.result);
          } else {
            reject(new Error('FileReader returned non-string result'));
          }
        };
        reader.readAsDataURL(file);
      } catch (error) {
        reject(error);
      }
    });
  }, []);

  const persistMediaUpdate = useCallback(
    async ({
      slotIndex,
      dataUrl,
      action,
      removeAsset
    }: {
      slotIndex: number;
      dataUrl?: string;
      action: 'add' | 'remove';
      removeAsset?: string;
    }) => {
      if (isMediaSaving) {
        logger.warn?.('ItemDetail: Media update already in progress; skipping.', { itemId });
        return;
      }

      const actor = await ensureUser();
      if (!actor) {
        try {
          await dialogService.alert({
            title: 'Aktion nicht möglich',
            message: 'Bitte zuerst oben den Benutzer setzen.'
          });
        } catch (error) {
          console.error('ItemDetail: Failed to display missing user alert for media action', error);
        }
        return;
      }

      if (action === 'add' && (!dataUrl || typeof dataUrl !== 'string')) {
        logger.warn?.('ItemDetail: Missing data URL for media add action', { itemId, slotIndex });
        return;
      }

      const payload: Record<string, unknown> = {
        actor
      };
      if (item?.Artikel_Nummer) {
        payload.Artikel_Nummer = item.Artikel_Nummer;
      }
      payload[`picture${slotIndex + 1}`] = action === 'remove' ? null : dataUrl;
      if (action === 'remove' && typeof removeAsset === 'string' && removeAsset.trim()) {
        payload.removeAsset = removeAsset.trim();
      }

      try {
        setIsMediaSaving(true);
        logger.info?.('ItemDetail: Saving media update', {
          itemId,
          slotIndex,
          action
        });

        const res = await fetch(`/api/items/${encodeURIComponent(itemId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });

        if (!res.ok) {
          logger.error?.('ItemDetail: Media update failed', { itemId, status: res.status });
          try {
            await dialogService.alert({
              title: 'Speichern fehlgeschlagen',
              message: 'Die Medien konnten nicht gespeichert werden.'
            });
          } catch (alertError) {
            console.error('ItemDetail: Failed to display media save failure dialog', alertError);
          }
          return;
        }

        const responsePayload = await res.json().catch((error) => {
          logError('ItemDetail: Failed to parse media save response', error, { itemId });
          return null;
        });

        if (!responsePayload || responsePayload.ok !== true) {
          logger.error?.('ItemDetail: Media save response not ok', {
            itemId,
            responsePayload
          });
          return;
        }

        const nextMedia = normalizeMediaPayload(responsePayload.media);
        setMediaAssets(nextMedia);
        if (slotIndex === 0) {
          setItem((previous) => {
            if (!previous) {
              return previous;
            }
            if (action === 'remove') {
              return { ...previous, Grafikname: undefined };
            }
            return {
              ...previous,
              Grafikname: nextMedia[0] ?? previous.Grafikname
            };
          });
        }
      } catch (error) {
        logError('ItemDetail: Failed to save media update', error, { itemId, slotIndex, action });
        try {
          await dialogService.alert({
            title: 'Speichern fehlgeschlagen',
            message: 'Beim Speichern der Medien ist ein Fehler aufgetreten.'
          });
        } catch (alertError) {
          console.error('ItemDetail: Failed to display media save exception dialog', alertError);
        }
      } finally {
        setIsMediaSaving(false);
      }
    },
    [isMediaSaving, item?.Artikel_Nummer, itemId, normalizeMediaPayload]
  );

  const handleMediaAdd = useCallback(() => {
    if (isMediaSaving) {
      logger.warn?.('ItemDetail: Media update already in progress; ignoring add.', { itemId });
      return;
    }

    const nextSlot = resolveNextMediaSlot();
    if (nextSlot === null) {
      dialogService
        .alert({
          title: 'Keine freien Plätze',
          message: 'Es sind bereits alle Medienplätze belegt.'
        })
        .catch((error) => {
          console.error('ItemDetail: Failed to alert about full media slots', error);
        });
      return;
    }

    try {
      if (mediaFileInputRef.current) {
        mediaFileInputRef.current.value = '';
        mediaFileInputRef.current.dataset.slotIndex = String(nextSlot);
        mediaFileInputRef.current.click();
      } else {
        logger.warn?.('ItemDetail: Media file input ref missing', { itemId });
      }
    } catch (error) {
      console.error('ItemDetail: Failed to open media file picker', error);
    }
  }, [isMediaSaving, itemId, resolveNextMediaSlot]);

  const handleMediaFileChange = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const target = event.currentTarget;
      const file = target.files?.[0] ?? null;
      const slotIndexRaw = target.dataset.slotIndex;
      const slotIndex = slotIndexRaw ? Number(slotIndexRaw) : Number.NaN;
      target.value = '';
      target.dataset.slotIndex = '';

      if (!file) {
        return;
      }
      if (Number.isNaN(slotIndex)) {
        logger.warn?.('ItemDetail: Missing media slot index for file selection', {
          itemId
        });
        return;
      }

      try {
        const dataUrl = await readFileAsDataUrl(file);
        await persistMediaUpdate({ slotIndex, dataUrl, action: 'add' });
      } catch (error) {
        logError('ItemDetail: Failed to read selected media file', error, {
          itemId,
          fileName: file.name
        });
        try {
          await dialogService.alert({
            title: 'Datei konnte nicht gelesen werden',
            message: 'Bitte versuchen Sie es erneut.'
          });
        } catch (alertError) {
          console.error('ItemDetail: Failed to display media read error alert', alertError);
        }
      }
    },
    [itemId, persistMediaUpdate, readFileAsDataUrl]
  );

  // Camera captures already arrive as a data URL, so they skip the hidden file input entirely.
  const handleMediaCapture = useCallback(
    async (dataUrl: string) => {
      if (isMediaSaving) {
        logger.warn?.('ItemDetail: Media update already in progress; ignoring capture.', { itemId });
        return;
      }

      const nextSlot = resolveNextMediaSlot();
      if (nextSlot === null) {
        try {
          await dialogService.alert({
            title: 'Keine freien Plätze',
            message: 'Es sind bereits alle Medienplätze belegt.'
          });
        } catch (error) {
          console.error('ItemDetail: Failed to alert about full media slots', error);
        }
        return;
      }

      try {
        await persistMediaUpdate({ slotIndex: nextSlot, dataUrl, action: 'add' });
      } catch (error) {
        logError('ItemDetail: Failed to persist captured media', error, { itemId, slotIndex: nextSlot });
      }
    },
    [isMediaSaving, itemId, persistMediaUpdate, resolveNextMediaSlot]
  );

  const handleMediaRemove = useCallback(
    async (asset: GalleryAsset) => {
      if (isMediaSaving) {
        logger.warn?.('ItemDetail: Media update already in progress; ignoring remove.', { itemId });
        return;
      }
      const slotIndex = galleryAssets.findIndex((candidate) => candidate.src === asset.src);
      if (slotIndex < 0) {
        logger.warn?.('ItemDetail: Unable to resolve media slot for removal', {
          itemId,
          src: asset.src
        });
        return;
      }

      await persistMediaUpdate({ slotIndex, action: 'remove', removeAsset: asset.src });
    },
    [galleryAssets, isMediaSaving, itemId, persistMediaUpdate]
  );

  const handleInstanceNavigation = useCallback(
    async (targetItemId: string | null) => {
      if (!targetItemId) {
        logError('ItemDetail: Missing ItemUUID for instance navigation', undefined, { itemId });
        return;
      }
      if (targetItemId === itemId) {
        try {
          await load({ showSpinner: true });
        } catch (error) {
          logError('ItemDetail: Failed to reload current instance detail', error, {
            itemId,
            targetItemId
          });
        }
        return;
      }
      try {
        // In shell mode use setEntity so the right panel updates without a full-page nav.
        if (activeTab !== null) {
          setEntity('item', targetItemId);
        } else {
          navigate(`/items/${encodeURIComponent(targetItemId)}`);
        }
      } catch (error) {
        logError('ItemDetail: Failed to navigate to instance detail', error, {
          itemId,
          targetItemId
        });
      }
    },
    [itemId, load, navigate]
  );

  // TODO(agentic-ref-id): Confirm Artikel_Nummer is always available for agentic detail actions.
  const refreshAgenticStatus = useCallback(
    async (referenceId: string): Promise<AgenticRun | null> => {
      try {
        const response = await fetch(buildAgenticItemRefPath(referenceId), {
          method: 'GET',
          cache: 'reload'
        });
        if (!response.ok) {
          console.warn('Failed to refresh agentic status', { status: response.status, referenceId });
          return null;
        }
        const payload = await response
          .json()
          .catch((parseErr) => {
            console.error('Failed to parse refreshed agentic status payload', parseErr);
            return null;
          });
        const refreshedRun: AgenticRun | null = payload?.agentic ?? null;
        setAgentic(refreshedRun);
        return refreshedRun;
      } catch (error) {
        logError('Failed to reload agentic status', error, { referenceId });
        return null;
      }
    },
    []
  );

  useEffect(() => {
    void load({ showSpinner: true });
    return () => setPanelDetailLabel(null);
  }, [load]);

  // Findings computed from the item's CURRENT content (server attaches CurrentFindings on status read),
  // so the KI tab + review wizard reflect live content and manual edits, not the last run's output.
  const agenticFindings = useMemo<Finding[]>(
    () => (Array.isArray(agentic?.CurrentFindings) ? agentic.CurrentFindings : []),
    [agentic?.CurrentFindings]
  );

  // Catalogue data-quality grade (L10), derived on read alongside the findings; null when the item has
  // no spec contract (nothing to grade). Surfaced as a badge in the KI tab.
  const agenticDataQuality = agentic?.CurrentDataQuality ?? null;

  // One-line verdict for the current run state, composed server-side from status + findings + grade.
  const agenticVerdict = agentic?.CurrentVerdict ?? null;

  // Derived agentic state — computed before early returns so the hooks below can reference them
  const normalizedAgenticStatus = agentic ? normalizeAgenticRunStatus(agentic.Status) : null;
  const normalizedAgenticReview = agentic ? (agentic.ReviewState || '').trim().toLowerCase() : null;
  const agenticNeedsReview = Boolean(
    normalizedAgenticStatus === AGENTIC_RUN_STATUS_REVIEW || normalizedAgenticReview === 'pending'
  );
  const agenticCanRestart = normalizedAgenticStatus
    ? AGENTIC_RUN_RESTARTABLE_STATUSES.has(normalizedAgenticStatus)
    : false;
  const agenticHasRun = Boolean(agentic);
  const agenticCanStart = !agenticHasRun || normalizedAgenticStatus === AGENTIC_RUN_STATUS_NOT_STARTED;
  const agenticCanCancel = normalizedAgenticStatus
    ? AGENTIC_RUN_ACTIVE_STATUSES.has(normalizedAgenticStatus)
    : false;
  const agenticCanClose = Boolean(
    item &&
    (!normalizedAgenticStatus || normalizedAgenticStatus !== AGENTIC_RUN_STATUS_RUNNING)
  );
  const agenticCanDelete = Boolean(
    agenticHasRun && normalizedAgenticStatus !== AGENTIC_RUN_STATUS_NOT_STARTED
  );
  const agenticStartLabel = agenticHasRun ? 'Starten' : 'Start KI-Lauf';


  if (isLoading) {
    return (
      <>
        <DetailTabBar agenticNeedsReview={false} />
        <div className="panel-tab-body">
          <LoadingPage message="Artikel wird geladen…" />
        </div>
      </>
    );
  }

  if (loadError && !item) {
    return (
      <>
        <DetailTabBar agenticNeedsReview={false} />
        <div className="panel-tab-body">
          <div className="card">
            <p className="muted">{loadError}</p>
            <button type="button" className="btn" onClick={() => void load({ showSpinner: true })}>
              Erneut versuchen
            </button>
          </div>
        </div>
      </>
    );
  }

  async function promptAgenticCloseNote(): Promise<string | null> {
    try {
      const promptResult = await dialogService.prompt({
        title: 'Abschluss-Notiz',
        message: 'Optional eine Notiz für den Abschluss hinzufügen.',
        confirmLabel: 'Review Abschliessen',
        cancelLabel: 'Abbrechen',
        placeholder: 'Notiz (optional)',
        defaultValue: ''
      });

      if (promptResult === null) {
        logger.warn?.('ItemDetail: User aborted agentic close note prompt', { itemId });
        return null;
      }

      return promptResult.trim();
    } catch (error) {
      logError('ItemDetail: Failed to prompt for agentic close note', error, { itemId });
      return null;
    }
  }



  async function promptReviewWizard(data: AgenticReviewWizardData): Promise<AgenticReviewWizardResult | null> {
    try {
      return await new Promise<AgenticReviewWizardResult | null>((resolve) => {
        setReviewWizardModalState({ data, resolve });
      });
    } catch (error) {
      logError('ItemDetail: Failed to run review wizard', error, { itemId });
      return null;
    }
  }




  async function promptAgenticReviewInput(): Promise<AgenticReviewInput | null> {
    logger.info?.('ItemDetail: Agentic review submission stage', {
      checklistStarted: true,
      checklistSubmitted: false,
      noteProvided: false
    });

    // Coalesce spec contract + Langtext + InstanceSpecs into one editable field list for the wizard.
    const INTAKE_TO_SPEC: Record<string, string> = { ram_gb: 'RAM', storage_gb: 'Speicher', drive_type: 'Speichertyp' };
    const INTAKE_FORMAT: Record<string, (v: string) => string> = {
      ram_gb: (v) => `${v} GB`,
      storage_gb: (v) => `${v} GB`,
      drive_type: (v) => v
    };

    const langtextParsed = parseLangtext(item?.Langtext ?? '');
    const langtextMap: Record<string, string> = {};
    if (langtextParsed.kind === 'json') {
      for (const e of langtextParsed.entries) { if (e.value.trim()) langtextMap[e.key] = e.value.trim(); }
    }

    const instanceSpecsParsed = parseLangtext(item?.InstanceSpecs ?? '');
    const instanceSpecsMap: Record<string, string> = {};
    if (instanceSpecsParsed.kind === 'json') {
      for (const e of instanceSpecsParsed.entries) { if (e.value.trim()) instanceSpecsMap[e.key] = e.value.trim(); }
    }

    const subcategoryCode = typeof item?.Unterkategorien_A === 'number' ? item.Unterkategorien_A : null;
    const specContract = subcategoryCode ? await fetchSpecContract(subcategoryCode) : null;

    const specFields: ReviewWizardSpecField[] = [];
    if (specContract) {
      const contractFieldKeys = new Set(specContract.fields.map((f) => f.key));
      for (const f of specContract.fields) {
        const intakeKey = Object.entries(INTAKE_TO_SPEC).find(([, v]) => v === f.key)?.[0] ?? null;
        const rawIntakeValue = intakeKey ? instanceSpecsMap[intakeKey] : null;
        const intakeValue = rawIntakeValue && intakeKey ? INTAKE_FORMAT[intakeKey]?.(rawIntakeValue) ?? rawIntakeValue : null;
        specFields.push({ key: f.key, value: langtextMap[f.key] ?? '', required: f.required, description: f.description, intakeValue });
      }
      for (const [k, v] of Object.entries(langtextMap)) {
        if (!contractFieldKeys.has(k)) specFields.push({ key: k, value: v, removable: true });
      }
    } else {
      // No contract: every extracted spec becomes an editable row (blank = remove).
      for (const [k, v] of Object.entries(langtextMap)) {
        specFields.push({ key: k, value: v, removable: true });
      }
    }

    // Same findings the KI tab shows (parsed once at component level).
    const findings: Finding[] = agenticFindings;

    const wizardData: AgenticReviewWizardData = {
      artikelbeschreibung: item?.Artikelbeschreibung ?? '',
      kurzbeschreibung: item?.Kurzbeschreibung ?? '',
      laenge: item?.Länge_mm != null ? String(item.Länge_mm) : '',
      breite: item?.Breite_mm != null ? String(item.Breite_mm) : '',
      hoehe: item?.Höhe_mm != null ? String(item.Höhe_mm) : '',
      gewicht: item?.Gewicht_kg != null ? String(item.Gewicht_kg) : '',
      // No price yet → pre-fill the AI's suggestion; approving with it confirms it (ladder pricing).
      price: typeof item?.Verkaufspreis === 'number' && Number.isFinite(item.Verkaufspreis) && item.Verkaufspreis > 0
        ? String(item.Verkaufspreis)
        : agentic?.PriceState === 'suggested' && typeof agentic.PriceSuggestion === 'number'
          ? String(agentic.PriceSuggestion)
          : '',
      priceHint: agentic?.PriceState === 'suggested' ? describePriceTrace(parsePriceTrace(agentic.PriceTraceJson)) : null,
      specFields,
      findings
    };

    const wizardResult = await promptReviewWizard(wizardData);
    if (wizardResult === null) {
      logger.info?.('ItemDetail: Agentic review wizard cancelled', { itemId });
      return null;
    }

    // The wizard makes the explicit approve/reject decision, so the structured checklist flags are
    // sent at their non-blocking defaults. Deliberately NOT derived: instead of lossy flags, the wizard
    // folds a concrete before→after correction diff into the notes on reject, which flow into the next
    // run's extraction/supervisor prompts (see AgenticReviewWizard.buildResult). On approve, the edits
    // are persisted, so the corrected values are the next run's baseline. (Flag-based review metrics
    // are left for later — see todo.md.)
    const mappedInput = mapReviewAnswersToInput(
      {
        descriptionMatches: true,
        shortTextMatches: true,
        hasUnnecessarySpecs: false,
        hasMissingSpecs: false,
        dimensionsPlausible: true
      },
      {
        missingSpecRaw: null,
        unneededSpecRaw: null,
        notes: wizardResult.notes,
        reviewPrice: wizardResult.reviewPrice,
        shopArticle: wizardResult.shopArticle,
        wrongInformation: null,
        reviewedBy: null
      }
    );
    mappedInput.decision = wizardResult.decision;
    if (Object.keys(wizardResult.specValues).length > 0) {
      mappedInput.specValues = wizardResult.specValues;
    }
    if (Object.keys(wizardResult.referenceEdits).length > 0) {
      mappedInput.referenceEdits = wizardResult.referenceEdits;
    }

    logger.info?.('ItemDetail: Agentic review wizard submitted', {
      itemId,
      decision: wizardResult.decision,
      hasNote: Boolean(mappedInput.notes),
      referenceEditCount: Object.keys(wizardResult.referenceEdits).length,
      specValueCount: Object.keys(wizardResult.specValues).length,
      reviewPrice: mappedInput.review_price,
      shopArticle: mappedInput.shop_article
    });

    return mappedInput;
  }

  async function handleAgenticReview() {
    try {
      if (!agentic) return;
      const referenceId = agentic.Artikel_Nummer?.trim() || item?.Artikel_Nummer?.trim() || '';
      if (!referenceId) {
        logError('ItemDetail: Missing Artikel_Nummer for agentic review', undefined, { itemId });
        setAgenticError('Artikelnummer fehlt für den Review.');
        return;
      }
      const actor = await ensureUser();
      if (!actor) {
        try {
          await dialogService.alert({
            title: 'Aktion nicht möglich',
            message: 'Bitte zuerst oben den Benutzer setzen.'
          });
        } catch (error) {
          console.error('Failed to display agentic review user alert', error);
        }
        return;
      }
      const reviewInput = await promptAgenticReviewInput();
      if (reviewInput === null) {
        return;
      }
      setAgenticActionPending(true);
      setAgenticError(null);
      setAgenticReviewIntent('review');
      try {
        const res = await fetch(buildAgenticItemRefPath(referenceId, 'review'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildAgenticReviewSubmissionPayload(actor, reviewInput))
        });
        if (res.ok) {
          const data = await res.json();
          setAgentic(data.agentic ?? null);
          setAgenticError(null);
          // Reflect inline corrections locally; the backend persists them on approval.
          if (reviewInput.referenceEdits && Object.keys(reviewInput.referenceEdits).length > 0) {
            const edits = reviewInput.referenceEdits;
            setItem((previous) => (previous ? { ...previous, ...edits } : previous));
          }
        } else {
          logError('Agentic review update failed', null, { referenceId, status: res.status });
          setAgenticError('Review konnte nicht gespeichert werden.');
        }
      } catch (err) {
        logError('Agentic review request failed', err, { referenceId });
        setAgenticError('Review-Anfrage fehlgeschlagen.');
      } finally {
        setAgenticReviewIntent(null);
        setAgenticActionPending(false);
      }
    } catch (error) {
      logError('ItemDetail: Failed to run agentic review flow', error, { itemId });
      setAgenticReviewIntent(null);
      setAgenticActionPending(false);
      setAgenticError('Review-Anfrage fehlgeschlagen.');
    }
  }

  async function handleAgenticStart() {
    if (!item) {
      console.warn('Agentic start requested without loaded item data');
      setAgenticError('Artikel konnte nicht geladen werden.');
      return;
    }
    const referenceId = item.Artikel_Nummer?.trim() || '';
    if (!referenceId) {
      logError('ItemDetail: Missing Artikel_Nummer for agentic start', undefined, { itemId });
      setAgenticError('Artikelnummer fehlt für den KI-Start.');
      return;
    }

    const actor = await ensureUser();
    if (!actor) {
      try {
        await dialogService.alert({
          title: 'Aktion nicht möglich',
          message: 'Bitte zuerst oben den Benutzer setzen.'
        });
      } catch (error) {
        console.error('Failed to display agentic start user alert', error);
      }
      return;
    }

    const searchTerm = getNormalizedAgenticSearchTerm();
    if (!searchTerm) {
      console.warn('Agentic start skipped due to missing or invalid search term', { referenceId });
      setAgenticError('Ki-Lauf konnte nicht gestartet werden (fehlender Suchbegriff).');
      setAgenticSearchTerm('');
      return;
    }

    setAgenticSearchTerm(searchTerm);

    setAgenticActionPending(true);
    setAgenticError(null);
    setAgenticReviewIntent(null);

    try {
      const triggerResult = await triggerAgenticRun({
        payload: { artikelNummer: referenceId, artikelbeschreibung: searchTerm, actor },
        context: 'item detail start'
      });

      if (triggerResult.outcome === 'skipped') {
        console.warn('Agentic start was skipped by trigger logic', triggerResult);
        setAgenticError('Ki-Lauf konnte nicht gestartet werden (fehlende Angaben).');
        return;
      }

      if (triggerResult.outcome === 'failed') {
        const failureCode =
          extractAgenticFailureReason(triggerResult.error) ?? triggerResult.reason ?? null;
        const failureDescription = describeAgenticFailureReason(failureCode);
        const failureMessage = failureDescription
          ? `Ki-Lauf konnte nicht gestartet werden. Grund: ${failureDescription}`
          : 'Ki-Lauf konnte nicht gestartet werden.';
        setAgenticError(failureMessage);
        return;
      }

      const refreshed = triggerResult.agentic
        ? triggerResult.agentic
        : await refreshAgenticStatus(referenceId);
      const nextRun = refreshed ?? agentic;
      if (nextRun) {
        setAgentic({ ...nextRun, SearchQuery: searchTerm });
      } else {
        setAgentic(nextRun);
      }
      setAgenticError(null);
    } catch (err) {
      logError('Ki-Start request failed', err, { referenceId });
      setAgenticError('Ki-Lauf konnte nicht gestartet werden.');
    } finally {
      setAgenticActionPending(false);
    }
  }

  // L5a: resolve a surfaced finding by regenerating exactly its field, reusing the targeted-rework path.
  // The field + a short reason come from the finding, so the operator acts on the problem instead of
  // hand-picking fields. Only 'fix' findings reach here (the panel shows "Beheben" only for those).
  function handleFixFinding(finding: Finding) {
    const field = (finding.field ?? '').trim();
    if (!field) return;
    const instruction = finding.type === 'banned_phrase'
      ? `Entferne „${finding.evidence ?? ''}“ aus „${field}“ und formuliere im Hausstil (gebrauchte Ware).`.trim()
      : finding.type === 'missing_required'
        ? `Ergänze das fehlende Pflichtfeld „${field}“.`
        : (finding.message ?? '');
    void handleReworkSubmit({ selectedFields: [field], additionalInput: instruction });
  }

  async function handleReworkSubmit(result: AgenticSpecFieldReviewResult) {
    if (!item) return;
    const referenceId = item.Artikel_Nummer?.trim() || '';
    if (!referenceId) {
      setAgenticError('Artikelnummer fehlt für die KI Überarbeitung.');
      return;
    }
    const fields = (result.selectedFields ?? []).map((f) => f.trim()).filter((f) => f.length > 0);
    if (fields.length === 0) {
      setAgenticError('Bitte mindestens ein Feld für die Überarbeitung auswählen.');
      return;
    }
    const actor = await ensureUser();
    if (!actor) {
      try {
        await dialogService.alert({ title: 'Aktion nicht möglich', message: 'Bitte zuerst oben den Benutzer setzen.' });
      } catch (error) {
        console.error('Failed to display rework user alert', error);
      }
      return;
    }
    // Rework reuses the stored search (a targeted text/spec fix needs no new web search).
    const baseSearchTerm = getNormalizedAgenticSearchTerm() || item.Artikelbeschreibung || referenceId;
    const payload = buildAgenticRestartRequestPayload({
      actor,
      search: baseSearchTerm,
      skipSearch: true,
      reworkSpecFields: fields,
      reworkInstructions: result.additionalInput ?? null
    });

    setAgenticActionPending(true);
    setAgenticError(null);
    try {
      const res = await fetch(buildAgenticItemRefPath(referenceId, 'restart'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      let body: any = null;
      try {
        body = await res.json();
      } catch (err) {
        console.error('Failed to parse rework restart response', err);
      }
      const refreshedRun: AgenticRun | null = body?.agentic ?? null;
      const reason = typeof body?.reason === 'string' ? body.reason.trim().toLowerCase() : '';
      if (!res.ok && reason !== 'already-exists') {
        setAgenticError('KI Überarbeitung fehlgeschlagen.');
        return;
      }
      if (refreshedRun) {
        setAgentic({ ...refreshedRun, SearchQuery: baseSearchTerm });
      }
    } catch (err) {
      logError('ItemDetail: rework submit failed', err, { referenceId });
      setAgenticError('KI Überarbeitung fehlgeschlagen.');
    } finally {
      setAgenticActionPending(false);
    }
  }

  async function handleAgenticRestart() {
    if (!item) {
      console.warn('Agentic restart requested without loaded item data');
      setAgenticError('Artikel konnte nicht geladen werden.');
      return;
    }
    const referenceId = item.Artikel_Nummer?.trim() || '';
    if (!referenceId) {
      logError('ItemDetail: Missing Artikel_Nummer for agentic restart', undefined, { itemId });
      setAgenticError('Artikelnummer fehlt für den KI-Neustart.');
      return;
    }

    const actor = await ensureUser();
    if (!actor) {
      try {
        await dialogService.alert({
          title: 'Aktion nicht möglich',
          message: 'Bitte zuerst oben den Benutzer setzen.'
        });
      } catch (error) {
        console.error('Failed to display agentic restart user alert', error);
      }
      return;
    }

    const baseSearchTerm = getNormalizedAgenticSearchTerm();
    if (!baseSearchTerm) {
      console.warn('Agentic restart skipped due to missing search term', { referenceId });
      setAgenticError('Ki-Neustart konnte nicht ausgelöst werden (fehlender Suchbegriff).');
      setAgenticSearchTerm('');
      return;
    }

    setAgenticSearchTerm(baseSearchTerm);

    let restartSkipSearch = false;
    try {
      restartSkipSearch = await dialogService.confirm({
        title: 'Suche überspringen',
        message: 'Soll die Websuche übersprungen werden? (Gespeicherte Quellen werden verwendet.)',
        confirmLabel: 'Ja, Suche überspringen',
        cancelLabel: 'Nein, neue Suche'
      });
    } catch (error) {
      logError('ItemDetail: Failed to prompt for restart skipSearch', error, { referenceId });
    }

    const restartRequestPayload = buildAgenticRestartRequestPayload({
      actor,
      search: baseSearchTerm,
      reviewDecision: agentic?.LastReviewDecision ?? null,
      reviewNotes: agentic?.LastReviewNotes ?? null,
      reviewedBy: agentic?.ReviewedBy ?? null,
      skipSearch: restartSkipSearch || undefined
    });

    setAgenticActionPending(true);
    setAgenticError(null);
    setAgenticReviewIntent(null);

    try {
      const restartResponse = await fetch(buildAgenticItemRefPath(referenceId, 'restart'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(restartRequestPayload)
      });

      let body: any = null;
      try {
        body = await restartResponse.json();
      } catch (err) {
        console.error('Failed to parse agentic restart response', err);
      }

      const refreshedRun: AgenticRun | null = body?.agentic ?? null;
      const restartReason =
        typeof body?.reason === 'string' ? body.reason.trim().toLowerCase() : '';

      if (!restartResponse.ok) {
        if (restartReason === 'already-exists' && refreshedRun) {
          logger.info?.('Agentic restart queued; no start needed.', { referenceId });
          setAgentic({ ...refreshedRun, SearchQuery: baseSearchTerm });
          setAgenticError(null);
          return;
        }
        console.error('Agentic restart failed', restartResponse.status);
        setAgenticError('Ki-Neustart fehlgeschlagen.');
        return;
      }
      if (refreshedRun) {
        setAgentic({ ...refreshedRun, SearchQuery: baseSearchTerm });
      } else {
        setAgentic(refreshedRun);
      }

      if (!refreshedRun) {
        console.warn('Agentic restart succeeded without returning a run');
        setAgenticError('Ki-Neustart lieferte keine Daten.');
        return;
      }

      if (normalizeAgenticRunStatus(refreshedRun.Status) === AGENTIC_RUN_STATUS_QUEUED) {
        logger.info?.('Agentic restart queued; no start needed.', { referenceId });
        return;
      }

      const searchTerm =
        (refreshedRun.SearchQuery ?? '').trim() ||
        baseSearchTerm ||
        item.Artikelbeschreibung ||
        '';
      if (!searchTerm) {
        console.warn('Agentic restart skipped: missing search term');
        setAgenticError('Ki-Neustart konnte nicht ausgelöst werden (fehlender Suchbegriff).');
        return;
      }
      const triggerPayload: AgenticRunTriggerPayload = {
        artikelNummer: refreshedRun.Artikel_Nummer || referenceId,
        artikelbeschreibung: searchTerm
      };
      const reviewForTrigger = {
        decision: refreshedRun.LastReviewDecision ?? agentic?.LastReviewDecision ?? null,
        information_present: null,
        missing_spec: [],
        unneeded_spec: [],
        bad_format: null,
        wrong_information: null,
        wrong_physical_dimensions: null,
        notes: refreshedRun.LastReviewNotes ?? agentic?.LastReviewNotes ?? null,
        reviewedBy: refreshedRun.ReviewedBy ?? agentic?.ReviewedBy ?? null
      };
      if (
        (reviewForTrigger.decision && reviewForTrigger.decision.trim()) ||
        (reviewForTrigger.notes && reviewForTrigger.notes.trim()) ||
        (reviewForTrigger.reviewedBy && reviewForTrigger.reviewedBy.trim())
      ) {
        triggerPayload.review = reviewForTrigger;
      }
      const triggerResult = await triggerAgenticRun({
        payload: triggerPayload,
        context: 'item detail restart'
      });
      if (triggerResult.outcome !== 'triggered') {
        if (triggerResult.outcome === 'skipped' && triggerResult.reason === 'already-exists') {
          logger.info?.('Agentic restart already exists; no start needed.', { referenceId });
          return;
        }
        console.warn('Agentic restart did not trigger run; auto-cancelling', triggerResult);
        let failureReasonCode: string | null = null;
        if (triggerResult.outcome === 'skipped') {
          failureReasonCode = triggerResult.reason;
        } else if (triggerResult.outcome === 'failed') {
          failureReasonCode =
            extractAgenticFailureReason(triggerResult.error) ?? triggerResult.reason ?? null;
          if (!failureReasonCode && typeof triggerResult.status === 'number' && triggerResult.status === 0) {
            failureReasonCode = 'network-error';
          }
        }
        const failureReasonDescription = describeAgenticFailureReason(failureReasonCode);
        const cancelResult = await persistAgenticRunCancellation({
          artikelNummer: refreshedRun.Artikel_Nummer || referenceId,
          actor,
          context: 'item detail restart auto-cancel'
        });
        if (cancelResult.ok && cancelResult.agentic) {
          setAgentic(cancelResult.agentic);
        }
        const baseMessage =
          triggerResult.outcome === 'skipped'
            ? 'Ki-Neustart konnte nicht gestartet werden (fehlende Angaben).'
            : 'Ki-Neustart konnte nicht gestartet werden. Durchlauf wurde abgebrochen.';
        const detailedMessage = failureReasonDescription
          ? `${baseMessage} (Grund: ${failureReasonDescription})`
          : baseMessage;
        if (!cancelResult.ok) {
          setAgenticError(`${detailedMessage} (Abbruch konnte nicht gespeichert werden.)`);
        } else {
          setAgenticError(detailedMessage);
        }
        return;
      }
    } catch (err) {
      logError('Ki-Neustart request failed', err, { referenceId });
      setAgenticError('Ki-Neustart fehlgeschlagen.');
    } finally {
      setAgenticReviewIntent(null);
      setAgenticActionPending(false);
    }
  }

  async function handleAgenticCancel() {
    if (!agentic) {
      console.warn('Agentic cancel requested without run data');
      setAgenticError('Kein KI Durchlauf vorhanden.');
      return;
    }
    const referenceId = agentic.Artikel_Nummer?.trim() || item?.Artikel_Nummer?.trim() || '';
    if (!referenceId) {
      logError('ItemDetail: Missing Artikel_Nummer for agentic cancel', undefined, { itemId });
      setAgenticError('Artikelnummer fehlt für den KI-Abbruch.');
      return;
    }

    const actor = await ensureUser();
    if (!actor) {
      try {
        await dialogService.alert({
          title: 'Aktion nicht möglich',
          message: 'Bitte zuerst oben den Benutzer setzen.'
        });
      } catch (error) {
        console.error('Failed to display agentic cancel user alert', error);
      }
      return;
    }

    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'KI Durchlauf abbrechen',
        message: 'KI Durchlauf abbrechen?',
        confirmLabel: 'Abbrechen',
        cancelLabel: 'Zurück'
      });
    } catch (error) {
      console.error('Failed to confirm agentic cancellation', error);
      return;
    }

    if (!confirmed) {
      return;
    }

    console.info('Agentic action cancellation requested', referenceId);

    setAgenticActionPending(true);
    setAgenticReviewIntent(null);
    setAgenticError(null);

    try {
      const { updatedRun, error: finalError } = await performItemDetailAgenticCancel({
        agentic,
        actor,
        persistCancellation: persistAgenticRunCancellation,
        logger: console
      });

      if (updatedRun) {
        setAgentic(updatedRun);
      }
      setAgenticReviewIntent(null);
      setAgenticError(finalError);
    } catch (error) {
      logError('ItemDetail: Agentic cancellation failed', error, { referenceId });
      setAgenticError('Ki-Abbruch fehlgeschlagen.');
    } finally {
      setAgenticActionPending(false);
    }
  }

  async function handleAgenticClose() {
    if (!item) {
      console.warn('Agentic close requested without loaded item data');
      setAgenticError('Artikel konnte nicht geladen werden.');
      return;
    }
    const referenceId = item.Artikel_Nummer?.trim() || agentic?.Artikel_Nummer?.trim() || '';
    if (!referenceId) {
      logError('ItemDetail: Missing Artikel_Nummer for agentic close', undefined, { itemId });
      setAgenticError('Artikelnummer fehlt für den Abschluss.');
      return;
    }

    if (!agentic) {
      console.info('Agentic close requested without run data; upserting close record', {
        artikelNummer: referenceId
      });
    }

    const actor = await ensureUser();
    if (!actor) {
      try {
        await dialogService.alert({
          title: 'Aktion nicht möglich',
          message: 'Bitte zuerst oben den Benutzer setzen.'
        });
      } catch (error) {
        console.error('Failed to display agentic close user alert', error);
      }
      return;
    }

    // Abschliessen is the "skip the run and approve quickly" shortcut, so it always finalizes
    // as approved (Freigegeben) regardless of automation trigger signals. Reviewers who want to
    // reject based on those signals use the full Review checklist flow instead.
    const derivedDecision = 'approved' as const;

    const noteInput = await promptAgenticCloseNote();
    if (noteInput === null) {
      logger.warn?.('ItemDetail: User aborted agentic close flow', {
        itemId,
        artikelNummer: referenceId,
        derivedDecision
      });
      return;
    }

    logger.info?.('ItemDetail: Agentic close started', {
      itemId,
      artikelNummer: referenceId,
      derivedDecision
    });

    setAgenticActionPending(true);
    setAgenticReviewIntent(null);
    setAgenticError(null);

    try {
      const closeResult = await persistAgenticRunClose({
        artikelNummer: referenceId,
        actor,
        notes: noteInput,
        decision: derivedDecision,
        context: 'item detail close'
      });

      if (closeResult.ok) {
        if (closeResult.agentic) {
          setAgentic(closeResult.agentic);
        }
        logger.info?.('ItemDetail: Agentic close completed', {
          status: closeResult.status,
          derivedDecision
        });
        setAgenticError(null);
      } else {
        const fallbackMessage =
          closeResult.status === 404
            ? 'Kein KI Durchlauf gefunden.'
            : 'Ki-Suche konnte nicht abgeschlossen werden.';
        logger.error?.('ItemDetail: Agentic close request failed', {
          status: closeResult.status,
          derivedDecision,
          artikelNummer: referenceId
        });
        setAgenticError(closeResult.message ?? fallbackMessage);
      }
    } catch (err) {
      logError('Ki-Abschlussanfrage fehlgeschlagen', err, {
        referenceId,
        derivedDecision
      });
      setAgenticError('Ki-Suche konnte nicht abgeschlossen werden.');
    } finally {
      setAgenticActionPending(false);
    }
  }

  async function handleAgenticDelete() {
    if (!agentic) {
      console.warn('Agentic delete requested without run data');
      setAgenticError('Kein KI Durchlauf vorhanden.');
      return;
    }
    const referenceId = agentic.Artikel_Nummer?.trim() || item?.Artikel_Nummer?.trim() || '';
    if (!referenceId) {
      logError('ItemDetail: Missing Artikel_Nummer for agentic delete', undefined, { itemId });
      setAgenticError('Artikelnummer fehlt für die Löschung.');
      return;
    }

    const actor = await ensureUser();
    if (!actor) {
      try {
        await dialogService.alert({
          title: 'Aktion nicht möglich',
          message: 'Bitte zuerst oben den Benutzer setzen.'
        });
      } catch (error) {
        console.error('Failed to display agentic delete user alert', error);
      }
      return;
    }

    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'KI-Lauf löschen',
        message: 'Aktuellen KI-Lauf löschen und zurücksetzen?',
        confirmLabel: 'Löschen',
        cancelLabel: 'Zurück'
      });
    } catch (error) {
      console.error('Failed to confirm agentic deletion', error);
      return;
    }

    if (!confirmed) {
      return;
    }

    let secondConfirmation = false;
    try {
      secondConfirmation = await dialogService.confirm({
        title: 'Löschung bestätigen',
        message:
          'Der aktuelle KI-Lauf wird entfernt und auf "Nicht gestartet" gesetzt. Protokolle bleiben bestehen.',
        confirmLabel: 'Ja, löschen',
        cancelLabel: 'Abbrechen'
      });
    } catch (error) {
      console.error('Failed to confirm agentic deletion final step', error);
      return;
    }

    if (!secondConfirmation) {
      return;
    }

    setAgenticActionPending(true);
    setAgenticReviewIntent(null);
    setAgenticError(null);

    try {
      const deletionResult = await persistAgenticRunDeletion({
        artikelNummer: referenceId,
        actor,
        reason: 'User requested agentic run reset',
        context: 'item detail delete'
      });

      if (deletionResult.ok) {
        if (deletionResult.agentic) {
          console.info('Agentic run deleted; resetting state to not started', {
            artikelNummer: deletionResult.agentic.Artikel_Nummer,
            status: deletionResult.agentic.Status
          });
        }
        setAgentic(null);
        setAgenticError(null);
      } else {
        const deletionErrorMessage = deletionResult.reason === 'not-found'
          ? 'Kein KI Durchlauf gefunden.'
          : 'Ki-Lauf konnte nicht gelöscht werden.';
        setAgenticError(deletionErrorMessage);
      }
    } catch (err) {
      logError('Ki-Lauf-Löschung fehlgeschlagen', err, { referenceId });
      setAgenticError('Ki-Lauf konnte nicht gelöscht werden.');
    } finally {
      setAgenticActionPending(false);
    }
  }

  async function handleAgenticSearchLinkDelete(url: string) {
    const targetUrl = typeof url === 'string' ? url.trim() : '';
    if (!targetUrl) {
      return;
    }
    if (!agentic) {
      console.warn('Search link delete requested without run data');
      setAgenticError('Kein KI Durchlauf vorhanden.');
      return;
    }
    const referenceId = agentic.Artikel_Nummer?.trim() || item?.Artikel_Nummer?.trim() || '';
    if (!referenceId) {
      logError('ItemDetail: Missing Artikel_Nummer for search link delete', undefined, { itemId });
      setAgenticError('Artikelnummer fehlt für die Löschung.');
      return;
    }

    const actor = await ensureUser();
    if (!actor) {
      try {
        await dialogService.alert({
          title: 'Aktion nicht möglich',
          message: 'Bitte zuerst oben den Benutzer setzen.'
        });
      } catch (error) {
        console.error('Failed to display search link delete user alert', error);
      }
      return;
    }

    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'Suchergebnis entfernen',
        message: 'Diesen Link aus den gespeicherten Suchergebnissen entfernen? Er wird bei künftigen Läufen nicht mehr verwendet.',
        confirmLabel: 'Entfernen',
        cancelLabel: 'Abbrechen'
      });
    } catch (error) {
      console.error('Failed to confirm search link deletion', error);
      return;
    }
    if (!confirmed) {
      return;
    }

    setDeletingSearchLinkUrl(targetUrl);
    setAgenticError(null);
    try {
      const result = await persistAgenticSearchLinkDeletion({
        artikelNummer: referenceId,
        url: targetUrl,
        actor,
        context: 'item detail search-link delete'
      });

      if (result.ok) {
        // Backend returns the refreshed run with the pruned LastSearchLinksJson — swap it in so the
        // list re-renders without a full status refetch.
        if (result.agentic) {
          setAgentic(result.agentic);
        }
        setAgenticError(null);
      } else {
        const message = result.reason === 'not-found'
          ? 'Suchergebnis wurde nicht gefunden.'
          : 'Suchergebnis konnte nicht entfernt werden.';
        setAgenticError(message);
      }
    } catch (err) {
      logError('Suchergebnis-Löschung fehlgeschlagen', err, { referenceId, url: targetUrl });
      setAgenticError('Suchergebnis konnte nicht entfernt werden.');
    } finally {
      setDeletingSearchLinkUrl(null);
    }
  }

  const agenticStartHandler = !agenticHasRun ? handleAgenticStart : handleAgenticRestart;
  const agenticStatus = agenticStatusDisplay(agentic);
  const agenticIsInProgress = isAgenticRunInProgress(agentic);

  // TODO(agent): Confirm action placement after UX feedback on reference/instance sections.
  async function handleEdit() {
    if (!item) {
      return;
    }
    if (agenticIsInProgress) {
      logger.info?.('Blocking item edit because agentic run is active', {
        itemId: item.ItemUUID,
        status: agentic?.Status ?? null
      });
      try {
        await dialogService.alert({
          title: 'Bearbeiten nicht möglich',
          message: 'Während eines laufenden KI-Laufs kann der Artikel nicht bearbeitet werden.'
        });
      } catch (error) {
        console.error('Failed to display agentic edit block alert', error);
      }
      return;
    }
    setMobileShowDetail(false);
    navigate(`/items/${encodeURIComponent(item.ItemUUID)}/edit`);
  }

  // Delete the whole catalogue reference (tenant-admin only; the button is hidden otherwise). The
  // backend refuses while any instance still exists (409), so the operator removes instances first.
  async function handleDeleteReference() {
    if (!item) return;
    const artikelNummer = (item.Artikel_Nummer ?? '').trim();
    if (!artikelNummer) {
      await dialogService.alert({ title: 'Nicht möglich', message: 'Dieser Eintrag hat keine Artikelnummer.' }).catch(() => {});
      return;
    }
    const actor = await ensureUser();
    if (!actor) {
      await dialogService.alert({ title: 'Aktion nicht möglich', message: 'Bitte zuerst oben den Benutzer setzen.' }).catch(() => {});
      return;
    }
    const confirmed = await dialogService.confirm({
      title: 'Referenz löschen',
      message: `Die gesamte Katalog-Referenz ${artikelNummer} löschen? Das ist nur möglich, wenn keine Instanzen mehr existieren.`,
      confirmLabel: 'Löschen',
      cancelLabel: 'Zurück'
    }).catch(() => false);
    if (!confirmed) return;
    try {
      const res = await fetch(`/api/references/${encodeURIComponent(artikelNummer)}/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor, confirm: true })
      });
      if (res.ok) {
        navigate('/items');
        return;
      }
      const body = await res.json().catch(() => ({} as any));
      const message = res.status === 409
        ? `Referenz wird noch verwendet (${body.instanceCount ?? '?'} Instanz(en)). Bitte zuerst alle Instanzen entfernen.`
        : res.status === 403
          ? 'Referenzen löschen ist Organisations-Admins vorbehalten.'
          : (body.error || `Löschen fehlgeschlagen (HTTP ${res.status}).`);
      await dialogService.alert({ title: 'Referenz nicht gelöscht', message }).catch(() => {});
    } catch (err) {
      console.error('Delete reference failed', err);
      await dialogService.alert({ title: 'Fehler', message: 'Netzwerkfehler beim Löschen der Referenz.' }).catch(() => {});
    }
  }

  async function handleShopStatus() {
    if (!item) return;
    let shopValues: ShopStatusValues = { shopartikel: null, veröffentlicht: null, verkaufspreis: null };
    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'Shopstatus setzen',
        message: (
          <ShopStatusForm
            onChange={(values) => { shopValues = values; }}
            // Same gate as the list's "Shop Sync": the endpoint is super-admin only, so don't offer a button that 403s.
            onSyncNow={features.shopware && (readAdminToken() || identity.isPlatformAdmin)
              ? () => requestShopSync([item.ItemUUID])
              : undefined}
          />
        ),
        confirmLabel: 'Setzen',
        cancelLabel: 'Abbrechen'
      });
    } catch (err) {
      console.error('Failed to display shop status dialog', err);
      return;
    }
    if (!confirmed) return;
    const actor = await ensureUser();
    if (!actor) return;
    try {
      const response = await fetch('/api/items/bulk/update-ref', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemIds: [item.ItemUUID],
          shopartikel: shopValues.shopartikel,
          veröffentlicht: shopValues.veröffentlicht,
          verkaufspreis: shopValues.verkaufspreis,
          ...(typeof shopValues.mietware === 'boolean' ? { mietware: shopValues.mietware } : {}),
          actor,
          confirm: true,
        })
      });
      if (!response.ok) {
        const msg = await response.text().catch(() => response.statusText);
        console.error('Failed to update shop status', { status: response.status, msg });
      }
      await load({ showSpinner: false });
    } catch (err) {
      console.error('Failed to update shop status', err);
    }
  }

  // TODO(agent): Revisit bulk add action copy once inline stock adjustments are validated by UX.
  async function handleAddItem() {
    if (!item) {
      return;
    }
    const actor = await ensureUser();
    if (!actor) {
      try {
        await dialogService.alert({
          title: 'Aktion nicht möglich',
          message: 'Bitte zuerst oben den Benutzer setzen.'
        });
      } catch (error) {
        logError('ItemDetail: Failed to display add-item user alert', error, {
          itemId: item.ItemUUID
        });
      }
      return;
    }

    try {
      const res = await fetch(`/api/items/${encodeURIComponent(item.ItemUUID)}/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor })
      });
      if (!res.ok) {
        logError('ItemDetail: Failed to add item stock', null, {
          itemId: item.ItemUUID,
          actor,
          status: res.status
        });
        return;
      }
      let payload: { quantity?: number; boxId?: string; warning?: string } = {};
      try {
        payload = await res.json();
      } catch (error) {
        logError('ItemDetail: Failed to parse add-item response', error, {
          itemId: item.ItemUUID,
          actor
        });
      }
      const nextQuantity = typeof payload.quantity === 'number' ? payload.quantity : item.Auf_Lager;
      const nextBoxId = typeof payload.boxId === 'string' ? payload.boxId : item.BoxID;
      setItem({ ...item, Auf_Lager: nextQuantity, BoxID: nextBoxId });
      if (typeof payload.warning === 'string' && payload.warning) {
        try {
          await dialogService.alert({ title: 'Hinweis', message: payload.warning });
        } catch (alertErr) {
          logError('ItemDetail: Failed to display unplaced items warning', alertErr, { itemId: item.ItemUUID });
        }
      }
      logger.info?.('ItemDetail: Item stock added', {
        itemId: item.ItemUUID,
        actor,
        quantity: nextQuantity
      });
    } catch (error) {
      logError('ItemDetail: Add item failed', error, {
        itemId: item.ItemUUID,
        actor
      });
    }
  }

  const resolvedQuantityEinheit = item ? resolveQuantityEinheit(item.Einheit, item.ItemUUID) : null;
  const isBulkItem = resolvedQuantityEinheit === ItemEinheit.Menge;
  const isOutOfStock = !!item
    && !isBulkItem
    && (typeof item.Auf_Lager === 'number' ? item.Auf_Lager : 0) <= 0;

  async function handleRemoveItem(choice: RemovalChoice) {
    if (!item) return;
    const actor = await ensureUser();
    if (!actor) {
      try { await dialogService.alert({ title: 'Aktion nicht möglich', message: 'Bitte zuerst oben den Benutzer setzen.' }); }
      catch (error) { console.error('Failed to display remove alert', error); }
      return;
    }
    // Warn if unextracted spare parts will be cascade-deleted with this instance ("Falsch erfasst" keeps them)
    if (!isBulkItem && choice.reason !== REMOVAL_REASON_WRONG_ENTRY) {
      try {
        const partsRes = await fetch(`/api/items/${encodeURIComponent(item.ItemUUID)}/spare-parts`);
        if (partsRes.ok) {
          const partsData = await partsRes.json();
          const unextracted: any[] = (partsData.spareParts ?? []).filter((p: any) => p.BoxID == null);
          if (unextracted.length > 0) {
            const confirmed = await dialogService.confirm({
              title: 'Katalogisierte Bauteile vorhanden',
              message: `${unextracted.length} katalogisierte Bauteile (noch nicht entnommen) werden ebenfalls gelöscht. Fortfahren?`
            }).catch(() => false);
            if (!confirmed) return;
          }
        }
      } catch { /* proceed silently on network error */ }
    }
    try {
      const res = await fetch(`/api/items/${encodeURIComponent(item.ItemUUID)}/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor, reason: choice.reason, note: choice.note })
      });
      if (res.ok) {
        const j = await res.json();
        logger.info?.('Item entnommen', { itemId: item.ItemUUID, quantity: j.quantity, boxId: j.boxId, reason: choice.reason, deleted: j.deleted });
        if (j.deleted) {
          // "Falsch erfasst" deleted the instance — there is nothing left to show on this page.
          navigate('/items');
          return;
        }
        await load({ showSpinner: false });
      } else {
        console.error('Failed to remove item', res.status);
        const body = await res.json().catch(() => ({} as { error?: string }));
        await dialogService.alert({ title: 'Entnahme fehlgeschlagen', message: body.error || `HTTP ${res.status}` }).catch(() => {});
      }
    } catch (err) {
      console.error('Entnahme fehlgeschlagen', err);
    }
  }

  async function handleRelationChanged() {
    if (!item) return;
    setConnectedAccessories([]);
    setConnectedToDevices([]);
    setCompatibleAccessoryRefs([]);
    setCompatibleParentRefs([]);
    try {
      const res = await fetch(`/api/items/${encodeURIComponent(item.ItemUUID)}`);
      if (res.ok) {
        const d: any = await res.json();
        setConnectedAccessories(Array.isArray(d.connectedAccessories) ? d.connectedAccessories : []);
        setConnectedToDevices(Array.isArray(d.connectedToDevices) ? d.connectedToDevices : []);
        setCompatibleAccessoryRefs(Array.isArray(d.compatibleAccessoryRefs) ? d.compatibleAccessoryRefs : []);
        setCompatibleParentRefs(Array.isArray(d.compatibleParentRefs) ? d.compatibleParentRefs : []);
      }
    } catch { /* noop */ }
  }


  // Always render in tab mode; default to 'reference' if no tab is set in the URL.
  if (item) {
    const agenticCardProps = {
      status: agenticStatus,
      rows: agenticRows,
      actionPending: agenticActionPending,
      reviewIntent: agenticReviewIntent,
      error: agenticError,
      needsReview: agenticNeedsReview,
      searchTerm: agenticSearchTerm,
      searchTermError: agenticSearchError,
      onSearchTermChange: handleAgenticSearchTermChange,
      canCancel: agenticCanCancel,
      canClose: agenticCanClose,
      canStart: agenticCanStart,
      canRestart: agenticCanRestart,
      canDelete: agenticCanDelete,
      startLabel: agenticStartLabel,
      isInProgress: agenticIsInProgress,
      onStart: agenticCanStart ? agenticStartHandler : undefined,
      onRestart: handleAgenticRestart,
      onReview: handleAgenticReview,
      onCancel: handleAgenticCancel,
      onClose: agenticCanClose ? handleAgenticClose : undefined,
      onDelete: agenticCanDelete ? handleAgenticDelete : undefined,
    };

    const handleReviewWizardResolve = (result: AgenticReviewWizardResult | null) => {
      try { reviewWizardModalState?.resolve(result); }
      catch (error) { logError('ItemDetail: Failed to resolve review wizard', error, { itemId }); }
      finally { setReviewWizardModalState(null); }
    };

    let tabContent: React.ReactNode;
    switch (resolveTab(activeTab, 'instance', ITEM_TAB_FEATURES, features)) {
      case 'reference':
        tabContent = (
          <ItemReferenceTab
            item={item}
            referenceDetailRows={referenceDetailRows}
            connectedToDevices={connectedToDevices}
            compatibleParentRefs={compatibleParentRefs}
            onEdit={permissions.canEditReference ? () => void handleEdit() : undefined}
            onShopStatus={permissions.canEditReference ? () => void handleShopStatus() : undefined}
            onDelete={permissions.canDeleteReference ? () => void handleDeleteReference() : undefined}
          />
        );
        break;
      case 'ki':
      case 'review':
        tabContent = (
          <ItemKiTab
            agenticCardProps={agenticCardProps}
            priceSuggestionPanel={item?.Artikel_Nummer ? (
              <PriceSuggestionPanel
                artikelNummer={item.Artikel_Nummer}
                run={agentic}
                currentPrice={item.Verkaufspreis}
                canEdit={permissions.canEditReference}
                onChanged={() => load({ showSpinner: false })}
              />
            ) : null}
            findings={agenticFindings}
            onFixFinding={handleFixFinding}
            dataQuality={agenticDataQuality}
            verdict={agenticVerdict}
            transcriptUrl={agentic?.TranscriptUrl ?? null}
            reviewWizardState={reviewWizardModalState?.data ?? null}
            onReviewWizardResolve={handleReviewWizardResolve}
            reworkFieldOptions={reworkFieldOptions}
            onReworkSubmit={handleReworkSubmit}
            canClose={agenticCanClose}
            onClose={agenticCanClose ? handleAgenticClose : undefined}
            canDelete={agenticCanDelete}
            onDelete={agenticCanDelete ? handleAgenticDelete : undefined}
            actionPending={agenticActionPending}
            snapshotArtikelNummer={item?.Artikel_Nummer ?? null}
            snapshotCurrentFields={snapshotCurrentFields}
            onSnapshotRestored={() => { void load({ showSpinner: false }); }}
          />
        );
        break;
      case 'instance':
        tabContent = (
          <ItemInstanceTab
            item={item}
            instanceDetailRows={instanceDetailRows}
            instanceSpecRows={instanceSpecRows}
            instanceRows={instanceRows}
            isBulkItem={isBulkItem}
            isOutOfStock={isOutOfStock}
            skippedInstanceCount={skippedInstanceCount}
            showRelocate={showRelocate}
            relocateCardRef={relocateCardRef}
            showEditInstance={showEditInstance}
            showQualityReview={showQualityReview}
            canEdit={permissions.canEditItem}
            onAddItem={handleAddItem}
            onRemoveItem={handleRemoveItem}
            onRelocate={() => setShowRelocate(true)}
            onEditInstance={() => setShowEditInstance(true)}
            onQualityReview={() => setShowQualityReview(true)}
            onInstanceNavigation={(id) => void handleInstanceNavigation(id)}
            onRelocated={() => { setShowRelocate(false); void load({ showSpinner: false }); }}
            onInstanceSaved={() => { setShowEditInstance(false); void load({ showSpinner: false }); }}
            onQualityReviewDone={() => { setShowQualityReview(false); void load({ showSpinner: false }); }}
          />
        );
        break;
      case 'images':
        tabContent = (
          <ItemImagesTab
            item={item}
            mediaAssets={mediaAssets}
            mediaFileInputRef={mediaFileInputRef}
            onAdd={permissions.canEditReference ? handleMediaAdd : undefined}
            onCapture={permissions.canEditReference ? handleMediaCapture : undefined}
            onRemove={permissions.canEditReference ? handleMediaRemove : undefined}
            onFileChange={handleMediaFileChange}
          />
        );
        break;
      case 'attachments':
        tabContent = (
          <ItemAttachmentsTab
            itemUUID={item.ItemUUID}
            attachments={attachments}
            onChanged={setAttachments}
            artikelNummer={item.Artikel_Nummer ?? null}
            serialNumber={item.SerialNumber ?? null}
            macAddress={item.MacAddress ?? null}
            ean={item.EAN ?? null}
            readOnly={!permissions.canEditItem}
          />
        );
        break;
      case 'accessories':
        tabContent = (
          <ItemAccessoriesTab
            item={item}
            connectedAccessories={connectedAccessories}
            connectedToDevices={connectedToDevices}
            compatibleAccessoryRefs={compatibleAccessoryRefs}
            compatibleParentRefs={compatibleParentRefs}
            onRelationChanged={() => void handleRelationChanged()}
            canEditItem={permissions.canEditItem}
            canEditReference={permissions.canEditReference}
          />
        );
        break;
      case 'events':
        tabContent = <ItemEventsTab events={events} />;
        break;
      case 'markierung':
        tabContent = <ItemMarkierungTab itemUUID={item.ItemUUID} />;
        break;
      default:
        tabContent = (
          <ItemReferenceTab
            item={item}
            referenceDetailRows={referenceDetailRows}
            connectedToDevices={connectedToDevices}
            compatibleParentRefs={compatibleParentRefs}
            onEdit={permissions.canEditReference ? () => void handleEdit() : undefined}
            onShopStatus={permissions.canEditReference ? () => void handleShopStatus() : undefined}
          />
        );
    }

    return (
      <>
        {identity.isViewer && <PurchaseRequestButton item={item} />}
        <DetailTabBar agenticNeedsReview={agenticNeedsReview} isMarked={isMarked(item.ItemUUID)} />
        <div className="panel-tab-body">{tabContent}</div>
      </>
    );
  }


  return null;
}
