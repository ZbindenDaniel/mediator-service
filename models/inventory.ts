// Inventory cycle rule (docs/plans/inventory.md, "Derived Status: InventoryPending").
// Derived on read, never stored, so a changed INVENTORY_CYCLE_DAYS applies immediately.

export const DEFAULT_INVENTORY_CYCLE_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface InventoryCycleInput {
  LastInventoryDate?: string | null;
  ItemCount?: number | null;
}

export function isInventoryPending(box: InventoryCycleInput, cycleDays: number, now: Date = new Date()): boolean {
  // An empty box/shelf has nothing to count; listing it as due would only bury the real work.
  if (!(Number(box.ItemCount) > 0)) return false;
  // Plan decision 7: a cycle of 0 means every (non-empty) box is always due.
  if (!(cycleDays > 0)) return true;
  const last = typeof box.LastInventoryDate === 'string' ? Date.parse(box.LastInventoryDate) : NaN;
  if (Number.isNaN(last)) return true;
  return now.getTime() - last > cycleDays * DAY_MS;
}
