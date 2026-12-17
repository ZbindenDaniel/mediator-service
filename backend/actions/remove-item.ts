import type { IncomingMessage, ServerResponse } from 'http';
import { resolveActor } from '../utils/actor';
import { defineHttpAction } from './index';
import { generateShopwareCorrelationId } from '../db';
import { ItemEinheit, REMOVAL_REASON_WRONG_ENTRY, parseRemovalRequest } from '../../models';
import { withTransaction } from '../db-client';
import { removeInstanceStock } from '../lib/remove-instance';
import { guardWrite } from '../utils/write-guard';
// TODO(agent): Verify non-bulk removals keep grouping/list views consistent after zeroing stock.

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function isBulkEinheit(value: unknown): boolean {
  return value === ItemEinheit.Menge;
}

function resolveCurrentQuantity(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

const action = defineHttpAction({
  key: 'remove-item',
  label: 'Remove item',
  appliesTo: (entity) => entity.type === 'Item',
  matches: (path, method) => /^\/api\/items\/[^/]+\/remove$/.test(path) && method === 'POST',
  async handle(req: IncomingMessage, res: ServerResponse, ctx: any) {
    try {
      const match = req.url?.match(/^\/api\/items\/([^/]+)\/remove$/);
      const uuid = match ? decodeURIComponent(match[1]) : '';
      if (!uuid) return sendJson(res, 400, { error: 'invalid item id' });
      if (!(await guardWrite(ctx, res, 'item', uuid))) return;
      const item = await ctx.getItem(uuid);
      if (!item) return sendJson(res, 404, { error: 'item not found' });
      let raw = '';
      for await (const c of req) raw += c;
      let data: any = {};
      try { data = JSON.parse(raw || '{}'); } catch {}
      const actor = resolveActor(ctx, (data.actor || '').trim());
      if (!actor) return sendJson(res, 400, { error: 'actor is required' });
      const removal = parseRemovalRequest(data);
      if (!removal.ok) return sendJson(res, 400, { error: removal.error });
      const { reason, meta: removalMeta } = removal;
      const currentQty = resolveCurrentQuantity(item.Auf_Lager);
      const isBulk = isBulkEinheit(item.Einheit);
      if (isBulk && currentQty <= 0) return sendJson(res, 400, { error: 'item has no stock' });
      const clearedBox = isBulk ? currentQty === 1 : true;
      const result = await withTransaction(async (_client) => {
        const u = uuid;
        const a = actor;
        if (isBulk) {
          try {
            await ctx.decrementItemStock(u);
          } catch (updateErr) {
            console.error('[remove-item] Failed to decrement bulk stock', {
              actor: a,
              itemId: u,
              quantityBefore: currentQty,
              error: updateErr
            });
            throw updateErr;
          }
          const updated = await ctx.getItem(u);
          await ctx.logEvent({
            Actor: a,
            EntityType: 'Item',
            EntityId: u,
            Event: 'Removed',
            Meta: JSON.stringify({
              fromBox: item.BoxID,
              before: currentQty,
              after: updated?.Auf_Lager ?? 0,
              clearedBox,
              ...removalMeta
            })
          });
          try {
            const correlationId = generateShopwareCorrelationId('remove-item', u);
            const payload = JSON.stringify({
              actor: a,
              quantityBefore: currentQty,
              quantityAfter: updated?.Auf_Lager ?? 0,
              clearedBox,
              itemUUID: u,
              trigger: 'remove-item',
              ...removalMeta
            });
            await ctx.enqueueShopwareSyncJob({
              CorrelationId: correlationId,
              JobType: 'stock-decrement',
              Payload: payload
            });
          } catch (queueErr) {
            console.error('[remove-item] Failed to enqueue Shopware sync job', {
              itemId: u,
              error: queueErr
            });
          }
          return { updated, deleted: false };
        }

        if (reason === REMOVAL_REASON_WRONG_ENTRY) {
          // "Falsch erfasst" voids only this entry (never counts as sold/disposed); linked items stay untouched
          // (operator decision). Only the link rows go, since item_relations has no FK and would dangle.
          await _client.query(
            `DELETE FROM item_relations WHERE "ParentItemUUID" = $1 OR "ChildItemUUID" = $1`,
            [u]
          );
          await ctx.deleteItem(u);
          await ctx.logEvent({
            Actor: a,
            EntityType: 'Item',
            EntityId: u,
            Event: 'Deleted',
            Meta: JSON.stringify({ fromBox: item.BoxID ?? null, quantityBefore: currentQty, ...removalMeta })
          });
          console.info('[remove-item] Deleted wrongly captured item instance', {
            actor: a,
            itemId: u
          });
          try {
            const correlationId = generateShopwareCorrelationId('remove-item-wrong-entry', u);
            await ctx.enqueueShopwareSyncJob({
              CorrelationId: correlationId,
              JobType: 'item-delete',
              Payload: JSON.stringify({
                actor: a,
                boxId: item.BoxID ?? null,
                itemUUID: u,
                trigger: 'remove-item',
                ...removalMeta
              })
            });
          } catch (queueErr) {
            console.error('[remove-item] Failed to enqueue Shopware sync job for wrong-entry delete', {
              actor: a,
              itemId: u,
              error: queueErr
            });
          }
          return { updated: null, deleted: true };
        }

        const updated = await removeInstanceStock(ctx, _client, { itemUUID: u, actor: a, item, removalMeta });
        return { updated, deleted: false };
      });
      if (result.deleted) {
        return sendJson(res, 200, { ok: true, quantity: 0, boxId: null, deleted: true });
      }
      if (isBulk) {
        console.log('Removed item', uuid, 'new qty', result.updated?.Auf_Lager);
      } else {
        console.log('Cleared item instance stock for remove', {
          actor,
          itemId: uuid,
          quantityAfter: result.updated?.Auf_Lager ?? 0
        });
      }
      sendJson(res, 200, {
        ok: true,
        quantity: isBulk ? result.updated?.Auf_Lager ?? 0 : 0,
        boxId: isBulk ? result.updated?.BoxID ?? null : null,
        deleted: result.deleted
      });
    } catch (err) {
      console.error('Remove item failed', err);
      sendJson(res, 500, { error: (err as Error).message });
    }
  },
  view: () => '<div class="card"><p class="muted">Remove item API</p></div>'
});

export default action;
