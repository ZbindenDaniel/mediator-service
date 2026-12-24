import crypto from 'crypto';
import { createChallenge, isValidToken, leadingZeroBits, resetUsedNonces, TOKEN_TTL_S, verifyAnswer } from '../guest-access';

const SECRET = 'test-secret';
const NOW = 1_800_000_000_000;

function solveWork(nonce: string, difficulty: number): string {
  for (let c = 0; ; c++) {
    const hash = crypto.createHash('sha256').update(`${nonce}:${c}`).digest();
    if (leadingZeroBits(hash) >= difficulty) return String(c);
  }
}

function round(difficulty = 8) {
  const { challenge, payload } = createChallenge(SECRET, difficulty, NOW);
  return { challenge, payload, slot: payload.s.indexOf(payload.p), work: solveWork(payload.n, difficulty) };
}

describe('guest access', () => {
  beforeEach(() => resetUsedNonces());

  it('counts leading zero bits', () => {
    expect(leadingZeroBits(Buffer.from([0x00, 0x0f]))).toBe(12);
    expect(leadingZeroBits(Buffer.from([0x80]))).toBe(0);
    expect(leadingZeroBits(Buffer.from([0x00, 0x00, 0x01]))).toBe(23);
  });

  it('deals four distinct slots that include the part', () => {
    const { payload } = createChallenge(SECRET, 8, NOW);
    expect(payload.s).toHaveLength(4);
    expect(new Set(payload.s).size).toBe(4);
    expect(payload.s).toContain(payload.p);
  });

  it('issues a short-lived token for the right slot with valid work', () => {
    const r = round();
    const result = verifyAnswer(SECRET, r, NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(isValidToken(SECRET, result.token, NOW)).toBe(true);
    expect(isValidToken(SECRET, result.token, NOW + (TOKEN_TTL_S + 1) * 1000)).toBe(false);
    expect(isValidToken('other-secret', result.token, NOW)).toBe(false);
  });

  it('rejects the wrong slot and spends the challenge', () => {
    const r = round();
    expect(verifyAnswer(SECRET, { ...r, slot: (r.slot + 1) % 4 }, NOW)).toEqual({ ok: false, reason: 'wrong-slot' });
    expect(verifyAnswer(SECRET, r, NOW)).toEqual({ ok: false, reason: 'used' });
  });

  it('rejects missing or insufficient work', () => {
    const r = round();
    expect(verifyAnswer(SECRET, { ...r, work: '' }, NOW)).toEqual({ ok: false, reason: 'work' });
  });

  it('rejects tampered, foreign and expired challenges', () => {
    const r = round();
    const [body, sig] = r.challenge.split('.');
    const forged = Buffer.from(JSON.stringify({ ...r.payload, d: 0 })).toString('base64url');
    expect(verifyAnswer(SECRET, { ...r, challenge: `${forged}.${sig}` }, NOW)).toEqual({ ok: false, reason: 'invalid' });
    expect(verifyAnswer('other-secret', r, NOW)).toEqual({ ok: false, reason: 'invalid' });
    expect(verifyAnswer(SECRET, { ...r, challenge: body }, NOW)).toEqual({ ok: false, reason: 'invalid' });
    expect(verifyAnswer(SECRET, r, NOW + 301_000)).toEqual({ ok: false, reason: 'expired' });
  });

  it('never accepts a challenge as a login token', () => {
    const r = round();
    expect(isValidToken(SECRET, r.challenge, NOW)).toBe(false);
  });
});
