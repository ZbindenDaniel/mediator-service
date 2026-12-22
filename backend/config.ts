import fs from 'fs';
import path from 'path';
import { DEFAULT_INVENTORY_CYCLE_DAYS } from '../models/inventory';
import { HEADER_LOGO_NAMES, isHeaderLogoName } from '../models/header-logo';
import type { HeaderLogoName } from '../models/header-logo';

const ENV_FILE_PATH = path.resolve(process.cwd(), '.env');

let envLoaded = false;
// Tests must not depend on the developer's .env (e.g. a local ADMIN_SECRET turned admin tests into 401s).
const RUNNING_UNDER_JEST = typeof process.env.JEST_WORKER_ID === 'string';

if (!RUNNING_UNDER_JEST) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const dotenv: typeof import('dotenv') = require('dotenv');
    const result = dotenv.config();
    if (result.error) {
      console.warn('[config] .env file could not be loaded via dotenv:', result.error.message);
    } else if (result.parsed) {
      envLoaded = true;
      console.info('[config] Environment variables loaded from .env via dotenv');
    }
  } catch (error) {
    const moduleNotFound = (error as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND';
    if (!moduleNotFound) {
      console.error('[config] Failed to initialize environment configuration via dotenv', error);
    }
    if (!envLoaded) {
      try {
        if (fs.existsSync(ENV_FILE_PATH)) {
          const fileContents = fs.readFileSync(ENV_FILE_PATH, 'utf8');
          for (const rawLine of fileContents.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) {
              continue;
            }
            const equalsIndex = line.indexOf('=');
            if (equalsIndex === -1) {
              continue;
            }
            const key = line.slice(0, equalsIndex).trim();
            if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) {
              continue;
            }
            const value = line.slice(equalsIndex + 1).trim().replace(/^['"]|['"]$/g, '');
            process.env[key] = value;
          }
          envLoaded = true;
          console.info('[config] Environment variables loaded from .env via fallback parser');
        }
      } catch (fsError) {
        console.error('[config] Fallback .env parsing failed', fsError);
      }
    }
  }
}

if (!envLoaded) {
  console.info('[config] Proceeding without .env overrides; defaults and existing environment will be used.');
}

// TODO(agentic-config): Replace ad-hoc parsing with a shared zod schema that also validates agentic settings.
// TODO(agent): Capture ERP sync configuration in a typed schema once integration stabilizes.

export const HTTP_PORT = parseInt(process.env.HTTP_PORT || '8080', 10);
// Days after which a non-empty box is listed as "Inventur fällig"; 0 = always due.
const rawInventoryCycleDays = parseInt(process.env.INVENTORY_CYCLE_DAYS ?? '', 10);
export const INVENTORY_CYCLE_DAYS = Number.isFinite(rawInventoryCycleDays) && rawInventoryCycleDays >= 0
  ? rawInventoryCycleDays
  : DEFAULT_INVENTORY_CYCLE_DAYS;
// TODO(database-migration): Remove DB_PATH fallback once all services rely on DATABASE_URL.
const DEFAULT_DB_PATH = path.join(__dirname, 'data/mediator.sqlite');
const rawDatabaseUrl = (process.env.DATABASE_URL || '').trim();
const rawDbPathEnv = (process.env.DB_PATH || '').trim();
export const DATABASE_URL = rawDatabaseUrl;
export const DB_PATH = rawDbPathEnv || DEFAULT_DB_PATH;

if (rawDatabaseUrl && rawDbPathEnv) {
  console.info('[config] DATABASE_URL provided; ignoring legacy DB_PATH override.');
} else if (!rawDatabaseUrl) {
  if (rawDbPathEnv) {
    console.warn(
      '[config] DATABASE_URL is not set; falling back to legacy DB_PATH. Verify the schema before proceeding.',
    );
  } else {
    console.warn(
      `[config] Neither DATABASE_URL nor DB_PATH environment variables are configured; defaulting to ${DB_PATH}. ` +
        'Ensure the legacy SQLite database contains the expected tables before continuing.',
    );
  }
}

export const INBOX_DIR = process.env.INBOX_DIR || path.join(__dirname, 'data/inbox');
export const ARCHIVE_DIR = process.env.ARCHIVE_DIR || path.join(__dirname, 'data/archive');
// TODO(media-root-contract): Keep MEDIA_ROOT_DIR-derived subfolder contract (`shopbilder`, `shopbilder-import`) synchronized with compose/docs examples.
const MEDIA_STORAGE_MODE_VALUES = new Set(['local', 'webdav']);
const rawMediaStorageMode = (process.env.MEDIA_STORAGE_MODE || '').trim().toLowerCase();
let resolvedMediaStorageMode: 'local' | 'webdav' = 'local';

if (rawMediaStorageMode) {
  if (MEDIA_STORAGE_MODE_VALUES.has(rawMediaStorageMode)) {
    resolvedMediaStorageMode = rawMediaStorageMode as 'local' | 'webdav';
  } else {
    console.warn(
      `[config] Unrecognized MEDIA_STORAGE_MODE value "${rawMediaStorageMode}" supplied; defaulting to local.`
    );
  }
}

export const MEDIA_STORAGE_MODE = resolvedMediaStorageMode;
const legacyMediaDir = (process.env.MEDIA_DIR || '').trim();
const legacyMediaDirOverride = (process.env.MEDIA_DIR_OVERRIDE || '').trim();
const rawMediaRootDir = (process.env.MEDIA_ROOT_DIR || '').trim();
const WEB_DAV_URL_PATTERN = /^[a-z]+:\/\//i;
let resolvedMediaRootDir = rawMediaRootDir;


const CONFIG_STRICT = parseBooleanFlag(process.env.CONFIG_STRICT, 'CONFIG_STRICT') ?? false;

if (legacyMediaDir || legacyMediaDirOverride) {
  const legacyMediaMessage =
    '[config] MEDIA_DIR and MEDIA_DIR_OVERRIDE are ignored and unsupported after 2026-01-15. ' +
    'Use MEDIA_STORAGE_MODE=local (fixed dist/media) or MEDIA_STORAGE_MODE=webdav with MEDIA_ROOT_DIR.';
  if (CONFIG_STRICT) {
    throw new Error(`${legacyMediaMessage} Set CONFIG_STRICT=false to continue without startup failure.`);
  }
  console.error(legacyMediaMessage);
}

// TODO(webdav-feedback): Confirm log wording and examples with operations once WebDAV mounts are deployed.

if (MEDIA_STORAGE_MODE === 'webdav') {
  if (!resolvedMediaRootDir) {
    console.warn('[config] MEDIA_STORAGE_MODE=webdav requires MEDIA_ROOT_DIR; fixed local media directory will be used.');
  } else if (WEB_DAV_URL_PATTERN.test(resolvedMediaRootDir) || !path.isAbsolute(resolvedMediaRootDir)) {
    console.error(
      `[config] MEDIA_ROOT_DIR must be a mounted filesystem path (absolute, not a URL). ` +
        `Example: "/mnt". Received "${resolvedMediaRootDir}".`
    );
    resolvedMediaRootDir = '';
  }
}

const WEB_DAV_SUBDIR = 'shopbilder';
const ERP_MEDIA_MIRROR_SUBDIR = 'shopbilder-import';
// dist/backend/media matches the Docker volume mount path in docker-compose.yml
export const LOCAL_MEDIA_DIR = path.resolve(process.cwd(), 'dist/backend/media');
export const MEDIA_STAGING_DIR = LOCAL_MEDIA_DIR;

// Public landing page shown before login: frontend/public/landing/<name>.html, one per installation.
// A name rather than a path: the pages ship in the image, so a host with a hand-made compose file
// (et.zuerich.repair) only sets one value and text changes arrive with the next deploy.
export const DEFAULT_LANDING_PAGE = 'revamp';
export function resolveLandingPage(raw: string | undefined): string {
  const name = (raw || '').trim().toLowerCase();
  if (!name) return DEFAULT_LANDING_PAGE;
  // Only a bare slug: the value becomes part of a file path.
  if (!/^[a-z0-9-]+$/.test(name)) {
    console.warn(`[config] LANDING_PAGE "${raw}" is not a page name (a-z, 0-9, -); using "${DEFAULT_LANDING_PAGE}"`);
    return DEFAULT_LANDING_PAGE;
  }
  return name;
}
export const LANDING_PAGE = resolveLandingPage(process.env.LANDING_PAGE);

// Customer logo in the app header; unset = the revamp-IT wordmark. Separate from LANDING_PAGE: that
// names the installation type (catalogue), this names whose installation it is.
export function resolveHeaderLogo(raw: string | undefined): HeaderLogoName | null {
  const name = (raw || '').trim().toLowerCase();
  if (!name) return null;
  if (isHeaderLogoName(name)) return name;
  console.warn(`[config] HEADER_LOGO "${raw}" is unknown (known: ${HEADER_LOGO_NAMES.join(', ')}); using the default wordmark`);
  return null;
}
export const HEADER_LOGO = resolveHeaderLogo(process.env.HEADER_LOGO);

// TODO(print-queues): Confirm per-label printer queue overrides once label routing settles for all templates.
const resolvedQueue = (process.env.PRINTER_QUEUE || process.env.PRINTER_HOST || '').trim();
export const PRINTER_QUEUE = resolvedQueue;
export const PRINTER_QUEUE_BOX = (process.env.PRINTER_QUEUE_BOX || '').trim();
export const PRINTER_QUEUE_ITEM = (process.env.PRINTER_QUEUE_ITEM || '').trim();
export const PRINTER_QUEUE_ITEM_SMALL = (process.env.PRINTER_QUEUE_ITEM_SMALL || '').trim();
export const PRINTER_QUEUE_SHELF = (process.env.PRINTER_QUEUE_SHELF || '').trim();
export const PRINTER_QUEUE_MARKETING = (process.env.PRINTER_QUEUE_MARKETING || '').trim();
export const PRINTER_SERVER = (process.env.PRINTER_SERVER || '').trim();
// 'server' = backend runs lp (CUPS reachable from the backend); 'browser' = backend only renders the
// PDF and the browser sends the IPP job to PRINTER_BROWSER_URL (cloud backend, printers on the LAN).
export const PRINTER_MODE = (process.env.PRINTER_MODE || 'server').trim().toLowerCase();
// CORS-enabled proxy in front of CUPS as seen from the browser, e.g. http://192.168.1.20:8631
export const PRINTER_BROWSER_URL = (process.env.PRINTER_BROWSER_URL || '').trim();
// Basic-auth credentials of the print proxy (nginx auth_basic). Sent to every logged-in browser,
// so they only keep other LAN devices out, not app users.
export const PRINTER_BROWSER_USER = (process.env.PRINTER_BROWSER_USER || '').trim();
export const PRINTER_BROWSER_PASSWORD = process.env.PRINTER_BROWSER_PASSWORD || '';
if (!PRINTER_QUEUE_BOX) {
  console.warn('[config] PRINTER_QUEUE_BOX not set; box labels will fall back to PRINTER_QUEUE.');
}
if (!PRINTER_QUEUE_ITEM) {
  console.warn('[config] PRINTER_QUEUE_ITEM not set; item labels will fall back to PRINTER_QUEUE.');
}
if (!PRINTER_QUEUE_ITEM_SMALL) {
  console.warn('[config] PRINTER_QUEUE_ITEM_SMALL not set; small item labels will fall back to PRINTER_QUEUE.');
}
if (!PRINTER_QUEUE_SHELF) {
  console.warn('[config] PRINTER_QUEUE_SHELF not set; shelf labels will fall back to PRINTER_QUEUE.');
}
if (!PRINTER_QUEUE_MARKETING) {
  console.warn('[config] PRINTER_QUEUE_MARKETING not set; marketing sheets will fall back to PRINTER_QUEUE.');
}
export const LP_COMMAND = (process.env.LP_COMMAND || 'lp').trim() || 'lp';
export const ADMIN_SECRET = (process.env.ADMIN_SECRET || '').trim();
export const INTAKE_TOKEN = (process.env.INTAKE_TOKEN || '').trim();
// Public deployments: data routes reject requests that carry no forward-auth identity (utils/require-identity.ts).
export const AUTH_REQUIRED = parseBooleanFlag(process.env.AUTH_REQUIRED, 'AUTH_REQUIRED') ?? false;
if (AUTH_REQUIRED && !INTAKE_TOKEN) {
  console.warn('[config] AUTH_REQUIRED is on but INTAKE_TOKEN is unset; intake station requests will be rejected.');
}
export const LPSTAT_COMMAND = (process.env.LPSTAT_COMMAND || 'lpstat').trim() || 'lpstat';
// CUPS_HOST: optional explicit TCP override (e.g. cups:631). Leave unset in Docker compose —
// CUPS_SERVER env var points cups binaries at the Unix socket instead (CUPS 2.4 dropped
// Get-Devices/Get-PPDs over TCP, so the socket is required for lpinfo to work).
export const CUPS_HOST = (process.env.CUPS_HOST || '').trim();
const parsedPrintTimeout = Number.parseInt(process.env.PRINT_TIMEOUT_MS || '', 10);
export const PRINT_TIMEOUT_MS = Number.isFinite(parsedPrintTimeout) && parsedPrintTimeout > 0 ? parsedPrintTimeout : 15000;
const DEFAULT_PUBLIC_HOSTNAME = 'localhost'; //10.196';

function parsePort(raw: string | undefined, fallback: number, label: string): number {
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }

  if (raw && raw.trim()) {
    console.warn(`[config] Invalid ${label} value "${raw}" supplied; falling back to ${fallback}.`);
  }

  return fallback;
}

function parsePositiveInt(raw: string | undefined, fallback: number, label: string): number {
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }

  if (raw && raw.trim()) {
    console.warn(`[config] Invalid ${label} value "${raw}" supplied; falling back to ${fallback}.`);
  }

  return fallback;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/u, '');
}

function formatOrigin(protocol: 'http' | 'https', host: string, port: number): string {
  const normalizedHost = host.replace(/\/+$|^\/+/, '');
  const needsPort = !((protocol === 'https' && port === 443) || (protocol === 'http' && port === 80));
  return `${protocol}://${normalizedHost}${needsPort ? `:${port}` : ''}`;
}

export const TLS_CERT_PATH = (process.env.TLS_CERT_PATH || '').trim();
export const TLS_KEY_PATH = (process.env.TLS_KEY_PATH || '').trim();
export const HTTPS_PORT = parsePort(process.env.HTTPS_PORT, 8443, 'HTTPS_PORT');
export const PUBLIC_HOSTNAME =
  (process.env.PUBLIC_HOSTNAME && process.env.PUBLIC_HOSTNAME.trim()) || DEFAULT_PUBLIC_HOSTNAME;
const protocolOverride = (process.env.PUBLIC_PROTOCOL || '').trim().toLowerCase();
export const TLS_ENABLED = Boolean(TLS_CERT_PATH && TLS_KEY_PATH);
export const PUBLIC_PROTOCOL =
  protocolOverride === 'https' || protocolOverride === 'http'
    ? (protocolOverride as 'http' | 'https')
    : TLS_ENABLED
    ? 'https'
    : 'http';
export const PUBLIC_PORT = parsePort(
  process.env.PUBLIC_PORT,
  PUBLIC_PROTOCOL === 'https' ? HTTPS_PORT : HTTP_PORT,
  'PUBLIC_PORT'
);

const publicOriginOverride = stripTrailingSlash((process.env.PUBLIC_ORIGIN || '').trim());
export const PUBLIC_ORIGIN = publicOriginOverride
  ? publicOriginOverride
  : stripTrailingSlash(formatOrigin(PUBLIC_PROTOCOL, PUBLIC_HOSTNAME, PUBLIC_PORT));

function resolveBaseUrl(envValue: string | undefined, fallbackPath: string): string {
  const trimmed = stripTrailingSlash((envValue || '').trim());
  if (trimmed) {
    return trimmed;
  }
  return `${PUBLIC_ORIGIN}${fallbackPath}`;
}

export const HOSTNAME = PUBLIC_ORIGIN;
export const BASE_QR_URL = resolveBaseUrl(process.env.BASE_QR_URL, '/qr');
export const BASE_UI_URL = resolveBaseUrl(process.env.BASE_UI_URL, '/ui');


const SHOPWARE_ENABLE_VALUES = new Set(['1', 'true', 'yes', 'on']);
// Gate for the outbound write path (sync queue enqueue + the future dispatcher). Separate from
// SHOPWARE_ENABLED, which gates the read/search path — writing back is a bigger commitment than reading.
const rawShopwareSyncEnabled = (process.env.SHOPWARE_SYNC_ENABLED || '').trim().toLowerCase();
export const SHOPWARE_SYNC_ENABLED = SHOPWARE_ENABLE_VALUES.has(rawShopwareSyncEnabled);
// Reverse sync: poll shop orders and reserve / book out (Entnehmen 'sold') the ordered units. Needs the
// write path too (reservations change the published stock), so it only runs with SHOPWARE_SYNC_ENABLED.
const rawShopwareOrderSyncEnabled = (process.env.SHOPWARE_ORDER_SYNC_ENABLED || '').trim().toLowerCase();
export const SHOPWARE_ORDER_SYNC_ENABLED = SHOPWARE_ENABLE_VALUES.has(rawShopwareOrderSyncEnabled);

function parseBooleanFlag(raw: string | undefined, label: string): boolean | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }

  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }

  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }

  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false;
  }

  console.warn(`[config] Unrecognized boolean value "${raw}" for ${label}; defaulting to false.`);
  return false;
}

const importerForceZeroStockFlag =
  parseBooleanFlag(process.env.IMPORTER_FORCE_ZERO_STOCK, 'IMPORTER_FORCE_ZERO_STOCK') ?? false;
export const IMPORTER_FORCE_ZERO_STOCK = importerForceZeroStockFlag;

const erpImportIncludeMedia =
  parseBooleanFlag(process.env.ERP_IMPORT_INCLUDE_MEDIA, 'ERP_IMPORT_INCLUDE_MEDIA') ?? false;
export const ERP_IMPORT_INCLUDE_MEDIA = erpImportIncludeMedia;
// TODO(sync-erp-media-mirror-config): Move ERP media mirror path validation into shared config schema coverage.
let derivedMediaRootDir = '';
let derivedMediaErpRoot = MEDIA_STAGING_DIR;
let derivedMediaSyncTargetDir = '';

try {
  if (!resolvedMediaRootDir) {
    if (MEDIA_STORAGE_MODE === 'webdav' || ERP_IMPORT_INCLUDE_MEDIA) {
      console.warn('[config] MEDIA_ROOT_DIR is empty; webdav mode and ERP media mirroring will be disabled.');
    }
  } else if (WEB_DAV_URL_PATTERN.test(resolvedMediaRootDir)) {
    console.error(
      `[config] MEDIA_ROOT_DIR must be a filesystem path (not a URL). Received "${resolvedMediaRootDir}". ` +
        'Falling back to local staging for ERP reads and disabling sync target.'
    );
  } else {
    derivedMediaRootDir =
      path.isAbsolute(resolvedMediaRootDir)
        ? resolvedMediaRootDir
        : path.resolve(process.cwd(), resolvedMediaRootDir);

    if (!path.isAbsolute(resolvedMediaRootDir)) {
      console.warn(
        `[config] MEDIA_ROOT_DIR should be absolute; resolving relative value "${resolvedMediaRootDir}" to "${derivedMediaRootDir}".`
      );
    }

    derivedMediaSyncTargetDir = path.join(derivedMediaRootDir, ERP_MEDIA_MIRROR_SUBDIR);
    if (MEDIA_STORAGE_MODE === 'webdav') {
      derivedMediaErpRoot = path.join(derivedMediaRootDir, WEB_DAV_SUBDIR);
    }
  }
} catch (error) {
  console.error('[config] Failed to resolve media roots from MEDIA_ROOT_DIR; applying safe local fallback behavior.', {
    error,
    mediaRootDir: resolvedMediaRootDir || null,
    mode: MEDIA_STORAGE_MODE
  });
  derivedMediaRootDir = '';
  derivedMediaErpRoot = MEDIA_STAGING_DIR;
  derivedMediaSyncTargetDir = '';
}

export const MEDIA_ROOT_DIR = derivedMediaRootDir;
export const MEDIA_ERP_ROOT = derivedMediaErpRoot;
export const MEDIA_SHOPBILDER_DIR = MEDIA_ERP_ROOT;
export const MEDIA_SYNC_TARGET_DIR = derivedMediaSyncTargetDir;
const derivedErpMediaMirrorDir = MEDIA_SYNC_TARGET_DIR;

if (MEDIA_STORAGE_MODE === 'webdav' && !MEDIA_SHOPBILDER_DIR) {
  console.warn('[config] MEDIA_STORAGE_MODE=webdav but MEDIA_ROOT_DIR is invalid; WebDAV directory is disabled.');
}

export const ERP_MEDIA_MIRROR_DIR = derivedErpMediaMirrorDir;
export const ERP_MEDIA_MIRROR_ENABLED = ERP_IMPORT_INCLUDE_MEDIA && Boolean(derivedErpMediaMirrorDir);

if (ERP_IMPORT_INCLUDE_MEDIA && !ERP_MEDIA_MIRROR_ENABLED) {
  console.error('[config] ERP_IMPORT_INCLUDE_MEDIA=true but ERP_MEDIA_MIRROR_DIR is invalid; mirroring is disabled.');
}
// TODO(agent): Add startup healthcheck coverage for ERP_SYNC_ENABLED + ERP_IMPORT_URL combinations.
export const ERP_SYNC_ENABLED = parseBooleanFlag(process.env.ERP_SYNC_ENABLED, 'ERP_SYNC_ENABLED') ?? true;
// Default true: pushing unreviewed AI-generated data to the live ERP/shop is considered too dangerous,
// so only approved items are exported. Set false only for controlled backfills where approval is not required.
export const ERP_SYNC_REQUIRE_APPROVAL =
  parseBooleanFlag(process.env.ERP_SYNC_REQUIRE_APPROVAL, 'ERP_SYNC_REQUIRE_APPROVAL') ?? true;
export const ERP_NIGHTLY_SYNC_ENABLED = parseBooleanFlag(process.env.ERP_NIGHTLY_SYNC_ENABLED, 'ERP_NIGHTLY_SYNC_ENABLED') ?? false;
export const ERP_NIGHTLY_SYNC_HOUR = parseInt(process.env.ERP_NIGHTLY_SYNC_HOUR || '2', 10);
export const ERP_IMPORT_URL = stripTrailingSlash((process.env.ERP_IMPORT_URL || '').trim());
export const ERP_IMPORT_USERNAME = (process.env.ERP_IMPORT_USERNAME || '').trim();
export const ERP_IMPORT_PASSWORD = (process.env.ERP_IMPORT_PASSWORD || '').trim();
// Optional WebDAV endpoint for the ERP media mirror stage (reuses ERP_IMPORT_USERNAME/PASSWORD).
// When unset, erp-sync.sh's media mirror step skips gracefully; the CSV import still runs.
export const ERP_WEBDAV_SHOPBILDER_URL = stripTrailingSlash((process.env.ERP_WEBDAV_SHOPBILDER_URL || '').trim());
export const ERP_IMPORT_FORM_FIELD = (process.env.ERP_IMPORT_FORM_FIELD || 'file').trim() || 'file';
// TODO(agent-erp-form-overrides): Promote ERP import overrides into a dedicated schema-driven config module.
export const ERP_IMPORT_FORM_SEPARATOR = (process.env.ERP_IMPORT_FORM_SEPARATOR || 'comma').trim() || 'comma';
export const ERP_IMPORT_FORM_CHARSET = (process.env.ERP_IMPORT_FORM_CHARSET || 'UTF-8').trim() || 'UTF-8';
export const ERP_IMPORT_FORM_DEFAULT_BOOKING_GROUP =
  (process.env.ERP_IMPORT_FORM_DEFAULT_BOOKING_GROUP || '453').trim() || '453';
export const ERP_IMPORT_FORM_DEFAULT_UNIT = (process.env.ERP_IMPORT_FORM_DEFAULT_UNIT || 'Stck').trim() || 'Stck';
export const ERP_IMPORT_FORM_PART_CLASSIFICATION =
  (process.env.ERP_IMPORT_FORM_PART_CLASSIFICATION || '2').trim() || '2';
// TODO(sync-erp-browser-contract): Promote browser-parity ERP request contract options to a typed contract schema.
export const ERP_IMPORT_FORM_DATE_FORMAT = (process.env.ERP_IMPORT_FORM_DATE_FORMAT || 'dd.mm.yyyy').trim() || 'dd.mm.yyyy';
export const ERP_IMPORT_FORM_FULL_PREVIEW =
  parseBooleanFlag(process.env.ERP_IMPORT_FORM_FULL_PREVIEW, 'ERP_IMPORT_FORM_FULL_PREVIEW') ?? false;
export const ERP_IMPORT_PROFILE_ID = (process.env.ERP_IMPORT_PROFILE_ID || '').trim();
export const ERP_IMPORT_TMP_PROFILE_ID = (process.env.ERP_IMPORT_TMP_PROFILE_ID || '').trim();
const rawErpImportRequestContract = (process.env.ERP_IMPORT_REQUEST_CONTRACT || '').trim().toLowerCase();
export const ERP_IMPORT_REQUEST_CONTRACT =
  rawErpImportRequestContract === 'legacy' ? 'legacy' : 'browser-parity';
// TODO(sync-erp-browser-mappings-config): Promote browser-parity mapping config to shared schema docs once rollout settles.
export interface ErpImportBrowserParityMapping {
  from: string;
  to: string;
}

// TODO(sync-erp-browser-mappings-line-parser): Keep line-based mapping pair parser aligned with browser parity docs.
function parseErpImportBrowserParityMappings(raw: string | undefined): ErpImportBrowserParityMapping[] {
  if (typeof raw !== 'string' || !raw.trim()) {
    return [];
  }

  const normalizedRaw = raw.trim();

  const parseJsonMappings = (input: string): ErpImportBrowserParityMapping[] => {
    const parsed = JSON.parse(input) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error('expected a JSON array of {"from":"...","to":"..."} objects');
    }

    return parsed.map((entry, index) => {
      if (!entry || typeof entry !== 'object') {
        throw new Error(`entry at index ${index} must be an object with "from" and "to"`);
      }

      const fromValue = typeof (entry as { from?: unknown }).from === 'string' ? (entry as { from: string }).from.trim() : '';
      const toValue = typeof (entry as { to?: unknown }).to === 'string' ? (entry as { to: string }).to.trim() : '';
      if (!fromValue || !toValue) {
        throw new Error(`entry at index ${index} must include non-empty "from" and "to" strings`);
      }

      return { from: fromValue, to: toValue };
    });
  };

  const parseLineMappings = (input: string): ErpImportBrowserParityMapping[] => {
    const mappings: ErpImportBrowserParityMapping[] = [];
    const lines = input.split(/\r?\n/);

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]?.trim() || '';
      if (!line) {
        continue;
      }

      const separatorIndex = line.indexOf('=');
      if (separatorIndex <= 0 || separatorIndex === line.length - 1) {
        throw new Error(
          `line ${index + 1} must use "from=to" format with non-empty values`
        );
      }

      const fromValue = line.slice(0, separatorIndex).trim();
      const toValue = line.slice(separatorIndex + 1).trim();
      if (!fromValue || !toValue) {
        throw new Error(
          `line ${index + 1} must include non-empty "from" and "to" values`
        );
      }

      mappings.push({ from: fromValue, to: toValue });
    }

    return mappings;
  };

  try {
    const parsedMappings = normalizedRaw.startsWith('[')
      ? parseJsonMappings(normalizedRaw)
      : parseLineMappings(normalizedRaw);
    return parsedMappings;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Invalid ERP_IMPORT_BROWSER_PARITY_MAPPINGS value: ${message}. Example: ` +
        '[{"from":"vm_product_length","to":"cvar_vm_product_length"}] or "vm_product_length=cvar_vm_product_length"'
    );
  }
}

export const ERP_IMPORT_BROWSER_PARITY_MAPPINGS = parseErpImportBrowserParityMappings(
  process.env.ERP_IMPORT_BROWSER_PARITY_MAPPINGS
);
export const ERP_IMPORT_AUTH_FIELD_PREFIX = (process.env.ERP_IMPORT_AUTH_FIELD_PREFIX || '{AUTH}').trim();
export const ERP_IMPORT_TIMEOUT_MS = parsePositiveInt(
  process.env.ERP_IMPORT_TIMEOUT_MS,
  30000,
  'ERP_IMPORT_TIMEOUT_MS'
);
export const ERP_IMPORT_POLL_INTERVAL_MS = parsePositiveInt(
  process.env.ERP_IMPORT_POLL_INTERVAL_MS,
  1500,
  'ERP_IMPORT_POLL_INTERVAL_MS'
);
export const ERP_IMPORT_POLL_TIMEOUT_MS = parsePositiveInt(
  process.env.ERP_IMPORT_POLL_TIMEOUT_MS,
  20000,
  'ERP_IMPORT_POLL_TIMEOUT_MS'
);
// TODO(sync-erp-polling-flag): Remove this experiment gate after continuation URL polling proves more reliable than baseline two-phase execution.
// TODO(sync-erp-polling-default): Confirm production telemetry remains stable with polling enabled by default.
export const ERP_IMPORT_POLLING_ENABLED =
  parseBooleanFlag(process.env.ERP_IMPORT_POLLING_ENABLED, 'ERP_IMPORT_POLLING_ENABLED') ?? true;
export const ERP_IMPORT_CLIENT_ID = (process.env.ERP_IMPORT_CLIENT_ID || '').trim();

if (!ERP_SYNC_ENABLED) {
  console.info('[config] ERP sync disabled via ERP_SYNC_ENABLED flag.');
}

if (!ERP_SYNC_REQUIRE_APPROVAL) {
  console.warn('[config] ERP_SYNC_REQUIRE_APPROVAL=false; unapproved items may be exported to the ERP.');
}

// Credentials for the ERP sync script are no longer hardcoded — an unconfigured sync now fails fast.
if (ERP_SYNC_ENABLED && !(ERP_IMPORT_USERNAME && ERP_IMPORT_PASSWORD && ERP_IMPORT_URL)) {
  const missing = [
    !ERP_IMPORT_USERNAME && 'ERP_IMPORT_USERNAME',
    !ERP_IMPORT_PASSWORD && 'ERP_IMPORT_PASSWORD',
    !ERP_IMPORT_URL && 'ERP_IMPORT_URL'
  ].filter(Boolean);
  console.warn(
    `[config] ERP sync credentials incomplete (missing ${missing.join(', ')}); /api/sync/erp will fail until configured.`
  );
}

console.info('[config] Media root runtime configuration.', {
  mediaRootDir: MEDIA_ROOT_DIR || null,
  mediaErpRoot: MEDIA_ERP_ROOT || null,
  mediaStagingDir: MEDIA_STAGING_DIR,
  mediaSyncTargetDir: MEDIA_SYNC_TARGET_DIR || null,
  writableRoot: MEDIA_STAGING_DIR,
  erpMediaMirrorDir: ERP_MEDIA_MIRROR_DIR || null,
  erpMediaMirrorEnabled: ERP_MEDIA_MIRROR_ENABLED
});

export interface ShopwareCredentialsConfig {
  clientId?: string;
  clientSecret?: string;
  accessToken?: string;
}

export interface ShopwareConfig {
  enabled: boolean;
  baseUrl: string | null;
  // The sales-channel API access key sent as the `sw-access-key` header on store-api calls
  // (NOT the sales-channel UUID). Canonical env: SHOPWARE_SALES_CHANNEL_ACCESS_KEY.
  salesChannelAccessKey: string | null;
  requestTimeoutMs: number;
  credentials: ShopwareCredentialsConfig;
  // Optional Admin-API write defaults for create-if-missing (else resolved from Shopware at runtime).
  defaultTaxId?: string | null;
  defaultCurrencyId?: string | null;
}

export const SHOPWARE_DEFAULT_REQUEST_TIMEOUT_MS = 10000;

// Read the first non-empty value across a canonical name and any legacy aliases.
function resolveShopwareEnv(...names: string[]): string {
  for (const name of names) {
    const value = (process.env[name] || '').trim();
    if (value) return value;
  }
  return '';
}

const shopwareEnabled = parseBooleanFlag(process.env.SHOPWARE_ENABLED, 'SHOPWARE_ENABLED') ?? false;
const resolvedShopwareBaseUrl = stripTrailingSlash((process.env.SHOPWARE_BASE_URL || '').trim());
const shopwareBaseUrl = resolvedShopwareBaseUrl ? resolvedShopwareBaseUrl : null;
// Canonical SHOPWARE_SALES_CHANNEL_ACCESS_KEY; legacy SHOPWARE_SALES_CHANNEL_ID / SHOPWARE_SALES_CHANNEL
// accepted as deprecated aliases.
const resolvedShopwareSalesChannelAccessKey = resolveShopwareEnv(
  'SHOPWARE_SALES_CHANNEL_ACCESS_KEY',
  'SHOPWARE_SALES_CHANNEL_ID',
  'SHOPWARE_SALES_CHANNEL'
);
const shopwareSalesChannelAccessKey = resolvedShopwareSalesChannelAccessKey || null;

const shopwareCredentials: ShopwareCredentialsConfig = {};
const resolvedShopwareClientId = (process.env.SHOPWARE_CLIENT_ID || '').trim();
const resolvedShopwareClientSecret = (process.env.SHOPWARE_CLIENT_SECRET || '').trim();
// Canonical SHOPWARE_ACCESS_TOKEN; legacy SHOPWARE_API_TOKEN accepted as a deprecated alias.
const resolvedShopwareAccessToken = resolveShopwareEnv('SHOPWARE_ACCESS_TOKEN', 'SHOPWARE_API_TOKEN');

if (resolvedShopwareClientId) {
  shopwareCredentials.clientId = resolvedShopwareClientId;
}

if (resolvedShopwareClientSecret) {
  shopwareCredentials.clientSecret = resolvedShopwareClientSecret;
}

if (resolvedShopwareAccessToken) {
  shopwareCredentials.accessToken = resolvedShopwareAccessToken;
}

const shopwareRequestTimeoutMs = parsePositiveInt(
  process.env.SHOPWARE_REQUEST_TIMEOUT_MS,
  SHOPWARE_DEFAULT_REQUEST_TIMEOUT_MS,
  'SHOPWARE_REQUEST_TIMEOUT_MS'
);

const computedShopwareConfig: ShopwareConfig = {
  enabled: shopwareEnabled,
  baseUrl: shopwareBaseUrl,
  salesChannelAccessKey: shopwareSalesChannelAccessKey,
  requestTimeoutMs: shopwareRequestTimeoutMs,
  credentials: shopwareCredentials,
  defaultTaxId: resolveShopwareEnv('SHOPWARE_DEFAULT_TAX_ID') || null,
  defaultCurrencyId: resolveShopwareEnv('SHOPWARE_DEFAULT_CURRENCY_ID') || null
};

export const SHOPWARE_CONFIG: ShopwareConfig = Object.freeze(computedShopwareConfig);

function gatherShopwareConfigIssues(config: ShopwareConfig): string[] {
  const issues: string[] = [];
  const hasBaseUrl = Boolean(config.baseUrl);
  const hasSalesChannelAccessKey = Boolean(config.salesChannelAccessKey);
  const hasClientId = Boolean(config.credentials.clientId);
  const hasClientSecret = Boolean(config.credentials.clientSecret);
  const hasAccessToken = Boolean(config.credentials.accessToken);
  const hasClientCredentials = hasClientId && hasClientSecret;

  if (config.enabled) {
    if (!hasBaseUrl) {
      issues.push('SHOPWARE_BASE_URL is required when SHOPWARE_ENABLED=true.');
    } else if (config.baseUrl && !/^https?:\/\//iu.test(config.baseUrl)) {
      issues.push('SHOPWARE_BASE_URL must start with http:// or https://.');
    }

    if (!hasSalesChannelAccessKey) {
      issues.push('SHOPWARE_SALES_CHANNEL_ACCESS_KEY is required when SHOPWARE_ENABLED=true.');
    }

    if (hasClientId !== hasClientSecret) {
      issues.push('SHOPWARE_CLIENT_ID and SHOPWARE_CLIENT_SECRET must both be provided to use client credentials.');
    }

    if (!hasClientCredentials && !hasAccessToken) {
      issues.push('Provide either SHOPWARE_ACCESS_TOKEN or both SHOPWARE_CLIENT_ID and SHOPWARE_CLIENT_SECRET.');
    }
  } else {
    const providedValues =
      hasBaseUrl || hasSalesChannelAccessKey || hasClientId || hasClientSecret || hasAccessToken;
    if (providedValues) {
      issues.push('Shopware variables are configured but SHOPWARE_ENABLED is not true; integration remains disabled.');
    }
  }

  return issues;
}

export function getShopwareConfig(): ShopwareConfig {
  return SHOPWARE_CONFIG;
}

export function getShopwareConfigIssues(config: ShopwareConfig = SHOPWARE_CONFIG): string[] {
  return gatherShopwareConfigIssues(config);
}

export function isShopwareConfigReady(config: ShopwareConfig = SHOPWARE_CONFIG): boolean {
  return config.enabled && gatherShopwareConfigIssues(config).length === 0;
}

export function logShopwareConfigIssues(
  logger: Pick<Console, 'info' | 'warn'> = console,
  config: ShopwareConfig = SHOPWARE_CONFIG
): string[] {
  const issues = gatherShopwareConfigIssues(config);

  if (config.enabled) {
    if (issues.length === 0) {
      logger.info('[config][shopware] Shopware integration enabled.');
    } else {
      logger.warn('[config][shopware] Shopware integration enabled but incomplete:');
      for (const issue of issues) {
        logger.warn(`  - ${issue}`);
      }
    }
  } else if (issues.length === 0) {
    logger.info('[config][shopware] Shopware integration disabled.');
  } else {
    logger.info('[config][shopware] SHOPWARE_ENABLED is false; ignoring Shopware configuration values:');
    for (const issue of issues) {
      logger.info(`  - ${issue}`);
    }
  }

  return issues;
}

export interface AltDocDirectoryConfig {
  /** Unique name used in URLs and log messages (alphanumeric, hyphens, underscores only) */
  name: string;
  /** Absolute filesystem path to the mounted WebDAV root for this directory */
  mountPath: string;
  /**
   * Primary item field providing the subdirectory key (also the preferred/default type).
   * Use 'ean' for product-level docs (shared across all instances of a product).
   * Use 'serialNumber' or 'macAddress' for per-unit docs.
   * Use 'artikelNummer' for internal catalog docs shared across all units of a product.
   */
  identifierType: 'ean' | 'serialNumber' | 'macAddress' | 'artikelNummer';
  /**
   * Optional ordered list of ALL identifier types this directory accepts (a fallback chain).
   * When present, files are resolved/listed/served under every type that yields a value on the
   * item (e.g. serialNumber + macAddress for intake devices that may lack a readable serial), and
   * the first resolving type is the preferred write target. Defaults to `[identifierType]`.
   * `identifierType` is always included and takes precedence.
   */
  identifierTypes?: ('ean' | 'serialNumber' | 'macAddress' | 'artikelNummer')[];
  /**
   * Optional transformation applied to the identifier value before use as a path segment.
   * Note: `macAddress` values are always canonicalized (separators stripped, upper-cased)
   * regardless of this field, so serial-form and MAC-form keys have one stable folder name.
   */
  normalize?: 'uppercase' | 'lowercase' | 'strip-colons' | null;
  /** Human-readable document category label (e.g. "Löschprotokoll", "Prüfprotokoll") */
  docType?: string | null;
  /** When true, the UI allows uploading new files into this directory (default: false). */
  writable?: boolean;
  /** When true, the UI allows deleting files from this directory (default: false). */
  deletable?: boolean;
}

const ALT_DOC_DIR_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;
const ALT_DOC_IDENTIFIER_TYPES = new Set<string>(['ean', 'serialNumber', 'macAddress', 'artikelNummer']);
const ALT_DOC_NORMALIZE_VALUES = new Set<string>(['uppercase', 'lowercase', 'strip-colons']);

function parseAltDocDirsConfig(raw: string, source: string): AltDocDirectoryConfig[] {
  if (!raw.trim()) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch {
    console.warn(`[config] ${source} is not valid JSON — ignored. Expected a JSON array of directory configs.`);
    return [];
  }

  if (!Array.isArray(parsed)) {
    console.warn(`[config] ${source} must be a JSON array — ignored.`);
    return [];
  }

  const results: AltDocDirectoryConfig[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const entry = parsed[i] as Record<string, unknown>;
    if (!entry || typeof entry !== 'object') {
      console.warn(`[config] ${source} entry at index ${i} is not an object — skipped.`);
      continue;
    }
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name || !ALT_DOC_DIR_NAME_PATTERN.test(name)) {
      console.warn(`[config] ${source} entry at index ${i} has invalid or missing "name" (alphanumeric, hyphens, underscores only) — skipped.`);
      continue;
    }
    const mountPath = typeof entry.mountPath === 'string' ? entry.mountPath.trim() : '';
    if (!mountPath || !path.isAbsolute(mountPath) || /^[a-z]+:\/\//i.test(mountPath)) {
      console.warn(`[config] ${source} entry "${name}" has invalid "mountPath" (must be an absolute filesystem path, not a URL) — skipped.`);
      continue;
    }
    const identifierType = typeof entry.identifierType === 'string' ? entry.identifierType.trim() : '';
    if (!ALT_DOC_IDENTIFIER_TYPES.has(identifierType)) {
      console.warn(`[config] ${source} entry "${name}" has invalid "identifierType" "${identifierType}" (must be one of: ean, serialNumber, macAddress, artikelNummer) — skipped.`);
      continue;
    }
    // Optional fallback chain: an ordered list of accepted types. Primary type is always
    // included and preferred (first), so a mis-authored list can never drop the primary.
    let identifierTypes: AltDocDirectoryConfig['identifierTypes'];
    if (entry.identifierTypes !== undefined) {
      if (!Array.isArray(entry.identifierTypes)) {
        console.warn(`[config] ${source} entry "${name}" has non-array "identifierTypes" — ignored.`);
      } else {
        const accepted: AltDocDirectoryConfig['identifierType'][] = [identifierType as AltDocDirectoryConfig['identifierType']];
        for (const t of entry.identifierTypes) {
          const s = typeof t === 'string' ? t.trim() : '';
          if (!ALT_DOC_IDENTIFIER_TYPES.has(s)) {
            console.warn(`[config] ${source} entry "${name}" has invalid type "${s}" in "identifierTypes" — skipped.`);
            continue;
          }
          if (!accepted.includes(s as AltDocDirectoryConfig['identifierType'])) {
            accepted.push(s as AltDocDirectoryConfig['identifierType']);
          }
        }
        if (accepted.length > 1) identifierTypes = accepted;
      }
    }
    const normalizeRaw = typeof entry.normalize === 'string' ? entry.normalize.trim() : null;
    const normalize = normalizeRaw && ALT_DOC_NORMALIZE_VALUES.has(normalizeRaw)
      ? (normalizeRaw as AltDocDirectoryConfig['normalize'])
      : null;
    if (normalizeRaw && !normalize) {
      console.warn(`[config] ${source} entry "${name}" has unrecognized "normalize" value "${normalizeRaw}" — treating as null.`);
    }
    const docType = typeof entry.docType === 'string' ? entry.docType.trim() || null : null;
    const writable = entry.writable === true;
    const deletable = entry.deletable === true;
    results.push({ name, mountPath, identifierType: identifierType as AltDocDirectoryConfig['identifierType'], identifierTypes, normalize, docType, writable, deletable });
  }

  return results;
}

function loadAltDocDirs(): AltDocDirectoryConfig[] {
  const filePath = (process.env.ALT_DOC_DIRS_FILE || '').trim();
  if (!filePath) return [];
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    console.warn(`[config] ALT_DOC_DIRS_FILE "${filePath}" could not be read — no alternative document directories loaded.`, error);
    return [];
  }
  return parseAltDocDirsConfig(raw, filePath);
}

export const ALT_DOC_DIRS: readonly AltDocDirectoryConfig[] = Object.freeze(loadAltDocDirs());

if (ALT_DOC_DIRS.length > 0) {
  console.info('[config] Alternative document directory configuration loaded.', {
    count: ALT_DOC_DIRS.length,
    dirs: ALT_DOC_DIRS.map((d) => ({ name: d.name, identifierType: d.identifierType, mountPath: d.mountPath }))
  });
}
