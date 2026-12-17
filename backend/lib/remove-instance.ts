import { generateShopwareCorrelationId } from '../db';
import { query } from '../db-client';
import type { RemovalMeta } from '../../models';

// Books one item instance out of stock (Entnehmen): zero stock + clear the box, drop its unextracted
// spare parts, log 'Removed' with the reason, and push the change to Shopware. Shared by the
// Entnehmen action and the shop-order poller so a shop sale is the exact same removal as a manual one.

export interface RemoveInstanceDeps {
  zeroItemStock: (itemUUID: string) => Promise<unknown>;
  getItem: (itemUUID: string) => Promise<any>;
  logEvent: (payload: { Actor: string; EntityType: string; EntityId: string; Event: string; Meta?: string | null }) => Promise<unknown>;
  enqueueShopwareSyncJob: (job: { CorrelationId: string; JobType: string; Payload: string }) => Promise<unknown>;
}

export interface RemoveInstanceClient {
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}

export interface RemoveInstanceArgs {
  itemUUID: string;
  actor: string;
  // The item as read before the removal (BoxID + Auf_Lager go into the event Meta).
  item: { BoxID?: string | null; Auf_Lager?: unknown };
  removalMeta: RemovalMeta & Record<string, unknown>;
  // Names the caller in logs and the Shopware payload ('remove-item', 'shop-order').
  trigger?: string;
}

function currentQuantity(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export async function removeInstanceStock(
  deps: RemoveInstanceDeps,
  client: RemoveInstanceClient,
  args: RemoveInstanceArgs
): Promise<any> {
  const { itemUUID: u, actor: a, item, removalMeta } = args;
  const trigger = args.trigger ?? 'remove-item';
  const currentQty = currentQuantity(item.Auf_Lager);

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
    for (const part of unextractedParts as Array<{ ChildItemUUID: string }>) {
      await client.query(
        `DELETE FROM item_relations WHERE "ChildItemUUID" = $1 AND "RelationType" = 'Zerlegt_aus'`,
        [part.ChildItemUUID]
      );
      await client.query(`DELETE FROM items WHERE "ItemUUID" = $1`, [part.ChildItemUUID]);
      removed.push(part.ChildItemUUID);
    }
    if (removed.length > 0) {
      await deps.logEvent({
        Actor: a,
        EntityType: 'Item',
        EntityId: u,
        Event: 'SparepartsRemovedWithDevice',
        Meta: JSON.stringify({ removedCount: removed.length, removedUUIDs: removed })
      });
    }
    return removed;
  };

  try {
    await deps.zeroItemStock(u);
  } catch (updateErr) {
    console.error(`[${trigger}] Failed to zero item stock for instance removal`, {
      actor: a,
      itemId: u,
      quantityBefore: currentQty,
      error: updateErr
    });
    throw updateErr;
  }

  const removedUUIDs = await deleteUnextractedParts();

  const updated = await deps.getItem(u);
  console.info(`[${trigger}] Cleared item instance stock`, {
    actor: a,
    itemId: u,
    quantityBefore: currentQty,
    quantityAfter: updated?.Auf_Lager ?? 0,
    sparepartsRemoved: removedUUIDs.length
  });

  await deps.logEvent({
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
    const correlationId = generateShopwareCorrelationId(`${trigger}-instance`, u);
    const payload = JSON.stringify({
      actor: a,
      quantityBefore: currentQty,
      quantityAfter: 0,
      clearedBox: true,
      boxId: item.BoxID ?? null,
      itemUUID: u,
      trigger,
      ...removalMeta
    });
    await deps.enqueueShopwareSyncJob({
      CorrelationId: correlationId,
      JobType: 'item-delete',
      Payload: payload
    });
  } catch (queueErr) {
    console.error(`[${trigger}] Failed to enqueue Shopware sync job for instance removal`, {
      actor: a,
      itemId: u,
      error: queueErr
    });
  }

  return updated;
}
