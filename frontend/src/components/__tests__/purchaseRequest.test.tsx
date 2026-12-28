import { purchaseRequestHref } from '../../lib/purchaseRequest';

const item = { itemUUID: 'I-014002-0001', artikelNummer: '014002', title: 'Lenovo ThinkPad T480', price: 45 };
const mail = (href: string) => {
  const params = new URLSearchParams(href.split('?')[1]);
  return { subject: params.get('subject'), body: params.get('body') ?? '' };
};

describe('purchase request mail link', () => {
  it('addresses the provider and names the article, unit, price and page', () => {
    const href = purchaseRequestHref('laden@example.ch', item, 'https://et.example/items/I-014002-0001');
    expect(href.startsWith('mailto:laden@example.ch?subject=')).toBe(true);
    const { subject, body } = mail(href);
    expect(subject).toBe('Kaufanfrage: Lenovo ThinkPad T480 (014002)');
    for (const text of ['Artikelnummer 014002', 'Exemplar: I-014002-0001', 'CHF 45.00', 'https://et.example/items/I-014002-0001']) {
      expect(body).toContain(text);
    }
  });

  it('leaves out a price on request instead of showing CHF 0', () => {
    expect(mail(purchaseRequestHref('a@b.ch', { ...item, price: null }, 'https://x')).body).not.toContain('CHF');
  });

  it("asks for a single part with its number and device, without the device's price", () => {
    const part = { itemUUID: 'C-2132-1', label: 'Akku', condition: 'Gut', partNumber: '01AV431' };
    const { subject, body } = mail(purchaseRequestHref('a@b.ch', item, 'https://x', part));
    expect(subject).toBe('Kaufanfrage: Akku aus Lenovo ThinkPad T480');
    for (const text of ['Akku, Teilenummer 01AV431', 'Zustand: Gut', 'Teil-ID: C-2132-1', 'Aus Gerät: Lenovo ThinkPad T480']) {
      expect(body).toContain(text);
    }
    expect(body).not.toContain('CHF');
  });
});
