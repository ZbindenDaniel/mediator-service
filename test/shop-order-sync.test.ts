// Shop orders → mediator (todo #54a): the poller converges each unit from the order's current state —
// placed reserves, shipped/completed books out as Entnehmen 'sold', cancelled releases — and re-reading
// an order changes nothing. In-memory fakes stand in for the DB and the Admin API.
import { classifyShopOrder, processShopOrders, type ShopOrderSyncDeps } from '../backend/shopware/orderSync';
import { normalizeShopwareOrder, type ShopwareOrderSummary } from '../backend/shopware/adminClient';
import type { ShopOrderInstance } from '../backend/db';

type Unit = ShopOrderInstance & { Datum_erfasst: string };

function unit(id: string, over: Partial<Unit> = {}): Unit {
  return {
    ItemUUID: id, Artikel_Nummer: 'R1', BoxID: 'B-1', Auf_Lager: 1, Einheit: 'Stk',
    ShopwareVariantId: `v-${id}`, ShopwareProductId: 'p-R1', ShopOrderNumber: null, Datum_erfasst: '2026-01-01',
    ...over
  };
}

function order(over: Partial<ShopwareOrderSummary> = {}): ShopwareOrderSummary {
  return {
    id: 'o1', orderNumber: '10023', orderState: 'open', deliveryStates: ['open'],
    lineItems: [{ productId: 'v-I1', quantity: 1 }], changedAt: '2026-12-17T10:00:00.000Z',
    ...over
  };
}

function setup(units: Unit[], pages: ShopwareOrderSummary[][], cursor: string | null = '2026-12-17T09:00:00.000Z') {
  const state = { cursor, events: [] as Array<{ Event: string; EntityId: string }>, synced: [] as string[], sold: [] as string[] };
  const deps: ShopOrderSyncDeps = {
    listOrdersChangedSince: jest.fn(async (_since: string, _limit: number, page: number) => pages[page - 1] ?? []),
    getCursor: async () => state.cursor,
    setCursor: async (iso) => { state.cursor = iso; },
    listOrderInstances: async (nr) => units.filter((u) => u.ShopOrderNumber === nr).map((u) => ({ ...u })),
    findAvailableInstances: async (productId, limit) => units
      .filter((u) => !u.ShopOrderNumber && (Number(u.Auf_Lager) || 0) > 0
        && (u.ShopwareVariantId === productId || u.ShopwareProductId === productId))
      .sort((a, b) => a.Datum_erfasst.localeCompare(b.Datum_erfasst))
      .slice(0, limit)
      .map((u) => ({ ...u })),
    setOrderNumber: async (id, nr) => { units.find((u) => u.ItemUUID === id)!.ShopOrderNumber = nr; },
    bookOutSold: async (inst) => {
      const u = units.find((x) => x.ItemUUID === inst.ItemUUID)!;
      u.Auf_Lager = 0; u.BoxID = null;
      state.sold.push(inst.ItemUUID);
    },
    enqueueStockSync: async (id) => { state.synced.push(id); },
    logEvent: async (e) => { state.events.push({ Event: e.Event, EntityId: e.EntityId }); },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    pageSize: 2
  };
  return { deps, state, units };
}

describe('classifyShopOrder', () => {
  test.each([
    [{ orderState: 'open', deliveryStates: ['open'] }, 'open'],
    [{ orderState: 'in_progress', deliveryStates: ['shipped_partially'] }, 'open'],
    [{ orderState: 'in_progress', deliveryStates: ['shipped'] }, 'done'],
    [{ orderState: 'completed', deliveryStates: ['open'] }, 'done'],
    [{ orderState: 'cancelled', deliveryStates: ['shipped'] }, 'cancelled']
  ])('%j → %s', (input, phase) => {
    expect(classifyShopOrder(input)).toBe(phase);
  });
});

test('first run only initialises the cursor (no replay of old orders)', async () => {
  const { deps, state } = setup([unit('I1')], [[order()]], null);
  const result = await processShopOrders({ ...deps, now: () => new Date('2026-12-17T12:00:00.000Z') });
  expect(result.orders).toBe(0);
  expect(state.cursor).toBe('2026-12-17T12:00:00.000Z');
  expect(deps.listOrdersChangedSince).not.toHaveBeenCalled();
});

test('placed order reserves the ordered variant, pushes stock, advances the cursor; re-reading is a no-op', async () => {
  const { deps, state, units } = setup([unit('I1'), unit('I2')], [[order()]]);
  const first = await processShopOrders(deps);
  expect(first).toMatchObject({ orders: 1, reserved: 1, sold: 0 });
  expect(units.find((u) => u.ItemUUID === 'I1')!.ShopOrderNumber).toBe('10023');
  expect(units.find((u) => u.ItemUUID === 'I2')!.ShopOrderNumber).toBeNull();
  expect(units.find((u) => u.ItemUUID === 'I1')!.BoxID).toBe('B-1');
  expect(state.synced).toEqual(['I1']);
  expect(state.cursor).toBe('2026-12-17T10:00:00.000Z');

  const again = await processShopOrders(deps);
  expect(again.reserved).toBe(0);
  expect(state.events.filter((e) => e.Event === 'ShopOrderReserved')).toHaveLength(1);
});

test('shipped order books the reserved unit out as sold — also when placed+shipped between two polls', async () => {
  const placed = setup([unit('I1')], [[order()]]);
  await processShopOrders(placed.deps);
  const shipped = { ...placed.deps, listOrdersChangedSince: async (_s: string, _l: number, p: number) => (p === 1 ? [order({ deliveryStates: ['shipped'], changedAt: '2026-12-17T11:00:00.000Z' })] : []) };
  const res = await processShopOrders(shipped);
  expect(res.sold).toBe(1);
  expect(placed.state.sold).toEqual(['I1']);
  // Re-reading a shipped order doesn't book out a second unit.
  expect((await processShopOrders(shipped)).sold).toBe(0);

  const direct = setup([unit('I1')], [[order({ orderState: 'completed' })]]);
  const directRes = await processShopOrders(direct.deps);
  expect(directRes).toMatchObject({ reserved: 1, sold: 1 });
});

test('a plain product (single-instance ref) matches by parent product id, oldest unit first', async () => {
  const { deps, units } = setup(
    [unit('NEW', { Datum_erfasst: '2026-06-01' }), unit('OLD', { Datum_erfasst: '2026-01-01' })],
    [[order({ lineItems: [{ productId: 'p-R1', quantity: 1 }] })]]
  );
  await processShopOrders(deps);
  expect(units.find((u) => u.ItemUUID === 'OLD')!.ShopOrderNumber).toBe('10023');
  expect(units.find((u) => u.ItemUUID === 'NEW')!.ShopOrderNumber).toBeNull();
});

test('cancelled order releases reserved units; an already sold unit only raises an error event', async () => {
  const { deps, state, units } = setup(
    [unit('I1', { ShopOrderNumber: '10023' }), unit('I2', { ShopOrderNumber: '10023', Auf_Lager: 0, BoxID: null })],
    [[order({ orderState: 'cancelled', lineItems: [{ productId: 'v-I1', quantity: 1 }, { productId: 'v-I2', quantity: 1 }] })]]
  );
  const res = await processShopOrders(deps);
  expect(res.released).toBe(1);
  expect(units.every((u) => u.ShopOrderNumber === null)).toBe(true);
  expect(units.find((u) => u.ItemUUID === 'I2')!.Auf_Lager).toBe(0);
  expect(state.events.map((e) => e.Event).sort()).toEqual(['ShopOrderCancelledAfterSale', 'ShopOrderReleased']);
  expect(state.synced).toEqual(['I1']);
});

test('no free unit → ShopOrderUnmatched; bulk (Menge) rows are never reserved', async () => {
  const { deps, state, units } = setup([unit('BULK', { Einheit: 'Menge', Auf_Lager: 5 })], [[order({ lineItems: [{ productId: 'v-BULK', quantity: 2 }] })]]);
  const res = await processShopOrders(deps);
  expect(res.unmatched).toBe(2);
  expect(units[0].ShopOrderNumber).toBeNull();
  expect(state.events).toEqual([{ Event: 'ShopOrderUnmatched', EntityId: '10023' }]);
});

test('cursor stays put when an order fails, and pages are followed until a short page', async () => {
  const pages = [
    [order({ orderNumber: 'A', changedAt: '2026-12-17T10:00:00.000Z' }), order({ orderNumber: 'B', changedAt: '2026-12-17T10:05:00.000Z', lineItems: [] })],
    [order({ orderNumber: 'C', changedAt: '2026-12-17T10:02:00.000Z', lineItems: [] })]
  ];
  const ok = setup([unit('I1')], pages);
  const res = await processShopOrders(ok.deps);
  expect(res.orders).toBe(3);
  expect(ok.state.cursor).toBe('2026-12-17T10:05:00.000Z');

  const failing = setup([unit('I1')], pages);
  failing.deps.setOrderNumber = async () => { throw new Error('db down'); };
  const failRes = await processShopOrders(failing.deps);
  expect(failRes.failed).toBe(1);
  expect(failing.state.cursor).toBe('2026-12-17T09:00:00.000Z');
});

test('normalizeShopwareOrder keeps only product lines, sums quantities and takes the latest change', () => {
  const normalized = normalizeShopwareOrder({
    id: 'o1',
    orderNumber: ' 10023 ',
    createdAt: '2026-12-17T08:00:00.000+00:00',
    updatedAt: null,
    stateMachineState: { technicalName: 'in_progress' },
    lineItems: [
      { type: 'product', productId: 'v1', quantity: 1 },
      { type: 'product', productId: 'v1', quantity: 2 },
      { type: 'promotion', referencedId: 'promo', quantity: 1 },
      { type: 'product', productId: null, referencedId: 'v2', quantity: 1 }
    ],
    deliveries: [{ stateMachineState: { technicalName: 'shipped' }, updatedAt: '2026-12-17T09:30:00.000+00:00' }]
  });
  expect(normalized).toEqual({
    id: 'o1',
    orderNumber: '10023',
    orderState: 'in_progress',
    deliveryStates: ['shipped'],
    lineItems: [{ productId: 'v1', quantity: 3 }, { productId: 'v2', quantity: 1 }],
    changedAt: '2026-12-17T09:30:00.000+00:00'
  });
  expect(normalizeShopwareOrder({ id: 'x' })).toBeNull();
});
