import type { Segment } from './SegmentedBar';

// Nine run statuses fold into six parts (the segmented bar's limit). The order is fixed and each
// group keeps its categorical slot whatever is present, so a colour always means the same group.
const GROUPS: Array<{ key: string; label: string; statuses: string[]; slot: number }> = [
  { key: 'approved', label: 'Freigegeben', statuses: ['approved', 'auto_approved'], slot: 1 },
  { key: 'review', label: 'Zu prüfen', statuses: ['review'], slot: 2 },
  { key: 'active', label: 'In Arbeit', statuses: ['queued', 'running'], slot: 3 },
  { key: 'failed', label: 'Fehlgeschlagen', statuses: ['failed'], slot: 4 },
  { key: 'stopped', label: 'Abgelehnt / abgebrochen', statuses: ['rejected', 'cancelled'], slot: 5 },
  { key: 'notStarted', label: 'Nicht gestartet', statuses: ['notStarted'], slot: 6 }
];

export function aiStatusSegments(counts: Record<string, number | undefined> | undefined): Segment[] {
  return GROUPS.map((g) => ({
    key: g.key,
    label: g.label,
    value: g.statuses.reduce((s, st) => s + (Number(counts?.[st]) || 0), 0),
    color: `var(--viz-${g.slot})`,
    lightFill: g.slot === 4
  }));
}
