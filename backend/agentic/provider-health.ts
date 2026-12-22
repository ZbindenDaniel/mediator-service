// Tracks whether the LLM provider is currently rejecting our credentials (expired/invalid API key).
// Such a failure is provider-wide, not item-specific, so it is surfaced to admins instead of only
// landing in each run's LastError as a generic "Unexpected failure".
//
// WHY in-memory: the state is only meaningful for the running process — fixing the key means a
// container recreate, which resets it anyway; the next successful run clears it otherwise.

export interface ProviderAuthFailure {
  status: number | null;
  code: string | null;
  message: string;
  itemId: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
}

const AUTH_ERROR_CODES = new Set(['invalid_api_key', 'expired_secret_key', 'MODEL_AUTHENTICATION']);

let current: ProviderAuthFailure | null = null;

function readField(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

/** Finds a provider authentication error in `err` or its `cause` chain (FlowError wraps the original). */
export function findProviderAuthError(err: unknown): { status: number | null; code: string | null; message: string } | null {
  let node: unknown = err;
  for (let depth = 0; node && depth < 5; depth += 1) {
    const status = readField(node, 'status');
    const code = readField(node, 'code');
    const lcCode = readField(node, 'lc_error_code');
    const isAuthStatus = status === 401 || status === 403;
    const isAuthCode =
      (typeof code === 'string' && AUTH_ERROR_CODES.has(code)) ||
      (typeof lcCode === 'string' && AUTH_ERROR_CODES.has(lcCode));
    if (isAuthStatus || isAuthCode) {
      const message = node instanceof Error ? node.message : String(readField(node, 'message') ?? 'authentication failed');
      return {
        status: typeof status === 'number' ? status : null,
        code: typeof code === 'string' ? code : typeof lcCode === 'string' ? lcCode : null,
        message
      };
    }
    node = readField(node, 'cause');
  }
  return null;
}

export function recordProviderAuthFailure(
  detail: { status: number | null; code: string | null; message: string },
  itemId: string | null,
  now: Date = new Date()
): void {
  const at = now.toISOString();
  current = {
    ...detail,
    itemId,
    firstSeenAt: current?.firstSeenAt ?? at,
    lastSeenAt: at,
    occurrences: (current?.occurrences ?? 0) + 1
  };
}

export function clearProviderAuthFailure(): void {
  current = null;
}

export function getProviderAuthFailure(): ProviderAuthFailure | null {
  return current ? { ...current } : null;
}
