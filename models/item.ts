// TODO(agent): Track Langtext payload migration and remove legacy fallback types when safe.
// TODO(agent): Remove ImageNames serialization once assets migrate to dedicated tables.
// TODO(agentic-status-model): Consider splitting agentic metadata into a dedicated view model to avoid bloating Item shape.
// TODO(agent): Confirm Einheit alias coverage after Mix -> Menge rename once legacy payloads are audited.
// TODO(quality-metadata): Align Quality field naming with ERP schema once upstream attributes are finalised.
// TODO(reference-only-edit): Revalidate reference-only edit payload expectations against item_refs when schemas shift.
import type { AgenticRunStatus } from './agentic-statuses';
import type { QualityAssessment, QualityValue } from './quality';
import type { InstancePriceSource } from './pricing';
export enum ItemEinheit {
  Stk = 'Stk',
  Menge = 'Menge'
}

export const ITEM_EINHEIT_VALUES = Object.freeze([ItemEinheit.Stk, ItemEinheit.Menge] as const);

const LEGACY_EINHEIT_ALIASES = new Map<string, ItemEinheit>([
  ['stk', ItemEinheit.Stk],
  ['stück', ItemEinheit.Stk],
  ['stueck', ItemEinheit.Stk],
  ['menge', ItemEinheit.Menge],
  ['mix', ItemEinheit.Menge],
]);

// TODO(agent): Ensure callers normalize user-input Einheit values before using this strict guard.
export function isItemEinheit(value: unknown): value is ItemEinheit {
  if (typeof value !== 'string') {
    return false;
  }
  return (ITEM_EINHEIT_VALUES as readonly string[]).includes(value);
}

export function normalizeItemEinheit(value: unknown): ItemEinheit | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (isItemEinheit(trimmed)) {
    return trimmed;
  }
  const normalizedKey = trimmed.toLowerCase();
  return LEGACY_EINHEIT_ALIASES.get(normalizedKey) ?? null;
}

export interface ItemInstance {
  ItemUUID: string;
  Artikel_Nummer?: string | null;
  BoxID: string | null;
  // Item instances always include Location (null when unset) to keep placement contracts consistent.
  Location: string | null;
  // TODO(agent): Confirm ShelfLabel is provided for list responses once shelf joins ship everywhere.
  ShelfLabel?: string | null;
  UpdatedAt: Date;
  Datum_erfasst?: Date;
  // For Einheit Stk this should be 1 per instance; grouped UI summaries rely on instance counts instead of Auf_Lager.
  // TODO(agent): Reconfirm multi-instance creation preserves Auf_Lager=1 per instance after import-item changes.
  // TODO(agent): Keep Auf_Lager semantics aligned with import/create flows as unit handling evolves.
  // For Einheit=Menge (Mix), Auf_Lager stores the total bulk quantity.
  // For Einheit=Stk, each persisted instance uses Auf_Lager=1 and quantity displays should use grouped counts.
  Auf_Lager?: number;
  ShopwareVariantId?: string | null;
  // Shop order this unit is reserved for (set by the shop-order poller; stays after the sale as the link).
  ShopOrderNumber?: string | null;
  SerialNumber?: string | null;
  MacAddress?: string | null;
  // Per-instance specs derived from quality review (stored separately from shared reference Langtext).
  InstanceSpecs?: LangtextPayload | string | null;
  // Importers normalize Langtext "Qualität" labels into this numeric grade (nullable when unknown).
  // TODO(item-create): Keep creation payload expectations for Quality/Auf_Lager aligned across frontend and import flows.
  Quality?: QualityValue;
  QualityAssessment?: QualityAssessment | null;
  // Percentage quality range (fractions 0–1) incl. in-device parts; null = nothing weighted (models/quality-score.ts).
  QualityScoreMin?: number | null;
  QualityScoreMax?: number | null;
  // Grade set by hand (instance edit / spare donor); derived again after the next assessment.
  QualityManual?: boolean;
  // Fixed price for this unit; null = base price × grade factor (models/pricing.ts).
  PreisOverride?: number | null;
  // Read-only, computed by the API from base price + grade + override (models/pricing.ts).
  InstancePrice?: number | null;
  InstancePriceSource?: InstancePriceSource;
  // Subcategory the item is assessed with: the reference's, else the slot it sits in (article-less parts).
  EffectiveSubCategory?: number | null;
  // Numbers of the parts inside this device, or its own once removed; sent by the list and the search.
  PartNumbers?: string[] | null;
  // Owning tenant for private-logistics isolation (docs/PLANNING_TENANCY.md Phase 2). Nullable:
  // legacy rows and single-tenant deployments leave it null; stamped on create from ctx.tenant.
  TenantId?: string | null;
  // Set by the server when another org owns the item: Location/ShelfLabel hold the owner org's name,
  // BoxID is empty (tenancy Phase 3b).
  LocationRedacted?: boolean;
}

// TODO(langtext-contract): Remove legacy string fallback from ItemRef.Langtext once all callers consume structured payloads.
export type LangtextPayloadValue = string | string[];
export type LangtextPayload = Record<string, LangtextPayloadValue>;
// TODO(agentic-spezifikationen): Remove legacy string payload support after agentic extraction boundaries fully normalize to this canonical object type.
export type CanonicalSpezifikationenPayload = LangtextPayload;

export interface ItemRef {
  Artikel_Nummer: string;
  // TODO(agentic-search-term): Confirm Suchbegriff defaults stay aligned with agentic search workflows.
  // TODO(agentic-search-term): Revisit Suchbegriff persistence expectations after UI hydration changes.
  // TODO(search-suchbegriff): Keep Suchbegriff included in search projections/scoring when queries change.
  Suchbegriff?: string;
  Grafikname?: string;
  ImageNames?: string | null;
  Artikelbeschreibung?: string;
  Verkaufspreis?: number | null;
  Kurzbeschreibung?: string;
  Langtext?: string | LangtextPayload;
  Hersteller?: string;
  Länge_mm?: number;
  Breite_mm?: number;
  Höhe_mm?: number;
  Gewicht_kg?: number;
  Hauptkategorien_A?: number;
  Unterkategorien_A?: number;
  Hauptkategorien_B?: number;
  Unterkategorien_B?: number;
  Veröffentlicht_Status?: boolean | string;
  Shopartikel?: number;
  // Rental item: published to Shopware as the "rental" tag (models/shop-tags.ts); still buyable.
  Mietware?: boolean;
  Artikeltyp?: string;
  Einheit?: ItemEinheit;
  EntityType?: string;
  EAN?: string | null;
  ShopwareProductId?: string | null;
  LastSyncedAt?: string | null;
  // Importers normalize Langtext "Qualität" labels into this numeric grade (nullable when unknown).
  Quality?: QualityValue;
}

export type ItemReferenceEdit = ItemRef;

// TODO(agent): Verify Item metadata typing whenever export/import parity requirements evolve.
// TODO(agentic-runs): Reconfirm AgenticStatus/ReviewState remain reference-scoped when item instances are missing.
export type Item = ItemInstance & Partial<ItemRef> & {
  AgenticStatus?: AgenticRunStatus | null;
  AgenticReviewState?: string | null;
  // Timestamp of the most recent agentic run attempt (agentic_runs.LastAttemptAt); null when never run.
  AgenticLastRunAt?: string | null;
  // Ladder pricing state of the ref's run (agentic_runs.PriceState); 'suggested' = a price waits for confirmation.
  PriceState?: string | null;
  /** Derived from relation tables: 'connected' = instance relation exists, 'available' = ref-level compatibility only */
  ZubehoerMode?: 'connected' | 'available' | null;
  /** UUID of the parent item if this item is stored as an accessory of another item */
  ParentItemUUID?: string | null;
};

export interface GroupedItemSummary {
  Artikel_Nummer: string | null;
  Quality: QualityValue;
  BoxID: string | null;
  Location: string | null;
  ShelfLabel?: string | null;
  Category?: string | null;
  count: number;
  representativeItemId: string | null;
}
