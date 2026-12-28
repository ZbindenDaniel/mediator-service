import React, { useEffect, useState } from 'react';
import { GoMail } from 'react-icons/go';
import type { CustomerItemDetail as CustomerItem, CustomerPart } from '../../../models/customer-item';
import { QUALITY_LABELS } from '../../../models/quality';
import { usePanelContext } from '../context/PanelContext';
import { buildLangtextMarkdown } from '../lib/itemDetailFormatting';
import { normalizeSearchText, tokenizeSearch } from '../lib/itemSearch';
import { formatCustomerPrice, purchaseRequestHref } from '../lib/purchaseRequest';
import { logError } from '../utils/logger';
import DetailRows from './DetailRows';
import QualityBadge from './QualityBadge';

// The item detail for customers (role `viewer`): one page to look at and ask for the item, instead of
// the staff's working tabs. Staff keep ItemDetail; both open from the same list.

interface Props {
  itemId: string;
}

function Photos({ media, title }: { media: string[]; title: string }) {
  const [selected, setSelected] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  const usable = media.filter((src) => !failed.includes(src));
  if (usable.length === 0) return <div className="customer-item__no-photo">Noch kein Foto</div>;
  const current = usable[Math.min(selected, usable.length - 1)];
  const onError = (src: string) => () => setFailed((prev) => (prev.includes(src) ? prev : [...prev, src]));
  return (
    <div className="customer-item__photos">
      <a href={current} target="_blank" rel="noopener noreferrer" title="Bild in voller Grösse öffnen">
        <img className="customer-item__photo" src={current} alt={title} onError={onError(current)} />
      </a>
      {usable.length > 1 && (
        <div className="customer-item__thumbs">
          {usable.map((src, i) => (
            <button key={src} type="button" aria-label={`Bild ${i + 1}`} aria-pressed={src === current} onClick={() => setSelected(i)}>
              <img src={src} alt="" loading="lazy" onError={onError(src)} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function PartRow({ part, requestHref }: { part: CustomerPart; requestHref: string | null }) {
  return (
    <li className="customer-item__part" style={{ paddingLeft: `${part.depth * 1.25}rem` }}>
      <span className="customer-item__part-name">
        {part.label}
        <span className="muted customer-item__part-meta">
          {part.condition ? `Zustand: ${part.condition}` : 'Zustand nicht geprüft'}
          {part.partNumber && ` · Teilenummer ${part.partNumber}`}
        </span>
      </span>
      {part.builtIn ? (
        <span className="muted customer-item__part-action">fest verbaut</span>
      ) : requestHref ? (
        <a className="customer-item__part-action" href={requestHref} aria-label={`${part.label} anfragen`} title="Preis auf Anfrage: E-Mail an den Anbieter">
          <GoMail aria-hidden="true" /> Anfragen
        </a>
      ) : null}
    </li>
  );
}

function Parts({ item, pageUrl }: { item: CustomerItem; pageUrl: string }) {
  const [term, setTerm] = useState('');
  const tokens = tokenizeSearch(term);
  const matches = (part: CustomerPart) => {
    const haystack = normalizeSearchText([part.label, part.partNumber, part.condition].filter(Boolean).join(' '));
    return tokens.every((token) => haystack.includes(token));
  };
  const groups = item.partGroups
    .map((group) => ({ ...group, parts: group.parts.filter(matches) }))
    .filter((group) => group.parts.length > 0);
  const email = item.provider?.contactEmail;
  return (
    <section className="customer-item__section">
      <h3>Einzelteile</h3>
      <p className="muted">Auch einzeln erhältlich, Preis auf Anfrage.</p>
      <input className="customer-item__part-search" type="search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Teil oder Teilenummer" aria-label="Einzelteile durchsuchen" />
      {groups.length === 0 && <p className="muted">Kein passendes Teil in diesem Gerät.</p>}
      {groups.map((group) => (
        <div key={group.label}>
          <h4>{group.label}</h4>
          <ul className="customer-item__parts">
            {group.parts.map((part) => (
              <PartRow key={part.itemUUID} part={part} requestHref={email ? purchaseRequestHref(email, item, pageUrl, part) : null} />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

export default function CustomerItemDetail({ itemId }: Props) {
  const { setPanelDetailLabel } = usePanelContext();
  const [item, setItem] = useState<CustomerItem | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setItem(null);
    setError(null);
    fetch(`/api/customer/items/${encodeURIComponent(itemId)}`)
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          setError(res.status === 404 ? 'Dieser Artikel ist nicht mehr verfügbar.' : 'Artikel konnte nicht geladen werden.');
          return;
        }
        const data = (await res.json()) as CustomerItem;
        if (cancelled) return;
        setItem(data);
        setPanelDetailLabel(data.title);
      })
      .catch((err) => {
        logError('CustomerItemDetail: failed to load item', err, { itemId });
        if (!cancelled) setError('Artikel konnte nicht geladen werden.');
      });
    return () => { cancelled = true; };
  }, [itemId, setPanelDetailLabel]);

  if (error) return <div className="panel-tab-body"><p className="muted" role="alert">{error}</p></div>;
  if (!item) return <div className="panel-tab-body"><p className="muted">Artikel wird geladen…</p></div>;

  // The current URL also carries the list's filters; the provider only needs the item.
  return <CustomerItemView item={item} pageUrl={`${window.location.origin}/items/${encodeURIComponent(item.itemUUID)}`} />;
}

export function CustomerItemView({ item, pageUrl }: { item: CustomerItem; pageUrl: string }) {
  const specRows: Array<[string, React.ReactNode]> = [
    ...(item.manufacturer ? [['Hersteller', item.manufacturer] as [string, React.ReactNode]] : []),
    ...item.specs.map((s): [string, React.ReactNode] => [s.key, buildLangtextMarkdown(s.value) ?? s.value])
  ];

  return (
    <article className="panel-tab-body customer-item">
      <Photos media={item.media} title={item.title} />

      <header className="customer-item__head">
        <h2>{item.title}</h2>
        {item.alsoKnownAs && <p className="muted">Auch bekannt als: {item.alsoKnownAs}</p>}
        <div className="customer-item__offer">
          <strong className="customer-item__price">{formatCustomerPrice(item.price)}</strong>
          <span className="customer-item__condition">
            {item.quality === null
              ? <span className="muted">Zustand noch nicht geprüft</span>
              : <>Zustand: <QualityBadge compact value={item.quality} labelPrefix="Zustand" /> {QUALITY_LABELS[item.quality]}</>}
          </span>
        </div>
        {item.provider && <p>Anbieter: <strong>{item.provider.label}</strong></p>}
        {item.provider?.contactEmail && (
          <a className="btn btn--primary customer-item__request" href={purchaseRequestHref(item.provider.contactEmail, item, pageUrl)}>
            Kaufanfrage per E-Mail
          </a>
        )}
      </header>

      {item.facts.length > 0 && (
        <section className="customer-item__section">
          <h3>Auf einen Blick</h3>
          <dl className="customer-item__facts">
            {item.facts.map((fact) => (
              <div key={fact.key}><dt>{fact.key}</dt><dd>{fact.value}</dd></div>
            ))}
          </dl>
        </section>
      )}

      {item.description && (
        <section className="customer-item__section">
          <h3>Beschreibung</h3>
          {buildLangtextMarkdown(item.description)}
        </section>
      )}

      {item.partGroups.length > 0 && <Parts item={item} pageUrl={pageUrl} />}

      {specRows.length > 0 && (
        <details className="customer-item__section">
          <summary>Alle technischen Daten</summary>
          <DetailRows rows={specRows} />
        </details>
      )}

      {item.documents.length > 0 && (
        <details className="customer-item__section">
          <summary>Dokumente ({item.documents.length})</summary>
          <ul>
            {item.documents.map((doc) => (
              <li key={doc.url}><a href={doc.url} target="_blank" rel="noopener noreferrer">{doc.name}</a></li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}
