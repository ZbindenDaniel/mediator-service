import fs from 'fs';
import path from 'path';
import { queryOne } from './db-client';
import http from 'http';
import type { IncomingMessage, ServerResponse } from 'http';
import https from 'https';
import chokidar from 'chokidar';
import { loadActions } from './actions';
import { MEDIA_DIR, resolveFetchMediaRoots } from './lib/media';

export { MEDIA_DIR } from './lib/media';
import { dispatchQueuedAgenticRuns, resumeStaleAgenticRuns, hydrateAgenticFlagsFromSettings, type AgenticServiceDependencies } from './agentic';
// TODO(agent): Verify recent activities term helper wiring in the action context.
// TODO(agent): Audit Langtext response serialization once structured payload adoption completes.
// TODO(agent): Revisit inbox watcher patterns once ZIP uploads introduce mixed payload sequencing.
// TODO(print-queues): Route queued label jobs to per-label printer queues once configuration is standardized.
import {
  HTTP_PORT,
  INBOX_DIR,
  ARCHIVE_DIR,
  TLS_CERT_PATH,
  TLS_KEY_PATH,
  HTTPS_PORT,
  TLS_ENABLED,
  PUBLIC_HOSTNAME,
  PUBLIC_PROTOCOL,
  PUBLIC_ORIGIN,
  SHOPWARE_SYNC_ENABLED,
  SHOPWARE_ORDER_SYNC_ENABLED,
  SHOPWARE_DEFAULT_REQUEST_TIMEOUT_MS,
  getShopwareConfig,
  logShopwareConfigIssues,
  IMPORTER_FORCE_ZERO_STOCK,
  ALT_DOC_DIRS,
  ERP_SYNC_ENABLED,
  ERP_NIGHTLY_SYNC_ENABLED,
  ERP_NIGHTLY_SYNC_HOUR,
  BRANDING_DIR,
  GUEST_ACCESS_SECRET,
  HEADER_LOGO
} from './config';
import { headerLogoFile, HEADER_LOGO_URL, resolveLandingFile } from './lib/branding';
import type { ShopwareConfig } from './config';
import { ingestAgenticRunsCsv, ingestCsvFile, type IngestCsvFileOptions } from './importer';
import { computeChecksum, findArchiveDuplicate, normalizeCsvFilename } from './utils/csv-utils';
import { ItemEinheit, normalizeItemEinheit } from '../models';
import {
  getItem,
  upsertBox,
  runUpsertBox,
  persistItem,
  persistItemInstance,
  persistItemReference,
  persistItemWithinTransaction,
  findByMaterial,
  itemsByBox,
  boxesByLocation,
  getBox,
  getItemReference,
  countInstancesForReference,
  deleteItemReference,
  listBoxes,
  upsertAgenticRun,
  getAgenticRun,
  updateAgenticRunStatus,
  updateQueuedAgenticRunQueueState,
  getAgenticRequestLog,
  claimNextLabelJob,
  recoverStaleLabelJobs,
  updateLabelJobStatus,
  logEvent,
  bulkMoveItems,
  bulkRemoveItemStock,
  bulkUpdateItemRefShopFields,
  listEventsForBox,
  listEventsForItem,
  listActivities,
  listRecentEvents,
  countBoxes,
  countEvents,
  countItems,
  countItemsNoBox,
  countAgenticRunsByStatus,
  countEnrichedItemReferences,
  listItemsForCo2,
  sumInventoryWeightKg,
  sumInventoryPriceValue,
  listRefsChangedSinceSync,
  markRefsSynced,
  getSystemSetting,
  setSystemSetting,
  listRecentBoxes,
  getMaxShelfIndex,
  getMaxBoxId,
  getMaxItemId,
  getMaxArtikelNummer,
  getAdjacentItemIds,
  listItemReferences,
  listItemReferencesWithFilters,
  listItemsForExport,
  updateAgenticReview,
  listItems,
  listItemsWithFilters,
  decrementItemStock,
  incrementItemStock,
  zeroItemStock,
  deleteItem,
  deleteBox,
  enqueueShopwareSyncJob,
  getShopwareSyncSnapshotForPayload,
  setShopwareProductId,
  setItemShopwareVariantId,
  insertAgenticRunReviewHistoryEntry,
  listStubs,
  createStub,
  closeStub,
  initDb,
  seedTenant,
  countTenantSites,
  insertTenantSite
} from './db';
import { createShopwareAdminClient } from './shopware/adminClient';
import { createShopwareSyncClient } from './shopware/syncClient';
import { processShopwareQueue } from './workers/processShopwareQueue';
import { processShopOrders } from './shopware/orderSync';
import { createShopOrderSyncDeps } from './workers/processShopOrders';
import { AgenticModelInvoker } from './agentic/invoker';
import { loadTaxonomy, initTaxonomy } from './lib/taxonomy';
import { resolveIdentity, loadConfigTenantGroupMap } from './lib/identity';
import { isViewer, refuseViewerRequest } from './lib/viewer-access';
import { reloadTenantsFromDb, getTenantRows, getSites } from './lib/tenants';
import { shelfLocations } from '../models/shelf-locations';
import { loadFeatures, isFeatureEnabled, FEATURE_KEYS } from './lib/features';
import { compareDocNames, filterDocSections, isDocPageEnabled } from './lib/userDocs';
import { isRequestAllowed } from './utils/require-identity';
import { sendAppShellFile } from './utils/app-shell';
import { runWithIdentity } from './lib/ownership';
import type { RequestIdentity } from './lib/identity';
import type { Item, LabelJob } from './db';
import { printFile, resolvePrinterDispatch, resolvePrinterQueue, testPrinterConnection } from './print';
import { syncPrinterQueuesToCups, startPrinterQueueSyncInterval } from './utils/sync-printer-queues';
import { htmlForBox, htmlForItem, htmlForShelf } from './lib/labelHtml';
import type { ItemLabelPayload } from './lib/labelHtml';
import { EVENT_LABELS, eventLabel } from '../models/event-labels';
import { generateItemUUID as generateSequentialItemUUID } from './lib/itemIds';
import { resolveExistingMediaPaths, resolveSafeMediaRelativePath } from './lib/media-request';
import { resolveExternalDocFileForServe } from './lib/external-docs';
import { emitMediaAudit } from './lib/media-audit';

const actions = loadActions();

const pendingCsvIngestionOptions = new Map<string, IngestCsvFileOptions>();

function registerCsvIngestionOptions(absPath: string, options: IngestCsvFileOptions): void {
  pendingCsvIngestionOptions.set(absPath, options);
}

function clearCsvIngestionOptions(absPath: string): void {
  pendingCsvIngestionOptions.delete(absPath);
}

let shopwareConfig: ShopwareConfig = {
  enabled: false,
  baseUrl: null,
  salesChannelAccessKey: null,
  requestTimeoutMs: SHOPWARE_DEFAULT_REQUEST_TIMEOUT_MS,
  credentials: {}
};
let shopwareConfigIssues: string[] = [];
let shopwareConfigReady = false;

try {
  shopwareConfig = getShopwareConfig();
  shopwareConfigIssues = logShopwareConfigIssues(console, shopwareConfig);
  shopwareConfigReady = shopwareConfig.enabled && shopwareConfigIssues.length === 0;
} catch (err) {
  console.error('[server] Failed to initialize Shopware configuration', err);
  shopwareConfigIssues = ['Shopware configuration evaluation failed; integration disabled.'];
}

function resolveRequestBase(req: IncomingMessage): string {
  const hostHeader = req.headers.host;
  const forwardedProtoHeader = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim();
  const normalizedForwarded =
    forwardedProtoHeader && ['http', 'https'].includes(forwardedProtoHeader.toLowerCase())
      ? (forwardedProtoHeader.toLowerCase() as 'http' | 'https')
      : null;
  const socketEncrypted = Boolean((req.socket as { encrypted?: boolean }).encrypted);
  const inferredProtocol = normalizedForwarded || (socketEncrypted ? 'https' : PUBLIC_PROTOCOL);

  if (hostHeader) {
    return `${inferredProtocol}://${hostHeader}`;
  }

  return PUBLIC_ORIGIN;
}

// public directory selection: prefer dist/public, fall back to repo frontend/public
const DIST_PUBLIC = path.join(__dirname, '../frontend/public');
const REPO_PUBLIC = path.join(__dirname, '../../..', 'frontend', 'public');
export let PUBLIC_DIR = DIST_PUBLIC;
const ENV_PREVIEW_DIR = (process.env.PRINT_PREVIEW_DIR || '').trim();
export let PREVIEW_DIR = ENV_PREVIEW_DIR || path.join(PUBLIC_DIR, 'prints');
let PREVIEW_DIR_SOURCE: 'env' | 'public' = ENV_PREVIEW_DIR ? 'env' : 'public';

try {
  fs.mkdirSync(INBOX_DIR, { recursive: true });
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
  // set PUBLIC_DIR at runtime depending on where index.html exists
  PUBLIC_DIR = fs.existsSync(path.join(DIST_PUBLIC, 'index.html'))
    ? DIST_PUBLIC
    : fs.existsSync(path.join(REPO_PUBLIC, 'index.html'))
      ? REPO_PUBLIC
      : DIST_PUBLIC;
  if (ENV_PREVIEW_DIR) {
    PREVIEW_DIR = path.resolve(ENV_PREVIEW_DIR);
    PREVIEW_DIR_SOURCE = 'env';
  } else {
    PREVIEW_DIR = path.join(PUBLIC_DIR, 'prints');
    PREVIEW_DIR_SOURCE = 'public';
  }
  fs.mkdirSync(PREVIEW_DIR, { recursive: true });
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  console.info('[server] Print preview directory resolved', {
    publicDir: PUBLIC_DIR,
    previewDir: PREVIEW_DIR,
    source: PREVIEW_DIR_SOURCE
  });
  // Log at startup, not on the first visitor: a wrong mount would otherwise only show as the neutral page.
  console.info('[server] Branding', {
    brandingDir: BRANDING_DIR,
    landingPage: resolveLandingFile(BRANDING_DIR, PUBLIC_DIR),
    headerLogo: HEADER_LOGO ? headerLogoFile(BRANDING_DIR) : null
  });
  if (BRANDING_DIR && !fs.existsSync(BRANDING_DIR)) {
    console.warn(`[server] BRANDING_DIR ${BRANDING_DIR} does not exist; using the neutral landing page and wordmark`);
  }
} catch (err) {
  console.error('Failed to initialise directories', err);
}

// TODO(agent): Revisit deferred agentic_runs cleanup once CSV processing failures are tracked.
async function handleCsv(absPath: string): Promise<void> {
  const pendingOptions = pendingCsvIngestionOptions.get(absPath);
  const zeroStock = pendingOptions?.zeroStock ?? IMPORTER_FORCE_ZERO_STOCK;
  if (zeroStock) {
    console.info('[watcher] Zero stock mode active for CSV ingestion', {
      file: absPath,
      source: pendingOptions ? 'request' : 'config'
    });
  }
  try {
    try {
      const baseName = path.basename(absPath);
      const originalName = baseName.includes('_') ? baseName.slice(baseName.indexOf('_') + 1) : baseName;
      const normalizedName = normalizeCsvFilename(originalName);
      const fileBuffer = fs.readFileSync(absPath);
      const checksum = computeChecksum(fileBuffer);
      const duplicate = findArchiveDuplicate(ARCHIVE_DIR, normalizedName, checksum);
      if (duplicate) {
        console.warn(
          '[watcher] Skipping duplicate CSV ingestion',
          normalizedName,
          'reason:',
          duplicate.reason,
          'match:',
          duplicate.entry
        );
        try {
          fs.rmSync(absPath, { force: true });
        } catch (removeError) {
          console.error('[watcher] Failed to remove duplicate CSV from inbox', absPath, removeError);
        }
        return;
      }
    } catch (duplicateError) {
      console.error('[watcher] Failed to evaluate duplicate CSV upload', absPath, duplicateError);
    }
    const { count, boxes } = await ingestCsvFile(absPath, { zeroStock });
    const deferredAgenticRunsPath = `${absPath}.agentic_runs.csv`;
    if (fs.existsSync(deferredAgenticRunsPath)) {
      console.info('[watcher] Found deferred agentic_runs.csv for inbox CSV', {
        file: deferredAgenticRunsPath,
      });
      try {
        const deferredBuffer = fs.readFileSync(deferredAgenticRunsPath);
        const { count: agenticCount, skippedMissingReferences } = await ingestAgenticRunsCsv(deferredBuffer);
        console.info('[watcher] Completed deferred agentic_runs.csv ingestion', {
          rowsProcessed: agenticCount,
          skippedMissingReferences,
          file: deferredAgenticRunsPath,
        });
      } catch (agenticError) {
        console.error('[watcher] Failed deferred agentic_runs.csv ingestion', {
          file: deferredAgenticRunsPath,
          error: agenticError,
        });
      } finally {
        try {
          fs.rmSync(deferredAgenticRunsPath, { force: true });
        } catch (cleanupError) {
          console.error('[watcher] Failed to remove deferred agentic_runs.csv', {
            file: deferredAgenticRunsPath,
            error: cleanupError,
          });
        }
      }
    }
    const archived = path.join(
      ARCHIVE_DIR,
      path.basename(absPath).replace(/\.csv$/i, `.${Date.now()}.csv`)
    );
    fs.renameSync(absPath, archived);
    console.log(
      `Ingested ${count} rows from ${path.basename(absPath)} → boxes: ${boxes.join(', ')}`
    );
  } catch (e) {
    console.error(`Failed ingest ${absPath}:`, (e as Error).message);
  } finally {
    clearCsvIngestionOptions(absPath);
  }
}

// TODO(agent): Confirm watcher skip logging for deferred agentic_runs CSV files remains aligned with inbox conventions.
function handleCsvWatcherEvent(filePath: string, event: 'add' | 'change'): void {
  if (filePath.endsWith('.agentic_runs.csv')) {
    console.info('[watcher] Skipping deferred agentic_runs.csv file', {
      event,
      file: filePath
    });
    return;
  }
  if (filePath.endsWith('.csv')) {
    handleCsv(filePath);
  }
}

chokidar
  .watch(INBOX_DIR, {
    ignoreInitial: false,
    awaitWriteFinish: { stabilityThreshold: 250 }
  })
  .on('add', (p: string) => handleCsvWatcherEvent(p, 'add'))
  .on('change', (p: string) => handleCsvWatcherEvent(p, 'change'));

// TODO(agent): Consolidate item quantity parsing helpers across print flows once shared utilities exist.
function resolveEinheit(value: unknown, itemId: string): ItemEinheit | null {
  try {
    return normalizeItemEinheit(value);
  } catch (error) {
    console.error('[print-worker] Failed to normalize Einheit', { itemId, error });
    return null;
  }
}

function parseAufLagerValue(value: unknown, itemId: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = Number.parseFloat(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    } catch (error) {
      console.error('[print-worker] Failed to parse Auf_Lager', { itemId, value, error });
      return 0;
    }
  }
  return 0;
}

// Validate the feature manifest before any background job below reads it: a typo must stop the
// app, not silently leave e.g. the AI dispatcher running (backend/lib/features.ts).
try {
  const features = loadFeatures();
  const disabled = FEATURE_KEYS.filter((k) => !features[k]);
  if (disabled.length) console.info('[features] Disabled in this deployment:', disabled.join(', '));
} catch (err) {
  console.error('[server] Invalid feature manifest — aborting startup.', err);
  process.exit(1);
}

let printWorkerBrowserModeLogged = false;
async function runPrintWorker(): Promise<void> {
  // In browser mode the backend cannot reach CUPS; claiming would only turn every queued job into
  // an Error. Jobs stay Queued and print once the mode is switched back (or an agent picks them up).
  if ((await resolvePrinterDispatch()).mode === 'browser') {
    if (!printWorkerBrowserModeLogged) {
      console.warn('[print-worker] printer.mode=browser; background label jobs stay queued (no browser to send them)');
      printWorkerBrowserModeLogged = true;
    }
    return;
  }
  printWorkerBrowserModeLogged = false;
  const staleThreshold = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  await recoverStaleLabelJobs(staleThreshold);
  const job = await claimNextLabelJob() as LabelJob | undefined;
  if (!job) return;
  try {
    const item = await getItem(job.ItemUUID) as Item | undefined;
    if (!item) {
      console.error('Label job item not found', job.ItemUUID);
      await updateLabelJobStatus(job.Id, 'Error', 'item not found');
      return;
    }
    const einheit = resolveEinheit(item.Einheit, item.ItemUUID);
    const parsedAufLager = parseAufLagerValue(item.Auf_Lager, item.ItemUUID);
    if (einheit !== ItemEinheit.Menge && parsedAufLager > 1) {
      console.warn('[print-worker] Instance item has Auf_Lager > 1', {
        itemId: item.ItemUUID,
        artikelNumber: item.Artikel_Nummer ?? null,
        aufLager: parsedAufLager
      });
    }
    const parsedQuantity = einheit === ItemEinheit.Menge ? parsedAufLager : 1;

    const toIsoString = (value: unknown): string | null => {
      if (!value) return null;
      const date = value instanceof Date ? value : new Date(value as string);
      return Number.isNaN(date.getTime()) ? null : date.toISOString();
    };

    const itemData: ItemLabelPayload = {
      type: 'item',
      id: item.ItemUUID,
      labelText: item.Artikel_Nummer?.trim() || item.ItemUUID,
      materialNumber: item.Artikel_Nummer?.trim() || null,
      boxId: item.BoxID || null,
      location: item.Location?.trim() || null,
      category: 'Find Me !è',
      quantity: Number.isFinite(parsedQuantity) ? parsedQuantity : null,
      addedAt: toIsoString(item.Datum_erfasst || item.UpdatedAt),
      updatedAt: toIsoString(item.UpdatedAt)
    };

    const outPath = path.join(
      PREVIEW_DIR,
      `queue-item-${item.ItemUUID}-${Date.now()}.html`.replace(/[^\w.\-]/g, '_')
    );

    try {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
    } catch (dirErr) {
      console.error('Print worker failed to prepare preview directory', dirErr);
      void updateLabelJobStatus(job.Id, 'Error', 'preview_directory_unavailable');
      return;
    }

    try {
      await htmlForItem({ itemData, outPath });
    } catch (htmlErr) {
      console.error('Print worker failed to generate HTML label', htmlErr);
      void updateLabelJobStatus(job.Id, 'Error', (htmlErr as Error).message);
      return;
    }

    // TODO(agent): Measure render latency for label printing to keep template compatibility visible in dashboards.
    const queueResolution = await resolvePrinterQueue('item');
    if (queueResolution.source === 'missing') {
      console.warn('[print-worker] Printer queue missing for item label jobs', {
        itemId: item.ItemUUID,
        jobId: job.Id
      });
    }
    try {
      const result = await printFile({
        filePath: outPath,
        jobName: `Item ${item.ItemUUID}`,
        renderMode: 'html-to-pdf',
        printerQueue: queueResolution.queue
      });
      if (!result.sent) {
        console.error('Print worker failed to dispatch HTML label', {
          itemId: item.ItemUUID,
          jobId: job.Id,
          reason: result.reason
        });
        void updateLabelJobStatus(job.Id, 'Error', result.reason || 'print_failed');
        return;
      }
      void updateLabelJobStatus(job.Id, 'Done', null);
      console.log(`Printed label for ${item.ItemUUID}`);
    } catch (err) {
      console.error('Print worker encountered an unexpected error during print dispatch', err);
      void updateLabelJobStatus(job.Id, 'Error', (err as Error).message);
    }
  } catch (e) {
    console.error('Print worker failed', e);
    void updateLabelJobStatus(job.Id, 'Error', (e as Error).message);
  }
}
if (isFeatureEnabled('printing')) {
  setInterval(runPrintWorker, 750);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

type ActionContext = {
  upsertBox: typeof upsertBox;
  runUpsertBox: typeof runUpsertBox;
  persistItem: typeof persistItem;
  persistItemInstance: typeof persistItemInstance;
  persistItemReference: typeof persistItemReference;
  persistItemWithinTransaction: typeof persistItemWithinTransaction;
  findByMaterial: typeof findByMaterial;
  itemsByBox: typeof itemsByBox;
  boxesByLocation: typeof boxesByLocation;
  getBox: typeof getBox;
  getItemReference: typeof getItemReference;
  countInstancesForReference: typeof countInstancesForReference;
  deleteItemReference: typeof deleteItemReference;
  listBoxes: typeof listBoxes;
  getItem: typeof getItem;
  decrementItemStock: typeof decrementItemStock;
  incrementItemStock: typeof incrementItemStock;
  zeroItemStock: typeof zeroItemStock;
  deleteItem: typeof deleteItem;
  deleteBox: typeof deleteBox;
  bulkMoveItems: typeof bulkMoveItems;
  bulkRemoveItemStock: typeof bulkRemoveItemStock;
  bulkUpdateItemRefShopFields: typeof bulkUpdateItemRefShopFields;
  upsertAgenticRun: typeof upsertAgenticRun;
  getAgenticRun: typeof getAgenticRun;
  updateAgenticRunStatus: typeof updateAgenticRunStatus;
  listItems: typeof listItems;
  listItemsWithFilters: typeof listItemsWithFilters;
  getAdjacentItemIds: typeof getAdjacentItemIds;
  htmlForBox: typeof htmlForBox;
  htmlForItem: typeof htmlForItem;
  htmlForShelf: typeof htmlForShelf;
  printFile: typeof printFile;
  testPrinterConnection: typeof testPrinterConnection;
  EVENT_LABELS: typeof EVENT_LABELS;
  eventLabel: typeof eventLabel;
  logEvent: typeof logEvent;
  listEventsForBox: typeof listEventsForBox;
  listEventsForItem: typeof listEventsForItem;
  listActivities: typeof listActivities;
  listRecentEvents: typeof listRecentEvents;
  countBoxes: typeof countBoxes;
  countEvents: typeof countEvents;
  countItems: typeof countItems;
  countItemsNoBox: typeof countItemsNoBox;
  countAgenticRunsByStatus: typeof countAgenticRunsByStatus;
  countEnrichedItemReferences: typeof countEnrichedItemReferences;
  listItemsForCo2: typeof listItemsForCo2;
  sumInventoryWeightKg: typeof sumInventoryWeightKg;
  sumInventoryPriceValue: typeof sumInventoryPriceValue;
  getSystemSetting: typeof getSystemSetting;
  setSystemSetting: typeof setSystemSetting;
  listRecentBoxes: typeof listRecentBoxes;
  getMaxShelfIndex: typeof getMaxShelfIndex;
  getMaxBoxId: typeof getMaxBoxId;
  getMaxArtikelNummer: typeof getMaxArtikelNummer;
  listItemReferences: typeof listItemReferences;
  listItemReferencesWithFilters: typeof listItemReferencesWithFilters;
  listItemsForExport: typeof listItemsForExport;
  updateAgenticReview: typeof updateAgenticReview;
  listStubs: typeof listStubs;
  createStub: typeof createStub;
  closeStub: typeof closeStub;
  INBOX_DIR: typeof INBOX_DIR;
  PUBLIC_DIR: typeof PUBLIC_DIR;
  PREVIEW_DIR: typeof PREVIEW_DIR;
  agenticServiceEnabled: boolean;
  registerCsvIngestionOptions: typeof registerCsvIngestionOptions;
  clearCsvIngestionOptions: typeof clearCsvIngestionOptions;
  getAgenticRequestLog: typeof getAgenticRequestLog;
  shopware: {
    config: ShopwareConfig;
    issues: string[];
    ready: boolean;
  };
  // Forward-auth identity resolved per request (docs/PLANNING_TENANCY.md Phase 1).
  identity: RequestIdentity;
};

const agenticServiceEnabled = isFeatureEnabled('agentic');

const agenticInvoker = new AgenticModelInvoker({ logger: console });
const boundAgenticInvokeModel = agenticInvoker.invoke.bind(agenticInvoker);
const boundAgenticSuggestPrice = agenticInvoker.suggestPrice.bind(agenticInvoker);

let agenticDependenciesLogged = false;

function createAgenticServiceDependencies(
  overrides: Partial<Pick<AgenticServiceDependencies, 'logger' | 'now'>> = {}
): AgenticServiceDependencies {
  const logger = overrides.logger ?? console;

  if (!agenticDependenciesLogged) {
    logger.info?.('[agentic-service] In-process orchestrator dependencies initialized.');
    agenticDependenciesLogged = true;
  }

  return {
    getAgenticRun,
    getItemReference,
    upsertAgenticRun: upsertAgenticRun as (params: Record<string, unknown>) => Promise<void>,
    updateAgenticRunStatus: updateAgenticRunStatus as (params: Record<string, unknown>) => Promise<number>,
    updateQueuedAgenticRunQueueState,
    logEvent,
    findByMaterial,
    logger,
    now: overrides.now ?? (() => new Date()),
    invokeModel: boundAgenticInvokeModel
  };
}

if (agenticServiceEnabled) {
  console.info('[server] In-process agentic orchestrator active; runs queue on start, dispatcher picks them up.');
  // Load any cockpit flag overrides (AUTO_APPROVE/REWORK/REVIEW) persisted in system_settings into the
  // live config objects before the first dispatch tick, so the operator's last toggle wins over env.
  void hydrateAgenticFlagsFromSettings(console).catch((err: unknown) => {
    console.error('[agentic-service] Failed to hydrate agentic flags from settings', err);
  });
  // TODO(agentic-queue-dispatch): Revisit dispatch cadence once agentic queue volume increases.
  const agenticQueueDispatchIntervalMs = 5000;
  const agenticQueueDispatchLimit = 5;
  const agenticQueueDependencies = createAgenticServiceDependencies();
  // Reentrancy guard: the concurrency cap (MAX_CONCURRENT_RUNNING_RUNS) is enforced by computing
  // availableSlots = MAX - runningCount and claiming at most that many. That read-then-claim is NOT
  // atomic across dispatch invocations, so if a tick's DB work outlasts the interval, the next
  // setInterval firing overlaps it: both read the same low runningCount and both claim, promoting more
  // than the cap into 'running' — the over-cap sweep then cancels the excess instead of letting it wait.
  // Serializing ticks makes each claim see the previous tick's committed promotions, so the queue never
  // over-fills.
  let dispatchInFlight = false;
  const dispatchQueuedRuns = () => {
    if (dispatchInFlight) {
      // Previous tick still running; skip this firing rather than double-claim into the running slots.
      return;
    }
    dispatchInFlight = true;
    // dispatchQueuedAgenticRuns is async; fire-and-forget with local error handling
    void dispatchQueuedAgenticRuns(agenticQueueDependencies, { limit: agenticQueueDispatchLimit }).then((summary) => {
      // if (summary.scheduled || summary.skipped || summary.failed) {
      //   console.info('[agentic-service] Queued agentic run dispatch summary', summary);
      // }
    }).catch((err: unknown) => {
      console.error('[agentic-service] Failed to dispatch queued agentic runs', err);
    }).finally(() => {
      dispatchInFlight = false;
    });
  };
  setInterval(dispatchQueuedRuns, agenticQueueDispatchIntervalMs);
  void (async () => {
    try {
      const result = await resumeStaleAgenticRuns(agenticQueueDependencies);
      console.info('[agentic-service] Startup stale run resume summary', result);
    } catch (err) {
      console.error('[agentic-service] Failed to resume stale agentic runs on startup', err);
    }
  })();
}

// Poll cadence for the Shopware sync worker. Hardcoded (the old SHOPWARE_QUEUE_POLL_INTERVAL_MS env
// was retired as dead in #936); revisit if it needs to be tunable per deployment.
const SHOPWARE_SYNC_POLL_INTERVAL_MS = 10_000;
// Orders change on a human timescale (placed → shipped takes hours); a minute keeps the oversell window
// (order placed but unit not yet reserved) short without hammering the Admin API.
const SHOPWARE_ORDER_POLL_INTERVAL_MS = 60_000;

if (SHOPWARE_SYNC_ENABLED && isFeatureEnabled('shopware')) {
  if (!shopwareConfigReady) {
    console.warn('[server] SHOPWARE_SYNC_ENABLED=true but Shopware config is incomplete; sync worker not started.', {
      issues: shopwareConfigIssues
    });
  } else {
    try {
      const shopwareAdminClient = createShopwareAdminClient(shopwareConfig);
      const shopwareSyncClient = createShopwareSyncClient({
        adminClient: shopwareAdminClient,
        loadSnapshot: getShopwareSyncSnapshotForPayload,
        persistProductId: setShopwareProductId,
        persistVariantId: setItemShopwareVariantId,
        logger: console
      });
      let shopwareSyncRunning = false;
      const runShopwareSync = async () => {
        // Reentrancy guard: skip this tick if the previous batch is still in flight (slow Shopware).
        if (shopwareSyncRunning) return;
        shopwareSyncRunning = true;
        try {
          await processShopwareQueue({ client: shopwareSyncClient, logger: console });
        } catch (err) {
          console.error('[server] Shopware sync worker tick failed', err);
        } finally {
          shopwareSyncRunning = false;
        }
      };
      setInterval(() => void runShopwareSync(), SHOPWARE_SYNC_POLL_INTERVAL_MS);
      console.info('[server] Shopware sync worker started', { intervalMs: SHOPWARE_SYNC_POLL_INTERVAL_MS });

      if (SHOPWARE_ORDER_SYNC_ENABLED) {
        const shopOrderDeps = createShopOrderSyncDeps(shopwareAdminClient, console);
        let shopOrderSyncRunning = false;
        const runShopOrderSync = async () => {
          if (shopOrderSyncRunning) return;
          shopOrderSyncRunning = true;
          try {
            await processShopOrders(shopOrderDeps);
          } catch (err) {
            console.error('[server] Shop order sync tick failed', err);
          } finally {
            shopOrderSyncRunning = false;
          }
        };
        setInterval(() => void runShopOrderSync(), SHOPWARE_ORDER_POLL_INTERVAL_MS);
        console.info('[server] Shop order sync started', { intervalMs: SHOPWARE_ORDER_POLL_INTERVAL_MS });
      }
    } catch (err) {
      console.error('[server] Failed to start Shopware sync worker', err);
    }
  }
}

// ERP_NIGHTLY_SYNC_ENABLED is the env-level default; the runtime toggle lives in system_settings
// so it persists across restarts and can be flipped from the admin page without redeploying.
// Seed only on first startup (existing !== null means the operator has already set it). Called after
// initDb: on a fresh DB system_settings does not exist yet, and a failed seed left the sync off.
async function seedNightlyErpSyncSetting(): Promise<void> {
  try {
    const existing = await getSystemSetting('erp_nightly_sync_enabled');
    if (existing === null) {
      await setSystemSetting('erp_nightly_sync_enabled', ERP_NIGHTLY_SYNC_ENABLED ? 'true' : 'false');
    }
  } catch (err) {
    console.error('[nightly-erp-sync] Failed to seed system setting', err);
  }
}

let lastErpNightlySyncDate: string | null = null;
setInterval(() => {
  void (async () => {
    const now = new Date();
    if (now.getUTCHours() !== ERP_NIGHTLY_SYNC_HOUR) return;
    const today = now.toISOString().slice(0, 10);
    if (lastErpNightlySyncDate === today) return;

    const enabled = await getSystemSetting('erp_nightly_sync_enabled');
    if (enabled !== 'true') return;
    if (!isFeatureEnabled('erp-sync')) return;
    if (!ERP_SYNC_ENABLED) {
      console.info('[nightly-erp-sync] Skipped: ERP_SYNC_ENABLED is false');
      return;
    }

    // listRefsChangedSinceSync only returns refs where LastSyncedAt IS NOT NULL —
    // an item enters the cycle only after its first manual sync (opt-in model).
    const artikelNummern = await listRefsChangedSinceSync();
    if (artikelNummern.length === 0) {
      console.info('[nightly-erp-sync] No changed refs to sync');
      lastErpNightlySyncDate = today;
      return;
    }

    console.info('[nightly-erp-sync] Starting sync', { count: artikelNummern.length, date: today });
    // Set date BEFORE the HTTP call so a slow sync or restart doesn't trigger a second run for the same day.
    lastErpNightlySyncDate = today;

    const body = JSON.stringify({ artikelNummern });
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: HTTP_PORT,
        path: '/api/sync/erp',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
      },
      (res) => {
        let data = '';
        res.on('data', (chunk: Buffer) => { data += chunk; });
        res.on('end', () => {
          console.info('[nightly-erp-sync] HTTP response', { status: res.statusCode });
          if (res.statusCode === 200) {
            void markRefsSynced(artikelNummern).catch(
              (err) => console.error('[nightly-erp-sync] Failed to mark refs synced', err)
            );
          }
        });
      }
    );
    req.on('error', (err) => console.error('[nightly-erp-sync] Request failed', err));
    req.write(body);
    req.end();
  })().catch((err) => console.error('[nightly-erp-sync] Scheduler error', err));
}, 60_000);
async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<any> {
  try {
    // console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
    if (!req.url) {
      sendJson(res, 400, { error: 'Bad request' });
      return;
    }

    const url = new URL(req.url, resolveRequestBase(req));
    if (!isRequestAllowed(req, url.pathname)) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }
    // Customers (role viewer) are held to an allowlist here, ahead of every route, not only the actions.
    if (isViewer(resolveIdentity(req))) {
      const viewerAction = actions.find((a) => a.matches?.(url.pathname, req.method || 'GET'));
      const refused = await refuseViewerRequest(req.method || 'GET', url.pathname, viewerAction?.key ?? null);
      if (refused) {
        sendJson(res, refused, { error: refused === 404 ? 'Not found' : 'Forbidden' });
        return;
      }
    }
    if (url.pathname === '/' && req.method === 'GET') {
      const p = path.join(PUBLIC_DIR, 'index.html');
      try {
        return sendAppShellFile(req, res, p, 'text/html; charset=utf-8');
      } catch (err) {
        console.error('Failed to serve index.html', err);
        res.writeHead(500); return res.end('Internal error');
      }
    }

    // Public landing page for visitors who aren't logged in: the proxy shows it in place of any page
    // URL that fails forward-auth. Static, no data, so it stays outside PROTECTED_PREFIXES. no-store
    // (no ETag): it is also served under other URLs' 401s, where conditional caching makes no sense.
    if (url.pathname === '/landing' && req.method === 'GET') {
      const file = resolveLandingFile(BRANDING_DIR, PUBLIC_DIR);
      try {
        const data = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(data);
      } catch (err) {
        console.error(`Failed to serve landing page ${file}`, err);
        res.writeHead(404); return res.end('Not found');
      }
    }

    // Guest mini-game widget for the landing page (lib/guest-access.ts). Lives under the anonymous guest prefix
    // because the landing page is shown to logged-out visitors, for whom every other URL answers 401.
    if (url.pathname === '/api/public/guest/game.js' && req.method === 'GET') {
      if (!GUEST_ACCESS_SECRET) { res.writeHead(404); return res.end('Not found'); }
      try {
        const data = fs.readFileSync(path.join(PUBLIC_DIR, 'guest', 'game.js'));
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
        return res.end(data);
      } catch (err) {
        console.error('Failed to serve guest game script', err);
        res.writeHead(404); return res.end('Not found');
      }
    }

    // Header logo from the installation's branding folder. Only reached after login (the proxy guards every
    // route but /landing), like the app shell that shows it. no-cache: a swapped file shows on the next load.
    if (url.pathname === HEADER_LOGO_URL && req.method === 'GET') {
      const file = headerLogoFile(BRANDING_DIR);
      if (!file) { res.writeHead(404); return res.end('Not found'); }
      try {
        const data = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
        return res.end(data);
      } catch (err) {
        console.error(`Failed to serve header logo ${file}`, err);
        res.writeHead(404); return res.end('Not found');
      }
    }

    if (url.pathname === '/bundle.js' && req.method === 'GET') {
      const p = path.join(PUBLIC_DIR, 'bundle.js');
      try {
        return sendAppShellFile(req, res, p, 'text/javascript; charset=utf-8');
      } catch (err) {
        console.error('Bundle not found', err);
        res.writeHead(404); return res.end('Not found');
      }
    }

    if (url.pathname === '/bundle.css' && req.method === 'GET') {
      const p = path.join(PUBLIC_DIR, 'styles.css');
      try {
        return sendAppShellFile(req, res, p, 'text/css; charset=utf-8');
      } catch {
        res.writeHead(404); return res.end('Not found');
      }
    }

    // TODO(agent): Remove legacy print page redirects once clients stop requesting retired templates.
    if (url.pathname.startsWith('/print/') && req.method === 'GET') {
      const legacyRedirects = new Map<string, string>([
        ['/print/item-label.html', '/print/29x90.html'],
        ['/print/box-label.html', '/print/62x100.html'],
        ['/print/23x23.html', '/print/62x100.html']
      ]);
      const redirect = legacyRedirects.get(url.pathname);
      if (redirect) {
        console.warn('[print] Legacy print page requested; redirecting to canonical template', {
          requested: url.pathname,
          redirect
        });
        res.writeHead(302, { Location: redirect });
        return res.end();
      }

      const relativePath = url.pathname.replace(/^\/+/, '');
      const resolvedPath = path.join(PUBLIC_DIR, relativePath);
      try {
        if (!resolvedPath.startsWith(path.join(PUBLIC_DIR, 'print'))) {
          throw new Error('bad path');
        }
        const html = fs.readFileSync(resolvedPath);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      } catch (err) {
        console.warn('[print] Print template not found', { requested: url.pathname, error: err });
        res.writeHead(404); return res.end('Not found');
      }
    }

    if (url.pathname.startsWith('/prints/') && req.method === 'GET') {
      const relativePath = url.pathname.replace(/^\/prints\//, '');
      const p = path.join(PREVIEW_DIR, relativePath);
      try {
        if (!p.startsWith(PREVIEW_DIR)) throw new Error('bad path');
        if (fs.existsSync(p)) {
          const ext = path.extname(p).toLowerCase();
          const contentType = ext === '.pdf'
            ? 'application/pdf'
            : 'text/html; charset=utf-8';
          res.writeHead(200, { 'Content-Type': contentType });
          return res.end(fs.readFileSync(p));
        }
      } catch {
        // fallthrough
      }
      res.writeHead(404); return res.end('Not found');
    }

    if (url.pathname.startsWith('/media/') && req.method === 'GET') {
      const requestedRelativePath = url.pathname.slice('/media/'.length);
      const safeRelativePath = resolveSafeMediaRelativePath(requestedRelativePath);
      if (!safeRelativePath) {
        console.warn('[media] Rejected unsafe media request path', { requestedPath: requestedRelativePath });
        res.writeHead(404); return res.end('Not found');
      }

      const fetchRoots = resolveFetchMediaRoots();
      const matches = resolveExistingMediaPaths(fetchRoots, safeRelativePath);
      if (matches.length === 0) {
        console.warn('[media] Media file not found in configured roots', {
          requestedPath: safeRelativePath,
          roots: fetchRoots
        });
        res.writeHead(404); return res.end('Not found');
      }

      const selected = matches[0];
      try {
        const data = fs.readFileSync(selected.filePath);
        const ext = path.extname(selected.filePath).toLowerCase();
        const ct = ext === '.png' ? 'image/png'
          : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
          : ext === '.gif' ? 'image/gif'
          : ext === '.webp' ? 'image/webp'
          : ext === '.pdf' ? 'application/pdf'
          : ext === '.svg' ? 'image/svg+xml'
          : ext === '.txt' ? 'text/plain; charset=utf-8'
          : ext === '.json' ? 'application/json'
          : 'application/octet-stream';
        console.info('[media] Served media file from configured root', {
          requestedPath: safeRelativePath,
          servedFromRoot: selected.root,
          filePath: selected.filePath,
          matchCount: matches.length
        });
        res.writeHead(200, { 'Content-Type': ct });
        return res.end(data);
      } catch (err) {
        console.error('[media] Failed to serve resolved media file', {
          requestedPath: safeRelativePath,
          servedFromRoot: selected.root,
          filePath: selected.filePath,
          error: err
        });
        res.writeHead(404); return res.end('Not found');
      }
    }

    // Help docs live outside the action registry, so the `help` feature is gated here.
    if (url.pathname.startsWith('/api/user-docs') && !isFeatureEnabled('help')) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    if (url.pathname === '/api/user-docs' && req.method === 'GET') {
      const USER_DOCS_DIR = path.join(__dirname, '../../docs/user');
      try {
        const files = fs.readdirSync(USER_DOCS_DIR)
          .filter((f) => f.endsWith('.md') && f !== 'README.md')
          .sort(compareDocNames);
        const docs: Array<{ name: string; title: string }> = [];
        for (const fileName of files) {
          const name = fileName.replace(/\.md$/, '');
          let title = name;
          try {
            const raw = fs.readFileSync(path.join(USER_DOCS_DIR, fileName), 'utf8');
            // A page for a switched-off feature is left out of the list entirely.
            if (!isDocPageEnabled(raw, isFeatureEnabled)) continue;
            const firstLine = raw.split('\n')[0] ?? '';
            if (firstLine.startsWith('# ')) title = firstLine.slice(2).trim();
          } catch { /* keep filename as title */ }
          docs.push({ name, title });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(docs));
      } catch (err) {
        console.error('[user-docs] Failed to list docs directory', { error: err });
        res.writeHead(500); return res.end('Internal error');
      }
    }

    if (url.pathname.startsWith('/api/user-docs/') && req.method === 'GET') {
      const USER_DOCS_DIR = path.join(__dirname, '../../docs/user');
      const rawName = url.pathname.slice('/api/user-docs/'.length);
      const safeName = decodeURIComponent(rawName);
      // reject traversal attempts
      if (!safeName || safeName.includes('/') || safeName.includes('..') || safeName.includes('\0')) {
        res.writeHead(400); return res.end('Bad request');
      }
      const filePath = path.join(USER_DOCS_DIR, `${safeName}.md`);
      if (!filePath.startsWith(USER_DOCS_DIR + path.sep) && filePath !== USER_DOCS_DIR) {
        res.writeHead(400); return res.end('Bad request');
      }
      try {
        const data = fs.readFileSync(filePath, 'utf8');
        if (safeName === 'README' || !isDocPageEnabled(data, isFeatureEnabled)) {
          res.writeHead(404); return res.end('Not found');
        }
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        return res.end(filterDocSections(data, isFeatureEnabled));
      } catch {
        res.writeHead(404); return res.end('Not found');
      }
    }

    if (url.pathname.startsWith('/external-docs/') && req.method === 'GET') {
      // URL shape: /external-docs/:dirName/:itemUUID/:fileName
      const segments = url.pathname.slice('/external-docs/'.length).split('/');
      if (segments.length < 3) {
        res.writeHead(400); return res.end('Bad request');
      }
      const [rawDirName, rawItemUUID, ...fileSegments] = segments;
      const dirName = decodeURIComponent(rawDirName);
      const itemUUID = decodeURIComponent(rawItemUUID);
      const rawFileName = fileSegments.map(decodeURIComponent).join('/');

      const dirConfig = ALT_DOC_DIRS.find((d) => d.name === dirName);
      if (!dirConfig) {
        console.warn('[external-docs] Unknown directory name in request', { dirName });
        res.writeHead(404); return res.end('Not found');
      }

      const safeFileName = resolveSafeMediaRelativePath(rawFileName);
      if (!safeFileName || safeFileName.includes('/')) {
        console.warn('[external-docs] Rejected unsafe file name', { rawFileName });
        res.writeHead(400); return res.end('Bad request');
      }

      const ext = path.extname(safeFileName).toLowerCase();
      const allowedExts = new Set(['.pdf', '.txt', '.csv', '.xml', '.json']);
      if (!allowedExts.has(ext)) {
        console.warn('[external-docs] Rejected file with disallowed extension', { safeFileName, ext });
        res.writeHead(404); return res.end('Not found');
      }

      const itemRow = await queryOne<{ ItemUUID: string; Artikel_Nummer: string | null; SerialNumber: string | null; MacAddress: string | null; EAN: string | null }>(
        'SELECT i."ItemUUID", i."Artikel_Nummer", i."SerialNumber", i."MacAddress", r."EAN" FROM items i LEFT JOIN item_refs r ON r."Artikel_Nummer" = i."Artikel_Nummer" WHERE i."ItemUUID" = $1',
        [itemUUID]
      ) ?? undefined;

      if (!itemRow) {
        res.writeHead(404); return res.end('Not found');
      }

      const resolveCtx = {
        itemUUID: itemRow.ItemUUID,
        ean: itemRow.EAN ?? null,
        serialNumber: itemRow.SerialNumber ?? null,
        macAddress: itemRow.MacAddress ?? null,
        artikelNummer: itemRow.Artikel_Nummer ?? null
      };

      // Fallback-chain dirs can hold files under more than one folder (e.g. serial + MAC), so find
      // the accepted-type folder that actually contains this file rather than assuming the primary.
      const resolved = resolveExternalDocFileForServe(dirConfig, resolveCtx, safeFileName);
      if (!resolved) {
        console.warn('[external-docs] Requested file not resolvable for item', { safeFileName, dirName, itemUUID });
        res.writeHead(404); return res.end('Not found');
      }

      const filePath = path.join(resolved.dirPath, safeFileName);
      try {
        const data = fs.readFileSync(filePath);
        const ct = ext === '.pdf' ? 'application/pdf'
          : ext === '.txt' ? 'text/plain; charset=utf-8'
          : ext === '.csv' ? 'text/csv; charset=utf-8'
          : ext === '.xml' ? 'application/xml'
          : ext === '.json' ? 'application/json'
          : 'application/octet-stream';
        emitMediaAudit({
          action: 'fetch',
          scope: 'external-docs',
          identifier: { itemUUID, artikelNummer: null, altIdentifierType: resolved.identifierType, altIdentifierValue: resolved.identifierValue },
          path: filePath,
          root: dirConfig.mountPath,
          outcome: 'success',
          reason: null
        });
        res.writeHead(200, { 'Content-Type': ct });
        return res.end(data);
      } catch (err) {
        console.error('[external-docs] Failed to serve file', { filePath, dirName, itemUUID, error: err });
        res.writeHead(404); return res.end('Not found');
      }
    }

    // assests
    if(url.pathname.startsWith('/assets/') && req.method === 'GET') {
      const p = path.join(PUBLIC_DIR, url.pathname.slice('/assets/'.length));
      try {
        if (!p.startsWith(PUBLIC_DIR)) throw new Error('bad path');
        const data = fs.readFileSync(p);
        const ext = path.extname(p).toLowerCase();
        const ct = ext === '.png'
          ? 'image/png'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : ext === '.svg'
              ? 'image/svg+xml'
              : 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': ct });
        return res.end(data);
      } catch (err) {
        console.error('Failed to serve asset', err);
        res.writeHead(404); return res.end('Not found');
      }
    }

    if (req.method === 'GET' && !url.pathname.startsWith('/api')) {
      const p = path.join(PUBLIC_DIR, 'index.html');
      try {
        return sendAppShellFile(req, res, p, 'text/html; charset=utf-8');
      } catch (err) {
        console.error('Failed to serve SPA fallback', err);
        res.writeHead(404); return res.end('Not found');
      }
    }


    // Remaining request handling delegated to actions
    const action = actions.find((a) => a.matches?.(url.pathname, req.method || 'GET'));
    // A disabled feature's API looks like it doesn't exist (404), so hidden UI can't be bypassed.
    if (action?.feature && !isFeatureEnabled(action.feature)) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    if (action) {
      try {
        // console.log('Handling action', action.key);
        // TODO(agent): Formalize ItemUUID generator typing once action contexts are consolidated.
        const generateItemId = async (artikelNummer: string | null | undefined) =>
          generateSequentialItemUUID(artikelNummer, {
            getMaxItemId: async (params) => {
              const result = await getMaxItemId(params.pattern, params.sequenceStartIndex);
              return result ? { ItemUUID: result } : null;
            },
            now: () => new Date()
          });
        const identity = resolveIdentity(req);
        // Request context for the DB layer's tenancy safety net (lib/ownership.ts).
        await runWithIdentity(identity, async () => action.handle?.(req, res, {
          upsertBox,
          runUpsertBox,
          persistItem,
          persistItemInstance,
          persistItemReference,
          persistItemWithinTransaction,
          findByMaterial,
          itemsByBox,
          boxesByLocation,
          getBox,
          getItemReference,
          countInstancesForReference,
          deleteItemReference,
          listBoxes,
          upsertAgenticRun,
          getAgenticRun,
          updateAgenticRunStatus,
          getItem,
          decrementItemStock,
          incrementItemStock,
          zeroItemStock,
          deleteItem,
          deleteBox,
          enqueueShopwareSyncJob,
          bulkMoveItems,
          bulkRemoveItemStock,
          bulkUpdateItemRefShopFields,
          listItems,
          getAdjacentItemIds,
          htmlForBox,
          htmlForItem,
          htmlForShelf,
          printFile,
          testPrinterConnection,
          EVENT_LABELS,
          eventLabel,
          logEvent,
          listEventsForBox,
          listEventsForItem,
          listActivities,
          listRecentEvents,
          countBoxes,
          countEvents,
          countItems,
          countItemsNoBox,
          countAgenticRunsByStatus,
          countEnrichedItemReferences,
          listItemsForCo2,
          sumInventoryWeightKg,
          sumInventoryPriceValue,
          getSystemSetting,
          setSystemSetting,
          listRecentBoxes,
          getMaxShelfIndex,
          getMaxBoxId,
          getMaxItemId,
          getMaxArtikelNummer,
          listItemReferences,
          listItemReferencesWithFilters,
          listItemsForExport,
          markRefsSynced,
          listItemsWithFilters,
          updateAgenticReview,
          insertAgenticRunReviewHistoryEntry,
          listStubs,
          createStub,
          closeStub,
          INBOX_DIR,
          PUBLIC_DIR,
          PREVIEW_DIR,
          agenticServiceEnabled,
          agenticInvokeModel: boundAgenticInvokeModel,
          agenticSuggestPrice: boundAgenticSuggestPrice,
          registerCsvIngestionOptions,
          clearCsvIngestionOptions,
          getAgenticRequestLog,
          shopware: {
            config: shopwareConfig,
            issues: [...shopwareConfigIssues],
            ready: shopwareConfigReady
          },
          identity,
          generateItemUUID: generateItemId
        }));
      } catch (err) {
        console.error('Action handler failed', err);
        sendJson(res, 500, { error: 'Internal error' });
      }
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error('Unexpected server error', err);
    sendJson(res, 500, { error: 'Internal error' });
  }
}

export const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
  void handleRequest(req, res);
});

function formatListenerUrl(protocol: 'http' | 'https', hostname: string, port: number): string {
  const needsPort = !((protocol === 'http' && port === 80) || (protocol === 'https' && port === 443));
  return `${protocol}://${hostname}${needsPort ? `:${port}` : ''}`;
}

if (process.env.NODE_ENV !== 'test') {
  // Fail fast on a malformed seed file before serving (also warms the fallback cache);
  // DB seeding happens after initDb since it needs the taxonomy tables.
  try {
    loadTaxonomy();
  } catch (err) {
    console.error('[server] Failed to load category taxonomy seed — aborting startup.', err);
    process.exit(1);
  }

  initDb()
    .then(async () => {
      console.info('[server] Database schema initialized.');
      await seedNightlyErpSyncSetting();
      // Seed the taxonomy tables on first boot, then make the DB the authoritative source.
      const taxonomy = await initTaxonomy(console);
      console.info(`[server] Taxonomy ready (${taxonomy.length} categories).`);
      // Seed the local tenants registry from the config group map (Phase 2b). Idempotent upsert; the
      // registry is a display/FK target — it does not enforce isolation (that is Phase 3). No config
      // tenants means a single-tenant deployment, so this is a no-op there.
      try {
        // Seed orgs from the config map (insert-if-missing; admin edits in the DB win), then the
        // old hardcoded sites once, assigned to the default org if there is one.
        const configMap = loadConfigTenantGroupMap();
        for (const t of configMap.tenants) {
          await seedTenant({ id: t.id, label: t.label ?? null, authentikGroup: t.group, authentikSuperGroup: t.superGroup ?? null });
        }
        const seededIds = new Set(configMap.tenants.map((t) => t.id));
        if (configMap.defaultTenant && !seededIds.has(configMap.defaultTenant)) {
          await seedTenant({ id: configMap.defaultTenant, label: null, authentikGroup: null, authentikSuperGroup: null });
        }
        if ((await countTenantSites()) === 0) {
          for (const [i, loc] of shelfLocations.entries()) {
            await insertTenantSite({ id: loc.id, tenantId: configMap.defaultTenant, label: loc.label, floors: [...loc.floors], sortOrder: i });
          }
          console.info(`[server] Seeded ${shelfLocations.length} sites from models/shelf-locations.ts.`);
        }
        await reloadTenantsFromDb();
        console.info(`[server] Org directory loaded (${getTenantRows().length} orgs, ${getSites().length} sites).`);
      } catch (err) {
        console.warn('[server] Org directory seeding/loading failed (non-fatal; config map stays in use).', err);
      }
      // Sync printer queues from DB to CUPS on startup, then keep in sync periodically
      syncPrinterQueuesToCups().catch((err) => {
        console.warn('[server] Initial printer queue sync failed (CUPS may not be ready yet)', err);
      });
      startPrinterQueueSyncInterval();
    })
    .catch((err) => {
      console.error('[server] Failed to initialize database schema — aborting startup.', err);
      process.exit(1);
    });

  try {
    server.listen(HTTP_PORT, () => {
      console.log(`[server] HTTP server listening at ${formatListenerUrl('http', PUBLIC_HOSTNAME, HTTP_PORT)}`);
    });
  } catch (err) {
    console.error('[server] Failed to start HTTP server', err);
  }

  if (TLS_ENABLED) {
    let key: Buffer | undefined;
    let cert: Buffer | undefined;

    try {
      key = fs.readFileSync(TLS_KEY_PATH);
    } catch (err) {
      console.error(`[server] Unable to read TLS key at ${TLS_KEY_PATH}`, err);
    }

    try {
      cert = fs.readFileSync(TLS_CERT_PATH);
    } catch (err) {
      console.error(`[server] Unable to read TLS certificate at ${TLS_CERT_PATH}`, err);
    }

    if (key && cert) {
      try {
        const httpsServer = https.createServer({ key, cert }, (req, res) => {
          void handleRequest(req, res);
        });

        httpsServer.listen(HTTPS_PORT, () => {
          console.log(`[server] HTTPS server listening at ${formatListenerUrl('https', PUBLIC_HOSTNAME, HTTPS_PORT)}`);
        });
      } catch (err) {
        console.error('[server] Failed to start HTTPS server', err);
      }
    } else {
      console.error('[server] TLS configuration detected but certificate or key could not be read; HTTPS server disabled.');
    }
  } else if (TLS_CERT_PATH || TLS_KEY_PATH) {
    console.warn(
      '[server] Partial TLS configuration detected (both TLS_CERT_PATH and TLS_KEY_PATH are required); HTTPS listener disabled.'
    );
  } else {
    console.info('[server] TLS configuration not provided; HTTPS listener disabled.');
  }
}
