// Why an item leaves stock ("Entnehmen"). Fixed list on purpose (decided 2026-12-17): reporting needs
// stable keys, and a per-tenant editable list can come later if operators miss a reason.
export const REMOVAL_REASON_WRONG_ENTRY = 'wrong-entry' as const;

export const REMOVAL_REASONS = [
  { value: 'sold', label: 'Verkauft' },
  { value: 'disposed', label: 'Entsorgt / recycelt' },
  { value: 'used-internally', label: 'Intern verwendet / verbaut' },
  { value: 'lost', label: 'Verloren / nicht auffindbar' },
  { value: REMOVAL_REASON_WRONG_ENTRY, label: 'Falsch erfasst' },
  { value: 'other', label: 'Sonstiges' }
] as const;

export type RemovalReason = (typeof REMOVAL_REASONS)[number]['value'];

export const REMOVAL_NOTE_MAX_LENGTH = 500;

const REMOVAL_REASON_VALUES = new Set<string>(REMOVAL_REASONS.map((entry) => entry.value));

export function isRemovalReason(value: unknown): value is RemovalReason {
  return typeof value === 'string' && REMOVAL_REASON_VALUES.has(value);
}

export function removalReasonLabel(value: unknown): string | null {
  const entry = REMOVAL_REASONS.find((candidate) => candidate.value === value);
  return entry ? entry.label : null;
}

// Trims and caps the free-text note; empty → null so the event Meta stays clean.
export function normalizeRemovalNote(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, REMOVAL_NOTE_MAX_LENGTH) : null;
}
