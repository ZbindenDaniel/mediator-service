import {
  AGENTIC_RUN_STATUS_APPROVED,
  AGENTIC_RUN_STATUS_AUTO_APPROVED,
  AGENTIC_RUN_STATUS_NOT_STARTED,
  AGENTIC_RUN_STATUS_QUEUED,
  AGENTIC_RUN_STATUS_RUNNING,
  normalizeAgenticRunStatus
} from '../../../models';
import type { Item } from '../../../models';

export type KiBulkAction = 'start' | 'repeat' | 'stop';

export interface KiBulkGroups {
  // notStarted → /api/agentic/run
  start: Item[];
  // settled run (review, approved, failed, …) → /agentic/restart
  repeat: Item[];
  // queued or running → /agentic/cancel
  stop: Item[];
  approvedInRepeat: number;
  missingArtikelNummer: Item[];
}

// Runs live per Artikel_Nummer, so several selected instances of one ref count (and run) once.
export function groupItemsForKi(items: readonly Item[]): KiBulkGroups {
  const groups: KiBulkGroups = { start: [], repeat: [], stop: [], approvedInRepeat: 0, missingArtikelNummer: [] };
  const seen = new Set<string>();
  for (const item of items) {
    const artikelNummer = typeof item?.Artikel_Nummer === 'string' ? item.Artikel_Nummer.trim() : '';
    if (!artikelNummer) {
      groups.missingArtikelNummer.push(item);
      continue;
    }
    if (seen.has(artikelNummer)) continue;
    seen.add(artikelNummer);
    const status = item.AgenticStatus ? normalizeAgenticRunStatus(item.AgenticStatus) : AGENTIC_RUN_STATUS_NOT_STARTED;
    if (status === AGENTIC_RUN_STATUS_RUNNING || status === AGENTIC_RUN_STATUS_QUEUED) {
      groups.stop.push(item);
    } else if (status === AGENTIC_RUN_STATUS_NOT_STARTED) {
      groups.start.push(item);
    } else {
      groups.repeat.push(item);
      if (status === AGENTIC_RUN_STATUS_APPROVED || status === AGENTIC_RUN_STATUS_AUTO_APPROVED) {
        groups.approvedInRepeat += 1;
      }
    }
  }
  return groups;
}

export function defaultKiBulkAction(groups: KiBulkGroups): KiBulkAction {
  if (groups.start.length) return 'start';
  if (groups.repeat.length) return 'repeat';
  if (groups.stop.length) return 'stop';
  return 'start';
}
