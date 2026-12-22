// Enable auto-approval before any module (config) loads. Only the config module reads this var, and
// other suites' payloads omit `autoApprovable`, so leaking `enabled=true` cannot flip their outcomes.
process.env.AUTO_APPROVE = 'true';

import { jest } from '@jest/globals';
import {
  AGENTIC_RUN_STATUS_AUTO_APPROVED,
  AGENTIC_RUN_STATUS_REVIEW,
  type AgenticRun,
  type AgenticRequestLog,
} from '../../../models';

jest.mock('../../db-client', () => ({
  withTransaction: jest.fn(async (fn: () => Promise<void>) => fn()),
  query: jest.fn(async () => []),
  queryOne: jest.fn(async () => null),
  execute: jest.fn(async () => 0),
}));

jest.mock('../index', () => {
  const actual = jest.requireActual<typeof import('../index')>('../index');
  return {
    ...actual,
    appendOutcomeTranscriptSection: jest.fn(async () => undefined),
    recordAgenticRequestLogUpdate: jest.fn(),
  };
});

function makeRequestLog(artikelNummer: string): AgenticRequestLog {
  const nowIso = new Date('2024-01-01T00:00:00.000Z').toISOString();
  return {
    UUID: artikelNummer,
    Search: 'example search',
    Status: 'queued',
    Error: null,
    CreatedAt: nowIso,
    UpdatedAt: nowIso,
    NotifiedAt: null,
    LastNotificationError: null,
    PayloadJson: null,
  };
}

function makeRun(artikelNummer: string): AgenticRun {
  return {
    Id: 1,
    Artikel_Nummer: artikelNummer,
    SearchQuery: 'example search',
    Status: 'queued',
    LastModified: '2024-01-01T00:00:00.000Z',
    ReviewState: 'not_required',
    ReviewedBy: null,
    LastReviewDecision: null,
    LastReviewNotes: null,
    RetryCount: 0,
    NextRetryAt: null,
    LastError: null,
    LastAttemptAt: null,
  };
}

function makeCtx(artikelNummer: string, upsertAgenticRun: jest.Mock) {
  return {
    getItemReference: jest.fn(async () => ({ Artikel_Nummer: artikelNummer, Artikelbeschreibung: 'Item', Veröffentlicht_Status: 'no' })),
    getAgenticRun: jest.fn(async () => makeRun(artikelNummer)),
    persistItemReference: jest.fn(async () => undefined),
    updateAgenticRunStatus: jest.fn(async () => 1),
    upsertAgenticRun,
    insertAgenticRunReviewHistoryEntry: jest.fn(async () => undefined),
    logEvent: jest.fn(async () => undefined),
    getAgenticRequestLog: jest.fn(async () => makeRequestLog(artikelNummer)),
  };
}

describe('agentic result handler auto-approval gate (AUTO_APPROVE=true)', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test('finalizes a clearly-good result as auto_approved instead of forcing review', async () => {
    const { handleAgenticResult } = await import('../result-handler');
    const upsertAgenticRun = jest.fn(async () => undefined);
    const ctx = makeCtx('A-500', upsertAgenticRun);

    const result = await handleAgenticResult(
      {
        artikelNummer: 'A-500',
        payload: {
          artikelNummer: 'A-500',
          item: { Artikelbeschreibung: 'Item', Artikel_Nummer: 'A-500', searchQuery: 'example search' },
          status: 'completed',
          summary: 'done',
          reviewDecision: 'approved',
          reviewedBy: 'supervisor-agent',
          needsReview: false,
          autoApprovable: true,
        },
      },
      { ctx, logger: console }
    );

    expect(result.status).toBe(AGENTIC_RUN_STATUS_AUTO_APPROVED);
    // Unattended approval must surface in the activity log, not hide in debug-level AgenticResultReceived.
    expect(ctx.logEvent).toHaveBeenCalledWith(expect.objectContaining({ EntityId: 'A-500', Event: 'AgenticAutoApproved' }));
    expect(upsertAgenticRun).toHaveBeenCalledWith(
      expect.objectContaining({ Artikel_Nummer: 'A-500', Status: AGENTIC_RUN_STATUS_AUTO_APPROVED, ReviewState: 'auto_approved' })
    );
  });

  // Ladder pricing: auto-approval stays, but the AI's price only lands on the run as a suggestion.
  test('auto-approves the item while the price stays a suggestion on the run', async () => {
    const { handleAgenticResult } = await import('../result-handler');
    const upsertAgenticRun = jest.fn(async () => undefined);
    const ctx = makeCtx('A-502', upsertAgenticRun);
    const trace = { ladder: [], placement: { below: 1, above: 2, sameAs: null }, reason: 'r', rule: 'Mitte 60–100 → 80', note: null, promptVersion: 1, at: '' };

    const result = await handleAgenticResult(
      {
        artikelNummer: 'A-502',
        payload: {
          artikelNummer: 'A-502',
          item: { Artikelbeschreibung: 'Item', Artikel_Nummer: 'A-502', Verkaufspreis: 999, Marktpreis: 888, searchQuery: 'example search' },
          status: 'completed',
          summary: 'done',
          reviewDecision: 'approved',
          reviewedBy: 'supervisor-agent',
          needsReview: false,
          autoApprovable: true,
          priceSuggestion: { state: 'suggested', price: 80, trace },
        },
      },
      { ctx, logger: console }
    );

    expect(result.status).toBe(AGENTIC_RUN_STATUS_AUTO_APPROVED);
    const persisted = (ctx.persistItemReference.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(persisted.Verkaufspreis).toBeUndefined();
    expect(persisted.Marktpreis).toBeUndefined();
    expect(upsertAgenticRun).toHaveBeenCalledWith(
      expect.objectContaining({ Artikel_Nummer: 'A-502', PriceSuggestion: 80, PriceState: 'suggested', PriceTraceJson: JSON.stringify(trace) })
    );
  });

  test('still routes a not-clearly-good supervisor approval to manual review', async () => {
    const { handleAgenticResult } = await import('../result-handler');
    const upsertAgenticRun = jest.fn(async () => undefined);
    const ctx = makeCtx('A-501', upsertAgenticRun);

    const result = await handleAgenticResult(
      {
        artikelNummer: 'A-501',
        payload: {
          artikelNummer: 'A-501',
          item: { Artikelbeschreibung: 'Item', Artikel_Nummer: 'A-501', searchQuery: 'example search' },
          status: 'completed',
          summary: 'done',
          reviewDecision: 'approved',
          reviewedBy: 'supervisor-agent',
          needsReview: false,
          autoApprovable: false,
        },
      },
      { ctx, logger: console }
    );

    expect(result.status).toBe(AGENTIC_RUN_STATUS_REVIEW);
    expect(ctx.logEvent).toHaveBeenCalledWith(expect.objectContaining({ EntityId: 'A-501', Event: 'AgenticResultReceived' }));
    expect(upsertAgenticRun).toHaveBeenCalledWith(
      expect.objectContaining({ Artikel_Nummer: 'A-501', Status: AGENTIC_RUN_STATUS_REVIEW })
    );
  });

  // Regression: validate-only ("Prüfen" / enrol triage) reports reviewedBy 'triage'. It must go through
  // the auto-approve gate like a supervisor, never land in human `approved`.
  test.each([
    [true, AGENTIC_RUN_STATUS_AUTO_APPROVED],
    [false, AGENTIC_RUN_STATUS_REVIEW],
  ])('validate-only triage approval with autoApprovable=%s → %s', async (autoApprovable, expected) => {
    const { handleAgenticResult } = await import('../result-handler');
    const upsertAgenticRun = jest.fn(async () => undefined);
    const ctx = makeCtx('A-502', upsertAgenticRun);

    const result = await handleAgenticResult(
      {
        artikelNummer: 'A-502',
        payload: {
          artikelNummer: 'A-502',
          item: { Artikelbeschreibung: 'Item', Artikel_Nummer: 'A-502', searchQuery: 'example search' },
          status: 'completed',
          summary: 'Validate-only',
          reviewDecision: 'approved',
          reviewedBy: 'triage',
          needsReview: false,
          autoApprovable,
        },
      },
      { ctx, logger: console }
    );

    expect(result.status).toBe(expected);
    expect(upsertAgenticRun).toHaveBeenCalledWith(expect.objectContaining({ Artikel_Nummer: 'A-502', Status: expected }));
  });
});
