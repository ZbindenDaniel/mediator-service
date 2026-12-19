import React from 'react';
import {
  AGENTIC_RUN_STATUS_APPROVED,
  AGENTIC_RUN_STATUS_AUTO_APPROVED,
  AGENTIC_RUN_STATUS_CANCELLED,
  AGENTIC_RUN_STATUS_FAILED,
  AGENTIC_RUN_STATUS_NOT_STARTED,
  AGENTIC_RUN_STATUS_QUEUED,
  AGENTIC_RUN_STATUS_REJECTED,
  AGENTIC_RUN_STATUS_REVIEW,
  AGENTIC_RUN_STATUS_RUNNING,
  type AgenticRunStatus
} from '../../../models';
import type { Co2ImpactLabel } from '../../../models/co2';
import { CO2_IMPACT_LABEL_DE } from '../../../models/co2';
import { Link } from 'react-router-dom';
import { Feature } from '../context/FeaturesContext';
import SegmentedBar from './stats/SegmentedBar';
import { aiStatusSegments } from './stats/aiStatusGroups';

interface Counts {
  boxes: number;
  items: number;
  itemsNoBox: number;
}

interface AgenticOverviewStats {
  stateCounts?: Partial<Record<AgenticRunStatus, number>>;
  enrichedItems?: number;
}

interface Props {
  counts?: Counts;
  printerOk: boolean | null;
  printerReason?: string | null;
  health: string;
  agentic?: AgenticOverviewStats;
  co2LabelCounts?: Partial<Record<Co2ImpactLabel, number>>;
  co2ScoreSums?: Partial<Record<Co2ImpactLabel, number>>;
  totalWeightKg?: number;
  totalPriceValue?: number;
  className?: string;
}

function safeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

// TODO(agentic-overview-chart): Add optional layered segments (shopartikel / quality) when data contract is finalized.
function formatWeight(kg: number): string {
  if (kg >= 1000) return `${(kg / 1000).toFixed(1).replace('.', ',')} t`;
  return `${Math.round(kg)} kg`;
}

export default function StatsCard({ counts, printerOk, printerReason, health, agentic, totalWeightKg, totalPriceValue, co2LabelCounts, co2ScoreSums, className }: Props) {
  const classes = ['card', className].filter(Boolean).join(' ');

  const aiSegments = aiStatusSegments(agentic?.stateCounts as Record<string, number> | undefined);
  const totalAgentic = aiSegments.reduce((sum, segment) => sum + safeNumber(segment.value), 0);
  const enrichedItems = safeNumber(agentic?.enrichedItems);

  const approvedRuns = safeNumber(agentic?.stateCounts?.['approved' as AgenticRunStatus]);
  const rejectedRuns = safeNumber(agentic?.stateCounts?.['rejected' as AgenticRunStatus]);
  const failedRuns = safeNumber(agentic?.stateCounts?.['failed' as AgenticRunStatus]);
  const decidedRuns = approvedRuns + rejectedRuns + failedRuns;
  const hitRate = decidedRuns > 0 ? Math.round((approvedRuns / decidedRuns) * 100) : null;

  return (
    <div className={classes}>
      <h2>Statistiken</h2>
      {/* TODO(stats-card-layout): Re-check half-width split on very narrow tablets if card order changes again. */}
      <div className="stats-card-main">
        <div className="stats-card-left">
          {counts ? (
            <div id="stats" className="list">
              <div>Behälter gesamt <b>{counts.boxes}</b></div>
              <div>Artikel gesamt: <b>{counts.items}</b></div>
              <div>Artikel ohne Behälter: <b>{counts.itemsNoBox}</b></div>
              {co2LabelCounts && (['high', 'medium', 'low'] as Co2ImpactLabel[]).some(l => (co2LabelCounts[l] ?? 0) > 0) && (
                <div>CO₂ Potenzial:{' '}
                  {(['high', 'medium', 'low'] as Co2ImpactLabel[])
                    .filter(l => (co2LabelCounts[l] ?? 0) > 0)
                    .map(l => {
                      const count = co2LabelCounts[l] ?? 0;
                      const avgScore = count > 0 && co2ScoreSums?.[l]
                        ? Math.round(co2ScoreSums[l]! / count)
                        : null;
                      return (
                        <div key={l}>
                          {CO2_IMPACT_LABEL_DE[l]}: <b>{count}</b>
                          {avgScore !== null && <span className="muted"> (~{avgScore} kg CO₂)</span>}
                          {' '}
                        </div>
                      );
                    })
                  }
                </div>
              )}
              {hitRate !== null && (
                <div>KI-Trefferquote: <b>{hitRate}%</b></div>
              )}
              {enrichedItems > 0 && (
                <div>Angereichert: <b>{enrichedItems} Artikeltypen</b></div>
              )}
              {typeof totalWeightKg === 'number' && totalWeightKg > 0 && (
                <div>Gesamt-Gewicht: <b>{formatWeight(totalWeightKg)}</b></div>
              )}
              {typeof totalPriceValue === 'number' && totalPriceValue > 0 && (
                <div>Gesamtwert: <b>CHF {totalPriceValue.toLocaleString('de-CH', { maximumFractionDigits: 0 })}</b></div>
              )}
            </div>
          ) : (
            <div className="muted">Übersicht konnte nicht geladen werden</div>
          )}
        </div>

                <div className="muted status-info">
          Drucker:{' '}
          <span
            style={{
              display: 'inline-block',
              width: 10,
              height: 10,
              borderRadius: '50%',
              background: printerOk == null ? 'var(--muted)' : printerOk ? 'var(--ok)' : 'var(--danger)'
            }}
          ></span>
          {printerReason ? (
            <span className="muted" style={{ marginLeft: 8 }}>
              {printerReason}
            </span>
          ) : null}
        </div>
        <div className="muted status-info">Ki:
          <span
            style={{
              display: 'inline-block',
              width: 10,
              height: 10,
              borderRadius: '50%',
              background: health == null ? 'var(--muted)' : health === 'ok' ? 'var(--ok)' : 'var(--danger)'
            }}
          ></span>
        </div>

        <div className="stats-card-right">
          {/* Was a conic-gradient pie (todo 27): close statuses were unreadable and two of its colours
              were indistinguishable under protanopia. Same segmented bar as the stats page. */}
          <div className="agentic-stats-summary">
            <div>Enriched <b>{enrichedItems}</b></div>
            <div>Ki-Läufe <b>{totalAgentic}</b></div>
          </div>
          {totalAgentic > 0
            ? <SegmentedBar segments={aiSegments} ariaLabel="KI-Läufe nach Status" />
            : <div className="muted">Noch keine Ki-Statusdaten</div>}
          <Feature name="statistics">
            <Link to="/stats" className="stats-card__more">Alle Statistiken →</Link>
          </Feature>
        </div>
      </div>

      {/* TODO(stats-card-status-row): Re-check status row wrapping once printer-reason copy is finalized. */}
      <div className="stats-card-status-row">
      </div>
    </div>
  );
}
