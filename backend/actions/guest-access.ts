import type { IncomingMessage, ServerResponse } from 'http';
import { defineHttpAction } from './index';
import { GUEST_ACCESS_SECRET, GUEST_LOGIN_URL, GUEST_POW_BITS } from '../config';
import { createChallenge, GUEST_PATH_PREFIX, verifyAnswer } from '../lib/guest-access';

// Anonymous endpoints of the guest mini-game (lib/guest-access.ts). The widget script itself
// (GET /api/public/guest/game.js) is a static file served by server.ts.
const CHALLENGE_PATH = `${GUEST_PATH_PREFIX}challenge`;
const VERIFY_PATH = `${GUEST_PATH_PREFIX}verify`;
const MAX_BODY_BYTES = 4096;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readSmallBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > MAX_BODY_BYTES) { resolve(null); req.destroy(); }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const action = defineHttpAction({
  key: 'guest-access',
  label: 'Guest access',
  appliesTo: () => false,
  view: () => '<div class="card"><p class="muted">Guest access API</p></div>',
  matches: (p, method) => (p === CHALLENGE_PATH && method === 'GET') || (p === VERIFY_PATH && method === 'POST'),
  async handle(req: IncomingMessage, res: ServerResponse) {
    // Off unless the installation shares a secret with its Authentik guest flow (only zuerich.repair does).
    if (!GUEST_ACCESS_SECRET) return sendJson(res, 404, { error: 'Not found' });
    try {
      if (req.method === 'GET') {
        const { challenge, payload } = createChallenge(GUEST_ACCESS_SECRET, GUEST_POW_BITS);
        return sendJson(res, 200, { challenge, slots: payload.s, part: payload.p, difficulty: payload.d, nonce: payload.n });
      }
      const raw = await readSmallBody(req);
      if (raw === null) return sendJson(res, 413, { error: 'Body too large' });
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        return sendJson(res, 400, { error: 'Invalid JSON' });
      }
      const result = verifyAnswer(GUEST_ACCESS_SECRET, body);
      if (!result.ok) {
        console.info(`[guest-access] Rejected: ${result.reason}`);
        return sendJson(res, 403, { error: result.reason });
      }
      return sendJson(res, 200, { token: result.token, loginUrl: GUEST_LOGIN_URL });
    } catch (err) {
      console.error('[guest-access] Failed', err);
      return sendJson(res, 500, { error: 'Guest access failed' });
    }
  }
});

export default action;
