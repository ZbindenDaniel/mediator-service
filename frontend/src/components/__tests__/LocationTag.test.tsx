/** @jest-environment jsdom */

import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import LocationTag from '../LocationTag';

function mockFetch(routes: Record<string, unknown>) {
  return jest.fn(async (path: string) => {
    if (path in routes) {
      return { ok: true, status: 200, json: async () => routes[path] };
    }
    return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
  });
}

// it.failing: these reproduce the open "(nicht gesetzt)" bug (todo.md); drop .failing once LocationTag is fixed.
describe('LocationTag', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it.failing('uses the shelf label the list row already carries instead of fetching the box', async () => {
    const fetchMock = mockFetch({});
    global.fetch = fetchMock as unknown as typeof fetch;
    render(
      <LocationTag item={{ ItemUUID: 'I-1', BoxID: 'B-000001', Location: null, ShelfLabel: 'Regal A' }} />
    );
    expect(await screen.findByText('Regal A')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Unlabelled shelf: the SQL fallback (box Label) yields nothing, so Location arrives empty.
  it.failing('shows the shelf itself for an item placed directly on an unlabelled shelf', async () => {
    global.fetch = mockFetch({
      '/api/boxes/S-A-1-01': { box: { BoxID: 'S-A-1-01', LocationId: null, Label: null } }
    }) as unknown as typeof fetch;
    render(<LocationTag item={{ ItemUUID: 'I-2', BoxID: 'S-A-1-01', Location: null, ShelfLabel: null }} />);
    await waitFor(() => expect(screen.queryByText('…')).toBeNull());
    expect(screen.queryByText('(nicht gesetzt)')).toBeNull();
  });
});
