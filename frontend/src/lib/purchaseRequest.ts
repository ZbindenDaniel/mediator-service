import type { CustomerItemDetail, CustomerPart } from '../../../models/customer-item';

export function formatCustomerPrice(price: number | null): string {
  return price === null ? 'Preis auf Anfrage' : `CHF ${price.toFixed(2)}`;
}

/**
 * Mailto link for a purchase request, for the whole item or one of its parts. Customers buy outside
 * the tool, by mail to the owning org (meeting 2026-10-13: no stored requests).
 */
export function purchaseRequestHref(
  email: string,
  item: Pick<CustomerItemDetail, 'itemUUID' | 'artikelNummer' | 'title' | 'price'>,
  pageUrl: string,
  part?: Pick<CustomerPart, 'itemUUID' | 'label' | 'condition' | 'partNumber'>
): string {
  const itemLine = `${item.title}${item.artikelNummer ? `, Artikelnummer ${item.artikelNummer}` : ''}`;
  const subject = part
    ? `Kaufanfrage: ${part.label} aus ${item.title}`
    : `Kaufanfrage: ${item.title}${item.artikelNummer ? ` (${item.artikelNummer})` : ''}`;
  const body = [
    'Guten Tag',
    '',
    ...(part
      ? [
        'Ich interessiere mich für dieses Einzelteil:',
        `${part.label}${part.partNumber ? `, Teilenummer ${part.partNumber}` : ''}`,
        ...(part.condition ? [`Zustand: ${part.condition}`] : []),
        `Teil-ID: ${part.itemUUID}`,
        `Aus Gerät: ${itemLine}`
      ]
      : ['Ich interessiere mich für diesen Artikel:', itemLine]),
    `Exemplar: ${item.itemUUID}`,
    // A part has no price of its own, and the device's price must not read as one.
    ...(!part && item.price !== null ? [`Angezeigter Preis: ${formatCustomerPrice(item.price)}`] : []),
    pageUrl,
    '',
    'Freundliche Grüsse'
  ].join('\n');
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
