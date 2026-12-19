import type { IncomingMessage, ServerResponse } from 'http';

// Items' "Location" is a denormalized copy of their box's shelf; these cover the two paths that let it drift.
const clientQuery = jest.fn(async (..._args: unknown[]) => ({ rows: [], rowCount: 2 }));
jest.mock('../../db-client', () => ({
  withTransaction: jest.fn(async (fn: (client: any) => Promise<any>) => fn({ query: clientQuery })),
  queryOne: jest.fn(async () => null),
}));

import bulkMove from '../bulk-move-items';
import moveBox from '../move-box';

function createMockResponse() {
  let statusCode: number | undefined;
  let body: any;
  const res = {
    writeHead: jest.fn((status: number) => { statusCode = status; return res; }),
    end: jest.fn((payload?: any) => { body = payload ? JSON.parse(payload) : undefined; })
  } as any;
  return { res: res as ServerResponse, getStatus: () => statusCode, getBody: () => body };
}

function makeRequest(url: string, body: unknown): IncomingMessage {
  const payload = JSON.stringify(body);
  const req: any = { url, method: 'POST', headers: {} };
  req[Symbol.asyncIterator] = async function* () { yield payload; };
  return req as IncomingMessage;
}

beforeEach(() => clientQuery.mockClear());

describe('bulk-move-items location', () => {
  function ctxFor(destBox: object) {
    return {
      getBox: jest.fn(async () => destBox),
      getItem: jest.fn(async (id: string) => ({ ItemUUID: id })),
      bulkMoveItems: jest.fn(async (ids: string[]) => ids.map((itemId) => ({ itemId }))),
      logEvent: jest.fn(),
    };
  }

  it('stores the destination box shelf as the item location', async () => {
    const ctx = ctxFor({ BoxID: 'B-1', LocationId: 'S-A-1-01', Label: 'Regal A' });
    const { res, getStatus, getBody } = createMockResponse();
    await bulkMove.handle(makeRequest('/api/items/bulk/move', { itemIds: ['I-1'], toBoxId: 'B-1', actor: 'tester', confirm: true }), res, ctx);
    expect(getStatus()).toBe(200);
    expect(ctx.bulkMoveItems).toHaveBeenCalledWith(['I-1'], 'B-1', 'tester', 'S-A-1-01');
    expect(getBody().location).toBe('S-A-1-01');
  });

  it('stores null when moving straight onto a shelf (SQL falls back to the shelf label)', async () => {
    const ctx = ctxFor({ BoxID: 'S-A-1-01', LocationId: null, Label: 'Regal A' });
    const { res, getStatus } = createMockResponse();
    await bulkMove.handle(makeRequest('/api/items/bulk/move', { itemIds: ['I-1'], toBoxId: 'S-A-1-01', actor: 'tester', confirm: true }), res, ctx);
    expect(getStatus()).toBe(200);
    expect(ctx.bulkMoveItems).toHaveBeenCalledWith(['I-1'], 'S-A-1-01', 'tester', null);
  });
});

describe('move-box item location sync', () => {
  it('updates contained items to the new shelf', async () => {
    const ctx = {
      getBox: jest.fn(async () => ({ BoxID: 'B-1', LocationId: 'S-A-1-01', Label: 'Regal A' })),
      logEvent: jest.fn(),
    };
    const { res, getStatus } = createMockResponse();
    await moveBox.handle(makeRequest('/api/boxes/B-1/move', { actor: 'tester', LocationId: 'S-B-2-03' }), res, ctx);
    expect(getStatus()).toBe(200);
    const itemUpdate = clientQuery.mock.calls.find(([sql]) => String(sql).startsWith('UPDATE items'));
    expect(itemUpdate).toBeDefined();
    expect(itemUpdate![1]).toEqual(['S-B-2-03', 'B-1']);
  });
});
