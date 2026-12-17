import type { ShopwareOrderSummary } from './adminClient';
import type { ShopOrderInstance } from '../db';

// Shop orders → mediator stock (reverse sync, todo #54a). Polls the Admin API for orders changed since a
// cursor and converges each unit's state from the order's current state, so re-reading an order is
// harmless (the cursor may overlap or stall on errors):
//   open/in progress → reserve units: items."ShopOrderNumber" = orderNumber (unit stays in its box for
//                      picking, but publishes as stock 0 so it can't be sold twice)
//   shipped/completed → book reserved units out via Entnehmen, reason 'sold'
//   cancelled        → release reserved units (sold ones only get an error event, no auto-restock)
// Only the order number is stored — customer data stays in Shopware. DB access is injected (server.ts).

export const SHOP_ORDER_ACTOR = 'Shopware';
export const SHOP_ORDER_CURSOR_KEY = 'shopware_order_sync_cursor';

export type ShopOrderPhase = 'open' | 'done' | 'cancelled';

export interface ShopOrderSyncDeps {
  listOrdersChangedSince: (sinceIso: string, limit: number, page: number) => Promise<ShopwareOrderSummary[]>;
  getCursor: () => Promise<string | null>;
  setCursor: (iso: string) => Promise<void>;
  listOrderInstances: (orderNumber: string) => Promise<ShopOrderInstance[]>;
  findAvailableInstances: (productId: string, limit: number) => Promise<ShopOrderInstance[]>;
  setOrderNumber: (itemUUID: string, orderNumber: string | null) => Promise<void>;
  // Entnehmen with reason 'sold' (shared removeInstanceStock), in its own transaction.
  bookOutSold: (instance: ShopOrderInstance, orderNumber: string) => Promise<void>;
  // Re-publish the unit's ref so Shopware sees the reserved/released stock.
  enqueueStockSync: (itemUUID: string, orderNumber: string) => Promise<void>;
  logEvent: (payload: { Actor: string; EntityType: string; EntityId: string; Event: string; Meta?: string | null }) => Promise<unknown>;
  now?: () => Date;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
  pageSize?: number;
  maxPages?: number;
}

export interface ShopOrderSyncResult {
  orders: number;
  reserved: number;
  sold: number;
  released: number;
  unmatched: number;
  failed: number;
  cursor: string | null;
}

// "Done" = the parcel left (any delivery shipped) or the operator completed the order, whichever first.
// shipped_partially stays open: we can't tell which line items went.
export function classifyShopOrder(order: Pick<ShopwareOrderSummary, 'orderState' | 'deliveryStates'>): ShopOrderPhase {
  if (order.orderState === 'cancelled') return 'cancelled';
  if (order.orderState === 'completed' || order.deliveryStates.includes('shipped')) return 'done';
  return 'open';
}

function isBulk(instance: ShopOrderInstance): boolean {
  return instance.Einheit === 'Menge';
}

function matchesLine(instance: ShopOrderInstance, productId: string): boolean {
  return instance.ShopwareVariantId === productId || instance.ShopwareProductId === productId;
}

type Counters = Omit<ShopOrderSyncResult, 'orders' | 'failed' | 'cursor'>;

export async function applyShopOrder(order: ShopwareOrderSummary, deps: ShopOrderSyncDeps, counters: Counters): Promise<void> {
  const logger = deps.logger ?? console;
  const phase = classifyShopOrder(order);
  const orderNumber = order.orderNumber;
  const linked = await deps.listOrderInstances(orderNumber);

  if (phase === 'cancelled') {
    for (const inst of linked) {
      await deps.setOrderNumber(inst.ItemUUID, null);
      if ((Number(inst.Auf_Lager) || 0) > 0) {
        counters.released += 1;
        await deps.logEvent({ Actor: SHOP_ORDER_ACTOR, EntityType: 'Item', EntityId: inst.ItemUUID, Event: 'ShopOrderReleased', Meta: JSON.stringify({ orderNumber }) });
        await deps.enqueueStockSync(inst.ItemUUID, orderNumber);
      } else {
        // Already booked out as sold: restocking needs a person to check the returned unit.
        await deps.logEvent({ Actor: SHOP_ORDER_ACTOR, EntityType: 'Item', EntityId: inst.ItemUUID, Event: 'ShopOrderCancelledAfterSale', Meta: JSON.stringify({ orderNumber }) });
      }
    }
    return;
  }

  // Reserve: top every line up to its ordered quantity with units already linked to this order first.
  const unassigned = [...linked];
  for (const line of order.lineItems) {
    let have = 0;
    for (let i = unassigned.length - 1; i >= 0 && have < line.quantity; i -= 1) {
      if (matchesLine(unassigned[i], line.productId)) {
        unassigned.splice(i, 1);
        have += 1;
      }
    }
    let missing = line.quantity - have;
    if (missing <= 0) continue;
    const candidates = await deps.findAvailableInstances(line.productId, missing);
    for (const inst of candidates) {
      if (missing <= 0) break;
      // Bulk (Einheit=Menge) rows hold many units in one row — one order number can't mark part of it.
      if (isBulk(inst)) continue;
      await deps.setOrderNumber(inst.ItemUUID, orderNumber);
      counters.reserved += 1;
      missing -= 1;
      await deps.logEvent({ Actor: SHOP_ORDER_ACTOR, EntityType: 'Item', EntityId: inst.ItemUUID, Event: 'ShopOrderReserved', Meta: JSON.stringify({ orderNumber }) });
      await deps.enqueueStockSync(inst.ItemUUID, orderNumber);
    }
    if (missing > 0) {
      counters.unmatched += missing;
      logger.warn?.('[shop-orders] No available unit for order line', { orderNumber, productId: line.productId, missing });
      await deps.logEvent({
        Actor: SHOP_ORDER_ACTOR,
        EntityType: 'ShopOrder',
        EntityId: orderNumber,
        Event: 'ShopOrderUnmatched',
        Meta: JSON.stringify({ orderNumber, productId: line.productId, missing })
      });
    }
  }

  if (phase !== 'done') return;

  for (const inst of await deps.listOrderInstances(orderNumber)) {
    if ((Number(inst.Auf_Lager) || 0) <= 0 || isBulk(inst)) continue;
    await deps.bookOutSold(inst, orderNumber);
    counters.sold += 1;
  }
}

export async function processShopOrders(deps: ShopOrderSyncDeps): Promise<ShopOrderSyncResult> {
  const logger = deps.logger ?? console;
  const now = (deps.now ?? (() => new Date()))();
  const counters: Counters = { reserved: 0, sold: 0, released: 0, unmatched: 0 };
  const cursor = await deps.getCursor();
  if (!cursor) {
    // First run starts at "now": orders from before the sync was switched on were handled by hand, and
    // replaying them would book out units a second time.
    const start = now.toISOString();
    await deps.setCursor(start);
    logger.info?.('[shop-orders] Initialised order cursor', { cursor: start });
    return { orders: 0, ...counters, failed: 0, cursor: start };
  }

  const pageSize = deps.pageSize ?? 100;
  const maxPages = deps.maxPages ?? 20;
  let orders = 0;
  let failed = 0;
  let maxChangedAt = cursor;
  let complete = false;
  for (let page = 1; page <= maxPages; page += 1) {
    const batch = await deps.listOrdersChangedSince(cursor, pageSize, page);
    for (const order of batch) {
      orders += 1;
      try {
        await applyShopOrder(order, deps, counters);
      } catch (err) {
        failed += 1;
        logger.error?.('[shop-orders] Failed to apply order', { orderNumber: order.orderNumber, err });
      }
      if (Date.parse(order.changedAt) > Date.parse(maxChangedAt)) maxChangedAt = order.changedAt;
    }
    if (batch.length < pageSize) {
      complete = true;
      break;
    }
  }

  // Advance only after a clean, complete pass: pages are sorted by createdAt, not by change time, so a
  // partial pass could skip an older order changed later. A stalled cursor just re-applies (idempotent).
  if (complete && failed === 0 && maxChangedAt !== cursor) {
    await deps.setCursor(maxChangedAt);
  } else if (!complete) {
    logger.error?.('[shop-orders] Order backlog exceeds one tick; cursor not advanced', { cursor, pages: maxPages, pageSize });
  }
  if (orders > 0) {
    logger.info?.('[shop-orders] Processed orders', { orders, ...counters, failed });
  }
  return { orders, ...counters, failed, cursor: complete && failed === 0 ? maxChangedAt : cursor };
}
