import {
  clearProviderAuthFailure,
  findProviderAuthError,
  getProviderAuthFailure,
  recordProviderAuthFailure
} from '../provider-health';
import { FlowError } from '../flow/errors';

function openAiAuthError(): Error {
  const err = new Error('401 Your API key has expired. Create a new API key to continue.') as Error & Record<string, unknown>;
  err.status = 401;
  err.code = 'expired_secret_key';
  err.lc_error_code = 'MODEL_AUTHENTICATION';
  return err;
}

describe('provider-health', () => {
  afterEach(() => clearProviderAuthFailure());

  test('detects an auth error wrapped in a FlowError cause', () => {
    const wrapped = new FlowError('INTERNAL_ERROR', 'Unexpected failure', 500, { cause: openAiAuthError() });
    expect(findProviderAuthError(wrapped)).toEqual({
      status: 401,
      code: 'expired_secret_key',
      message: '401 Your API key has expired. Create a new API key to continue.'
    });
  });

  test('ignores unrelated failures', () => {
    const err = new Error('timeout') as Error & Record<string, unknown>;
    err.status = 500;
    expect(findProviderAuthError(new FlowError('INTERNAL_ERROR', 'Unexpected failure', 500, { cause: err }))).toBeNull();
    expect(findProviderAuthError(new FlowError('INVALID_JSON', 'bad json', 500))).toBeNull();
  });

  test('records occurrences and clears on success', () => {
    const detail = findProviderAuthError(openAiAuthError())!;
    recordProviderAuthFailure(detail, '019543', new Date('2026-12-15T12:40:10Z'));
    recordProviderAuthFailure(detail, '019544', new Date('2026-12-15T12:41:10Z'));
    expect(getProviderAuthFailure()).toMatchObject({
      occurrences: 2,
      itemId: '019544',
      firstSeenAt: '2026-12-15T12:40:10.000Z',
      lastSeenAt: '2026-12-15T12:41:10.000Z'
    });
    clearProviderAuthFailure();
    expect(getProviderAuthFailure()).toBeNull();
  });
});
