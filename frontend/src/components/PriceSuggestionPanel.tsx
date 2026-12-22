import React, { useState } from 'react';
import type { AgenticRun } from '../../../models';
import { describePriceTrace, parsePriceTrace } from '../../../models/price-suggestion';
import { ensureUser } from '../lib/user';
import { logError } from '../utils/logger';

// Ladder pricing on the item page: shows the AI's price suggestion (stored on the run, not yet the item's
// price) with the two items it was placed between, and lets an operator accept, set their own price or
// reject it. This is the short "auto-approved — does the price look right?" check.

interface Props {
  artikelNummer: string;
  run: AgenticRun | null;
  currentPrice: number | null | undefined;
  canEdit: boolean;
  onChanged: () => void | Promise<void>;
}

async function postPriceAction(artikelNummer: string, body: Record<string, unknown>): Promise<string | null> {
  const actor = await ensureUser();
  if (!actor) return 'Bitte zuerst oben den Benutzer setzen.';
  const response = await fetch(`/api/item-refs/${encodeURIComponent(artikelNummer)}/price-suggestion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, actor })
  });
  if (response.ok) return null;
  try {
    const data = await response.json();
    return typeof data?.error === 'string' ? data.error : `Fehler ${response.status}`;
  } catch {
    return `Fehler ${response.status}`;
  }
}

export function PriceSuggestionPanel({ artikelNummer, run, currentPrice, canEdit, onChanged }: Props) {
  const [ownPrice, setOwnPrice] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const hasPrice = typeof currentPrice === 'number' && Number.isFinite(currentPrice) && currentPrice > 0;
  const state = run?.PriceState ?? null;
  // Confirmed/rejected suggestions and priced items need nothing here.
  if (hasPrice || state === 'confirmed' || state === 'rejected') return null;

  const trace = parsePriceTrace(run?.PriceTraceJson);
  const explanation = describePriceTrace(trace);
  const suggestion = typeof run?.PriceSuggestion === 'number' ? run.PriceSuggestion : null;

  const act = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const error = await postPriceAction(artikelNummer, body);
      setMessage(error ?? done);
      if (!error) await onChanged();
    } catch (err) {
      logError('PriceSuggestionPanel: request failed', err, { artikelNummer });
      setMessage('Anfrage fehlgeschlagen');
    } finally {
      setBusy(false);
    }
  };

  const own = Number(ownPrice.replace(',', '.').trim());
  const ownValid = Number.isFinite(own) && own > 0;

  return (
    <div className="card price-suggestion">
      <h3>Preisvorschlag</h3>
      {state === 'suggested' && suggestion != null ? (
        <p><strong>CHF {suggestion}</strong>{explanation ? <> · {explanation}</> : null}</p>
      ) : null}
      {state === 'suggested' && suggestion == null ? (
        <p className="muted">Kein Preis vorgeschlagen{explanation ? `: ${explanation}` : ''}.</p>
      ) : null}
      {state === 'no_ladder' || state === 'failed' ? (
        <p className="muted">Kein Vorschlag{trace?.note ? `: ${trace.note}` : ''}.</p>
      ) : null}
      {!state ? <p className="muted">Noch kein Preis und kein Vorschlag.</p> : null}
      {trace?.reason ? <p className="muted">Grund: {trace.reason}</p> : null}
      {trace && trace.ladder.length > 0 ? (
        <details>
          <summary>Vergleichsobjekte ({trace.ladder.length})</summary>
          <ol>
            {trace.ladder.map((entry) => (
              <li key={entry.pos}>
                <a href={`/items/${encodeURIComponent(entry.Artikel_Nummer)}`}>{entry.Artikelbeschreibung || entry.Artikel_Nummer}</a> · CHF {entry.price}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      {canEdit ? (
        <div className="price-suggestion__actions">
          {state === 'suggested' && suggestion != null ? (
            <button type="button" className="btn" disabled={busy} onClick={() => void act({ action: 'accept' }, 'Preis übernommen')}>
              Übernehmen
            </button>
          ) : null}
          {state === 'suggested' ? (
            <>
              <input
                type="text"
                inputMode="decimal"
                placeholder="Eigener Preis"
                value={ownPrice}
                onChange={(event) => setOwnPrice(event.target.value)}
                aria-label="Eigener Preis"
              />
              <button type="button" className="btn" disabled={busy || !ownValid} onClick={() => void act({ action: 'accept', price: own }, 'Eigener Preis gesetzt')}>
                Eigenen Preis setzen
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => void act({ action: 'reject' }, 'Vorschlag verworfen')}>
                Verwerfen
              </button>
            </>
          ) : (
            <button type="button" className="btn" disabled={busy} onClick={() => void act({ action: 'suggest' }, 'Vorschlag angefordert — erscheint in wenigen Sekunden nach Neuladen.')}>
              Preis vorschlagen
            </button>
          )}
        </div>
      ) : null}
      {message ? <p className="muted">{message}</p> : null}
    </div>
  );
}

export default PriceSuggestionPanel;
