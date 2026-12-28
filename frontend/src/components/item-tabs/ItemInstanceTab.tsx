import React, { useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import { Link } from 'react-router-dom';
import { fetchAssemblyContract } from '../../lib/contractsApi';
import RelocateItemCard from '../RelocateItemCard';
import EditInstanceCard from '../EditInstanceCard';
import QualityReviewModal from '../QualityReviewModal';
import QualityBadge from '../QualityBadge';
import PrintLabelButton from '../PrintLabelButton';
import QrScanButton from '../QrScanButton';
import { dialogService } from '../dialog';
import { normalizeDetailValue } from '../../lib/itemDetailFormatting';
import DetailRows from '../DetailRows';
import RemovalReasonForm, { type RemovalChoice } from './RemovalReasonForm';
import type { Item } from '../../../../models';

export interface InstanceRow {
  id: string;
  qualityValue: number | null;
  boxId: React.ReactNode;
  location: string | null;
  updatedAt: string | null;
  createdAt: string | null;
}

interface Props {
  item: Item;
  instanceDetailRows: [string, React.ReactNode][];
  instanceSpecRows: [string, React.ReactNode][];
  instanceRows: InstanceRow[];
  isBulkItem: boolean;
  isOutOfStock: boolean;
  skippedInstanceCount: number;
  showRelocate: boolean;
  relocateCardRef: React.RefObject<HTMLDivElement>;
  showEditInstance: boolean;
  showQualityReview: boolean;
  // False on another org's item (tenancy 3a): its actions would only answer 403, so they are hidden.
  canEdit?: boolean;
  onAddItem: () => Promise<void>;
  onRemoveItem: (choice: RemovalChoice) => Promise<void>;
  onRelocate: () => void;
  onEditInstance: () => void;
  onQualityReview: () => void;
  onInstanceNavigation: (itemId: string) => void;
  onRelocated: () => void;
  onInstanceSaved: () => void;
  onQualityReviewDone: () => void;
}

export default function ItemInstanceTab({
  item,
  instanceDetailRows,
  instanceSpecRows,
  instanceRows,
  isBulkItem,
  isOutOfStock,
  skippedInstanceCount,
  showRelocate,
  relocateCardRef,
  showEditInstance,
  showQualityReview,
  canEdit = true,
  onAddItem,
  onRemoveItem,
  onRelocate,
  onEditInstance,
  onQualityReview,
  onInstanceNavigation,
  onRelocated,
  onInstanceSaved,
  onQualityReviewDone,
}: Props) {
  const [existingAnswers, setExistingAnswers] = useState<Record<string, string>>({});
  const [existingNotes, setExistingNotes] = useState<string | null>(null);

  async function handleOpenQualityReview() {
    try {
      const res = await fetch(`/api/items/${encodeURIComponent(item.ItemUUID)}/quality-review`);
      if (res.ok) {
        const data = await res.json() as { responses?: Record<string, string>; notes?: string | null };
        setExistingAnswers(data.responses ?? {});
        setExistingNotes(data.notes ?? null);
      }
    } catch {
      setExistingAnswers({});
    }
    onQualityReview();
  }

  const assemblySubCategory = item.EffectiveSubCategory ?? item.Unterkategorien_A ?? null;
  const [hasAssembly, setHasAssembly] = useState(false);
  useEffect(() => {
    if (typeof assemblySubCategory !== 'number') { setHasAssembly(false); return; }
    let cancelled = false;
    void fetchAssemblyContract(assemblySubCategory).then((c) => { if (!cancelled) setHasAssembly(!!c && c.parts.length > 0); });
    return () => { cancelled = true; };
  }, [assemblySubCategory]);

  const removalChoiceRef = useRef<RemovalChoice>({ reason: null, note: '' });

  async function handleEntnehmen() {
    removalChoiceRef.current = { reason: null, note: '' };
    let confirmed = false;
    try {
      confirmed = await dialogService.confirm({
        title: isBulkItem ? 'Menge reduzieren?' : 'Entnehmen?',
        message: (
          <RemovalReasonForm
            prompt={isBulkItem ? 'Menge um 1 reduzieren?' : 'Artikel entnehmen?'}
            deletesOnWrongEntry={!isBulkItem}
            onChange={(choice) => { removalChoiceRef.current = choice; }}
          />
        ),
        confirmLabel: isBulkItem ? 'Reduzieren' : 'Entnehmen',
        cancelLabel: 'Abbrechen'
      });
    } catch (error) {
      console.error('Failed to confirm Entnehmen', error);
      return;
    }
    if (!confirmed) return;
    await onRemoveItem(removalChoiceRef.current);
  }

  return (
    <>
      {canEdit && <div className="tab-actions">
        <PrintLabelButton itemId={item.ItemUUID} inline />
        <button type="button" className="btn" onClick={onEditInstance}>Bearbeiten</button>
        {hasAssembly ? (
          // Devices with an assembly are (re-)assessed on the Einzelteile page: Zustand + Aufbau in one place.
          <Link className="btn" to={`/items/${encodeURIComponent(item.ItemUUID)}/einzelteile`}>Einzelteile</Link>
        ) : (
          <button type="button" className="btn" onClick={() => void handleOpenQualityReview()}>Neu bewerten</button>
        )}
        {!isOutOfStock && (
          <QrScanButton
            searchTarget={item.ItemUUID}
            searchLabel={item.Artikel_Nummer ?? item.ItemUUID}
            label="Suchen"
            textOnly
          />
        )}
        {!isOutOfStock && (
          <button type="button" className="btn" onClick={onRelocate}>Umlagern</button>
        )}
        {!isOutOfStock && (
          <button type="button" className="btn" onClick={() => void handleEntnehmen()}>
            {isBulkItem ? 'Menge reduzieren' : 'Entnehmen'}
          </button>
        )}
        {isOutOfStock && (
          <button type="button" className="btn" onClick={() => void onAddItem()}>Hinzufügen</button>
        )}
        {isBulkItem && !isOutOfStock && (
          <button
            type="button"
            className="btn"
            onClick={async () => {
              let confirmed = false;
              try {
                confirmed = await dialogService.confirm({
                  title: 'Menge erhöhen?',
                  message: 'Menge um 1 erhöhen?',
                  confirmLabel: 'Hinzufügen',
                  cancelLabel: 'Abbrechen'
                });
              } catch (error) {
                console.error('Failed to confirm bulk add', error);
                return;
              }
              if (!confirmed) return;
              await onAddItem();
            }}
          >
            Hinzufügen
          </button>
        )}
      </div>}

      {item.ShopOrderNumber && !isOutOfStock && (
        // Set by the shop-order poller; the unit is booked out automatically once the order ships.
        <div className="shop-order-hint" role="status">
          Im Shop bestellt – <strong>{item.ShopOrderNumber}</strong>. Zum Versand bereitstellen.
        </div>
      )}

      {canEdit && item.Quality === null && (
        <div className="quality-missing-hint">
          {/* With a range but no grade, the assessment exists but leaves too much unchecked (U4). */}
          <span>{item.QualityScoreMin != null ? 'Zu wenig bewertet für eine Note' : 'Qualitätsbewertung fehlt'}</span>
          <button type="button" className="btn btn--small" onClick={() => void handleOpenQualityReview()}>
            Jetzt bewerten
          </button>
        </div>
      )}

      <div className="card">
        <h3>dieser Artikel</h3>
        {instanceDetailRows.length > 0 ? (
          <DetailRows rows={instanceDetailRows} />
        ) : (
          <p className="muted">Keine Instanzdaten vorhanden.</p>
        )}
        {instanceSpecRows.length > 0 && (
          <>
            <h4 style={{ marginTop: '1rem', marginBottom: '0.25rem' }}>Spezifikationen</h4>
            <DetailRows rows={instanceSpecRows} keyPrefix="spec-" />
          </>
        )}
        {isOutOfStock && <p className="muted">Instanz nicht mehr eingelagert.</p>}
      </div>

      {showRelocate && ReactDOM.createPortal(
        <div className="dialog-overlay" role="presentation" onClick={onRelocated}>
          <div
            className="dialog-content"
            role="dialog"
            aria-modal="true"
            aria-label="Artikel umlagern"
            onClick={(e) => e.stopPropagation()}
          >
            <RelocateItemCard
              itemId={item.ItemUUID}
              onRelocated={onRelocated}
            />
          </div>
        </div>,
        document.body
      )}

      {showEditInstance && ReactDOM.createPortal(
        <div className="dialog-overlay" role="presentation" onClick={onInstanceSaved}>
          <div
            className="dialog-content"
            role="dialog"
            aria-modal="true"
            aria-label="Instanz bearbeiten"
            onClick={(e) => e.stopPropagation()}
          >
            <EditInstanceCard
              itemId={item.ItemUUID}
              einheit={item.Einheit}
              currentSerialNumber={item.SerialNumber}
              currentMacAddress={item.MacAddress}
              currentInstanceSpecs={item.InstanceSpecs}
              currentPriceOverride={item.PreisOverride}
              onSaved={onInstanceSaved}
              onCancel={onInstanceSaved}
            />
          </div>
        </div>,
        document.body
      )}

      {showQualityReview && (
        <QualityReviewModal
          itemId={item.ItemUUID}
          subCategory={item.EffectiveSubCategory ?? item.Unterkategorien_A}
          onDone={onQualityReviewDone}
          onCancel={onQualityReviewDone}
          initialAnswers={existingAnswers}
          initialNotes={existingNotes}
        />
      )}

      <div className="card grid-span-2">
        <h3>Vorrat</h3>
        {instanceRows.length > 0 ? (
          <>
            <div className="item-detail__stock-table">
              <table className="details">
                <thead>
                  <tr>
                    <th>UUID</th>
                    <th>Qualität</th>
                    <th>Behälter</th>
                    <th>Standort</th>
                    <th>Aktualisiert</th>
                    <th>Erfasst</th>
                  </tr>
                </thead>
                <tbody>
                  {instanceRows.map((row) => {
                    const isQualityPlaceholder = row.qualityValue === null;
                    const isCurrentInstance = row.id === item.ItemUUID;
                    const uuidCell = normalizeDetailValue(row.id);
                    const boxCell = normalizeDetailValue(row.boxId);
                    const locationCell = normalizeDetailValue(row.location);
                    const updatedCell = normalizeDetailValue(row.updatedAt);
                    const createdCell = normalizeDetailValue(row.createdAt);
                    const navigationLabel = `Instanz ${row.id} öffnen`;
                    const handleRowKeyDown = (event: React.KeyboardEvent<HTMLTableRowElement>) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onInstanceNavigation(row.id);
                      }
                    };
                    return (
                      <tr
                        key={row.id}
                        className={isCurrentInstance ? 'is-current-instance' : undefined}
                        role="button"
                        tabIndex={0}
                        onClick={() => onInstanceNavigation(row.id)}
                        onKeyDown={handleRowKeyDown}
                        aria-label={navigationLabel}
                      >
                        <td className={uuidCell.isPlaceholder ? 'is-placeholder' : undefined}>{uuidCell.content}</td>
                        <td className={isQualityPlaceholder ? 'is-placeholder' : undefined}>
                          <QualityBadge compact value={row.qualityValue} labelPrefix="Qualität" />
                        </td>
                        <td className={boxCell.isPlaceholder ? 'is-placeholder' : undefined}>{boxCell.content}</td>
                        <td className={locationCell.isPlaceholder ? 'is-placeholder' : undefined}>{locationCell.content}</td>
                        <td className={updatedCell.isPlaceholder ? 'is-placeholder' : undefined}>{updatedCell.content}</td>
                        <td className={createdCell.isPlaceholder ? 'is-placeholder' : undefined}>{createdCell.content}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {skippedInstanceCount > 0 && (
              <p className="muted">{skippedInstanceCount} Instanz(en) ohne Lagerbestand ausgeblendet.</p>
            )}
          </>
        ) : (
          <p className="muted">Keine Instanzen vorhanden.</p>
        )}
      </div>
    </>
  );
}
