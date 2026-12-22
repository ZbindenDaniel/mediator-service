import type { IncomingMessage, ServerResponse } from 'http';
import { defineHttpAction } from './index';
import { resolveActor } from '../utils/actor';
import { guardWrite } from '../utils/write-guard';
import { setAgenticRunPriceState } from '../db';
import type { ItemRef } from '../../models';

// Ladder pricing: request a suggestion for an existing item, or accept / reject the one on its run.
// POST /api/item-refs/:artikelNummer/price-suggestion  { action: 'suggest' | 'accept' | 'reject', price?, actor }

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const ROUTE = /^\/api\/item-refs\/([^/]+)\/price-suggestion$/;

// One price-only run at a time: each is an LLM call, and a bulk request of 50 items must not fire 50
// calls at once. In-process is enough; a restart drops the rest of the queue, which the operator re-sends.
let suggestionQueue: Promise<unknown> = Promise.resolve();
let pendingSuggestions = 0;

function enqueueSuggestion(artikelNummer: string, suggest: (id: string) => Promise<{ ok: boolean; message: string }>): void {
  pendingSuggestions += 1;
  suggestionQueue = suggestionQueue
    .then(() => suggest(artikelNummer))
    .then((result) => {
      if (!result.ok) console.warn('[price-suggestion] price-only run ended without suggestion', { artikelNummer, message: result.message });
    })
    .catch((err) => console.error('[price-suggestion] price-only run failed', { artikelNummer, err }))
    .finally(() => {
      pendingSuggestions -= 1;
    });
}

function parsePrice(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(',', '.').trim()) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

const action = defineHttpAction({
  feature: 'agentic',
  key: 'agentic-price-suggestion',
  label: 'Price suggestion (ladder pricing)',
  appliesTo: () => false,
  matches: (path, method) => ROUTE.test(path) && method === 'POST',
  async handle(req: IncomingMessage, res: ServerResponse, ctx: any) {
    const match = ROUTE.exec((req.url || '').split('?')[0]);
    const artikelNummer = match ? decodeURIComponent(match[1]).trim() : '';
    if (!artikelNummer) return sendJson(res, 400, { error: 'Artikel_Nummer is required' });

    let data: any = {};
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      data = raw ? JSON.parse(raw) : {};
    } catch (err) {
      console.warn('[price-suggestion] invalid request body', err);
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }

    const requested = typeof data.action === 'string' ? data.action.trim().toLowerCase() : '';
    if (!['suggest', 'accept', 'reject'].includes(requested)) {
      return sendJson(res, 400, { error: 'action must be suggest, accept or reject' });
    }
    const actor = resolveActor(ctx, typeof data.actor === 'string' ? data.actor : '');
    if (!actor) return sendJson(res, 400, { error: 'actor is required' });
    if (!(await guardWrite(ctx, res, 'ref', artikelNummer))) return;

    try {
      const reference: ItemRef | undefined = await ctx.getItemReference(artikelNummer);
      if (!reference) return sendJson(res, 404, { error: 'Item reference not found' });

      if (requested === 'suggest') {
        if (typeof ctx.agenticSuggestPrice !== 'function') {
          return sendJson(res, 503, { error: 'KI ist nicht verfügbar' });
        }
        enqueueSuggestion(artikelNummer, ctx.agenticSuggestPrice);
        return sendJson(res, 202, { ok: true, queued: pendingSuggestions });
      }

      const run = await ctx.getAgenticRun(artikelNummer);
      if (!run || run.PriceState !== 'suggested') {
        return sendJson(res, 409, { error: 'Kein offener Preisvorschlag' });
      }

      if (requested === 'reject') {
        await setAgenticRunPriceState(artikelNummer, 'rejected');
        await ctx.logEvent({
          Actor: actor,
          EntityType: 'Item',
          EntityId: artikelNummer,
          Event: 'PriceSuggestionRejected',
          Meta: JSON.stringify({ suggested: run.PriceSuggestion ?? null })
        });
        return sendJson(res, 200, { ok: true, agentic: await ctx.getAgenticRun(artikelNummer) });
      }

      // accept: the operator's own price wins over the suggestion ("accept with own price").
      const ownPrice = parsePrice(data.price);
      const price = ownPrice ?? parsePrice(run.PriceSuggestion);
      if (price == null) return sendJson(res, 400, { error: 'Kein Preis zum Übernehmen' });
      await ctx.persistItemReference({ ...reference, Verkaufspreis: price });
      await setAgenticRunPriceState(artikelNummer, 'confirmed');
      await ctx.logEvent({
        Actor: actor,
        EntityType: 'Item',
        EntityId: artikelNummer,
        Event: 'PriceSuggestionAccepted',
        Meta: JSON.stringify({
          before: reference.Verkaufspreis ?? null,
          suggested: run.PriceSuggestion ?? null,
          applied: price,
          overridden: ownPrice != null && ownPrice !== run.PriceSuggestion
        })
      });
      return sendJson(res, 200, { ok: true, price, agentic: await ctx.getAgenticRun(artikelNummer) });
    } catch (err) {
      console.error('[price-suggestion] request failed', { artikelNummer, action: requested, err });
      return sendJson(res, 500, { error: (err as Error).message });
    }
  },
  view: () => '<div class="card"><p class="muted">Price suggestion API</p></div>'
});

export default action;
