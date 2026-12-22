import { stringifyLangChainContent } from '../utils/langchain';
import { parseJsonWithSanitizer } from '../utils/json';
import type { ChatModel, ExtractionLogger } from './item-flow-extraction';
import { appendTranscriptSection, type AgentTranscriptWriter } from './transcript';
import {
  PRICE_LADDER_MAX_ITEMS,
  PRICE_LADDER_MIN_LEVELS,
  resolvePlacementPrice,
  type PriceLadderEntry,
  type PricePlacement,
  type PriceState,
  type PriceTrace
} from '../../../models/price-suggestion';

// Ladder pricing (docs/detailed/items.md, Verkaufspreis): the model never names a price. It places the item among
// items of the same subcategory whose prices a person confirmed; code turns that position into a price.
// Web prices were dropped because they mix new, used and asking prices; our own prices all mean
// "like-new base price, CHF".

export const PRICING_PROMPT_VERSION = 1;
const PRICING_TIMEOUT_MS = 30000;

/** A reviewed, priced item of the same subcategory, as loaded from the DB (most recently reviewed first). */
export interface PriceLadderCandidate {
  Artikel_Nummer: string;
  Artikelbeschreibung?: string | null;
  Hersteller?: string | null;
  Kurzbeschreibung?: string | null;
  Langtext?: unknown;
  Verkaufspreis: number;
}

export interface PriceSuggestionResult {
  state: Extract<PriceState, 'suggested' | 'no_ladder' | 'failed'>;
  price: number | null;
  trace: PriceTrace;
}

export function isUsablePrice(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Picks the ladder: one item per price level, spread over the whole range. Deterministic — the same
 * candidates give the same ladder, so a suggestion can be reproduced and explained.
 * Candidates must arrive most-recently-reviewed first; the first seen per level wins.
 */
export function selectPriceLadder(
  candidates: PriceLadderCandidate[],
  maxItems: number = PRICE_LADDER_MAX_ITEMS
): PriceLadderCandidate[] {
  const byLevel = new Map<number, PriceLadderCandidate>();
  for (const candidate of candidates) {
    if (!candidate || typeof candidate.Artikel_Nummer !== 'string' || !candidate.Artikel_Nummer.trim()) continue;
    if (!isUsablePrice(candidate.Verkaufspreis)) continue;
    if (!byLevel.has(candidate.Verkaufspreis)) byLevel.set(candidate.Verkaufspreis, candidate);
  }
  const levels = [...byLevel.values()].sort((a, b) => a.Verkaufspreis - b.Verkaufspreis);
  if (levels.length <= maxItems) return levels;
  // Evenly spaced picks over the sorted levels; first and last are always kept so the range is covered.
  const picked: PriceLadderCandidate[] = [];
  for (let i = 0; i < maxItems; i += 1) {
    const index = Math.round((i * (levels.length - 1)) / (maxItems - 1));
    if (picked[picked.length - 1] !== levels[index]) picked.push(levels[index]);
  }
  return picked;
}

function toLadderEntries(ladder: PriceLadderCandidate[]): PriceLadderEntry[] {
  return ladder.map((candidate, index) => ({
    pos: index + 1,
    Artikel_Nummer: candidate.Artikel_Nummer,
    Artikelbeschreibung: typeof candidate.Artikelbeschreibung === 'string' ? candidate.Artikelbeschreibung.trim() : '',
    price: candidate.Verkaufspreis
  }));
}

function describeForModel(item: {
  Artikelbeschreibung?: unknown;
  Hersteller?: unknown;
  Kurzbeschreibung?: unknown;
  Langtext?: unknown;
}): Record<string, unknown> {
  // Only the describing fields: prices are left out on purpose so the model judges value, not numbers.
  return {
    Artikelbeschreibung: typeof item.Artikelbeschreibung === 'string' ? item.Artikelbeschreibung : '',
    Hersteller: typeof item.Hersteller === 'string' ? item.Hersteller : '',
    Kurzbeschreibung: typeof item.Kurzbeschreibung === 'string' ? item.Kurzbeschreibung : '',
    Spezifikationen: item.Langtext ?? {}
  };
}

function toPosition(value: unknown, max: number): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number.parseInt(value, 10) : NaN;
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) return null;
  return parsed;
}

export function parsePlacement(payload: unknown, ladderSize: number): { placement: PricePlacement; reason: string | null } | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const placement: PricePlacement = {
    below: toPosition(record.below, ladderSize),
    above: toPosition(record.above, ladderSize),
    sameAs: toPosition(record.sameAs, ladderSize)
  };
  if (placement.below == null && placement.above == null && placement.sameAs == null) return null;
  const reason = typeof record.reason === 'string' && record.reason.trim() ? record.reason.trim() : null;
  return { placement, reason };
}

export interface RunPricingStageOptions {
  llm: ChatModel;
  logger?: ExtractionLogger;
  itemId: string;
  pricingPrompt: string;
  candidate: { Artikelbeschreibung?: unknown; Hersteller?: unknown; Kurzbeschreibung?: unknown; Langtext?: unknown };
  ladderCandidates: PriceLadderCandidate[];
  transcriptWriter?: AgentTranscriptWriter | null;
  now?: () => Date;
}

export async function runPricingStage({
  llm,
  logger,
  itemId,
  pricingPrompt,
  candidate,
  ladderCandidates,
  transcriptWriter,
  now = () => new Date()
}: RunPricingStageOptions): Promise<PriceSuggestionResult> {
  const ladderItems = selectPriceLadder(ladderCandidates.filter((c) => c.Artikel_Nummer !== itemId));
  const ladder = toLadderEntries(ladderItems);
  const trace: PriceTrace = {
    ladder,
    placement: null,
    reason: null,
    rule: null,
    note: null,
    promptVersion: PRICING_PROMPT_VERSION,
    at: now().toISOString()
  };

  if (ladder.length < PRICE_LADDER_MIN_LEVELS) {
    trace.note = `zu wenige Vergleichsobjekte mit bestätigtem Preis (${ladder.length} von mind. ${PRICE_LADDER_MIN_LEVELS})`;
    logger?.info?.({ msg: 'pricing skipped - ladder too small', itemId, levels: ladder.length });
    return { state: 'no_ladder', price: null, trace };
  }

  const request = {
    item: describeForModel(candidate),
    ladder: ladderItems.map((entry, index) => ({ pos: index + 1, ...describeForModel(entry) }))
  };
  const messages = [
    { role: 'system', content: pricingPrompt },
    { role: 'user', content: JSON.stringify(request, null, 2) }
  ];

  let raw = '';
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeout = new Promise<null>((resolve) => {
      timeoutId = setTimeout(() => resolve(null), PRICING_TIMEOUT_MS);
    });
    const response = await Promise.race([llm.invoke(messages), timeout]);
    if (!response) {
      trace.note = 'Zeitüberschreitung';
      logger?.warn?.({ msg: 'pricing stage timed out', itemId, timeoutMs: PRICING_TIMEOUT_MS });
      return { state: 'failed', price: null, trace };
    }
    raw = stringifyLangChainContent(response.content, { context: 'itemFlow.pricing', logger });
  } catch (err) {
    trace.note = 'KI-Aufruf fehlgeschlagen';
    logger?.error?.({ err, msg: 'pricing llm invocation failed', itemId });
    return { state: 'failed', price: null, trace };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }

  try {
    await appendTranscriptSection(transcriptWriter, 'pricing', { request, messages, response: raw }, raw, logger, itemId);
  } catch (err) {
    logger?.warn?.({ err, msg: 'failed to append pricing transcript section', itemId });
  }

  let parsed: ReturnType<typeof parsePlacement> = null;
  try {
    parsed = parsePlacement(parseJsonWithSanitizer(raw, { loggerInstance: logger, context: { itemId, stage: 'pricing' } }), ladder.length);
  } catch (err) {
    logger?.warn?.({ err, msg: 'pricing response contained invalid json', itemId });
  }
  if (!parsed) {
    trace.note = 'Antwort der KI nicht verwertbar';
    logger?.info?.({ msg: 'pricing stage returned no usable placement', itemId, preview: raw.slice(0, 160) });
    return { state: 'failed', price: null, trace };
  }

  trace.placement = parsed.placement;
  trace.reason = parsed.reason;
  const resolved = resolvePlacementPrice(ladder, parsed.placement);
  trace.rule = resolved.rule;
  trace.note = resolved.note;
  logger?.info?.({ msg: 'pricing stage placed item', itemId, placement: parsed.placement, price: resolved.price, note: resolved.note });
  // Out of range still counts as "suggested" (without a price) so a person sees it and sets the price.
  return { state: 'suggested', price: resolved.price, trace };
}
