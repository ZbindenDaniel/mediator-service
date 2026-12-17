import React, { useCallback, useEffect, useMemo, useRef, useState, useId } from 'react';
import ReactDOM from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { usePanelContext } from '../context/PanelContext';
import DetailTabBar from './DetailTabBar';
import PrintLabelButton from './PrintLabelButton';
import QrScanButton from './QrScanButton';
import RelocateBoxCard from './RelocateBoxCard';
import AddItemToBoxDialog from './AddItemToBoxDialog';
import type { Box, Item, EventLog, BoxDetailResponse } from '../../../models';
import { BOX_COLORS } from '../../../models';
import { formatDateTime } from '../lib/format';
import { groupItemsForDisplay } from '../lib/itemGrouping';
import { ensureUser } from '../lib/user';
import { eventLabel } from '../../../models/event-labels';
import { filterVisibleEvents } from '../utils/eventLogTopics';
import { logger, logError } from '../utils/logger';
import LocationTag from './LocationTag';
import { dialogService } from './dialog';
import LoadingPage from './LoadingPage';
import QualityBadge from './QualityBadge';
import { useFeatures } from '../context/FeaturesContext';
import { BOX_TAB_FEATURES, resolveTab } from '../lib/tabFeatures';

// TODO(agent): Verify the LocationTag rendering still aligns with the detailed box metadata layout.
// TODO(agent): Confirm location tags remain navigable only when LocationId is valid and link targets are encoded correctly.
// TODO(agent): Audit box label fallbacks here if backend label fields change.
// TODO(agent): Confirm shelf box lists align with relocation rules before expanding shelf detail UI.
// TODO(agent): Evaluate consolidating box photo preview modal with ItemMediaGallery once use cases align.
// TODO(agent): Audit remaining box detail form fields to ensure LocationId/Label handling is consistent after legacy migration.
// TODO(agent): Confirm note-only box updates preserve stored labels after label input removal.
// TODO(grouped-box-items): Align grouped box item display with forthcoming backend grouped payloads.
// TODO(bulk-display): Recheck Einheit=Menge quantity display once box detail payloads are refined.
// TODO(agent): Add shared focus styling for clickable table rows once global table styles support it.
// TODO(bulk-display): Validate displayCount fallback logic for Menge rows after backend grouping changes.
// TODO(box-detail-layout): Validate box detail summary grid alignment across breakpoints.
// TODO(box-detail-layout): Confirm print label placement still aligns with shelf detail card height in the summary grid.
// TODO(agent): Reassess shelf label/notes editing once shelf tagging conventions stabilize.
// TODO(mobile-box-detail): Keep box detail container width constrained to the viewport on small screens.
// TODO(qr-relocate): Add explicit QR return intents in scanner navigation state once relocation/add-item ownership is fully formalized.
// TODO(box-detail-link-style): Revisit shared box-accent link styling once card header action tokens are centralized.

interface Props {
  boxId: string;
}

// Matches the .box-list-row--shelf fallback accent in styles.scss.
const SHELF_DEFAULT_COLOR = '#3b82f6';
// Reuse the Standort palette as picker suggestions; slice drops alpha (e.g. Pink's '#d8698eff') that <input type="color"> rejects.
const SHELF_COLOR_SWATCHES = Array.from(new Set(BOX_COLORS.map((color) => color.hex.slice(0, 7).toLowerCase())));

function resolveActorName(actor?: string | null): string {
  return actor && actor.trim() ? actor : 'System';
}

function resolveDisplayCount(group: ReturnType<typeof groupItemsForDisplay>[number]): number {
  try {
    if (typeof group.displayCount === 'number' && Number.isFinite(group.displayCount)) {
      return group.displayCount;
    }
    const fallback = group.isBulk && Number.isFinite(group.totalStock) ? group.totalStock : group.summary.count;
    logger.warn?.('Invalid grouped displayCount in box detail row', {
      groupKey: group.key,
      displayCount: group.displayCount,
      totalStock: group.totalStock,
      isBulk: group.isBulk,
      fallback
    });
    return fallback;
  } catch (error) {
    logError('Failed to resolve grouped display count in box detail row', error, {
      groupKey: group.key,
      displayCount: group.displayCount,
      totalStock: group.totalStock,
      isBulk: group.isBulk
    });
    return group.summary.count;
  }
}

function resolveContainerLabel(group: ReturnType<typeof groupItemsForDisplay>[number]): string {
  try {
    const representative = group.representative;
    const shelfLabel = (typeof group.summary.ShelfLabel === 'string' && group.summary.ShelfLabel.trim())
      ? group.summary.ShelfLabel.trim()
      : (typeof representative?.ShelfLabel === 'string' && representative.ShelfLabel?.trim() ? representative.ShelfLabel.trim() : '');
    const boxId = typeof group.summary.BoxID === 'string' && group.summary.BoxID.trim()
      ? group.summary.BoxID.trim()
      : (typeof representative?.BoxID === 'string' && representative.BoxID.trim() ? representative.BoxID.trim() : '');
    return shelfLabel || boxId || 'Lose im Regal';
  } catch (error) {
    logError('Failed to resolve grouped item container label in box detail row', error, {
      groupKey: group.key,
      summaryBoxId: group.summary.BoxID,
      representativeItemId: group.representative?.ItemUUID
    });
    return 'Lose im Regal';
  }
}


export default function BoxDetail({ boxId }: Props) {
  const [box, setBox] = useState<Box | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [events, setEvents] = useState<EventLog[]>([]);
  type NoteFeedback = { type: 'info' | 'success' | 'error'; message: string } | null;

  const [note, setNote] = useState('');
  const [label, setLabel] = useState('');
  // '' = no custom colour (list falls back to the default shelf accent).
  const [shelfColor, setShelfColor] = useState('');
  const [noteFeedback, setNoteFeedback] = useState<NoteFeedback>(null);
  const [shelfFeedback, setShelfFeedback] = useState<NoteFeedback>(null);
  const [isSavingNote, setIsSavingNote] = useState(false);
  const [isSavingShelfDetails, setIsSavingShelfDetails] = useState(false);
  const [photoPreview, setPhotoPreview] = useState('');
  const [photoUpload, setPhotoUpload] = useState<string | null>(null);
  const [photoRemoved, setPhotoRemoved] = useState(false);
  const [photoLoadError, setPhotoLoadError] = useState(false);
  const [removalStatus, setRemovalStatus] = useState<Record<string, string>>({});
  const [showAdd, setShowAdd] = useState(false);
  const [showRelocate, setShowRelocate] = useState(false);
  const [qrReturnPayload, setQrReturnPayload] = useState<{ id: string; rawPayload?: string; intent?: 'add-item' | 'relocate-box' | 'shelf-add-box' } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isPhotoModalOpen, setIsPhotoModalOpen] = useState(false);
  type BoxStub = { Id: string; ShelfId: string; Description: string; NumberLooseItems: number; CreatedAt: string; CreatedBy: string; Notes: string | null };
  const [stubs, setStubs] = useState<BoxStub[]>([]);
  const [stubsLoading, setStubsLoading] = useState(false);
  const [stubsError, setStubsError] = useState<string | null>(null);
  const [stubDescription, setStubDescription] = useState('');
  const [stubLooseItems, setStubLooseItems] = useState(0);
  const [stubNotes, setStubNotes] = useState('');
  const [isAddingStub, setIsAddingStub] = useState(false);
  const [addStubFeedback, setAddStubFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const photoModalRef = useRef<HTMLDivElement | null>(null);
  const photoDialogTitleId = useId();
  const boxPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const groupedItems = useMemo(() => groupItemsForDisplay(items, { logContext: 'box-detail-grouping' }), [items]);
  const normalizedLocationId = useMemo(() => {
    if (typeof box?.LocationId !== 'string') {
      return '';
    }
    try {
      return box.LocationId.trim();
    } catch (error) {
      logError('Failed to normalize box location link target', error, { boxId: box?.BoxID, locationId: box?.LocationId });
      return '';
    }
  }, [box?.BoxID, box?.LocationId]);
  const shouldLinkLocation = Boolean(normalizedLocationId);
  const { activeTab, setEntity, setMainView, setPanelDetailLabel } = usePanelContext();
  const features = useFeatures();
  const handleRowNavigate = useCallback((itemId: string | null | undefined, source: 'click' | 'keyboard') => {
    if (!itemId) {
      logger.warn('Attempted to navigate from box detail row without item id', { boxId, source });
      return;
    }

    try {
      logger.info('Navigating to item detail from box detail row', { boxId, itemId, source });
      setEntity('item', itemId);
    } catch (error) {
      logError('Failed to navigate to item detail from box detail row', error, { boxId, itemId, source });
    }
  }, [boxId, setEntity]);

  const handleNavigateToItems = useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    const resolvedBoxId = box?.BoxID || boxId;
    try {
      const encodedBoxId = encodeURIComponent(resolvedBoxId);
      logger.info('Navigating from box detail to item list with box filter', {
        source: 'box-detail',
        boxId: resolvedBoxId
      });
      // Use setMainView so panel state (entity/id/tab) is preserved in the URL.
      // This keeps BoxDetail visible in the right panel after switching to items view.
      setMainView('items', { box: encodedBoxId });
    } catch (error) {
      logError('Failed to navigate from box detail to item list with box filter', error, {
        source: 'box-detail',
        boxId: resolvedBoxId
      });
    }
  }, [box?.BoxID, boxId, setMainView]);

  const itemsListRoute = useMemo(() => {
    const resolvedBoxId = box?.BoxID || boxId;
    try {
      return `/items?box=${encodeURIComponent(resolvedBoxId)}`;
    } catch (error) {
      logError('Failed to build box-detail item list route', error, {
        source: 'box-detail',
        boxId: resolvedBoxId
      });
      return '/items';
    }
  }, [box?.BoxID, boxId]);

  useEffect(() => {
    if (!location.state || typeof location.state !== 'object') {
      return;
    }
    const state = location.state as { qrReturn?: { id?: unknown; rawPayload?: unknown; intent?: unknown } };
    if (!state.qrReturn) {
      return;
    }
    try {
      const id = typeof state.qrReturn.id === 'string' ? state.qrReturn.id.trim() : '';
      if (!id) {
        logger.warn?.('BoxDetail: ignoring QR return payload with empty id', { boxId, qrReturn: state.qrReturn });
        return;
      }
      const rawIntent = typeof state.qrReturn.intent === 'string' ? state.qrReturn.intent.trim() : '';
      const intent = rawIntent === 'add-item' || rawIntent === 'relocate-box' || rawIntent === 'shelf-add-box'
        ? rawIntent
        : undefined;
      const prefix = id.slice(0, 2).toUpperCase();
      const shouldOpenAddItem = prefix === 'I-' && (intent === undefined || intent === 'add-item');
      logger.info?.('BoxDetail: evaluating QR return payload', {
        boxId,
        id,
        prefix,
        intent: intent ?? 'legacy-none',
        shouldOpenAddItem
      });
      if (!shouldOpenAddItem) {
        logger.info?.('BoxDetail: ignoring QR return payload for add-item dialog', { boxId, id, prefix, intent: intent ?? 'legacy-none' });
        try {
          navigate(location.pathname, { replace: true, state: {} });
        } catch (error) {
          logError('BoxDetail: failed to clear QR return location state', error, { boxId, id });
        }
        return;
      }
      const rawPayload = typeof state.qrReturn.rawPayload === 'string' ? state.qrReturn.rawPayload : undefined;
      setQrReturnPayload({ id, rawPayload, intent });
      setShowAdd(true);
      logger.info?.('BoxDetail: received QR return payload for add-item dialog', { boxId, id, prefix, intent: intent ?? 'legacy-none' });
      try {
        navigate(location.pathname, { replace: true, state: {} });
      } catch (error) {
        logError('BoxDetail: failed to clear QR return location state', error, { boxId, id });
      }
    } catch (error) {
      logError('BoxDetail: failed to process QR return payload', error, { boxId });
    }
  }, [boxId, location.pathname, location.state, navigate]);

  async function handleDeleteBox() {
    if (!box) return;

    let confirmed = false;
    const actor = await ensureUser();
    if (!actor) {
      try {
        await dialogService.alert({
          title: 'Aktion nicht möglich',
          message: 'Bitte zuerst oben den Benutzer setzen.'
        });
      } catch (error) {
        console.error('Failed to display agentic cancel user alert', error);
      }
      return;
    }
    if (items.length > 0) {
      console.info('Box deletion blocked because items remain', { boxId: box.BoxID, itemCount: items.length });
      try {
        await dialogService.alert({
          title: 'Löschen nicht möglich',
          message: 'Bitte entnehmen Sie zuerst alle Artikel aus dem Behälter.'
        });
      } catch (error) {
        console.error('Failed to display non-empty box deletion alert', error);
      }
      return;
    }
    try {
      confirmed = await dialogService.confirm({
        title: 'Behälter löschen',
        message: 'Behälter wirklich löschen?',
        confirmLabel: 'Löschen',
        cancelLabel: 'Abbrechen'
      });
    } catch (error) {
      console.error('Failed to confirm box deletion', error);
      return;
    }

    if (!confirmed) {
      console.log('Box deletion cancelled', { boxId: box.BoxID });
      return;
    }
    try {
      const res = await fetch(`/api/boxes/${encodeURIComponent(box.BoxID)}/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor, confirm: true })
      });
      if (res.ok) {
        navigate('/');
      } else {
        const j = await res.json().catch(() => ({}));
        const message = j.error === 'box not empty' ? 'Behälter enthält noch Artikel' : 'Löschen fehlgeschlagen';
        try {
          await dialogService.alert({
            title: 'Fehler',
            message
          });
        } catch (error) {
          console.error('Failed to show box deletion failure alert', error);
        }
        console.error('Failed to delete box', res.status);
      }
    } catch (err) {
      console.error('Failed to delete box', err);
    }
  }

  async function removeItem(itemId: string) {
    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: 'Entnahme bestätigen',
        message: 'Entnehmen?',
        confirmLabel: 'Entnehmen',
        cancelLabel: 'Abbrechen'
      });
    } catch (error) {
      console.error('Failed to confirm item removal', error);
      setRemovalStatus(prev => ({ ...prev, [itemId]: 'Entnahme fehlgeschlagen' }));
      return;
    }

    if (!confirmed) {
      console.log('Item removal cancelled', { itemId });
      setRemovalStatus(prev => ({ ...prev, [itemId]: 'Entnahme abgebrochen' }));
      return;
    }
    console.log('Item removal confirmed', { itemId });
    const actor = await ensureUser();
    if (!actor) {
      console.info('Box item removal aborted: missing username.');
      try {
        await dialogService.alert({
          title: 'Aktion nicht möglich',
          message: 'Bitte zuerst oben den Benutzer setzen.'
        });
      } catch (error) {
        console.error('Failed to display missing user alert for box item removal', error);
      }

      return;
    }
    try {
      const res = await fetch(`/api/items/${encodeURIComponent(itemId)}/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor })
      });
      if (res.ok) {
        setRemovalStatus(prev => ({ ...prev, [itemId]: 'Entnahme erfolgreich' }));
        await load({ showSpinner: false });
        console.log('Item removal succeeded', { itemId });
      } else {
        console.error('Failed to remove item', res.status);
        setRemovalStatus(prev => ({ ...prev, [itemId]: 'Entnahme fehlgeschlagen' }));
      }
    } catch (err) {
      console.error('Failed to remove item', err);
      setRemovalStatus(prev => ({ ...prev, [itemId]: 'Entnahme fehlgeschlagen' }));
    }
  }
  async function load(options?: { showSpinner?: boolean }) {
    const showSpinner = Boolean(options?.showSpinner);
    if (showSpinner) {
      setIsLoading(true);
    }
    setLoadError(null);
    console.info('Loading box details', { boxId, showSpinner });
    try {
      const res = await fetch(`/api/boxes/${encodeURIComponent(boxId)}`);
      if (res.ok) {
        let data: BoxDetailResponse;
        try {
          data = await res.json();
        } catch (parseError) {
          console.error('Failed to parse box detail response', { boxId, error: parseError });
          setLoadError('Behälter konnte nicht geladen werden.');
          setBox(null);
          setItems([]);
          setEvents([]);
          setNote('');
          setPhotoPreview('');
          setPhotoUpload(null);
          setPhotoRemoved(false);
          return;
        }
        setBox(data.box);
        setNote(data.box?.Notes || '');
        setLabel(typeof data.box?.Label === 'string' ? data.box.Label : '');
        setShelfColor(typeof data.box?.Color === 'string' ? data.box.Color : '');
        setPanelDetailLabel(typeof data.box?.Label === 'string' && data.box.Label.trim() ? `${data.box.Label.trim()} – ${boxId}` : boxId);
        setNoteFeedback(null);
        setShelfFeedback(null);
        const nextPhotoPath = typeof data.box?.PhotoPath === 'string' ? data.box.PhotoPath.trim() : '';
        setPhotoPreview(nextPhotoPath);
        setPhotoUpload(null);
        setPhotoRemoved(false);
        setItems(data.items || []);
        setEvents(Array.isArray(data.events) ? filterVisibleEvents(data.events) : []);
        if (Array.isArray(data.containedBoxes)) {
          logger.info?.('Box detail loaded contained boxes for shelf context', {
            boxId,
            containedBoxes: data.containedBoxes.length
          });
        } else if (Array.isArray((data as any).boxes)) {
          console.warn('Box detail response used legacy boxes field', { boxId });
        } else {
          if (data.containedBoxes !== undefined) {
            console.warn('Box detail containedBoxes was not an array', { boxId });
          }
        }
        setLoadError(null);
      } else {
        console.error('Failed to fetch box', res.status);
        setBox(null);
        setItems([]);
        setEvents([]);
        setNote('');
        setPhotoPreview('');
        setPhotoUpload(null);
        setPhotoRemoved(false);
        setLoadError(res.status === 404 ? 'Behälter wurde nicht gefunden.' : 'Behälter konnte nicht geladen werden.');
      }
    } catch (err) {
      console.error('Failed to fetch box', err);
      setLoadError('Behälter konnte nicht geladen werden.');
      setPhotoPreview('');
      setPhotoUpload(null);
      setPhotoRemoved(false);
    } finally {
      if (showSpinner) {
        setIsLoading(false);
      }
    }
  }

  const loadStubs = useCallback(async () => {
    if (!box?.BoxID) return;
    setStubsLoading(true);
    setStubsError(null);
    try {
      const res = await fetch(`/api/stubs?shelfId=${encodeURIComponent(box.BoxID)}`);
      if (res.ok) {
        const data = await res.json();
        setStubs(data.stubs ?? []);
      } else {
        setStubsError('Stubs konnten nicht geladen werden.');
      }
    } catch {
      setStubsError('Stubs konnten nicht geladen werden.');
    } finally {
      setStubsLoading(false);
    }
  }, [box?.BoxID]);

  const handleAddStub = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!box?.BoxID || !stubDescription.trim()) return;
    const actor = await ensureUser();
    if (!actor) {
      setAddStubFeedback({ type: 'error', message: 'Bitte zuerst Benutzer setzen.' });
      return;
    }
    setIsAddingStub(true);
    setAddStubFeedback(null);
    try {
      const res = await fetch('/api/stubs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shelfId: box.BoxID,
          description: stubDescription.trim(),
          numberLooseItems: stubLooseItems,
          notes: stubNotes.trim() || null,
          createdBy: actor,
        }),
      });
      if (res.ok) {
        setStubDescription('');
        setStubLooseItems(0);
        setStubNotes('');
        setAddStubFeedback({ type: 'success', message: 'Gefundenes hinzugefügt.' });
        await loadStubs();
      } else {
        const j = await res.json().catch(() => ({}));
        setAddStubFeedback({ type: 'error', message: j.error ?? 'Hinzufügen fehlgeschlagen.' });
      }
    } catch {
      setAddStubFeedback({ type: 'error', message: 'Hinzufügen fehlgeschlagen.' });
    } finally {
      setIsAddingStub(false);
    }
  }, [box?.BoxID, stubDescription, stubLooseItems, stubNotes, loadStubs]);

  useEffect(() => {
    void load({ showSpinner: true });
    return () => setPanelDetailLabel(null);
  }, [boxId]);

  useEffect(() => {
    if (resolveTab(activeTab, 'info', BOX_TAB_FEATURES, features) === 'stubs') {
      void loadStubs();
    }
  }, [activeTab, features, loadStubs]);

  useEffect(() => {
    if (!isPhotoModalOpen) {
      return undefined;
    }

    function handleKeydown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsPhotoModalOpen(false);
        console.info('Closed box photo modal via keyboard', { boxId });
      }
    }

    window.addEventListener('keydown', handleKeydown);
    return () => {
      window.removeEventListener('keydown', handleKeydown);
    };
  }, [boxId, isPhotoModalOpen]);

  useEffect(() => {
    if (isPhotoModalOpen && photoModalRef.current) {
      photoModalRef.current.focus();
    }
  }, [isPhotoModalOpen]);

  useEffect(() => {
    if (!photoPreview && isPhotoModalOpen) {
      setIsPhotoModalOpen(false);
      console.info('Closed box photo modal after preview reset', { boxId });
    }
  }, [boxId, isPhotoModalOpen, photoPreview]);

  const openPhotoModal = useCallback(() => {
    if (!photoPreview) {
      console.warn('Attempted to open box photo modal without preview', { boxId });
      return;
    }
    setIsPhotoModalOpen(true);
    console.info('Opened box photo modal', { boxId });
  }, [boxId, photoPreview]);

  const closePhotoModal = useCallback(() => {
    setIsPhotoModalOpen(false);
    console.info('Closed box photo modal', { boxId });
  }, [boxId]);

  const saveBoxNoteAndPhoto = useCallback(async ({
    photoData,
    removePhotoOverride,
    source
  }: {
    photoData?: string | null;
    removePhotoOverride?: boolean;
    source: 'note-form' | 'photo-upload';
  }) => {
    if (!box) {
      return;
    }
    const actor = await ensureUser();
    if (!actor) {
      console.info('Box note save aborted: missing username.', { source });
      try {
        await dialogService.alert({
          title: 'Aktion nicht möglich',
          message: 'Bitte zuerst oben den Benutzer setzen.'
        });
      } catch (error) {
        console.error('Failed to display missing user alert for note save', error);
      }
      return;
    }
    try {
      setIsSavingNote(true);
      setNoteFeedback({ type: 'info', message: 'Speichern…' });
      console.info('Saving box note', { boxId: box.BoxID, source });
      const payload: Record<string, unknown> = { notes: note, actor };
      if (typeof box.LocationId === 'string' && box.LocationId.trim()) {
        payload.LocationId = box.LocationId.trim();
      }
      const resolvedPhotoUpload = typeof photoData === 'string' ? photoData : photoUpload;
      const resolvedRemovePhoto = typeof removePhotoOverride === 'boolean' ? removePhotoOverride : photoRemoved;
      if (resolvedPhotoUpload) {
        payload.photo = resolvedPhotoUpload;
      } else if (resolvedRemovePhoto) {
        payload.removePhoto = true;
      }
      const res = await fetch(`/api/boxes/${encodeURIComponent(box.BoxID)}/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      let responseBody: any = null;
      try {
        responseBody = await res.json();
      } catch (parseErr) {
        console.error('Failed to parse box note response', parseErr);
      }
      if (res.ok) {
        const nextPhotoPath = typeof responseBody?.photoPath === 'string' ? responseBody.photoPath.trim() : '';
        setBox(b => b ? { ...b, Notes: note, PhotoPath: nextPhotoPath || null } : b);
        setPhotoPreview(nextPhotoPath);
        setPhotoUpload(null);
        setPhotoRemoved(false);
        setNoteFeedback({ type: 'success', message: 'Notiz gespeichert' });
        console.info('Box note saved', { boxId: box.BoxID, hasPhoto: Boolean(nextPhotoPath), source });
      } else {
        let errorMessage = `Speichern fehlgeschlagen (Status ${res.status})`;
        const errorBody = responseBody;
        if (errorBody?.error) {
          errorMessage = `Speichern fehlgeschlagen: ${errorBody.error}`;
        }
        console.error('Note save request failed', { boxId: box.BoxID, status: res.status, source });
        setNoteFeedback({ type: 'error', message: errorMessage });
      }
    } catch (err) {
      console.error('Note save failed', err);
      setNoteFeedback({ type: 'error', message: 'Speichern fehlgeschlagen' });
    } finally {
      setIsSavingNote(false);
    }
  }, [box, boxId, note, photoRemoved, photoUpload]);

  const saveShelfDetails = useCallback(async () => {
    if (!box) {
      return;
    }
    const actor = await ensureUser();
    if (!actor) {
      console.info('Shelf detail save aborted: missing username.');
      try {
        await dialogService.alert({
          title: 'Aktion nicht möglich',
          message: 'Bitte zuerst oben den Benutzer setzen.'
        });
      } catch (error) {
        logError('Failed to display missing user alert for shelf detail save', error, { boxId: box.BoxID });
      }
      return;
    }
    try {
      setIsSavingShelfDetails(true);
      setShelfFeedback({ type: 'info', message: 'Speichern…' });
      const trimmedLabel = label.trim();
      const trimmedNotes = note.trim();
      logger.info('[shelf-detail] Saving shelf label/notes', {
        boxId: box.BoxID,
        hasLabel: Boolean(trimmedLabel),
        hasNotes: Boolean(trimmedNotes),
        color: shelfColor || null
      });
      const payload = {
        actor,
        Label: trimmedLabel,
        notes: trimmedNotes,
        color: shelfColor
      };
      const res = await fetch(`/api/boxes/${encodeURIComponent(box.BoxID)}/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const responseBody = await res.json().catch(() => ({}));
      if (res.ok) {
        setBox((current) => current ? { ...current, Label: trimmedLabel || null, Notes: trimmedNotes, Color: shelfColor || null } : current);
        setShelfFeedback({ type: 'success', message: 'Regal gespeichert' });
        logger.info('[shelf-detail] Shelf label/notes saved', { boxId: box.BoxID, status: res.status });
      } else {
        const errorMessage = responseBody?.error
          ? `Speichern fehlgeschlagen: ${responseBody.error}`
          : `Speichern fehlgeschlagen (Status ${res.status})`;
        setShelfFeedback({ type: 'error', message: errorMessage });
        logger.warn('[shelf-detail] Shelf label/notes update failed', {
          boxId: box.BoxID,
          status: res.status,
          error: responseBody?.error
        });
      }
    } catch (error) {
      logError('Shelf label/notes update failed', error, { boxId: box.BoxID });
      setShelfFeedback({ type: 'error', message: 'Speichern fehlgeschlagen' });
    } finally {
      setIsSavingShelfDetails(false);
    }
  }, [box, label, note, shelfColor]);

  // TODO(box-detail-photo-autosave): Add retry/backoff support for repeated photo save failures.
  const handlePhotoFileChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) {
      return;
    }
    try {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== 'string') {
          console.warn('Box photo reader produced non-string result');
          return;
        }
        const preparedPhotoData = reader.result;
        setPhotoPreview(preparedPhotoData);
        setPhotoUpload(preparedPhotoData);
        setPhotoRemoved(false);
        console.info('Prepared box photo upload preview', { boxId, size: file.size });
        void saveBoxNoteAndPhoto({ photoData: preparedPhotoData, removePhotoOverride: false, source: 'photo-upload' })
          .catch((error) => {
            logError('Failed to auto-save box photo after selection', error, { boxId });
          });
      };
      reader.onerror = (error) => {
        console.error('Failed to read selected box photo', error);
      };
      reader.onloadend = () => {
        try {
          input.value = '';
        } catch (resetErr) {
          console.warn('Failed to reset box photo input after selection', resetErr);
        }
      };
      reader.readAsDataURL(file);
    } catch (error) {
      console.error('Failed to prepare box photo upload', error);
    }
  }, [boxId, saveBoxNoteAndPhoto]);

  const handlePhotoRemove = useCallback(() => {
    try {
      setPhotoPreview('');
      setPhotoUpload(null);
      setPhotoRemoved(true);
      console.info('Marked box photo for removal', { boxId });
    } catch (error) {
      console.error('Failed to mark box photo for removal', error);
    }
  }, [boxId]);

  const handlePhotoImageError = useCallback(() => {
    console.error('Failed to render box photo preview', { boxId });
    setPhotoLoadError(true);
  }, [boxId]);

  useEffect(() => { setPhotoLoadError(false); }, [photoPreview]);

  // TODO: Replace client-side slicing once the activities page provides pagination.
  const displayedEvents = useMemo(() => events.slice(0, 5), [events]);

  const isShelf = useMemo(() => {
    if (!box?.BoxID) {
      return false;
    }
    try {
      return box.BoxID.trim().toUpperCase().startsWith('S-');
    } catch (error) {
      console.error('Failed to evaluate shelf box id', error);
      return false;
    }
  }, [box?.BoxID]);

  const isBoxRelocatable = useMemo(() => {
    if (!box?.BoxID) {
      return false;
    }
    try {
      return box.BoxID.trim().toUpperCase().startsWith('B');
    } catch (error) {
      console.error('Failed to evaluate relocatable box id', error);
      return false;
    }
  }, [box?.BoxID]);

  const effectiveTab = resolveTab(activeTab, 'info', BOX_TAB_FEATURES, features);

  if (isLoading) {
    return <LoadingPage message="Behälter wird geladen…" />;
  }

  if (loadError && !box) {
    // TODO: Replace basic retry UI with shared error boundary once available.
    return (
      <div className="container box box-detail-container">
        <div className="grid landing-grid">
          <div className="card">
            <h2>Fehler beim Laden</h2>
            <p className="muted">{loadError}</p>
            <div className='row'>
              <button type="button" className="btn" onClick={() => void load({ showSpinner: true })}>
                Erneut versuchen
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <DetailTabBar />
      <div className="panel-tab-body">

        {/* Action button group — always visible */}
        {box && (
          <div className="tab-actions">
            <PrintLabelButton boxId={box.BoxID} inline />
            {features['qr-scan'] && (
              <button
                type="button"
                className="btn mobile-only"
                onClick={() => navigate(`/placement/${encodeURIComponent(box.BoxID)}?mode=items`)}
              >
                Einscannen
              </button>
            )}
            <QrScanButton
              searchTarget={box.BoxID}
              searchLabel={box.Label ?? box.BoxID}
              label="Suchen"
              textOnly
            />
            {isShelf && features['qr-scan'] && (
              <button
                type="button"
                className="btn mobile-only"
                onClick={() => navigate(`/placement/${encodeURIComponent(box.BoxID)}?mode=boxes`)}
              >
                Behälter einlagern
              </button>
            )}
            {isBoxRelocatable && (
              <button type="button" className="btn" onClick={() => setShowRelocate((prev) => !prev)}>
                Umlagern
              </button>
            )}
            <button type="button" className="btn btn--danger" onClick={handleDeleteBox}>Löschen</button>
          </div>
        )}

        {showRelocate && box && isBoxRelocatable && ReactDOM.createPortal(
          <div className="dialog-overlay" role="presentation" onClick={() => setShowRelocate(false)}>
            <div
              className="dialog-content"
              role="dialog"
              aria-modal="true"
              aria-label="Behälter umlagern"
              onClick={(e) => e.stopPropagation()}
            >
              <RelocateBoxCard
                boxId={box.BoxID}
                onMoved={() => { setShowRelocate(false); void load({ showSpinner: false }); }}
              />
            </div>
          </div>,
          document.body
        )}

        {box ? (
          <>
            {effectiveTab === 'info' && (
              <div className="card">
                <h2 className="mono">{box.BoxID}</h2>
                <table className="details details--kv">
                  <tbody>
                    <tr>
                      <th>Standort</th>
                      <td>
                        {shouldLinkLocation ? (
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => setEntity('box', normalizedLocationId)}
                            aria-label="Zum Regal"
                          >
                            <LocationTag locationKey={box.LocationId} labelOverride={box.Label} />
                          </button>
                        ) : (
                          <LocationTag locationKey={box.LocationId} labelOverride={box.Label} />
                        )}
                      </td>
                    </tr>
                    <tr>
                      <th>Artikel</th>
                      <td>{groupedItems.length} {groupedItems.length === 1 ? 'Typ' : 'Typen'}{items.length !== groupedItems.length ? `, ${items.length} Stk` : ''}</td>
                    </tr>
                    {(() => {
                      const totalWeight = items.reduce((sum, i) => sum + (typeof i.Gewicht_kg === 'number' ? i.Gewicht_kg : 0), 0);
                      return totalWeight > 0 ? (
                        <tr>
                          <th>Gewicht</th>
                          <td>{totalWeight % 1 === 0 ? totalWeight : totalWeight.toFixed(2)} kg</td>
                        </tr>
                      ) : null;
                    })()}
                    <tr>
                      <th>Platziert am</th>
                      <td>{box.PlacedAt ? formatDateTime(box.PlacedAt) : '—'}</td>
                    </tr>
                    <tr>
                      <th>Platziert von</th>
                      <td>{box.PlacedBy ?? '—'}</td>
                    </tr>
                    <tr>
                      <th>Letzte Inventur</th>
                      <td>
                        {box.LastInventoryDate ? formatDateTime(box.LastInventoryDate) : '—'}
                        {box.InventoryPending && <span className="box-list-inventory-due">fällig</span>}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}

            {effectiveTab === 'notizen' && (
              <>
                {isBoxRelocatable && (
                  <div className="card">
                    <h3>Notizen</h3>
                    <form onSubmit={async (e) => { e.preventDefault(); await saveBoxNoteAndPhoto({ source: 'note-form' }); }}>
                      <div className="row">
                        <label htmlFor="box-note-photo">Foto</label>
                        <div className="note-photo-controls">
                          {photoPreview ? (
                            <div className="note-photo-preview">
                              {photoLoadError ? (
                                <p className="muted">Foto konnte nicht geladen werden.</p>
                              ) : (
                                <figure className="item-media-gallery__item" style={{ maxWidth: '240px' }}>
                                  <img
                                    src={photoPreview}
                                    alt="Aktuelles Box-Foto"
                                    style={{ maxWidth: '240px', maxHeight: '180px', display: 'block', cursor: 'pointer' }}
                                    onClick={openPhotoModal}
                                    onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openPhotoModal(); } }}
                                    role="button"
                                    tabIndex={0}
                                    aria-haspopup="dialog"
                                    aria-label="Box-Foto vergrößern"
                                    onError={handlePhotoImageError}
                                  />
                                </figure>
                              )}
                              <div className="row">
                                <button type="button" className="btn btn--danger" onClick={handlePhotoRemove}>Foto entfernen</button>
                              </div>
                            </div>
                          ) : (
                            <p className="muted">Kein Foto gespeichert.</p>
                          )}
                          {photoRemoved ? <p className="muted">Foto wird nach dem Speichern entfernt.</p> : null}
                          <input type="file" id="box-note-photo" name="box-note-photo" accept="image/*" onChange={handlePhotoFileChange} />
                        </div>
                      </div>
                      <div className="row">
                        <textarea value={note} onChange={(e) => { setNote(e.target.value); if (noteFeedback && noteFeedback.type !== 'info') setNoteFeedback(null); }} rows={Math.max(3, note.split('\n').length)} />
                      </div>
                      <div className="row">
                        <button type="submit" disabled={isSavingNote}>Speichern</button>
                      </div>
                      {noteFeedback && (
                        <div className="row">
                          <span className="muted" role={noteFeedback.type === 'error' ? 'alert' : 'status'} style={noteFeedback.type === 'error' ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>
                            {noteFeedback.message}
                          </span>
                        </div>
                      )}
                    </form>
                  </div>
                )}
                {isShelf && (
                  <div className="card">
                    <h3>Regal-Details</h3>
                    <form onSubmit={async (event) => { event.preventDefault(); await saveShelfDetails(); }}>
                      <div className="row">
                        <label htmlFor="shelf-label">Label</label>
                        <input id="shelf-label" type="text" value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Regalname" disabled={isSavingShelfDetails} />
                      </div>
                      <div className="row">
                        <label htmlFor="shelf-color">Farbe</label>
                        <div className="shelf-color-picker">
                          {/* Native picker can't be empty, so "no colour" is tracked separately and shown as the default accent. */}
                          <input
                            id="shelf-color"
                            type="color"
                            list="shelf-color-swatches"
                            value={shelfColor || SHELF_DEFAULT_COLOR}
                            onChange={(event) => { setShelfColor(event.target.value); if (shelfFeedback && shelfFeedback.type !== 'info') setShelfFeedback(null); }}
                            disabled={isSavingShelfDetails}
                          />
                          <datalist id="shelf-color-swatches">
                            {SHELF_COLOR_SWATCHES.map((hex) => <option key={hex} value={hex} />)}
                          </datalist>
                          <span className="muted">{shelfColor || 'Standard'}</span>
                          {shelfColor ? (
                            <button type="button" className="btn" onClick={() => setShelfColor('')} disabled={isSavingShelfDetails}>Zurücksetzen</button>
                          ) : null}
                        </div>
                      </div>
                      <div className="row">
                        <label htmlFor="shelf-notes">Notizen</label>
                        <textarea id="shelf-notes" value={note} onChange={(event) => { setNote(event.target.value); if (shelfFeedback && shelfFeedback.type !== 'info') setShelfFeedback(null); }} rows={Math.max(3, note.split('\n').length)} disabled={isSavingShelfDetails} />
                      </div>
                      <div className="row">
                        <button type="submit" disabled={isSavingShelfDetails}>Speichern</button>
                      </div>
                      {shelfFeedback && (
                        <div className="row">
                          <span className="muted" role={shelfFeedback.type === 'error' ? 'alert' : 'status'} style={shelfFeedback.type === 'error' ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>
                            {shelfFeedback.message}
                          </span>
                        </div>
                      )}
                    </form>
                  </div>
                )}
                {!isBoxRelocatable && !isShelf && (
                  <p className="muted">Keine Notizen für diesen Behältertyp.</p>
                )}
              </>
            )}

            {effectiveTab === 'items' && (
              <div className="card">
                <div className="tab-actions">
                  <button type="button" className="btn" onClick={() => navigate(`/items/new?box=${encodeURIComponent(boxId)}`)}>Neu</button>
                  <button type="button" className="btn" onClick={() => setShowAdd(true)}>Hinzufügen</button>
                  <button>
                    <Link
                      to={itemsListRoute}
                      onClick={handleNavigateToItems}
                      className="btn"
                    >Artikelliste</Link>
                  </button>
                </div>
                <div className="item-list-wrapper">
                  <table className="item-list">
                    <thead>
                      <tr className="item-list-header">
                        <th className="col-number">A-Nr</th>
                        <th className="col-desc">Artikel</th>
                        <th className="col-stock optional-column">Anzahl</th>
                        <th className="col-quality optional-column">Qualität</th>
                        <th className="col-subcategory optional-column">Unterkategorie A</th>
                        <th className="col-location optional-column">Standort</th>
                        <th className="col-actions">Aktionen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {groupedItems.length ? (
                        groupedItems.map((group) => {
                          const representative = group.representative;
                          const representativeId = group.summary.representativeItemId;
                          const subcategoryValue = group.summary.Category
                            ?? (typeof representative?.Unterkategorien_A === 'number'
                              ? String(representative.Unterkategorien_A)
                              : (typeof representative?.Unterkategorien_A === 'string'
                                ? representative.Unterkategorien_A
                                : null));
                          const qualityValue = typeof group.summary.Quality === 'number'
                            ? group.summary.Quality
                            : (typeof representative?.Quality === 'number' ? representative.Quality : null);
                          const removalMessage = representativeId ? removalStatus[representativeId] : null;
                          const itemNumber = group.summary.Artikel_Nummer || representative?.Artikel_Nummer;
                          const itemNumberLabel = itemNumber ?? 'Artikel';
                          const rowLabel = representativeId ? `Artikel ${itemNumberLabel} öffnen` : undefined;

                          return (
                            <tr
                              key={group.key}
                              tabIndex={representativeId ? 0 : -1}
                              role={representativeId ? 'link' : undefined}
                              aria-label={rowLabel}
                              onClick={representativeId ? () => handleRowNavigate(representativeId, 'click') : undefined}
                              onKeyDown={representativeId ? (event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault();
                                  handleRowNavigate(representativeId, 'keyboard');
                                }
                              } : undefined}
                            >
                              <td className="col-number">
                                {itemNumber ?? '—'}
                              </td>
                              <td className="col-desc">
                                {representative?.Artikelbeschreibung ?? '—'}
                              </td>
                              <td className="col-stock optional-column">
                                {resolveDisplayCount(group)}
                              </td>
                              <td className="col-quality optional-column">
                                <QualityBadge compact value={qualityValue} />
                              </td>
                              <td className="col-subcategory optional-column">{subcategoryValue ?? '—'}</td>
                              <td className="col-location optional-column">
                                {representative ? <LocationTag item={representative} itemId={representativeId ?? undefined} /> : '—'}
                              </td>
                              <td className="col-actions">
                                {representativeId ? (
                                  <>
                                    <button
                                      type="button"
                                      className="btn"
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        removeItem(representativeId);
                                      }}
                                      aria-label={`Artikel ${itemNumberLabel} entnehmen`}
                                    >
                                      Entnehmen
                                    </button>
                                  </>
                                ) : (
                                  <span className="muted">Keine Aktion verfügbar</span>
                                )}
                                {removalMessage ? (
                                  <div className="muted">{removalMessage}</div>
                                ) : null}
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td className="muted" colSpan={8}>Keine Artikel in diesem Behälter.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {effectiveTab === 'events' && (
              <div className="card">
                <h3>Aktivitäten</h3>
                {displayedEvents.length === 0 ? (
                  <p className="muted">Keine Aktivitäten.</p>
                ) : (
                  <ul className="events">
                    {displayedEvents.map((ev) => (
                      <li key={ev.Id}>
                        <span className="muted">[{formatDateTime(ev.CreatedAt)}]</span>{' '}
                        {resolveActorName(ev.Actor)}{': ' + eventLabel(ev.Event)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {effectiveTab === 'stubs' && isShelf && (
              <div className="card">
                <h3>Gefundes</h3>
                <h2>In den Lagern</h2>
                {stubsLoading && <p className="muted">Wird geladen…</p>}
                {stubsError && <p className="muted" role="alert" style={{ color: 'var(--danger)' }}>{stubsError}</p>}
                {!stubsLoading && stubs.length === 0 && !stubsError && (
                  <p className="muted">nüüt für dieses Regal.</p>
                )}
                {stubs.length > 0 && (
                  <table className="item-list">
                    <thead>
                      <tr className="item-list-header">
                        <th>Beschreibung</th>
                        <th>Lose Artikel</th>
                        <th>Erstellt von</th>
                        <th>Datum</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stubs.map((stub) => (
                        <tr key={stub.Id}>
                          <td>{stub.Description}</td>
                          <td>{stub.NumberLooseItems}</td>
                          <td>{stub.CreatedBy}</td>
                          <td>{formatDateTime(stub.CreatedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <h4>was gefunden?</h4>
                <form onSubmit={(e) => { void handleAddStub(e); }}>
                  <div className="row">
                    <label htmlFor="stub-description">Beschreibung *</label>
                    <input id="stub-description" type="text" value={stubDescription} onChange={(e) => setStubDescription(e.target.value)} required disabled={isAddingStub} placeholder="Kurze Beschreibung" />
                  </div>
                  <div className="row">
                    <label htmlFor="stub-loose-items">Lose Artikel</label>
                    <input id="stub-loose-items" type="number" min={0} value={stubLooseItems} onChange={(e) => setStubLooseItems(Math.max(0, parseInt(e.target.value, 10) || 0))} disabled={isAddingStub} />
                  </div>
                  <div className="row">
                    <label htmlFor="stub-notes">Notizen</label>
                    <textarea id="stub-notes" value={stubNotes} onChange={(e) => setStubNotes(e.target.value)} rows={2} disabled={isAddingStub} />
                  </div>
                  <div className="row">
                    <button type="submit" className="btn" disabled={isAddingStub || !stubDescription.trim()}>Hinzufügen</button>
                  </div>
                  {addStubFeedback && (
                    <div className="row">
                      <span className="muted" role={addStubFeedback.type === 'error' ? 'alert' : 'status'} style={addStubFeedback.type === 'error' ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>
                        {addStubFeedback.message}
                      </span>
                    </div>
                  )}
                </form>
              </div>
            )}
          </>
        ) : (
          <p className="muted">Laden…</p>
        )}
      </div>
      {showAdd && (
        <AddItemToBoxDialog
          boxId={boxId}
          onAdded={() => {
            setQrReturnPayload(null);
            void load({ showSpinner: false });
          }}
          onClose={() => {
            setShowAdd(false);
            setQrReturnPayload(null);
          }}
          qrReturnPayload={qrReturnPayload}
        />
      )}
      {isPhotoModalOpen && photoPreview ? (
        <div
          className="dialog-overlay item-media-gallery__overlay"
          role="presentation"
          onClick={closePhotoModal}
        >
          <div
            className="dialog-content item-media-gallery__dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby={photoDialogTitleId}
            tabIndex={-1}
            ref={photoModalRef}
            onClick={(event) => event.stopPropagation()}
          >
            <header className="item-media-gallery__dialog-header">
              <h2 id={photoDialogTitleId} className="dialog-title">
                Box-Foto
              </h2>
              <button
                type="button"
                className="item-media-gallery__dialog-close"
                onClick={closePhotoModal}
              >
                Schließen
              </button>
            </header>
            <div className="item-media-gallery__dialog-body">
              {photoLoadError ? (
                <p className="muted">Foto konnte nicht geladen werden.</p>
              ) : (
                <img
                  className="item-media-gallery__dialog-image"
                  src={photoPreview}
                  alt={`Foto für Behälter ${box?.BoxID ?? boxId}`}
                  onError={handlePhotoImageError}
                />
              )}
              <figcaption className="item-media-gallery__dialog-caption">
                Foto für Behälter {box?.BoxID ?? boxId}
              </figcaption>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
