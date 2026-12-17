import type { IncomingMessage, ServerResponse } from 'http';
import { defineHttpAction } from './index';
import { cachedPublicStats, computeStats, parseStatsRange, PUBLIC_STATS_TTL_MS, resolveMetricKeys } from '../lib/stats';
import { defaultTenant } from '../lib/ownership';
import { TENANT_ID_PATTERN } from '../lib/tenants';
import { isPublicStatsEnabled } from '../db';

// Public stats API (docs/detailed/stats-api.md): no login, public metrics only, for orgs that switched
// it on. Read-only and the same for every caller, hence open CORS and a shared cache.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Max-Age': '86400'
};

function sendJson(res: ServerResponse, status: number, body: unknown, cacheSeconds = 0): void {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : 'no-store',
    ...CORS_HEADERS
  });
  res.end(JSON.stringify(body));
}

const action = defineHttpAction({
  key: 'public-stats',
  label: 'Public stats',
  appliesTo: () => false,
  feature: 'statistics',
  matches: (path, method) => path === '/api/public/stats' && (method === 'GET' || method === 'OPTIONS'),
  async handle(req: IncomingMessage, res: ServerResponse) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const tenant = (url.searchParams.get('tenant') || '').trim();
      // Missing, malformed, unknown, inactive or switched off all look the same, so the endpoint
      // can't be used to find out which org ids exist.
      if (!TENANT_ID_PATTERN.test(tenant) || !(await isPublicStatsEnabled(tenant))) {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }
      const keys = resolveMetricKeys(url.searchParams.get('metrics'), 'public');
      if ('error' in keys) { sendJson(res, 400, keys); return; }
      const range = parseStatsRange({
        from: url.searchParams.get('from'),
        to: url.searchParams.get('to'),
        bucket: url.searchParams.get('bucket')
      });
      if ('error' in range) { sendJson(res, 400, range); return; }

      const r = range.value;
      const cacheKey = `${tenant}|${keys.value.join(',')}|${r.from}|${r.to}|${r.bucket}`;
      const body = await cachedPublicStats(cacheKey, () =>
        computeStats(keys.value, { unrestricted: false, tenant, defaultTenant: defaultTenant() }, r));
      sendJson(res, 200, body, Math.floor(PUBLIC_STATS_TTL_MS / 1000));
    } catch (err) {
      console.error('[public-stats] Failed', err);
      sendJson(res, 500, { error: 'Stats failed' });
    }
  },
  view: () => '<div class="card"><p class="muted">Public stats API</p></div>'
});

export default action;
