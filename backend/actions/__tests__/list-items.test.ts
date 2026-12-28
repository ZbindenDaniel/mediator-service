import type { IncomingMessage, ServerResponse } from 'http';
import action from '../list-items';
import { loadPartNumbers } from '../../lib/part-numbers';

jest.mock('../../lib/part-numbers', () => ({ loadPartNumbers: jest.fn(async () => new Map()) }));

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

describe('list-items action', () => {
  it('matches list items route', () => {
    expect(action.matches('/api/items', 'GET')).toBe(true);
  });

  it('returns grouped and raw item data', async () => {
    const ctx = {
      listItemsWithFilters: jest.fn(async () => [
        {
          ItemUUID: 'I-ABC-0001',
          Artikel_Nummer: 'ABC',
          Quality: 1,
          BoxID: 'BOX-1',
          Location: null
        }
      ]),
      listItemReferencesWithFilters: jest.fn(async () => [])
    };

    const req = createRequest('/api/items?search=widget');
    const { res, getStatus, getBody } = createMockResponse();

    try {
      await action.handle(req, res, ctx);
    } catch (error) {
      console.error('[list-items.test] handle failed', { error });
      throw error;
    }

    const body = getBody();
    expect(getStatus()).toBe(200);
    expect(body.items).toHaveLength(1);
    expect(body.groupedItems).toHaveLength(1);
    expect(body.groupedItems[0]).toEqual(
      expect.objectContaining({
        Artikel_Nummer: 'ABC',
        Quality: 1,
        BoxID: 'BOX-1',
        count: 1,
        representativeItemId: 'I-ABC-0001'
      })
    );
  });

  it('adds the numbers of the parts inside a device, and still lists it when they fail to load', async () => {
    const ctx = {
      listItemsWithFilters: jest.fn(async () => [{ ItemUUID: 'I-1', Artikel_Nummer: '1' }, { ItemUUID: 'I-2', Artikel_Nummer: '2' }]),
      listItemReferencesWithFilters: jest.fn(async () => [])
    };
    const load = async () => {
      const { res, getStatus, getBody } = createMockResponse();
      await action.handle(createRequest('/api/items'), res, ctx);
      expect(getStatus()).toBe(200);
      return getBody().items.map((i: any) => i.PartNumbers);
    };
    (loadPartNumbers as jest.Mock).mockResolvedValueOnce(new Map([['I-1', ['01AV431']]]));
    expect(await load()).toEqual([['01AV431'], undefined]);
    (loadPartNumbers as jest.Mock).mockRejectedValueOnce(new Error('db'));
    expect(await load()).toEqual([undefined, undefined]);
  });

  it('passes multiple agenticStatus params through as an array', async () => {
    const ctx = {
      listItemsWithFilters: jest.fn(async () => []),
      listItemReferencesWithFilters: jest.fn(async () => [])
    };
    const req = createRequest('/api/items?agenticStatus=queued&agenticStatus=running');
    const { res } = createMockResponse();

    await action.handle(req, res, ctx);

    expect(ctx.listItemsWithFilters).toHaveBeenCalledWith(
      expect.objectContaining({ agenticStatuses: ['queued', 'running'] })
    );
  });

  it('treats an absent agenticStatus param as no filter (null)', async () => {
    const ctx = {
      listItemsWithFilters: jest.fn(async () => []),
      listItemReferencesWithFilters: jest.fn(async () => [])
    };
    const req = createRequest('/api/items?search=widget');
    const { res } = createMockResponse();

    await action.handle(req, res, ctx);

    expect(ctx.listItemsWithFilters).toHaveBeenCalledWith(
      expect.objectContaining({ agenticStatuses: null })
    );
  });

  it('maps the empty-selection sentinel to an empty array (match nothing)', async () => {
    const ctx = {
      listItemsWithFilters: jest.fn(async () => []),
      listItemReferencesWithFilters: jest.fn(async () => [])
    };
    const req = createRequest('/api/items?agenticStatus=__none__');
    const { res } = createMockResponse();

    await action.handle(req, res, ctx);

    expect(ctx.listItemsWithFilters).toHaveBeenCalledWith(
      expect.objectContaining({ agenticStatuses: [] })
    );
  });
});
