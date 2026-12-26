import { purchaseRequestHref } from '../PurchaseRequestButton';
import type { Item } from '../../../../models';

describe('purchase request mail link', () => {
  const item = {
    ItemUUID: 'I-014002-0001',
    Artikel_Nummer: '014002',
    Artikelbeschreibung: 'Lenovo T480 Displayassembly',
    InstancePrice: 45
  } as unknown as Item;

  it('addresses the owning org and names the article, unit, price and page', () => {
    const href = purchaseRequestHref('laden@example.ch', item, 'https://et.example/items/I-014002-0001');
    expect(href.startsWith('mailto:laden@example.ch?subject=')).toBe(true);
    const params = new URLSearchParams(href.split('?')[1]);
    expect(params.get('subject')).toBe('Kaufanfrage: Lenovo T480 Displayassembly (014002)');
    const body = params.get('body') ?? '';
    expect(body).toContain('Artikelnummer 014002');
    expect(body).toContain('Exemplar: I-014002-0001');
    expect(body).toContain('CHF 45.00');
    expect(body).toContain('https://et.example/items/I-014002-0001');
  });

  it('leaves out a missing price instead of showing CHF 0', () => {
    const href = purchaseRequestHref('a@b.ch', { ...item, InstancePrice: null } as Item, 'https://x');
    expect(decodeURIComponent(href)).not.toContain('CHF');
  });
});
