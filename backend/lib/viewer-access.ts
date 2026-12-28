import type { RequestIdentity } from './identity';
import { queryOne } from '../db-client';

// What the read-only customer login (role `viewer`) may reach: item list + item detail of items in
// stock. An allowlist, so a new endpoint is closed to customers until someone adds it here.
const VIEWER_ACTION_KEYS = new Set([
  'whoami', 'app-config', 'taxonomy', 'list-items', 'customer-item'
]);

// The path segment naming the item on the item detail route.
const ITEM_PATH_RE = /^\/api\/customer\/items\/([^/]+)/;

export function isViewer(identity: RequestIdentity | null | undefined): boolean {
  return identity?.role === 'viewer';
}

export function viewerItemId(pathname: string): string | null {
  const match = ITEM_PATH_RE.exec(pathname);
  if (!match) return null;
  try { return decodeURIComponent(match[1]); } catch { return ''; }
}

async function isInStock(itemId: string): Promise<boolean> {
  // The detail endpoint also accepts an Artikelnummer (accessory links use it).
  const row = await queryOne(
    `SELECT 1 AS ok FROM items WHERE ("ItemUUID" = $1 OR "Artikel_Nummer" = $1) AND COALESCE("Auf_Lager", 0) > 0 LIMIT 1`,
    [itemId]
  );
  return Boolean(row);
}

/** Status to refuse a viewer's request with, or null to let it through. */
export async function refuseViewerRequest(
  method: string,
  pathname: string,
  actionKey: string | null,
  inStock: (itemId: string) => Promise<boolean> = isInStock
): Promise<403 | 404 | null> {
  if (method !== 'GET' && method !== 'HEAD') return 403;
  // External documents are test and wipe reports: they name serial numbers and staff.
  if (pathname.startsWith('/prints/') || pathname.startsWith('/external-docs/')) return 403;
  if (pathname.startsWith('/api/') && !(actionKey && VIEWER_ACTION_KEYS.has(actionKey))) return 403;
  const itemId = viewerItemId(pathname);
  // 404, not 403: an item that is gone should not reveal that it existed.
  if (itemId !== null && !(await inStock(itemId))) return 404;
  return null;
}
