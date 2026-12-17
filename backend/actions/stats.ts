import type { IncomingMessage, ServerResponse } from 'http';
import { defineHttpAction } from './index';
import { computeStats, parseStatsRange, resolveMetricKeys, type StatsScope } from '../lib/stats';
import { currentIdentity, defaultTenant, isUnrestricted, writeScopeParams } from '../lib/ownership';

// Internal stats API (docs/detailed/stats-api.md): all metrics, scoped to the caller's org.

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/**
 * Unrestricted callers (platform admin, no-login deployment) see everything, or one org with
 * `?tenant=`. An org member always gets its own org; asking for another one is refused rather than
 * silently answered with their own numbers.
 */
export function resolveInternalScope(requestedTenant: string | null): { value: StatsScope } | { status: number; error: string } {
  const [unrestricted, tenant, def] = writeScopeParams();
  if (unrestricted) {
    return { value: requestedTenant ? { unrestricted: false, tenant: requestedTenant, defaultTenant: def } : { unrestricted: true, tenant: null, defaultTenant: def } };
  }
  if (requestedTenant && requestedTenant !== tenant) return { status: 403, error: 'Forbidden: other organisation' };
  return { value: { unrestricted: false, tenant, defaultTenant: def } };
}

const action = defineHttpAction({
  key: 'stats',
  label: 'Stats',
  appliesTo: () => false,
  feature: 'statistics',
  matches: (path, method) => path === '/api/stats' && method === 'GET',
  async handle(req: IncomingMessage, res: ServerResponse) {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const keys = resolveMetricKeys(url.searchParams.get('metrics'), 'internal');
      if ('error' in keys) { sendJson(res, 400, keys); return; }
      const range = parseStatsRange({
        from: url.searchParams.get('from'),
        to: url.searchParams.get('to'),
        bucket: url.searchParams.get('bucket')
      });
      if ('error' in range) { sendJson(res, 400, range); return; }
      const scope = resolveInternalScope((url.searchParams.get('tenant') || '').trim() || null);
      if ('error' in scope) { sendJson(res, scope.status, { error: scope.error }); return; }
      sendJson(res, 200, await computeStats(keys.value, scope.value, range.value));
    } catch (err) {
      console.error('[stats] Internal stats failed', { identity: currentIdentity()?.username ?? null, unrestricted: isUnrestricted(currentIdentity()), defaultTenant: defaultTenant(), error: err });
      sendJson(res, 500, { error: 'Stats failed' });
    }
  },
  view: () => '<div class="card"><p class="muted">Stats API</p></div>'
});

export default action;
