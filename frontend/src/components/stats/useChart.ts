import { useEffect, useRef, useState } from 'react';
import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  Filler,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
  type ChartConfiguration,
  type ChartTypeRegistry,
  type Plugin,
  type TooltipItem
} from 'chart.js';
import { fmtTick, readVizTheme, type VizTheme } from './vizTheme';

// Registered once, tree-shaken: only bar + line. No legend plugin, the legend is HTML (VizLegend).
Chart.register(BarController, BarElement, LineController, LineElement, PointElement, CategoryScale, LinearScale, Tooltip, Filler);

/** Bumps whenever the colour scheme changes (explicit data-theme or the OS setting). */
export function useThemeVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    const observer = new MutationObserver(bump);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener?.('change', bump);
    return () => { observer.disconnect(); media?.removeEventListener?.('change', bump); };
  }, []);
  return version;
}

/**
 * Builds a Chart.js chart on the canvas and rebuilds it when `deps` or the theme change. Rebuilding
 * (instead of chart.update) keeps every colour coming from one place: the config builder.
 */
export function useChart(
  build: (theme: VizTheme) => ChartConfiguration | null,
  deps: unknown[]
): React.RefObject<HTMLCanvasElement> {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const themeVersion = useThemeVersion();
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const config = build(readVizTheme());
    if (!config) return undefined;
    const chart = new Chart(canvas, config);
    return () => chart.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeVersion, ...deps]);
  return canvasRef;
}

/** Shared chrome: hairline grid, recessive axes, theme font, tooltip with values first. */
export function baseOptions(
  theme: VizTheme,
  opts: {
    horizontal?: boolean;
    stacked?: boolean;
    /** Largest plotted value: picks full vs compact tick labels. */
    max: number;
    formatValue: (v: number) => string;
    padding?: { top?: number; right?: number };
  }
): ChartConfiguration['options'] {
  const valueAxis = {
    beginAtZero: true,
    stacked: opts.stacked,
    grid: { color: theme.grid, lineWidth: 1, drawTicks: false },
    border: { display: false },
    ticks: {
      color: theme.muted,
      padding: 6,
      maxTicksLimit: 6,
      font: { family: theme.font, size: 11 },
      callback: (v: string | number) => fmtTick(Number(v), opts.max)
    }
  };
  const categoryAxis = {
    stacked: opts.stacked,
    grid: { display: false },
    border: { color: theme.axis, width: 1 },
    ticks: {
      color: theme.muted,
      font: { family: theme.font, size: 11 },
      autoSkip: true,
      maxRotation: 0,
      // Horizontal bars: Chart.js crops long category names from the left on narrow screens.
      // Shorten them to ~35% of the chart width instead; tooltip and table keep the full name.
      ...(opts.horizontal ? {
        callback(this: { chart: { width: number }; getLabelForValue: (v: number) => string }, value: string | number) {
          const label = this.getLabelForValue(Number(value));
          const maxChars = Math.max(8, Math.floor((this.chart.width * 0.35) / 7));
          return label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label;
        }
      } : {})
    }
  };
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    indexAxis: opts.horizontal ? 'y' : 'x',
    layout: { padding: { top: opts.padding?.top ?? 0, right: opts.padding?.right ?? 0 } },
    // The whole category band is the hover target, not just the painted bar.
    interaction: { mode: 'index', intersect: false, axis: opts.horizontal ? 'y' : 'x' },
    scales: opts.horizontal ? { x: valueAxis, y: categoryAxis } : { x: categoryAxis, y: valueAxis },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: theme.surface,
        borderColor: theme.line,
        borderWidth: 1,
        titleColor: theme.muted,
        bodyColor: theme.text,
        titleFont: { family: theme.font, size: 11, weight: 'normal' },
        bodyFont: { family: theme.font, size: 12 },
        padding: 10,
        // A short stroke as the series key, not a filled box.
        boxWidth: 12,
        boxHeight: 2,
        callbacks: {
          // Key = the mark's own colour (a bar's border is the surface-coloured gap, not its colour).
          labelColor: (ctx: TooltipItem<keyof ChartTypeRegistry>) => {
            const ds = ctx.dataset as { backgroundColor?: unknown; borderColor?: unknown };
            const c = String((ctx.chart.config as { type?: string }).type === 'line' ? ds.borderColor : ds.backgroundColor);
            return { borderColor: c, backgroundColor: c, borderWidth: 0 };
          },
          // Values lead, the series name follows.
          label: (ctx: TooltipItem<keyof ChartTypeRegistry>) => {
            const parsed = ctx.parsed as { x: number | null; y: number | null };
            const v = Number((opts.horizontal ? parsed.x : parsed.y) ?? 0);
            return ctx.dataset.label ? `${opts.formatValue(v)}  ${ctx.dataset.label}` : opts.formatValue(v);
          }
        }
      }
    }
  };
}

/** Vertical hairline that follows the hovered x position on line charts. */
export const crosshairPlugin: Plugin<'line'> = {
  id: 'vizCrosshair',
  afterDatasetsDraw(chart) {
    const active = chart.tooltip?.getActiveElements?.() ?? [];
    if (!active.length) return;
    const x = active[0].element.x;
    const { top, bottom } = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    ctx.strokeStyle = (chart.options.scales?.x as { border?: { color?: string } } | undefined)?.border?.color ?? '#999';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.restore();
  }
};

/** One number at the end of each horizontal bar (sum of a stack), in text ink, never series colour. */
export function barEndLabelPlugin(theme: VizTheme, format: (v: number) => string): Plugin<'bar'> {
  return {
    id: 'vizBarEndLabel',
    afterDatasetsDraw(chart) {
      const ctx = chart.ctx;
      const last = chart.data.datasets.length - 1;
      const meta = chart.getDatasetMeta(last);
      ctx.save();
      ctx.fillStyle = theme.text;
      ctx.font = `12px ${theme.font}`;
      ctx.textBaseline = 'middle';
      meta.data.forEach((bar, i) => {
        const total = chart.data.datasets.reduce((s, d) => s + (Number(d.data[i]) || 0), 0);
        if (!total) return;
        ctx.fillText(format(total), (bar as unknown as { x: number }).x + 6, (bar as unknown as { y: number }).y);
      });
      ctx.restore();
    }
  };
}

/** Value at the end of a single line. */
export function lineEndLabelPlugin(theme: VizTheme, format: (v: number) => string): Plugin<'line'> {
  return {
    id: 'vizLineEndLabel',
    afterDatasetsDraw(chart) {
      const meta = chart.getDatasetMeta(0);
      const point = meta.data[meta.data.length - 1] as unknown as { x: number; y: number } | undefined;
      const value = Number(chart.data.datasets[0]?.data[meta.data.length - 1]);
      if (!point || !Number.isFinite(value)) return;
      const ctx = chart.ctx;
      ctx.save();
      ctx.fillStyle = theme.text;
      ctx.font = `12px ${theme.font}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(format(value), point.x, point.y - 8);
      ctx.restore();
    }
  };
}
