import type { AssemblyPart, AssemblyStep } from './assembly-contract';

/**
 * One catalogued item in the Einzelteile tree (GET /api/items/:id/parts-tree). The tree is built
 * from the assembly contracts down from the device: each node lists its contract's slots, and each
 * slot the part items sitting (or having sat) in it, which are nodes again.
 */
export interface PartsTreeNode {
  itemUUID: string;
  artikelNummer: string | null;
  label: string;
  /** Effective subcategory (the slot's target for an article-less part). */
  subCategory: number | null;
  /** Set once the part is out of the device (in a box); for another org's part the owner's name instead. */
  boxId: string | null;
  /** false once the unit was taken out of stock without a box (sold straight from the device). */
  inStock: boolean;
  /** Own answers to "Zustand des Teils?" / "Teilenummer (FRU)?". */
  condition: string | null;
  partNumber: string | null;
  /** The item has an assessment of its own. */
  assessed: boolean;
  scoreMin: number | null;
  scoreMax: number | null;
  quality: number | null;
  /** null when the item's subcategory has no assembly contract (a leaf part). */
  assembly: { steps: AssemblyStep[]; slots: PartsTreeSlot[] } | null;
}

export interface PartsTreeSlot {
  part: AssemblyPart;
  /** Stored presence/spec answers on the parent's assessment (null = unanswered). */
  answer: string | null;
  specAnswer: string | null;
  /** Part items linked to this slot, in-device and removed. */
  items: PartsTreeNode[];
}

export interface GroupedSlots {
  key: string;
  label: string;
  slots: PartsTreeSlot[];
}

/** Slots in work-step order; slots without a (known) step go into "Weitere Teile" at the end. */
export function groupSlotsBySteps(node: PartsTreeNode): GroupedSlots[] {
  if (!node.assembly) return [];
  const { steps, slots } = node.assembly;
  const known = new Set(steps.map((s) => s.key));
  const groups: GroupedSlots[] = steps.map((s) => ({ key: s.key, label: s.label, slots: slots.filter((sl) => sl.part.step === s.key) }));
  const rest = slots.filter((sl) => !sl.part.step || !known.has(sl.part.step));
  if (rest.length > 0) groups.push({ key: '__rest', label: steps.length > 0 ? 'Weitere Teile' : 'Teile', slots: rest });
  return groups.filter((g) => g.slots.length > 0);
}
