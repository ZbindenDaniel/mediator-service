// bulk-delete-items: the optional Entnahme reason/note reaches instance and bulk-unit events, "Falsch erfasst"
// logs instance deletes as Deleted, and the bulk-unit removal is awaited (a failure is a 500, not a 200).

jest.mock('../backend/db-client', () => ({
  withTransaction: jest.fn((fn: (client: unknown) => Promise<unknown>) => fn({ query: jest.fn() })),
  query: jest.fn(async () => []),
  queryOne: jest.fn(async () => null),
  execute: jest.fn(async () => 0)
}));
jest.mock('../backend/db', () => ({
  generateShopwareCorrelationId: jest.fn((prefix: string, id: string) => `${prefix}-${id}`)
}));
jest.mock('../backend/utils/write-guard', () => ({
  guardWrite: jest.fn(async () => true),
  guardWriteMany: jest.fn(async () => true)
}));

import { Readable } from 'stream';
import bulkDelete from '../backend/actions/bulk-delete-items';

function run(body: unknown, ctx: any): Promise<{ status: number; body: any }> {
  const req = new Readable({ read() {} });
  req.push(JSON.stringify(body));
  req.push(null);
  Object.assign(req, { url: '/api/items/bulk/delete', method: 'POST' });
  return new Promise((resolve) => {
    const res: any = {
      writeHead(status: number) { this.status = status; },
      end(chunk: string) { resolve({ status: this.status, body: JSON.parse(chunk) }); }
    };
    void bulkDelete.handle(req as any, res, ctx);
  });
}

function makeCtx(bulkRemove = jest.fn(async (ids: string[]) => ids.map((itemId) => ({ itemId, fromBoxId: 'B-2', before: 5, after: 4, clearedBox: false })))) {
  const items: Record<string, any> = {
    I1: { ItemUUID: 'I1', BoxID: 'B-1', Auf_Lager: 1, Einheit: 'Stk' },
    M1: { ItemUUID: 'M1', BoxID: 'B-2', Auf_Lager: 5, Einheit: 'Menge' }
  };
  return {
    getItem: jest.fn(async (id: string) => items[id] ?? null),
    deleteItem: jest.fn(async () => 1),
    logEvent: jest.fn(async () => undefined),
    enqueueShopwareSyncJob: jest.fn(async () => undefined),
    bulkRemoveItemStock: bulkRemove
  };
}

test('reason and note go to instance events and the bulk-unit removal', async () => {
  const ctx = makeCtx();
  const res = await run({ itemIds: ['I1', 'M1'], actor: 't', confirm: true, reason: 'disposed', note: 'defekt' }, ctx);
  expect(res.status).toBe(200);
  expect(res.body.removed).toBe(2);
  const event = (ctx.logEvent.mock.calls[0] as any[])[0];
  expect(event.Event).toBe('Removed');
  expect(JSON.parse(event.Meta)).toMatchObject({ reason: 'disposed', note: 'defekt' });
  expect(ctx.bulkRemoveItemStock).toHaveBeenCalledWith(['M1'], 't', { reason: 'disposed', note: 'defekt' });
  expect(res.body.items.map((i: any) => i.itemId)).toEqual(['I1', 'M1']);
});

test('"Falsch erfasst" logs instance deletes as Deleted', async () => {
  const ctx = makeCtx();
  await run({ itemIds: ['I1'], actor: 't', confirm: true, reason: 'wrong-entry' }, ctx);
  const event = (ctx.logEvent.mock.calls[0] as any[])[0];
  expect(event.Event).toBe('Deleted');
  expect(JSON.parse(event.Meta)).toMatchObject({ reason: 'wrong-entry' });
});

test('unknown reason is rejected', async () => {
  const ctx = makeCtx();
  const res = await run({ itemIds: ['I1'], actor: 't', confirm: true, reason: 'nope' }, ctx);
  expect(res.status).toBe(400);
  expect(ctx.deleteItem).not.toHaveBeenCalled();
});

test('a failing bulk-unit removal answers 500 instead of a premature 200', async () => {
  const ctx = makeCtx(jest.fn(async () => { throw new Error('db down'); }));
  const res = await run({ itemIds: ['M1'], actor: 't', confirm: true }, ctx);
  expect(res.status).toBe(500);
});
