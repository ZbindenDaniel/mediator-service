import { refuseViewerRequest, viewerItemId } from '../lib/viewer-access';
import { canCreate, canEditReference, canSeePrivate, canWrite, isUnrestricted } from '../lib/ownership';
import type { RequestIdentity } from '../lib/identity';

const inStock = async (id: string) => id === 'I-1';
const check = (method: string, path: string, key: string | null) => refuseViewerRequest(method, path, key, inStock);

describe('refuseViewerRequest', () => {
  it('lets customers read the list and an item in stock', async () => {
    expect(await check('GET', '/api/items', 'list-items')).toBeNull();
    expect(await check('GET', '/api/customer/items/I-1', 'customer-item')).toBeNull();
    expect(await check('GET', '/media/a/b.jpg', null)).toBeNull();
    expect(await check('GET', '/items/I-1', null)).toBeNull(); // the page itself (app shell)
    expect(await check('GET', '/bundle.js', null)).toBeNull();
  });

  it('keeps the staff detail and test reports closed: they name serial numbers, storage and staff', async () => {
    expect(await check('GET', '/api/items/I-1', 'save-item')).toBe(403);
    expect(await check('GET', '/api/items/I-1/parts-tree', 'parts-tree')).toBe(403);
    expect(await check('GET', '/api/item/I-1/attachments', 'item-attachments')).toBe(403);
    expect(await check('GET', '/external-docs/wipe/I-1/report.pdf', null)).toBe(403);
  });

  it('answers 404 for items that are not in stock', async () => {
    expect(await check('GET', '/api/customer/items/I-2', 'customer-item')).toBe(404);
  });

  it('refuses every write, also on otherwise readable routes', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(await check(method, '/api/items/I-1', 'save-item')).toBe(403);
      expect(await check(method, '/api/import', 'csv-import')).toBe(403);
    }
  });

  it('is closed by default for other data routes', async () => {
    expect(await check('GET', '/api/boxes', 'list-boxes')).toBe(403);
    expect(await check('GET', '/api/export/items', 'export-items')).toBe(403);
    expect(await check('GET', '/api/user-docs', null)).toBe(403);
    expect(await check('GET', '/prints/a.pdf', null)).toBe(403);
  });

  it('treats a malformed item id as unknown', async () => {
    expect(viewerItemId('/api/customer/items/%E0%A4%A')).toBe('');
    expect(await check('GET', '/api/customer/items/%E0%A4%A', 'customer-item')).toBe(404);
  });
});

describe('ownership rules for a viewer', () => {
  const viewer: RequestIdentity = { authenticated: true, username: 'customer', groups: ['mediator-viewer'], tenant: null, role: 'viewer' };
  it('owns nothing and sees no private details', () => {
    expect(isUnrestricted(viewer)).toBe(false);
    for (const owner of [null, 'zhr']) {
      expect(canWrite(viewer, owner)).toBe(false);
      expect(canSeePrivate(viewer, owner)).toBe(false);
      expect(canEditReference(viewer, owner)).toBe(false);
    }
    expect(canCreate(viewer)).toBe(false);
  });
});
