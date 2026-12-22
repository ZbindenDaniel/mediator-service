// TODO(agent): add action tests.
import type { IncomingMessage, ServerResponse } from 'http';
import { defineHttpAction } from './index';
import { resolveActor } from '../utils/actor';
import { INVENTORY_CYCLE_DAYS } from '../config';
import { isFeatureEnabled } from '../lib/features';
import { isInventoryPending } from '../../models/inventory';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const action = defineHttpAction({
  feature: 'qr-scan',
  key: 'qr-scan',
  label: 'QR scan audit log',
  appliesTo: () => false,
  matches: (path, method) => path === '/api/qr-scan/log' && method === 'POST',
  async handle(req: IncomingMessage, res: ServerResponse, ctx: any) {
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      if (!raw) {
        return sendJson(res, 400, { error: 'Request body required' });
      }

      let data: any;
      try {
        data = JSON.parse(raw);
      } catch (err) {
        console.error('QR scan log payload is not valid JSON', err);
        return sendJson(res, 400, { error: 'Invalid JSON body' });
      }

      const payload = data?.payload;
      if (!payload || typeof payload !== 'object') {
        return sendJson(res, 400, { error: 'payload object is required' });
      }

      const boxId = typeof payload.id === 'string' ? payload.id.trim() : '';
      if (!boxId) {
        return sendJson(res, 400, { error: 'payload.id is required' });
      }

      const actor = resolveActor(ctx, typeof data.actor === 'string' ? data.actor : '') || null;
      const scannedAt = typeof data.scannedAt === 'string' && data.scannedAt
        ? data.scannedAt
        : new Date().toISOString();
      const source = typeof data.source === 'string' && data.source ? data.source : 'qr-scanner';

      console.log('Logged QR scan event', { boxId, scannedAt, source });

      // Passive inventory trigger (docs/plans/inventory.md Flow A): tell the scanner whether this
      // box is due. Best effort — a lookup failure must never break the scan itself.
      if (/^[BS]-/i.test(boxId) && typeof ctx.getBox === 'function' && typeof ctx.itemsByBox === 'function') {
        try {
          const box = await ctx.getBox(boxId);
          if (box) {
            const items = await ctx.itemsByBox(boxId);
            const directItemCount = (Array.isArray(items) ? items : [])
              .filter((i: { BoxID?: string | null }) => i?.BoxID === boxId).length;
            const cycleDays = typeof ctx.inventoryCycleDays === 'number' ? ctx.inventoryCycleDays : INVENTORY_CYCLE_DAYS;
            const lastInventoryDate = box.LastInventoryDate ?? null;
            return sendJson(res, 200, {
              ok: true,
              inventoryPending: isFeatureEnabled('inventory') && isInventoryPending({ LastInventoryDate: lastInventoryDate, ItemCount: directItemCount }, cycleDays),
              lastInventoryDate,
              itemCount: directItemCount,
            });
          }
        } catch (lookupErr) {
          console.warn('QR scan inventory lookup failed', { boxId, error: lookupErr });
        }
      }
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      console.error('QR scan log handler failed', err);
      return sendJson(res, 500, { error: 'Internal error' });
    }
  },
  view: () => `
    <div class="card">
      <h3>QR-Scanner</h3>
      <p>Öffne den neuen QR-Scanner, um Behälter schnell im modernen UI aufzurufen.</p>
      <iframe
        src="/scan"
        title="QR-Scanner"
        style="width:100%;min-height:460px;border:0;border-radius:8px;background:#000;"
        allow="camera"
      ></iframe>
      <p class="muted">Sollte der Scanner nicht laden, öffne <a href="/scan" target="_blank" rel="noopener">/scan</a> in einem neuen Tab.</p>
    </div>
  `
});

export default action;
