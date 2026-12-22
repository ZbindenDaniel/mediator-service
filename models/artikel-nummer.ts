// Canonical Artikelnummer form. Numeric numbers are stored zero-padded to 6 digits ("014002"), the form
// the ERP export, the media folders and the number minting already use. Before this rule the CSV
// importer stored whatever the file held, so a file whose zeros Excel had stripped created a second
// reference ("14002") next to the real one.
//
// Decisions (operator, 2026-12-21):
// - Only purely numeric values shorter than 6 digits are padded. Longer numbers and non-numeric values
//   (e.g. legacy "A-2000") are kept as they are: padding them would invent numbers nobody uses.

export const ARTIKEL_NUMMER_WIDTH = 6;

/** Trims the value and zero-pads purely numeric numbers to 6 digits; anything else is returned trimmed. */
export function normalizeArtikelNummer(value: string): string;
export function normalizeArtikelNummer(value: string | null | undefined): string | null | undefined;
export function normalizeArtikelNummer(value: string | null | undefined): string | null | undefined {
  if (value === null || value === undefined) return value;
  const trimmed = String(value).trim();
  if (/^\d+$/u.test(trimmed) && trimmed.length < ARTIKEL_NUMMER_WIDTH) {
    return trimmed.padStart(ARTIKEL_NUMMER_WIDTH, '0');
  }
  return trimmed;
}

/** True when the value is not in canonical form, i.e. normalizing it would change it. */
export function isNonCanonicalArtikelNummer(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return false;
  return normalizeArtikelNummer(value) !== value;
}
