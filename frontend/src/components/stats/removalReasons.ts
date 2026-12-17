import { STATS_REMOVAL_REASONS, type StatsRemovalReason } from '../../../../models/stats';
import type { Segment } from './SegmentedBar';

// Fixed slot per reason (never re-ranked by size), so "Verkauft" is the same blue in every range.
// "Ohne Angabe" is missing data, so it gets the neutral gray instead of a sixth hue.
const SLOTS: Record<StatsRemovalReason, string> = {
  sold: 'var(--viz-1)',
  disposed: 'var(--viz-2)',
  'used-internally': 'var(--viz-3)',
  lost: 'var(--viz-4)',
  other: 'var(--viz-5)',
  unspecified: 'var(--viz-neutral)'
};

export function removalReasonSegments(units: Partial<Record<StatsRemovalReason, number>> | undefined): Segment[] {
  return STATS_REMOVAL_REASONS.map((r) => ({
    key: r.value,
    label: r.label,
    value: Number(units?.[r.value]) || 0,
    color: SLOTS[r.value],
    lightFill: r.value === 'lost',
    ink: r.value === 'unspecified' ? 'var(--viz-on-neutral)' : undefined
  }));
}
