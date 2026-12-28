import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CustomerItemDetail } from '../../../../models/customer-item';
import { CustomerItemView } from '../CustomerItemDetail';

const item: CustomerItemDetail = {
  itemUUID: 'I-1', artikelNummer: '100001', title: 'ThinkPad T480', alsoKnownAs: null, manufacturer: 'Lenovo',
  price: null, quality: null, provider: { label: 'Zürich.Repair', contactEmail: 'laden@example.ch' },
  description: null, facts: [], specs: [], media: [], documents: [],
  partGroups: [{
    label: 'Akku',
    parts: [
      { itemUUID: 'C-1', label: 'Akku', condition: 'Gut', partNumber: '01AV431', depth: 0, builtIn: false },
      { itemUUID: 'C-2', label: 'CPU', condition: null, partNumber: null, depth: 0, builtIn: true }
    ]
  }]
};
const render = (extra: Partial<CustomerItemDetail> = {}) =>
  renderToStaticMarkup(<CustomerItemView item={{ ...item, ...extra }} pageUrl="https://x/items/I-1" />);

describe('CustomerItemView', () => {
  it('shows an unassessed item on request, and its price once there is one', () => {
    expect(render()).toContain('Preis auf Anfrage</strong>');
    expect(render()).toContain('Zustand noch nicht geprüft');
    expect(render({ price: 200, quality: 4 })).toContain('CHF 200.00');
  });

  it('offers a request per part, but not for built-in ones', () => {
    const html = render();
    expect(html).toContain('Zustand: Gut · Teilenummer 01AV431');
    expect(html).toContain('aria-label="Akku anfragen"');
    expect(html).not.toContain('aria-label="CPU anfragen"');
    expect(html).toContain('fest verbaut');
  });

  it('has no dead request buttons when the provider has no contact address', () => {
    expect(render({ provider: { label: 'Zürich.Repair', contactEmail: null } })).not.toContain('mailto:');
  });

  it('leaves out empty sections', () => {
    const html = render({ partGroups: [], manufacturer: null });
    for (const heading of ['Einzelteile', 'Beschreibung', 'Alle technischen Daten', 'Dokumente']) expect(html).not.toContain(heading);
  });
});
