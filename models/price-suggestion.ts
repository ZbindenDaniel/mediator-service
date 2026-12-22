/**
 * Price suggestions (ladder pricing). The AI pricing step places an item within a "ladder" of items from
 * the same subcategory whose prices a person has confirmed; code turns the position into a price. The
 * result lives on the agentic run (agentic_runs.PriceSuggestion/PriceState/PriceTraceJson) and only
 * reaches item_refs.Verkaufspreis once confirmed. Docs: docs/detailed/items.md (base price sources).
 */

export const PRICE_STATES = ['suggested', 'no_ladder', 'failed', 'confirmed', 'rejected'] as const;
export type PriceState = (typeof PRICE_STATES)[number];

/** Price levels shown to the model: enough to cover a subcategory's range, small enough to stay cheap. */
export const PRICE_LADDER_MAX_ITEMS = 10;
/** Below this many distinct price levels a placement says too little; the item is left for a person. */
export const PRICE_LADDER_MIN_LEVELS = 3;
/** Suggested prices are rounded like instance prices (CHF 5 steps). */
export const PRICE_SUGGESTION_ROUNDING_STEP = 5;

export interface PriceLadderEntry {
  /** 1-based position in the ladder, cheapest first. This is what the model refers to. */
  pos: number;
  Artikel_Nummer: string;
  Artikelbeschreibung: string;
  /** The ladder item's price when the suggestion was made (later edits stay visible against it). */
  price: number;
}

export interface PricePlacement {
  below: number | null;
  above: number | null;
  sameAs: number | null;
}

export interface PriceTrace {
  ladder: PriceLadderEntry[];
  placement: PricePlacement | null;
  reason: string | null;
  /** Human-readable rule, e.g. "Mitte 60–100 → 80". */
  rule: string | null;
  /** Why no price came out (no_ladder / failed / out of range), German, for the UI. */
  note: string | null;
  promptVersion: number;
  at: string;
}

export function isPriceState(value: unknown): value is PriceState {
  return typeof value === 'string' && (PRICE_STATES as readonly string[]).includes(value);
}

export function roundSuggestedPrice(raw: number, step: number = PRICE_SUGGESTION_ROUNDING_STEP): number {
  if (!Number.isFinite(raw)) return raw;
  // Trim float noise before rounding so 72.5 doesn't flip on representation error.
  const units = Math.round((raw / step) * 1e6) / 1e6;
  return Math.max(step, Math.round(units) * step);
}

/**
 * Turns the model's placement into a price. Pure: same ladder + placement → same price.
 * sameAs → that item's price; between two items → midpoint; outside the ladder → no price (a person decides).
 */
export function resolvePlacementPrice(
  ladder: PriceLadderEntry[],
  placement: PricePlacement
): { price: number | null; rule: string | null; note: string | null } {
  const byPos = new Map(ladder.map((entry) => [entry.pos, entry]));
  if (placement.sameAs != null) {
    const same = byPos.get(placement.sameAs);
    if (!same) return { price: null, rule: null, note: 'Platzierung verweist auf unbekannte Position' };
    return { price: same.price, rule: `gleich wie #${same.pos} (${same.price})`, note: null };
  }
  const below = placement.below != null ? byPos.get(placement.below) : undefined;
  const above = placement.above != null ? byPos.get(placement.above) : undefined;
  if (placement.below != null && !below) return { price: null, rule: null, note: 'Platzierung verweist auf unbekannte Position' };
  if (placement.above != null && !above) return { price: null, rule: null, note: 'Platzierung verweist auf unbekannte Position' };
  if (below && above) {
    const low = Math.min(below.price, above.price);
    const high = Math.max(below.price, above.price);
    const price = roundSuggestedPrice((low + high) / 2);
    return { price, rule: `Mitte ${low}–${high} → ${price}`, note: null };
  }
  if (below && !above) return { price: null, rule: null, note: `teurer als das teuerste Vergleichsobjekt (${below.price})` };
  if (above && !below) return { price: null, rule: null, note: `günstiger als das günstigste Vergleichsobjekt (${above.price})` };
  return { price: null, rule: null, note: 'keine Platzierung' };
}

/** One-line explanation for operators: "zwischen A (60) und B (100)" / "gleich wie A (60)". */
export function describePriceTrace(trace: PriceTrace | null | undefined): string | null {
  if (!trace) return null;
  const placement = trace.placement;
  const byPos = new Map(trace.ladder.map((entry) => [entry.pos, entry]));
  const label = (pos: number | null) => {
    const entry = pos != null ? byPos.get(pos) : undefined;
    return entry ? `${entry.Artikelbeschreibung || entry.Artikel_Nummer} (${entry.price})` : null;
  };
  if (placement?.sameAs != null) {
    const same = label(placement.sameAs);
    if (same) return `gleich wie ${same}`;
  }
  const below = label(placement?.below ?? null);
  const above = label(placement?.above ?? null);
  if (below && above) return `zwischen ${below} und ${above}`;
  return trace.note;
}

export function parsePriceTrace(raw: unknown): PriceTrace | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as PriceTrace;
    return parsed && Array.isArray(parsed.ladder) ? parsed : null;
  } catch {
    return null;
  }
}
