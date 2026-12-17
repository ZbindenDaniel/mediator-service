/** @jest-environment jsdom */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockNavigate = jest.fn();
let mockSearch = '';

jest.mock('react-router-dom', () => ({
  useLocation: () => ({ state: null, pathname: '/scan', search: mockSearch }),
  useNavigate: () => mockNavigate,
}));
jest.mock('../../utils/logger', () => ({ logError: jest.fn(), logger: { info: jest.fn(), warn: jest.fn() } }));

import QrScannerPage from '../QrScannerPage';

const originalFetch = global.fetch;

function mockScanLog(body: unknown) {
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => body, text: async () => '' })) as any;
}

async function typeCode(code: string) {
  fireEvent.change(await screen.findByLabelText('Code lässt sich nicht scannen?'), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: 'Übernehmen' }));
}

beforeEach(() => {
  mockNavigate.mockReset();
  localStorage.clear();
  mockSearch = '';
});
afterEach(() => { global.fetch = originalFetch; });

describe('inventory due prompt on box scan', () => {
  it('asks before opening a due box; "Jetzt prüfen" starts Einscannen', async () => {
    mockScanLog({ ok: true, inventoryPending: true, lastInventoryDate: null, itemCount: 3 });
    render(<QrScannerPage />);
    await typeCode('B-010126-0001');

    expect(await screen.findByText('Inventur fällig: B-010126-0001')).toBeTruthy();
    expect(screen.getByText(/Noch nie geprüft\. 3 Artikel erfasst\./)).toBeTruthy();
    expect(mockNavigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Jetzt prüfen' }));
    expect(mockNavigate).toHaveBeenCalledWith('/placement/B-010126-0001?mode=items');
  });

  it('"Später" opens the box and silences the prompt for that box today', async () => {
    mockScanLog({ ok: true, inventoryPending: true, lastInventoryDate: '2025-01-01T00:00:00Z', itemCount: 1 });
    const { unmount } = render(<QrScannerPage />);
    await typeCode('B-010126-0002');
    fireEvent.click(await screen.findByRole('button', { name: 'Später' }));
    expect(mockNavigate).toHaveBeenCalledWith('/boxes/B-010126-0002');
    unmount();

    mockNavigate.mockReset();
    render(<QrScannerPage />);
    await typeCode('B-010126-0002');
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/boxes/B-010126-0002'));
    expect(screen.queryByText(/Inventur fällig:/)).toBeNull();
  });

  it('also prompts from the header scan button (NavigateToEntity callback)', async () => {
    mockSearch = '?returnTo=%2Fitems&callback=NavigateToEntity';
    mockScanLog({ ok: true, inventoryPending: true, lastInventoryDate: null, itemCount: 2 });
    render(<QrScannerPage />);
    await typeCode('S-A-1-01');
    expect(await screen.findByText('Inventur fällig: S-A-1-01')).toBeTruthy();
  });

  it('opens a box that is not due without asking', async () => {
    mockScanLog({ ok: true, inventoryPending: false, lastInventoryDate: '2026-12-01T00:00:00Z', itemCount: 2 });
    render(<QrScannerPage />);
    await typeCode('B-010126-0003');
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/boxes/B-010126-0003'));
    expect(screen.queryByText(/Inventur fällig:/)).toBeNull();
  });
});
