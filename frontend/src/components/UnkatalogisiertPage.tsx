import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GoPlus, GoX, GoTrash } from 'react-icons/go';
import type { Box } from '../../../models';
import { ensureUser } from '../lib/user';
import { usePanelContext } from '../context/PanelContext';
import { useFeature } from '../context/FeaturesContext';
import { requestPrintLabel } from '../utils/printLabelRequest';
import { dialogService } from './dialog';
import PrintLabelButton from './PrintLabelButton';
import PhotoCaptureModal from './PhotoCaptureModal';

// Unkatalogisiert boxes (U- prefix): packed boxes described by a short free text, catalogued later or never.
// Workflow: one person types what goes into the box, saves (+ prints the label); the box is shelved later
// via scan-in/Umlagern, found again through this list's search, and resolved (deleted) when emptied.

type Feedback = { type: 'success' | 'error'; message: string; boxId?: string };

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('no data URL')));
    reader.readAsDataURL(file);
  });
}

function locationText(box: Box): string {
  return box.ShelfLabel?.trim() || box.LocationId?.trim() || 'nicht eingelagert';
}

export default function UnkatalogisiertPage() {
  const { setEntity, entityId } = usePanelContext();
  const printingEnabled = useFeature('printing');
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(true);
  const [notes, setNotes] = useState('');
  // Data URL either from the webcam modal or a chosen file; one shape so saving needs no branch.
  const [photo, setPhoto] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [search, setSearch] = useState('');
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const notesRef = useRef<HTMLTextAreaElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const loadBoxes = useCallback(() => {
    fetch('/api/boxes?type=U')
      .then((r) => r.json())
      .then((data) => {
        setBoxes(Array.isArray(data.boxes) ? data.boxes : []);
        setError(null);
      })
      .catch(() => setError('Unkatalogisierte Behälter konnten nicht geladen werden.'));
  }, []);

  // Refetch when the detail panel opens/closes: relocations and resolutions happen in BoxDetail.
  useEffect(() => { loadBoxes(); }, [loadBoxes, entityId]);

  const filtered = useMemo(() => {
    const tokens = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const sorted = [...boxes].sort((a, b) => (b.CreatedAt ?? '').localeCompare(a.CreatedAt ?? ''));
    if (!tokens.length) return sorted;
    return sorted.filter((box) => {
      const haystack = [box.BoxID, box.Notes, box.LocationId, box.ShelfLabel].filter(Boolean).join(' ').toLowerCase();
      return tokens.every((t) => haystack.includes(t));
    });
  }, [boxes, search]);

  function resetForm() {
    setNotes('');
    setPhoto(null);
    if (photoInputRef.current) photoInputRef.current.value = '';
    notesRef.current?.focus();
  }

  async function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    if (saving) return;
    const text = notes.trim();
    if (!text) {
      setFeedback({ type: 'error', message: 'Bitte den Inhalt beschreiben.' });
      return;
    }
    const actor = (await ensureUser()).trim();
    if (!actor) {
      setFeedback({ type: 'error', message: 'Bitte zuerst oben den Benutzer setzen.' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/boxes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'unkatalogisiert', actor, notes: text })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || typeof body.id !== 'string') {
        setFeedback({ type: 'error', message: body.error ?? 'Speichern fehlgeschlagen.' });
        return;
      }
      const boxId: string = body.id;
      const problems: string[] = [];

      if (photo) {
        try {
          const dataUrl = photo;
          const photoRes = await fetch(`/api/boxes/${encodeURIComponent(boxId)}/move`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ actor, notes: text, photo: dataUrl })
          });
          if (!photoRes.ok) problems.push('Foto nicht gespeichert');
        } catch {
          problems.push('Foto nicht gespeichert');
        }
      }

      let printed = false;
      if (printingEnabled) {
        try {
          const result = await requestPrintLabel({ boxId, actor });
          printed = result.ok && Boolean(result.data?.sent);
          if (!printed) problems.push('Etikett nicht gedruckt');
        } catch {
          problems.push('Etikett nicht gedruckt');
        }
      }

      const base = printed ? `${boxId} angelegt, Etikett gedruckt.` : `${boxId} angelegt.`;
      setFeedback({
        type: problems.length ? 'error' : 'success',
        message: problems.length ? `${base} ${problems.join(', ')}.` : base,
        boxId
      });
      resetForm();
      loadBoxes();
    } catch {
      setFeedback({ type: 'error', message: 'Speichern fehlgeschlagen.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleResolve(box: Box) {
    const confirmed = await dialogService.confirm({
      title: 'Behälter auflösen',
      message: `${box.BoxID} auflösen? Der Behälter und seine Inhaltsbeschreibung werden gelöscht.`,
      confirmLabel: 'Auflösen',
      cancelLabel: 'Abbrechen'
    });
    if (!confirmed) return;
    const actor = (await ensureUser()).trim();
    if (!actor) {
      setError('Bitte zuerst oben den Benutzer setzen.');
      return;
    }
    setResolvingId(box.BoxID);
    try {
      const res = await fetch(`/api/boxes/${encodeURIComponent(box.BoxID)}/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor, confirm: true })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setError((err as { error?: string }).error ?? 'Auflösen fehlgeschlagen.');
        return;
      }
      loadBoxes();
    } catch {
      setError('Auflösen fehlgeschlagen.');
    } finally {
      setResolvingId(null);
    }
  }

  return (
    <div className="list-container">
      <div className="list-header">
        <h2>Unkatalogisiert</h2>
        {!showForm && (
          <button type="button" className="btn btn--primary" onClick={() => setShowForm(true)}>
            <GoPlus aria-hidden="true" /> Neuer Behälter
          </button>
        )}
      </div>

      {showForm && (
        <div className="card" style={{ marginBottom: '1rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
            <strong>Neuer unkatalogisierter Behälter</strong>
            <button type="button" className="icon-btn" onClick={() => setShowForm(false)} aria-label="Schliessen">
              <GoX />
            </button>
          </div>
          <form onSubmit={(e) => { void handleSubmit(e); }}>
            <div className="form-row">
              <label htmlFor="unkat-notes">Inhalt <span aria-hidden="true">*</span></label>
              <textarea
                id="unkat-notes"
                ref={notesRef}
                rows={3}
                placeholder="z.B. 5 Netzteile Lenovo 65W, 2 Dockingstationen, Kabelsalat"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                // Ctrl/Cmd+Enter saves, so the person at the PC never leaves the keyboard.
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void handleSubmit(); } }}
                disabled={saving}
                autoFocus
                required
              />
            </div>
            <div className="form-row">
              <span id="unkat-photo-label">Foto (optional)</span>
              <div className="unkat-photo" role="group" aria-labelledby="unkat-photo-label">
                {/* Kamera = live webcam (laptop with USB webcam, also phones); Datei keeps the phone's own camera app. */}
                <button type="button" className="btn" onClick={() => setCameraOpen(true)} disabled={saving}>
                  {photo ? 'Neu aufnehmen' : 'Kamera'}
                </button>
                <button type="button" className="btn" onClick={() => photoInputRef.current?.click()} disabled={saving}>
                  Datei
                </button>
                <input
                  id="unkat-photo"
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    readFileAsDataUrl(file)
                      .then(setPhoto)
                      .catch(() => setFeedback({ type: 'error', message: 'Foto konnte nicht gelesen werden.' }));
                  }}
                  disabled={saving}
                />
                {photo && (
                  <span className="unkat-photo__preview">
                    <img src={photo} alt="Foto der Kiste" />
                    <button
                      type="button"
                      className="btn btn--ghost"
                      aria-label="Foto entfernen"
                      title="Foto entfernen"
                      onClick={() => { setPhoto(null); if (photoInputRef.current) photoInputRef.current.value = ''; }}
                      disabled={saving}
                    >
                      <GoX aria-hidden="true" />
                    </button>
                  </span>
                )}
              </div>
              <PhotoCaptureModal
                isOpen={cameraOpen}
                onClose={() => { setCameraOpen(false); notesRef.current?.focus(); }}
                onCapture={setPhoto}
                title="Foto der Kiste"
                format="image/jpeg"
              />
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <button type="submit" className="btn btn--primary" disabled={saving || !notes.trim()}>
                {saving ? 'Speichern…' : printingEnabled ? 'Speichern & drucken' : 'Speichern'}
              </button>
              <span className="muted">Strg+Enter</span>
            </div>
            {feedback && (
              <div
                className={feedback.type === 'error' ? 'error-text' : 'muted'}
                role={feedback.type === 'error' ? 'alert' : 'status'}
                style={{ marginTop: '0.5rem', display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}
              >
                <span>{feedback.message}</span>
                {feedback.boxId && feedback.type === 'error' && <PrintLabelButton boxId={feedback.boxId} inline />}
              </div>
            )}
          </form>
        </div>
      )}

      <div className="form-row" style={{ marginBottom: '0.75rem' }}>
        <label htmlFor="unkat-search">Suchen</label>
        <input
          id="unkat-search"
          type="search"
          placeholder="Inhalt, Behälter oder Regal"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {error && <div className="error-text" role="alert">{error}</div>}

      {!error && filtered.length === 0 && (
        <div className="muted">{boxes.length === 0 ? 'Keine unkatalogisierten Behälter.' : 'Keine Treffer.'}</div>
      )}

      {filtered.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <th>Behälter</th>
              <th>Inhalt</th>
              <th>Standort</th>
              <th>Foto</th>
              <th>Erstellt</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((box) => (
              <tr key={box.BoxID}>
                <td>
                  <button type="button" className="link-btn" onClick={() => setEntity('box', box.BoxID)}>
                    <span className="mono">{box.BoxID}</span>
                  </button>
                </td>
                <td style={{ whiteSpace: 'pre-wrap' }}>{box.Notes}</td>
                <td className={box.LocationId ? undefined : 'muted'}>{locationText(box)}</td>
                <td>
                  {box.PhotoPath ? (
                    <img src={box.PhotoPath} alt={`Foto ${box.BoxID}`} style={{ width: '3rem', height: '3rem', objectFit: 'cover' }} />
                  ) : '—'}
                </td>
                <td className="muted">{box.CreatedAt ? new Date(box.CreatedAt).toLocaleDateString('de-CH') : '—'}</td>
                <td>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`${box.BoxID} auflösen`}
                    title="Auflösen (löscht den Behälter)"
                    disabled={resolvingId === box.BoxID}
                    onClick={() => { void handleResolve(box); }}
                  >
                    <GoTrash />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
