import type { IncomingMessage, ServerResponse } from 'http';
import { resolveActor } from '../utils/actor';
import { defineHttpAction } from './index';
import { markBoxInventoried } from '../db';
import { guardWrite } from '../utils/write-guard';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const COUNT_KEYS = ['present', 'movedIn', 'removedStock', 'clearedLocation'] as const;

function readCounts(raw: unknown): Record<(typeof COUNT_KEYS)[number], number> {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = {} as Record<(typeof COUNT_KEYS)[number], number>;
  for (const key of COUNT_KEYS) {
    const n = Number(src[key]);
    out[key] = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }
  return out;
}

// Closes an Einscannen check: stamps LastInventoryDate and logs one summary event.
// The per-item outcomes were already written by move/remove/clear-location during the check,
// so this endpoint only records the completion — no session table yet (docs/plans/inventory.md).
const action = defineHttpAction({
  key: 'box-inventory-complete',
  label: 'Complete box inventory check',
  appliesTo: () => false,
  matches: (path, method) => /^\/api\/boxes\/[^/]+\/inventory-complete$/.test(path) && method === 'POST',
  async handle(req: IncomingMessage, res: ServerResponse, ctx: any) {
    try {
      const match = req.url?.match(/^\/api\/boxes\/([^/]+)\/inventory-complete$/);
      const boxId = match ? decodeURIComponent(match[1]).trim() : '';
      if (!boxId) return sendJson(res, 400, { error: 'invalid box id' });
      if (!(await guardWrite(ctx, res, 'box', boxId))) return;
      const box = await ctx.getBox(boxId);
      if (!box) return sendJson(res, 404, { error: 'box not found' });

      let raw = '';
      for await (const c of req) raw += c;
      let data: any = {};
      try { data = JSON.parse(raw || '{}'); } catch {}
      const actor = resolveActor(ctx, (data.actor || '').trim());
      if (!actor) return sendJson(res, 400, { error: 'actor is required' });

      const counts = readCounts(data.counts);
      const at = new Date().toISOString();
      await markBoxInventoried(boxId, at);

      await ctx.logEvent({
        Actor: actor,
        EntityType: 'Box',
        EntityId: boxId,
        Event: 'InventoryCompleted',
        Meta: JSON.stringify(counts)
      });

      sendJson(res, 200, { ok: true, lastInventoryDate: at, counts });
    } catch (err) {
      console.error('Box inventory complete failed', err);
      sendJson(res, 500, { error: (err as Error).message });
    }
  },
  view: () => '<div class="card"><p class="muted">Box inventory complete API</p></div>'
});

export default action;
