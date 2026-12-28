import { groupSlotsBySteps } from '../../models/parts-tree';
import type { PartsTreeNode } from '../../models/parts-tree';
import { SLOT_INTEGRATED, isSlotMissingAnswer } from '../../models/assembly-contract';
import type { CustomerPart, CustomerPartGroup, CustomerSpec } from '../../models/customer-item';

// Shapes staff data into what customers (role `viewer`) may see. Pure, so the rules are testable.

/** Article spec key that holds further model names; shown under the title instead of in the spec list. */
export const ALSO_KNOWN_AS_KEY = 'Weitere Bezeichnungen';

interface PricedRow {
  InstancePrice?: number | null;
  InstancePriceSource?: string | null;
  Quality?: unknown;
}

/**
 * The price a customer sees, or null for "auf Anfrage". Without a grade the formula falls back to its
 * lowest factor, which would offer an unassessed CHF 250 laptop for CHF 50; a fixed price counts as is.
 */
export function customerPrice(row: PricedRow): number | null {
  const price = row.InstancePrice;
  if (typeof price !== 'number' || !(price > 0)) return null;
  const assessed = row.Quality !== null && row.Quality !== undefined;
  return assessed || row.InstancePriceSource === 'override' ? price : null;
}

// List rows carry the whole item; these say nothing to a customer or identify the unit/its buyer.
const STAFF_ONLY_ROW_FIELDS = [
  'SerialNumber', 'MacAddress', 'ShopOrderNumber', 'ShopwareVariantId', 'ShopwareProductId',
  'LastSyncedAt', 'Verkaufspreis', 'PreisOverride', 'InstancePriceSource'
];

export function customerListRow<T extends Record<string, unknown>>(row: T): T {
  const copy: Record<string, unknown> = { ...row, InstancePrice: customerPrice(row as PricedRow) };
  for (const field of STAFF_ONLY_ROW_FIELDS) delete copy[field];
  return copy as T;
}

/** Spec object (key → text or list) as non-empty rows; legacy plain text becomes one row. */
export function specEntries(value: unknown): CustomerSpec[] {
  if (typeof value === 'string') return value.trim() ? [{ key: 'Spezifikationen', value: value.trim() }] : [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>)
    .map(([key, raw]) => ({ key, value: (Array.isArray(raw) ? raw.map((v) => String(v)).join(', ') : String(raw ?? '')).trim() }))
    .filter((entry) => entry.value !== '');
}

function partsIn(node: PartsTreeNode, depth: number): CustomerPartGroup[] {
  return groupSlotsBySteps(node).map((group) => ({
    label: group.label,
    parts: group.slots.flatMap((slot): CustomerPart[] => {
      // Only recorded parts that can still be there: a slot nobody looked at is a promise we can't keep.
      if (isSlotMissingAnswer(slot.answer ?? undefined)) return [];
      const present = slot.items.filter((item) => !item.boxId && item.inStock);
      return present.flatMap((item, i) => [
        {
          itemUUID: item.itemUUID,
          label: i === 0 ? slot.part.label : `${slot.part.label} ${i + 1}`,
          condition: item.condition,
          partNumber: item.partNumber,
          depth,
          builtIn: slot.answer === SLOT_INTEGRATED
        },
        ...partsIn(item, depth + 1).flatMap((nested) => nested.parts)
      ]);
    })
  }));
}

/** The device's recorded parts by work step; sub-assemblies' parts follow their assembly, indented. */
export function customerPartGroups(tree: PartsTreeNode | null): CustomerPartGroup[] {
  return tree ? partsIn(tree, 0).filter((group) => group.parts.length > 0) : [];
}
