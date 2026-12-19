/** @jest-environment jsdom */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockNavigate = jest.fn();
let mockLocationState: unknown = null;

jest.mock('react-router-dom', () => ({
  useParams: () => ({ targetId: 'B-042' }),
  useSearchParams: () => [new URLSearchParams('mode=items')],
  useLocation: () => ({ state: mockLocationState, pathname: '/placement/B-042', search: '?mode=items' }),
  useNavigate: () => mockNavigate,
}));
jest.mock('../../lib/user', () => ({ ensureUser: jest.fn(async () => 'tester') }));
jest.mock('../../utils/logger', () => ({ logError: jest.fn() }));

import PlacementScanView from '../PlacementScanView';

type Route = (url: string, init?: RequestInit) => { status?: number; body: unknown } | undefined;

function mockFetch(route: Route) {
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const hit = route(String(url), init) ?? { status: 404, body: {} };
    const status = hit.status ?? 200;
    return { ok: status < 400, status, json: async () => hit.body } as Response;
  }) as any;
}

const originalFetch = global.fetch;
beforeEach(() => {
  mockNavigate.mockReset();
  sessionStorage.clear();
  mockLocationState = null;
});
afterEach(() => { global.fetch = originalFetch; });

const boxItems = [
  { ItemUUID: 'I-1', BoxID: 'B-042', Artikel_Nummer: '000101', Artikelbeschreibung: 'Laptop', Auf_Lager: 1 },
  { ItemUUID: 'I-2', BoxID: 'B-042', Artikel_Nummer: '000102', Artikelbeschreibung: 'Netzteil', Auf_Lager: 1 },
  // shelf detail can include items of other boxes — must not appear in this box's checklist
  { ItemUUID: 'I-9', BoxID: 'B-999', Artikel_Nummer: '000199', Artikelbeschreibung: 'Fremd', Auf_Lager: 1 },
];

describe('closing checklist', () => {
  it('lists scanned and unscanned items, blocks closing until every open row is decided, then stamps the box', async () => {
    sessionStorage.setItem('placement:scanned:B-042', JSON.stringify(['I-1']));
    // a mount with a qrReturn is a scan-loop return, so the session is kept
    mockLocationState = { qrReturn: { intent: 'placement-scan', finish: true } };
    const posts: Array<{ url: string; body: any }> = [];
    mockFetch((url, init) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        return { body: { ok: true } };
      }
      if (url === '/api/boxes/B-042') return { body: { items: boxItems } };
      return undefined;
    });

    render(<PlacementScanView />);

    await screen.findByText(/Inventur abschliessen/);
    expect(screen.getByText(/000101 · Laptop/)).toBeTruthy();
    expect(screen.getByText(/000102 · Netzteil/)).toBeTruthy();
    expect(screen.queryByText(/Fremd/)).toBeNull();
    const close = screen.getByRole('button', { name: 'Inventur abschliessen' }) as HTMLButtonElement;
    expect(close.disabled).toBe(true);

    // mark the unscanned Netzteil as present by hand
    fireEvent.click(screen.getAllByRole('button', { name: 'Vorhanden' }).slice(-1)[0]);
    await waitFor(() => expect(close.disabled).toBe(false));
    expect(JSON.parse(sessionStorage.getItem('placement:scanned:B-042') || '[]')).toContain('I-2');

    fireEvent.click(close);
    await waitFor(() => expect(posts.some((p) => p.url.endsWith('/inventory-complete'))).toBe(true));
    const complete = posts.find((p) => p.url === '/api/boxes/B-042/inventory-complete')!;
    expect(complete.body.counts).toEqual({ present: 2, movedIn: 0, removedStock: 0, clearedLocation: 0 });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/boxes/B-042', { replace: true }));
    expect(sessionStorage.getItem('placement:scanned:B-042')).toBeNull();
  });

  it('resolves a missing item and counts it in the summary', async () => {
    mockLocationState = { qrReturn: { intent: 'placement-scan', finish: true } };
    const posts: string[] = [];
    mockFetch((url, init) => {
      if (init?.method === 'POST') { posts.push(url); return { body: { ok: true } }; }
      if (url === '/api/boxes/B-042') return { body: { items: boxItems.slice(0, 1) } };
      return undefined;
    });

    render(<PlacementScanView />);
    // [0] is the "Alle offenen" bulk button, [1] the row's own
    fireEvent.click((await screen.findAllByRole('button', { name: 'Fehlt – Standort entfernen' }))[1]);
    await screen.findByText(/fehlt — Standort entfernt/);
    expect(posts).toContain('/api/items/I-1/clear-location');

    fireEvent.click(screen.getByRole('button', { name: 'Inventur abschliessen' }));
    await waitFor(() => expect(posts).toContain('/api/boxes/B-042/inventory-complete'));
  });
});

it('sends Entnahme reason "lost" when a missing item\'s stock is removed', async () => {
  mockLocationState = { qrReturn: { intent: 'placement-scan', finish: true } };
  const posts: Array<{ url: string; body: any }> = [];
  mockFetch((url, init) => {
    if (init?.method === 'POST') { posts.push({ url, body: JSON.parse(String(init.body)) }); return { body: { ok: true } }; }
    if (url === '/api/boxes/B-042') return { body: { items: boxItems.slice(0, 1) } };
    return undefined;
  });
  render(<PlacementScanView />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Fehlt – Bestand entfernen' }))[1]);
  await screen.findByText(/fehlt — Bestand entfernt/);
  expect(posts.find((p) => p.url === '/api/items/I-1/remove')?.body).toEqual(
    expect.objectContaining({ actor: 'tester', reason: 'lost' })
  );
});

describe('manual Artikelnummer entry', () => {
  it('confirms an unscanned instance already recorded in this box', async () => {
    mockLocationState = { qrReturn: { intent: 'placement-scan', id: '000101', artikelNummer: '000101', nonce: 1 } };
    mockFetch((url) => {
      if (url === '/api/items/000101') {
        return { body: { item: { Artikelbeschreibung: 'Laptop' }, instances: [
          { ItemUUID: 'I-5', BoxID: 'B-777' },
          { ItemUUID: 'I-1', BoxID: 'B-042' },
        ] } };
      }
      return undefined;
    });

    render(<PlacementScanView />);
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(
      expect.stringContaining('/scan?returnTo='),
      { state: { notice: '✓ 000101 · Laptop bestätigt' } }
    ));
    expect(JSON.parse(sessionStorage.getItem('placement:scanned:B-042') || '[]')).toEqual(['I-1']);
  });

  it('offers a pick list when several instances are elsewhere', async () => {
    mockLocationState = { qrReturn: { intent: 'placement-scan', id: '000101', artikelNummer: '000101', nonce: 2 } };
    mockFetch((url) => {
      if (url === '/api/items/000101') {
        return { body: { item: {}, instances: [
          { ItemUUID: 'I-5', BoxID: 'B-777' },
          { ItemUUID: 'I-6', BoxID: null },
        ] } };
      }
      return undefined;
    });

    render(<PlacementScanView />);
    expect(await screen.findByRole('button', { name: 'Aus B-777 hierher verschieben' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Aus kein Behälter hierher verschieben' })).toBeTruthy();
  });
});
