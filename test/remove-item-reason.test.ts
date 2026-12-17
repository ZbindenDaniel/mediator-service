// remove-item: optional Entnahme reason/note end up in the event Meta + Shopware payload, unknown reasons
// are rejected, and "Falsch erfasst" deletes an instance (Deleted event) instead of zeroing its stock.
// The previous version of this file was a commented-out SQLite-era test; the ctx is mocked here.

const clientQuery = jest.fn(async (..._args: unknown[]) => ({ rowCount: 1 }));
const dbQuery = jest.fn(async (..._args: unknown[]) => [] as Array<Record<string, unknown>>);

jest.mock('../backend/db-client', () => ({
  withTransaction: jest.fn((fn: (client: unknown) => Promise<unknown>) => fn({ query: clientQuery })),
  query: (...args: unknown[]) => dbQuery(...args),
  queryOne: jest.fn(async () => null),
  execute: jest.fn(async () => 0)
}));
jest.mock('../backend/db', () => ({
  generateShopwareCorrelationId: jest.fn((prefix: string, id: string) => `${prefix}-${id}`)
}));
jest.mock('../backend/utils/write-guard', () => ({ guardWrite: jest.fn(async () => true) }));

import { Readable } from 'stream';
import removeItem from '../backend/actions/remove-item';

function mockReq(path: string, body: unknown) {
  const r = new Readable({ read() {} });
  r.push(JSON.stringify(body));
  r.push(null);
  (r as any).url = path;
  (r as any).method = 'POST';
  return r as any;
}

function run(body: unknown, ctx: any): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    const res: any = {
      writeHead(status: number) { this.status = status; },
      end(chunk: string) { resolve({ status: this.status, body: JSON.parse(chunk) }); }
    };
    void removeItem.handle(mockReq('/api/items/I1/remove', body), res, ctx);
  });
}

function makeCtx(item: Record<string, unknown>) {
  let current: Record<string, unknown> | null = { ...item };
  return {
    getItem: jest.fn(async () => current),
    zeroItemStock: jest.fn(async () => { current = { ...current, Auf_Lager: 0, BoxID: null }; }),
    decrementItemStock: jest.fn(async () => { current = { ...current, Auf_Lager: Number(current?.Auf_Lager) - 1 }; }),
    deleteItem: jest.fn(async () => { current = null; return 1; }),
    logEvent: jest.fn(async () => undefined),
    enqueueShopwareSyncJob: jest.fn(async () => undefined)
  };
}

const instance = { ItemUUID: 'I1', BoxID: 'B-1', Auf_Lager: 1, Einheit: 'Stk' };

beforeEach(() => {
  clientQuery.mockClear();
  dbQuery.mockClear();
});

test('instance removal stores reason and note in the Removed event and Shopware payload', async () => {
  const ctx = makeCtx(instance);
  const res = await run({ actor: 'tester', reason: 'sold', note: '  Ricardo  ' }, ctx);
  expect(res.status).toBe(200);
  expect(res.body.deleted).toBe(false);
  expect(ctx.zeroItemStock).toHaveBeenCalledWith('I1');
  const removed = ctx.logEvent.mock.calls.map((c: any[]) => c[0]).find((e: any) => e.Event === 'Removed');
  expect(JSON.parse(removed.Meta)).toMatchObject({ fromBox: 'B-1', reason: 'sold', note: 'Ricardo' });
  const job = (ctx.enqueueShopwareSyncJob.mock.calls[0] as any[])[0];
  expect(JSON.parse(job.Payload)).toMatchObject({ reason: 'sold', note: 'Ricardo' });
});

test('removal without a reason keeps the old event shape', async () => {
  const ctx = makeCtx(instance);
  const res = await run({ actor: 'tester', reason: null, note: '' }, ctx);
  expect(res.status).toBe(200);
  const removed = ctx.logEvent.mock.calls.map((c: any[]) => c[0]).find((e: any) => e.Event === 'Removed');
  const meta = JSON.parse(removed.Meta);
  expect(meta).not.toHaveProperty('reason');
  expect(meta).not.toHaveProperty('note');
});

test('unknown reason is rejected before anything changes', async () => {
  const ctx = makeCtx(instance);
  const res = await run({ actor: 'tester', reason: 'stolen-by-aliens' }, ctx);
  expect(res.status).toBe(400);
  expect(ctx.zeroItemStock).not.toHaveBeenCalled();
  expect(ctx.logEvent).not.toHaveBeenCalled();
});

test('"Falsch erfasst" deletes only the instance (no linked items) instead of stocking it out', async () => {
  dbQuery.mockResolvedValueOnce([{ ChildItemUUID: 'PART-1' }]);
  const ctx = makeCtx(instance);
  const res = await run({ actor: 'tester', reason: 'wrong-entry' }, ctx);
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ deleted: true, quantity: 0 });
  expect(ctx.deleteItem).toHaveBeenCalledWith('I1');
  expect(ctx.zeroItemStock).not.toHaveBeenCalled();
  const events = ctx.logEvent.mock.calls.map((c: any[]) => c[0]);
  expect(events.map((e: any) => e.Event)).toEqual(['Deleted']);
  expect(JSON.parse(events[0].Meta)).toMatchObject({ reason: 'wrong-entry', fromBox: 'B-1' });
  expect(ctx.deleteItem).toHaveBeenCalledTimes(1);
  expect(clientQuery.mock.calls.some((c: any[]) => String(c[0]).startsWith('DELETE FROM items'))).toBe(false);
  const job = (ctx.enqueueShopwareSyncJob.mock.calls[0] as any[])[0];
  expect(job.JobType).toBe('item-delete');
});

test('"Falsch erfasst" on a bulk unit only drops one unit (logged with the reason)', async () => {
  const ctx = makeCtx({ ...instance, Einheit: 'Menge', Auf_Lager: 3 });
  const res = await run({ actor: 'tester', reason: 'wrong-entry' }, ctx);
  expect(res.status).toBe(200);
  expect(res.body.deleted).toBe(false);
  expect(ctx.decrementItemStock).toHaveBeenCalledWith('I1');
  expect(ctx.deleteItem).not.toHaveBeenCalled();
  const removed = ctx.logEvent.mock.calls.map((c: any[]) => c[0]).find((e: any) => e.Event === 'Removed');
  expect(JSON.parse(removed.Meta)).toMatchObject({ reason: 'wrong-entry', before: 3, after: 2 });
});
