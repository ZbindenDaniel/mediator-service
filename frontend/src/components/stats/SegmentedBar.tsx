import React, { useLayoutEffect, useRef, useState } from 'react';
import { fmt } from './vizTheme';

export interface Segment {
  key: string;
  label: string;
  value: number;
  /** CSS colour, normally a var(--viz-N) token. */
  color: string;
  /** Fill is light (yellow): print the share in dark ink instead of white. */
  lightFill?: boolean;
  /** Explicit ink for fills whose lightness flips with the theme (the neutral gray). Wins over lightFill. */
  ink?: string;
}

// Tall segmented bar (dataviz skill: one whole split into parts, <= 6 parts). Plain HTML, so it
// inherits theme tokens and is keyboard/screen-reader reachable without a canvas.
export default function SegmentedBar({ segments, ariaLabel }: { segments: Segment[]; ariaLabel: string }) {
  const parts = segments.filter((s) => s.value > 0);
  const total = parts.reduce((s, p) => s + p.value, 0);
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [font, setFont] = useState('12px monospace');

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setFont(`12px ${getComputedStyle(el).fontFamily}`);
    setWidth(el.clientWidth);
    // Old kiosk browsers (and jsdom) lack ResizeObserver: then widths are measured once, on mount.
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // A share is printed only where it fits with padding; otherwise legend + tooltip + table carry it.
  const fits = (text: string, px: number): boolean => {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return false;
    ctx.font = font;
    return ctx.measureText(text).width + 16 <= px;
  };

  if (total <= 0) return <p className="muted">Keine Daten</p>;
  const gaps = (parts.length - 1) * 2;
  return (
    <div>
      <div className="viz-segbar" ref={ref} role="list" aria-label={ariaLabel}>
        {parts.map((p) => {
          const share = p.value / total;
          const pct = `${Math.round(share * 100)}%`;
          const px = Math.max(0, (width - gaps) * share);
          const text = `${p.label}: ${fmt(p.value)} (${pct})`;
          return (
            <div
              key={p.key}
              role="listitem"
              tabIndex={0}
              className="viz-segbar__part"
              style={{ flexGrow: p.value, background: p.color, color: p.ink ?? (p.lightFill ? 'var(--viz-on-fill-dark)' : 'var(--viz-on-fill)') }}
              title={text}
              aria-label={text}
            >
              {fits(pct, px) ? pct : null}
            </div>
          );
        })}
      </div>
      <VizLegend items={parts.map((p) => ({ key: p.key, label: `${p.label} ${fmt(p.value)}`, color: p.color }))} />
    </div>
  );
}

export function VizLegend({ items, shape = 'rect' }: { items: Array<{ key: string; label: string; color: string }>; shape?: 'rect' | 'line' }) {
  return (
    <ul className="viz-legend">
      {items.map((i) => (
        <li key={i.key}>
          <span className={`viz-legend__key viz-legend__key--${shape}`} style={{ background: i.color }} aria-hidden="true" />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

/** The table view: every value the chart shows, reachable without hovering. */
export function DataTable({ caption, columns, rows }: { caption: string; columns: string[]; rows: Array<Array<string | number>> }) {
  return (
    <details className="viz-table">
      <summary>Tabelle</summary>
      <table>
        <caption className="visually-hidden">{caption}</caption>
        <thead><tr>{columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{r.map((cell, j) => <td key={j} className={typeof cell === 'number' ? 'num' : undefined}>{typeof cell === 'number' ? fmt(cell) : cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
