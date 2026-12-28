/** @jest-environment jsdom */

import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const PRESENCE = ['Vorhanden', 'Nicht vorhanden', 'Nicht vorgesehen', 'Fest verbaut'];
const presence = (id: string) => ({ id, type: 'select', question: `${id}?`, values: PRESENCE });

jest.mock('../../lib/contractsApi', () => ({
  fetchQualityContract: jest.fn(async (key: string | number) => {
    if (key === 'general') return { version: 1, scale: { Gut: 0.7, Defekt: 0 }, questions: [] };
    if (key === 2132) return { version: 1, questions: [{ id: 'part_condition', type: 'select', question: 'Zustand des Teils?', values: ['Gut', 'Defekt'], weight: 3 }] };
    if (key === 201) return { version: 1, questions: [{ id: 'battery_health', type: 'select', question: 'Akkuzustand?', values: ['Gut', 'Schwach'], states: { Gut: 1, Schwach: 0.5 }, weight: 2, refinedBy: ['battery'] }] };
    return null;
  }),
  fetchAssemblyContract: jest.fn(async (code: number) => (code === 201
    ? { version: 1, subCategory: 201, parts: [{ key: 'battery', label: 'Akku', targetSubcategory: 2132, weight: 5, question: { id: 'part_battery', type: 'select', question: 'part_battery?', values: ['Vorhanden', 'Nicht vorhanden', 'Nicht vorgesehen', 'Fest verbaut'] } }] }
    : null)),
}));
jest.mock('../../lib/user', () => ({ ensureUser: jest.fn(async () => 'alice'), getUser: jest.fn(() => 'alice') }));

import EinzelteilePage from '../einzelteile/EinzelteilePage';

type Call = { url: string; method: string; body: any };
let calls: Call[] = [];
let tree: any;

function laptop() {
  return {
    itemUUID: 'L1', artikelNummer: '104523', label: 'ThinkPad T480', subCategory: 201, boxId: null,
    assessed: true, scoreMin: 0.7, scoreMax: 0.8, quality: 4,
    assembly: {
      steps: [{ key: 'bottom', label: 'Akku & Bodenabdeckung' }],
      slots: [
        { part: { key: 'battery', label: 'Akku', targetSubcategory: 2132, weight: 5, step: 'bottom', question: presence('part_battery') }, answer: null, specAnswer: null, items: [] },
        { part: { key: 'drive_2', label: '2. Laufwerk', targetSubcategory: 2130, weight: 2, step: 'bottom', default: 'Nicht vorgesehen', question: presence('part_drive_2') }, answer: null, specAnswer: null, items: [] },
      ],
    },
  };
}

beforeEach(() => {
  calls = [];
  tree = laptop();
  window.localStorage.clear();
  window.matchMedia = jest.fn(() => ({ matches: true })) as any;
  (global as any).fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const json = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data });
    if (url === '/api/items/L1/parts-tree') return json({ tree });
    if (url === '/api/items/L1') return json({ permissions: { canEditItem: true } });
    if (url.endsWith('/spare-parts/component')) return json({ itemUUID: 'C-104523-2132-0001', subCategory: 2132 }, 201);
    if (url.endsWith('/quality-review/answers')) return json({ id: 1 });
    if (url.endsWith('/quality-review') && method === 'POST') return json({ id: 2 });
    if (url.endsWith('/quality-review')) return json({ responses: {} });
    if (url.endsWith('/spare-parts')) return json({ spareParts: [] });
    return json({}, 404);
  });
});

function renderPage(path = '/items/L1/einzelteile') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/items/:itemId/einzelteile" element={<EinzelteilePage />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('Einzelteile page', () => {
  it('shows work steps, marks an unconfirmed default, and saves presence per click', async () => {
    renderPage();
    expect(await screen.findByText('1 · Akku & Bodenabdeckung')).toBeTruthy();
    // The default counts as answered for progress (1 of 2) and is shown as not yet confirmed.
    expect(screen.getByText('1/2')).toBeTruthy();
    expect(document.querySelector('.ptree__chip--default')?.textContent).toBe('– n. v.');

    const batteryChips = screen.getByRole('group', { name: 'part_battery?' });
    await act(async () => { fireEvent.click(batteryChips.querySelector('button:nth-child(2)')!); });
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect(patch.url).toBe('/api/items/L1/quality-review/answers');
    expect(patch.body).toEqual({ reviewed_by: 'alice', answers: { part_battery: 'Nicht vorhanden' } });
  });

  it('has the device as tree root, a close button and only a "Speichern" action', async () => {
    renderPage();
    const root = await screen.findByRole('button', { name: /ThinkPad T480.*Gerät · L1/ });
    expect(root.closest('.ptree__row--selected')).toBeTruthy(); // the device is selected by default
    expect(screen.getByRole('button', { name: '✕ Schliessen' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Speichern' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Verwerfen' })).toBeNull();
  });

  it('assessing a not yet catalogued part creates it, marks it present and sends only its own answers', async () => {
    renderPage('/items/L1/einzelteile?node=L1~battery');
    expect(await screen.findByText('noch nicht erfasst — wird beim Speichern angelegt')).toBeTruthy();
    const select = (await screen.findByText(/Zustand des Teils\?/)).closest('.row')!.querySelector('select')!;
    fireEvent.change(select, { target: { value: 'Gut' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Speichern' })); });

    await waitFor(() => expect(calls.some((c) => c.url === '/api/items/C-104523-2132-0001/quality-review' && c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.url.endsWith('/spare-parts/component'))!.body).toEqual({ actor: 'alice', slotKey: 'battery' });
    expect(calls.find((c) => c.method === 'PATCH')!.body.answers).toEqual({ part_battery: 'Vorhanden' });
    const review = calls.find((c) => c.url === '/api/items/C-104523-2132-0001/quality-review' && c.method === 'POST')!;
    expect(review.body.answers).toEqual({ part_condition: 'Gut' });
  });

  it('a part cannot be saved before its Zustand is chosen', async () => {
    renderPage('/items/L1/einzelteile?node=L1~battery');
    const select = (await screen.findByText(/Zustand des Teils\?/)).closest('.row')!.querySelector('select')!;
    const save = screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.getByText('Zum Speichern bitte noch angeben: Zustand des Teils.')).toBeTruthy();
    fireEvent.change(select, { target: { value: 'Defekt' } });
    expect(save.disabled).toBe(false);
  });

  it('hides parts that do not apply on demand and remembers it', async () => {
    const first = renderPage();
    const toggle = await screen.findByRole('checkbox', { name: /n\. v\..*\(1\)/ });
    expect(screen.getByText('2. Laufwerk')).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByText('2. Laufwerk')).toBeNull();
    expect(screen.getByText('1/2')).toBeTruthy();
    first.unmount();
    renderPage();
    expect(await screen.findByText('Akku')).toBeTruthy();
    expect(screen.queryByText('2. Laufwerk')).toBeNull();
  });

  it('shows the stored note again and sends it back on the next save', async () => {
    const fetchMock = (global as any).fetch as jest.Mock;
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => (url === '/api/items/L1/quality-review' && !init
      ? { ok: true, status: 200, json: async () => ({ responses: {}, notes: 'Kratzer am Deckel' }) }
      : base(url, init)));
    renderPage();
    expect(await screen.findByDisplayValue('Kratzer am Deckel')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Speichern' })); });
    expect(calls.find((c) => c.url === '/api/items/L1/quality-review' && c.method === 'POST')!.body.notes).toBe('Kratzer am Deckel');
  });

  describe('with an assessed battery in the device', () => {
    const battery = (answer: string | null) => {
      tree.assembly.slots[0] = {
        ...tree.assembly.slots[0],
        answer,
        items: [{ itemUUID: 'C-104523-2132-0001', artikelNummer: null, label: 'Akku', subCategory: 2132, boxId: null, assessed: true, scoreMin: 0.9, scoreMax: 0.9, quality: 5, assembly: null }],
      };
    };

    it('locks the device question the battery now stands for', async () => {
      battery('Vorhanden');
      renderPage();
      expect(await screen.findByText(/ersetzt durch die Bewertung von Akku/)).toBeTruthy();
      expect(screen.queryByRole('combobox', { name: /Akkuzustand/ })).toBeNull();
    });

    it('takes a part out through remove-from-device, with a new article carrying the FRU', async () => {
      battery('Vorhanden');
      const fetchMock = (global as any).fetch as jest.Mock;
      const base = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => (url === '/api/items/C-104523-2132-0001/quality-review' && !init
        ? { ok: true, status: 200, json: async () => ({ responses: { part_fru: '01AV431' } }) }
        : url.endsWith('/remove-from-device') ? (calls.push({ url, method: 'POST', body: JSON.parse(String(init!.body)) }), { ok: true, status: 200, json: async () => ({ ok: true }) })
        : base(url, init)));
      renderPage('/items/L1/einzelteile?node=C-104523-2132-0001');
      fireEvent.click(await screen.findByRole('button', { name: 'Entnehmen…' }));
      fireEvent.change(screen.getByLabelText('Behälter'), { target: { value: 'B-042' } });
      expect((screen.getByLabelText('Teilenummer (FRU)') as HTMLInputElement).value).toBe('01AV431');
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Entnehmen' })); });
      const removal = calls.find((c) => c.url.endsWith('/remove-from-device'))!;
      expect(removal.body).toMatchObject({
        toBoxId: 'B-042',
        newRef: { Artikelbeschreibung: 'Akku · ThinkPad T480', Unterkategorien_A: 2132, Langtext: { FRU: '01AV431' } },
      });
    });

    it('keeps the four buttons; "fehlt" only saves the answer and never deletes the part', async () => {
      battery('Vorhanden');
      tree.assembly.slots[0].items[0].condition = 'Gut';
      renderPage();
      const chips = await screen.findByRole('group', { name: 'part_battery?' });
      expect(chips.querySelectorAll('button')).toHaveLength(4);
      const row = chips.closest('.ptree__row')!;
      expect(row.querySelector('.ptree__status')!.textContent).toBe('Gut');
      await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: '✕ fehlt' })[0]); });
      expect(calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.url, c.body.answers])).toEqual([
        ['PATCH', '/api/items/L1/quality-review/answers', { part_battery: 'Nicht vorhanden' }],
      ]);
    });

    it('a recorded part marked missing says so, can still be opened, and is not up for removal', async () => {
      battery('Nicht vorhanden');
      tree.assembly.slots[0].items[0] = { ...tree.assembly.slots[0].items[0], artikelNummer: '200001', inStock: true };
      renderPage('/items/L1/einzelteile?node=C-104523-2132-0001');
      expect(await screen.findByText('fehlt · Artikel noch an Lager')).toBeTruthy();
      expect(await screen.findByText(/Die Angaben bleiben gespeichert/)).toBeTruthy();
      expect(await screen.findByRole('button', { name: 'Lösen' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Entnehmen…' })).toBeNull();
    });

    it('a built-in part has no Entnehmen', async () => {
      battery('Fest verbaut');
      renderPage('/items/L1/einzelteile?node=C-104523-2132-0001');
      expect(await screen.findByText(/fest verbaut — kann nicht entnommen werden/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Entnehmen…' })).toBeNull();
    });
  });
});
