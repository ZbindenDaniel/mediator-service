import type { IncomingMessage, ServerResponse } from 'http';
import { defineHttpAction } from './index';
import { checkAgenticHealth } from '../agentic';
import { getProviderAuthFailure } from '../agentic/provider-health';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const action = defineHttpAction({
  feature: 'agentic',
  key: 'agentic-health',
  label: 'Agentic health proxy',
  appliesTo: () => false,
  matches: (path, method) => path === '/api/agentic/health' && method === 'GET',
  async handle(_req: IncomingMessage, res: ServerResponse, ctx: any) {
    try {
      const health = await checkAgenticHealth({
        getAgenticRun: ctx.getAgenticRun,
        getItemReference: ctx.getItemReference,
        upsertAgenticRun: ctx.upsertAgenticRun,
        updateAgenticRunStatus: ctx.updateAgenticRunStatus,
        logEvent: ctx.logEvent,
        logger: console,
        now: () => new Date()
      });

      // WHY separate field: a rejected provider key must not flip `ok` (ItemCreate gates on it); admins see it as a banner.
      sendJson(res, health.ok ? 200 : 503, { ok: health.ok, details: health, providerAuthError: getProviderAuthFailure() });
    } catch (err) {
      console.error('[agentic-health] Unexpected error while computing health', err);
      sendJson(res, 500, { ok: false, error: 'Failed to fetch agentic health status' });
    }
  },
  view: () => '<div class="card"><p class="muted">Agentic health proxy API</p></div>'
});

export default action;
