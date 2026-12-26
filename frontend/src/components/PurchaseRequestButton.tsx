import React, { useEffect, useState } from 'react';
import type { Item } from '../../../models';
import { logError } from '../utils/logger';

interface Props {
  item: Item;
}

/** Builds the mailto link for a purchase request; exported for tests. */
export function purchaseRequestHref(email: string, item: Item, pageUrl: string): string {
  const name = item.Artikelbeschreibung?.trim() || 'Artikel';
  const number = item.Artikel_Nummer?.trim();
  const price = typeof item.InstancePrice === 'number' && item.InstancePrice > 0
    ? `CHF ${item.InstancePrice.toFixed(2)}`
    : null;
  const subject = `Kaufanfrage: ${name}${number ? ` (${number})` : ''}`;
  const body = [
    'Guten Tag',
    '',
    'Ich interessiere mich für diesen Artikel:',
    `${name}${number ? `, Artikelnummer ${number}` : ''}`,
    ...(item.ItemUUID ? [`Exemplar: ${item.ItemUUID}`] : []),
    ...(price ? [`Angezeigter Preis: ${price}`] : []),
    pageUrl,
    '',
    'Freundliche Grüsse'
  ].join('\n');
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

// Customers (role viewer) buy outside the tool, by mail to the owning org (meeting 2026-10-13: mailto
// for now, no stored requests). Hidden when the org has no contact address rather than showing a dead button.
export default function PurchaseRequestButton({ item }: Props) {
  const orgId = (item.TenantId ?? '').trim();
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    if (!orgId) return undefined;
    let cancelled = false;
    void fetch(`/api/orgs/${encodeURIComponent(orgId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((info: { contactEmail?: string | null } | null) => {
        if (!cancelled) setEmail(info?.contactEmail?.trim() || null);
      })
      .catch((error) => logError('Failed to load organisation contact', error, { orgId }));
    return () => { cancelled = true; };
  }, [orgId]);

  if (!email) return null;
  return (
    <div className="purchase-request">
      <a className="btn btn--primary" href={purchaseRequestHref(email, item, window.location.href)}>
        Kaufanfrage per E-Mail
      </a>
    </div>
  );
}
