import {
  enqueueShopwareSyncJob,
  findAvailableShopOrderInstances,
  generateShopwareCorrelationId,
  getItem,
  getSystemSetting,
  listShopOrderInstances,
  logEvent,
  setItemShopOrderNumber,
  setSystemSetting,
  zeroItemStock
} from '../db';
import { withTransaction } from '../db-client';
import { removeInstanceStock } from '../lib/remove-instance';
import type { ShopwareAdminClient } from '../shopware/adminClient';
import { SHOP_ORDER_ACTOR, SHOP_ORDER_CURSOR_KEY, type ShopOrderSyncDeps } from '../shopware/orderSync';

// Wires the shop-order poller (shopware/orderSync.ts) to the real DB + Admin-API client.
export function createShopOrderSyncDeps(
  adminClient: Pick<ShopwareAdminClient, 'listOrdersChangedSince'>,
  logger: Pick<Console, 'info' | 'warn' | 'error'> = console
): ShopOrderSyncDeps {
  return {
    listOrdersChangedSince: (since, limit, page) => adminClient.listOrdersChangedSince(since, limit, page),
    getCursor: () => getSystemSetting(SHOP_ORDER_CURSOR_KEY),
    setCursor: (iso) => setSystemSetting(SHOP_ORDER_CURSOR_KEY, iso),
    listOrderInstances: listShopOrderInstances,
    findAvailableInstances: findAvailableShopOrderInstances,
    setOrderNumber: setItemShopOrderNumber,
    async bookOutSold(instance, orderNumber) {
      await withTransaction(async (client) => {
        await removeInstanceStock(
          { zeroItemStock, getItem, logEvent, enqueueShopwareSyncJob },
          client,
          {
            itemUUID: instance.ItemUUID,
            actor: SHOP_ORDER_ACTOR,
            item: { BoxID: instance.BoxID, Auf_Lager: instance.Auf_Lager },
            removalMeta: { reason: 'sold', note: `Shop-Bestellung ${orderNumber}`, shopOrderNumber: orderNumber },
            trigger: 'shop-order'
          }
        );
      });
    },
    async enqueueStockSync(itemUUID, orderNumber) {
      await enqueueShopwareSyncJob({
        CorrelationId: generateShopwareCorrelationId('shop-order', itemUUID),
        JobType: 'item-upsert',
        Payload: JSON.stringify({ itemUUID, trigger: 'shop-order', orderNumber })
      });
    },
    logEvent,
    logger
  };
}
