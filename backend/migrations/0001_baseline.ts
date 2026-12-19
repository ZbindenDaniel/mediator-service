// Baseline: the schema exactly as initDb() built it before the migration runner (docs-infra #1107).
// Every statement is idempotent (IF NOT EXISTS / guarded DO blocks), so on a database that already ran
// the old initDb this applies as a no-op and is simply recorded. NEVER edit this file: its checksum is
// stored in schema_migrations, and a changed checksum stops startup. Schema changes go in a new migration.
import type { Migration } from './types';

const sql = `
CREATE TABLE IF NOT EXISTS boxes (
  "BoxID"      TEXT PRIMARY KEY,
  "LocationId" TEXT,
  "Label"      TEXT,
  "CreatedAt"  TEXT,
  "Notes"      TEXT,
  "PhotoPath"  TEXT,
  "PlacedBy"   TEXT,
  "PlacedAt"   TEXT,
  "UpdatedAt"  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS label_queue (
  "Id"        SERIAL PRIMARY KEY,
  "ItemUUID"  TEXT NOT NULL,
  "CreatedAt" TEXT NOT NULL,
  "Status"    TEXT NOT NULL DEFAULT 'Queued',
  "Error"     TEXT,
  "ClaimedAt" TEXT
);
ALTER TABLE label_queue ADD COLUMN IF NOT EXISTS "ClaimedAt" TEXT;

CREATE TABLE IF NOT EXISTS events (
  "Id"         SERIAL PRIMARY KEY,
  "CreatedAt"  TEXT NOT NULL,
  "Actor"      TEXT,
  "EntityType" TEXT NOT NULL,
  "EntityId"   TEXT NOT NULL,
  "Event"      TEXT NOT NULL,
  "Level"      TEXT NOT NULL DEFAULT 'Information',
  "Meta"       TEXT
);

CREATE TABLE IF NOT EXISTS shopware_sync_queue (
  "Id"            SERIAL PRIMARY KEY,
  "CorrelationId" TEXT NOT NULL,
  "JobType"       TEXT NOT NULL,
  "Payload"       TEXT NOT NULL,
  "Status"        TEXT NOT NULL DEFAULT 'queued',
  "RetryCount"    INTEGER NOT NULL DEFAULT 0,
  "LastError"     TEXT,
  "LastAttemptAt" TEXT,
  "NextAttemptAt" TEXT,
  "CreatedAt"     TEXT NOT NULL,
  "UpdatedAt"     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shopware_sync_queue_status ON shopware_sync_queue("Status");
CREATE INDEX IF NOT EXISTS idx_shopware_sync_queue_status_attempt
  ON shopware_sync_queue ("Status", COALESCE("NextAttemptAt", '1970-01-01'), "Id");
CREATE INDEX IF NOT EXISTS idx_shopware_sync_queue_correlation
  ON shopware_sync_queue ("CorrelationId");

CREATE TABLE IF NOT EXISTS item_refs (
  "Artikel_Nummer"    TEXT PRIMARY KEY,
  "Suchbegriff"       TEXT,
  "Grafikname"        TEXT,
  "ImageNames"        TEXT,
  "Artikelbeschreibung" TEXT,
  "Verkaufspreis"     REAL,
  "Kurzbeschreibung"  TEXT,
  "Langtext"          TEXT,
  "Hersteller"        TEXT,
  "Länge_mm"          INTEGER,
  "Breite_mm"         INTEGER,
  "Höhe_mm"           INTEGER,
  "Gewicht_kg"        REAL,
  "Hauptkategorien_A" TEXT,
  "Unterkategorien_A" TEXT,
  "Hauptkategorien_B" TEXT,
  "Unterkategorien_B" TEXT,
  "Veröffentlicht_Status" TEXT,
  "Quality"           INTEGER DEFAULT NULL,
  "Shopartikel"       INTEGER,
  "Artikeltyp"        TEXT,
  "Einheit"           TEXT,
  "EntityType"        TEXT,
  "EAN"               TEXT,
  "ShopwareProductId" TEXT
);

CREATE TABLE IF NOT EXISTS items (
  "ItemUUID"         TEXT PRIMARY KEY,
  "Artikel_Nummer"   TEXT REFERENCES item_refs("Artikel_Nummer") ON DELETE SET NULL ON UPDATE CASCADE,
  "BoxID"            TEXT REFERENCES boxes("BoxID") ON DELETE SET NULL ON UPDATE CASCADE,
  "Location"         TEXT,
  "UpdatedAt"        TEXT NOT NULL,
  "Datum_erfasst"    TEXT,
  "Auf_Lager"        INTEGER,
  "Quality"          INTEGER DEFAULT NULL,
  "ShopwareVariantId" TEXT,
  "SerialNumber"     TEXT,
  "MacAddress"       TEXT,
  "QualityId"        INTEGER,
  "InstanceSpecs"    TEXT
);

CREATE INDEX IF NOT EXISTS idx_items_mat ON items("Artikel_Nummer");
CREATE INDEX IF NOT EXISTS idx_items_box ON items("BoxID");

CREATE TABLE IF NOT EXISTS quality_assessments (
  "id"               SERIAL PRIMARY KEY,
  "tag"              TEXT NOT NULL CHECK("tag" IN ('Ersatzteil','Upcycling','Ok','Gut','Neuwertig')),
  "value"            INTEGER NOT NULL CHECK("value" BETWEEN 1 AND 5),
  "is_complete"      INTEGER,
  "has_defects"      INTEGER,
  "is_functional"    INTEGER,
  "notes"            TEXT,
  "reviewed_at"      TEXT NOT NULL,
  "reviewed_by"      TEXT NOT NULL,
  "responses"        TEXT,
  "contract_version" TEXT,
  "derived_specs"    TEXT
);

CREATE TABLE IF NOT EXISTS box_stubs (
  "Id"               TEXT PRIMARY KEY,
  "ShelfId"          TEXT NOT NULL REFERENCES boxes("BoxID"),
  "Description"      TEXT NOT NULL,
  "NumberLooseItems" INTEGER NOT NULL DEFAULT 0,
  "NumberLooseBoxes" INTEGER NOT NULL DEFAULT 0,
  "CreatedAt"        TEXT NOT NULL,
  "CreatedBy"        TEXT NOT NULL,
  "IsActive"         INTEGER NOT NULL DEFAULT 1,
  "Notes"            TEXT
);

CREATE INDEX IF NOT EXISTS idx_box_stubs_shelf ON box_stubs("ShelfId");
CREATE INDEX IF NOT EXISTS idx_box_stubs_active ON box_stubs("IsActive") WHERE "IsActive" = 1;

CREATE TABLE IF NOT EXISTS item_ref_relations (
  "Id"                   SERIAL PRIMARY KEY,
  "ParentArtikel_Nummer" TEXT NOT NULL,
  "ChildArtikel_Nummer"  TEXT NOT NULL,
  "RelationType"         TEXT NOT NULL DEFAULT 'Zubehör',
  "Notes"                TEXT,
  "CreatedAt"            TEXT NOT NULL,
  UNIQUE ("ParentArtikel_Nummer", "ChildArtikel_Nummer")
);

CREATE INDEX IF NOT EXISTS idx_item_ref_relations_parent ON item_ref_relations("ParentArtikel_Nummer");
CREATE INDEX IF NOT EXISTS idx_item_ref_relations_child  ON item_ref_relations("ChildArtikel_Nummer");

CREATE TABLE IF NOT EXISTS item_relations (
  "Id"             SERIAL PRIMARY KEY,
  "ParentItemUUID" TEXT NOT NULL,
  "ChildItemUUID"  TEXT NOT NULL,
  "RelationType"   TEXT NOT NULL DEFAULT 'Zubehör',
  "Notes"          TEXT,
  "CreatedAt"      TEXT NOT NULL,
  "UpdatedAt"      TEXT NOT NULL,
  UNIQUE ("ParentItemUUID", "ChildItemUUID")
);

CREATE INDEX IF NOT EXISTS idx_item_relations_parent ON item_relations("ParentItemUUID");
CREATE INDEX IF NOT EXISTS idx_item_relations_child  ON item_relations("ChildItemUUID");

CREATE TABLE IF NOT EXISTS item_attachments (
  "Id"             SERIAL PRIMARY KEY,
  "ItemUUID"       TEXT NOT NULL,
  "FileName"       TEXT NOT NULL,
  "FilePath"       TEXT NOT NULL,
  "MimeType"       TEXT,
  "Label"          TEXT,
  "FileSize"       INTEGER,
  "CreatedAt"      TEXT NOT NULL,
  "Scope"          TEXT NOT NULL DEFAULT 'instance',
  "Artikel_Nummer" TEXT
);

CREATE INDEX IF NOT EXISTS idx_item_attachments_item ON item_attachments("ItemUUID");
-- NB: the index on "Artikel_Nummer" is created in the additive-migration batch below,
-- after the ALTER that adds that column — creating it here would abort initDb on any
-- pre-existing DB whose item_attachments table predates the column (CREATE TABLE IF NOT
-- EXISTS is a no-op there, so the column would still be missing at this point).

CREATE TABLE IF NOT EXISTS agentic_runs (
  "Id"                 SERIAL PRIMARY KEY,
  "Artikel_Nummer"     TEXT NOT NULL UNIQUE REFERENCES item_refs("Artikel_Nummer") ON DELETE CASCADE ON UPDATE CASCADE,
  "SearchQuery"        TEXT,
  "LastSearchLinksJson" TEXT,
  "Status"             TEXT NOT NULL,
  "LastModified"       TEXT NOT NULL,
  "ReviewState"        TEXT NOT NULL DEFAULT 'not_required',
  "ReviewedBy"         TEXT,
  "LastReviewDecision" TEXT,
  "LastReviewNotes"    TEXT,
  "RetryCount"         INTEGER NOT NULL DEFAULT 0,
  "NextRetryAt"        TEXT,
  "LastError"          TEXT,
  "LastAttemptAt"      TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agentic_runs_artikel_nummer ON agentic_runs("Artikel_Nummer");

CREATE TABLE IF NOT EXISTS agentic_request_logs (
  "UUID"                  TEXT PRIMARY KEY,
  "Search"                TEXT,
  "Status"                TEXT,
  "Error"                 TEXT,
  "CreatedAt"             TEXT NOT NULL,
  "UpdatedAt"             TEXT NOT NULL,
  "NotifiedAt"            TEXT,
  "LastNotificationError" TEXT,
  "PayloadJson"           TEXT
);

CREATE INDEX IF NOT EXISTS idx_agentic_request_logs_status ON agentic_request_logs("Status");

CREATE TABLE IF NOT EXISTS agentic_run_review_history (
  "Id"             SERIAL PRIMARY KEY,
  "Artikel_Nummer" TEXT NOT NULL REFERENCES item_refs("Artikel_Nummer") ON DELETE CASCADE ON UPDATE CASCADE,
  "Status"         TEXT NOT NULL,
  "ReviewState"    TEXT NOT NULL,
  "ReviewDecision" TEXT,
  "ReviewNotes"    TEXT,
  "ReviewMetadata" TEXT,
  "ReviewedBy"     TEXT,
  "RecordedAt"     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agentic_run_review_history_artikel_nummer_recorded_at
  ON agentic_run_review_history ("Artikel_Nummer", "RecordedAt", "Id");

-- Versioned history of an item's AI-enriched state: one row captured just before a run/rework mutates
-- the item (plus non-destructive restore rows). Powers the KI-tab diff + restore. Retention keeps the
-- last 4 per item plus the most recent approved-state snapshot (see pruneAgenticRunSnapshots).
CREATE TABLE IF NOT EXISTS agentic_run_snapshots (
  "Id"                  SERIAL PRIMARY KEY,
  "Artikel_Nummer"      TEXT NOT NULL REFERENCES item_refs("Artikel_Nummer") ON DELETE CASCADE ON UPDATE CASCADE,
  "RunId"               INTEGER,
  "CreatedAt"           TEXT NOT NULL,
  "Reason"              TEXT NOT NULL,
  "CapturedReviewState" TEXT,
  "Actor"               TEXT,
  "TriggerReason"       TEXT,
  "SchemaVersion"       INTEGER NOT NULL DEFAULT 1,
  "FieldsJson"          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agentic_run_snapshots_artikel_created
  ON agentic_run_snapshots ("Artikel_Nummer", "CreatedAt", "Id");

CREATE TABLE IF NOT EXISTS user_item_marks (
  "Username"  TEXT NOT NULL,
  "ItemUUID"  TEXT NOT NULL,
  "CreatedAt" TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
  "Note"      TEXT,
  PRIMARY KEY ("Username", "ItemUUID"),
  FOREIGN KEY ("ItemUUID") REFERENCES items("ItemUUID") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_item_marks_username ON user_item_marks("Username");

CREATE TABLE IF NOT EXISTS system_settings (
  "key"   TEXT PRIMARY KEY,
  "value" TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS printer_queues (
  name        TEXT PRIMARY KEY,
  device_uri  TEXT NOT NULL DEFAULT '',
  ppd_model   TEXT NOT NULL DEFAULT '',
  media       TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Category taxonomy as runtime data (seeded from config/taxonomy.seed.json on first
-- boot; editable thereafter). See docs/PLANNING_TAXONOMY_EXTERNALIZATION.md (Phase 3).
CREATE TABLE IF NOT EXISTS taxonomy_categories (
  code           INTEGER PRIMARY KEY,
  label_internal TEXT NOT NULL,
  label_external TEXT NOT NULL,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  active         BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS taxonomy_subcategories (
  code                    INTEGER PRIMARY KEY,
  parent_code             INTEGER NOT NULL REFERENCES taxonomy_categories(code) ON DELETE CASCADE ON UPDATE CASCADE,
  label_internal          TEXT NOT NULL,
  label_external          TEXT NOT NULL,
  sort_order              INTEGER NOT NULL DEFAULT 0,
  active                  BOOLEAN NOT NULL DEFAULT TRUE,
  categorizer_description TEXT,
  intake_enabled          BOOLEAN NOT NULL DEFAULT FALSE,
  intake_label            TEXT,
  intake_sort_order       INTEGER,
  aliases                 TEXT
);
CREATE INDEX IF NOT EXISTS idx_taxonomy_subcategories_parent ON taxonomy_subcategories(parent_code);
-- Additive column migrations (were idempotent re-runs on every boot before the runner)
ALTER TABLE item_refs ADD COLUMN IF NOT EXISTS "LastSyncedAt" TEXT;
-- Shelf marker colour (#rrggbb) picked in the shelf notes tab; drives the box-list row accent.
ALTER TABLE boxes ADD COLUMN IF NOT EXISTS "Color" TEXT;
ALTER TABLE boxes ADD COLUMN IF NOT EXISTS "LastInventoryDate" TEXT;
ALTER TABLE box_stubs ADD COLUMN IF NOT EXISTS "ClosedAt" TEXT;
ALTER TABLE box_stubs ADD COLUMN IF NOT EXISTS "ClosedBy" TEXT;
ALTER TABLE agentic_runs ADD COLUMN IF NOT EXISTS "Confidence" FLOAT;
ALTER TABLE agentic_runs ADD COLUMN IF NOT EXISTS "SpecContractVersion" INTEGER;
ALTER TABLE agentic_runs ADD COLUMN IF NOT EXISTS "StandardsVersion" INTEGER;
ALTER TABLE agentic_runs ADD COLUMN IF NOT EXISTS "FindingsJson" TEXT;
ALTER TABLE item_attachments ADD COLUMN IF NOT EXISTS "Scope" TEXT NOT NULL DEFAULT 'instance';
ALTER TABLE item_attachments ADD COLUMN IF NOT EXISTS "Artikel_Nummer" TEXT;
-- Percentage quality range (fractions 0–1) incl. sub-assemblies; NULL = nothing weighted (models/quality-score.ts)
ALTER TABLE items ADD COLUMN IF NOT EXISTS "QualityScoreMin" REAL;
ALTER TABLE items ADD COLUMN IF NOT EXISTS "QualityScoreMax" REAL;
-- Grade set by hand (instance edit / "mark as spare"): recompute leaves it alone until the next assessment
ALTER TABLE items ADD COLUMN IF NOT EXISTS "QualityManual" BOOLEAN NOT NULL DEFAULT FALSE;
-- Fixed price for this unit; NULL = base price × quality-grade factor (models/pricing.ts). Written only by
-- edit-item-instance, never by the generic item upsert, so a caller that doesn't carry it can't wipe it.
ALTER TABLE items ADD COLUMN IF NOT EXISTS "PreisOverride" REAL;
-- Rental item: published to Shopware as the "rental" product tag (models/shop-tags.ts). Still buyable.
ALTER TABLE item_refs ADD COLUMN IF NOT EXISTS "Mietware" BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_item_attachments_artikel ON item_attachments("Artikel_Nummer");
-- Explicit slot key for assembly relations, so it stops being overloaded onto "Notes"
-- ("Notes" stays for genuine Zubehör relation notes). All slot writes/reads target "SlotKey".
ALTER TABLE item_relations ADD COLUMN IF NOT EXISTS "SlotKey" TEXT;
-- Raw intake scan payload (JSON), stored when the item is created at intake so the later quality
-- step can auto-resolve scan-answerable questions without the script re-sending the scan.
ALTER TABLE items ADD COLUMN IF NOT EXISTS "IntakeScan" TEXT;
-- Shop order this unit is reserved for / was sold through (orderNumber only, no customer data). Set and
-- cleared only by the shop-order poller (shopware/orderSync.ts), never by the generic item upsert.
ALTER TABLE items ADD COLUMN IF NOT EXISTS "ShopOrderNumber" TEXT;
CREATE INDEX IF NOT EXISTS idx_items_shop_order ON items("ShopOrderNumber") WHERE "ShopOrderNumber" IS NOT NULL;
-- The graduation UUID-swap re-points an in-device component's PK to its I- id. user_item_marks
-- is the only UUID FK without ON UPDATE CASCADE, so add it (drop + re-add by discovered name)
-- to let the swap cascade cleanly instead of stranding or blocking on a mark.
DO $do$
DECLARE
  fk_name text;
BEGIN
  SELECT tc.constraint_name INTO fk_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON tc.constraint_name = kcu.constraint_name
    WHERE tc.table_name = 'user_item_marks'
      AND tc.constraint_type = 'FOREIGN KEY'
      AND kcu.column_name = 'ItemUUID'
    LIMIT 1;
  IF fk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE user_item_marks DROP CONSTRAINT %I', fk_name);
  END IF;
  ALTER TABLE user_item_marks
    ADD CONSTRAINT user_item_marks_item_fk
    FOREIGN KEY ("ItemUUID") REFERENCES items("ItemUUID") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN
  -- Constraint already re-added on a previous boot; nothing to do.
  NULL;
END
$do$;
-- Convert legacy TEXT "Meta" to jsonb exactly once. Guarded so it does not rewrite the
-- table on every boot, and legacy non-JSON rows are coerced to NULL first — otherwise a
-- single malformed value makes the cast (and thus initDb) throw, aborting startup and
-- leaving the container permanently unhealthy on any pre-existing database.
CREATE OR REPLACE FUNCTION mediator_is_valid_json(txt text) RETURNS boolean AS $fn$
BEGIN
  IF txt IS NULL THEN RETURN true; END IF;
  PERFORM txt::jsonb;
  RETURN true;
EXCEPTION WHEN others THEN
  RETURN false;
END;
$fn$ LANGUAGE plpgsql IMMUTABLE;

DO $do$
DECLARE
  col_type text;
BEGIN
  SELECT data_type INTO col_type
    FROM information_schema.columns
    WHERE table_name = 'events' AND column_name = 'Meta';
  IF col_type IS NOT NULL AND col_type <> 'jsonb' THEN
    UPDATE events SET "Meta" = NULL
      WHERE "Meta" IS NOT NULL AND NOT mediator_is_valid_json("Meta");
    ALTER TABLE events
      ALTER COLUMN "Meta" TYPE jsonb
      USING CASE WHEN "Meta" IS NULL THEN NULL ELSE "Meta"::jsonb END;
  END IF;
END
$do$;
CREATE INDEX IF NOT EXISTS idx_events_meta_gin ON events USING GIN("Meta");

-- Multi-tenancy (Phase 2 — docs/PLANNING_TENANCY.md). Additive + behaviour-neutral:
-- a tenant registry + nullable TenantId on the PRIVATE LOGISTICS tables (items/boxes/
-- shelves/stubs/instance-quality/instance-relations/events). The SHARED CATALOGUE
-- (item_refs/item_ref_relations/agentic_runs) stays global; item_refs gets only an
-- optional ContributedByTenant for attribution. Nothing filters on these yet.
CREATE TABLE IF NOT EXISTS tenants (
  "Id"        TEXT PRIMARY KEY,
  "Label"     TEXT,
  "Active"    BOOLEAN NOT NULL DEFAULT TRUE,
  "CreatedAt" TEXT
);
ALTER TABLE items              ADD COLUMN IF NOT EXISTS "TenantId" TEXT;
ALTER TABLE boxes              ADD COLUMN IF NOT EXISTS "TenantId" TEXT;
ALTER TABLE box_stubs          ADD COLUMN IF NOT EXISTS "TenantId" TEXT;
ALTER TABLE item_relations     ADD COLUMN IF NOT EXISTS "TenantId" TEXT;
ALTER TABLE quality_assessments ADD COLUMN IF NOT EXISTS "TenantId" TEXT;
ALTER TABLE events             ADD COLUMN IF NOT EXISTS "TenantId" TEXT;
ALTER TABLE item_refs          ADD COLUMN IF NOT EXISTS "ContributedByTenant" TEXT;
CREATE INDEX IF NOT EXISTS idx_items_tenant  ON items("TenantId");
CREATE INDEX IF NOT EXISTS idx_boxes_tenant  ON boxes("TenantId");
CREATE INDEX IF NOT EXISTS idx_events_tenant ON events("TenantId");

-- Organisations admin (docs/PLANNING_TENANCY.md §2a): the app owns org data; Authentik only users +
-- groups, linked by group name. Sites = an org's warehouse locations (were hardcoded in
-- models/shelf-locations.ts). Site ids are global because they are encoded in shelf ids.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS "ContactEmail"        TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS "AuthentikGroup"      TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS "AuthentikSuperGroup" TEXT;
-- Public stats endpoint (docs/plans/statistics.md): opt-in per org, off by default.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS "PublicStats"         BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_authentik_group ON tenants("AuthentikGroup") WHERE "AuthentikGroup" IS NOT NULL;
CREATE TABLE IF NOT EXISTS tenant_sites (
  "Id"        TEXT PRIMARY KEY,
  "TenantId"  TEXT REFERENCES tenants("Id"),
  "Label"     TEXT NOT NULL,
  "Floors"    JSONB NOT NULL DEFAULT '[]'::jsonb,
  "SortOrder" INTEGER NOT NULL DEFAULT 0,
  "CreatedAt" TEXT
);
`;

const migration: Migration = { id: '0001_baseline', up: sql };
export default migration;
