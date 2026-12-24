import crypto from 'crypto';

// Guest access for customers without an account (zuerich.repair): the landing page's "drag the part"
// game (frontend/public/guest/game.js) proves a human-ish visitor, then Authentik's mediator-guest flow
// (config/authentik/blueprints/guest.yaml) logs them in as the shared viewer user. Stateless: the
// challenge and the token are HMAC-signed with GUEST_ACCESS_SECRET, which Authentik shares.
// The game only stops dumb bots (its answer is in the rendering); the proof of work makes each guest
// session cost CPU, and one attempt per challenge stops guessing the 1-in-4 answer.

export const GUEST_PATH_PREFIX = '/api/public/guest/';
export const SLOT_TYPES = ['ram', 'ssd', 'akku', 'wlan', 'luefter', 'cmos'] as const;
export type SlotType = typeof SLOT_TYPES[number];
const SLOTS_PER_BOARD = 4;
const CHALLENGE_TTL_S = 300;
export const TOKEN_TTL_S = 120;

export interface GuestChallengePayload {
  n: string;          // nonce
  s: SlotType[];      // slot types in board order
  p: SlotType;        // the loose part to place
  d: number;          // proof-of-work difficulty, leading zero bits of sha256(`${n}:${counter}`)
  e: number;          // expiry, unix seconds
}

export type GuestVerifyResult =
  | { ok: true; token: string }
  | { ok: false; reason: 'invalid' | 'expired' | 'used' | 'wrong-slot' | 'work' };

const b64url = (buf: Buffer | string) => Buffer.from(buf).toString('base64url');

function sign(secret: string, domain: string, payload: string): string {
  // Domain-separated so a challenge can never be passed off as a login token.
  return b64url(crypto.createHmac('sha256', secret).update(`${domain}.${payload}`).digest());
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export function leadingZeroBits(hash: Buffer): number {
  let bits = 0;
  for (const byte of hash) {
    if (byte === 0) { bits += 8; continue; }
    bits += Math.clz32(byte) - 24;
    break;
  }
  return bits;
}

function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function createChallenge(secret: string, difficulty: number, now = Date.now()): { challenge: string; payload: GuestChallengePayload } {
  const slots = shuffled(SLOT_TYPES).slice(0, SLOTS_PER_BOARD);
  const payload: GuestChallengePayload = {
    n: crypto.randomBytes(16).toString('hex'),
    s: slots,
    p: slots[crypto.randomInt(slots.length)],
    d: difficulty,
    e: Math.floor(now / 1000) + CHALLENGE_TTL_S
  };
  const body = b64url(JSON.stringify(payload));
  return { challenge: `${body}.${sign(secret, 'guest-challenge', body)}`, payload };
}

// Nonces already answered (right or wrong), kept until their challenge expires. In memory: a restart
// only re-opens challenges for their remaining minutes, which the proof of work still prices.
const usedNonces = new Map<string, number>();

function markUsed(nonce: string, expiry: number, nowS: number): boolean {
  for (const [n, e] of usedNonces) if (e < nowS) usedNonces.delete(n);
  if (usedNonces.has(nonce)) return false;
  usedNonces.set(nonce, expiry);
  return true;
}

export function resetUsedNonces(): void {
  usedNonces.clear();
}

export function verifyAnswer(
  secret: string,
  input: { challenge?: unknown; slot?: unknown; work?: unknown },
  now = Date.now()
): GuestVerifyResult {
  const nowS = Math.floor(now / 1000);
  const challenge = typeof input.challenge === 'string' ? input.challenge : '';
  const [body, sig] = challenge.split('.');
  if (!body || !sig || !safeEqual(sig, sign(secret, 'guest-challenge', body))) return { ok: false, reason: 'invalid' };
  let payload: GuestChallengePayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as GuestChallengePayload;
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (payload.e < nowS) return { ok: false, reason: 'expired' };
  // Spent before checking the answer: one attempt per challenge, so guessing costs a new proof of work.
  if (!markUsed(payload.n, payload.e, nowS)) return { ok: false, reason: 'used' };

  const work = typeof input.work === 'string' || typeof input.work === 'number' ? String(input.work) : '';
  const hash = crypto.createHash('sha256').update(`${payload.n}:${work}`).digest();
  if (!work || work.length > 32 || leadingZeroBits(hash) < payload.d) return { ok: false, reason: 'work' };
  if (typeof input.slot !== 'number' || payload.s[input.slot] !== payload.p) return { ok: false, reason: 'wrong-slot' };

  const tokenBody = b64url(JSON.stringify({ n: payload.n, e: nowS + TOKEN_TTL_S }));
  return { ok: true, token: `${tokenBody}.${sign(secret, 'guest-token', tokenBody)}` };
}

/** Mirror of the check in Authentik's guest policy (guest.yaml), for tests. */
export function isValidToken(secret: string, token: string, now = Date.now()): boolean {
  const [body, sig] = token.split('.');
  if (!body || !sig || !safeEqual(sig, sign(secret, 'guest-token', body))) return false;
  try {
    const { e } = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { e: number };
    return typeof e === 'number' && e >= Math.floor(now / 1000);
  } catch {
    return false;
  }
}
