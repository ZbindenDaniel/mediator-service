import React, { useMemo, useRef, useState } from 'react';
import { GoChecklist, GoCpu, GoDownload, GoGraph, GoMoveToEnd, GoPackageDependents, GoSync, GoTag, GoTrash, GoXCircle } from 'react-icons/go';
import type { Item } from '../../../models';
import {
  describeQuality,
  getCategoryLabelFromCode,
  getSubcategoryLabelFromCode
} from '../../../models';
import BoxSearchInput, { BoxSuggestion } from './BoxSearchInput';
import { dialogService } from './dialog';
import { createBoxForRelocation, ensureActorOrAlert } from './relocation/relocationHelpers';
import { ensureUser } from '../lib/user';
import { logger } from '../utils/logger';
import { useIdentity } from '../context/IdentityContext';
import { useFeatures } from '../context/FeaturesContext';
import { readAdminToken, requestShopSync } from '../lib/shopSync';
import { defaultKiBulkAction, groupItemsForKi, type KiBulkAction, type KiBulkGroups } from '../utils/kiBulkSelection';
import RemovalReasonForm, { type RemovalChoice } from './item-tabs/RemovalReasonForm';

// TODO(agentic): Introduce bulk agentic trigger entry point alongside relocation actions.
// TODO(agent): Fold ERP sync UX into shared bulk action helpers once backend status polling exists.
// TODO(agent): Show ERP sync availability from a dedicated status endpoint when available.

interface BulkItemActionBarProps {
  selectedIds: string[];
  selectedItems?: Item[];
  onClearSelection: () => void;
  onActionComplete?: () => Promise<void> | void;
  resolveActor?: () => Promise<string>;
}

interface FeedbackState {
  type: 'error' | 'info';
  message: string;
}

// Built from the list rows already in memory (the list API returns the full item+ref projection), so a
// selection export needs no extra request — the server ERP export is all-items and logs `Exported` events.
type ItemRow = Item & Record<string, unknown>;

function formatSpecs(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (typeof value !== 'object') return String(value);
  return Object.entries(value as Record<string, unknown>)
    .map(([key, entry]) => `${key}: ${Array.isArray(entry) ? entry.join(', ') : String(entry ?? '')}`)
    .join(' | ');
}

function formatCategory(value: unknown, lookup: (code: number) => string | undefined): string {
  const code = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(code)) return '';
  return lookup(code) ?? String(code);
}

const FILTERED_ITEM_EXPORT_COLUMNS: ReadonlyArray<{ header: string; value: (item: ItemRow) => unknown }> = [
  { header: 'ItemUUID', value: (item) => item.ItemUUID },
  { header: 'Artikel_Nummer', value: (item) => item.Artikel_Nummer },
  { header: 'Artikelbeschreibung', value: (item) => item.Artikelbeschreibung },
  { header: 'Hersteller', value: (item) => item.Hersteller },
  { header: 'Kurzbeschreibung', value: (item) => item.Kurzbeschreibung },
  { header: 'Spezifikationen', value: (item) => formatSpecs(item.Langtext) },
  { header: 'Instanz-Spezifikationen', value: (item) => formatSpecs(item.InstanceSpecs) },
  { header: 'Hauptkategorie', value: (item) => formatCategory(item.Hauptkategorien_A, getCategoryLabelFromCode) },
  { header: 'Unterkategorie', value: (item) => formatCategory(item.Unterkategorien_A, getSubcategoryLabelFromCode) },
  { header: 'Qualität', value: (item) => (item.Quality == null ? '' : `${item.Quality} (${describeQuality(item.Quality).label})`) },
  { header: 'Seriennummer', value: (item) => item.SerialNumber },
  { header: 'MAC-Adresse', value: (item) => item.MacAddress },
  { header: 'Auf_Lager', value: (item) => item.Auf_Lager },
  { header: 'Einheit', value: (item) => item.Einheit },
  { header: 'Verkaufspreis', value: (item) => item.Verkaufspreis },
  { header: 'EAN', value: (item) => item.EAN },
  { header: 'Länge_mm', value: (item) => item.Länge_mm },
  { header: 'Breite_mm', value: (item) => item.Breite_mm },
  { header: 'Höhe_mm', value: (item) => item.Höhe_mm },
  { header: 'Gewicht_kg', value: (item) => item.Gewicht_kg },
  { header: 'BoxID', value: (item) => item.BoxID },
  { header: 'Location', value: (item) => item.Location },
  { header: 'Regal', value: (item) => item.ShelfLabel },
  { header: 'Shopartikel', value: (item) => item.Shopartikel },
  { header: 'Veröffentlicht_Status', value: (item) => item.Veröffentlicht_Status },
  { header: 'KI-Status', value: (item) => item.AgenticStatus },
  { header: 'KI-Review', value: (item) => item.AgenticReviewState },
  { header: 'Datum_erfasst', value: (item) => item.Datum_erfasst },
  { header: 'UpdatedAt', value: (item) => item.UpdatedAt }
];

function escapeCsvValue(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  const text = value instanceof Date ? value.toISOString() : String(value);
  if (text.includes(',') || text.includes('"') || text.includes('\n') || text.includes('\r')) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildFilteredItemsCsv(items: readonly Item[]): string {
  const headers = FILTERED_ITEM_EXPORT_COLUMNS.map((column) => column.header).join(',');
  const rows = items.map((item) => (
    FILTERED_ITEM_EXPORT_COLUMNS
      .map((column) => escapeCsvValue(column.value(item as ItemRow)))
      .join(',')
  ));
  // BOM: without it Excel opens the file as ANSI and mangles umlauts (Qualität, Länge, …).
  return `﻿${[headers, ...rows].join('\n')}`;
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const data = await response.json();
    if (data && typeof data.error === 'string' && data.error.trim()) {
      return data.error;
    }
  } catch (jsonErr) {
    console.error('Failed to parse bulk action error payload', jsonErr);
  }
  try {
    const text = await response.text();
    if (text.trim()) {
      return text.trim();
    }
  } catch (textErr) {
    console.error('Failed to read bulk action error text', textErr);
  }
  return 'Unbekannter Fehler bei der Verarbeitung der Anfrage.';
}

type MoveContext = 'existing' | 'created';

type KiAction = KiBulkAction;

interface KiActionFormProps {
  groups: KiBulkGroups;
  initialAction: KiAction;
  onChange: (action: KiAction) => void;
  onSkipSearchChange: (skipSearch: boolean) => void;
}

// "Starten" and "Wiederholen" are separate on purpose: repeating re-runs items that may already be
// approved, so it must be an explicit choice rather than a side effect of "start".
export function KiActionForm({ groups, initialAction, onChange, onSkipSearchChange }: KiActionFormProps) {
  const [action, setAction] = useState<KiAction>(initialAction);
  const [skipSearch, setSkipSearch] = useState<boolean>(false);

  function select(a: KiAction) {
    setAction(a);
    onChange(a);
  }

  const options: Array<{ value: KiAction; label: string; count: number; detail: string }> = [
    { value: 'start', label: 'Starten', count: groups.start.length, detail: `${groups.start.length} noch nie gelaufene Artikel starten` },
    {
      value: 'repeat',
      label: 'Wiederholen',
      count: groups.repeat.length,
      detail: `${groups.repeat.length} Artikel erneut laufen lassen`
        // Verified in result-handler: a finished re-run writes ReviewState pending (or auto_approved), and a
        // failed one not_required — either way the ERP/shop approval gate closes until it is approved again.
        + (groups.approvedInRepeat
          ? ` — davon ${groups.approvedInRepeat} bereits freigegeben: verlieren die Freigabe bis zur erneuten Prüfung`
          : '')
    },
    { value: 'stop', label: 'Stoppen', count: groups.stop.length, detail: `${groups.stop.length} laufende/wartende Artikel stoppen` }
  ];

  return (
    <div className="ki-action-form">
      {options.map((option) => (
        <label
          key={option.value}
          className={`ki-action-form__option${action === option.value ? ' ki-action-form__option--selected' : ''}${option.count === 0 ? ' ki-action-form__option--disabled' : ''}`}
        >
          <input
            type="radio"
            name="ki-action"
            checked={action === option.value}
            disabled={option.count === 0}
            onChange={() => { select(option.value); }}
          />
          <span className="ki-action-form__option-body">
            <span className="ki-action-form__label">{option.label}</span>
            <span className="ki-action-form__count">{option.detail}</span>
          </span>
        </label>
      ))}
      {action !== 'stop' ? (
        <label className="ki-action-form__skip-search">
          <input
            type="checkbox"
            checked={skipSearch}
            onChange={(event) => { setSkipSearch(event.target.checked); onSkipSearchChange(event.target.checked); }}
          />
          <span className="ki-action-form__label">Suche überspringen (gespeicherte Suche wiederverwenden)</span>
        </label>
      ) : null}
    </div>
  );
}

export interface ShopStatusValues {
  shopartikel: number | null;
  veröffentlicht: string | null;
  verkaufspreis: number | null;
  // null/undefined = leave as is (bulk "nicht ändern"); sent to the backend only when set.
  mietware?: boolean | null;
}

interface ShopStatusFormProps {
  onChange: (values: ShopStatusValues) => void;
  // Item dialog only: push the item to the shop right away, without changing any field.
  onSyncNow?: () => Promise<{ ok: boolean; message: string }>;
}

export function ShopStatusForm({ onChange, onSyncNow }: ShopStatusFormProps) {
  const [syncState, setSyncState] = useState<{ busy: boolean; ok?: boolean; message?: string }>({ busy: false });
  const [shopartikel, setShopartikel] = useState<number | null>(null);
  const [veröffentlicht, setVeröffentlicht] = useState<string | null>(null);
  const [verkaufspreis, setVerkaufspreis] = useState<number | null>(null);
  const [shopartikelEnabled, setShopartikelEnabled] = useState(false);
  const [veröffentlichtEnabled, setVeröffentlichtEnabled] = useState(false);
  const [verkaufspreisEnabled, setVerkaufspreisEnabled] = useState(false);
  const [mietware, setMietware] = useState<boolean | null>(null);

  function update(patch: Partial<ShopStatusValues>) {
    const next: ShopStatusValues = {
      shopartikel: patch.shopartikel !== undefined ? patch.shopartikel : shopartikel,
      veröffentlicht: patch.veröffentlicht !== undefined ? patch.veröffentlicht : veröffentlicht,
      verkaufspreis: patch.verkaufspreis !== undefined ? patch.verkaufspreis : verkaufspreis,
      mietware: patch.mietware !== undefined ? patch.mietware : mietware
    };
    onChange(next);
  }

  return (
    <div className="shop-status-form">
      <div className="shop-status-form__row">
        <label className="shop-status-form__enable">
          <input
            type="checkbox"
            checked={shopartikelEnabled}
            onChange={(e) => {
              const enabled = e.target.checked;
              setShopartikelEnabled(enabled);
              const val = enabled ? 1 : null;
              setShopartikel(val);
              update({ shopartikel: val });
            }}
          />
          <span>Shopartikel</span>
        </label>
        {shopartikelEnabled ? (
          <input
            type="checkbox"
            role="switch"
            className="item-form__binary-switch"
            checked={shopartikel === 1}
            onChange={(e) => {
              const val = e.target.checked ? 1 : 0;
              setShopartikel(val);
              update({ shopartikel: val });
            }}
          />
        ) : (
          <span className="muted shop-status-form__unchanged">nicht ändern</span>
        )}
      </div>

      <div className="shop-status-form__row">
        <label className="shop-status-form__enable">
          <input
            type="checkbox"
            checked={veröffentlichtEnabled}
            onChange={(e) => {
              const enabled = e.target.checked;
              setVeröffentlichtEnabled(enabled);
              const val = enabled ? 'yes' : null;
              setVeröffentlicht(val);
              update({ veröffentlicht: val });
            }}
          />
          <span>Veröffentlicht</span>
        </label>
        {veröffentlichtEnabled ? (
          <input
            type="checkbox"
            role="switch"
            className="item-form__binary-switch"
            checked={veröffentlicht === 'yes'}
            onChange={(e) => {
              const val = e.target.checked ? 'yes' : 'no';
              setVeröffentlicht(val);
              update({ veröffentlicht: val });
            }}
          />
        ) : (
          <span className="muted shop-status-form__unchanged">nicht ändern</span>
        )}
      </div>

      <div className="shop-status-form__row">
        <label className="shop-status-form__enable">
          <input
            type="checkbox"
            checked={verkaufspreisEnabled}
            onChange={(e) => {
              const enabled = e.target.checked;
              setVerkaufspreisEnabled(enabled);
              const val = enabled ? 0 : null;
              setVerkaufspreis(val);
              update({ verkaufspreis: val });
            }}
          />
          <span>Basispreis neuwertig (CHF)</span>
        </label>
        {verkaufspreisEnabled ? (
          <input
            type="number"
            step="0.01"
            min="0"
            className="shop-status-form__price-input"
            value={verkaufspreis ?? 0}
            onChange={(e) => {
              const parsed = parseFloat(e.target.value);
              const val = Number.isFinite(parsed) ? parsed : 0;
              setVerkaufspreis(val);
              update({ verkaufspreis: val });
            }}
          />
        ) : (
          <span className="muted shop-status-form__unchanged">nicht ändern</span>
        )}
      </div>

      <div className="shop-status-form__row">
        <label className="shop-status-form__enable">
          <input
            type="checkbox"
            checked={mietware !== null}
            onChange={(e) => {
              const val = e.target.checked ? false : null;
              setMietware(val);
              update({ mietware: val });
            }}
          />
          <span>Mietware</span>
        </label>
        {mietware !== null ? (
          <input
            type="checkbox"
            role="switch"
            className="item-form__binary-switch"
            checked={mietware === true}
            onChange={(e) => {
              setMietware(e.target.checked);
              update({ mietware: e.target.checked });
            }}
          />
        ) : (
          <span className="muted shop-status-form__unchanged">nicht ändern</span>
        )}
      </div>

      {onSyncNow ? (
        <div className="shop-status-form__row">
          <button
            type="button"
            className="btn"
            disabled={syncState.busy}
            onClick={async () => {
              setSyncState({ busy: true });
              const result = await onSyncNow();
              setSyncState({ busy: false, ok: result.ok, message: result.message });
            }}
          >
            {syncState.busy ? 'Synchronisiere…' : 'Jetzt mit Shop synchronisieren'}
          </button>
          {syncState.message ? (
            <span className={syncState.ok ? 'muted' : 'error'} role="status">{syncState.message}</span>
          ) : (
            <span className="muted">Übernimmt den gespeicherten Stand, ohne Felder zu ändern.</span>
          )}
        </div>
      ) : null}
    </div>
  );
}

export default function BulkItemActionBar({
  selectedIds,
  selectedItems = [],
  onClearSelection,
  onActionComplete,
  resolveActor
}: BulkItemActionBarProps) {
  const [targetBoxId, setTargetBoxId] = useState('');
  const [selectedBoxSuggestion, setSelectedBoxSuggestion] = useState<BoxSuggestion | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const shopFormRef = useRef<ShopStatusValues>({ shopartikel: null, veröffentlicht: null, verkaufspreis: null });
  const kiActionRef = useRef<KiAction>('start');
  const kiSkipSearchRef = useRef<boolean>(false);
  const effectiveResolveActor = resolveActor ?? ensureUser;
  const selectedCount = selectedIds.length;
  const hasSelection = selectedCount > 0;
  // Admin-only actions (e.g. Shop-Sync) are shown only to operators logged into the admin page — i.e.
  // those who hold the admin token. Read once; the endpoint re-validates it anyway.
  const identity = useIdentity();
  const features = useFeatures();
  const [adminToken] = useState<string>(readAdminToken);

  // Tenancy (Phase 3): the bulk write endpoints reject a mixed selection all-or-nothing
  // (guardWriteMany), so one foreign item makes every bulk write 403. Foreign rows arrive already
  // redacted from the server (LocationRedacted set), so block the mutating actions and say why
  // rather than let the operator click into a guaranteed failure. Unrestricted requests (no login /
  // platform admin) never see redacted rows, so this is a no-op for them; read-only export stays on.
  const foreignCount = useMemo(
    () => (selectedItems ?? []).filter((it) => it.LocationRedacted === true).length,
    [selectedItems]
  );
  const hasForeign = foreignCount > 0;
  const writeDisabled = isProcessing || !hasSelection || hasForeign;

  const selectionLabel = useMemo(() => {
    if (!hasSelection) {
      return 'Keine Artikel ausgewählt';
    }
    if (selectedCount === 1) {
      return '1 Artikel ausgewählt';
    }
    return `${selectedCount} Artikel ausgewählt`;
  }, [hasSelection, selectedCount]);

  async function handleAfterSuccess(): Promise<void> {
    onClearSelection();
    if (onActionComplete) {
      await onActionComplete();
    }
  }

  function buildConfirmContent(toBoxId: string, suggestion: BoxSuggestion | null, context: MoveContext) {
    return (
      <div className="bulk-item-action-bar__confirm-content">
        <p>Möchten Sie die Auswahl verschieben?</p>
        <ul>
          <li>{selectionLabel}</li>
          <li>
            Zielbehälter: <strong>{toBoxId}</strong>
            {suggestion?.Location ? (
              <span className="muted"> ({suggestion.Location})</span>
            ) : null}
          </li>
          {context === 'created' ? <li>Der Behälter wurde gerade neu angelegt.</li> : null}
        </ul>
      </div>
    );
  }

  async function executeBulkMove({
    target,
    suggestion,
    actorOverride,
    context,
    manageProcessing = true
  }: {
    target: string;
    suggestion: BoxSuggestion | null;
    actorOverride?: string;
    context: MoveContext;
    manageProcessing?: boolean;
  }): Promise<'success' | 'cancelled' | 'error'> {
    const trimmedTarget = target.trim();
    if (!trimmedTarget) {
      setFeedback({ type: 'error', message: 'Bitte geben Sie eine Ziel-Box-ID an.' });
      return 'error';
    }
    if (!hasSelection) {
      setFeedback({ type: 'error', message: 'Keine Artikel für die Aktion ausgewählt.' });
      return 'error';
    }

    setFeedback(null);

    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'Artikel verschieben',
        message: buildConfirmContent(trimmedTarget, suggestion, context),
        confirmLabel: 'Verschieben',
        cancelLabel: 'Abbrechen'
      });
      console.info('Bulk move confirmation resolved', {
        confirmed,
        toBoxId: trimmedTarget,
        selectionCount: selectedCount,
        context,
        selectedSuggestion: suggestion
      });
    } catch (dialogError) {
      console.error('Bulk move confirmation dialog failed', dialogError);
      setFeedback({ type: 'error', message: 'Bestätigung fehlgeschlagen. Bitte erneut versuchen.' });
      return 'error';
    }

    if (!confirmed) {
      console.info('Bulk move cancelled via dialog', {
        toBoxId: trimmedTarget,
        selectionCount: selectedCount,
        context
      });
      return 'cancelled';
    }

    if (manageProcessing) {
      setIsProcessing(true);
    }

    try {
      const actor = actorOverride ?? await ensureActorOrAlert({
        context: context === 'created' ? 'bulk move (neuer Behälter)' : 'bulk move',
        resolveActor: effectiveResolveActor
      });
      if (!actor) {
        setFeedback({
          type: 'error',
          message: 'Aktion abgebrochen: Es wurde kein Benutzername angegeben.'
        });
        return 'error';
      }

      console.log('bulk move requested', {
        count: selectedCount,
        toBoxId: trimmedTarget,
        selectedSuggestion: suggestion,
        context
      });

      const response = await fetch('/api/items/bulk/move', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          itemIds: selectedIds,
          toBoxId: trimmedTarget,
          actor,
          confirm: true
        })
      });

      if (!response.ok) {
        const message = await readErrorMessage(response);
        console.error('Bulk move failed', {
          status: response.status,
          message,
          toBoxId: trimmedTarget,
          context
        });
        setFeedback({ type: 'error', message });
        return 'error';
      }

      console.log('Bulk move completed', {
        count: selectedCount,
        toBoxId: trimmedTarget,
        selectedSuggestion: suggestion,
        context
      });
      await handleAfterSuccess();
      return 'success';
    } catch (err) {
      console.error('Bulk move request failed', err);
      setFeedback({
        type: 'error',
        message: (err as Error).message || 'Unbekannter Fehler beim Verschieben.'
      });
      return 'error';
    } finally {
      if (manageProcessing) {
        setIsProcessing(false);
      }
    }
  }

  async function handleBulkMove(): Promise<void> {
    const result = await executeBulkMove({
      target: targetBoxId,
      suggestion: selectedBoxSuggestion,
      context: 'existing'
    });

    if (result === 'success') {
      setFeedback(null);
    }
  }

  async function handleCreateAndMove(): Promise<void> {
    if (!hasSelection) {
      setFeedback({ type: 'error', message: 'Keine Artikel für die Aktion ausgewählt.' });
      return;
    }

    setFeedback(null);
    setIsProcessing(true);

    try {
      const actor = await ensureActorOrAlert({
        context: 'bulk create+move',
        resolveActor: effectiveResolveActor
      });
      if (!actor) {
        setFeedback({
          type: 'error',
          message: 'Aktion abgebrochen: Es wurde kein Benutzername angegeben.'
        });
        return;
      }

      const creation = await createBoxForRelocation({
        actor,
        context: 'bulk create+move'
      });

      if (!creation.ok || !creation.boxId) {
        setFeedback({
          type: 'error',
          message: creation.message ?? 'Behälter anlegen fehlgeschlagen'
        });
        return;
      }

      setTargetBoxId(creation.boxId);
      setSelectedBoxSuggestion({ BoxID: creation.boxId });
      console.log('Bulk move container created', {
        boxId: creation.boxId,
        selectionCount: selectedCount
      });

      const moveResult = await executeBulkMove({
        target: creation.boxId,
        suggestion: { BoxID: creation.boxId },
        actorOverride: actor,
        context: 'created',
        manageProcessing: false
      });

      if (moveResult === 'cancelled') {
        setFeedback({
          type: 'info',
          message: `Verschieben abgebrochen. Neuer Behälter ${creation.boxId} wurde erstellt.`
        });
      }
    } catch (error) {
      console.error('Bulk move create+move flow failed', error);
      setFeedback({
        type: 'error',
        message: (error as Error).message || 'Unbekannter Fehler beim Verschieben.'
      });
    } finally {
      setIsProcessing(false);
    }
  }

  async function handleBulkKi(): Promise<void> {
    if (!hasSelection) {
      setFeedback({ type: 'error', message: 'Keine Artikel für die Aktion ausgewählt.' });
      return;
    }

    setFeedback(null);
    const groups = groupItemsForKi(selectedItems);
    const initialAction = defaultKiBulkAction(groups);
    kiActionRef.current = initialAction;
    kiSkipSearchRef.current = false;

    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'KI',
        message: (
          <KiActionForm
            groups={groups}
            initialAction={initialAction}
            onChange={(action) => { kiActionRef.current = action; }}
            onSkipSearchChange={(skip) => { kiSkipSearchRef.current = skip; }}
          />
        ),
        confirmLabel: 'Ausführen',
        cancelLabel: 'Abbrechen'
      });
      console.info('Bulk KI action dialog resolved', {
        confirmed,
        action: kiActionRef.current,
        selectionCount: selectedCount
      });
    } catch (dialogError) {
      console.error('Bulk KI action dialog failed', dialogError);
      setFeedback({ type: 'error', message: 'Bestätigung fehlgeschlagen. Bitte erneut versuchen.' });
      return;
    }

    if (!confirmed) {
      return;
    }

    const action = kiActionRef.current;
    const targets = action === 'start' ? groups.start : action === 'repeat' ? groups.repeat : groups.stop;
    if (targets.length === 0) {
      const emptyMessages: Record<KiAction, string> = {
        start: 'Keine noch nie gelaufenen Artikel in der Auswahl.',
        repeat: 'Keine abgeschlossenen KI-Läufe in der Auswahl.',
        stop: 'Keine laufenden oder wartenden Artikel in der Auswahl.'
      };
      setFeedback({ type: 'info', message: emptyMessages[action] });
      return;
    }

    // Every path needs an actor except the plain start, which never needed one; asking once keeps it simple.
    const actor = await ensureActorOrAlert({ context: `bulk agentic ${action}`, resolveActor: effectiveResolveActor });
    if (!actor) {
      setFeedback({ type: 'error', message: 'Aktion abgebrochen: Es wurde kein Benutzername angegeben.' });
      return;
    }

    setIsProcessing(true);
    const failures: string[] = [];
    let successCount = 0;
    const skipSearch = kiSkipSearchRef.current;

    try {
      for (const item of targets) {
        const artikelNummer = (item.Artikel_Nummer ?? '').trim();
        const artikelbeschreibung = item.Artikelbeschreibung?.trim() || artikelNummer;
        try {
          let response: Response;
          if (action === 'stop') {
            response = await fetch(`/api/item-refs/${encodeURIComponent(artikelNummer)}/agentic/cancel`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ actor, reason: 'bulk-stop' })
            });
          } else if (action === 'start') {
            response = await fetch('/api/agentic/run', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                context: 'item-list-bulk',
                payload: { artikelNummer, artikelbeschreibung, skipSearch }
              })
            });
          } else {
            // /api/agentic/run leaves a settled run untouched (and still answers 200), so repeats need restart.
            const restartUrl = `/api/item-refs/${encodeURIComponent(artikelNummer)}/agentic/restart`;
            const restart = (search?: string) => fetch(restartUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ actor, skipSearch, source: 'item-list-bulk', ...(search ? { search } : {}) })
            });
            // Prefer the run's stored search query; only fall back to the description when none is stored,
            // so a hand-tuned query is never overwritten by a bulk repeat.
            response = await restart();
            if (response.status === 400) {
              const body = await response.clone().json().catch(() => null) as { reason?: string } | null;
              if (body?.reason === 'missing-search-query') {
                response = await restart(artikelbeschreibung);
              }
            }
          }

          if (!response.ok) {
            const message = await readErrorMessage(response);
            console.error('Bulk agentic action failed', { action, artikelNummer, status: response.status, message });
            failures.push(`${artikelNummer}: ${message}`);
            continue;
          }
          successCount += 1;
          console.info('Bulk agentic action dispatched', { action, artikelNummer });
        } catch (requestError) {
          console.error('Bulk agentic action request failed', { action, artikelNummer, requestError });
          failures.push(`${artikelNummer}: ${(requestError as Error).message || 'Request fehlgeschlagen'}`);
        }
      }

      if (successCount) {
        try {
          onClearSelection();
          if (onActionComplete) {
            await onActionComplete();
          }
        } catch (afterSuccessError) {
          console.error('Bulk agentic post-success handler failed', afterSuccessError);
        }
      }

      const verb: Record<KiAction, string> = { start: 'gestartet', repeat: 'wiederholt', stop: 'gestoppt' };
      if (failures.length && successCount) {
        setFeedback({
          type: 'error',
          message: `${successCount} Läufe ${verb[action]}, ${failures.length} fehlgeschlagen: ${failures.slice(0, 3).join('; ')}`
        });
        return;
      }
      if (failures.length) {
        setFeedback({ type: 'error', message: `KI-Aktion fehlgeschlagen: ${failures.slice(0, 3).join('; ')}` });
        return;
      }
      const missingNote = groups.missingArtikelNummer.length
        ? ` (${groups.missingArtikelNummer.length} ohne Artikelnummer übersprungen)`
        : '';
      setFeedback({ type: 'info', message: `${successCount} KI-Läufe ${verb[action]}.${missingNote}` });
    } finally {
      setIsProcessing(false);
    }
  }

  // Bulk "Prüfen": force the validate-only re-check on the selection, regardless of staleness —
  // re-assesses the existing data (findings + data-quality); the gate settles the sure ones and unclear
  // ones escalate to a full run (agentic #1110). For when the self-heal sweep is correctly inert (nothing stale) but the
  // operator wants to run checks now.
  // Ladder pricing: ask the AI for price suggestions (items without price) or accept open suggestions.
  async function handleBulkPrice(): Promise<void> {
    if (!hasSelection) {
      setFeedback({ type: 'error', message: 'Keine Artikel für die Aktion ausgewählt.' });
      return;
    }
    setFeedback(null);
    const byRef = new Map<string, Item>();
    for (const item of selectedItems) {
      const artikelNummer = item.Artikel_Nummer?.trim();
      if (artikelNummer && !byRef.has(artikelNummer)) byRef.set(artikelNummer, item);
    }
    const hasPrice = (item: Item) => typeof item.Verkaufspreis === 'number' && item.Verkaufspreis > 0;
    const open = [...byRef.entries()].filter(([, item]) => !hasPrice(item) && item.PriceState === 'suggested');
    const unpriced = [...byRef.entries()].filter(([, item]) => !hasPrice(item) && item.PriceState !== 'suggested');
    if (open.length === 0 && unpriced.length === 0) {
      setFeedback({ type: 'info', message: 'Alle ausgewählten Artikel haben schon einen Preis.' });
      return;
    }
    let mode: 'accept' | 'suggest' = open.length > 0 ? 'accept' : 'suggest';
    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'Preis',
        message: (
          <div className="bulk-item-action-bar__confirm-content">
            {open.length > 0 ? (
              <label>
                <input type="radio" name="bulk-price-mode" defaultChecked={mode === 'accept'} onChange={() => { mode = 'accept'; }} />
                {' '}Offene Vorschläge übernehmen ({open.length})
              </label>
            ) : null}
            {unpriced.length > 0 ? (
              <label>
                <input type="radio" name="bulk-price-mode" defaultChecked={mode === 'suggest'} onChange={() => { mode = 'suggest'; }} />
                {' '}Preis per KI vorschlagen ({unpriced.length} ohne Preis)
              </label>
            ) : null}
            <p className="muted">Vorschläge werden nicht direkt übernommen: sie erscheinen beim Artikel und im Filter „Preis: Vorschlag offen“.</p>
          </div>
        ),
        confirmLabel: 'Ausführen',
        cancelLabel: 'Abbrechen'
      });
    } catch (dialogError) {
      console.error('Bulk price dialog failed', dialogError);
      setFeedback({ type: 'error', message: 'Bestätigung fehlgeschlagen. Bitte erneut versuchen.' });
      return;
    }
    if (!confirmed) return;
    const actor = await ensureActorOrAlert({ context: 'bulk price', resolveActor: effectiveResolveActor });
    if (!actor) {
      setFeedback({ type: 'error', message: 'Aktion abgebrochen: Es wurde kein Benutzername angegeben.' });
      return;
    }
    const targets = mode === 'accept' ? open : unpriced;
    setIsProcessing(true);
    const failures: string[] = [];
    let successCount = 0;
    try {
      for (const [artikelNummer] of targets) {
        try {
          const response = await fetch(`/api/item-refs/${encodeURIComponent(artikelNummer)}/price-suggestion`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: mode, actor })
          });
          if (!response.ok) {
            failures.push(`${artikelNummer}: ${await readErrorMessage(response)}`);
            continue;
          }
          successCount += 1;
        } catch (requestError) {
          failures.push(`${artikelNummer}: ${(requestError as Error).message || 'Request fehlgeschlagen'}`);
        }
      }
      if (successCount && onActionComplete) await onActionComplete();
      if (failures.length) {
        setFeedback({ type: 'error', message: `${successCount} ok, ${failures.length} fehlgeschlagen: ${failures.slice(0, 3).join('; ')}` });
        return;
      }
      setFeedback({
        type: 'info',
        message: mode === 'accept'
          ? `${successCount} Preise übernommen.`
          : `${successCount} Preisvorschläge angefordert. Sie erscheinen nach und nach (ein KI-Aufruf pro Artikel).`
      });
    } finally {
      setIsProcessing(false);
    }
  }

  async function handleBulkCheck(): Promise<void> {
    if (!hasSelection) {
      setFeedback({ type: 'error', message: 'Keine Artikel für die Aktion ausgewählt.' });
      return;
    }
    setFeedback(null);

    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'KI-Prüfung',
        message: (
          <div className="bulk-item-action-bar__confirm-content">
            <p>Ausgewählte Artikel jetzt prüfen?</p>
            <p className="muted">
              Bewertet die vorhandenen Daten neu (fehlende Pflichtfelder, Datenqualität). Eindeutig gute
              Artikel werden freigegeben, unklare bekommen einen KI-Lauf. Artikel mit Erfassungskonflikten
              bleiben im Review.
            </p>
            <p>{selectionLabel}</p>
          </div>
        ),
        confirmLabel: 'Prüfen',
        cancelLabel: 'Abbrechen'
      });
    } catch (dialogError) {
      console.error('Bulk check confirmation dialog failed', dialogError);
      setFeedback({ type: 'error', message: 'Bestätigung fehlgeschlagen. Bitte erneut versuchen.' });
      return;
    }
    if (!confirmed) return;

    // Use the RESTART endpoint, not /api/agentic/run: the latter refuses to touch an item that already
    // has a (settled/review) run, which is exactly the set we want to re-check. Restart re-runs it, and
    // validateOnly keeps it cheap (no LLM).
    const actor = await ensureActorOrAlert({ context: 'bulk agentic check', resolveActor: effectiveResolveActor });
    if (!actor) {
      setFeedback({ type: 'error', message: 'Aktion abgebrochen: Es wurde kein Benutzername angegeben.' });
      return;
    }

    setIsProcessing(true);
    const failures: string[] = [];
    let successCount = 0;
    try {
      for (const item of selectedItems) {
        const artikelNummer = item.Artikel_Nummer?.trim();
        if (!artikelNummer) {
          failures.push(`${item.ItemUUID}: fehlende Artikel_Nummer`);
          continue;
        }
        try {
          const response = await fetch(`/api/item-refs/${encodeURIComponent(artikelNummer)}/agentic/restart`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ actor, validateOnly: true })
          });
          if (!response.ok) {
            failures.push(`${artikelNummer}: ${await readErrorMessage(response)}`);
            continue;
          }
          successCount += 1;
        } catch (requestError) {
          failures.push(`${artikelNummer}: ${(requestError as Error).message || 'Request fehlgeschlagen'}`);
        }
      }

      if (successCount) {
        onClearSelection();
        if (onActionComplete) await onActionComplete();
      }
      if (failures.length && successCount) {
        setFeedback({ type: 'error', message: `${successCount} geprüft, ${failures.length} fehlgeschlagen: ${failures.slice(0, 3).join('; ')}` });
        return;
      }
      if (failures.length) {
        setFeedback({ type: 'error', message: `Prüfung fehlgeschlagen: ${failures.slice(0, 3).join('; ')}` });
        return;
      }
      setFeedback({ type: 'info', message: `KI-Prüfung für ${successCount} Artikel gestartet.` });
    } finally {
      setIsProcessing(false);
    }
  }

  async function handleBulkSyncToErp(): Promise<void> {
    if (!hasSelection) {
      setFeedback({ type: 'error', message: 'Keine Artikel für die Aktion ausgewählt.' });
      return;
    }

    setFeedback(null);

    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'Kivitendo Sync',
        message: (
          <div className="bulk-item-action-bar__confirm-content">
            <p>Sollen die ausgewählten Artikel an das ERP synchronisiert werden?</p>
            <p>{selectionLabel}</p>
          </div>
        ),
        confirmLabel: 'Sync starten',
        cancelLabel: 'Abbrechen'
      });
      console.info('Bulk ERP sync confirmation resolved', {
        confirmed,
        selectionCount: selectedCount
      });
    } catch (dialogError) {
      console.error('Bulk ERP sync confirmation dialog failed', dialogError);
      setFeedback({ type: 'error', message: 'Bestätigung fehlgeschlagen. Bitte erneut versuchen.' });
      return;
    }

    if (!confirmed) {
      console.info('Bulk ERP sync cancelled via dialog', { selectionCount: selectedCount });
      return;
    }

    setIsProcessing(true);
    try {
      const actor = await ensureActorOrAlert({
        context: 'bulk sync erp',
        resolveActor: effectiveResolveActor
      });
      if (!actor) {
        setFeedback({
          type: 'error',
          message: 'Aktion abgebrochen: Es wurde kein Benutzername angegeben.'
        });
        return;
      }

      console.log('Bulk ERP sync requested', {
        count: selectedCount,
        selectedIds
      });

      const response = await fetch('/api/sync/erp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          actor,
          itemIds: selectedIds
        })
      });

      if (!response.ok) {
        const message = await readErrorMessage(response);
        console.error('Bulk ERP sync failed', { status: response.status, message });
        setFeedback({ type: 'error', message });
        return;
      }

      let payload: any = null;
      try {
        payload = await response.json();
      } catch (parseError) {
        console.warn('Bulk ERP sync response parsing failed', parseError);
      }

      console.info('Bulk ERP sync completed', {
        count: selectedCount,
        itemCount: payload?.itemCount ?? selectedCount,
        includeMedia: payload?.includeMedia
      });

      await handleAfterSuccess();
      setFeedback({
        type: 'info',
        message: `ERP-Sync für ${payload?.itemCount ?? selectedCount} Artikel ausgelöst.`
      });
    } catch (error) {
      console.error('Bulk ERP sync request failed', error);
      setFeedback({
        type: 'error',
        message: (error as Error).message || 'Unbekannter Fehler beim ERP Sync.'
      });
    } finally {
      setIsProcessing(false);
    }
  }

  async function handleBulkSyncToShop(): Promise<void> {
    if (!hasSelection) {
      setFeedback({ type: 'error', message: 'Keine Artikel für die Aktion ausgewählt.' });
      return;
    }

    setFeedback(null);

    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'Shop Sync',
        message: (
          <div className="bulk-item-action-bar__confirm-content">
            <p>Sollen die ausgewählten Artikel mit Shopware synchronisiert werden?</p>
            <p className="muted">Nur freigegebene Shop-Artikel werden veröffentlicht; nicht-freigegebene werden deaktiviert.</p>
            <p>{selectionLabel}</p>
          </div>
        ),
        confirmLabel: 'Sync starten',
        cancelLabel: 'Abbrechen'
      });
    } catch (dialogError) {
      console.error('Bulk shop sync confirmation dialog failed', dialogError);
      setFeedback({ type: 'error', message: 'Bestätigung fehlgeschlagen. Bitte erneut versuchen.' });
      return;
    }

    if (!confirmed) {
      return;
    }

    setIsProcessing(true);
    try {
      const result = await requestShopSync(selectedIds, adminToken);
      if (!result.ok) {
        console.error('Bulk shop sync failed', { message: result.message });
        setFeedback({ type: 'error', message: result.message });
        return;
      }
      await handleAfterSuccess();
      setFeedback({ type: 'info', message: result.message });
    } finally {
      setIsProcessing(false);
    }
  }

  async function handleBulkDelete(): Promise<void> {
    if (!hasSelection) {
      setFeedback({ type: 'error', message: 'Keine Artikel für die Aktion ausgewählt.' });
      return;
    }

    setFeedback(null);

    let removalChoice: RemovalChoice = { reason: null, note: '' };
    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'Bestand entfernen',
        message: (
          <div className="bulk-item-action-bar__confirm-content">
            {/* Bulk delete removes instances outright, so "Falsch erfasst" changes only the logged event. */}
            <RemovalReasonForm
              prompt="Soll der Bestand entfernt werden?"
              deletesOnWrongEntry={false}
              onChange={(choice) => { removalChoice = choice; }}
            />
            <p>{selectionLabel}</p>
          </div>
        ),
        confirmLabel: 'Entfernen',
        cancelLabel: 'Abbrechen'
      });
      console.info('Bulk delete confirmation resolved', {
        confirmed,
        selectionCount: selectedCount,
        selectedSuggestion: selectedBoxSuggestion
      });
    } catch (dialogError) {
      console.error('Bulk delete confirmation dialog failed', dialogError);
      setFeedback({ type: 'error', message: 'Bestätigung fehlgeschlagen. Bitte erneut versuchen.' });
      return;
    }

    if (!confirmed) {
      console.info('Bulk delete cancelled via dialog', {
        selectionCount: selectedCount
      });
      return;
    }

    setIsProcessing(true);
    try {
      const actor = await ensureActorOrAlert({
        context: 'bulk delete',
        resolveActor: effectiveResolveActor
      });
      if (!actor) {
        setFeedback({
          type: 'error',
          message: 'Aktion abgebrochen: Es wurde kein Benutzername angegeben.'
        });
        return;
      }
      console.log('bulk delete requested', {
        count: selectedCount,
        selectedSuggestion: selectedBoxSuggestion
      });
      const response = await fetch('/api/items/bulk/delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          itemIds: selectedIds,
          actor,
          confirm: true,
          reason: removalChoice.reason,
          note: removalChoice.note
        })
      });
      if (!response.ok) {
        const message = await readErrorMessage(response);
        console.error('Bulk delete failed', {
          status: response.status,
          message
        });
        setFeedback({ type: 'error', message });
        return;
      }
      console.log('Bulk delete completed', {
        count: selectedCount,
        selectedSuggestion: selectedBoxSuggestion
      });
      await handleAfterSuccess();
    } catch (err) {
      console.error('Bulk delete request failed', err);
      setFeedback({
        type: 'error',
        message: (err as Error).message || 'Unbekannter Fehler beim Löschen.'
      });
    } finally {
      setIsProcessing(false);
    }
  }

  async function handleBulkUpdateShopStatus(): Promise<void> {
    if (!hasSelection) {
      setFeedback({ type: 'error', message: 'Keine Artikel für die Aktion ausgewählt.' });
      return;
    }

    setFeedback(null);
    shopFormRef.current = { shopartikel: null, veröffentlicht: null, verkaufspreis: null };

    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'Shopstatus setzen',
        message: (
          <ShopStatusForm
            onChange={(values) => {
              shopFormRef.current = values;
            }}
          />
        ),
        confirmLabel: 'Setzen',
        cancelLabel: 'Abbrechen'
      });
    } catch (dialogError) {
      console.error('Shop status confirmation dialog failed', dialogError);
      setFeedback({ type: 'error', message: 'Bestätigung fehlgeschlagen. Bitte erneut versuchen.' });
      return;
    }

    if (!confirmed) {
      return;
    }

    const actor = await ensureActorOrAlert({
      context: 'bulk update shop status',
      resolveActor: effectiveResolveActor
    });
    if (!actor) {
      setFeedback({ type: 'error', message: 'Aktion abgebrochen: Es wurde kein Benutzername angegeben.' });
      return;
    }

    setIsProcessing(true);
    try {
      const { shopartikel, veröffentlicht, verkaufspreis, mietware } = shopFormRef.current;
      console.log('bulk update shop status requested', {
        count: selectedCount,
        shopartikel,
        veröffentlicht,
        verkaufspreis,
        mietware
      });

      const response = await fetch('/api/items/bulk/update-ref', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemIds: selectedIds,
          shopartikel,
          veröffentlicht,
          verkaufspreis,
          ...(typeof mietware === 'boolean' ? { mietware } : {}),
          actor,
          confirm: true
        })
      });

      if (!response.ok) {
        const message = await readErrorMessage(response);
        console.error('Bulk shop status update failed', { status: response.status, message });
        setFeedback({ type: 'error', message });
        return;
      }

      console.log('Bulk shop status update completed', { count: selectedCount });
      await handleAfterSuccess();
      setFeedback({ type: 'info', message: `Shopstatus für ${selectedCount} Artikel aktualisiert.` });
    } catch (err) {
      console.error('Bulk shop status update request failed', err);
      setFeedback({
        type: 'error',
        message: (err as Error).message || 'Unbekannter Fehler beim Setzen des Shopstatus.'
      });
    } finally {
      setIsProcessing(false);
    }
  }

  function handleExportSelection(): void {
    if (!hasSelection) {
      setFeedback({ type: 'error', message: 'Keine Artikel für den Export ausgewählt.' });
      return;
    }

    try {
      const selectedLookup = new Set(selectedIds);
      const selectedRows = selectedItems.filter((item) => selectedLookup.has(item.ItemUUID));
      const csv = buildFilteredItemsCsv(selectedRows);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'filtered-items.csv';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setFeedback({
        type: 'info',
        message: `${selectedRows.length} Artikel als filtered-items.csv exportiert.`
      });
      logger.info?.('Item list selection exported', {
        selectedCount,
        exportedCount: selectedRows.length,
        fileName: 'filtered-items.csv'
      });
    } catch (error) {
      logger.error?.('Failed to export selected items as CSV', {
        selectedCount,
        error
      });
      setFeedback({
        type: 'error',
        message: 'Export fehlgeschlagen. Bitte erneut versuchen.'
      });
    }
  }

  return (
    <div id="bulk-item-action-bar" className="card relocate-card bulk-item-action-bar" data-testid="bulk-item-action-bar">
      <div className="bulk-item-action-bar__summary">
        <strong>{selectionLabel}</strong>
        {isProcessing ? <span className="muted"> Verarbeitung…</span> : null}
        {hasForeign ? (
          <p className="bulk-item-action-bar__notice" role="note" data-testid="bulk-foreign-notice">
            {foreignCount === selectedCount
              ? 'Auswahl gehört anderen Organisationen – Massenaktionen sind nur für eigene Artikel möglich.'
              : `${foreignCount} von ${selectedCount} Artikeln gehören anderen Organisationen – Massenaktionen sind deaktiviert, solange fremde Artikel ausgewählt sind.`}
          </p>
        ) : null}
      </div>
      <div className="bulk-item-action-bar__controls">
        <div className="bulk-item-action-bar__field row">
          <BoxSearchInput
            value={targetBoxId}
            onValueChange={setTargetBoxId}
            onSuggestionSelected={setSelectedBoxSuggestion}
            placeholder="Box-ID oder Standort suchen"
            label="Ziel Behälter-ID"
            disabled={isProcessing}
            allowCreate={false}
            className="bulk-item-action-bar__target"
            inputClassName="bulk-item-action-bar__target-input"
          />
          <button
            className="bulk-item-action-bar__button bulk-item-action-bar__button--primary"
            disabled={writeDisabled}
            onClick={() => {
              void handleBulkMove();
            }}
            type="button"
          >
            <GoMoveToEnd aria-hidden="true" />
            <span>Verschieben</span>
          </button>
        </div>
      </div>

      <div className="bulk-item-action-bar__buttons row">

        <button
          className="bulk-item-action-bar__button"
          disabled={writeDisabled}
          onClick={() => {
            void handleCreateAndMove();
          }}
          type="button"
        >
          <GoPackageDependents aria-hidden="true" />
          <span>In neuen Behälter verschieben</span>
        </button>

        {features['agentic'] && (
          <button
            className="bulk-item-action-bar__button"
            disabled={writeDisabled}
            onClick={() => {
              void handleBulkKi();
            }}
            type="button"
          >
            <GoCpu aria-hidden="true" />
            <span>KI</span>
          </button>
        )}

        {features['agentic'] && (
          <button
            className="bulk-item-action-bar__button"
            disabled={writeDisabled}
            onClick={() => {
              void handleBulkCheck();
            }}
            type="button"
            title="Vorhandene Daten neu prüfen (ohne KI-Lauf) und eindeutig gute Artikel freigeben"
          >
            <GoChecklist aria-hidden="true" />
            <span>Prüfen</span>
          </button>
        )}

        {features['agentic'] && (
          <button
            className="bulk-item-action-bar__button"
            disabled={writeDisabled}
            onClick={() => {
              void handleBulkPrice();
            }}
            type="button"
            title="Preis per KI vorschlagen oder offene Preisvorschläge übernehmen"
          >
            <GoGraph aria-hidden="true" />
            <span>Preis</span>
          </button>
        )}

        {features['erp-sync'] && (
          <button
            className="bulk-item-action-bar__button"
            disabled={writeDisabled}
            onClick={() => {
              void handleBulkSyncToErp();
            }}
            type="button"
          >
            <GoSync aria-hidden="true" />
            <span>Kivi Sync 🥝</span>
          </button>
        )}

        {features.shopware && (adminToken || identity.isPlatformAdmin) ? (
          <button
            className="bulk-item-action-bar__button"
            disabled={writeDisabled}
            onClick={() => {
              void handleBulkSyncToShop();
            }}
            type="button"
            title="Ausgewählte Artikel mit Shopware synchronisieren (nur Admin)"
          >
            <GoSync aria-hidden="true" />
            <span>Shop Sync 🛒</span>
          </button>
        ) : null}

        {features['shopware'] && (
          <button
            className="bulk-item-action-bar__button"
            disabled={writeDisabled}
            onClick={() => {
              void handleBulkUpdateShopStatus();
            }}
            type="button"
          >
            <GoTag aria-hidden="true" />
            <span>Shopstatus</span>
          </button>
        )}

        <button
          className="bulk-item-action-bar__button bulk-item-action-bar__button--danger"
          disabled={writeDisabled}
          onClick={() => {
            void handleBulkDelete();
          }}
          type="button"
        >
          <GoTrash aria-hidden="true" />
          <span>Bestand entfernen</span>
        </button>

        {features['import-export'] && (
          <button
            className="bulk-item-action-bar__button bulk-item-action-bar__button--export"
            disabled={isProcessing || !hasSelection}
            onClick={handleExportSelection}
            type="button"
          >
            <GoDownload aria-hidden="true" />
            <span>Export CSV</span>
          </button>
        )}

        <button
          className="bulk-item-action-bar__button bulk-item-action-bar__button--ghost"
          disabled={isProcessing}
          onClick={onClearSelection}
          type="button"
        >
          <GoXCircle aria-hidden="true" />
          <span>Auswahl aufheben</span>
        </button>
      </div>
      {feedback ? (
        <div
          aria-live="assertive"
          className={`alert ${feedback.type === 'error' ? 'alert-error' : 'alert-info'}`}
          role="alert"
        >
          {feedback.message}
        </div>
      ) : null}
    </div>
  );
}
