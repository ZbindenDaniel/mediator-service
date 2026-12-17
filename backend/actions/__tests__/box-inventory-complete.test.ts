import type { IncomingMessage, ServerResponse } from 'http';

jest.mock('../../db', () => ({
  markBoxInventoried: jest.fn(async () => 1),
}));

import action from '../box-inventory-complete';
import * as db from '../../db';

const mockMark = db.markBoxInventoried as jest.Mock;

function createMockResponse() {
  let statusCode: number | undefined;
  let body: any;
  const res = {
    writeHead: jest.fn((status: number) => { statusCode = status; return res; }),
    end: jest.fn((payload?: any) => { body = payload ? JSON.parse(payload) : undefined; })
  } as any;
  return { res: res as ServerResponse, getStatus: () => statusCode, getBody: () => body };
}

function makeRequest(url: string, method: string, body?: unknown): IncomingMessage {
  const payload = body !== undefined ? JSON.stringify(body) : '';
  const req: any = { url, method, headers: {} };
  req[Symbol.asyncIterator] = async function* () {
    if (payload) yield payload;
  };
  return req as IncomingMessage;
}

function makeCtx(overrides: Record<string, any> = {}) {
  return {
    getBox: jest.fn(async () => ({ BoxID: 'B-007' })),
    logEvent: jest.fn(async () => undefined),
    ...overrides,
  };
}

beforeEach(() => {
  mockMark.mockReset();
  mockMark.mockResolvedValue(1);
});

describe('box-inventory-complete action', () => {
  it('matches only POST /api/boxes/:id/inventory-complete', () => {
    expect(action.matches('/api/boxes/B-007/inventory-complete', 'POST')).toBe(true);
    expect(action.matches('/api/boxes/B-007/inventory-complete', 'GET')).toBe(false);
    expect(action.matches('/api/boxes/B-007', 'POST')).toBe(false);
  });

  it('stamps the box and logs a summary event', async () => {
    const ctx = makeCtx();
    const req = makeRequest('/api/boxes/B-007/inventory-complete', 'POST', {
      actor: 'alice',
      counts: { present: 3, movedIn: 1, removedStock: 1, clearedLocation: -2, bogus: 9 },
    });
    const { res, getStatus, getBody } = createMockResponse();

    await action.handle(req, res, ctx);

    expect(getStatus()).toBe(200);
    expect(getBody().counts).toEqual({ present: 3, movedIn: 1, removedStock: 1, clearedLocation: 0 });
    expect(mockMark).toHaveBeenCalledWith('B-007', expect.any(String));
    expect(ctx.logEvent).toHaveBeenCalledWith(expect.objectContaining({
      EntityType: 'Box', EntityId: 'B-007', Event: 'InventoryCompleted', Actor: 'alice',
    }));
  });

  it('returns 404 for an unknown box without stamping', async () => {
    const ctx = makeCtx({ getBox: jest.fn(async () => null) });
    const { res, getStatus } = createMockResponse();
    await action.handle(makeRequest('/api/boxes/B-404/inventory-complete', 'POST', { actor: 'a' }), res, ctx);
    expect(getStatus()).toBe(404);
    expect(mockMark).not.toHaveBeenCalled();
  });

  it('requires an actor', async () => {
    const ctx = makeCtx();
    const { res, getStatus } = createMockResponse();
    await action.handle(makeRequest('/api/boxes/B-007/inventory-complete', 'POST', {}), res, ctx);
    expect(getStatus()).toBe(400);
    expect(mockMark).not.toHaveBeenCalled();
  });
});
