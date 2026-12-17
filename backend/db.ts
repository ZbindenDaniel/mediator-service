import { randomBytes } from 'crypto';
import { query, queryOne, execute, insert, withTransaction, namedQuery, namedQueryOne, namedExecute, getPoolInstance, execBatch } from './db-client';
import { SHOPWARE_SYNC_ENABLED } from './config';
import { describeQuality } from '../models/quality';
import { buildItemCategoryLookups } from '../models/item-category-lookups';
import { getFilterableSpecKeys } from './contracts/registry';
import { getPricingConfig, instancePriceFor } from './lib/pricing';
import { deriveShopTags, MANAGED_SHOP_TAGS } from '../models/shop-tags';
import { resolveShopwareImageInputs } from './lib/shopware-media';
import type { ShopwareImageInput } from './shopware/adminClient';
import { parseLangtext, stringifyLangtext } from './lib/langtext';
import { writeScopeParams, refWriteScopeParams, currentIdentity } from './lib/ownership';
import { redactItemRows, visibleBoxRows, isBoxVisible } from './lib/redaction';
import type {
  ShopwareSyncQueueEntry,
  ShopwareSyncQueueInsert,
  ShopwareSyncQueueStatus
} from './shopware/queueTypes';
import {
  AgenticRunReviewHistoryEntry,
  AgenticRequestLog,
  AgenticRequestLogUpsert,
  AgenticRequestNotification,
  AgenticRun,
  AgenticRunSnapshot,
  AgenticRunSnapshotReason,
  AgenticSnapshotFields,
  Box,
  Item,
  ItemInstance,
  ItemRef,
  LabelJob,
  EventLog,
  EventLogLevel,
  EVENT_LOG_LEVELS,
  parseEventLogLevelAllowList,
  resolveEventLogLevel,
  AGENTIC_RUN_STATUS_REJECTED
} from '../models';
import { normalizeQuality } from '../models/quality';
import type { ItemCategoryDefinition } from '../models/item-categories';
import type { QualityAssessment, QualityAssessmentInsert } from '../models/quality';
import type { QualityCheckResponse } from '../models/quality-contract';
import { EVENT_TOPICS, eventKeysForTopics, eventKeysForLevels, KNOWN_EVENT_KEYS, parseEventTopicAllowList, type EventLevel } from '../models/event-labels';
import { parseSequentialItemUUID } from './lib/itemIds';

// ---------------------------------------------------------------------------
// Event log allow-lists (computed at import time from env, no DB needed)
// ---------------------------------------------------------------------------

const rawEventLogLevels = process.env.EVENT_LOG_LEVELS ?? null;
const {
  levels: resolvedLevels,
  invalid: invalidEventLogLevels,
  hadInput: hadEventLogLevelInput,
  usedFallback: usedEventLogFallback
} = parseEventLogLevelAllowList(rawEventLogLevels);

if (!hadEventLogLevelInput) {
  console.info('[db] EVENT_LOG_LEVELS not configured; defaulting to all event levels.');
} else {
  if (invalidEventLogLevels.length > 0) {
    console.warn('[db] EVENT_LOG_LEVELS contains unknown values; ignoring invalid entries.', { invalid: invalidEventLogLevels });
  }
  if (usedEventLogFallback) {
    console.warn('[db] EVENT_LOG_LEVELS produced no recognized levels; defaulting to all levels.');
  }
}

const computedAllowList = resolvedLevels.length > 0 ? resolvedLevels : [...EVENT_LOG_LEVELS];
if (resolvedLevels.length === 0) {
  console.warn('[db] EVENT_LOG_LEVEL_ALLOW_LIST resolved empty; reverting to full level set.');
}
export const EVENT_LOG_LEVEL_ALLOW_LIST: readonly EventLogLevel[] = Object.freeze([...computedAllowList]);

const rawEventLogTopics = process.env.EVENT_LOG_TOPICS ?? null;
const {
  topics: resolvedEventLogTopics,
  invalid: invalidEventLogTopics,
  hadInput: hadEventLogTopicInput,
  usedFallback: usedEventLogTopicFallback
} = parseEventTopicAllowList(rawEventLogTopics);

if (!hadEventLogTopicInput) {
  console.info('[db] EVENT_LOG_TOPICS not configured; defaulting to all topics.');
} else {
  if (invalidEventLogTopics.length > 0) {
    console.warn('[db] EVENT_LOG_TOPICS contains unknown values; ignoring invalid entries.', { invalid: invalidEventLogTopics });
  }
  if (usedEventLogTopicFallback) {
    console.warn('[db] EVENT_LOG_TOPICS produced no recognized topics; defaulting to all topics.');
  }
}

const computedTopicAllowList = resolvedEventLogTopics.length > 0 ? resolvedEventLogTopics : [...EVENT_TOPICS];
if (resolvedEventLogTopics.length === 0) {
  console.warn('[db] EVENT_LOG_TOPIC_ALLOW_LIST resolved empty; reverting to full topic set.');
}
export const EVENT_LOG_TOPIC_ALLOW_LIST: readonly string[] = Object.freeze([...computedTopicAllowList]);
const EVENT_LOG_TOPIC_EVENT_KEYS: readonly string[] = eventKeysForTopics(EVENT_LOG_TOPIC_ALLOW_LIST);
const EVENT_TOPIC_FILTER_ENABLED =
  EVENT_LOG_TOPIC_ALLOW_LIST.length > 0 &&
  EVENT_LOG_TOPIC_ALLOW_LIST.length < EVENT_TOPICS.length &&
  EVENT_LOG_TOPIC_EVENT_KEYS.length > 0;

if (!EVENT_TOPIC_FILTER_ENABLED && EVENT_LOG_TOPIC_ALLOW_LIST.length < EVENT_TOPICS.length) {
  console.warn('[db] EVENT_LOG_TOPICS filtering disabled because no matching events were found for allowed topics.', {
    configuredTopics: EVENT_LOG_TOPIC_ALLOW_LIST
  });
}

const EVENT_LOG_LEVEL_SQL_LIST = EVENT_LOG_LEVEL_ALLOW_LIST
  .map((level) => `'${level.replace(/'/g, "''")}'`)
  .join(', ');

const EVENT_LOG_TOPIC_SQL_LIST = EVENT_LOG_TOPIC_EVENT_KEYS.map((key) => `'${key.replace(/'/g, "''")}'`).join(', ');

function levelFilterExpression(alias?: string): string {
  if (EVENT_LOG_LEVEL_ALLOW_LIST.length === 0) return '0=1';
  const column = alias ? `${alias}."Level"` : '"Level"';
  return `${column} IN (${EVENT_LOG_LEVEL_SQL_LIST})`;
}

function topicFilterExpression(alias?: string): string {
  if (!EVENT_TOPIC_FILTER_ENABLED) return '1=1';
  if (!EVENT_LOG_TOPIC_SQL_LIST) return '0=1';
  const column = alias ? `${alias}."Event"` : '"Event"';
  return `${column} IN (${EVENT_LOG_TOPIC_SQL_LIST})`;
}

// ---------------------------------------------------------------------------
// Named SQL constants for item_refs and items tables — used by agentic prompt
// builder (backend/agentic/flow/prompts.ts) to extract schema columns.
// ---------------------------------------------------------------------------

// Unquoted column names so that agentic/flow/prompts.ts can parse column identifiers
// without stripping double-quote delimiters from each token.
export const CREATE_ITEM_REFS_SQL = `
CREATE TABLE IF NOT EXISTS item_refs (
  Artikel_Nummer    TEXT PRIMARY KEY,
  Suchbegriff       TEXT,
  Grafikname        TEXT,
  ImageNames        TEXT,
  Artikelbeschreibung TEXT,
  Verkaufspreis     REAL,
  Kurzbeschreibung  TEXT,
  Langtext          TEXT,
  Hersteller        TEXT,
  Länge_mm          INTEGER,
  Breite_mm         INTEGER,
  Höhe_mm           INTEGER,
  Gewicht_kg        REAL,
  Hauptkategorien_A TEXT,
  Unterkategorien_A TEXT,
  Hauptkategorien_B TEXT,
  Unterkategorien_B TEXT,
  Veröffentlicht_Status TEXT,
  Quality           INTEGER DEFAULT NULL,
  Shopartikel       INTEGER,
  Artikeltyp        TEXT,
  Einheit           TEXT,
  EntityType        TEXT,
  EAN               TEXT,
  ShopwareProductId TEXT
);
`;

export const CREATE_ITEMS_SQL = `
CREATE TABLE IF NOT EXISTS items (
  ItemUUID          TEXT PRIMARY KEY,
  Artikel_Nummer    TEXT,
  BoxID             TEXT,
  Location          TEXT,
  UpdatedAt         TEXT NOT NULL,
  Datum_erfasst     TEXT,
  Auf_Lager         INTEGER,
  Quality           INTEGER DEFAULT NULL,
  ShopwareVariantId TEXT,
  SerialNumber      TEXT,
  MacAddress        TEXT,
  QualityId         INTEGER,
  InstanceSpecs     TEXT
);
`;

// ---------------------------------------------------------------------------
// Schema initialization — run once at startup via initDb()
// ---------------------------------------------------------------------------

export async function initDb(): Promise<void> {
  console.info('[db] Initializing Postgres schema');

  await execBatch(`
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
`);

  // Additive column migrations — safe no-ops after first run
  await execBatch(`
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
`);

  console.info('[db] Postgres schema ready');
}

// ---------------------------------------------------------------------------
// Close pool (graceful shutdown)
// ---------------------------------------------------------------------------

export async function closeDatabase(options: { reason?: string; suppressErrors?: boolean } = {}): Promise<void> {
  const { reason, suppressErrors = false } = options;
  console.info('[db] Closing database pool', { reason: reason ?? null });
  try {
    await getPoolInstance().end();
    console.info('[db] Database pool closed', { reason: reason ?? null });
  } catch (error) {
    console.error('[db] Failed to close database pool', { reason: reason ?? null, error });
    if (!suppressErrors) throw error;
  }
}

// ---------------------------------------------------------------------------
// Value helpers
// ---------------------------------------------------------------------------

function asNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

function asNullableTrimmedString(value: unknown): string | null {
  const raw = asNullableString(value);
  if (raw === null) return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

function asNullableInteger(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  // Floats from agentic model output (e.g. 362.2) must be rounded, not truncated by PostgreSQL.
  const num = typeof value === 'number' ? Math.round(value) : Math.round(parseFloat(String(value).replace(',', '.')));
  return Number.isFinite(num) ? num : null;
}

function asNullableFloat(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : parseFloat(String(value));
  return Number.isFinite(num) ? num : null;
}

function normalizePublishedValue(value: unknown): string | null {
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number') return value ? 'yes' : 'no';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    return ['yes', 'ja', 'true', '1'].includes(trimmed.toLowerCase()) ? 'yes' : 'no';
  }
  return null;
}

function toIsoString(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      console.warn('[db] Attempted to serialize invalid Date instance', { value });
      return null;
    }
    return value.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      console.warn('[db] Attempted to normalize invalid date string', { value: trimmed });
      return null;
    }
    return parsed.toISOString();
  }
  return null;
}

function resolveQualityValue(value: unknown, context: string): number | null {
  try {
    const normalized = normalizeQuality(value, console);
    return normalized ?? null;
  } catch (error) {
    console.error('[db] Failed to normalize quality value, leaving unset', { context, error });
    return null;
  }
}

// ---------------------------------------------------------------------------
// Langtext parsing helpers
// ---------------------------------------------------------------------------

function parseLangtextForRow<T extends Record<string, unknown>>(row: T, context: string): T {
  if (!row || typeof row !== 'object') return row;
  const artikelNummer = typeof row['Artikel_Nummer'] === 'string' ? row['Artikel_Nummer'] : null;
  const itemUUID = typeof row['ItemUUID'] === 'string' ? row['ItemUUID'] : null;
  const result = { ...row } as Record<string, unknown>;

  if (Object.prototype.hasOwnProperty.call(row, 'Langtext')) {
    const rawValue = row['Langtext'];
    const parsed = parseLangtext(rawValue, { logger: console, context, artikelNummer, itemUUID });
    result['Langtext'] = parsed ?? (rawValue === undefined ? null : (rawValue as string | null));
  }

  if (Object.prototype.hasOwnProperty.call(row, 'InstanceSpecs')) {
    const rawSpecs = row['InstanceSpecs'];
    if (rawSpecs !== null && rawSpecs !== undefined) {
      const parsed = parseLangtext(rawSpecs, { logger: console, context: `${context}:instanceSpecs`, artikelNummer, itemUUID });
      result['InstanceSpecs'] = parsed ?? null;
    }
  }

  return result as T;
}

function parseLangtextRows<T extends Record<string, unknown>>(rows: T[], context: string): T[] {
  return rows.map((row, i) => parseLangtextForRow(row, `${context}#${i}`));
}

// ---------------------------------------------------------------------------
// Row preparation
// ---------------------------------------------------------------------------

type ItemInstanceRow = {
  ItemUUID: string;
  Artikel_Nummer: string | null;
  BoxID: string | null;
  Location: string | null;
  UpdatedAt: string;
  Datum_erfasst: string | null;
  Auf_Lager: number | null;
  Quality: number | null;
  ShopwareVariantId: string | null;
  SerialNumber: string | null;
  MacAddress: string | null;
  TenantId: string | null;
};

type ItemRefRow = {
  Artikel_Nummer: string;
  Suchbegriff: string | null;
  Grafikname: string | null;
  ImageNames: string | null;
  Artikelbeschreibung: string | null;
  Verkaufspreis: number | null;
  Kurzbeschreibung: string | null;
  Langtext: string | null;
  Hersteller: string | null;
  Länge_mm: number | null;
  Breite_mm: number | null;
  Höhe_mm: number | null;
  Gewicht_kg: number | null;
  Hauptkategorien_A: number | null;
  Unterkategorien_A: number | null;
  Hauptkategorien_B: number | null;
  Unterkategorien_B: number | null;
  Veröffentlicht_Status: string | null;
  Quality: number | null;
  Shopartikel: number | null;
  Artikeltyp: string | null;
  Einheit: string | null;
  EntityType: string | null;
  EAN: string | null;
  ShopwareProductId: string | null;
  Mietware: boolean | null;
};

function prepareInstanceRow(instance: ItemInstance): ItemInstanceRow {
  const artikelNummer = asNullableTrimmedString(instance.Artikel_Nummer);
  const resolvedQuality = resolveQualityValue((instance as ItemInstance & { Quality?: unknown }).Quality, 'prepareInstanceRow');
  return {
    ItemUUID: instance.ItemUUID,
    Artikel_Nummer: artikelNummer,
    BoxID: instance.BoxID === undefined ? null : instance.BoxID,
    Location: instance.Location === undefined ? null : instance.Location ?? null,
    UpdatedAt: toIsoString(instance.UpdatedAt) || new Date().toISOString(),
    Datum_erfasst: toIsoString(instance.Datum_erfasst),
    Auf_Lager: asNullableInteger(instance.Auf_Lager),
    Quality: resolvedQuality,
    ShopwareVariantId: asNullableTrimmedString((instance as ItemInstance & { ShopwareVariantId?: string | null }).ShopwareVariantId),
    SerialNumber: asNullableTrimmedString(instance.SerialNumber),
    MacAddress: asNullableTrimmedString(instance.MacAddress),
    TenantId: asNullableTrimmedString(instance.TenantId)
  };
}

function prepareRefRow(ref: ItemRef): ItemRefRow {
  const artikelNummer = asNullableTrimmedString(ref.Artikel_Nummer);
  if (!artikelNummer) {
    throw new Error('Artikel_Nummer is required for item reference persistence');
  }
  const serializedLangtext = stringifyLangtext(ref.Langtext ?? null, {
    logger: console,
    context: 'prepareRefRow',
    artikelNummer
  });
  const resolvedQuality = resolveQualityValue((ref as ItemRef & { Quality?: unknown }).Quality, 'prepareRefRow');
  return {
    Artikel_Nummer: artikelNummer,
    Suchbegriff: asNullableTrimmedString((ref as ItemRef & { Suchbegriff?: string | null }).Suchbegriff),
    Grafikname: asNullableString(ref.Grafikname),
    ImageNames: asNullableString(ref.ImageNames),
    Artikelbeschreibung: asNullableString(ref.Artikelbeschreibung),
    Verkaufspreis: asNullableFloat(ref.Verkaufspreis),
    Kurzbeschreibung: asNullableString(ref.Kurzbeschreibung),
    Langtext: serializedLangtext ?? null,
    Hersteller: asNullableString(ref.Hersteller),
    Länge_mm: asNullableInteger(ref.Länge_mm),
    Breite_mm: asNullableInteger(ref.Breite_mm),
    Höhe_mm: asNullableInteger(ref.Höhe_mm),
    Gewicht_kg: asNullableFloat(ref.Gewicht_kg),
    Hauptkategorien_A: asNullableInteger(ref.Hauptkategorien_A),
    Unterkategorien_A: asNullableInteger(ref.Unterkategorien_A),
    Hauptkategorien_B: asNullableInteger(ref.Hauptkategorien_B),
    Unterkategorien_B: asNullableInteger(ref.Unterkategorien_B),
    Veröffentlicht_Status: normalizePublishedValue(ref.Veröffentlicht_Status),
    Quality: resolvedQuality,
    Shopartikel: asNullableInteger(ref.Shopartikel),
    Artikeltyp: asNullableString(ref.Artikeltyp),
    Einheit: asNullableString(ref.Einheit),
    EntityType: asNullableString(ref.EntityType),
    EAN: asNullableString((ref as ItemRef & { EAN?: string | null }).EAN),
    ShopwareProductId: asNullableString((ref as ItemRef & { ShopwareProductId?: string | null }).ShopwareProductId),
    Mietware: typeof ref.Mietware === 'boolean' ? ref.Mietware : null
  };
}

type ItemPersistenceDirectives = {
  __skipReferencePersistence?: boolean;
  __referenceRowOverride?: ItemRef | null;
};

type ItemPersistencePayload = {
  instance: ItemInstanceRow;
  ref: ItemRefRow | null;
};

function prepareItemPersistencePayload(item: Item): ItemPersistencePayload {
  const instance = prepareInstanceRow(item);
  const directives = item as Item & ItemPersistenceDirectives;
  const skipReferencePersistence = directives.__skipReferencePersistence === true;
  const referenceOverride = directives.__referenceRowOverride ?? null;

  if ('__skipReferencePersistence' in directives) delete directives.__skipReferencePersistence;
  if ('__referenceRowOverride' in directives) delete directives.__referenceRowOverride;

  let preparedOverride: ItemRefRow | null = null;
  if (referenceOverride) {
    try {
      preparedOverride = prepareRefRow(referenceOverride);
    } catch (err) {
      console.error('[db] Failed to normalize reference override for item persistence', {
        artikelNummer: referenceOverride.Artikel_Nummer,
        itemUUID: instance.ItemUUID,
        error: err
      });
      throw err;
    }
  }

  if (!instance.Artikel_Nummer && preparedOverride) {
    instance.Artikel_Nummer = preparedOverride.Artikel_Nummer;
  }

  const referenceKey = instance.Artikel_Nummer ?? preparedOverride?.Artikel_Nummer ?? instance.ItemUUID;

  if (!instance.Artikel_Nummer && !preparedOverride) {
    console.info('[db] Persisting item reference with ItemUUID fallback key', { itemUUID: instance.ItemUUID });
  }

  try {
    const ref = preparedOverride ?? prepareRefRow({ ...(item as ItemRef), Artikel_Nummer: referenceKey });
    return { instance, ref: skipReferencePersistence ? null : ref };
  } catch (err) {
    console.error('Failed to prepare item reference payload', { itemUUID: instance.ItemUUID, error: err });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// SQL fragments
// ---------------------------------------------------------------------------

const LOCATION_WITH_BOX_FALLBACK = `COALESCE(NULLIF(i."Location",''), NULLIF(b."Label",''))`;
const ITEM_REFERENCE_JOIN_KEY = `COALESCE(NULLIF(i."Artikel_Nummer",''), i."ItemUUID")`;

// An in-device component: a reference-less child still inside its parent (BoxID unset + a
// Zerlegt_aus relation). It has no real Artikelnummer yet, so it must be excluded from any
// path that would leak its placeholder id outward (ERP/Shopware export, agentic enrichment,
// auto-print). Once it graduates it gets a BoxID and a real Artikelnummer and drops out of
// this predicate. Kept as one string so the definition of "in-device" stays in one place.
export const IN_DEVICE_COMPONENT_SQL =
  `(i."BoxID" IS NULL AND EXISTS (` +
  `SELECT 1 FROM item_relations ir_indev ` +
  `WHERE ir_indev."ChildItemUUID" = i."ItemUUID" AND ir_indev."RelationType" = 'Zerlegt_aus'))`;

// Lists show a part only once it has an article: an article-less in-device part lives in its
// device's Einzelteile tree, and in a flat list it would be a row of dashes. Parts catalogued with
// an article (refurbishment) stay listed while in the device, as before.
const LISTABLE_ITEM_SQL = `NOT (NULLIF(i."Artikel_Nummer", '') IS NULL AND ${IN_DEVICE_COMPONENT_SQL})`;

const ITEM_JOIN_BASE = `
  FROM items i
  LEFT JOIN item_refs r ON r."Artikel_Nummer" = ${ITEM_REFERENCE_JOIN_KEY}
`;

const ITEM_JOIN_WITH_BOX = `${ITEM_JOIN_BASE}
  LEFT JOIN boxes b ON i."BoxID" = b."BoxID"
  LEFT JOIN boxes shelf ON b."LocationId" = shelf."BoxID"
`;

function itemSelectColumns(locationExpr: string, extraColumns: string[] = []): string {
  const extras = extraColumns.length ? `,\n  ${extraColumns.join(',\n  ')}` : '';
  return `
SELECT
  i."ItemUUID" AS "ItemUUID",
  i."Artikel_Nummer" AS "Artikel_Nummer",
  i."BoxID" AS "BoxID",
  ${locationExpr} AS "Location",
  shelf."Label" AS "ShelfLabel",
  i."UpdatedAt" AS "UpdatedAt",
  i."Datum_erfasst" AS "Datum_erfasst",
  i."Auf_Lager" AS "Auf_Lager",
  CAST(COALESCE(r."Quality", i."Quality") AS INTEGER) AS "Quality",
  i."QualityScoreMin" AS "QualityScoreMin",
  i."QualityScoreMax" AS "QualityScoreMax",
  i."QualityManual" AS "QualityManual",
  i."PreisOverride" AS "PreisOverride",
  i."ShopwareVariantId" AS "ShopwareVariantId",
  i."ShopOrderNumber" AS "ShopOrderNumber",
  i."SerialNumber" AS "SerialNumber",
  i."MacAddress" AS "MacAddress",
  i."InstanceSpecs" AS "InstanceSpecs",
  i."TenantId" AS "TenantId",
  r."Suchbegriff" AS "Suchbegriff",
  r."Grafikname" AS "Grafikname",
  r."ImageNames" AS "ImageNames",
  r."Artikelbeschreibung" AS "Artikelbeschreibung",
  r."Verkaufspreis" AS "Verkaufspreis",
  r."Kurzbeschreibung" AS "Kurzbeschreibung",
  r."Langtext" AS "Langtext",
  r."Hersteller" AS "Hersteller",
  r."Länge_mm" AS "Länge_mm",
  r."Breite_mm" AS "Breite_mm",
  r."Höhe_mm" AS "Höhe_mm",
  r."Gewicht_kg" AS "Gewicht_kg",
  ROUND(NULLIF(r."Hauptkategorien_A", '')::NUMERIC)::INTEGER AS "Hauptkategorien_A",
  ROUND(NULLIF(r."Unterkategorien_A", '')::NUMERIC)::INTEGER AS "Unterkategorien_A",
  ROUND(NULLIF(r."Hauptkategorien_B", '')::NUMERIC)::INTEGER AS "Hauptkategorien_B",
  ROUND(NULLIF(r."Unterkategorien_B", '')::NUMERIC)::INTEGER AS "Unterkategorien_B",
  r."Veröffentlicht_Status" AS "Veröffentlicht_Status",
  r."Shopartikel" AS "Shopartikel",
  r."Artikeltyp" AS "Artikeltyp",
  r."Einheit" AS "Einheit",
  r."EntityType" AS "EntityType",
  r."EAN" AS "EAN",
  r."ShopwareProductId" AS "ShopwareProductId",
  r."LastSyncedAt" AS "LastSyncedAt",
  r."Mietware" AS "Mietware",
  CASE
    WHEN EXISTS (SELECT 1 FROM item_relations ir WHERE ir."ChildItemUUID" = i."ItemUUID") THEN 'connected'
    WHEN i."Artikel_Nummer" IS NOT NULL
      AND EXISTS (SELECT 1 FROM item_ref_relations irr WHERE irr."ChildArtikel_Nummer" = i."Artikel_Nummer") THEN 'available'
    ELSE NULL
  END AS "ZubehoerMode",
  (SELECT ir2."ParentItemUUID" FROM item_relations ir2 WHERE ir2."ChildItemUUID" = i."ItemUUID" LIMIT 1) AS "ParentItemUUID"${extras}
`;
}

// ---------------------------------------------------------------------------
// Shopware correlation ID helper
// ---------------------------------------------------------------------------

let shopwareCorrelationCounter = 0;

function normaliseCorrelationSegment(value: string, fallback: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return fallback;
  const sanitized = trimmed.replace(/[^a-z0-9]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  return sanitized || fallback;
}

function nextShopwareCorrelationSequence(): string {
  shopwareCorrelationCounter = (shopwareCorrelationCounter + 1) % 1679616;
  return shopwareCorrelationCounter.toString(36).padStart(5, '0');
}

export function generateShopwareCorrelationId(context: string, itemUUID: string | undefined): string {
  try {
    const contextSegment = normaliseCorrelationSegment(context, 'job');
    const itemSegment = itemUUID ? normaliseCorrelationSegment(itemUUID, 'item') : 'item';
    const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 17);
    const sequence = nextShopwareCorrelationSequence();
    const entropy = randomBytes(3).toString('hex');
    return `${contextSegment}:${itemSegment}:${timestamp}:${sequence}:${entropy}`;
  } catch (err) {
    console.error('[db] Failed to generate Shopware queue correlation id', { context, itemUUID, error: err });
    throw err;
  }
}

function createShopwareQueuePayload(payload: unknown, context: string): string {
  try {
    return JSON.stringify(payload ?? null);
  } catch (err) {
    console.error('[db] Failed to serialize Shopware queue payload', { context, error: err });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Item persistence
// ---------------------------------------------------------------------------

const UPSERT_ITEM_REFERENCE_SQL = `
  INSERT INTO item_refs (
    "Artikel_Nummer", "Suchbegriff", "Grafikname", "ImageNames", "Artikelbeschreibung", "Verkaufspreis", "Kurzbeschreibung",
    "Langtext", "Hersteller", "Länge_mm", "Breite_mm", "Höhe_mm", "Gewicht_kg",
    "Hauptkategorien_A", "Unterkategorien_A", "Hauptkategorien_B", "Unterkategorien_B",
    "Veröffentlicht_Status", "Quality", "Shopartikel", "Artikeltyp", "Einheit", "EntityType", "EAN", "ShopwareProductId",
    "ContributedByTenant", "Mietware"
  )
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,COALESCE($30::BOOLEAN, FALSE))
  ON CONFLICT("Artikel_Nummer") DO UPDATE SET
    "Suchbegriff"=EXCLUDED."Suchbegriff",
    "Grafikname"=EXCLUDED."Grafikname",
    "ImageNames"=EXCLUDED."ImageNames",
    "Artikelbeschreibung"=EXCLUDED."Artikelbeschreibung",
    "Verkaufspreis"=EXCLUDED."Verkaufspreis",
    "Kurzbeschreibung"=EXCLUDED."Kurzbeschreibung",
    "Langtext"=EXCLUDED."Langtext",
    "Hersteller"=EXCLUDED."Hersteller",
    "Länge_mm"=EXCLUDED."Länge_mm",
    "Breite_mm"=EXCLUDED."Breite_mm",
    "Höhe_mm"=EXCLUDED."Höhe_mm",
    "Gewicht_kg"=EXCLUDED."Gewicht_kg",
    "Hauptkategorien_A"=EXCLUDED."Hauptkategorien_A",
    "Unterkategorien_A"=EXCLUDED."Unterkategorien_A",
    "Hauptkategorien_B"=EXCLUDED."Hauptkategorien_B",
    "Unterkategorien_B"=EXCLUDED."Unterkategorien_B",
    "Veröffentlicht_Status"=EXCLUDED."Veröffentlicht_Status",
    "Quality"=EXCLUDED."Quality",
    "Shopartikel"=EXCLUDED."Shopartikel",
    "Artikeltyp"=EXCLUDED."Artikeltyp",
    "Einheit"=EXCLUDED."Einheit",
    "EntityType"=EXCLUDED."EntityType",
    "EAN"=EXCLUDED."EAN",
    "ShopwareProductId"=EXCLUDED."ShopwareProductId",
    "ContributedByTenant"=COALESCE(item_refs."ContributedByTenant", EXCLUDED."ContributedByTenant"),
    -- $30 NULL = the caller doesn't carry the flag (ERP import, agentic): keep it instead of resetting it.
    "Mietware"=COALESCE($30::BOOLEAN, item_refs."Mietware")
  -- Tenancy safety net (lib/ownership.ts): only the owning org may overwrite an existing catalogue
  -- entry. $27 unrestricted, $28 requester org, $29 default org (owner of unstamped rows).
  WHERE $27 OR COALESCE(item_refs."ContributedByTenant", $29) = $28
`;

const UPSERT_ITEM_INSTANCE_SQL = `
  INSERT INTO items (
    "ItemUUID","Artikel_Nummer","BoxID","Location","UpdatedAt","Datum_erfasst","Auf_Lager","Quality","ShopwareVariantId","SerialNumber","MacAddress","TenantId"
  )
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
  ON CONFLICT("ItemUUID") DO UPDATE SET
    "Artikel_Nummer"=EXCLUDED."Artikel_Nummer",
    "BoxID"=EXCLUDED."BoxID",
    "Location"=EXCLUDED."Location",
    "UpdatedAt"=EXCLUDED."UpdatedAt",
    "Datum_erfasst"=EXCLUDED."Datum_erfasst",
    "Auf_Lager"=EXCLUDED."Auf_Lager",
    "Quality"=EXCLUDED."Quality",
    "ShopwareVariantId"=EXCLUDED."ShopwareVariantId",
    "SerialNumber"=EXCLUDED."SerialNumber",
    "MacAddress"=EXCLUDED."MacAddress",
    -- Preserve the existing owner on update: an upsert must never reassign a row to another tenant.
    -- Only fills in when the row is still unassigned (legacy/null), so ownership is set once at create.
    "TenantId"=COALESCE(items."TenantId", EXCLUDED."TenantId")
  -- Tenancy safety net: only the owning org may overwrite an existing item ($13 unrestricted,
  -- $14 requester org, $15 default org).
  WHERE $13 OR COALESCE(items."TenantId", $15) = $14
`;

// A guarded upsert that matched an existing row of another org changes nothing (0 rows); log it so a
// write that "succeeded" without effect is diagnosable. Handlers reject such writes earlier with 403.
function warnIfBlocked(rowCount: number, kind: string, id: unknown): void {
  if (rowCount === 0) console.warn(`[tenancy] Blocked overwrite of another organisation's ${kind}`, { id });
}

async function upsertItemReferenceRow(row: ItemRefRow): Promise<void> {
  // Tenant admins may curate any reference (§7 M2), so the reference safety net uses the ref scope.
  const [unrestricted, requesterTenant, defaultOrg] = refWriteScopeParams();
  const n = await execute(UPSERT_ITEM_REFERENCE_SQL, [
    row.Artikel_Nummer, row.Suchbegriff, row.Grafikname, row.ImageNames, row.Artikelbeschreibung,
    row.Verkaufspreis, row.Kurzbeschreibung, row.Langtext, row.Hersteller,
    row.Länge_mm, row.Breite_mm, row.Höhe_mm, row.Gewicht_kg,
    row.Hauptkategorien_A, row.Unterkategorien_A, row.Hauptkategorien_B, row.Unterkategorien_B,
    row.Veröffentlicht_Status, row.Quality, row.Shopartikel, row.Artikeltyp,
    row.Einheit, row.EntityType, row.EAN, row.ShopwareProductId,
    requesterTenant, unrestricted, requesterTenant, defaultOrg, row.Mietware
  ]);
  warnIfBlocked(n, 'catalogue entry', row.Artikel_Nummer);
}

async function upsertItemInstanceRow(row: ItemInstanceRow): Promise<void> {
  const [unrestricted, requesterTenant, defaultOrg] = writeScopeParams();
  const n = await execute(UPSERT_ITEM_INSTANCE_SQL, [
    row.ItemUUID, row.Artikel_Nummer, row.BoxID, row.Location,
    row.UpdatedAt, row.Datum_erfasst, row.Auf_Lager, row.Quality,
    row.ShopwareVariantId, row.SerialNumber, row.MacAddress, row.TenantId,
    unrestricted, requesterTenant, defaultOrg
  ]);
  warnIfBlocked(n, 'item', row.ItemUUID);
}

async function runItemPersistenceStatements(payload: ItemPersistencePayload): Promise<void> {
  if (payload.ref) await upsertItemReferenceRow(payload.ref);
  await upsertItemInstanceRow(payload.instance);
}

export async function persistItemReference(ref: ItemRef): Promise<void> {
  try {
    const row = prepareRefRow(ref);
    await upsertItemReferenceRow(row);
  } catch (err) {
    console.error('Failed to persist item reference', { artikelNummer: ref.Artikel_Nummer, error: err });
    throw err;
  }
}

/** Live instances of a reference — the in-use guard for reference deletion (§7 M2c). */
export async function countInstancesForReference(artikelNummer: string): Promise<number> {
  const row = await queryOne<{ c: string }>(
    `SELECT COUNT(*) AS c FROM items WHERE "Artikel_Nummer" = $1`, [artikelNummer]
  );
  return row ? parseInt(row.c, 10) || 0 : 0;
}

/**
 * Delete a catalogue reference. Caller must enforce the in-use guard (no instances) and the
 * tenant-admin role first; this is the raw delete. FK cascades clean up the reference's own metadata
 * (ref relations, agentic runs, ref-scoped quality/assembly); with no instances, nothing is orphaned.
 */
export async function deleteItemReference(artikelNummer: string): Promise<void> {
  await execute(`DELETE FROM item_refs WHERE "Artikel_Nummer" = $1`, [artikelNummer]);
}

export async function persistItemInstance(instance: ItemInstance): Promise<void> {
  try {
    const row = prepareInstanceRow(instance);
    await upsertItemInstanceRow(row);
  } catch (err) {
    console.error('Failed to persist item instance', { itemUUID: instance.ItemUUID, error: err });
    throw err;
  }
}

export async function persistItemWithinTransaction(item: Item): Promise<void> {
  const payload = prepareItemPersistencePayload(item);
  try {
    await runItemPersistenceStatements(payload);
  } catch (err) {
    console.error('Failed to persist item within transaction', { itemUUID: item.ItemUUID, error: err });
    throw err;
  }
}

export async function persistItem(item: Item): Promise<void> {
  const payload = prepareItemPersistencePayload(item);
  try {
    await withTransaction(async (client) => {
      await runItemPersistenceStatements(payload);
      try {
        const correlationId = generateShopwareCorrelationId('persistItem', payload.instance.ItemUUID);
        const p = createShopwareQueuePayload(
          { artikelNummer: payload.instance.Artikel_Nummer ?? null, boxId: payload.instance.BoxID ?? null, itemUUID: payload.instance.ItemUUID, trigger: 'persistItem' },
          'persistItem'
        );
        await enqueueShopwareSyncJob({ CorrelationId: correlationId, JobType: 'item-upsert', Payload: p });
      } catch (error) {
        console.error('[db] Failed to enqueue Shopware sync job during persistItem transaction', { itemUUID: payload.instance.ItemUUID, error });
      }
    });
  } catch (err) {
    console.error('Failed to persist item', { itemUUID: item.ItemUUID, error: err });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Box operations
// ---------------------------------------------------------------------------

const UPSERT_BOX_SQL = `
  INSERT INTO boxes ("BoxID","LocationId","Label","CreatedAt","Notes","PhotoPath","PlacedBy","PlacedAt","UpdatedAt","TenantId")
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
  ON CONFLICT("BoxID") DO UPDATE SET
    "LocationId"=COALESCE(EXCLUDED."LocationId", boxes."LocationId"),
    "Label"=COALESCE(EXCLUDED."Label", boxes."Label"),
    "CreatedAt"=COALESCE(EXCLUDED."CreatedAt", boxes."CreatedAt"),
    "Notes"=COALESCE(EXCLUDED."Notes", boxes."Notes"),
    "PhotoPath"=COALESCE(EXCLUDED."PhotoPath", boxes."PhotoPath"),
    "PlacedBy"=COALESCE(EXCLUDED."PlacedBy", boxes."PlacedBy"),
    "PlacedAt"=COALESCE(EXCLUDED."PlacedAt", boxes."PlacedAt"),
    "UpdatedAt"=EXCLUDED."UpdatedAt",
    -- Preserve the existing owner on update: an upsert must never reassign a box to another tenant.
    -- Only fills in when the box is still unassigned (legacy/null), so ownership is set once at create.
    "TenantId"=COALESCE(boxes."TenantId", EXCLUDED."TenantId")
  -- Tenancy safety net: only the owning org may overwrite an existing box ($11 unrestricted,
  -- $12 requester org, $13 default org).
  WHERE $11 OR COALESCE(boxes."TenantId", $13) = $12
`;

// upsertBox kept for backward-compat import shape; callers should use runUpsertBox
export const upsertBox = {
  async run(box: Box): Promise<void> {
    const [unrestricted, requesterTenant, defaultOrg] = writeScopeParams();
    const n = await execute(UPSERT_BOX_SQL, [
      box.BoxID, box.LocationId ?? null, box.Label ?? null, box.CreatedAt ?? null,
      box.Notes ?? null, box.PhotoPath ?? null, box.PlacedBy ?? null, box.PlacedAt ?? null,
      box.UpdatedAt, box.TenantId ?? null,
      unrestricted, requesterTenant, defaultOrg
    ]);
    warnIfBlocked(n, 'box', box.BoxID);
  }
};

export async function runUpsertBox(box: Box, logger: Pick<Console, 'error' | 'warn'> = console): Promise<boolean> {
  try {
    await upsertBox.run(box);
    return true;
  } catch (error) {
    logger.error?.('[db:upsertBox] Failed to upsert box', { error });
    return false;
  }
}

export async function getBox(boxId: string): Promise<Record<string, unknown> | null> {
  const row = await queryOne(`SELECT * FROM boxes WHERE "BoxID" = $1`, [boxId]);
  if (!row) {
    console.warn('[db] getBox returned null', { boxId });
  }
  // Another org's box reads as "not found" (scan, search, deep link alike) — tenancy §2a.
  return row && isBoxVisible(row) ? row : null;
}

export async function boxesByLocation(locationId: string): Promise<Record<string, unknown>[]> {
  return visibleBoxRows(await query(`SELECT * FROM boxes WHERE "LocationId" = $1 ORDER BY "BoxID"`, [locationId]));
}

export interface ListBoxesHelper {
  all: () => Promise<any[]>;
  byType: (type: string) => Promise<any[]>;
}

const LIST_BOXES_SQL = `
  SELECT b.*, shelf."Label" AS "ShelfLabel",
    COUNT(DISTINCT i."ItemUUID")::int AS "ItemCount",
    COALESCE(SUM(COALESCE(i."Auf_Lager", 0) * COALESCE(r."Gewicht_kg", 0)), 0) AS "TotalWeightKg",
    COUNT(DISTINCT child."BoxID")::int AS "BoxCount"
  FROM boxes b
  LEFT JOIN boxes shelf ON b."LocationId" = shelf."BoxID"
  LEFT JOIN items i ON i."BoxID" = b."BoxID"
  LEFT JOIN item_refs r ON r."Artikel_Nummer" = i."Artikel_Nummer"
  LEFT JOIN boxes child ON child."LocationId" = b."BoxID"
  GROUP BY b."BoxID", shelf."Label"
  ORDER BY b."BoxID"
`;

export const listBoxes: ListBoxesHelper = {
  all: async () => visibleBoxRows(await query(LIST_BOXES_SQL)),
  byType: async (type: string) => {
    const normalized = (type ?? '').toString().trim().toUpperCase();
    if (!normalized || !/^[A-Z0-9]$/.test(normalized)) {
      console.warn('[db:listBoxes] Invalid box type filter', { type });
      return [];
    }
    return visibleBoxRows(await query(
      `SELECT b.*, shelf."Label" AS "ShelfLabel",
        COUNT(DISTINCT i."ItemUUID")::int AS "ItemCount",
        COALESCE(SUM(COALESCE(i."Auf_Lager", 0) * COALESCE(r."Gewicht_kg", 0)), 0) AS "TotalWeightKg",
        COUNT(DISTINCT child."BoxID")::int AS "BoxCount"
       FROM boxes b
       LEFT JOIN boxes shelf ON b."LocationId" = shelf."BoxID"
       LEFT JOIN items i ON i."BoxID" = b."BoxID"
       LEFT JOIN item_refs r ON r."Artikel_Nummer" = i."Artikel_Nummer"
       LEFT JOIN boxes child ON child."LocationId" = b."BoxID"
       WHERE SUBSTRING(b."BoxID", 1, 1) = $1
       GROUP BY b."BoxID", shelf."Label"
       ORDER BY b."BoxID"`,
      [normalized]
    ));
  }
};

// ---------------------------------------------------------------------------
// Item queries
// ---------------------------------------------------------------------------

export async function getItem(uuid: string): Promise<any> {
  const rows = await query(`${itemSelectColumns(LOCATION_WITH_BOX_FALLBACK)}${ITEM_JOIN_WITH_BOX}WHERE i."ItemUUID" = $1`, [uuid]);
  const row = rows[0] ?? null;
  if (!row) return null;
  return redactItemRows([parseLangtextForRow(row as Record<string, unknown>, 'db:getItem')])[0];
}

export async function getItemReference(artikelNummer: string): Promise<any> {
  const row = await queryOne(
    `SELECT "Artikel_Nummer","Grafikname","ImageNames","Artikelbeschreibung","Suchbegriff","Verkaufspreis",
            "Kurzbeschreibung","Langtext","Hersteller","Länge_mm","Breite_mm","Höhe_mm","Gewicht_kg",
            "Hauptkategorien_A","Unterkategorien_A","Hauptkategorien_B","Unterkategorien_B",
            "Veröffentlicht_Status","Quality","Shopartikel","Artikeltyp","Einheit","EntityType","ShopwareProductId",
            "Mietware"
     FROM item_refs WHERE "Artikel_Nummer" = $1`,
    [artikelNummer]
  );
  if (!row) return null;
  return parseLangtextForRow(row as Record<string, unknown>, 'db:getItemReference');
}

export async function findByMaterial(artikelNummer: string): Promise<any[]> {
  const rows = await query(
    `${itemSelectColumns(LOCATION_WITH_BOX_FALLBACK, [
      "COALESCE(ar.\"Status\", 'notStarted') AS \"AgenticStatus\"",
      "COALESCE(ar.\"ReviewState\", 'not_required') AS \"AgenticReviewState\""
    ])}${ITEM_JOIN_WITH_BOX}
     LEFT JOIN agentic_runs ar ON ar."Artikel_Nummer" = NULLIF(i."Artikel_Nummer", '')
     WHERE i."Artikel_Nummer" = $1 AND COALESCE(i."Auf_Lager", 0) > 0
     ORDER BY i."UpdatedAt" DESC`,
    [artikelNummer]
  );
  return redactItemRows(parseLangtextRows(rows as Record<string, unknown>[], 'db:findByMaterial'));
}

export async function itemsByBox(boxId: string): Promise<any[]> {
  const rows = await query(
    `${itemSelectColumns(LOCATION_WITH_BOX_FALLBACK)}${ITEM_JOIN_WITH_BOX}WHERE i."BoxID" = $1 ORDER BY i."ItemUUID"`,
    [boxId]
  );
  return redactItemRows(parseLangtextRows(rows as Record<string, unknown>[], 'db:itemsByBox'));
}

export async function getAdjacentItemIds(itemUUID: string): Promise<{ previousId: string | null; nextId: string | null }> {
  const row = await queryOne<{ previousId: string | null; nextId: string | null }>(
    `SELECT
       (SELECT "ItemUUID" FROM items WHERE "ItemUUID" < $1 ORDER BY "ItemUUID" DESC LIMIT 1) AS "previousId",
       (SELECT "ItemUUID" FROM items WHERE "ItemUUID" > $1 ORDER BY "ItemUUID" ASC  LIMIT 1) AS "nextId"`,
    [itemUUID]
  );
  return row ?? { previousId: null, nextId: null };
}

export async function listItems(): Promise<any[]> {
  const rows = await query(
    `${itemSelectColumns(LOCATION_WITH_BOX_FALLBACK, [
      "COALESCE(ar.\"Status\", 'notStarted') AS \"AgenticStatus\"",
      "COALESCE(ar.\"ReviewState\", 'not_required') AS \"AgenticReviewState\"",
      "ar.\"LastAttemptAt\" AS \"AgenticLastRunAt\""
    ])}${ITEM_JOIN_WITH_BOX}
     LEFT JOIN agentic_runs ar ON ar."Artikel_Nummer" = NULLIF(i."Artikel_Nummer", '')
     WHERE COALESCE(i."Auf_Lager", 0) > 0
     AND ${LISTABLE_ITEM_SQL}
     ORDER BY i."ItemUUID"`
  );
  return redactItemRows(parseLangtextRows(rows as Record<string, unknown>[], 'db:listItems'));
}

export async function listItemsWithFilters(filters: {
  searchTerm: string | null;
  subcategoryFilter: string | null;
  boxFilter: string | null;
  // null = no agentic-status filter; array = statuses to include (empty array → match nothing).
  agenticStatuses: string[] | null;
  unplacedOnly: number | null;
}): Promise<any[]> {
  const rows = await query(
    `${itemSelectColumns(LOCATION_WITH_BOX_FALLBACK, [
      "COALESCE(ar.\"Status\", 'notStarted') AS \"AgenticStatus\"",
      "COALESCE(ar.\"ReviewState\", 'not_required') AS \"AgenticReviewState\"",
      "ar.\"LastAttemptAt\" AS \"AgenticLastRunAt\""
    ])}${ITEM_JOIN_WITH_BOX}
     LEFT JOIN agentic_runs ar ON ar."Artikel_Nummer" = NULLIF(i."Artikel_Nummer", '')
     WHERE COALESCE(i."Auf_Lager", 0) > 0
     AND ($1::TEXT IS NULL OR $1 = '' OR LOWER(COALESCE(r."Artikelbeschreibung",'')) LIKE $1
          OR LOWER(COALESCE(i."Artikel_Nummer",'')) LIKE $1 OR LOWER(COALESCE(i."ItemUUID",'')) LIKE $1)
     AND ($2::TEXT IS NULL OR $2 = '' OR LOWER(COALESCE(CAST(r."Unterkategorien_A" AS TEXT),'')) LIKE $2)
     AND ($3::TEXT IS NULL OR $3 = '' OR LOWER(COALESCE(i."BoxID",'')) LIKE $3)
     AND ($4::TEXT[] IS NULL OR COALESCE(ar."Status",'notStarted') = ANY($4))
     AND ($5::INTEGER IS NULL OR $5 = 0 OR i."BoxID" IS NULL)
     AND ${LISTABLE_ITEM_SQL}
     ORDER BY i."ItemUUID"`,
    [filters.searchTerm, filters.subcategoryFilter, filters.boxFilter, filters.agenticStatuses, filters.unplacedOnly]
  );
  const visible = redactItemRows(parseLangtextRows(rows as Record<string, unknown>[], 'db:listItemsWithFilters'));
  // A box filter on another org's box would reveal what is in it — only own items match by box.
  return filters.boxFilter ? visible.filter((row: any) => !row.LocationRedacted) : visible;
}

export async function listItemReferencesWithFilters(filters: {
  searchTerm: string | null;
  subcategoryFilter: string | null;
  boxFilter: string | null;
  // null = no agentic-status filter; array = statuses to include (empty array → match nothing).
  agenticStatuses: string[] | null;
  unplacedOnly: number | null;
}): Promise<any[]> {
  const rows = await query(
    `SELECT
      COALESCE(NULLIF(i."ItemUUID",''), r."Artikel_Nummer") AS "ItemUUID",
      COALESCE(NULLIF(r."Artikel_Nummer",''), i."ItemUUID") AS "Artikel_Nummer",
      i."BoxID",${LOCATION_WITH_BOX_FALLBACK} AS "Location",shelf."Label" AS "ShelfLabel",
      i."UpdatedAt",i."Datum_erfasst",i."Auf_Lager",i."ShopwareVariantId",
      r."Grafikname",r."ImageNames",r."Artikelbeschreibung",r."Verkaufspreis",r."Kurzbeschreibung",
      r."Langtext",r."Hersteller",r."Länge_mm",r."Breite_mm",r."Höhe_mm",r."Gewicht_kg",
      ROUND(NULLIF(r."Hauptkategorien_A", '')::NUMERIC)::INTEGER AS "Hauptkategorien_A",
      ROUND(NULLIF(r."Unterkategorien_A", '')::NUMERIC)::INTEGER AS "Unterkategorien_A",
      ROUND(NULLIF(r."Hauptkategorien_B", '')::NUMERIC)::INTEGER AS "Hauptkategorien_B",
      ROUND(NULLIF(r."Unterkategorien_B", '')::NUMERIC)::INTEGER AS "Unterkategorien_B",
      r."Veröffentlicht_Status",r."Shopartikel",r."Artikeltyp",r."Einheit",r."EntityType",r."EAN",r."ShopwareProductId",r."Mietware",
      r."LastSyncedAt",
      COALESCE(ar."Status",'notStarted') AS "AgenticStatus",
      COALESCE(ar."ReviewState",'not_required') AS "AgenticReviewState",
      ar."LastAttemptAt" AS "AgenticLastRunAt"
     FROM item_refs r
     LEFT JOIN items i ON i."Artikel_Nummer" = r."Artikel_Nummer"
     LEFT JOIN boxes b ON i."BoxID" = b."BoxID"
     LEFT JOIN boxes shelf ON b."LocationId" = shelf."BoxID"
     LEFT JOIN agentic_runs ar ON ar."Artikel_Nummer" = COALESCE(NULLIF(i."Artikel_Nummer",''), NULLIF(r."Artikel_Nummer",''))
     WHERE (i."ItemUUID" IS NULL OR i."ItemUUID" = '')
     AND ($1::TEXT IS NULL OR $1 = '' OR LOWER(COALESCE(r."Artikelbeschreibung",'')) LIKE $1
          OR LOWER(COALESCE(r."Artikel_Nummer",'')) LIKE $1 OR LOWER(COALESCE(i."ItemUUID",'')) LIKE $1)
     AND ($2::TEXT IS NULL OR $2 = '' OR LOWER(COALESCE(CAST(r."Unterkategorien_A" AS TEXT),'')) LIKE $2)
     AND ($3::TEXT IS NULL OR $3 = '' OR LOWER(COALESCE(i."BoxID",'')) LIKE $3)
     AND ($4::TEXT[] IS NULL OR COALESCE(ar."Status",'notStarted') = ANY($4))
     AND ($5::INTEGER IS NULL OR $5 = 0 OR i."BoxID" IS NULL)
     ORDER BY COALESCE(NULLIF(r."Artikel_Nummer",''), i."ItemUUID")`,
    [filters.searchTerm, filters.subcategoryFilter, filters.boxFilter, filters.agenticStatuses, filters.unplacedOnly]
  );
  return parseLangtextRows(rows as Record<string, unknown>[], 'db:listItemReferencesWithFilters');
}

export async function listItemReferences(): Promise<any[]> {
  return query(
    `SELECT r."Artikel_Nummer", i."ItemUUID" AS "InstanceItemUUID"
     FROM item_refs r
     LEFT JOIN items i ON i."Artikel_Nummer" = r."Artikel_Nummer"
     ORDER BY COALESCE(NULLIF(r."Artikel_Nummer",''), i."ItemUUID")`
  );
}

export interface ListItemsForExportFilters {
  createdAfter: string | null;
  updatedAfter: string | null;
  itemIds?: string[] | null;
}

function normalizeItemIdFilters(rawItemIds: unknown): string[] {
  if (!Array.isArray(rawItemIds)) return [];
  const normalized: string[] = [];
  for (const candidate of rawItemIds) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (trimmed && !normalized.includes(trimmed)) normalized.push(trimmed);
  }
  return normalized;
}

export async function listItemsForExport(filters: Partial<ListItemsForExportFilters>): Promise<any[]> {
  const createdAfter = filters?.createdAfter ?? null;
  const updatedAfter = filters?.updatedAfter ?? null;
  const itemIds = normalizeItemIdFilters(filters?.itemIds);

  let sql = `${itemSelectColumns(LOCATION_WITH_BOX_FALLBACK, [
    "COALESCE(ar.\"Status\", 'notStarted') AS \"AgenticStatus\"",
    "COALESCE(ar.\"ReviewState\", 'not_required') AS \"AgenticReviewState\""
  ])}${ITEM_JOIN_WITH_BOX}
   LEFT JOIN agentic_runs ar ON ar."Artikel_Nummer" = NULLIF(i."Artikel_Nummer", '')
   WHERE ($1::TEXT IS NULL OR i."Datum_erfasst" >= $1)
     AND ($2::TEXT IS NULL OR i."UpdatedAt" >= $2)
     -- Never export in-device components: their placeholder id must not reach ERP/Shopware.
     AND NOT ${IN_DEVICE_COMPONENT_SQL}`;

  const params: unknown[] = [createdAfter, updatedAfter];

  if (itemIds.length > 0) {
    const placeholders = itemIds.map((_, idx) => `$${idx + 3}`).join(', ');
    sql += ` AND i."ItemUUID" IN (${placeholders})`;
    params.push(...itemIds);
  }

  sql += ` ORDER BY COALESCE(NULLIF(i."Artikel_Nummer",''), i."ItemUUID"), i."ItemUUID"`;
  const rows = await query(sql, params);
  return redactItemRows(parseLangtextRows(rows as Record<string, unknown>[], 'db:listItemsForExport'));
}

// ---------------------------------------------------------------------------
// Item mutations
// ---------------------------------------------------------------------------

export async function decrementItemStock(itemUUID: string): Promise<number> {
  return execute(
    `UPDATE items SET "Auf_Lager"="Auf_Lager"-1,
       "BoxID"=CASE WHEN "Auf_Lager"-1<=0 THEN NULL ELSE "BoxID" END,
       "Location"=CASE WHEN "Auf_Lager"-1<=0 THEN NULL ELSE "Location" END,
       "UpdatedAt"=$2
     WHERE "ItemUUID"=$1 AND "Auf_Lager">0`,
    [itemUUID, new Date().toISOString()]
  );
}

export async function incrementItemStock(itemUUID: string): Promise<number> {
  return execute(
    `UPDATE items SET "Auf_Lager"="Auf_Lager"+1, "UpdatedAt"=$2 WHERE "ItemUUID"=$1`,
    [itemUUID, new Date().toISOString()]
  );
}

export async function zeroItemStock(itemUUID: string): Promise<number> {
  return execute(
    `UPDATE items SET "Auf_Lager"=0,"BoxID"=NULL,"Location"=NULL,"UpdatedAt"=$2 WHERE "ItemUUID"=$1`,
    [itemUUID, new Date().toISOString()]
  );
}

// Clears the box assignment only — unlike zeroItemStock, stock stays intact so an
// unscanned-but-still-owned item (inventory reconciliation) isn't dropped from inventory.
export async function clearItemLocation(itemUUID: string): Promise<number> {
  return execute(
    `UPDATE items SET "BoxID"=NULL,"Location"=NULL,"UpdatedAt"=$2 WHERE "ItemUUID"=$1`,
    [itemUUID, new Date().toISOString()]
  );
}

// Stamps a completed box/shelf inventory check (Einscannen → Abschliessen). Kept off the box
// upsert so a regular box save can't reset it.
export async function markBoxInventoried(boxId: string, at: string): Promise<number> {
  return execute(`UPDATE boxes SET "LastInventoryDate"=$2 WHERE "BoxID"=$1`, [boxId, at]);
}

export async function deleteItem(itemUUID: string): Promise<number> {
  return execute(`DELETE FROM items WHERE "ItemUUID"=$1`, [itemUUID]);
}

export async function deleteBox(boxId: string): Promise<number> {
  return execute(`DELETE FROM boxes WHERE "BoxID"=$1`, [boxId]);
}

// ---------------------------------------------------------------------------
// Bulk operations
// ---------------------------------------------------------------------------

export type BulkMoveResult = { itemId: string; fromBoxId: string | null; toBoxId: string; location: string | null };
export type BulkRemoveResult = { itemId: string; fromBoxId: string | null; before: number; after: number; clearedBox: boolean };

export async function bulkMoveItems(itemIds: string[], toBoxId: string, actor: string, location: string | null): Promise<BulkMoveResult[]> {
  if (!Array.isArray(itemIds) || itemIds.length === 0) return [];
  const uniqueIds = Array.from(new Set(itemIds));
  const normalizedLocation = location ?? null;

  return withTransaction(async () => {
    const results: BulkMoveResult[] = [];
    const now = new Date().toISOString();

    for (const itemId of uniqueIds) {
      const current = await queryOne<{ ItemUUID: string; BoxID: string | null; Location: string | null; Auf_Lager: number | null }>(
        `SELECT "ItemUUID","BoxID","Location","Auf_Lager" FROM items WHERE "ItemUUID"=$1`, [itemId]
      );
      if (!current) {
        console.warn('[db] bulkMoveItems missing item', { itemId });
        throw new Error(`Item ${itemId} not found`);
      }

      await execute(
        `UPDATE items SET "BoxID"=$2,"Location"=$3,"UpdatedAt"=$4 WHERE "ItemUUID"=$1`,
        [itemId, toBoxId, normalizedLocation, now]
      );

      await logEvent({ Actor: actor, EntityType: 'Item', EntityId: itemId, Event: 'Moved', Meta: JSON.stringify({ from: current.BoxID ?? null, to: toBoxId }) });

      try {
        const correlationId = generateShopwareCorrelationId('bulkMoveItems', itemId);
        const p = createShopwareQueuePayload({ actor, fromBoxId: current.BoxID ?? null, toBoxId, location: normalizedLocation, itemUUID: itemId, trigger: 'bulk-move-items' }, 'bulkMoveItems');
        await enqueueShopwareSyncJob({ CorrelationId: correlationId, JobType: 'item-move', Payload: p });
      } catch (error) {
        console.error('[db] Failed to enqueue Shopware sync job for bulk move', { itemId, error });
      }

      results.push({ itemId, fromBoxId: current.BoxID ?? null, toBoxId, location: normalizedLocation });
    }
    return results;
  });
}

export async function bulkRemoveItemStock(
  itemIds: string[],
  actor: string,
  removalMeta: { reason?: string; note?: string } = {}
): Promise<BulkRemoveResult[]> {
  if (!Array.isArray(itemIds) || itemIds.length === 0) return [];
  const uniqueIds = Array.from(new Set(itemIds));

  return withTransaction(async () => {
    const results: BulkRemoveResult[] = [];
    const now = new Date().toISOString();

    for (const itemId of uniqueIds) {
      const current = await queryOne<{ ItemUUID: string; BoxID: string | null; Location: string | null; Auf_Lager: number | null }>(
        `SELECT "ItemUUID","BoxID","Location","Auf_Lager" FROM items WHERE "ItemUUID"=$1`, [itemId]
      );
      if (!current) throw new Error(`Item ${itemId} not found`);

      const beforeQty = typeof current.Auf_Lager === 'number' ? current.Auf_Lager : 0;
      if (beforeQty <= 0) throw new Error(`Item ${itemId} has no stock`);

      await decrementItemStock(itemId);

      const updated = await queryOne<{ Auf_Lager: number | null; BoxID: string | null }>(
        `SELECT "Auf_Lager","BoxID" FROM items WHERE "ItemUUID"=$1`, [itemId]
      );
      const afterQty = typeof updated?.Auf_Lager === 'number' ? updated.Auf_Lager : 0;
      const clearedBox = afterQty <= 0;

      await logEvent({ Actor: actor, EntityType: 'Item', EntityId: itemId, Event: 'Removed', Meta: JSON.stringify({ fromBox: current.BoxID ?? null, before: beforeQty, after: afterQty, clearedBox, ...removalMeta }) });

      try {
        const correlationId = generateShopwareCorrelationId('bulkRemoveItemStock', itemId);
        const p = createShopwareQueuePayload({ actor, before: beforeQty, after: afterQty, clearedBox, itemUUID: itemId, trigger: 'bulk-delete-items', ...removalMeta }, 'bulkRemoveItemStock');
        await enqueueShopwareSyncJob({ CorrelationId: correlationId, JobType: 'stock-decrement', Payload: p });
      } catch (error) {
        console.error('[db] Failed to enqueue Shopware sync job for bulk stock removal', { itemId, error });
      }

      results.push({ itemId, fromBoxId: current.BoxID ?? null, before: beforeQty, after: afterQty, clearedBox });
    }
    return results;
  });
}

export type BulkUpdateShopFieldsGroup = { artikelNummer: string; itemIds: string[] };

export async function bulkUpdateItemRefShopFields(
  groups: BulkUpdateShopFieldsGroup[],
  shopartikel: number | null,
  veröffentlichtStatus: string | null,
  verkaufspreis: number | null,
  actor: string,
  mietware: boolean | null = null
): Promise<string[]> {
  if (!Array.isArray(groups) || groups.length === 0) return [];

  return withTransaction(async () => {
    const updated: string[] = [];
    for (const group of groups) {
      const { artikelNummer, itemIds } = group;
      await execute(
        `UPDATE item_refs SET
           "Verkaufspreis"=COALESCE($2,"Verkaufspreis"),
           "Shopartikel"=COALESCE($3,"Shopartikel"),
           "Veröffentlicht_Status"=COALESCE($4,"Veröffentlicht_Status"),
           "Mietware"=COALESCE($5::BOOLEAN,"Mietware")
         WHERE "Artikel_Nummer"=$1`,
        [artikelNummer, verkaufspreis, shopartikel, veröffentlichtStatus, mietware]
      );
      await logEvent({ Actor: actor, EntityType: 'Item', EntityId: artikelNummer, Event: 'ShopStatusUpdated', Meta: JSON.stringify({ shopartikel, veröffentlichtStatus, verkaufspreis, mietware }) });

      for (const itemId of itemIds) {
        try {
          const correlationId = generateShopwareCorrelationId('bulkUpdateShopStatus', itemId);
          const p = createShopwareQueuePayload({ artikelNummer, itemUUID: itemId, trigger: 'bulk-update-shop-status', actor }, 'bulkUpdateShopStatus');
          await enqueueShopwareSyncJob({ CorrelationId: correlationId, JobType: 'item-upsert', Payload: p });
        } catch (error) {
          console.error('[db] Failed to enqueue Shopware sync job for bulk shop status update', { itemId, error });
        }
      }
      updated.push(artikelNummer);
    }
    return updated;
  });
}

// ---------------------------------------------------------------------------
// Item UUID resolution
// ---------------------------------------------------------------------------

export interface CanonicalItemUUIDResolution {
  itemUUID: string | null;
  usedFallback: boolean;
}

export async function resolveCanonicalItemUUIDForArtikelnummer(
  artikelNummer: string | null | undefined,
  options: {
    logger?: Pick<Console, 'info' | 'warn' | 'error'>;
  } = {}
): Promise<CanonicalItemUUIDResolution> {
  const logger = options.logger ?? console;
  const normalizedArtikelNummer = typeof artikelNummer === 'string' ? artikelNummer.trim() : '';
  if (!normalizedArtikelNummer) {
    logger.warn?.('[db] Unable to resolve canonical ItemUUID without Artikelnummer', { artikelNummer: artikelNummer ?? null });
    return { itemUUID: null, usedFallback: false };
  }

  let instances: Array<{ ItemUUID?: string | null }> = [];
  try {
    instances = await findByMaterial(normalizedArtikelNummer);
  } catch (err) {
    logger.error?.('[db] Failed to load instances for canonical ItemUUID resolution', { artikelNummer: normalizedArtikelNummer, error: err });
    return { itemUUID: null, usedFallback: false };
  }

  const canonical = instances.find((instance) => {
    const candidate = typeof instance?.ItemUUID === 'string' ? instance.ItemUUID.trim() : '';
    if (!candidate) return false;
    const parsed = parseSequentialItemUUID(candidate);
    return parsed?.kind === 'artikelnummer' && parsed.artikelNummer === normalizedArtikelNummer && parsed.sequence === 1;
  });

  if (canonical?.ItemUUID) return { itemUUID: canonical.ItemUUID, usedFallback: false };

  const fallback = instances.find((instance) => typeof instance?.ItemUUID === 'string' && instance.ItemUUID.trim());
  if (fallback?.ItemUUID) {
    logger.info?.('[db] Falling back to non-canonical ItemUUID for reference', { artikelNummer: normalizedArtikelNummer, fallbackItemUUID: fallback.ItemUUID });
    return { itemUUID: fallback.ItemUUID, usedFallback: true };
  }

  logger.warn?.('[db] Failed to resolve any ItemUUID for reference', { artikelNummer: normalizedArtikelNummer });
  return { itemUUID: null, usedFallback: false };
}

// ---------------------------------------------------------------------------
// ID generation queries
// ---------------------------------------------------------------------------

export async function getMaxShelfIndex(prefix: string): Promise<number | null> {
  const row = await queryOne<{ MaxIndex: string | null }>(
    `SELECT MAX(CAST(SUBSTRING("BoxID", LENGTH($1) + 1) AS INTEGER)) AS "MaxIndex"
     FROM boxes WHERE "BoxID" LIKE $2`,
    [prefix, `${prefix}%`]
  );
  return row?.MaxIndex != null ? Number(row.MaxIndex) : null;
}

export async function getMaxBoxId(): Promise<string | null> {
  const row = await queryOne<{ BoxID: string }>(
    `SELECT "BoxID" FROM boxes
     WHERE "BoxID" SIMILAR TO 'B-[0-9A-Za-z]{6}-[0-9A-Za-z]{4}'
     ORDER BY CAST(SUBSTRING("BoxID", 10) AS INTEGER) DESC
     LIMIT 1`
  );
  return row?.BoxID ?? null;
}

export async function getMaxItemId(pattern: string, sequenceStartIndex: number): Promise<string | null> {
  const row = await queryOne<{ ItemUUID: string }>(
    `SELECT "ItemUUID" FROM items
     WHERE "ItemUUID" LIKE $1
     ORDER BY CAST(SUBSTRING("ItemUUID", $2, 4) AS INTEGER) DESC
     LIMIT 1`,
    [pattern, sequenceStartIndex]
  );
  return row?.ItemUUID ?? null;
}

export async function getMaxArtikelNummer(): Promise<string | null> {
  const row = await queryOne<{ Artikel_Nummer: string }>(
    `SELECT "Artikel_Nummer" FROM item_refs
     WHERE "Artikel_Nummer" IS NOT NULL AND "Artikel_Nummer" != ''
     ORDER BY CAST("Artikel_Nummer" AS INTEGER) DESC
     LIMIT 1`
  );
  return row?.Artikel_Nummer ?? null;
}

export async function hasItemReferenceByArtikelNummer(artikelNummer: string): Promise<boolean> {
  const normalizedArtikelNummer = typeof artikelNummer === 'string' ? artikelNummer.trim() : '';
  if (!normalizedArtikelNummer) return false;
  try {
    const row = await queryOne<{ ExistsFlag: number }>(
      `SELECT 1 AS "ExistsFlag" FROM item_refs WHERE "Artikel_Nummer"=$1 LIMIT 1`,
      [normalizedArtikelNummer]
    );
    return Boolean(row?.ExistsFlag);
  } catch (err) {
    console.error('[db] Failed to check item_refs parent for Artikel_Nummer', { artikelNummer: normalizedArtikelNummer, error: err });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Label queue
// ---------------------------------------------------------------------------

export async function queueLabel(itemUUID: string): Promise<void> {
  // Guard: a reference-less in-device component would print a blank/misleading label
  // (null materialNumber, empty category). Never enqueue one — it graduates to a real
  // Artikelnummer first. Cheap lookup; the label queue is low-volume.
  const row = await queryOne<{ Artikel_Nummer: string | null }>(
    `SELECT "Artikel_Nummer" FROM items WHERE "ItemUUID" = $1`,
    [itemUUID]
  );
  if (row && (row.Artikel_Nummer == null || String(row.Artikel_Nummer).trim() === '')) {
    console.warn('[label] Skipping label enqueue for reference-less item', { itemUUID });
    return;
  }
  await execute(
    `INSERT INTO label_queue ("ItemUUID","CreatedAt") VALUES ($1,$2)`,
    [itemUUID, new Date().toISOString()]
  );
}

export async function claimNextLabelJob(): Promise<LabelJob | null> {
  return queryOne<LabelJob>(
    `UPDATE label_queue
     SET "Status" = 'Processing', "ClaimedAt" = $1
     WHERE "Id" = (
       SELECT "Id" FROM label_queue
       WHERE "Status" = 'Queued'
       ORDER BY "Id" ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING *`,
    [new Date().toISOString()]
  );
}

export async function recoverStaleLabelJobs(olderThanIso: string): Promise<void> {
  await execute(
    `UPDATE label_queue SET "Status"='Queued', "ClaimedAt"=NULL
     WHERE "Status"='Processing' AND "ClaimedAt" IS NOT NULL AND "ClaimedAt" < $1`,
    [olderThanIso]
  );
}

export async function updateLabelJobStatus(id: number, status: string, error: string | null): Promise<void> {
  await execute(`UPDATE label_queue SET "Status"=$2,"Error"=$3 WHERE "Id"=$1`, [id, status, error]);
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export type LogEventPayload = {
  Actor?: string | null;
  EntityType: string;
  EntityId: string;
  Event: string;
  Meta?: string | null;
};

export type EventLogInsertPayload = {
  CreatedAt: string;
  Actor?: string | null;
  EntityType: string;
  EntityId: string;
  Event: string;
  Level: EventLogLevel;
  Meta?: string | null;
};

export async function logEvent(payload: LogEventPayload): Promise<void> {
  const resolvedLevel = resolveEventLogLevel(payload.Event);
  // Batch (summary) events have no item/box to derive an owner from, so the actor's org is
  // stamped into Meta and the feed scope reads it back — avoids a TenantId column on events.
  if (payload.EntityType === 'Batch') {
    payload = { ...payload, Meta: stampBatchTenant(payload.Meta) };
  }
  try {
    await execute(
      `INSERT INTO events ("CreatedAt","Actor","EntityType","EntityId","Event","Level","Meta")
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [new Date().toISOString(), payload.Actor ?? null, payload.EntityType, payload.EntityId, payload.Event, resolvedLevel, payload.Meta ?? null]
    );
  } catch (err) {
    console.warn('[db] Failed to persist event log entry', { entityType: payload.EntityType, entityId: payload.EntityId, event: payload.Event, error: err });
  }
}

function stampBatchTenant(meta: string | null | undefined): string {
  let parsed: Record<string, unknown> = {};
  try {
    const candidate = meta ? JSON.parse(meta) : {};
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) parsed = candidate;
  } catch (err) {
    console.warn('[db] Batch event Meta is not JSON; replacing with tenant stamp only', { error: err });
  }
  return JSON.stringify({ ...parsed, tenantId: currentIdentity()?.tenant ?? null });
}

export async function insertEventLogEntry(payload: EventLogInsertPayload): Promise<boolean> {
  try {
    await execute(
      `INSERT INTO events ("CreatedAt","Actor","EntityType","EntityId","Event","Level","Meta")
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [payload.CreatedAt, payload.Actor ?? null, payload.EntityType, payload.EntityId, payload.Event, payload.Level, payload.Meta ?? null]
    );
    return true;
  } catch (err) {
    console.error('[db] Failed to import event log entry', { entityType: payload.EntityType, entityId: payload.EntityId, error: err });
    return false;
  }
}

export async function listEventsForBox(boxId: string): Promise<EventLog[]> {
  return query<EventLog>(
    `SELECT * FROM events WHERE "EntityType"='Box' AND "EntityId"=$1
     AND ${levelFilterExpression()} AND ${topicFilterExpression()}
     AND ($2 OR COALESCE((SELECT "TenantId" FROM boxes WHERE "BoxID" = $1), $4) = $3)
     ORDER BY "Id" DESC LIMIT 200`,
    [boxId, ...writeScopeParams()]
  );
}

export async function listEventsForItem(itemId: string, artikelNummer?: string | null): Promise<EventLog[]> {
  // Also surface reference-level events keyed by Artikel_Nummer (e.g. AgenticSearchQueued),
  // which apply to every instance of the reference; otherwise they never show on item history.
  const ref = (artikelNummer ?? '').trim();
  return query<EventLog>(
    `SELECT * FROM events WHERE "EntityType"='Item'
       AND ("EntityId"=$1 OR ($2 <> '' AND "EntityId"=$2))
     AND ${levelFilterExpression()} AND ${topicFilterExpression()}
     -- Another org's item log stays hidden: actors are people, Meta carries box ids.
     AND ($3 OR COALESCE((SELECT "TenantId" FROM items WHERE "ItemUUID" = $1), $5) = $4)
     ORDER BY "Id" DESC LIMIT 200`,
    [itemId, ref, ...writeScopeParams()]
  );
}

// Event feeds (overview, activities page): a logged-in org member sees only events about its own
// items and boxes — an event's actor is a person and its Meta carries box ids, so redacting fields
// would still leak. Unknown owner (deleted item, reference-level event) counts as the default org.
const EVENT_OWNER_JOIN = `LEFT JOIN boxes bx ON e."EntityType"='Box' AND bx."BoxID"=e."EntityId"`;

/** Appends the scope params to `params` and returns the matching WHERE fragment. */
function eventScopeClause(params: unknown[]): string {
  const base = params.length;
  params.push(...writeScopeParams());
  return `($${base + 1} OR COALESCE(i."TenantId", bx."TenantId", e."Meta"->>'tenantId', $${base + 3}) = $${base + 2})`;
}

export async function listRecentEvents(): Promise<any[]> {
  // The dashboard shows only 3 rows — debug-level bulk noise would crowd out everything else.
  const params: unknown[] = [eventKeysForLevels(['debug'])];
  const scope = `${eventScopeClause(params)} AND NOT (e."Event" = ANY($1::text[]))`;
  return query(
    `SELECT e."Id",e."CreatedAt",e."Actor",e."EntityType",e."EntityId",e."Event",e."Level",e."Meta",
            r."Artikelbeschreibung",COALESCE(i."Artikel_Nummer",r."Artikel_Nummer") AS "Artikel_Nummer"
     FROM events e
     LEFT JOIN items i ON e."EntityType"='Item' AND e."EntityId"=i."ItemUUID"
     LEFT JOIN item_refs r ON r."Artikel_Nummer"=${ITEM_REFERENCE_JOIN_KEY}
     ${EVENT_OWNER_JOIN}
     WHERE ${levelFilterExpression('e')} AND ${topicFilterExpression('e')} AND ${scope}
     ORDER BY e."Id" DESC LIMIT 3`,
    params
  );
}

const API_LEVEL_TO_RESOURCE_LEVEL: Record<string, EventLevel> = {
  Debug: 'debug',
  Information: 'info',
  Important: 'important',
  Error: 'error'
};

export interface ActivityFilter {
  limit: number;
  /** Opaque cursor from a previous page (`<CreatedAt>|<Id>`); returns strictly older rows. */
  before?: string | null;
  actor?: string | null;
  /** Substring of EntityId, Artikel_Nummer or the item's BoxID. */
  term?: string | null;
  /** Events whose Meta references this box (from/to/fromBox/toBox). */
  boxId?: string | null;
  topics?: string[] | null;
  /** EventLogLevel names (Debug, Information, Important, Error); empty/null = all levels. */
  levels?: string[] | null;
}

export interface ActivityPage {
  events: any[];
  nextCursor: string | null;
}

export function encodeActivityCursor(row: { CreatedAt: string; Id: number }): string {
  return `${row.CreatedAt}|${row.Id}`;
}

export function decodeActivityCursor(raw: string | null | undefined): { createdAt: string; id: number } | null {
  if (!raw) return null;
  const sep = raw.lastIndexOf('|');
  if (sep <= 0) return null;
  const id = Number(raw.slice(sep + 1));
  if (!Number.isInteger(id)) return null;
  return { createdAt: raw.slice(0, sep), id };
}

/**
 * One filtered, cursor-paged feed query for the activities page. Level filtering resolves through
 * the event key's *current* resource level rather than the stored "Level" column, so reclassifying
 * an event in event-resources.json (e.g. demoting a noisy one to debug) also applies to old rows.
 */
export async function listActivities(filter: ActivityFilter): Promise<ActivityPage> {
  const limit = Number.isFinite(filter.limit) && filter.limit > 0 ? Math.floor(filter.limit) : 100;
  const params: unknown[] = [];
  const clauses: string[] = [levelFilterExpression('e'), topicFilterExpression('e'), eventScopeClause(params)];
  const add = (value: unknown) => { params.push(value); return `$${params.length}`; };

  if (filter.actor) clauses.push(`e."Actor" ILIKE ${add(`%${filter.actor}%`)}`);
  if (filter.term) {
    const t = add(`%${filter.term}%`);
    clauses.push(`(e."EntityId" LIKE ${t} OR COALESCE(i."Artikel_Nummer",r."Artikel_Nummer") LIKE ${t} OR i."BoxID" LIKE ${t})`);
  }
  if (filter.boxId) {
    const b = add(filter.boxId);
    clauses.push(`(
       e."Meta" @> jsonb_build_object('from', ${b}::text)
       OR e."Meta" @> jsonb_build_object('to', ${b}::text)
       OR e."Meta" @> jsonb_build_object('fromBox', ${b}::text)
       OR e."Meta" @> jsonb_build_object('toBox', ${b}::text)
     )`);
  }
  if (filter.topics && filter.topics.length) {
    clauses.push(`e."Event" = ANY(${add(eventKeysForTopics(filter.topics))}::text[])`);
  }
  if (filter.levels && filter.levels.length) {
    const resourceLevels = filter.levels
      .map((level) => API_LEVEL_TO_RESOURCE_LEVEL[level])
      .filter((level): level is EventLevel => Boolean(level));
    const included = add(eventKeysForLevels(resourceLevels));
    // Unknown event keys resolve to the default level ('error'), so they only pass when errors are requested.
    clauses.push(resourceLevels.includes('error')
      ? `(e."Event" = ANY(${included}::text[]) OR NOT (e."Event" = ANY(${add([...KNOWN_EVENT_KEYS])}::text[])))`
      : `e."Event" = ANY(${included}::text[])`);
  }
  const cursor = decodeActivityCursor(filter.before);
  if (filter.before && !cursor) {
    console.warn('[db] listActivities ignoring malformed cursor', { before: filter.before });
  }
  if (cursor) {
    clauses.push(`(e."CreatedAt", e."Id") < (${add(cursor.createdAt)}::text, ${add(cursor.id)}::int)`);
  }

  // Fetch one extra row to know whether another page exists without a COUNT(*).
  const limitParam = add(limit + 1);
  const rows = await query<any>(
    `SELECT e."Id",e."CreatedAt",e."Actor",e."EntityType",e."EntityId",e."Event",e."Level",e."Meta",
            r."Artikelbeschreibung",COALESCE(i."Artikel_Nummer",r."Artikel_Nummer") AS "Artikel_Nummer"
     FROM events e
     LEFT JOIN items i ON e."EntityType"='Item' AND e."EntityId"=i."ItemUUID"
     LEFT JOIN item_refs r ON r."Artikel_Nummer"=${ITEM_REFERENCE_JOIN_KEY}
     ${EVENT_OWNER_JOIN}
     WHERE ${clauses.join(' AND ')}
     ORDER BY e."CreatedAt" DESC, e."Id" DESC LIMIT ${limitParam}`,
    params
  );
  const hasMore = rows.length > limit;
  const events = hasMore ? rows.slice(0, limit) : rows;
  return { events, nextCursor: hasMore ? encodeActivityCursor(events[events.length - 1]) : null };
}

export async function countEvents(): Promise<number> {
  const row = await queryOne<{ c: string }>(`SELECT COUNT(*) as c FROM events WHERE ${levelFilterExpression()} AND ${topicFilterExpression()}`);
  return Number(row?.c ?? 0);
}

// Dashboard aggregates are scoped to the requester's org like the event feeds: without it every org's
// overview showed deployment-wide totals. Unrestricted requests (no login, platform admin) still see all.
export async function countBoxes(): Promise<number> {
  const row = await queryOne<{ c: string }>(
    `SELECT COUNT(*) as c FROM boxes WHERE $1 OR COALESCE("TenantId", $3) = $2`,
    writeScopeParams()
  );
  return Number(row?.c ?? 0);
}

export async function countItems(): Promise<number> {
  const row = await queryOne<{ c: string }>(
    `SELECT COUNT(*) as c FROM items WHERE $1 OR COALESCE("TenantId", $3) = $2`,
    writeScopeParams()
  );
  return Number(row?.c ?? 0);
}

export async function countItemsNoBox(): Promise<number> {
  const row = await queryOne<{ c: string }>(
    `SELECT COUNT(*) as c FROM items
      WHERE ("BoxID" IS NULL OR "BoxID"='') AND ($1 OR COALESCE("TenantId", $3) = $2)`,
    writeScopeParams()
  );
  return Number(row?.c ?? 0);
}

export async function listItemsForCo2(): Promise<any[]> {
  return query(
    `SELECT r."Unterkategorien_A", i."Datum_erfasst", i."Quality"
     FROM items i LEFT JOIN item_refs r ON r."Artikel_Nummer"=i."Artikel_Nummer"
     WHERE r."Unterkategorien_A" IS NOT NULL AND ($1 OR COALESCE(i."TenantId", $3) = $2)`,
    writeScopeParams()
  );
}

// Agentic runs and enriched references belong to the shared catalogue, so these two stay deployment-wide.
export async function countAgenticRunsByStatus(): Promise<Array<{ status: string; c: string }>> {
  return query(
    `SELECT COALESCE(NULLIF(TRIM("Status"),''),'notStarted') AS status, COUNT(*) as c
     FROM agentic_runs GROUP BY COALESCE(NULLIF(TRIM("Status"),''),'notStarted')`
  );
}

export async function countEnrichedItemReferences(): Promise<number> {
  const row = await queryOne<{ c: string }>(
    `SELECT COUNT(*) as c FROM item_refs WHERE "Langtext" IS NOT NULL AND TRIM("Langtext")!=''`
  );
  return Number(row?.c ?? 0);
}

export async function sumInventoryWeightKg(): Promise<number> {
  const row = await queryOne<{ total: string }>(
    `SELECT COALESCE(SUM(COALESCE(i."Auf_Lager",0)*COALESCE(r."Gewicht_kg",0)),0) AS total
     FROM items i LEFT JOIN item_refs r ON i."Artikel_Nummer"=r."Artikel_Nummer"
     WHERE $1 OR COALESCE(i."TenantId", $3) = $2`,
    writeScopeParams()
  );
  return Number(row?.total ?? 0);
}

// Summed in TS, not SQL: the per-instance price (grade factor, rounding, override) lives in models/pricing.ts
// and must not be duplicated as a SQL expression that could drift from it.
export async function sumInventoryPriceValue(): Promise<number> {
  const rows = await query<{ Auf_Lager: number | null; Verkaufspreis: number | null; Quality: number | null; PreisOverride: number | null }>(
    `SELECT i."Auf_Lager" AS "Auf_Lager", r."Verkaufspreis" AS "Verkaufspreis",
            CAST(COALESCE(r."Quality", i."Quality") AS INTEGER) AS "Quality", i."PreisOverride" AS "PreisOverride"
       FROM items i LEFT JOIN item_refs r ON i."Artikel_Nummer"=r."Artikel_Nummer"
      WHERE COALESCE(i."Auf_Lager",0) > 0
        AND ((r."Verkaufspreis" IS NOT NULL AND r."Verkaufspreis" > 0) OR i."PreisOverride" > 0)
        AND ($1 OR COALESCE(i."TenantId", $3) = $2)`,
    writeScopeParams()
  );
  const config = getPricingConfig();
  let total = 0;
  for (const row of rows) {
    const price = instancePriceFor({
      Verkaufspreis: row.Verkaufspreis != null ? Number(row.Verkaufspreis) : null,
      Quality: row.Quality != null ? Number(row.Quality) : null,
      PreisOverride: row.PreisOverride != null ? Number(row.PreisOverride) : null
    }, config).price;
    if (price) total += price * Number(row.Auf_Lager);
  }
  return Math.round(total * 100) / 100;
}

// Returns Artikel_Nummern of shop refs that have been synced before and have changed since.
// Refs where LastSyncedAt IS NULL are excluded — they require a manual first sync to enter the cycle.
export async function listRefsChangedSinceSync(): Promise<string[]> {
  const rows = await query<{ Artikel_Nummer: string }>(
    `SELECT DISTINCT r."Artikel_Nummer"
     FROM item_refs r
     JOIN items i ON i."Artikel_Nummer" = r."Artikel_Nummer"
     WHERE r."Shopartikel" = 1
       AND r."LastSyncedAt" IS NOT NULL
       AND i."UpdatedAt" > r."LastSyncedAt"`
  );
  return rows.map((r) => r.Artikel_Nummer);
}

export async function markRefsSynced(artikelNummern: string[]): Promise<void> {
  if (artikelNummern.length === 0) return;
  const placeholders = artikelNummern.map((_, i) => `$${i + 1}`).join(', ');
  await execute(
    `UPDATE item_refs SET "LastSyncedAt"=NOW()::TEXT WHERE "Artikel_Nummer" IN (${placeholders})`,
    artikelNummern
  );
}

export async function getSystemSetting(key: string): Promise<string | null> {
  const row = await queryOne<{ value: string }>(
    `SELECT "value" FROM system_settings WHERE "key"=$1`, [key]
  );
  return row?.value ?? null;
}

export async function setSystemSetting(key: string, value: string): Promise<void> {
  await execute(
    `INSERT INTO system_settings ("key","value") VALUES ($1,$2)
     ON CONFLICT ("key") DO UPDATE SET "value"=$2`,
    [key, value]
  );
}

// --- Taxonomy (runtime category data; see docs/PLANNING_TAXONOMY_EXTERNALIZATION.md) ---

interface TaxonomyCategoryRow {
  code: number; label_internal: string; label_external: string; sort_order: number; active: boolean;
}
interface TaxonomySubcategoryRow {
  code: number; parent_code: number; label_internal: string; label_external: string;
  sort_order: number; active: boolean; categorizer_description: string | null;
  intake_enabled: boolean; intake_label: string | null; intake_sort_order: number | null; aliases: string | null;
}

export async function countTaxonomyCategories(): Promise<number> {
  const row = await queryOne<{ n: number }>(`SELECT COUNT(*)::int AS n FROM taxonomy_categories`);
  return row ? Number(row.n) : 0;
}

/** Reads the taxonomy from the DB, assembled into the nested ItemCategoryDefinition[] shape. */
export async function readTaxonomyFromDb(): Promise<ItemCategoryDefinition[]> {
  const cats = await query<TaxonomyCategoryRow>(
    `SELECT * FROM taxonomy_categories ORDER BY sort_order, code`
  );
  const subs = await query<TaxonomySubcategoryRow>(
    `SELECT * FROM taxonomy_subcategories ORDER BY sort_order, code`
  );
  const byParent = new Map<number, ItemCategoryDefinition['subcategories']>();
  for (const s of subs) {
    let aliases: string[] | undefined;
    try { aliases = s.aliases ? JSON.parse(s.aliases) : undefined; } catch { aliases = undefined; }
    const list = byParent.get(s.parent_code) ?? [];
    list.push({
      code: s.code,
      label: s.label_external, // compat: consumers read .label
      labelExternal: s.label_external,
      labelInternal: s.label_internal,
      parentCode: s.parent_code,
      sortOrder: s.sort_order,
      active: s.active,
      categorizerDescription: s.categorizer_description ?? undefined,
      intakeEnabled: s.intake_enabled,
      intakeLabel: s.intake_label ?? undefined,
      intakeSortOrder: s.intake_sort_order ?? undefined,
      aliases
    });
    byParent.set(s.parent_code, list);
  }
  return cats.map((c) => ({
    code: c.code,
    label: c.label_external,
    labelExternal: c.label_external,
    labelInternal: c.label_internal,
    sortOrder: c.sort_order,
    active: c.active,
    subcategories: byParent.get(c.code) ?? []
  }));
}

export async function taxonomyCategoryExists(code: number): Promise<boolean> {
  return !!(await queryOne(`SELECT 1 FROM taxonomy_categories WHERE code=$1`, [code]));
}
export async function taxonomySubcategoryExists(code: number): Promise<boolean> {
  return !!(await queryOne(`SELECT 1 FROM taxonomy_subcategories WHERE code=$1`, [code]));
}

/** Count of item instances referencing a subcategory code — used to guard hard deletes. */
export async function countItemsForSubcategory(code: number): Promise<number> {
  const row = await queryOne<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM items WHERE "Unterkategorien_A" = $1`, [code]
  );
  return row ? Number(row.n) : 0;
}

export interface TaxonomyCategoryInput {
  code: number; labelInternal: string; labelExternal: string; sortOrder?: number; active?: boolean;
}
export interface TaxonomySubcategoryInput extends TaxonomyCategoryInput {
  parentCode: number;
  categorizerDescription?: string | null;
  intakeEnabled?: boolean;
  intakeLabel?: string | null;
  intakeSortOrder?: number | null;
  aliases?: string[] | null;
}

export async function insertTaxonomyCategory(c: TaxonomyCategoryInput): Promise<void> {
  await execute(
    `INSERT INTO taxonomy_categories (code, label_internal, label_external, sort_order, active)
     VALUES ($1,$2,$3,$4,$5)`,
    [c.code, c.labelInternal, c.labelExternal, c.sortOrder ?? 0, c.active ?? true]
  );
}

export async function insertTaxonomySubcategory(s: TaxonomySubcategoryInput): Promise<void> {
  await execute(
    `INSERT INTO taxonomy_subcategories
       (code, parent_code, label_internal, label_external, sort_order, active,
        categorizer_description, intake_enabled, intake_label, intake_sort_order, aliases)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      s.code, s.parentCode, s.labelInternal, s.labelExternal, s.sortOrder ?? 0, s.active ?? true,
      s.categorizerDescription ?? null, s.intakeEnabled ?? false, s.intakeLabel ?? null,
      s.intakeSortOrder ?? null, s.aliases ? JSON.stringify(s.aliases) : null
    ]
  );
}

// Partial updates — `code` is immutable and never updated (nor `parent_code`: reparenting is deferred).
export async function updateTaxonomyCategory(
  code: number,
  patch: Partial<Pick<TaxonomyCategoryInput, 'labelInternal' | 'labelExternal' | 'sortOrder' | 'active'>>
): Promise<number> {
  const sets: string[] = []; const params: unknown[] = []; let i = 1;
  const add = (col: string, val: unknown) => { sets.push(`${col}=$${i++}`); params.push(val); };
  if (patch.labelInternal !== undefined) add('label_internal', patch.labelInternal);
  if (patch.labelExternal !== undefined) add('label_external', patch.labelExternal);
  if (patch.sortOrder !== undefined) add('sort_order', patch.sortOrder);
  if (patch.active !== undefined) add('active', patch.active);
  if (sets.length === 0) return 0;
  params.push(code);
  return execute(`UPDATE taxonomy_categories SET ${sets.join(', ')} WHERE code=$${i}`, params);
}

export async function updateTaxonomySubcategory(
  code: number,
  patch: Partial<Omit<TaxonomySubcategoryInput, 'code' | 'parentCode'>>
): Promise<number> {
  const sets: string[] = []; const params: unknown[] = []; let i = 1;
  const add = (col: string, val: unknown) => { sets.push(`${col}=$${i++}`); params.push(val); };
  if (patch.labelInternal !== undefined) add('label_internal', patch.labelInternal);
  if (patch.labelExternal !== undefined) add('label_external', patch.labelExternal);
  if (patch.sortOrder !== undefined) add('sort_order', patch.sortOrder);
  if (patch.active !== undefined) add('active', patch.active);
  if (patch.categorizerDescription !== undefined) add('categorizer_description', patch.categorizerDescription);
  if (patch.intakeEnabled !== undefined) add('intake_enabled', patch.intakeEnabled);
  if (patch.intakeLabel !== undefined) add('intake_label', patch.intakeLabel);
  if (patch.intakeSortOrder !== undefined) add('intake_sort_order', patch.intakeSortOrder);
  if (patch.aliases !== undefined) add('aliases', patch.aliases ? JSON.stringify(patch.aliases) : null);
  if (sets.length === 0) return 0;
  params.push(code);
  return execute(`UPDATE taxonomy_subcategories SET ${sets.join(', ')} WHERE code=$${i}`, params);
}

/** Inserts the given taxonomy into the (assumed-empty) tables in one transaction. Idempotent via ON CONFLICT. */
export async function seedTaxonomy(categories: ItemCategoryDefinition[]): Promise<void> {
  await withTransaction(async (client) => {
    for (const c of categories) {
      await client.query(
        `INSERT INTO taxonomy_categories (code, label_internal, label_external, sort_order, active)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO NOTHING`,
        [c.code, c.labelInternal ?? c.label, c.labelExternal ?? c.label, c.sortOrder ?? 0, c.active ?? true]
      );
      for (const s of c.subcategories) {
        await client.query(
          `INSERT INTO taxonomy_subcategories
             (code, parent_code, label_internal, label_external, sort_order, active,
              categorizer_description, intake_enabled, intake_label, intake_sort_order, aliases)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (code) DO NOTHING`,
          [
            s.code, c.code, s.labelInternal ?? s.label, s.labelExternal ?? s.label,
            s.sortOrder ?? 0, s.active ?? true, s.categorizerDescription ?? null,
            s.intakeEnabled ?? false, s.intakeLabel ?? null, s.intakeSortOrder ?? null,
            s.aliases ? JSON.stringify(s.aliases) : null
          ]
        );
      }
    }
  });
}

// --- Tenants registry (Phase 2 — docs/PLANNING_TENANCY.md) ---
// The app owns org data (docs/PLANNING_TENANCY.md §2a): seeded from the config map, then edited in
// the admin page. Authentik only holds users + groups; AuthentikGroup links the two.
export interface TenantRow {
  Id: string;
  Label: string | null;
  Active: boolean;
  CreatedAt: string | null;
}

export async function listTenants(): Promise<TenantRow[]> {
  return query<TenantRow>(`SELECT * FROM tenants ORDER BY "Id"`);
}

export async function getTenant(id: string): Promise<TenantRow | null> {
  return queryOne<TenantRow>(`SELECT * FROM tenants WHERE "Id" = $1`, [id]);
}

// --- Organisations admin (docs/PLANNING_TENANCY.md §2a) ---
export interface TenantAdminRow extends TenantRow {
  ContactEmail: string | null;
  AuthentikGroup: string | null;
  AuthentikSuperGroup: string | null;
  PublicStats: boolean;
}

export interface TenantSiteRow {
  Id: string;
  TenantId: string | null;
  Label: string;
  Floors: string[];
  SortOrder: number;
}

export async function listTenantsForAdmin(): Promise<TenantAdminRow[]> {
  return query<TenantAdminRow>(`SELECT * FROM tenants ORDER BY "Label" NULLS LAST, "Id"`);
}

export async function listTenantSites(): Promise<TenantSiteRow[]> {
  return query<TenantSiteRow>(
    `SELECT "Id","TenantId","Label","Floors","SortOrder" FROM tenant_sites ORDER BY "SortOrder", "Id"`
  );
}

export async function insertTenant(t: {
  id: string; label: string; contactEmail: string | null;
  authentikGroup: string | null; authentikSuperGroup: string | null;
}): Promise<void> {
  await execute(
    `INSERT INTO tenants ("Id","Label","Active","CreatedAt","ContactEmail","AuthentikGroup","AuthentikSuperGroup")
     VALUES ($1,$2,TRUE,$3,$4,$5,$6)`,
    [t.id, t.label, new Date().toISOString(), t.contactEmail, t.authentikGroup, t.authentikSuperGroup]
  );
}

export async function updateTenant(id: string, t: {
  label: string; active: boolean; contactEmail: string | null;
  authentikGroup: string | null; authentikSuperGroup: string | null; publicStats: boolean;
}): Promise<number> {
  return execute(
    `UPDATE tenants SET "Label"=$2, "Active"=$3, "ContactEmail"=$4, "AuthentikGroup"=$5, "AuthentikSuperGroup"=$6,
            "PublicStats"=$7
     WHERE "Id"=$1`,
    [id, t.label, t.active, t.contactEmail, t.authentikGroup, t.authentikSuperGroup, t.publicStats]
  );
}

/**
 * True only for an existing, active org that switched public stats on. Read from the DB rather than
 * the in-memory org directory: another app instance may have changed the switch.
 */
export async function isPublicStatsEnabled(id: string): Promise<boolean> {
  const row = await queryOne<{ ok: boolean }>(
    `SELECT ("Active" AND "PublicStats") AS ok FROM tenants WHERE "Id" = $1`,
    [id]
  );
  return row?.ok === true;
}

/**
 * Seeds an org from the config group map without overwriting admin edits: inserts it if missing,
 * otherwise only fills fields that are still empty (the DB is authoritative once edited).
 */
export async function seedTenant(t: {
  id: string; label: string | null; authentikGroup: string | null; authentikSuperGroup: string | null;
}): Promise<void> {
  await execute(
    `INSERT INTO tenants ("Id","Label","Active","CreatedAt","AuthentikGroup","AuthentikSuperGroup")
     VALUES ($1,$2,TRUE,$3,$4,$5)
     ON CONFLICT ("Id") DO UPDATE SET
       "Label" = COALESCE(tenants."Label", EXCLUDED."Label"),
       "AuthentikGroup" = COALESCE(tenants."AuthentikGroup", EXCLUDED."AuthentikGroup"),
       "AuthentikSuperGroup" = COALESCE(tenants."AuthentikSuperGroup", EXCLUDED."AuthentikSuperGroup")`,
    [t.id, t.label, new Date().toISOString(), t.authentikGroup, t.authentikSuperGroup]
  );
}

export async function countTenantSites(): Promise<number> {
  const row = await queryOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM tenant_sites`);
  return Number(row?.n ?? 0);
}

export async function insertTenantSite(site: {
  id: string; tenantId: string | null; label: string; floors: string[]; sortOrder?: number;
}): Promise<void> {
  await execute(
    `INSERT INTO tenant_sites ("Id","TenantId","Label","Floors","SortOrder","CreatedAt") VALUES ($1,$2,$3,$4::jsonb,$5,$6)`,
    [site.id, site.tenantId, site.label, JSON.stringify(site.floors), site.sortOrder ?? 0, new Date().toISOString()]
  );
}

export async function updateTenantSite(id: string, site: {
  tenantId: string | null; label: string; floors: string[]; sortOrder?: number;
}): Promise<number> {
  return execute(
    `UPDATE tenant_sites SET "TenantId"=$2, "Label"=$3, "Floors"=$4::jsonb, "SortOrder"=COALESCE($5, "SortOrder") WHERE "Id"=$1`,
    [id, site.tenantId, site.label, JSON.stringify(site.floors), site.sortOrder ?? null]
  );
}

export async function deleteTenantSite(id: string): Promise<number> {
  return execute(`DELETE FROM tenant_sites WHERE "Id"=$1`, [id]);
}

/** Shelves already minted on a site (optionally one floor). Shelf ids are S-<site>-<floor>-<n>. */
export async function countShelvesOnSite(siteId: string, floor?: string): Promise<number> {
  const prefix = floor ? `S-${siteId}-${floor}-` : `S-${siteId}-`;
  const row = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM boxes WHERE "BoxID" LIKE $1`,
    [prefix.replace(/[\\%_]/g, (c) => `\\${c}`) + '%']
  );
  return Number(row?.n ?? 0);
}

// --- Ownership lookups for the tenancy write guards (utils/write-guard.ts) ---
// `undefined` = row not found (the handler reports that itself); otherwise the raw owner column.
export async function getRowOwner(kind: 'item' | 'box' | 'ref', id: string): Promise<string | null | undefined> {
  const sql = kind === 'item'
    ? `SELECT "TenantId" AS owner FROM items WHERE "ItemUUID" = $1`
    : kind === 'box'
      ? `SELECT "TenantId" AS owner FROM boxes WHERE "BoxID" = $1`
      : `SELECT "ContributedByTenant" AS owner FROM item_refs WHERE "Artikel_Nummer" = $1`;
  const row = await queryOne<{ owner: string | null }>(sql, [id]);
  return row ? row.owner : undefined;
}

export async function getItemOwners(itemUUIDs: string[]): Promise<Map<string, string | null>> {
  const rows = await query<{ id: string; owner: string | null }>(
    `SELECT "ItemUUID" AS id, "TenantId" AS owner FROM items WHERE "ItemUUID" = ANY($1::text[])`,
    [itemUUIDs]
  );
  return new Map(rows.map((r) => [r.id, r.owner]));
}

export async function getRefOwners(artikelNummern: string[]): Promise<Map<string, string | null>> {
  const rows = await query<{ id: string; owner: string | null }>(
    `SELECT "Artikel_Nummer" AS id, "ContributedByTenant" AS owner FROM item_refs WHERE "Artikel_Nummer" = ANY($1::text[])`,
    [artikelNummern]
  );
  return new Map(rows.map((r) => [r.id, r.owner]));
}

export async function listRecentBoxes(): Promise<any[]> {
  return query(
    `SELECT "BoxID","LocationId","Label","UpdatedAt" FROM boxes
     WHERE $1 OR COALESCE("TenantId", $3) = $2
     ORDER BY "UpdatedAt" DESC, "BoxID" DESC LIMIT 5`,
    writeScopeParams()
  );
}

// ---------------------------------------------------------------------------
// Agentic runs
// ---------------------------------------------------------------------------

export async function upsertAgenticRun(params: {
  Artikel_Nummer: string;
  SearchQuery?: string | null;
  LastSearchLinksJson?: string | null;
  Status: string;
  LastModified: string;
  ReviewState: string;
  ReviewedBy?: string | null;
  LastReviewDecision?: string | null;
  LastReviewNotes?: string | null;
  Confidence?: number | null;
  SpecContractVersion?: number | null;
  StandardsVersion?: number | null;
  FindingsJson?: string | null;
}): Promise<void> {
  await execute(
    `INSERT INTO agentic_runs ("Artikel_Nummer","SearchQuery","LastSearchLinksJson","Status","LastModified","ReviewState","ReviewedBy","LastReviewDecision","LastReviewNotes","Confidence","SpecContractVersion","FindingsJson","StandardsVersion")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT("Artikel_Nummer") DO UPDATE SET
       "SearchQuery"=COALESCE(EXCLUDED."SearchQuery",agentic_runs."SearchQuery"),
       "LastSearchLinksJson"=COALESCE(EXCLUDED."LastSearchLinksJson",agentic_runs."LastSearchLinksJson"),
       "Status"=EXCLUDED."Status",
       "LastModified"=EXCLUDED."LastModified",
       "ReviewState"=EXCLUDED."ReviewState",
       "ReviewedBy"=EXCLUDED."ReviewedBy",
       "LastReviewDecision"=COALESCE(EXCLUDED."LastReviewDecision",agentic_runs."LastReviewDecision"),
       "LastReviewNotes"=COALESCE(EXCLUDED."LastReviewNotes",agentic_runs."LastReviewNotes"),
       "Confidence"=COALESCE(EXCLUDED."Confidence",agentic_runs."Confidence"),
       "SpecContractVersion"=COALESCE(EXCLUDED."SpecContractVersion",agentic_runs."SpecContractVersion"),
       "StandardsVersion"=COALESCE(EXCLUDED."StandardsVersion",agentic_runs."StandardsVersion"),
       "FindingsJson"=COALESCE(EXCLUDED."FindingsJson",agentic_runs."FindingsJson"),
       "RetryCount"=CASE WHEN EXCLUDED."Status"='queued' THEN 0 ELSE agentic_runs."RetryCount" END,
       "NextRetryAt"=CASE WHEN EXCLUDED."Status"='queued' THEN NULL ELSE agentic_runs."NextRetryAt" END,
       "LastError"=CASE WHEN EXCLUDED."Status"='queued' THEN NULL ELSE agentic_runs."LastError" END,
       "LastAttemptAt"=CASE WHEN EXCLUDED."Status"='queued' THEN NULL ELSE agentic_runs."LastAttemptAt" END`,
    [params.Artikel_Nummer, params.SearchQuery ?? null, params.LastSearchLinksJson ?? null, params.Status, params.LastModified, params.ReviewState, params.ReviewedBy ?? null, params.LastReviewDecision ?? null, params.LastReviewNotes ?? null, params.Confidence ?? null, params.SpecContractVersion ?? null, params.FindingsJson ?? null, params.StandardsVersion ?? null]
  );
}

export async function getAgenticRun(artikelNummer: string): Promise<AgenticRun | null> {
  return queryOne<AgenticRun>(
    `SELECT "Id","Artikel_Nummer","SearchQuery","LastSearchLinksJson","Status","LastModified","ReviewState","ReviewedBy",
            "LastReviewDecision","LastReviewNotes","RetryCount","NextRetryAt","LastError","LastAttemptAt","Confidence","SpecContractVersion","StandardsVersion","FindingsJson"
     FROM agentic_runs WHERE "Artikel_Nummer"=$1`,
    [artikelNummer]
  );
}

// Idle self-heal sweeper: settled runs joined to their item ref, oldest-first, with the stored contract
// + standards versions and the data needed to compute the gap in code (versions live in JSON, not SQL).
// `statuses` selects which run states to include (default: the settled approved states); the pending-
// review self-heal (AUTO_REVIEW) passes 'review' in as well. The run's `Status` is returned so the
// planner can treat review items differently (never silently restamp one — it still needs a re-judge).
// Optional pre-filter for the self-heal sweep: only rows whose subcategory has a spec contract AND that are
// stale on either axis (contract version below the subcategory's current one, or standards version below
// `standardsVersion`). Contract files live on disk, so the caller resolves the per-subcategory versions.
export interface ContractAuditStaleFilter {
  contractVersions: Array<{ subCategory: number; version: number }>;
  standardsVersion: number | null;
  offset?: number;
}

export async function listContractAuditCandidates(
  limit: number,
  statuses: readonly string[] = ['approved', 'auto_approved'],
  staleFilter?: ContractAuditStaleFilter
): Promise<Array<{
  Artikel_Nummer: string;
  Status: string;
  SpecContractVersion: number | null;
  StandardsVersion: number | null;
  Langtext: string | null;
  SubCategory: number | null;
  Artikelbeschreibung: string | null;
}>> {
  const list = statuses.length > 0 ? statuses : ['approved', 'auto_approved'];
  const placeholders = list.map((_, i) => `$${i + 2}`).join(',');
  if (!staleFilter) {
    return query(
      `SELECT r."Artikel_Nummer", r."Status", r."SpecContractVersion", r."StandardsVersion",
              i."Langtext", ROUND(NULLIF(i."Unterkategorien_A", '')::NUMERIC)::INTEGER AS "SubCategory",
              i."Artikelbeschreibung"
       FROM agentic_runs r
       JOIN item_refs i ON i."Artikel_Nummer" = r."Artikel_Nummer"
       WHERE r."Status" IN (${placeholders})
         AND i."Unterkategorien_A" IS NOT NULL
       ORDER BY r."LastModified" ASC
       LIMIT $1`,
      [limit, ...list]
    );
  }
  if (staleFilter.contractVersions.length === 0) return [];
  // Filtering BEFORE the LIMIT is the point: the unfiltered oldest-N window was permanently occupied by
  // contract-less / current rows the sweep never touches, so it never reached anything actionable.
  const n = list.length;
  return query(
    `WITH cv AS (SELECT * FROM unnest($${n + 2}::int[], $${n + 3}::int[]) AS cv(sub, ver)),
     c AS (
       SELECT r."Artikel_Nummer", r."Status", r."SpecContractVersion", r."StandardsVersion", r."LastModified", r."Id",
              i."Langtext", ROUND(NULLIF(i."Unterkategorien_A", '')::NUMERIC)::INTEGER AS "SubCategory",
              i."Artikelbeschreibung"
       FROM agentic_runs r
       JOIN item_refs i ON i."Artikel_Nummer" = r."Artikel_Nummer"
       WHERE r."Status" IN (${placeholders})
         AND i."Unterkategorien_A" IS NOT NULL
     )
     SELECT c."Artikel_Nummer", c."Status", c."SpecContractVersion", c."StandardsVersion",
            c."Langtext", c."SubCategory", c."Artikelbeschreibung"
     FROM c
     JOIN cv ON cv.sub = c."SubCategory"
     WHERE c."SpecContractVersion" IS NULL
        OR c."SpecContractVersion" < cv.ver
        OR ($${n + 4}::int IS NOT NULL AND (c."StandardsVersion" IS NULL OR c."StandardsVersion" < $${n + 4}::int))
     ORDER BY c."LastModified" ASC, c."Id" ASC
     LIMIT $1 OFFSET $${n + 5}`,
    [
      limit,
      ...list,
      staleFilter.contractVersions.map((c) => c.subCategory),
      staleFilter.contractVersions.map((c) => c.version),
      staleFilter.standardsVersion,
      Math.max(0, staleFilter.offset ?? 0)
    ]
  );
}

// Distinct subcategories among self-heal-eligible runs, so the caller can resolve which have a spec contract.
export async function listContractAuditSubcategories(statuses: readonly string[]): Promise<number[]> {
  if (statuses.length === 0) return [];
  const placeholders = statuses.map((_, i) => `$${i + 1}`).join(',');
  const rows = await query<{ SubCategory: number | null }>(
    `SELECT DISTINCT ROUND(NULLIF(i."Unterkategorien_A", '')::NUMERIC)::INTEGER AS "SubCategory"
     FROM agentic_runs r
     JOIN item_refs i ON i."Artikel_Nummer" = r."Artikel_Nummer"
     WHERE r."Status" IN (${placeholders})
       AND i."Unterkategorien_A" IS NOT NULL`,
    [...statuses]
  );
  return rows.map((row) => row.SubCategory).filter((sub): sub is number => typeof sub === 'number');
}

// All runs with their status, stored findings snapshot, and subcategory — the raw material for the
// cockpit's findings aggregation and status chart. LEFT JOIN so a run whose ref is gone still counts
// toward the status distribution (its subcategory is then null). FindingsJson is the run-time snapshot
// (persisted per run), aggregated here instead of recomputing per item on read.
export async function listRunsForFindingsAggregation(): Promise<Array<{
  Artikel_Nummer: string;
  Status: string;
  FindingsJson: string | null;
  SubCategory: number | null;
}>> {
  return query(
    `SELECT r."Artikel_Nummer", r."Status", r."FindingsJson",
            ROUND(NULLIF(i."Unterkategorien_A", '')::NUMERIC)::INTEGER AS "SubCategory"
     FROM agentic_runs r
     LEFT JOIN item_refs i ON i."Artikel_Nummer" = r."Artikel_Nummer"`
  );
}

// Items rejected in review that carry reviewer notes — the self-heal sweep re-runs these with the notes
// as extraction guidance ("note 'Do X' → corrected next run"). Oldest-first so the longest-waiting
// correction is picked first. The stored notes already fold in the reviewer's before→after diff
// (AgenticReviewWizard), so they are directly usable as a rework instruction.
export async function listRejectedRunsWithNotes(limit: number): Promise<Array<{
  Artikel_Nummer: string;
  LastReviewNotes: string;
  Artikelbeschreibung: string | null;
}>> {
  return query(
    `SELECT r."Artikel_Nummer", r."LastReviewNotes", i."Artikelbeschreibung"
     FROM agentic_runs r
     LEFT JOIN item_refs i ON i."Artikel_Nummer" = r."Artikel_Nummer"
     WHERE r."Status" = $2 AND r."LastReviewNotes" IS NOT NULL AND btrim(r."LastReviewNotes") <> ''
     ORDER BY r."LastModified" ASC
     LIMIT $1`,
    [limit, AGENTIC_RUN_STATUS_REJECTED]
  );
}

// Count of rejected-with-notes items awaiting a self-heal correction run — the cockpit's "the reject→
// correct loop has a backlog" signal (cheap COUNT, no row payload).
export async function countRejectedRunsWithNotes(): Promise<number> {
  const row = await queryOne<{ n: string | number }>(
    `SELECT COUNT(*)::int AS n FROM agentic_runs
     WHERE "Status" = $1 AND "LastReviewNotes" IS NOT NULL AND btrim("LastReviewNotes") <> ''`,
    [AGENTIC_RUN_STATUS_REJECTED]
  );
  return Number(row?.n ?? 0);
}

// Cheap re-stamp when an item is already complete under the new contract (no rerun needed).
export async function stampAgenticRunContractVersion(artikelNummer: string, version: number): Promise<void> {
  await execute(
    `UPDATE agentic_runs SET "SpecContractVersion"=$1 WHERE "Artikel_Nummer"=$2`,
    [version, artikelNummer]
  );
}

export async function updateAgenticRunStatus(params: {
  Artikel_Nummer: string;
  Status: string;
  SearchQuery?: string | null;
  LastSearchLinksJson?: string | null;
  LastSearchLinksJsonIsSet?: boolean;
  LastModified: string;
  ReviewState: string;
  ReviewedBy?: string | null;
  ReviewedByIsSet?: boolean;
  LastReviewDecision?: string | null;
  LastReviewDecisionIsSet?: boolean;
  LastReviewNotes?: string | null;
  LastReviewNotesIsSet?: boolean;
  RetryCount?: number | null;
  RetryCountIsSet?: boolean;
  NextRetryAt?: string | null;
  NextRetryAtIsSet?: boolean;
  LastError?: string | null;
  LastErrorIsSet?: boolean;
  LastAttemptAt?: string | null;
  LastAttemptAtIsSet?: boolean;
}): Promise<number> {
  return execute(
    `UPDATE agentic_runs SET
       "Status"=$2,
       "SearchQuery"=COALESCE($3,"SearchQuery"),
       "LastSearchLinksJson"=CASE WHEN $4 THEN $5 ELSE "LastSearchLinksJson" END,
       "LastModified"=$6,
       "ReviewState"=$7,
       "ReviewedBy"=CASE WHEN $8 THEN $9 ELSE "ReviewedBy" END,
       "LastReviewDecision"=CASE WHEN $10 THEN COALESCE($11,"LastReviewDecision") ELSE "LastReviewDecision" END,
       "LastReviewNotes"=CASE WHEN $12 THEN COALESCE($13,"LastReviewNotes") ELSE "LastReviewNotes" END,
       "RetryCount"=CASE WHEN $14 THEN $15 ELSE "RetryCount" END,
       "NextRetryAt"=CASE WHEN $16 THEN $17 ELSE "NextRetryAt" END,
       "LastError"=CASE WHEN $18 THEN $19 ELSE "LastError" END,
       "LastAttemptAt"=CASE WHEN $20 THEN $21 ELSE "LastAttemptAt" END
     WHERE "Artikel_Nummer"=$1`,
    [
      params.Artikel_Nummer,
      params.Status,
      params.SearchQuery ?? null,
      params.LastSearchLinksJsonIsSet ?? false, params.LastSearchLinksJson ?? null,
      params.LastModified,
      params.ReviewState,
      params.ReviewedByIsSet ?? false, params.ReviewedBy ?? null,
      params.LastReviewDecisionIsSet ?? false, params.LastReviewDecision ?? null,
      params.LastReviewNotesIsSet ?? false, params.LastReviewNotes ?? null,
      params.RetryCountIsSet ?? false, params.RetryCount ?? 0,
      params.NextRetryAtIsSet ?? false, params.NextRetryAt ?? null,
      params.LastErrorIsSet ?? false, params.LastError ?? null,
      params.LastAttemptAtIsSet ?? false, params.LastAttemptAt ?? null
    ]
  );
}

export async function updateAgenticReview(params: {
  Artikel_Nummer: string;
  ReviewState: string;
  ReviewedBy: string | null;
  LastModified: string;
  LastReviewDecision: string | null;
  LastReviewNotes: string | null;
  Status?: string | null;
}): Promise<void> {
  await execute(
    `UPDATE agentic_runs SET
       "ReviewState"=$2,"ReviewedBy"=$3,"LastModified"=$4,
       "LastReviewDecision"=$5,"LastReviewNotes"=$6,
       "Status"=COALESCE($7,"Status")
     WHERE "Artikel_Nummer"=$1`,
    [params.Artikel_Nummer, params.ReviewState, params.ReviewedBy, params.LastModified, params.LastReviewDecision, params.LastReviewNotes, params.Status ?? null]
  );
}

export async function insertAgenticRunReviewHistoryEntry(params: {
  Artikel_Nummer: string;
  Status: string;
  ReviewState: string;
  ReviewDecision: string | null;
  ReviewNotes: string | null;
  ReviewMetadata: string | null;
  ReviewedBy: string | null;
  RecordedAt: string;
}): Promise<void> {
  await execute(
    `INSERT INTO agentic_run_review_history ("Artikel_Nummer","Status","ReviewState","ReviewDecision","ReviewNotes","ReviewMetadata","ReviewedBy","RecordedAt")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [params.Artikel_Nummer, params.Status, params.ReviewState, params.ReviewDecision, params.ReviewNotes, params.ReviewMetadata, params.ReviewedBy, params.RecordedAt]
  );
}

export async function listAgenticRunReviewHistory(artikelNummer: string): Promise<AgenticRunReviewHistoryEntry[]> {
  const normalizedArtikelNummer = typeof artikelNummer === 'string' ? artikelNummer.trim() : '';
  if (!normalizedArtikelNummer) return [];
  try {
    return query<AgenticRunReviewHistoryEntry>(
      `SELECT "Id","Artikel_Nummer","Status","ReviewState","ReviewDecision","ReviewNotes","ReviewMetadata","ReviewedBy","RecordedAt"
       FROM agentic_run_review_history WHERE "Artikel_Nummer"=$1 ORDER BY "RecordedAt" ASC, "Id" ASC`,
      [normalizedArtikelNummer]
    );
  } catch (err) {
    console.error('[db] Failed to list agentic run review history', { artikelNummer: normalizedArtikelNummer, error: err });
    throw err;
  }
}

export async function listRecentAgenticRunReviewHistoryBySubcategory(subcategory: number, limit = 10): Promise<AgenticRunReviewHistoryEntry[]> {
  const normalizedSubcategory = Number.isInteger(subcategory) ? subcategory : Number.parseInt(String(subcategory), 10);
  const normalizedLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 50) : 10;
  if (!Number.isInteger(normalizedSubcategory) || normalizedSubcategory <= 0) return [];
  try {
    return query<AgenticRunReviewHistoryEntry>(
      `SELECT h."Id",h."Artikel_Nummer",h."Status",h."ReviewState",h."ReviewDecision",h."ReviewNotes",h."ReviewMetadata",h."ReviewedBy",h."RecordedAt"
       FROM agentic_run_review_history h
       JOIN item_refs r ON r."Artikel_Nummer"=h."Artikel_Nummer"
       WHERE ROUND(NULLIF(r."Unterkategorien_A", '')::NUMERIC)::INTEGER=$1
         AND (LOWER(COALESCE(h."ReviewState",'')) IN ('approved','rejected') OR COALESCE(TRIM(h."ReviewDecision"),'') <> '')
       ORDER BY h."RecordedAt" DESC, h."Id" DESC LIMIT $2`,
      [normalizedSubcategory, normalizedLimit]
    );
  } catch (err) {
    console.error('[db] Failed to list recent agentic run review history by subcategory', { subcategory: normalizedSubcategory, error: err });
    throw err;
  }
}

// --- Agentic run snapshots (versioned enriched-state history) ---

const AGENTIC_SNAPSHOT_KEEP_RECENT = 4;

function parseSnapshotRow(row: {
  Id: number;
  Artikel_Nummer: string;
  RunId: number | null;
  CreatedAt: string;
  Reason: string;
  CapturedReviewState: string | null;
  Actor: string | null;
  TriggerReason: string | null;
  SchemaVersion: number;
  FieldsJson: string;
}): AgenticRunSnapshot {
  let fields: AgenticSnapshotFields = {};
  try {
    const parsed = JSON.parse(row.FieldsJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      fields = parsed as AgenticSnapshotFields;
    }
  } catch (err) {
    console.warn('[db] Failed to parse agentic snapshot FieldsJson', { id: row.Id, error: err });
  }
  return {
    Id: row.Id,
    Artikel_Nummer: row.Artikel_Nummer,
    RunId: row.RunId,
    CreatedAt: row.CreatedAt,
    Reason: (row.Reason as AgenticRunSnapshotReason) ?? 'pre-run',
    CapturedReviewState: row.CapturedReviewState,
    Actor: row.Actor,
    TriggerReason: row.TriggerReason,
    SchemaVersion: row.SchemaVersion,
    Fields: fields
  };
}

export async function insertAgenticRunSnapshot(params: {
  Artikel_Nummer: string;
  RunId?: number | null;
  Reason: AgenticRunSnapshotReason;
  CapturedReviewState?: string | null;
  Actor?: string | null;
  TriggerReason?: string | null;
  SchemaVersion?: number;
  Fields: AgenticSnapshotFields;
  CreatedAt?: string;
}): Promise<void> {
  const artikelNummer = typeof params.Artikel_Nummer === 'string' ? params.Artikel_Nummer.trim() : '';
  if (!artikelNummer) return;
  const createdAt = params.CreatedAt ?? new Date().toISOString();
  await execute(
    `INSERT INTO agentic_run_snapshots
       ("Artikel_Nummer","RunId","CreatedAt","Reason","CapturedReviewState","Actor","TriggerReason","SchemaVersion","FieldsJson")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      artikelNummer,
      params.RunId ?? null,
      createdAt,
      params.Reason,
      params.CapturedReviewState ?? null,
      params.Actor ?? null,
      params.TriggerReason ?? null,
      params.SchemaVersion ?? 1,
      JSON.stringify(params.Fields ?? {})
    ]
  );
}

// Retention: keep the 4 most recent snapshots PLUS the most recent approved-state snapshot even if it
// falls outside that window — so an item can always be rolled back to its last known-good state.
export async function pruneAgenticRunSnapshots(artikelNummer: string): Promise<void> {
  const normalized = typeof artikelNummer === 'string' ? artikelNummer.trim() : '';
  if (!normalized) return;
  try {
    await execute(
      `DELETE FROM agentic_run_snapshots
       WHERE "Artikel_Nummer" = $1
         AND "Id" NOT IN (
           SELECT "Id" FROM agentic_run_snapshots
           WHERE "Artikel_Nummer" = $1
           ORDER BY "CreatedAt" DESC, "Id" DESC
           LIMIT $2
         )
         AND "Id" NOT IN (
           SELECT "Id" FROM agentic_run_snapshots
           WHERE "Artikel_Nummer" = $1
             AND LOWER(COALESCE("CapturedReviewState", '')) IN ('approved','auto_approved')
           ORDER BY "CreatedAt" DESC, "Id" DESC
           LIMIT 1
         )`,
      [normalized, AGENTIC_SNAPSHOT_KEEP_RECENT]
    );
  } catch (err) {
    console.warn('[db] Failed to prune agentic run snapshots', { artikelNummer: normalized, error: err });
  }
}

export async function listAgenticRunSnapshots(artikelNummer: string, limit = 20): Promise<AgenticRunSnapshot[]> {
  const normalized = typeof artikelNummer === 'string' ? artikelNummer.trim() : '';
  if (!normalized) return [];
  const normalizedLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 50) : 20;
  const rows = await query<Parameters<typeof parseSnapshotRow>[0]>(
    `SELECT "Id","Artikel_Nummer","RunId","CreatedAt","Reason","CapturedReviewState","Actor","TriggerReason","SchemaVersion","FieldsJson"
     FROM agentic_run_snapshots WHERE "Artikel_Nummer"=$1
     ORDER BY "CreatedAt" DESC, "Id" DESC LIMIT $2`,
    [normalized, normalizedLimit]
  );
  return rows.map(parseSnapshotRow);
}

export async function getAgenticRunSnapshotById(id: number, artikelNummer: string): Promise<AgenticRunSnapshot | null> {
  const normalized = typeof artikelNummer === 'string' ? artikelNummer.trim() : '';
  if (!normalized || !Number.isInteger(id)) return null;
  const row = await queryOne<Parameters<typeof parseSnapshotRow>[0]>(
    `SELECT "Id","Artikel_Nummer","RunId","CreatedAt","Reason","CapturedReviewState","Actor","TriggerReason","SchemaVersion","FieldsJson"
     FROM agentic_run_snapshots WHERE "Id"=$1 AND "Artikel_Nummer"=$2`,
    [id, normalized]
  );
  return row ? parseSnapshotRow(row) : null;
}

export async function persistAgenticRunError(params: { artikelNummer: string; error: string | null; attemptAt?: string | null }): Promise<void> {
  const artikelNummer = typeof params.artikelNummer === 'string' ? params.artikelNummer.trim() : '';
  if (!artikelNummer) {
    console.warn('[db] Skipping agentic run error persistence for empty Artikel_Nummer');
    return;
  }
  const normalizedError =
    typeof params.error === 'string' && params.error.trim()
      ? params.error.trim().slice(0, 500)
      : params.error === null ? null : String(params.error).slice(0, 500);
  const attemptAt = params.attemptAt ?? new Date().toISOString();
  try {
    const count = await execute(
      `UPDATE agentic_runs SET "LastError"=$2,"LastAttemptAt"=COALESCE($3,"LastAttemptAt"),"LastModified"=COALESCE($3,"LastModified")
       WHERE "Artikel_Nummer"=$1`,
      [artikelNummer, normalizedError, attemptAt]
    );
    if (count === 0) console.warn('[db] Agentic run error persistence affected zero rows', { artikelNummer });
  } catch (err) {
    console.error('[db] Failed to persist agentic run error', { artikelNummer, error: err });
    throw err;
  }
}

// Persist the search results for a run as soon as they are retrieved, independent of the run's
// status/outcome. This is what lets an automatic retry of a failed/cancelled run reuse the stored
// search (skipSearch) instead of re-billing the search provider — the normal LastSearchLinksJson
// write only happens on the terminal result dispatch, which a failed run never reaches.
export async function persistAgenticSearchLinks(artikelNummer: string, linksJson: string | null): Promise<void> {
  const trimmed = typeof artikelNummer === 'string' ? artikelNummer.trim() : '';
  if (!trimmed) return;
  try {
    await execute(
      `UPDATE agentic_runs SET "LastSearchLinksJson"=$2 WHERE "Artikel_Nummer"=$1`,
      [trimmed, linksJson ?? null]
    );
  } catch (err) {
    console.error('[db] Failed to persist agentic search links', { artikelNummer: trimmed, error: err });
    throw err;
  }
}

export type AgenticRunQueueUpdate = {
  Artikel_Nummer: string;
  Status?: string | null;
  LastModified: string;
  RetryCount: number;
  NextRetryAt: string | null;
  LastError: string | null;
  LastAttemptAt: string;
};

export async function claimQueuedAgenticRuns(limit = 5, maxRunning?: number): Promise<AgenticRun[]> {
  const effectiveLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 5;
  // Optional hard cap on total 'running' runs, enforced inside this atomic statement. The caller's
  // availableSlots read is not atomic with the claim, so passing the cap here makes the claim itself
  // refuse to promote past it: LIMIT is clamped to (cap - current running count), computed in the same
  // statement that does the promotion. This is the guarantee the removed per-invocation count-gate used
  // to provide (see agentic index.ts), now at the claim layer. When omitted, only `limit` applies.
  const cap = Number.isFinite(maxRunning) && (maxRunning ?? -1) >= 0 ? Math.floor(maxRunning as number) : null;
  const now = new Date().toISOString();
  try {
    // Atomic SELECT FOR UPDATE SKIP LOCKED + UPDATE in one statement so concurrent instances
    // can never claim the same run. SKIP LOCKED makes competing instances skip locked rows
    // rather than block, and the rows are immediately moved to 'running' before any other
    // instance can see them as 'queued'.
    return query<AgenticRun>(
      `WITH free_slots AS (
         SELECT CASE
                  WHEN $3::int IS NULL THEN $1::int
                  ELSE LEAST($1::int, GREATEST(0, $3::int - (SELECT COUNT(*)::int FROM agentic_runs WHERE "Status" = 'running')))
                END AS n
       ),
       next_runs AS (
         SELECT "Id"
         FROM agentic_runs
         WHERE "Status" = 'queued' AND ("NextRetryAt" IS NULL OR "NextRetryAt" <= $2)
         ORDER BY "LastModified" ASC, "Id" ASC
         LIMIT (SELECT n FROM free_slots)
         FOR UPDATE SKIP LOCKED
       )
       UPDATE agentic_runs
       SET "Status" = 'running',
           "LastModified" = $2,
           "LastAttemptAt" = $2,
           "NextRetryAt" = NULL,
           "LastError" = NULL
       FROM next_runs
       WHERE agentic_runs."Id" = next_runs."Id"
       RETURNING agentic_runs.*`,
      [effectiveLimit, now, cap]
    );
  } catch (err) {
    console.error('[db] Failed to claim queued agentic runs', err);
    throw err;
  }
}

// The keep-busy feeder only spends model capacity on refs with at least one physical instance: ref-only
// catalogue rows (ERP/CSV imports) flooded the queue with work nobody could see or use. Manual triggers
// (KI tab, bulk queue, restart) write 'queued' directly and never pass through the feeder, so they still
// work for ref-only items.
const AUTO_FEED_REQUIRES_INSTANCE_SQL = (artikelNummerColumn: string): string =>
  `EXISTS (SELECT 1 FROM items it WHERE it."Artikel_Nummer" = ${artikelNummerColumn})`;

export async function claimNotStartedAgenticRuns(limit = 3): Promise<AgenticRun[]> {
  const effectiveLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 3;
  const now = new Date().toISOString();
  try {
    // Keep-busy auto-feeder: promote never-started runs into the waiting queue ('notStarted' → 'queued')
    // so the normal queued→running dispatch can drain them. Deliberately limited to 'notStarted': a
    // 'failed' run is terminal until manually re-triggered and a 'cancelled' run is an explicit operator
    // stop — auto-resurrecting either one caused an unstoppable retry storm, so all other states stay
    // idle. Promotion to 'queued' is not an attempt, so RetryCount/LastAttemptAt are left untouched; the
    // queued→running claim records the attempt when it actually runs. FOR UPDATE SKIP LOCKED keeps
    // concurrent dispatchers from claiming the same row.
    return query<AgenticRun>(
      `WITH next_runs AS (
         SELECT "Id"
         FROM agentic_runs
         WHERE "Status" = 'notStarted'
           AND "SearchQuery" IS NOT NULL AND TRIM("SearchQuery") != ''
           AND ${AUTO_FEED_REQUIRES_INSTANCE_SQL('agentic_runs."Artikel_Nummer"')}
         ORDER BY "LastModified" ASC, "Id" ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE agentic_runs
       SET "Status" = 'queued',
           "LastModified" = $2,
           "NextRetryAt" = NULL,
           "LastError" = NULL
       FROM next_runs
       WHERE agentic_runs."Id" = next_runs."Id"
       RETURNING agentic_runs.*`,
      [effectiveLimit, now]
    );
  } catch (err) {
    console.error('[db] Failed to claim notStarted agentic runs for queue', err);
    throw err;
  }
}

// The run-less refs the enrol step WOULD create runs for (same WHERE/ORDER/LIMIT as enrolItemRefsWithoutAgenticRun),
// with the content the enrol-time triage needs to decide validate-only vs. full run (no LLM). Listing then
// enrolling with the same ordering means the two see the same rows; a race is covered by the enrol's
// ON CONFLICT and the triage being best-effort.
export async function listItemRefsWithoutAgenticRun(limit = 3): Promise<Array<{
  Artikel_Nummer: string;
  Artikelbeschreibung: string | null;
  Langtext: string | null;
  Unterkategorien_A: number | null;
}>> {
  const effectiveLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 3;
  return query(
    `SELECT i."Artikel_Nummer", i."Artikelbeschreibung", i."Langtext",
            ROUND(NULLIF(i."Unterkategorien_A", '')::NUMERIC)::INTEGER AS "Unterkategorien_A"
     FROM item_refs i
     WHERE NOT EXISTS (SELECT 1 FROM agentic_runs r WHERE r."Artikel_Nummer" = i."Artikel_Nummer")
       AND TRIM(COALESCE(i."Artikelbeschreibung", '')) <> ''
       AND ${AUTO_FEED_REQUIRES_INSTANCE_SQL('i."Artikel_Nummer"')}
     ORDER BY i."Artikel_Nummer" ASC
     LIMIT $1`,
    [effectiveLimit]
  );
}

export async function enrolItemRefsWithoutAgenticRun(limit = 3): Promise<number> {
  const effectiveLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 3;
  const now = new Date().toISOString();
  try {
    // Lazy enrolment for the keep-busy feeder: refs that never got an agentic_runs row (bulk imports,
    // intake, legacy data) were invisible to it. Enrolling only as many as there are free waiting slots —
    // instead of a one-off backfill — keeps the notStarted pool small and lets the whole catalogue trickle
    // through the capped queue. Only refs with an instance (see AUTO_FEED_REQUIRES_INSTANCE_SQL); ON CONFLICT
    // covers a racing create/instance.
    return execute(
      `INSERT INTO agentic_runs ("Artikel_Nummer","SearchQuery","Status","LastModified","ReviewState")
       SELECT i."Artikel_Nummer", TRIM(i."Artikelbeschreibung"), 'notStarted', $2, 'not_required'
       FROM item_refs i
       WHERE NOT EXISTS (SELECT 1 FROM agentic_runs r WHERE r."Artikel_Nummer" = i."Artikel_Nummer")
         AND TRIM(COALESCE(i."Artikelbeschreibung", '')) <> ''
         AND ${AUTO_FEED_REQUIRES_INSTANCE_SQL('i."Artikel_Nummer"')}
       ORDER BY i."Artikel_Nummer" ASC
       LIMIT $1
       ON CONFLICT ("Artikel_Nummer") DO NOTHING`,
      [effectiveLimit, now]
    );
  } catch (err) {
    console.error('[db] Failed to enrol item refs without agentic run', err);
    throw err;
  }
}

export async function updateQueuedAgenticRunQueueState(update: AgenticRunQueueUpdate): Promise<void> {
  try {
    const count = await execute(
      `UPDATE agentic_runs SET
         "Status"=COALESCE($2,"Status"),
         "LastModified"=$3,
         "RetryCount"=$4,
         "NextRetryAt"=$5,
         "LastError"=$6,
         "LastAttemptAt"=$7
       WHERE "Artikel_Nummer"=$1`,
      [update.Artikel_Nummer, update.Status ?? null, update.LastModified, update.RetryCount, update.NextRetryAt ?? null, update.LastError ?? null, update.LastAttemptAt]
    );
    if (count === 0) console.warn('[db] Agentic run queue update had no effect', { artikelNummer: update.Artikel_Nummer });
  } catch (err) {
    console.error('[db] Failed to update queued agentic run state', { artikelNummer: update.Artikel_Nummer, error: err });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Agentic request logs
// ---------------------------------------------------------------------------

export async function upsertAgenticRequestLog(log: AgenticRequestLogUpsert): Promise<void> {
  const uuid = typeof log.UUID === 'string' ? log.UUID.trim() : '';
  if (!uuid) {
    console.warn('[db] Skipping agentic request log upsert due to missing UUID');
    return;
  }
  const now = new Date().toISOString();
  const createdAt = toIsoString(log.CreatedAt) ?? now;
  const updatedAt = toIsoString(log.UpdatedAt) ?? now;
  const notifiedAt = toIsoString(log.NotifiedAt) ?? null;
  const errorIsSet = Object.prototype.hasOwnProperty.call(log, 'Error');
  const lastNotificationErrorIsSet = Object.prototype.hasOwnProperty.call(log, 'LastNotificationError');

  try {
    await execute(
      `INSERT INTO agentic_request_logs ("UUID","Search","Status","Error","CreatedAt","UpdatedAt","NotifiedAt","LastNotificationError","PayloadJson")
       VALUES ($1,$2,$3,$4,COALESCE($5,$6),COALESCE($7,$6),$8,$9,$10)
       ON CONFLICT("UUID") DO UPDATE SET
         "Search"=COALESCE(EXCLUDED."Search",agentic_request_logs."Search"),
         "Status"=COALESCE(EXCLUDED."Status",agentic_request_logs."Status"),
         "Error"=CASE WHEN $11 THEN EXCLUDED."Error" ELSE agentic_request_logs."Error" END,
         "UpdatedAt"=COALESCE(EXCLUDED."UpdatedAt",agentic_request_logs."UpdatedAt"),
         "NotifiedAt"=COALESCE(EXCLUDED."NotifiedAt",agentic_request_logs."NotifiedAt"),
         "LastNotificationError"=CASE WHEN $12 THEN EXCLUDED."LastNotificationError" ELSE agentic_request_logs."LastNotificationError" END,
         "PayloadJson"=COALESCE(EXCLUDED."PayloadJson",agentic_request_logs."PayloadJson")`,
      [
        uuid,
        asNullableTrimmedString(log.Search),
        asNullableTrimmedString(log.Status),
        errorIsSet ? asNullableString(log.Error) : null,
        createdAt, now,
        updatedAt,
        notifiedAt,
        lastNotificationErrorIsSet ? asNullableString(log.LastNotificationError) : null,
        log.PayloadJson ?? null,
        errorIsSet,
        lastNotificationErrorIsSet
      ]
    );
  } catch (err) {
    console.error('[db] Failed to upsert agentic_request_logs row', { uuid, error: err });
    throw err;
  }
}

export async function logAgenticRequestStart(uuid: string, search: string | null): Promise<void> {
  const trimmedUuid = typeof uuid === 'string' ? uuid.trim() : '';
  if (!trimmedUuid) { console.warn('[db] Cannot persist agentic request start without UUID'); return; }
  const now = new Date().toISOString();
  try {
    await execute(
      `INSERT INTO agentic_request_logs ("UUID","Search","Status","Error","CreatedAt","UpdatedAt","LastNotificationError")
       VALUES ($1,$2,'RUNNING',NULL,$3,$3,NULL)
       ON CONFLICT("UUID") DO UPDATE SET
         "Search"=EXCLUDED."Search","Status"=EXCLUDED."Status","Error"=NULL,
         "UpdatedAt"=EXCLUDED."UpdatedAt","LastNotificationError"=NULL,"NotifiedAt"=NULL,"PayloadJson"=NULL`,
      [trimmedUuid, asNullableTrimmedString(search), now]
    );
  } catch (err) {
    console.error('[db] Failed to persist agentic request start', { uuid: trimmedUuid, error: err });
    throw err;
  }
}

export async function logAgenticRequestEnd(uuid: string, status: string, error: string | null): Promise<void> {
  const trimmedUuid = typeof uuid === 'string' ? uuid.trim() : '';
  if (!trimmedUuid) { console.warn('[db] Cannot persist agentic request completion without UUID'); return; }
  const now = new Date().toISOString();
  try {
    const count = await execute(
      `UPDATE agentic_request_logs SET "Status"=$2,"Error"=$3,"UpdatedAt"=$4 WHERE "UUID"=$1`,
      [trimmedUuid, asNullableTrimmedString(status), asNullableString(error), now]
    );
    if (count === 0) {
      console.warn('[db] Agentic request completion updated zero rows; inserting fallback entry', { uuid: trimmedUuid });
      await upsertAgenticRequestLog({ UUID: trimmedUuid, Status: status, Error: error, UpdatedAt: now });
    }
  } catch (err) {
    console.error('[db] Failed to persist agentic request completion', { uuid: trimmedUuid, error: err });
    throw err;
  }
}

export async function saveAgenticRequestPayload(uuid: string, payload: unknown): Promise<void> {
  const trimmedUuid = typeof uuid === 'string' ? uuid.trim() : '';
  if (!trimmedUuid) { console.warn('[db] Cannot persist agentic request payload without UUID'); return; }
  let payloadJson: string | null = null;
  try { payloadJson = JSON.stringify(payload ?? null); } catch (err) { console.error('[db] Failed to serialize agentic request payload', { uuid: trimmedUuid, error: err }); }
  const now = new Date().toISOString();
  try {
    const count = await execute(
      `UPDATE agentic_request_logs SET "PayloadJson"=$2,"UpdatedAt"=$3 WHERE "UUID"=$1`,
      [trimmedUuid, payloadJson, now]
    );
    if (count === 0) await upsertAgenticRequestLog({ UUID: trimmedUuid, PayloadJson: payloadJson, UpdatedAt: now });
  } catch (err) {
    console.error('[db] Failed to persist agentic request payload', { uuid: trimmedUuid, error: err });
    throw err;
  }
}

export async function markAgenticRequestNotificationSuccess(uuid: string, completedAtIso: string | null = null): Promise<void> {
  const trimmedUuid = typeof uuid === 'string' ? uuid.trim() : '';
  if (!trimmedUuid) { console.warn('[db] Cannot mark agentic request notification success without UUID'); return; }
  const now = new Date().toISOString();
  const notifiedAt = toIsoString(completedAtIso) ?? now;
  try {
    const count = await execute(
      `UPDATE agentic_request_logs SET "NotifiedAt"=$2,"LastNotificationError"=NULL,"UpdatedAt"=$3 WHERE "UUID"=$1`,
      [trimmedUuid, notifiedAt, now]
    );
    if (count === 0) await upsertAgenticRequestLog({ UUID: trimmedUuid, NotifiedAt: notifiedAt, LastNotificationError: null, UpdatedAt: now });
  } catch (err) {
    console.error('[db] Failed to mark agentic notification success', { uuid: trimmedUuid, error: err });
    throw err;
  }
}

export async function markAgenticRequestNotificationFailure(uuid: string, errorMessage: string): Promise<void> {
  const trimmedUuid = typeof uuid === 'string' ? uuid.trim() : '';
  if (!trimmedUuid) { console.warn('[db] Cannot mark agentic request notification failure without UUID'); return; }
  const now = new Date().toISOString();
  try {
    const count = await execute(
      `UPDATE agentic_request_logs SET "LastNotificationError"=$2,"UpdatedAt"=$3 WHERE "UUID"=$1`,
      [trimmedUuid, asNullableString(errorMessage), now]
    );
    if (count === 0) await upsertAgenticRequestLog({ UUID: trimmedUuid, LastNotificationError: errorMessage, UpdatedAt: now });
  } catch (err) {
    console.error('[db] Failed to mark agentic notification failure', { uuid: trimmedUuid, error: err });
    throw err;
  }
}

export async function listPendingAgenticRequestNotifications(limit = 10): Promise<AgenticRequestNotification[]> {
  const effectiveLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 10;
  let rows: Array<{ UUID: string; PayloadJson: string | null }> = [];
  try {
    rows = await query(
      `SELECT "UUID","PayloadJson" FROM agentic_request_logs
       WHERE "Status"='SUCCESS' AND "NotifiedAt" IS NULL AND "PayloadJson" IS NOT NULL
       ORDER BY "UpdatedAt" ASC LIMIT $1`,
      [effectiveLimit]
    );
  } catch (err) {
    console.error('[db] Failed to query pending agentic request notifications', { limit: effectiveLimit, error: err });
    throw err;
  }
  const notifications: AgenticRequestNotification[] = [];
  for (const row of rows) {
    if (row.PayloadJson === null) continue;
    try {
      const parsed = JSON.parse(row.PayloadJson);
      notifications.push({ UUID: row.UUID, Payload: parsed });
    } catch (err) {
      console.error('[db] Failed to parse agentic request payload_json', { uuid: row.UUID, error: err });
    }
  }
  return notifications;
}

export async function getAgenticRequestLog(uuid: string): Promise<AgenticRequestLog | null> {
  const trimmedUuid = typeof uuid === 'string' ? uuid.trim() : '';
  if (!trimmedUuid) return null;
  try {
    return queryOne<AgenticRequestLog>(
      `SELECT "UUID","Search","Status","Error","CreatedAt","UpdatedAt","NotifiedAt","LastNotificationError","PayloadJson"
       FROM agentic_request_logs WHERE "UUID"=$1`,
      [trimmedUuid]
    );
  } catch (err) {
    console.error('[db] Failed to load agentic_request_logs row', { uuid: trimmedUuid, error: err });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Shopware sync queue
// ---------------------------------------------------------------------------

export async function clearShopwareSyncQueue(): Promise<void> {
  await execute(`DELETE FROM shopware_sync_queue`);
}

export async function listShopwareSyncQueue(): Promise<ShopwareSyncQueueEntry[]> {
  return query<ShopwareSyncQueueEntry>(`SELECT * FROM shopware_sync_queue ORDER BY "Id"`);
}

// Manual "Shop-Sync": enqueue an item-upsert for every shop-article ref. The dispatch gate handles
// eligibility (approved → synced, unapproved/de-flagged → deactivated), so this also backfills existing
// products and cleans up pre-gate skeletons. No-op (returns 0) when SHOPWARE_SYNC_ENABLED is off.
export async function enqueueShopwareSyncForShopRefs(): Promise<{ enqueued: number; total: number }> {
  const refs = await query<{ Artikel_Nummer: string }>(
    `SELECT "Artikel_Nummer" FROM item_refs WHERE "Shopartikel" = 1 AND "Artikel_Nummer" IS NOT NULL AND "Artikel_Nummer" <> ''`
  );
  let enqueued = 0;
  for (const ref of refs) {
    try {
      const correlationId = generateShopwareCorrelationId('manual-shop-sync', ref.Artikel_Nummer);
      const payload = createShopwareQueuePayload({ artikelNummer: ref.Artikel_Nummer, trigger: 'manual-shop-sync' }, 'manualShopSync');
      const entry = await enqueueShopwareSyncJob({ CorrelationId: correlationId, JobType: 'item-upsert', Payload: payload });
      if (entry) enqueued += 1;
    } catch (err) {
      console.error('[db] Failed to enqueue manual shop sync job', { artikelNummer: ref.Artikel_Nummer, error: err });
    }
  }
  return { enqueued, total: refs.length };
}

// Enqueue a Shopware sync for the refs behind the selected item instances (list bulk-action). The
// dispatch gate then decides per ref (approved → synced, ineligible → deactivated/skipped).
export async function enqueueShopwareSyncForItems(itemIds: string[]): Promise<{ enqueued: number; total: number }> {
  const ids = (itemIds || []).filter((id) => typeof id === 'string' && id.trim());
  if (!ids.length) {
    return { enqueued: 0, total: 0 };
  }
  const rows = await query<{ Artikel_Nummer: string | null }>(
    `SELECT DISTINCT "Artikel_Nummer" FROM items WHERE "ItemUUID" = ANY($1::text[]) AND "Artikel_Nummer" IS NOT NULL AND "Artikel_Nummer" <> ''`,
    [ids]
  );
  const refs = rows.map((r) => r.Artikel_Nummer).filter((n): n is string => Boolean(n));
  let enqueued = 0;
  for (const artikelNummer of refs) {
    try {
      const correlationId = generateShopwareCorrelationId('manual-shop-sync', artikelNummer);
      const payload = createShopwareQueuePayload({ artikelNummer, trigger: 'manual-shop-sync' }, 'manualShopSync');
      const entry = await enqueueShopwareSyncJob({ CorrelationId: correlationId, JobType: 'item-upsert', Payload: payload });
      if (entry) enqueued += 1;
    } catch (err) {
      console.error('[db] Failed to enqueue manual shop sync job for item', { artikelNummer, error: err });
    }
  }
  return { enqueued, total: refs.length };
}

export interface ShopwareSyncQueueCounts {
  total: number;
  queued: number;
  processing: number;
  succeeded: number;
  failed: number;
  oldestQueuedAt: string | null;
}

// Lightweight queue-depth summary for the admin surface. Because dispatch is not yet implemented,
// this is how an operator confirms jobs are only accumulating (queued grows, processing/succeeded stay 0).
export async function getShopwareSyncQueueCounts(): Promise<ShopwareSyncQueueCounts> {
  const rows = await query<{ Status: string; count: string }>(
    `SELECT "Status", COUNT(*)::int AS count FROM shopware_sync_queue GROUP BY "Status"`
  );
  const byStatus = new Map(rows.map((r) => [r.Status, Number(r.count)]));
  const oldest = await queryOne<{ CreatedAt: string }>(
    `SELECT "CreatedAt" FROM shopware_sync_queue WHERE "Status"='queued' ORDER BY "CreatedAt" ASC, "Id" ASC LIMIT 1`
  );
  const queued = byStatus.get('queued') ?? 0;
  const processing = byStatus.get('processing') ?? 0;
  const succeeded = byStatus.get('succeeded') ?? 0;
  const failed = byStatus.get('failed') ?? 0;
  return {
    total: queued + processing + succeeded + failed,
    queued,
    processing,
    succeeded,
    failed,
    oldestQueuedAt: oldest?.CreatedAt ?? null
  };
}

export interface ShopwareSyncSnapshot {
  productNumber: string;
  name: string;
  description: string | null;
  grossPrice: number | null;
  shopwareProductId: string | null;
  stock: number;
  // Physical dimensions → Shopware length/width/height (mm) + weight (kg). Null when unset.
  lengthMm: number | null;
  widthMm: number | null;
  heightMm: number | null;
  weightKg: number | null;
  // Shop-eligibility: Shopartikel=1 AND agentically approved. When false the product must NOT be
  // published — an unreviewed/non-shop item never lands live (deactivated if it already exists).
  shopEligible: boolean;
  // Maps to Shopware product.active (Veröffentlicht_Status === 'yes').
  active: boolean;
  // Parsed Langtext spec map (group → value(s)) for property sync; null when Langtext is freeform/empty.
  properties: Record<string, string | string[]> | null;
  // Which property keys should be storefront-filterable (the union of spec-contract field keys). All
  // properties are still pushed; only these are made filterable so freeform Langtext keys don't flood
  // the filter sidebar. Global (same for every product) since Shopware's filterable flag is per-group.
  filterablePropertyKeys: string[];
  // Product images (cover first) resolved from Grafikname/ImageNames to uploadable descriptors.
  images: ShopwareImageInput[];
  // Variant groups: the ref's instances grouped by distinct InstanceSpecs combination. Empty when the
  // ref has <2 distinct spec combos (→ single-product path, using the summed `stock` above).
  variants: ShopwareVariantGroup[];
  // Category display names (main + sub, for the primary A and secondary B pairs) resolved from the ref's
  // category codes. The Shopware client links the product to EXISTING categories of these names (never creates).
  categories: string[];
  // Tags this product should carry (models/shop-tags.ts) and every tag the mediator manages: the client
  // adds/removes only managed tags, so tags set by hand in the shop admin survive.
  tags: string[];
  managedTags: string[];
}

// One Shopware variant = one physical instance of a ref (itemUUID axis makes the signature unique per
// instance). Options are the spec axis→value pairs plus Zustand + itemUUID; stock is the instance's on-hand.
export interface ShopwareVariantGroup {
  // Stable signature (sorted key=value, incl. itemUUID) → deterministic child productNumber suffix on re-sync.
  key: string;
  options: Record<string, string>;
  stock: number;
  instanceIds: string[];
  // The instance's own price (base × grade factor or override, models/pricing.ts); null = inherit the parent's.
  grossPrice?: number | null;
}

// Build one variant group per instance: options are the InstanceSpecs axes + Zustand + itemUUID. The
// itemUUID axis makes every signature unique, so instances never merge. Returns groups sorted by key.
export function buildVariantGroups(
  instances: Array<{ ItemUUID: string; InstanceSpecs: string | null; Auf_Lager: number | null; Quality?: number | null }>,
  artikelNummer: string
): ShopwareVariantGroup[] {
  const byKey = new Map<string, ShopwareVariantGroup>();
  for (const inst of instances) {
    const parsed = parseLangtext(inst.InstanceSpecs, { context: 'db:buildVariantGroups', artikelNummer, itemUUID: inst.ItemUUID });
    const options: Record<string, string> = {};
    if (parsed && typeof parsed === 'object') {
      for (const [rawK, rawV] of Object.entries(parsed)) {
        const k = rawK.trim();
        // A variant axis takes a single value; join a multi-value spec deterministically.
        const v = (Array.isArray(rawV) ? rawV.join(' / ') : String(rawV ?? '')).trim();
        if (k && v) options[k] = v;
      }
    }
    // Quality is a variant axis too ("Zustand"), so instances differing only in condition split into
    // separate variants. Skip unknown quality (label '?') so it doesn't become a junk option.
    const qualityLabel = describeQuality(inst.Quality ?? null).label;
    if (qualityLabel && qualityLabel !== '?') {
      options.Zustand = qualityLabel;
    }
    // itemUUID is a variant axis so each physical instance is its own selectable variant (1:1) — the
    // operator switches variants on this property in Shopware and groups the spec axes as descriptive.
    // Because the UUID is unique per instance, instances no longer merge: a variant = exactly one item.
    options.itemUUID = inst.ItemUUID;
    const key = Object.keys(options).sort().map((k) => `${k}=${options[k]}`).join('|');
    const existing = byKey.get(key);
    const stock = Math.max(0, Number(inst.Auf_Lager) || 0);
    if (existing) {
      existing.stock += stock;
      existing.instanceIds.push(inst.ItemUUID);
    } else {
      byKey.set(key, { key, options, stock, instanceIds: [inst.ItemUUID] });
    }
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

// Category code → label lookups, built once (module load) since the taxonomy is static.
const CATEGORY_LOOKUPS = buildItemCategoryLookups();

// Resolve a ref's category codes to Shopware category display names. Main labels are canonicalized with
// underscores (e.g. "Laptop_und_Zubehör"); Shopware category names use spaces, so de-underscore them.
// For each pair (primary A, secondary B): add the sub's own label + its parent main label; if only the
// main code resolves, add just the main. De-duplicated. The Shopware client links to categories of these
// names that already exist (never creates), so an unmatched label is simply skipped.
export function resolveShopwareCategoryNames(
  hauptA: number | null, unterA: number | null,
  hauptB: number | null, unterB: number | null
): string[] {
  const names = new Set<string>();
  const deUnderscore = (s: string) => s.replace(/_/g, ' ').trim();
  const addPair = (haupt: number | null, unter: number | null) => {
    if (unter != null) {
      const sub = CATEGORY_LOOKUPS.unter.get(Number(unter));
      if (sub) {
        if (sub.parentLabel) names.add(deUnderscore(sub.parentLabel));
        if (sub.label) names.add(deUnderscore(sub.label));
        return;
      }
    }
    if (haupt != null) {
      const main = CATEGORY_LOOKUPS.haupt.get(Number(haupt));
      if (main?.label) names.add(deUnderscore(main.label));
    }
  };
  addPair(hauptA, unterA);
  addPair(hauptB, unterB);
  return [...names];
}

// Agentic approval: ReviewState is authoritative when set, else fall back to Status. Mirrors
// resolveAgenticApproval in actions/export-items.ts (kept inline to avoid an actions→db import cycle).
function isAgenticApproved(reviewState: string | null, status: string | null): boolean {
  const approvedStates = new Set(['approved', 'auto_approved']);
  const rs = (reviewState || '').trim();
  if (rs) return approvedStates.has(rs);
  return approvedStates.has((status || '').trim());
}

// Current state of one item reference, mapped to what a Shopware product upsert needs. Stock is the
// summed on-hand quantity across all instances of the Artikel_Nummer (absolute-stock model). Returns
// null when the reference no longer exists (e.g. deleted between enqueue and dispatch → nothing to sync).
export async function getShopwareSyncSnapshot(artikelNummer: string): Promise<ShopwareSyncSnapshot | null> {
  const row = await queryOne<{
    productNumber: string;
    name: string;
    description: string | null;
    grossPrice: number | null;
    shopwareProductId: string | null;
    langtext: string | null;
    grafikname: string | null;
    imageNames: string | null;
    shopartikel: number | null;
    published: string | null;
    lengthMm: number | null;
    widthMm: number | null;
    heightMm: number | null;
    weightKg: number | null;
    agenticStatus: string | null;
    agenticReviewState: string | null;
    hauptA: number | null;
    unterA: number | null;
    hauptB: number | null;
    unterB: number | null;
    mietware: boolean | null;
    stock: string | number;
  }>(
    // Approval comes from scalar subselects (LIMIT 1) so a ref with multiple agentic_runs never
    // multiplies the item rows and corrupts the stock SUM.
    // Name = Artikelbeschreibung (the ERP article title); description = Kurzbeschreibung (notes).
    `SELECT r."Artikel_Nummer" AS "productNumber",
            COALESCE(NULLIF(r."Artikelbeschreibung",''), NULLIF(r."Kurzbeschreibung",''), r."Artikel_Nummer") AS "name",
            COALESCE(NULLIF(r."Kurzbeschreibung",''), NULLIF(r."Artikelbeschreibung",'')) AS "description",
            r."Verkaufspreis" AS "grossPrice",
            r."ShopwareProductId" AS "shopwareProductId",
            r."Langtext" AS "langtext",
            r."Grafikname" AS "grafikname",
            r."ImageNames" AS "imageNames",
            r."Shopartikel" AS "shopartikel",
            r."Veröffentlicht_Status" AS "published",
            r."Länge_mm" AS "lengthMm",
            r."Breite_mm" AS "widthMm",
            r."Höhe_mm" AS "heightMm",
            r."Gewicht_kg" AS "weightKg",
            (SELECT ar."Status" FROM agentic_runs ar WHERE ar."Artikel_Nummer" = r."Artikel_Nummer" ORDER BY ar."LastAttemptAt" DESC NULLS LAST LIMIT 1) AS "agenticStatus",
            (SELECT ar."ReviewState" FROM agentic_runs ar WHERE ar."Artikel_Nummer" = r."Artikel_Nummer" ORDER BY ar."LastAttemptAt" DESC NULLS LAST LIMIT 1) AS "agenticReviewState",
            ROUND(NULLIF(r."Hauptkategorien_A", '')::NUMERIC)::INTEGER AS "hauptA",
            ROUND(NULLIF(r."Unterkategorien_A", '')::NUMERIC)::INTEGER AS "unterA",
            ROUND(NULLIF(r."Hauptkategorien_B", '')::NUMERIC)::INTEGER AS "hauptB",
            ROUND(NULLIF(r."Unterkategorien_B", '')::NUMERIC)::INTEGER AS "unterB",
            r."Mietware" AS "mietware",
            -- A unit reserved for a shop order is not for sale again: publish it as 0 (no oversell).
            COALESCE(SUM(CASE WHEN i."ShopOrderNumber" IS NULL THEN COALESCE(i."Auf_Lager",0) ELSE 0 END),0) AS "stock"
       FROM item_refs r
       LEFT JOIN items i ON i."Artikel_Nummer" = r."Artikel_Nummer"
      WHERE r."Artikel_Nummer" = $1
      GROUP BY r."Artikel_Nummer", r."Kurzbeschreibung", r."Artikelbeschreibung", r."Verkaufspreis", r."ShopwareProductId", r."Langtext", r."Grafikname", r."ImageNames", r."Shopartikel", r."Veröffentlicht_Status", r."Länge_mm", r."Breite_mm", r."Höhe_mm", r."Gewicht_kg", r."Hauptkategorien_A", r."Unterkategorien_A", r."Hauptkategorien_B", r."Unterkategorien_B", r."Mietware"`,
    [artikelNummer]
  );
  if (!row) {
    return null;
  }
  // Only the structured (object) Langtext form yields properties; freeform prose is not filterable.
  const parsedLangtext = parseLangtext(row.langtext, { context: 'db:getShopwareSyncSnapshot', artikelNummer });
  const properties = parsedLangtext && typeof parsedLangtext === 'object' ? parsedLangtext : null;
  const description = row.description && row.description !== row.name ? row.description : null;
  const shopEligible = Number(row.shopartikel) === 1 && isAgenticApproved(row.agenticReviewState, row.agenticStatus);

  // Variant grouping: itemUUID is always an axis, so each instance is its own variant. Use the variant
  // path when a ref has ≥2 instances; a single-instance ref stays a plain product (no needless parent).
  const instances = await query<{ ItemUUID: string; InstanceSpecs: string | null; Auf_Lager: number | null; Quality: number | null; PreisOverride: number | null }>(
    `SELECT "ItemUUID", "InstanceSpecs",
            CASE WHEN "ShopOrderNumber" IS NULL THEN "Auf_Lager" ELSE 0 END AS "Auf_Lager",
            "Quality", "PreisOverride"
       FROM items WHERE "Artikel_Nummer" = $1`,
    [artikelNummer]
  );
  const basePrice = row.grossPrice != null ? Number(row.grossPrice) : null;
  const pricingConfig = getPricingConfig();
  const priceOf = (inst: (typeof instances)[number]): number | null =>
    instancePriceFor({ Verkaufspreis: basePrice, Quality: inst.Quality, PreisOverride: inst.PreisOverride != null ? Number(inst.PreisOverride) : null }, pricingConfig).price;
  const priceByUuid = new Map(instances.map((inst) => [inst.ItemUUID, priceOf(inst)]));
  const allGroups = buildVariantGroups(instances, artikelNummer);
  const useVariants = allGroups.length >= 2 && allGroups.every((g) => Object.keys(g.options).length > 0);
  // One instance per group (itemUUID axis), so the group's price is that instance's price.
  const variants = useVariants
    ? allGroups.map((g) => ({ ...g, grossPrice: priceByUuid.get(g.instanceIds[0]) ?? null }))
    : [];
  // Variant parent keeps the base price (operator decision Q4); a single-instance product sells at that
  // instance's price; a ref without instances shows the base price.
  const grossPrice = !useVariants && instances.length === 1 ? priceOf(instances[0]) : basePrice;

  return {
    productNumber: row.productNumber,
    name: row.name,
    description,
    grossPrice,
    shopwareProductId: row.shopwareProductId ?? null,
    stock: Number(row.stock) || 0,
    lengthMm: row.lengthMm != null ? Number(row.lengthMm) : null,
    widthMm: row.widthMm != null ? Number(row.widthMm) : null,
    heightMm: row.heightMm != null ? Number(row.heightMm) : null,
    weightKg: row.weightKg != null ? Number(row.weightKg) : null,
    shopEligible,
    active: normalizePublishedValue(row.published) === 'yes',
    properties,
    filterablePropertyKeys: [...getFilterableSpecKeys()],
    images: resolveShopwareImageInputs(row.productNumber, row.grafikname, row.imageNames),
    variants,
    categories: resolveShopwareCategoryNames(row.hauptA, row.unterA, row.hauptB, row.unterB),
    tags: deriveShopTags({ Mietware: row.mietware === true }),
    managedTags: [...MANAGED_SHOP_TAGS]
  };
}

// Persist the resolved Shopware variant (child) id onto every instance in a variant group.
export async function setItemShopwareVariantId(itemUUID: string, variantId: string): Promise<void> {
  await execute(`UPDATE items SET "ShopwareVariantId"=$2 WHERE "ItemUUID"=$1`, [itemUUID, variantId]);
}

// ---------------------------------------------------------------------------
// Shop orders (shopware/orderSync.ts): reservation + book-out state lives in items."ShopOrderNumber"
// ---------------------------------------------------------------------------

export interface ShopOrderInstance {
  ItemUUID: string;
  Artikel_Nummer: string | null;
  BoxID: string | null;
  Auf_Lager: number | null;
  Einheit: string | null;
  ShopwareVariantId: string | null;
  ShopwareProductId: string | null;
  ShopOrderNumber: string | null;
}

const SHOP_ORDER_INSTANCE_COLUMNS = `i."ItemUUID", i."Artikel_Nummer", i."BoxID", i."Auf_Lager", r."Einheit",
  i."ShopwareVariantId", r."ShopwareProductId", i."ShopOrderNumber"`;

export async function listShopOrderInstances(orderNumber: string): Promise<ShopOrderInstance[]> {
  return query<ShopOrderInstance>(
    `SELECT ${SHOP_ORDER_INSTANCE_COLUMNS}
       FROM items i LEFT JOIN item_refs r ON r."Artikel_Nummer" = i."Artikel_Nummer"
      WHERE i."ShopOrderNumber" = $1
      ORDER BY i."ItemUUID"`,
    [orderNumber]
  );
}

// Unreserved, in-stock units a Shopware line item can be booked to: the variant's own instance first
// (variant = exactly one instance), else any instance of the ref whose parent product it is (single-
// instance refs are published as a plain product). Oldest first (FIFO by Datum_erfasst).
export async function findAvailableShopOrderInstances(productId: string, limit: number): Promise<ShopOrderInstance[]> {
  return query<ShopOrderInstance>(
    `SELECT ${SHOP_ORDER_INSTANCE_COLUMNS}
       FROM items i JOIN item_refs r ON r."Artikel_Nummer" = i."Artikel_Nummer"
      WHERE i."ShopOrderNumber" IS NULL
        AND COALESCE(i."Auf_Lager",0) > 0
        AND (i."ShopwareVariantId" = $1 OR r."ShopwareProductId" = $1)
      ORDER BY CASE WHEN i."ShopwareVariantId" = $1 THEN 0 ELSE 1 END,
               i."Datum_erfasst" ASC NULLS LAST, i."ItemUUID"
      LIMIT $2`,
    [productId, limit]
  );
}

export async function setItemShopOrderNumber(itemUUID: string, orderNumber: string | null): Promise<void> {
  await execute(
    `UPDATE items SET "ShopOrderNumber"=$2, "UpdatedAt"=$3 WHERE "ItemUUID"=$1`,
    [itemUUID, orderNumber, new Date().toISOString()]
  );
}

// Resolve a snapshot from a queue job's payload. item-upsert jobs carry artikelNummer directly;
// move/stock jobs carry only itemUUID, so resolve the Artikel_Nummer from the instance first.
export async function getShopwareSyncSnapshotForPayload(payload: unknown): Promise<ShopwareSyncSnapshot | null> {
  const p = (payload ?? {}) as { artikelNummer?: unknown; itemUUID?: unknown };
  let artikelNummer = typeof p.artikelNummer === 'string' && p.artikelNummer ? p.artikelNummer : null;
  if (!artikelNummer && typeof p.itemUUID === 'string' && p.itemUUID) {
    const row = await queryOne<{ Artikel_Nummer: string | null }>(
      `SELECT "Artikel_Nummer" FROM items WHERE "ItemUUID"=$1`,
      [p.itemUUID]
    );
    artikelNummer = row?.Artikel_Nummer ?? null;
  }
  if (!artikelNummer) {
    return null;
  }
  return getShopwareSyncSnapshot(artikelNummer);
}

// Persist the Shopware product id back onto the reference after a create, so future syncs skip the lookup.
export async function setShopwareProductId(artikelNummer: string, productId: string): Promise<void> {
  await execute(`UPDATE item_refs SET "ShopwareProductId"=$2 WHERE "Artikel_Nummer"=$1`, [artikelNummer, productId]);
}

export async function enqueueShopwareSyncJob(job: ShopwareSyncQueueInsert): Promise<ShopwareSyncQueueEntry | null> {
  // Only record sync intent when the write path is enabled. Without this gate every persistItem/move/
  // stock change enqueued a row that nothing drains (dispatch is unimplemented) — an unbounded leak.
  if (!SHOPWARE_SYNC_ENABLED) {
    return null;
  }
  const now = new Date().toISOString();
  const entry = {
    CorrelationId: job.CorrelationId,
    JobType: job.JobType,
    Payload: job.Payload,
    Status: job.Status ?? 'queued',
    RetryCount: job.RetryCount ?? 0,
    LastError: job.LastError ?? null,
    LastAttemptAt: job.LastAttemptAt ?? null,
    NextAttemptAt: job.NextAttemptAt ?? null
  };
  try {
    return insert<ShopwareSyncQueueEntry>(
      `INSERT INTO shopware_sync_queue ("CorrelationId","JobType","Payload","Status","RetryCount","LastError","LastAttemptAt","NextAttemptAt","CreatedAt","UpdatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING *`,
      [entry.CorrelationId, entry.JobType, entry.Payload, entry.Status, entry.RetryCount, entry.LastError, entry.LastAttemptAt, entry.NextAttemptAt, now]
    );
  } catch (err) {
    console.error('[db] Failed to enqueue Shopware sync job', { correlationId: job.CorrelationId, jobType: job.JobType, error: err });
    throw err;
  }
}

export async function claimShopwareSyncJobs(limit: number, attemptIso: string): Promise<ShopwareSyncQueueEntry[]> {
  try {
    return query<ShopwareSyncQueueEntry>(
      `UPDATE shopware_sync_queue SET "Status"='processing',"LastAttemptAt"=$2,"UpdatedAt"=$2
       WHERE "Id" IN (
         SELECT "Id" FROM shopware_sync_queue
         WHERE "Status"='queued' AND ("NextAttemptAt" IS NULL OR "NextAttemptAt" <= $2)
         ORDER BY "CreatedAt" ASC, "Id" ASC LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       RETURNING *`,
      [limit, attemptIso]
    );
  } catch (err) {
    console.error('[db] Failed to claim Shopware sync jobs', err);
    throw err;
  }
}

export async function markShopwareSyncJobSucceeded(id: number, completedAtIso: string): Promise<void> {
  try {
    await execute(
      `UPDATE shopware_sync_queue SET "Status"='succeeded',"RetryCount"=0,"LastError"=NULL,"NextAttemptAt"=NULL,"UpdatedAt"=$2 WHERE "Id"=$1`,
      [id, completedAtIso]
    );
  } catch (err) {
    console.error('[db] Failed to mark Shopware sync job succeeded', { jobId: id, error: err });
    throw err;
  }
}

export async function rescheduleShopwareSyncJob(params: { id: number; retryCount: number; error: string | null; nextAttemptAt: string; updatedAt: string }): Promise<void> {
  try {
    await execute(
      `UPDATE shopware_sync_queue SET "Status"='queued',"RetryCount"=$2,"LastError"=$3,"NextAttemptAt"=$4,"UpdatedAt"=$5 WHERE "Id"=$1`,
      [params.id, params.retryCount, params.error, params.nextAttemptAt, params.updatedAt]
    );
  } catch (err) {
    console.error('[db] Failed to reschedule Shopware sync job', { jobId: params.id, error: err });
    throw err;
  }
}

export async function markShopwareSyncJobFailed(params: { id: number; error: string | null; updatedAt: string }): Promise<void> {
  try {
    await execute(
      `UPDATE shopware_sync_queue SET "Status"='failed',"LastError"=$2,"NextAttemptAt"=NULL,"UpdatedAt"=$3 WHERE "Id"=$1`,
      [params.id, params.error, params.updatedAt]
    );
  } catch (err) {
    console.error('[db] Failed to mark Shopware sync job failed', { jobId: params.id, error: err });
    throw err;
  }
}

export async function getShopwareSyncJobById(id: number): Promise<ShopwareSyncQueueEntry | undefined> {
  const row = await queryOne<ShopwareSyncQueueEntry>(`SELECT * FROM shopware_sync_queue WHERE "Id"=$1`, [id]);
  return row ?? undefined;
}

// ---------------------------------------------------------------------------
// Quality assessments
// ---------------------------------------------------------------------------

export interface QualityAssessmentInsertWithContract extends QualityAssessmentInsert {
  checkResponse?: QualityCheckResponse;
}

export async function insertQualityAssessment(assessment: QualityAssessmentInsertWithContract): Promise<number> {
  const { checkResponse } = assessment;
  const row = await insert<{ id: number }>(
    `INSERT INTO quality_assessments ("tag","value","is_complete","has_defects","is_functional","notes","reviewed_at","reviewed_by","responses","contract_version","derived_specs")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [
      assessment.tag,
      assessment.value,
      assessment.is_complete === null ? null : assessment.is_complete ? 1 : 0,
      assessment.has_defects === null ? null : assessment.has_defects ? 1 : 0,
      assessment.is_functional === null ? null : assessment.is_functional ? 1 : 0,
      assessment.notes,
      assessment.reviewed_at,
      assessment.reviewed_by,
      checkResponse ? JSON.stringify(checkResponse.answers) : null,
      checkResponse ? JSON.stringify({ general: checkResponse.generalContractVersion, ...(checkResponse.subCategoryContractVersion !== undefined ? { subCat: checkResponse.subCategoryContractVersion } : {}) }) : null,
      checkResponse && Object.keys(checkResponse.derivedSpecs).length > 0 ? JSON.stringify(checkResponse.derivedSpecs) : null
    ]
  );
  return Number(row.id);
}

/**
 * Rewrites an assessment's answers (and what is derived from them) in place — for presence answers
 * set on the Einzelteile page, which must not add a history row per click. Reviewer/date stay those
 * of the assessment.
 */
export async function updateQualityAssessmentAnswers(id: number, tag: string, value: number, checkResponse: QualityCheckResponse): Promise<void> {
  await execute(
    `UPDATE quality_assessments SET "tag"=$2,"value"=$3,"responses"=$4,"contract_version"=$5,"derived_specs"=$6 WHERE id=$1`,
    [
      id,
      tag,
      value,
      JSON.stringify(checkResponse.answers),
      JSON.stringify({ general: checkResponse.generalContractVersion, ...(checkResponse.subCategoryContractVersion !== undefined ? { subCat: checkResponse.subCategoryContractVersion } : {}) }),
      Object.keys(checkResponse.derivedSpecs).length > 0 ? JSON.stringify(checkResponse.derivedSpecs) : null
    ]
  );
}

export async function getQualityAssessment(id: number): Promise<QualityAssessment | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT id,tag,value,is_complete,has_defects,is_functional,notes,reviewed_at,reviewed_by FROM quality_assessments WHERE id=$1`,
    [id]
  );
  if (!row) return null;
  return {
    id: row['id'] as number,
    tag: row['tag'] as QualityAssessment['tag'],
    value: row['value'] as number,
    is_complete: row['is_complete'] === null ? null : Boolean(row['is_complete']),
    has_defects: row['has_defects'] === null ? null : Boolean(row['has_defects']),
    is_functional: row['is_functional'] === null ? null : Boolean(row['is_functional']),
    notes: (row['notes'] as string | null) ?? null,
    reviewed_at: row['reviewed_at'] as string,
    reviewed_by: row['reviewed_by'] as string
  };
}

export async function updateItemQualityAssessment(itemUUID: string, qualityId: number, value: number): Promise<void> {
  // A new assessment ends a manual grade override (the grade is derived again from now on).
  await execute(`UPDATE items SET "QualityId"=$2,"Quality"=$3,"QualityManual"=FALSE WHERE "ItemUUID"=$1`, [itemUUID, qualityId, value]);
}

export async function getItemQualityResponses(itemUUID: string): Promise<{ responses: Record<string, string>; notes: string | null }> {
  const itemRow = await queryOne<{ QualityId: number | null }>(`SELECT "QualityId" FROM items WHERE "ItemUUID"=$1`, [itemUUID]);
  if (!itemRow || itemRow.QualityId == null) return { responses: {}, notes: null };
  const qaRow = await queryOne<Record<string, unknown>>(
    `SELECT responses,notes FROM quality_assessments WHERE id=$1`,
    [itemRow.QualityId]
  );
  if (!qaRow) return { responses: {}, notes: null };
  let responses: Record<string, string> = {};
  if (typeof qaRow['responses'] === 'string') {
    try {
      const parsed = JSON.parse(qaRow['responses']) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        responses = parsed as Record<string, string>;
      }
    } catch { /* stored JSON is corrupt — return empty */ }
  }
  return { responses, notes: (qaRow['notes'] as string | null) ?? null };
}

export async function updateItemInstanceSpecs(itemUUID: string, derivedSpecs: Record<string, string>): Promise<void> {
  const row = await queryOne<{ InstanceSpecs: string | null }>(`SELECT "InstanceSpecs" FROM items WHERE "ItemUUID"=$1`, [itemUUID]);
  if (!row) return;
  const existing = parseLangtext(row.InstanceSpecs) ?? {};
  const base: Record<string, string | string[]> = typeof existing === 'string' ? {} : { ...existing };
  for (const [key, value] of Object.entries(derivedSpecs)) base[key] = value;
  const serialized = stringifyLangtext(base);
  if (serialized !== null) {
    await execute(`UPDATE items SET "InstanceSpecs"=$2 WHERE "ItemUUID"=$1`, [itemUUID, serialized]);
  }
}

export async function updateItemLangtextSpecs(itemUUID: string, derivedSpecs: Record<string, string>): Promise<void> {
  const row = await queryOne<{ Langtext: string | null }>(
    `SELECT "Langtext" FROM item_refs WHERE "Artikel_Nummer"=(SELECT "Artikel_Nummer" FROM items WHERE "ItemUUID"=$1)`,
    [itemUUID]
  );
  if (!row) return;
  const existing = parseLangtext(row.Langtext) ?? {};
  const base: Record<string, string | string[]> = typeof existing === 'string' ? {} : { ...existing };
  for (const [key, value] of Object.entries(derivedSpecs)) base[key] = value;
  const serialized = stringifyLangtext(base);
  if (serialized !== null) {
    await execute(
      `UPDATE item_refs SET "Langtext"=$1 WHERE "Artikel_Nummer"=(SELECT "Artikel_Nummer" FROM items WHERE "ItemUUID"=$2)`,
      [serialized, itemUUID]
    );
  }
}

// ---------------------------------------------------------------------------
// Box stubs
// ---------------------------------------------------------------------------

export type BoxStub = {
  Id: string;
  ShelfId: string;
  Description: string;
  NumberLooseItems: number;
  CreatedAt: string;
  CreatedBy: string;
  IsActive: number;
  Notes: string | null;
};

export const listStubs = {
  // Fundsachen sit on a shelf: another org's are invisible like its shelves.
  active: async (): Promise<BoxStub[]> =>
    visibleBoxRows(await query<BoxStub>(`SELECT * FROM box_stubs WHERE "IsActive" = 1 ORDER BY "CreatedAt" DESC`)),
  all: async (): Promise<BoxStub[]> => visibleBoxRows(await query<BoxStub>(`SELECT * FROM box_stubs ORDER BY "CreatedAt" DESC`))
};

export async function createStub(params: {
  id: string;
  shelfId: string;
  description: string;
  numberLooseItems: number;
  createdAt: string;
  createdBy: string;
  notes: string | null;
}): Promise<void> {
  await execute(
    // A stub belongs to its shelf's owner.
    `INSERT INTO box_stubs ("Id","ShelfId","Description","NumberLooseItems","NumberLooseBoxes","CreatedAt","CreatedBy","IsActive","Notes","TenantId")
     VALUES ($1,$2,$3,$4,0,$5,$6,1,$7,(SELECT "TenantId" FROM boxes WHERE "BoxID" = $2))`,
    [params.id, params.shelfId, params.description, params.numberLooseItems, params.createdAt, params.createdBy, params.notes ?? null]
  );
}

export async function closeStub(id: string, closedBy: string, closedAt: string): Promise<boolean> {
  const rowCount = await execute(
    `UPDATE box_stubs SET "IsActive" = 0, "ClosedAt" = $2, "ClosedBy" = $3
     WHERE "Id" = $1 AND "IsActive" = 1`,
    [id, closedAt, closedBy]
  );
  return rowCount > 0;
}

// ---------------------------------------------------------------------------
// Type re-exports
// ---------------------------------------------------------------------------

export type {
  AgenticRun,
  Box,
  Item,
  ItemInstance,
  ItemRef,
  LabelJob,
  EventLog
};

export type { ShopwareSyncQueueEntry, ShopwareSyncQueueInsert, ShopwareSyncQueueStatus } from './shopware/queueTypes';

// ── User item marks ──────────────────────────────────────────────────────────

export async function getAllMarkedItemUUIDs(): Promise<string[]> {
  const rows = await query<{ ItemUUID: string }>(`SELECT DISTINCT "ItemUUID" FROM user_item_marks`);
  return rows.map((r) => r.ItemUUID);
}

export async function getUserMarks(username: string): Promise<Array<{ ItemUUID: string; Note: string | null }>> {
  const rows = await query<{ ItemUUID: string; Note: string | null }>(
    `SELECT "ItemUUID", "Note" FROM user_item_marks WHERE "Username" = $1`,
    [username]
  );
  return rows;
}

export async function markItem(username: string, itemUUID: string, note: string | null = null): Promise<void> {
  await execute(
    `INSERT INTO user_item_marks ("Username", "ItemUUID", "Note")
     VALUES ($1, $2, $3)
     ON CONFLICT ("Username", "ItemUUID") DO UPDATE SET "Note" = EXCLUDED."Note"`,
    [username, itemUUID, note]
  );
}

export async function unmarkItem(username: string, itemUUID: string): Promise<void> {
  await execute(
    `DELETE FROM user_item_marks WHERE "Username" = $1 AND "ItemUUID" = $2`,
    [username, itemUUID]
  );
}

export async function getUserMark(username: string, itemUUID: string): Promise<{ Note: string | null } | null> {
  return queryOne<{ Note: string | null }>(
    `SELECT "Note" FROM user_item_marks WHERE "Username" = $1 AND "ItemUUID" = $2`,
    [username, itemUUID]
  );
}

export async function getItemMarks(itemUUID: string): Promise<Array<{ Username: string; Note: string | null; CreatedAt: string }>> {
  return query<{ Username: string; Note: string | null; CreatedAt: string }>(
    `SELECT "Username", "Note", "CreatedAt" FROM user_item_marks WHERE "ItemUUID" = $1 ORDER BY "CreatedAt" ASC`,
    [itemUUID]
  );
}
