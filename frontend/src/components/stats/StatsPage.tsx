import React, { useEffect, useMemo, useState } from 'react';
import type { ChartConfiguration } from 'chart.js';
import type { StatsMetricValues, StatsResponse } from '../../../../models/stats';
import { barEndLabelPlugin, baseOptions, crosshairPlugin, lineEndLabelPlugin, useChart } from './useChart';
import { fmt, fmtChf, fmtKg } from './vizTheme';
import SegmentedBar, { DataTable, VizLegend } from './SegmentedBar';
import { aiStatusSegments } from './aiStatusGroups';
import { removalReasonSegments } from './removalReasons';
import { STATS_REMOVAL_REASONS } from '../../../../models/stats';
import { logError } from '../../utils/logger';

// Internal stats page (docs/plans/statistics.md, phase 2): one fetch of /api/stats, every chart
// scoped by the same range. Stock and totals are "now"; only the time series follow the range.

type Preset = '12w' | '12m' | '36m';
const PRESETS: Array<{ key: Preset; label: string }> = [
  { key: '12w', label: '12 Wochen' },
  { key: '12m', label: '12 Monate' },
  { key: '36m', label: '3 Jahre' }
];

function presetQuery(p: Preset): string {
  if (p === '12w') return 'bucket=week';
  if (p === '12m') return 'bucket=month';
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 35, 1));
  return `bucket=month&from=${from.toISOString().slice(0, 10)}`;
}

// Past eight categories the tail folds into "Weitere" (never a ninth hue, never a 20-row chart).
const TOP_CATEGORIES = 8;

// Some taxonomy seeds store external labels with underscores (Laptop_und_Zubehör); shown with spaces.
const categoryName = (c: { code: number | null; label: string | null }): string =>
  c.code == null ? 'Ohne Kategorie' : (c.label ?? `Kategorie ${c.code}`).replace(/_/g, ' ');

const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
function bucketLabel(start: string, bucket: 'week' | 'month'): string {
  const [y, m, d] = start.split('-').map(Number);
  return bucket === 'month' ? `${MONTHS[m - 1]} ${String(y).slice(2)}` : `${d}.${m}.`;
}

export default function StatsPage() {
  const [preset, setPreset] = useState<Preset>('12m');
  const [data, setData] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/stats?${presetQuery(preset)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<StatsResponse>;
      })
      .then((body) => { if (!cancelled) { setData(body); setError(null); } })
      .catch((err) => {
        logError('Stats page: loading /api/stats failed', err);
        if (!cancelled) setError('Statistiken konnten nicht geladen werden.');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [preset]);

  const m = data?.metrics;
  return (
    <div className="list-container stats">
    <div className="stats-page">
      <div className="stats-page__head">
        <h1>Statistiken</h1>
        {/* One filter row above everything it scopes. */}
        <div className="stats-page__filters" role="group" aria-label="Zeitraum">
          {PRESETS.map((p) => (
            <button
              key={p.key}
              type="button"
              className={`stats-page__preset${preset === p.key ? ' is-active' : ''}`}
              aria-pressed={preset === p.key}
              onClick={() => setPreset(p.key)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="stats-page__error" role="alert">{error}</p>}
      {data?.errors && (
        <p className="muted">Nicht berechnet: {Object.keys(data.errors).join(', ')}</p>
      )}
      {/* Refetch keeps the frame: old charts stay, dimmed, until the new numbers arrive. */}
      <div className={`stats-page__body${loading && data ? ' is-loading' : ''}`} aria-busy={loading}>
        {!data && loading && <p className="muted">Lade…</p>}
        {m && (
          <>
            <Tiles m={m} />
            <div className="stats-grid">
              {m['stock.byCategory'] && <StockByCategory value={m['stock.byCategory']} />}
              {m['stock.qualityMix'] && <QualityMix value={m['stock.qualityMix']} />}
              {m['flow.inOut'] && data && <FlowChart value={m['flow.inOut']} bucket={data.range.bucket} />}
              {m['flow.removalReasons'] && data && (
                <RemovalReasons value={m['flow.removalReasons']} flow={m['flow.inOut']} bucket={data.range.bucket} />
              )}
              {m['impact.co2'] && data && (
                <CumulativeChart
                  title="CO₂-Potenzial, kumuliert (Schätzung)"
                  // The API's `method` is for external consumers (English); the page explains it in German.
                  note={`Nach Erfassungsdatum. Schätzung: CO₂ eines Neugeräts der Unterkategorie × Zustandsnote / 5. Ohne Faktor: ${fmt(m['impact.co2'].unitsWithoutFactor)} Einheiten.`}
                  series={m['impact.co2'].series}
                  bucket={data.range.bucket}
                  format={(v) => `${fmt(v)} kg CO₂e`}
                />
              )}
              {m['impact.weight'] && data && (
                <CumulativeChart
                  title="Gewicht erfasster Einheiten, kumuliert"
                  note={`Nach Erfassungsdatum. Ohne Gewichtsangabe: ${fmt(m['impact.weight'].unitsWithoutWeight)} Einheiten.`}
                  series={m['impact.weight'].series}
                  bucket={data.range.bucket}
                  format={fmtKg}
                />
              )}
              {m['ai.statusMix'] && (
                <section className="stats-card-viz">
                  <h2>KI-Läufe nach Status</h2>
                  <p className="muted">{fmt(m['ai.statusMix'].total)} Läufe für Artikeltypen dieser Organisation</p>
                  <SegmentedBar segments={aiStatusSegments(m['ai.statusMix'].counts)} ariaLabel="KI-Läufe nach Status" />
                </section>
              )}
            </div>
          </>
        )}
      </div>
    </div>
    </div>
  );
}

function Tiles({ m }: { m: Partial<StatsMetricValues> }) {
  const processed = m['impact.itemsProcessed'];
  const value = m['stock.valueByCategory'];
  const weight = m['stock.weightByCategory'];
  const co2 = m['impact.co2'];
  const withoutPrice = value?.rows.reduce((s, r) => s + r.quantityWithoutPrice, 0) ?? 0;
  const withoutWeight = weight?.rows.reduce((s, r) => s + r.quantityWithoutWeight, 0) ?? 0;
  const tiles: Array<{ label: string; value: string; note?: string }> = [];
  if (processed) tiles.push({ label: 'An Lager', value: fmt(processed.inStock), note: `von ${fmt(processed.total)} erfassten Einheiten` });
  if (value) tiles.push({ label: 'Lagerwert', value: fmtChf(value.totalValueChf), note: withoutPrice ? `${fmt(withoutPrice)} Einheiten ohne Preis` : undefined });
  if (weight) tiles.push({ label: 'Gewicht an Lager', value: fmtKg(weight.totalWeightKg), note: withoutWeight ? `${fmt(withoutWeight)} Einheiten ohne Gewicht` : undefined });
  if (processed) tiles.push({ label: 'Weitergegeben', value: fmt(processed.gone), note: 'erfasste Einheiten nicht mehr an Lager' });
  if (co2) tiles.push({ label: 'CO₂-Potenzial (geschätzt)', value: `${fmt(co2.totalCo2eKg)} kg`, note: `${fmt(co2.unitsCounted)} Einheiten mit Faktor` });
  return (
    <div className="stats-tiles">
      {tiles.map((t) => (
        <div className="stats-tile" key={t.label}>
          <div className="stats-tile__label">{t.label}</div>
          <div className="stats-tile__value">{t.value}</div>
          {t.note && <div className="stats-tile__note">{t.note}</div>}
        </div>
      ))}
    </div>
  );
}

interface MainCategoryRow { name: string; quantity: number }

function foldCategories<T extends { name: string }>(rows: T[], weight: (r: T) => number, merge: (a: T, b: T) => T): T[] {
  const sorted = [...rows].sort((a, b) => weight(b) - weight(a));
  if (sorted.length <= TOP_CATEGORIES) return sorted;
  const head = sorted.slice(0, TOP_CATEGORIES - 1);
  const tail = sorted.slice(TOP_CATEGORIES - 1).reduce((acc, r) => merge(acc, r));
  return [...head, { ...tail, name: 'Weitere' }];
}

function ChartBox({ rows, children }: { rows: number; children: React.ReactNode }) {
  // Height grows with the number of bars, axis band included, so nothing scrolls inside the card.
  return <div className="stats-chart" style={{ height: Math.max(160, rows * 34 + 40) }}>{children}</div>;
}

function StockByCategory({ value }: { value: StatsMetricValues['stock.byCategory'] }) {
  const rows = useMemo(() => {
    const byMain = new Map<string, MainCategoryRow>();
    for (const r of value.rows) {
      const name = categoryName(r.category);
      const e = byMain.get(name) ?? { name, quantity: 0 };
      e.quantity += r.quantity;
      byMain.set(name, e);
    }
    return foldCategories([...byMain.values()], (r) => r.quantity, (a, b) => ({ name: a.name, quantity: a.quantity + b.quantity }));
  }, [value]);
  const max = Math.max(0, ...rows.map((r) => r.quantity));
  const ref = useChart((t): ChartConfiguration => ({
    type: 'bar',
    data: {
      labels: rows.map((r) => r.name),
      datasets: [{
        label: 'Einheiten',
        data: rows.map((r) => r.quantity),
        backgroundColor: t.series[0],
        maxBarThickness: 24,
        borderRadius: 4,
        borderSkipped: 'start'
      }]
    },
    // Room on the right for the end labels.
    options: baseOptions(t, { horizontal: true, max, formatValue: fmt, padding: { right: 48 } }),
    plugins: [barEndLabelPlugin(t, fmt)]
  }), [rows]);
  return (
    <section className="stats-card-viz">
      <h2>Lagerbestand nach Kategorie</h2>
      <p className="muted">Einheiten an Lager, heute</p>
      {rows.length ? <ChartBox rows={rows.length}><canvas ref={ref} role="img" aria-label="Lagerbestand nach Hauptkategorie" /></ChartBox> : <p className="muted">Keine Daten</p>}
      <DataTable
        caption="Lagerbestand nach Unterkategorie"
        columns={['Kategorie', 'Unterkategorie', 'Einträge', 'Einheiten']}
        rows={value.rows.map((r) => [categoryName(r.category), r.subcategory.code == null ? '–' : categoryName(r.subcategory), r.instances, r.quantity])}
      />
    </section>
  );
}

const GRADE_KEYS = [1, 2, 3, 4, 5] as const;

function QualityMix({ value }: { value: StatsMetricValues['stock.qualityMix'] }) {
  type Row = { name: string; grades: Record<'1' | '2' | '3' | '4' | '5' | 'unrated', number> };
  const rows = useMemo(() => {
    const mapped: Row[] = value.rows.map((r) => ({
      name: categoryName(r.category),
      grades: { 1: r.grades[1], 2: r.grades[2], 3: r.grades[3], 4: r.grades[4], 5: r.grades[5], unrated: r.grades.unrated }
    }));
    const total = (r: Row) => Object.values(r.grades).reduce((s, v) => s + v, 0);
    return foldCategories(mapped, total, (a, b) => ({
      name: a.name,
      grades: { 1: a.grades[1] + b.grades[1], 2: a.grades[2] + b.grades[2], 3: a.grades[3] + b.grades[3], 4: a.grades[4] + b.grades[4], 5: a.grades[5] + b.grades[5], unrated: a.grades.unrated + b.grades.unrated }
    }));
  }, [value]);
  const max = Math.max(0, ...rows.map((r) => Object.values(r.grades).reduce((s, v) => s + v, 0)));
  const labels = value.gradeLabels;
  const ref = useChart((t): ChartConfiguration => {
    const datasets = [
      ...GRADE_KEYS.map((g, i) => ({ key: String(g) as '1', label: `${g} ${labels[g]}`, color: t.grades[i] })),
      { key: 'unrated' as const, label: 'Nicht bewertet', color: t.neutral }
    ].map((d) => ({
      label: d.label,
      data: rows.map((r) => r.grades[d.key]),
      backgroundColor: d.color,
      // The 2px surface gap between stacked segments.
      borderColor: t.surface,
      borderWidth: { right: 2 },
      borderSkipped: false as const,
      maxBarThickness: 24
    }));
    return {
      type: 'bar',
      data: { labels: rows.map((r) => r.name), datasets },
      options: baseOptions(t, { horizontal: true, stacked: true, max, formatValue: fmt, padding: { right: 48 } }),
      plugins: [barEndLabelPlugin(t, fmt)]
    };
  }, [rows]);
  const legend = [
    ...GRADE_KEYS.map((g) => ({ key: String(g), label: `${g} ${labels[g]}`, color: `var(--viz-grade-${g})` })),
    { key: 'unrated', label: 'Nicht bewertet', color: 'var(--viz-neutral)' }
  ];
  return (
    <section className="stats-card-viz">
      <h2>Qualität an Lager</h2>
      <p className="muted">Einheiten nach Zustandsnote, je Kategorie</p>
      <VizLegend items={legend} />
      {rows.length ? <ChartBox rows={rows.length}><canvas ref={ref} role="img" aria-label="Qualität an Lager nach Kategorie" /></ChartBox> : <p className="muted">Keine Daten</p>}
      <DataTable
        caption="Qualität an Lager"
        columns={['Kategorie', ...GRADE_KEYS.map((g) => labels[g]), 'Nicht bewertet']}
        rows={rows.map((r) => [r.name, r.grades[1], r.grades[2], r.grades[3], r.grades[4], r.grades[5], r.grades.unrated])}
      />
    </section>
  );
}

const FLOW_SERIES = [
  { key: 'catalogued', label: 'Neu erfasst', slot: 0 },
  { key: 'restocked', label: 'Nachgefüllt', slot: 1 },
  { key: 'removed', label: 'Ausgegangen', slot: 2 }
] as const;

function FlowChart({ value, bucket }: { value: StatsMetricValues['flow.inOut']; bucket: 'week' | 'month' }) {
  const max = Math.max(0, ...value.buckets.flatMap((b) => [b.catalogued, b.restocked, b.removed]));
  const ref = useChart((t): ChartConfiguration => {
    return {
      type: 'bar',
      data: {
        labels: value.buckets.map((b) => bucketLabel(b.start, bucket)),
        datasets: FLOW_SERIES.map((s) => ({
          label: s.label,
          data: value.buckets.map((b) => b[s.key]),
          backgroundColor: t.series[s.slot],
          maxBarThickness: 24,
          borderRadius: 4,
          borderSkipped: 'start' as const,
          // Adjacent bars in a group get the 2px surface gap, not a stroke.
          borderColor: t.surface,
          borderWidth: { left: 1, right: 1 }
        }))
      },
      options: baseOptions(t, { max, formatValue: fmt })
    };
  }, [value, bucket]);
  return (
    <section className="stats-card-viz stats-card-viz--wide">
      <h2>Ein- und Ausgänge</h2>
      <p className="muted">Einheiten pro {bucket === 'month' ? 'Monat' : 'Woche'}</p>
      <VizLegend items={FLOW_SERIES.map((s) => ({ key: s.key, label: s.label, color: `var(--viz-${s.slot + 1})` }))} />
      <div className="stats-chart" style={{ height: 260 }}><canvas ref={ref} role="img" aria-label="Ein- und Ausgänge pro Zeitraum" /></div>
      <DataTable
        caption="Ein- und Ausgänge"
        columns={[bucket === 'month' ? 'Monat' : 'Woche ab', ...FLOW_SERIES.map((s) => s.label)]}
        rows={value.buckets.map((b) => [b.start, b.catalogued, b.restocked, b.removed])}
      />
    </section>
  );
}

function RemovalReasons({ value, flow, bucket }: {
  value: StatsMetricValues['flow.removalReasons'];
  flow: StatsMetricValues['flow.inOut'] | undefined;
  bucket: 'week' | 'month';
}) {
  const units = Object.fromEntries(value.rows.map((r) => [r.reason, r.units]));
  return (
    <section className="stats-card-viz">
      <h2>Ausgänge nach Grund</h2>
      <p className="muted">{fmt(value.total)} Einheiten im Zeitraum. „Falsch erfasst“ zählt nicht als Ausgang.</p>
      <SegmentedBar segments={removalReasonSegments(units)} ariaLabel="Ausgänge nach Grund" />
      {flow && (
        <DataTable
          caption="Ausgänge nach Grund"
          columns={[bucket === 'month' ? 'Monat' : 'Woche ab', ...STATS_REMOVAL_REASONS.map((r) => r.label)]}
          rows={flow.buckets.map((b) => [bucketLabel(b.start, bucket), ...STATS_REMOVAL_REASONS.map((r) => b.removedByReason[r.value])])}
        />
      )}
    </section>
  );
}

function CumulativeChart({ title, note, series, bucket, format }: {
  title: string;
  note: string;
  series: Array<{ start: string; value: number; cumulative: number }>;
  bucket: 'week' | 'month';
  format: (v: number) => string;
}) {
  const max = Math.max(0, ...series.map((s) => s.cumulative));
  const ref = useChart((t): ChartConfiguration => {
    return {
      type: 'line',
      data: {
        labels: series.map((s) => bucketLabel(s.start, bucket)),
        datasets: [{
          label: '',
          data: series.map((s) => s.cumulative),
          borderColor: t.series[0],
          borderWidth: 2,
          borderJoinStyle: 'round',
          borderCapStyle: 'round',
          // ~10% wash under the line.
          backgroundColor: `${t.series[0]}1a`,
          fill: 'origin',
          pointRadius: 0,
          pointHoverRadius: 5,
          pointHoverBorderWidth: 2,
          pointHoverBorderColor: t.surface,
          pointHoverBackgroundColor: t.series[0],
          tension: 0
        }]
      },
      options: baseOptions(t, { max, formatValue: format, padding: { top: 18 } }),
      plugins: [crosshairPlugin, lineEndLabelPlugin(t, format)]
    } as ChartConfiguration;
  }, [series, bucket]);
  return (
    <section className="stats-card-viz">
      <h2>{title}</h2>
      <p className="muted">{note}</p>
      <div className="stats-chart" style={{ height: 220 }}><canvas ref={ref} role="img" aria-label={title} /></div>
      <DataTable
        caption={title}
        columns={[bucket === 'month' ? 'Monat' : 'Woche ab', 'Im Zeitraum', 'Kumuliert']}
        rows={series.map((s) => [s.start, s.value, s.cumulative])}
      />
    </section>
  );
}
