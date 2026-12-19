// Reads the --viz-* tokens (frontend/public/styles.scss) for Chart.js, which draws on a canvas and
// can't use CSS variables directly. Re-read on every theme change (see useChart).

export interface VizTheme {
  series: string[];
  grades: string[];
  neutral: string;
  grid: string;
  axis: string;
  surface: string;
  text: string;
  muted: string;
  line: string;
  onFill: string;
  onFillDark: string;
  font: string;
}

function token(style: CSSStyleDeclaration, name: string, fallback: string): string {
  const v = style.getPropertyValue(name).trim();
  return v || fallback;
}

export function readVizTheme(): VizTheme {
  const root = document.documentElement;
  const s = getComputedStyle(root);
  return {
    series: [1, 2, 3, 4, 5, 6].map((i) => token(s, `--viz-${i}`, '#257de0')),
    grades: [1, 2, 3, 4, 5].map((i) => token(s, `--viz-grade-${i}`, '#2370cd')),
    neutral: token(s, '--viz-neutral', '#b9b3a6'),
    grid: token(s, '--viz-grid', '#ebe6da'),
    axis: token(s, '--viz-axis', '#c9c3b6'),
    surface: token(s, '--surface', '#fcfaf4'),
    text: token(s, '--fg', '#342c23'),
    muted: token(s, '--muted', '#6b6256'),
    line: token(s, '--line', '#d9d4c7'),
    onFill: token(s, '--viz-on-fill', '#ffffff'),
    onFillDark: token(s, '--viz-on-fill-dark', '#0b0b0b'),
    font: getComputedStyle(document.body).fontFamily || 'monospace'
  };
}

const NUMBER = new Intl.NumberFormat('de-CH', { maximumFractionDigits: 0 });
const COMPACT = new Intl.NumberFormat('de-CH', { notation: 'compact', maximumFractionDigits: 1 });

export const fmt = (v: number): string => NUMBER.format(v);
/** Axis ticks: full under 10'000, compact above. */
export const fmtTick = (v: number, max: number): string => (max >= 10_000 ? COMPACT.format(v) : NUMBER.format(v));
export const fmtKg = (kg: number): string => (kg >= 10_000 ? `${COMPACT.format(kg / 1000)} t` : `${NUMBER.format(kg)} kg`);
export const fmtChf = (v: number): string => `CHF ${NUMBER.format(v)}`;
