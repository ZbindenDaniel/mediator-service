import type { IncomingMessage, ServerResponse } from 'http';
import action from '../qr-scan';

function createMockResponse() {
  let statusCode: number | undefined;
  let body: any;
  const res: Partial<ServerResponse> & { writeHead: jest.Mock; end: jest.Mock } = {
    writeHead: jest.fn((status: number) => {
      statusCode = status;
      return res;
    }),
    end: jest.fn((payload?: any) => {
      body = payload ? JSON.parse(payload) : undefined;
    })
  } as any;

  return {
    res: res as ServerResponse,
    getStatus: () => statusCode,
    getBody: () => body
  };
}

function createJsonRequest(url: string, body: unknown): IncomingMessage {
  const payload = JSON.stringify(body);
  return {
    url,
    method: 'POST',
    headers: { 'user-agent': 'jest' },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(payload);
    }
  } as IncomingMessage;
}

describe('qr-scan action', () => {
  it('matches QR scan log route', () => {
    expect(action.matches('/api/qr-scan/log', 'POST')).toBe(true);
  });

  it('logs QR scan events', async () => {
    const ctx = {
      logEvent: jest.fn()
    };

    const req = createJsonRequest('/api/qr-scan/log', {
      actor: 'Scanner',
      payload: { id: 'BOX-1', label: 'Shelf' }
    });
    const { res, getStatus, getBody } = createMockResponse();

    try {
      await action.handle(req, res, ctx);
    } catch (error) {
      console.error('[qr-scan.test] handle failed', { error });
      throw error;
    }

    expect(getStatus()).toBe(200);
    expect(getBody()).toEqual({ ok: true });
  });
});

describe('qr-scan passive inventory trigger', () => {
  async function scan(id: string, ctx: Record<string, unknown>) {
    const { res, getStatus, getBody } = createMockResponse();
    await action.handle(createJsonRequest('/api/qr-scan/log', { payload: { id } }), res, ctx);
    return { status: getStatus(), body: getBody() };
  }

  it('flags a never-checked box with items as pending', async () => {
    const ctx = {
      inventoryCycleDays: 180,
      getBox: jest.fn(async () => ({ BoxID: 'B-1', LastInventoryDate: null })),
      itemsByBox: jest.fn(async () => [{ BoxID: 'B-1' }, { BoxID: 'B-1' }]),
    };
    const { status, body } = await scan('B-1', ctx);
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, inventoryPending: true, lastInventoryDate: null, itemCount: 2 });
  });

  it('does not flag a recently checked box', async () => {
    const ctx = {
      inventoryCycleDays: 180,
      getBox: jest.fn(async () => ({ BoxID: 'B-1', LastInventoryDate: new Date().toISOString() })),
      itemsByBox: jest.fn(async () => [{ BoxID: 'B-1' }]),
    };
    const { body } = await scan('B-1', ctx);
    expect(body.inventoryPending).toBe(false);
  });

  it('skips the lookup for item codes and survives a lookup failure', async () => {
    const getBox = jest.fn(async () => { throw new Error('db down'); });
    const ctx = { getBox, itemsByBox: jest.fn() };
    expect((await scan('I-1', ctx)).body).toEqual({ ok: true });
    expect(getBox).not.toHaveBeenCalled();
    expect((await scan('B-1', ctx)).body).toEqual({ ok: true });
  });
});
