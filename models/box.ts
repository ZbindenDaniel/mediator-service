// Box ID prefixes: B- boxes, S- shelves, U- unkatalogisiert (packed boxes described only by free text).
export const UNKATALOGISIERT_PREFIX = 'U-';

export function isUnkatalogisiertBoxId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.trim().toUpperCase().startsWith(UNKATALOGISIERT_PREFIX);
}

export interface Box {
  // BoxID format: boxes use B-DDMMYY-####, unkatalogisiert U-DDMMYY-####, shelves S-<location>-<floor>-<index>.
  BoxID: string;
  // TODO(agent): Validate LocationId/Label naming alignment once downstream clients migrate off legacy Standort mappings.
  // TODO(agent): Confirm ShelfLabel stays aligned with shelf label joins for list endpoints.
  // LocationId is always present (null when unset) for placement-aware clients.
  LocationId: string | null;
  Label?: string | null;
  ShelfLabel?: string | null;
  CreatedAt?: string | null;
  Notes?: string | null;
  PlacedBy?: string | null;
  PlacedAt?: string | null;
  // TODO(agent): Evaluate whether multiple box photos should be supported once UX requirements expand beyond a single preview.
  PhotoPath?: string | null;
  // Shelf marker colour as #rrggbb (null = default accent). Only set for S- shelves today.
  Color?: string | null;
  // ISO timestamp of the last completed inventory check (Einscannen → Abschliessen); null = never.
  LastInventoryDate?: string | null;
  // Derived by GET /api/boxes from INVENTORY_CYCLE_DAYS (models/inventory.ts); not stored.
  InventoryPending?: boolean;
  UpdatedAt: string;
  // Optional aggregate count projected by list queries for box list summaries.
  ItemCount?: number | null;
  // Optional aggregate weight (kg) projected by list queries for box list summaries.
  TotalWeightKg?: number | null;
  // Count of child boxes (non-null only for shelf rows in list queries).
  BoxCount?: number | null;
  // Owning tenant for private-logistics isolation (docs/PLANNING_TENANCY.md Phase 2). Nullable:
  // legacy rows and single-tenant deployments leave it null; stamped on create from ctx.tenant.
  TenantId?: string | null;
}
