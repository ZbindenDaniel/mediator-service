import type { IncomingMessage, ServerResponse } from 'http';
import { resolveActor } from '../utils/actor';
import { defineHttpAction } from './index';
import { generateShopwareCorrelationId } from '../db';
import { ItemEinheit, REMOVAL_REASON_WRONG_ENTRY, isRemovalReason, normalizeRemovalNote } from '../../models';
import { withTransaction, query } from '../db-client';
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
      // Reason is optional (operator decision 2026-12-17); an unknown key is a client bug, not "no reason".
      const rawReason = data.reason;
      if (rawReason !== undefined && rawReason !== null && rawReason !== '' && !isRemovalReason(rawReason)) {
        return sendJson(res, 400, { error: 'invalid reason' });
      }
      const reason = isRemovalReason(rawReason) ? rawReason : null;
      const note = normalizeRemovalNote(data.note);
      const removalMeta = { ...(reason ? { reason } : {}), ...(note ? { note } : {}) };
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

        // Delete unextracted spare parts (BoxID=null) so sold-as-is device doesn't leave orphaned component entries
        const deleteUnextractedParts = async (): Promise<string[]> => {
          const unextractedParts = await query(`
            SELECT ir."ChildItemUUID"
            FROM item_relations ir
            JOIN items i ON i."ItemUUID" = ir."ChildItemUUID"
            WHERE ir."ParentItemUUID" = $1
              AND ir."RelationType" = 'Zerlegt_aus'
              AND i."BoxID" IS NULL
          `, [u]);
          const removed: string[] = [];
          for (const part of unextractedParts) {
            await _client.query(
              `DELETE FROM item_relations WHERE "ChildItemUUID" = $1 AND "RelationType" = 'Zerlegt_aus'`,
              [part.ChildItemUUID]
            );
            await _client.query(`DELETE FROM items WHERE "ItemUUID" = $1`, [part.ChildItemUUID]);
            removed.push(part.ChildItemUUID as string);
          }
          if (removed.length > 0) {
            await ctx.logEvent({
              Actor: a,
              EntityType: 'Item',
              EntityId: u,
              Event: 'SparepartsRemovedWithDevice',
              Meta: JSON.stringify({ removedCount: removed.length, removedUUIDs: removed })
            });
          }
          return removed;
        };

        if (reason === REMOVAL_REASON_WRONG_ENTRY) {
          // "Falsch erfasst" voids the entry instead of stocking it out, so it never counts as a removal
          // (sold/disposed) in history or stats. items has no FK from item_relations, so drop those rows too.
          const removedParts = await deleteUnextractedParts();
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
            itemId: u,
            sparepartsRemoved: removedParts.length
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

        try {
          await ctx.zeroItemStock(u);
        } catch (updateErr) {
          console.error('[remove-item] Failed to zero item stock for instance removal', {
            actor: a,
            itemId: u,
            quantityBefore: currentQty,
            error: updateErr
          });
          throw updateErr;
        }

        const removedUUIDs = await deleteUnextractedParts();

        const updated = await ctx.getItem(u);
        console.info('[remove-item] Cleared item instance stock', {
          actor: a,
          itemId: u,
          quantityBefore: currentQty,
          quantityAfter: updated?.Auf_Lager ?? 0,
          sparepartsRemoved: removedUUIDs.length
        });

        await ctx.logEvent({
          Actor: a,
          EntityType: 'Item',
          EntityId: u,
          Event: 'Removed',
          Meta: JSON.stringify({
            fromBox: item.BoxID ?? null,
            quantityBefore: currentQty,
            quantityAfter: 0,
            clearedBox: true,
            ...removalMeta
          })
        });

        try {
          const correlationId = generateShopwareCorrelationId('remove-item-instance', u);
          const payload = JSON.stringify({
            actor: a,
            quantityBefore: currentQty,
            quantityAfter: 0,
            clearedBox: true,
            boxId: item.BoxID ?? null,
            itemUUID: u,
            trigger: 'remove-item',
            ...removalMeta
          });
          await ctx.enqueueShopwareSyncJob({
            CorrelationId: correlationId,
            JobType: 'item-delete',
            Payload: payload
          });
        } catch (queueErr) {
          console.error('[remove-item] Failed to enqueue Shopware sync job for instance removal', {
            actor: a,
            itemId: u,
            error: queueErr
          });
        }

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
