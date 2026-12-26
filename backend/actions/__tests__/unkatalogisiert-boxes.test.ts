import type { IncomingMessage, ServerResponse } from 'http';

// Unkatalogisiert (U-) boxes: plain boxes whose contents are the Notes text (storage #1122).
const clientQuery = jest.fn(async (..._args: unknown[]) => ({ rows: [], rowCount: 1 }));
jest.mock('../../db-client', () => ({
  withTransaction: jest.fn(async (fn: (client: any) => Promise<any>) => fn({ query: clientQuery })),
  queryOne: jest.fn(async () => null),
}));

import createBox from '../create-box';
import moveBox from '../move-box';
import moveItem from '../move-item';
import bulkMove from '../bulk-move-items';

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

describe('create-box type=unkatalogisiert', () => {
  function ctx() {
    return {
      getMaxBoxId: jest.fn(async () => 'U-010126-0007'),
      getBox: jest.fn(async () => null),
      runUpsertBox: jest.fn(async () => true),
      logEvent: jest.fn(async () => undefined),
    };
  }

  it('allocates the next U- id from its own sequence and stores the contents as Notes', async () => {
    const c = ctx();
    const { res, getStatus, getBody } = createMockResponse();
    await createBox.handle(makeRequest('/api/boxes', { type: 'unkatalogisiert', actor: 'tester', notes: '  5 Netzteile  ' }), res, c);
    expect(getStatus()).toBe(200);
    expect(c.getMaxBoxId).toHaveBeenCalledWith('U');
    expect(getBody().id).toMatch(/^U-\d{6}-0008$/);
    expect(c.runUpsertBox).toHaveBeenCalledWith(expect.objectContaining({ Notes: '5 Netzteile', LocationId: null }));
  });

  it('requires a contents text', async () => {
    const c = ctx();
    const { res, getStatus } = createMockResponse();
    await createBox.handle(makeRequest('/api/boxes', { type: 'unkatalogisiert', actor: 'tester', notes: '  ' }), res, c);
    expect(getStatus()).toBe(400);
    expect(c.runUpsertBox).not.toHaveBeenCalled();
  });

  it('keeps plain boxes on the B- sequence', async () => {
    const c = ctx();
    c.getMaxBoxId.mockResolvedValueOnce('B-010126-0002');
    const { res, getBody } = createMockResponse();
    await createBox.handle(makeRequest('/api/boxes', { actor: 'tester' }), res, c);
    expect(c.getMaxBoxId).toHaveBeenCalledWith('B');
    expect(getBody().id).toMatch(/^B-\d{6}-0003$/);
  });
});

describe('move-box with unkatalogisiert boxes', () => {
  const boxCtx = (box: object) => ({ getBox: jest.fn(async () => box), logEvent: jest.fn() });
  const boxUpdate = () => clientQuery.mock.calls.find(([sql]) => String(sql).startsWith('UPDATE boxes'));

  it('keeps the Notes when a move sends only the location', async () => {
    const ctx = boxCtx({ BoxID: 'U-010126-0001', LocationId: null, Notes: '5 Netzteile' });
    const { res, getStatus } = createMockResponse();
    await moveBox.handle(makeRequest('/api/boxes/U-010126-0001/move', { actor: 'tester', LocationId: 'S-A-1-01' }), res, ctx);
    expect(getStatus()).toBe(200);
    expect(boxUpdate()![1]).toContain('5 Netzteile');
  });

  it('keeps the Notes on a photo-only update', async () => {
    const ctx = boxCtx({ BoxID: 'B-010126-0001', LocationId: 'S-A-1-01', Notes: 'Kabel' });
    const { res, getStatus } = createMockResponse();
    await moveBox.handle(makeRequest('/api/boxes/B-010126-0001/move', { actor: 'tester', color: '#aabbcc' }), res, ctx);
    expect(getStatus()).toBe(200);
    expect(boxUpdate()![1]).toContain('Kabel');
  });

  it('still clears the Notes when an empty notes field is sent', async () => {
    const ctx = boxCtx({ BoxID: 'B-010126-0001', LocationId: 'S-A-1-01', Notes: 'Kabel' });
    const { res } = createMockResponse();
    await moveBox.handle(makeRequest('/api/boxes/B-010126-0001/move', { actor: 'tester', notes: '' }), res, ctx);
    expect(boxUpdate()![1]).not.toContain('Kabel');
  });

  it('only puts U- boxes onto shelves', async () => {
    const ctx = boxCtx({ BoxID: 'U-010126-0001', LocationId: null, Notes: 'x' });
    const { res, getStatus } = createMockResponse();
    await moveBox.handle(makeRequest('/api/boxes/U-010126-0001/move', { actor: 'tester', LocationId: 'B-010126-0001' }), res, ctx);
    expect(getStatus()).toBe(400);
  });

  it('puts nothing into a U- box', async () => {
    const ctx = boxCtx({ BoxID: 'B-010126-0001', LocationId: null });
    const { res, getStatus } = createMockResponse();
    await moveBox.handle(makeRequest('/api/boxes/B-010126-0001/move', { actor: 'tester', LocationId: 'U-010126-0001' }), res, ctx);
    expect(getStatus()).toBe(400);
  });
});

describe('items into unkatalogisiert boxes', () => {
  it('move-item refuses a U- destination', async () => {
    const ctx = { getBox: jest.fn(), getItem: jest.fn(async () => ({ ItemUUID: 'I-1', BoxID: 'B-1' })), logEvent: jest.fn() };
    const { res, getStatus } = createMockResponse();
    await moveItem.handle(makeRequest('/api/items/I-1/move', { actor: 'tester', toBoxId: 'U-010126-0001' }), res, ctx);
    expect(getStatus()).toBe(400);
    expect(ctx.getBox).not.toHaveBeenCalled();
  });

  it('bulk move refuses a U- destination', async () => {
    const ctx = { getBox: jest.fn(), getItem: jest.fn(async (id: string) => ({ ItemUUID: id })), bulkMoveItems: jest.fn(), logEvent: jest.fn() };
    const { res, getStatus } = createMockResponse();
    await bulkMove.handle(makeRequest('/api/items/bulk/move', { itemIds: ['I-1'], toBoxId: 'U-010126-0001', actor: 'tester', confirm: true }), res, ctx);
    expect(getStatus()).toBe(400);
    expect(ctx.bulkMoveItems).not.toHaveBeenCalled();
  });
});
