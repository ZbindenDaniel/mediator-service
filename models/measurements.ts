// Measurement completeness rule: does an article still need someone with a tape measure and a scale?
// Derived on read, never stored (same approach as models/inventory.ts), so editing a value clears it at once.
//
// Decisions (operator, 2026-12-18):
// - Every article needs all three dimensions and a weight; no per-category exemptions (no real case yet).
// - A value the AI pipeline filled in counts as present: there is no source marker, and we trust it for now.

export interface MeasurementInput {
  Länge_mm?: unknown;
  Breite_mm?: unknown;
  Höhe_mm?: unknown;
  Gewicht_kg?: unknown;
}

export type MeasurementField = 'Länge_mm' | 'Breite_mm' | 'Höhe_mm' | 'Gewicht_kg';

export const MEASUREMENT_FIELDS: readonly MeasurementField[] = ['Länge_mm', 'Breite_mm', 'Höhe_mm', 'Gewicht_kg'];

// 0 counts as missing: ERP exports and empty form fields both land as 0, and no real article measures 0.
function isPresent(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return false;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0;
}

export function getMissingMeasurements(ref: MeasurementInput | null | undefined): MeasurementField[] {
  if (!ref) return [...MEASUREMENT_FIELDS];
  return MEASUREMENT_FIELDS.filter((field) => !isPresent(ref[field]));
}

export function hasMissingMeasurements(ref: MeasurementInput | null | undefined): boolean {
  return getMissingMeasurements(ref).length > 0;
}
