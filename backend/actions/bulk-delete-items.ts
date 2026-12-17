import type { IncomingMessage, ServerResponse } from 'http';
import { defineHttpAction } from './index';
import type { BulkRemoveResult } from '../db';
import { generateShopwareCorrelationId } from '../db';
import { ItemEinheit, REMOVAL_REASON_WRONG_ENTRY, parseRemovalRequest } from '../../models';
import { withTransaction } from '../db-client';
import { resolveActor } from '../utils/actor';
import { guardWrite, guardWriteMany } from '../utils/write-guard';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function isConfirmed(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  }
  if (typeof value === 'number') return value === 1;
  return false;
}

function asQuantity(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function isBulkEinheit(value: unknown): boolean {
  return value === ItemEinheit.Menge;
}

const action = defineHttpAction({
  key: 'bulk-delete-items',
  label: 'Bulk delete items',
  appliesTo: () => false,
  matches: (path, method) => path === '/api/items/bulk/delete' && method === 'POST',
  async handle(req: IncomingMessage, res: ServerResponse, ctx: any) {
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let data: any = {};
      try {
        data = JSON.parse(raw || '{}');
      } catch (parseErr) {
        console.warn('[bulk-delete-items] Failed to parse request body', parseErr);
      }

      const actor = resolveActor(ctx, typeof data.actor === 'string' ? data.actor : '');
      const confirm = isConfirmed(data.confirm);
      const itemIdsInput: unknown[] = Array.isArray(data.itemIds) ? data.itemIds : [];
      const itemIds = Array.from(
        new Set(
          itemIdsInput
            .map((value) => (typeof value === 'string' ? value.trim() : String(value ?? '').trim()))
            .filter((value) => value.length > 0)
        )
      );

      if (!itemIds.length) return sendJson(res, 400, { error: 'itemIds is required' });
      // All-or-nothing: one item of another org blocks the whole batch (the response lists it).
      if (!(await guardWriteMany(ctx, res, 'item', itemIds))) return;
      if (!actor) return sendJson(res, 400, { error: 'actor is required' });
      if (!confirm) return sendJson(res, 400, { error: 'confirm=true required' });
      const removal = parseRemovalRequest(data);
      if (!removal.ok) return sendJson(res, 400, { error: removal.error });
      const { reason, meta: removalMeta } = removal;
      // Instances are deleted here either way; "Falsch erfasst" only changes how history records it.
      const instanceEvent = reason === REMOVAL_REASON_WRONG_ENTRY ? 'Deleted' : 'Removed';

      const missing: string[] = [];
      const insufficient: Array<{ itemId: string; quantity: number }> = [];
      const bulkItemIds: string[] = [];
      const instanceItems: Array<{ itemId: string; boxId: string | null; quantity: number }> = [];

      for (const id of itemIds) {
        const item = await ctx.getItem(id);
        if (!item) {
          missing.push(id);
          continue;
        }
        if (isBulkEinheit(item.Einheit)) {
          const quantity = asQuantity(item.Auf_Lager);
          if (quantity <= 0) {
            insufficient.push({ itemId: id, quantity });
          } else {
            bulkItemIds.push(id);
          }
        } else {
          const instanceQuantity = asQuantity(item.Auf_Lager) || 1;
          instanceItems.push({
            itemId: id,
            boxId: item.BoxID ?? null,
            quantity: instanceQuantity
          });
        }
      }

      const validItemIds = [...bulkItemIds, ...instanceItems.map((entry) => entry.itemId)];
      if (!validItemIds.length) {
        if (missing.length) {
          return sendJson(res, 404, { error: 'no items found', itemIds: missing });
        }
        return sendJson(res, 400, { error: 'items have no stock', itemIds: insufficient.map((entry) => entry.itemId) });
      }

      if (missing.length) {
        return sendJson(res, 404, { error: 'items not found', itemIds: missing });
      }
      if (insufficient.length) {
        return sendJson(res, 400, { error: 'items have no stock', itemIds: insufficient.map((entry) => entry.itemId) });
      }

      let results: BulkRemoveResult[] = [];
      if (instanceItems.length) {
        try {
          const instanceResults = await withTransaction(async (_client) => {
            const deleted: BulkRemoveResult[] = [];
            for (const entry of instanceItems) {
              try {
                await ctx.deleteItem(entry.itemId);
              } catch (deleteErr) {
                console.error('[bulk-delete-items] Failed to delete item instance', {
                  actor,
                  itemId: entry.itemId,
                  quantityBefore: entry.quantity,
                  error: deleteErr
                });
                throw deleteErr;
              }
              await ctx.logEvent({
                Actor: actor,
                EntityType: 'Item',
                EntityId: entry.itemId,
                Event: instanceEvent,
                Meta: JSON.stringify({
                  fromBox: entry.boxId,
                  before: entry.quantity,
                  after: 0,
                  clearedBox: true,
                  ...removalMeta
                })
              });
              try {
                const correlationId = generateShopwareCorrelationId('bulk-delete-instance', entry.itemId);
                const payload = JSON.stringify({
                  actor,
                  quantityBefore: entry.quantity,
                  quantityAfter: 0,
                  boxId: entry.boxId,
                  itemUUID: entry.itemId,
                  trigger: 'bulk-delete-items',
                  ...removalMeta
                });
                await ctx.enqueueShopwareSyncJob({
                  CorrelationId: correlationId,
                  JobType: 'item-delete',
                  Payload: payload
                });
              } catch (queueErr) {
                console.error('[bulk-delete-items] Failed to enqueue Shopware sync job for instance delete', {
                  actor,
                  itemId: entry.itemId,
                  error: queueErr
                });
              }
              deleted.push({
                itemId: entry.itemId,
                fromBoxId: entry.boxId,
                before: entry.quantity,
                after: 0,
                clearedBox: true
              });
            }
            return deleted;
          });
          results = results.concat(instanceResults);
        } catch (dbErr) {
          console.error('[bulk-delete-items] Instance deletion transaction failed', dbErr);
          return sendJson(res, 500, { error: (dbErr as Error).message });
        }
      }

      if (bulkItemIds.length) {
        try {
          // Must be awaited: un-awaited, a DB failure escaped as an unhandled rejection after a 200.
          results = results.concat(await ctx.bulkRemoveItemStock(bulkItemIds, actor, removalMeta));
        } catch (dbErr) {
          console.error('[bulk-delete-items] Bulk stock removal transaction failed', dbErr);
          return sendJson(res, 500, { error: (dbErr as Error).message });
        }
      }

      console.log('[bulk-delete-items] Removed stock for items', { count: results.length });
      return sendJson(res, 200, {
        ok: true,
        removed: results.length,
        items: results.map((entry) => ({
          itemId: entry.itemId,
          before: entry.before,
          after: entry.after,
          clearedBox: entry.clearedBox
        }))
      });
    } catch (err) {
      console.error('Bulk delete items failed', err);
      return sendJson(res, 500, { error: (err as Error).message });
    }
  },
  view: () => '<div class="card"><p class="muted">Bulk delete items API</p></div>'
});

export default action;
