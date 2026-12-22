// TODO(agent): add action tests.
import type { IncomingMessage, ServerResponse } from 'http';
import { defineHttpAction } from './index';
import { INVENTORY_CYCLE_DAYS } from '../config';
import { isFeatureEnabled } from '../lib/features';
import { isInventoryPending } from '../../models/inventory';

// TODO(agent): Consider pagination or response limiting for filtered list box queries.
// TODO(agent): Remove `category` query param mentions from external docs after API cleanup.

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}


const action = defineHttpAction({
  key: 'list-boxes',
  label: 'List boxes',
  appliesTo: () => false,
  matches: (path, method) => path === '/api/boxes' && method === 'GET',
  async handle(req: IncomingMessage, res: ServerResponse, ctx: any) {
    try {
      const url = new URL(req.url ?? '/api/boxes', 'http://localhost');
      const rawType = url.searchParams.get('type') ?? '';
      const normalizedType = rawType.trim().toUpperCase();

      if (normalizedType && !/^[A-Z0-9]$/.test(normalizedType)) {
        console.warn('Invalid box type filter for list-boxes', { rawType });
        return sendJson(res, 400, { error: 'invalid box type filter' });
      }

      const queryHelper = ctx.listBoxes;
      if (!queryHelper || typeof queryHelper.all !== 'function') {
        console.error('list-boxes helper is missing or invalid');
        return sendJson(res, 500, { error: 'list boxes unavailable' });
      }

      if (normalizedType && typeof queryHelper.byType !== 'function') {
        console.error('list-boxes type filter requested but unsupported');
        return sendJson(res, 500, { error: 'filtered list boxes unavailable' });
      }

      const rows = normalizedType ? await queryHelper.byType(normalizedType) : await queryHelper.all();
      const now = new Date();
      // ctx override keeps the cycle testable without touching process env
      const cycleDays = typeof ctx.inventoryCycleDays === 'number' ? ctx.inventoryCycleDays : INVENTORY_CYCLE_DAYS;
      let boxes = (Array.isArray(rows) ? rows : []).map((box: any) => ({
        ...box,
        InventoryPending: isFeatureEnabled('inventory') && isInventoryPending(box, cycleDays, now),
      }));
      const pendingOnly = (url.searchParams.get('inventoryPending') ?? '').toLowerCase() === 'true';
      if (pendingOnly) {
        boxes = boxes.filter((box: any) => box.InventoryPending);
      }

      console.log('list-boxes', {
        count: boxes.length,
        filtered: Boolean(normalizedType),
        type: normalizedType || undefined,
        pendingOnly,
      });
      sendJson(res, 200, { boxes, inventoryCycleDays: cycleDays });
    } catch (err) {
      console.error('List boxes failed', err);
      sendJson(res, 500, { error: (err as Error).message });
    }
  },
  view: () => '<div class="card"><p class="muted">List boxes API</p></div>'
});

export default action;
