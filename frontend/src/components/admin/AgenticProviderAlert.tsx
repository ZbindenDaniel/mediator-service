import React, { useEffect, useState } from 'react';
import { logError } from '../../utils/logger';

interface ProviderAuthError {
  status: number | null;
  code: string | null;
  message: string;
  itemId: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('de-CH');
}

// Banner shown at the top of the admin page while the LLM provider rejects the configured API key.
// Renders nothing when the provider is healthy.
export default function AgenticProviderAlert() {
  const [authError, setAuthError] = useState<ProviderAuthError | null>(null);

  useEffect(() => {
    async function load() {
      try {
        const res = await fetch('/api/agentic/health');
        // The health endpoint answers 503 when the queue check fails; the body still carries the field.
        const data = await res.json() as { providerAuthError?: ProviderAuthError | null };
        setAuthError(data.providerAuthError ?? null);
      } catch (err) {
        logError('Failed to load agentic provider health', err);
      }
    }
    void load();
  }, []);

  if (!authError) return null;

  const expired = authError.code === 'expired_secret_key';

  return (
    <div className="admin-provider-alert" role="alert">
      <strong>
        KI-Anreicherung gestoppt: {expired ? 'API-Schlüssel abgelaufen' : 'API-Schlüssel abgelehnt'}
        {authError.status ? ` (HTTP ${authError.status})` : ''}
      </strong>
      <p>
        Der KI-Anbieter weist den konfigurierten Schlüssel zurück. Jeder KI-Lauf schlägt fehl, bis ein
        neuer Schlüssel in <code>AGENTIC_OPENAI_API_KEY</code> (bzw. <code>OPENAI_API_KEY</code>) hinterlegt
        und der Container neu erstellt wurde. Danach die fehlgeschlagenen Läufe unter „KI-Warteschlange“ neu starten.
      </p>
      <p className="muted">
        {authError.occurrences} fehlgeschlagene{authError.occurrences === 1 ? 'r Lauf' : ' Läufe'} seit {formatTime(authError.firstSeenAt)}
        {authError.itemId ? ` · zuletzt Artikel ${authError.itemId}` : ''} · {formatTime(authError.lastSeenAt)}
      </p>
      <p className="muted">Meldung: {authError.message}</p>
    </div>
  );
}
