import type { IncomingMessage, ServerResponse } from 'http';
import action from '../list-boxes';
import { resetFeaturesCache } from '../../lib/features';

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

function createRequest(url: string): IncomingMessage {
  return { url, method: 'GET' } as IncomingMessage;
}

describe('list-boxes action', () => {
  it('matches list boxes route', () => {
    expect(action.matches('/api/boxes', 'GET')).toBe(true);
  });

  it('returns shelf boxes when type filter is used', async () => {
    const ctx = {
      listBoxes: {
        all: jest.fn(() => []),
        byType: jest.fn(() => [
          { BoxID: 'S-01-02-0003', LocationId: null, ItemCount: 5, TotalWeightKg: 12.5 },
          { BoxID: 'S-01-02-0001', LocationId: null, ItemCount: 0, TotalWeightKg: 0 }
        ])
      }
    };

    const req = createRequest('/api/boxes?type=S');
    const { res, getStatus, getBody } = createMockResponse();

    try {
      await action.handle(req, res, ctx);
    } catch (error) {
      console.error('[list-boxes.test] handle failed', { error });
      throw error;
    }

    const body = getBody();
    expect(getStatus()).toBe(200);
    expect(body.boxes).toHaveLength(2);
    expect(body.boxes[0]).toEqual(expect.objectContaining({ BoxID: 'S-01-02-0003', ItemCount: 5, TotalWeightKg: 12.5 }));
  });
});

describe('list-boxes inventory cycle', () => {
  const now = Date.now();
  const daysAgo = (d: number) => new Date(now - d * 24 * 60 * 60 * 1000).toISOString();
  const rows = [
    { BoxID: 'B-NEVER', ItemCount: 2, LastInventoryDate: null },
    { BoxID: 'B-OLD', ItemCount: 1, LastInventoryDate: daysAgo(40) },
    { BoxID: 'B-FRESH', ItemCount: 1, LastInventoryDate: daysAgo(5) },
    { BoxID: 'B-EMPTY', ItemCount: 0, LastInventoryDate: null },
  ];

  async function run(url: string, cycleDays: number) {
    const { res, getStatus, getBody } = (function () {
      let statusCode: number | undefined;
      let body: any;
      const r: any = {
        writeHead: jest.fn((s: number) => { statusCode = s; return r; }),
        end: jest.fn((p?: any) => { body = p ? JSON.parse(p) : undefined; }),
      };
      return { res: r as ServerResponse, getStatus: () => statusCode, getBody: () => body };
    })();
    const ctx = { inventoryCycleDays: cycleDays, listBoxes: { all: jest.fn(async () => rows), byType: jest.fn(async () => []) } };
    await action.handle({ url, method: 'GET' } as IncomingMessage, res, ctx);
    return { status: getStatus(), body: getBody() };
  }

  it('flags never-checked and overdue non-empty boxes as pending', async () => {
    const { status, body } = await run('/api/boxes', 30);
    expect(status).toBe(200);
    const pending = Object.fromEntries(body.boxes.map((b: any) => [b.BoxID, b.InventoryPending]));
    expect(pending).toEqual({ 'B-NEVER': true, 'B-OLD': true, 'B-FRESH': false, 'B-EMPTY': false });
    expect(body.inventoryCycleDays).toBe(30);
  });

  it('filters to pending boxes with inventoryPending=true', async () => {
    const { body } = await run('/api/boxes?inventoryPending=true', 30);
    expect(body.boxes.map((b: any) => b.BoxID)).toEqual(['B-NEVER', 'B-OLD']);
  });

  it('treats a cycle of 0 as always due (except empty boxes)', async () => {
    const { body } = await run('/api/boxes?inventoryPending=true', 0);
    expect(body.boxes.map((b: any) => b.BoxID)).toEqual(['B-NEVER', 'B-OLD', 'B-FRESH']);
  });
});

describe('list-boxes with the inventory feature off', () => {
  it('never reports a box as due', async () => {
    process.env.FEATURES = '{"inventory": false}';
    resetFeaturesCache();
    try {
      const { res, getBody } = createMockResponse();
      const rows = [{ BoxID: 'B-NEVER', ItemCount: 2, LastInventoryDate: null }];
      await action.handle(createRequest('/api/boxes'), res, { listBoxes: { all: () => rows } });
      expect(getBody().boxes[0].InventoryPending).toBe(false);
    } finally {
      delete process.env.FEATURES;
      resetFeaturesCache();
    }
  });
});
