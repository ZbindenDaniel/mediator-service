import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ensureUser } from '../lib/user';
import { logError } from '../utils/logger';

type PendingWarning = {
  entityId: string;
  itemUUID?: string;
  label: string;
  currentLocation: string;
};

// An Artikelnummer typed by hand that matches several instances outside this box.
type PendingPick = {
  artikelNummer: string;
  options: PendingWarning[];
};

type Resolution = 'stock' | 'location';

type ChecklistRow = {
  itemUUID: string;
  artikelNummer: string;
  description: string;
  count: number;
  scanned: boolean;
  movedIn: boolean;
  state: 'present' | 'open' | Resolution;
};

type QrReturn = {
  id: string;
  itemUUID?: string;
  artikelNummer?: string;
};

// The view remounts on every scan round-trip through /scan, so the check's progress can't live
// in component state — persist it in sessionStorage per box.
const scannedKey = (targetId: string) => `placement:scanned:${targetId}`;
const movedKey = (targetId: string) => `placement:moved:${targetId}`;
const resolvedKey = (targetId: string) => `placement:resolved:${targetId}`;

function readSet(key: string): Set<string> {
  try {
    const raw = sessionStorage.getItem(key);
    return new Set<string>(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}

function writeSet(key: string, set: Set<string>): void {
  try {
    sessionStorage.setItem(key, JSON.stringify([...set]));
  } catch {
    /* sessionStorage unavailable → the checklist simply sees fewer confirmed items */
  }
}

function addTo(key: string, uuid: string): void {
  const set = readSet(key);
  set.add(uuid);
  writeSet(key, set);
}

function removeFrom(key: string, uuid: string): void {
  const set = readSet(key);
  set.delete(uuid);
  writeSet(key, set);
}

// Resolved rows leave the box (stock removed / location cleared), so a refetch no longer returns
// them; keep their label + outcome here so the checklist and the closing summary still count them.
type ResolvedEntry = { action: Resolution; artikelNummer: string; description: string; count: number };

function readResolved(targetId: string): Record<string, ResolvedEntry> {
  try {
    const raw = sessionStorage.getItem(resolvedKey(targetId));
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeResolved(targetId: string, map: Record<string, ResolvedEntry>): void {
  try {
    sessionStorage.setItem(resolvedKey(targetId), JSON.stringify(map));
  } catch {
    /* no-op */
  }
}

function clearSession(targetId: string): void {
  try {
    sessionStorage.removeItem(scannedKey(targetId));
    sessionStorage.removeItem(movedKey(targetId));
    sessionStorage.removeItem(resolvedKey(targetId));
  } catch {
    /* no-op */
  }
}

type BoxItemRow = {
  ItemUUID?: string;
  BoxID?: string | null;
  Artikel_Nummer?: string;
  Artikelbeschreibung?: string | null;
  Auf_Lager?: number | null;
};

type InstanceSummary = {
  ItemUUID: string;
  BoxID?: string | null;
  Location?: string | null;
  LocationRedacted?: boolean;
};

const STATE_ORDER: Record<ChecklistRow['state'], number> = { open: 0, stock: 1, location: 1, present: 2 };

export default function PlacementScanView() {
  const { targetId } = useParams<{ targetId: string }>();
  const [searchParams] = useSearchParams();
  const mode = searchParams.get('mode') === 'boxes' ? 'boxes' : 'items';
  const location = useLocation();
  const navigate = useNavigate();

  const [pendingWarning, setPendingWarning] = useState<PendingWarning | null>(null);
  const [pendingPick, setPendingPick] = useState<PendingPick | null>(null);
  const [processing, setProcessing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  // prevents double-processing the same qrReturn payload on StrictMode double-invoke
  const handledQrRef = useRef<string | null>(null);
  // closing checklist: every item recorded in the box, marked present / open / resolved-missing
  const [checklist, setChecklist] = useState<ChecklistRow[] | null>(null);
  const didInitRef = useRef(false);
  // late-bound so the scan-return effect (declared above openChecklist) can call it
  const openChecklistRef = useRef<(() => void) | null>(null);

  // A mount without a qrReturn is a fresh open (from BoxDetail), not a scan-loop return:
  // start the check clean so a previous session doesn't leak in.
  useEffect(() => {
    if (didInitRef.current) return;
    didInitRef.current = true;
    const hasQr = !!(location.state as { qrReturn?: unknown } | null)?.qrReturn;
    if (!hasQr && targetId && mode === 'items') {
      clearSession(targetId);
    }
  }, [location.state, targetId, mode]);

  const backToBox = useCallback(() => {
    if (!targetId) {
      navigate(-1);
      return;
    }
    // explicit target: navigate(-1) would land on /scan after a scan loop
    navigate(`/boxes/${encodeURIComponent(targetId)}`, { replace: true });
  }, [navigate, targetId]);

  const navigateToScanner = useCallback((notice?: string) => {
    if (!targetId) return;
    const returnTo = `/placement/${encodeURIComponent(targetId)}?mode=${mode}`;
    navigate(
      `/scan?returnTo=${encodeURIComponent(returnTo)}&intent=placement-scan`,
      notice ? { state: { notice } } : undefined
    );
  }, [navigate, targetId, mode]);

  // Manual entry: an Artikelnummer can match several instances. Prefer an unconfirmed one already
  // recorded in this box, else offer to move the single one found elsewhere, else let the user pick.
  const resolveArtikelnummer = useCallback(async (artikelNummer: string) => {
    if (!targetId) return;
    const res = await fetch(`/api/items/${encodeURIComponent(artikelNummer)}`);
    if (!res.ok) {
      setStatusMessage(`Artikelnummer ${artikelNummer} nicht gefunden (${res.status})`);
      return;
    }
    const data = await res.json() as {
      item?: { Artikelbeschreibung?: string | null };
      instances?: InstanceSummary[];
    };
    const description = data.item?.Artikelbeschreibung ?? '';
    const label = description ? `${artikelNummer} · ${description}` : artikelNummer;
    const instances = (data.instances ?? []).filter((i) => i.ItemUUID && !i.LocationRedacted);
    if (instances.length === 0) {
      setStatusMessage(`Kein Bestand für Artikelnummer ${artikelNummer}.`);
      return;
    }
    const scanned = readSet(scannedKey(targetId));
    const inBoxOpen = instances.find((i) => i.BoxID === targetId && !scanned.has(i.ItemUUID));
    if (inBoxOpen) {
      addTo(scannedKey(targetId), inBoxOpen.ItemUUID);
      navigateToScanner(`✓ ${label} bestätigt`);
      return;
    }
    const outside = instances.filter((i) => i.BoxID !== targetId);
    if (outside.length === 0) {
      setStatusMessage(`Alle Exemplare von ${artikelNummer} in diesem Behälter sind schon bestätigt.`);
      return;
    }
    const options = outside.map((i) => ({
      entityId: i.ItemUUID,
      itemUUID: i.ItemUUID,
      label,
      currentLocation: i.BoxID ?? 'kein Behälter',
    }));
    if (options.length === 1) {
      setPendingWarning(options[0]);
      return;
    }
    setPendingPick({ artikelNummer, options });
  }, [targetId, navigateToScanner]);

  const processScan = useCallback(async (qrReturn: QrReturn) => {
    if (!targetId) return;
    setProcessing(true);
    setStatusMessage(null);
    try {
      if (qrReturn.artikelNummer) {
        if (mode !== 'items') {
          setStatusMessage('Beim Einlagern von Behältern bitte den Behälter-Code (B-…) eingeben.');
        } else {
          await resolveArtikelnummer(qrReturn.artikelNummer);
        }
      } else if (mode === 'items') {
        const uuid = qrReturn.itemUUID || qrReturn.id;
        const res = await fetch(`/api/items/${encodeURIComponent(uuid)}`);
        if (!res.ok) {
          setStatusMessage(`Artikel nicht gefunden (${res.status})`);
          setProcessing(false);
          return;
        }
        const data = await res.json() as { item?: { BoxID?: string | null; Artikel_Nummer?: string } };
        const currentBoxId = data.item?.BoxID ?? null;
        const label = data.item?.Artikel_Nummer ?? qrReturn.id;
        if (currentBoxId === targetId) {
          // already in this box → confirmed present for the closing checklist
          addTo(scannedKey(targetId), uuid);
          setProcessing(false);
          navigateToScanner();
          return;
        }
        const currentLocation = currentBoxId ?? 'kein Behälter';
        setPendingWarning({ entityId: uuid, itemUUID: uuid, label, currentLocation });
      } else {
        const boxId = qrReturn.id;
        const res = await fetch(`/api/boxes/${encodeURIComponent(boxId)}`);
        if (!res.ok) {
          setStatusMessage(`Behälter nicht gefunden (${res.status})`);
          setProcessing(false);
          return;
        }
        const data = await res.json() as { box?: { LocationId?: string | null; BoxID?: string } };
        const currentLocationId = data.box?.LocationId ?? null;
        const label = data.box?.BoxID ?? boxId;
        if (currentLocationId === targetId) {
          setProcessing(false);
          navigateToScanner();
          return;
        }
        const currentLocation = currentLocationId ?? 'kein Regal';
        setPendingWarning({ entityId: boxId, label, currentLocation });
      }
    } catch (err) {
      logError('PlacementScanView: processScan failed', err);
      setStatusMessage('Fehler beim Abrufen der Daten');
    }
    setProcessing(false);
  }, [targetId, mode, navigateToScanner, resolveArtikelnummer]);

  useEffect(() => {
    const state = location.state as {
      qrReturn?: { id?: unknown; itemUUID?: unknown; artikelNummer?: unknown; intent?: unknown; finish?: unknown; nonce?: unknown };
    } | null;
    const qr = state?.qrReturn;
    if (!qr) return;
    const intent = typeof qr.intent === 'string' ? qr.intent : '';
    if (intent !== 'placement-scan') return;
    // scanner "Schliessen" in the placement loop → open the closing checklist, don't loop back
    if (qr.finish) {
      if (handledQrRef.current === '__finish__') return;
      handledQrRef.current = '__finish__';
      navigate(location.pathname + location.search, { replace: true, state: {} });
      openChecklistRef.current?.();
      return;
    }
    const id = typeof qr.id === 'string' ? qr.id.trim() : '';
    if (!id) return;
    const dedupeKey = typeof qr.nonce === 'number' ? `${id}#${qr.nonce}` : id;
    if (handledQrRef.current === dedupeKey) return;
    handledQrRef.current = dedupeKey;
    const itemUUID = typeof qr.itemUUID === 'string' ? qr.itemUUID.trim() : undefined;
    const artikelNummer = typeof qr.artikelNummer === 'string' ? qr.artikelNummer.trim() : undefined;
    // clear state so a back-navigation doesn't re-trigger
    navigate(location.pathname + location.search, { replace: true, state: {} });
    void processScan({ id, itemUUID, artikelNummer: artikelNummer || undefined });
  }, [location.state, location.pathname, location.search, navigate, processScan]);

  // auto-navigate to scanner on first visit (nothing pending, not processing)
  useEffect(() => {
    const state = location.state as { qrReturn?: unknown } | null;
    if (state?.qrReturn) return; // being handled by the other effect
    if (pendingWarning || pendingPick || processing || checklist) return;
    if (handledQrRef.current !== null) return; // already looping; wait for warning resolution
    const timer = setTimeout(() => navigateToScanner(), 300);
    return () => clearTimeout(timer);
  }, [pendingWarning, pendingPick, processing, checklist, navigateToScanner, location.state]);

  const moveHere = async (target: PendingWarning) => {
    if (!targetId) return;
    setProcessing(true);
    try {
      const actor = await ensureUser();
      if (!actor) {
        setStatusMessage('Bitte zuerst oben den Benutzer setzen.');
        setProcessing(false);
        return;
      }
      let res: Response;
      if (mode === 'items') {
        res = await fetch(`/api/items/${encodeURIComponent(target.entityId)}/move`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ toBoxId: targetId, actor }),
        });
      } else {
        res = await fetch(`/api/boxes/${encodeURIComponent(target.entityId)}/move`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ LocationId: targetId, actor }),
        });
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        setStatusMessage('Fehler: ' + (data.error ?? res.status));
        setProcessing(false);
        return;
      }
      if (mode === 'items') {
        // moved into the target box → present, and flagged as new for the checklist
        addTo(scannedKey(targetId), target.entityId);
        addTo(movedKey(targetId), target.entityId);
      }
    } catch (err) {
      logError('PlacementScanView: move failed', err);
      setStatusMessage('Verschieben fehlgeschlagen');
      setProcessing(false);
      return;
    }
    setPendingWarning(null);
    setPendingPick(null);
    handledQrRef.current = null;
    setProcessing(false);
    navigateToScanner(`✓ ${target.label} hierher verschoben`);
  };

  const handleSkip = () => {
    setPendingWarning(null);
    setPendingPick(null);
    setStatusMessage(null);
    handledQrRef.current = null;
    navigateToScanner();
  };

  // Closing checklist: every item recorded in this box, with what was confirmed this session.
  const openChecklist = async () => {
    if (mode !== 'items' || !targetId) {
      backToBox();
      return;
    }
    setProcessing(true);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/boxes/${encodeURIComponent(targetId)}`);
      if (!res.ok) {
        setStatusMessage(`Behälter nicht gefunden (${res.status})`);
        setProcessing(false);
        return;
      }
      const data = await res.json() as { items?: BoxItemRow[] };
      const scanned = readSet(scannedKey(targetId));
      const moved = readSet(movedKey(targetId));
      const resolved = readResolved(targetId);
      // shelf detail also returns items of boxes standing on the shelf — only direct items belong here
      const rows: ChecklistRow[] = (data.items ?? [])
        .filter((i) => typeof i.ItemUUID === 'string' && (i.BoxID ?? null) === targetId)
        .filter((i) => !resolved[i.ItemUUID as string])
        .map((i) => {
          const uuid = i.ItemUUID as string;
          return {
            itemUUID: uuid,
            artikelNummer: i.Artikel_Nummer ?? uuid,
            description: i.Artikelbeschreibung ?? '',
            count: typeof i.Auf_Lager === 'number' ? i.Auf_Lager : 0,
            scanned: scanned.has(uuid),
            movedIn: moved.has(uuid),
            state: scanned.has(uuid) ? 'present' as const : 'open' as const,
          };
        });
      for (const [uuid, entry] of Object.entries(resolved)) {
        rows.push({
          itemUUID: uuid,
          artikelNummer: entry.artikelNummer,
          description: entry.description,
          count: entry.count,
          scanned: false,
          movedIn: false,
          state: entry.action,
        });
      }
      rows.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.artikelNummer.localeCompare(b.artikelNummer));
      setChecklist(rows);
    } catch (err) {
      logError('PlacementScanView: openChecklist failed', err);
      setStatusMessage('Fehler beim Laden der Behälter-Artikel');
    }
    setProcessing(false);
  };
  openChecklistRef.current = openChecklist;

  const setRowState = (uuid: string, state: ChecklistRow['state']) => {
    setChecklist((prev) => (prev ? prev.map((r) => (r.itemUUID === uuid ? { ...r, state } : r)) : prev));
  };

  // "Vorhanden" without scanning: same as a scan, so it survives a "Weiter scannen" round-trip.
  const markPresent = (uuid: string, present: boolean) => {
    if (!targetId) return;
    if (present) addTo(scannedKey(targetId), uuid);
    else removeFrom(scannedKey(targetId), uuid);
    setRowState(uuid, present ? 'present' : 'open');
  };

  const resolveMissing = async (row: ChecklistRow, action: Resolution): Promise<boolean> => {
    if (!targetId) return false;
    try {
      const actor = await ensureUser();
      if (!actor) {
        setStatusMessage('Bitte zuerst oben den Benutzer setzen.');
        return false;
      }
      const url = action === 'stock'
        ? `/api/items/${encodeURIComponent(row.itemUUID)}/remove`
        : `/api/items/${encodeURIComponent(row.itemUUID)}/clear-location`;
      // Missing during an inventory check = Entnahme reason "lost", so removal stats attribute it right.
      const body = action === 'stock'
        ? { actor, reason: 'lost', note: `Inventur ${targetId}: nicht auffindbar` }
        : { actor };
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        setStatusMessage(`Fehler bei ${row.artikelNummer}: ${body.error ?? res.status}`);
        return false;
      }
      const resolved = readResolved(targetId);
      resolved[row.itemUUID] = {
        action,
        artikelNummer: row.artikelNummer,
        description: row.description,
        count: row.count,
      };
      writeResolved(targetId, resolved);
      setRowState(row.itemUUID, action);
      return true;
    } catch (err) {
      logError('PlacementScanView: resolveMissing failed', err);
      setStatusMessage('Aktion fehlgeschlagen');
      return false;
    }
  };

  const resolveOne = async (row: ChecklistRow, action: Resolution) => {
    setProcessing(true);
    setStatusMessage(null);
    await resolveMissing(row, action);
    setProcessing(false);
  };

  const resolveAllOpen = async (action: 'present' | Resolution) => {
    if (!checklist) return;
    const open = checklist.filter((r) => r.state === 'open');
    if (action === 'present') {
      open.forEach((r) => markPresent(r.itemUUID, true));
      return;
    }
    setProcessing(true);
    setStatusMessage(null);
    for (const row of open) {
      // sequential: stop at the first failure so the error stays attributable to one item
      if (!(await resolveMissing(row, action))) break;
    }
    setProcessing(false);
  };

  const completeCheck = async () => {
    if (!targetId || !checklist) return;
    setProcessing(true);
    setStatusMessage(null);
    try {
      const actor = await ensureUser();
      if (!actor) {
        setStatusMessage('Bitte zuerst oben den Benutzer setzen.');
        setProcessing(false);
        return;
      }
      const counts = {
        present: checklist.filter((r) => r.state === 'present').length,
        movedIn: checklist.filter((r) => r.movedIn).length,
        removedStock: checklist.filter((r) => r.state === 'stock').length,
        clearedLocation: checklist.filter((r) => r.state === 'location').length,
      };
      const res = await fetch(`/api/boxes/${encodeURIComponent(targetId)}/inventory-complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor, counts }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        setStatusMessage('Abschliessen fehlgeschlagen: ' + (body.error ?? res.status));
        setProcessing(false);
        return;
      }
      clearSession(targetId);
      setProcessing(false);
      backToBox();
    } catch (err) {
      logError('PlacementScanView: completeCheck failed', err);
      setStatusMessage('Abschliessen fehlgeschlagen');
      setProcessing(false);
    }
  };

  const continueScanning = () => {
    setChecklist(null);
    setStatusMessage(null);
    handledQrRef.current = null;
    navigateToScanner();
  };

  const title = mode === 'items'
    ? `Artikel einscannen → ${targetId ?? ''}`
    : `Behälter einlagern → ${targetId ?? ''}`;

  const presentCount = checklist?.filter((r) => r.state === 'present').length ?? 0;
  const openCount = checklist?.filter((r) => r.state === 'open').length ?? 0;
  const missingCount = checklist?.filter((r) => r.state === 'stock' || r.state === 'location').length ?? 0;

  return (
    <div className="placement-scan">
      <div className="placement-scan__header">
        <button type="button" className="btn btn--ghost" onClick={backToBox}>
          Abbrechen
        </button>
        <h2>{title}</h2>
        {!checklist && (
          <button type="button" className="btn btn--primary" onClick={() => void openChecklist()}>
            Fertig
          </button>
        )}
      </div>

      {statusMessage && (
        <div className="placement-scan__status">
          <p>{statusMessage}</p>
          {!checklist && (
            <button type="button" className="btn" onClick={handleSkip}>
              Weiter scannen
            </button>
          )}
        </div>
      )}

      {pendingWarning && !processing && (
        <div className="placement-scan__warning">
          <p>
            <strong>{pendingWarning.label}</strong> ist in{' '}
            <strong>{pendingWarning.currentLocation}</strong>. Hierher verschieben?
          </p>
          <div className="placement-scan__warning-actions">
            <button type="button" className="btn btn--primary" onClick={() => void moveHere(pendingWarning)}>
              Verschieben
            </button>
            <button type="button" className="btn" onClick={handleSkip}>
              Überspringen
            </button>
          </div>
        </div>
      )}

      {pendingPick && !pendingWarning && !processing && (
        <div className="placement-scan__warning">
          <p>
            <strong>{pendingPick.artikelNummer}</strong> gibt es {pendingPick.options.length}× an anderen
            Orten. Welches Exemplar liegt hier?
          </p>
          <ul className="placement-scan__pick-list">
            {pendingPick.options.map((opt) => (
              <li key={opt.entityId}>
                <button type="button" className="btn" onClick={() => void moveHere(opt)}>
                  Aus {opt.currentLocation} hierher verschieben
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="btn" onClick={handleSkip}>
            Überspringen
          </button>
        </div>
      )}

      {processing && (
        <div className="placement-scan__status">
          <p>Wird verarbeitet…</p>
        </div>
      )}

      {checklist && (
        <div className="placement-scan__reconcile">
          <p className="placement-scan__summary">
            <strong>{presentCount}</strong> vorhanden · <strong>{openCount}</strong> offen ·{' '}
            <strong>{missingCount}</strong> fehlen
          </p>
          {checklist.length === 0 && <p>Dieser Behälter ist leer.</p>}
          {openCount > 0 && (
            <>
              <p>Nicht gescannte Artikel: vorhanden oder fehlt?</p>
              <div className="placement-scan__reconcile-bulk">
                <span>Alle offenen:</span>
                <button type="button" className="btn" disabled={processing} onClick={() => void resolveAllOpen('present')}>
                  Vorhanden
                </button>
                <button type="button" className="btn" disabled={processing} onClick={() => void resolveAllOpen('stock')}>
                  Fehlt – Bestand entfernen
                </button>
                <button type="button" className="btn" disabled={processing} onClick={() => void resolveAllOpen('location')}>
                  Fehlt – Standort entfernen
                </button>
              </div>
            </>
          )}
          <ul className="placement-scan__reconcile-list">
            {checklist.map((row) => (
              <li key={row.itemUUID} className={`placement-scan__reconcile-row placement-scan__reconcile-row--${row.state}`}>
                <span className="placement-scan__reconcile-label">
                  {row.artikelNummer}
                  {row.description ? ` · ${row.description}` : ''}
                  {row.count > 1 ? ` (${row.count})` : ''}
                  {row.movedIn ? ' — neu hierher' : ''}
                </span>
                {row.state === 'open' && (
                  <span className="placement-scan__reconcile-actions">
                    <button type="button" className="btn btn--small btn--primary" disabled={processing} onClick={() => markPresent(row.itemUUID, true)}>
                      Vorhanden
                    </button>
                    <button type="button" className="btn btn--small" disabled={processing} onClick={() => void resolveOne(row, 'stock')}>
                      Fehlt – Bestand entfernen
                    </button>
                    <button type="button" className="btn btn--small" disabled={processing} onClick={() => void resolveOne(row, 'location')}>
                      Fehlt – Standort entfernen
                    </button>
                  </span>
                )}
                {row.state === 'present' && (
                  <span className="placement-scan__reconcile-done">
                    ✓ vorhanden{row.scanned ? ' (gescannt)' : ''}
                    {!row.scanned && !row.movedIn && (
                      <button type="button" className="btn btn--small btn--ghost" disabled={processing} onClick={() => markPresent(row.itemUUID, false)}>
                        Rückgängig
                      </button>
                    )}
                  </span>
                )}
                {(row.state === 'stock' || row.state === 'location') && (
                  <span className="placement-scan__reconcile-done">
                    ✗ fehlt — {row.state === 'stock' ? 'Bestand entfernt' : 'Standort entfernt'}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <div className="placement-scan__reconcile-footer">
            <button type="button" className="btn" disabled={processing} onClick={continueScanning}>
              Weiter scannen
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={processing || openCount > 0}
              title={openCount > 0 ? 'Erst alle offenen Artikel als vorhanden oder fehlend markieren' : undefined}
              onClick={() => void completeCheck()}
            >
              Inventur abschliessen
            </button>
          </div>
        </div>
      )}

      {!pendingWarning && !pendingPick && !processing && !statusMessage && !checklist && (
        <div className="placement-scan__start">
          <button type="button" className="btn btn--primary" onClick={() => navigateToScanner()}>
            ▶ Scannen starten
          </button>
        </div>
      )}
    </div>
  );
}
