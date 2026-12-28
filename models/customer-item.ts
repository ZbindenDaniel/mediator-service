/**
 * What the customer detail view gets (GET /api/customer/items/:id). Its own shape instead of the
 * staff detail with fields hidden: a new column on `items` stays private until someone adds it here.
 */
export interface CustomerItemDetail {
  itemUUID: string;
  artikelNummer: string | null;
  title: string;
  /** Further model names/numbers (article spec "Weitere Bezeichnungen"). */
  alsoKnownAs: string | null;
  manufacturer: string | null;
  /** null = price on request (no price, or nobody assessed the unit yet). */
  price: number | null;
  /** Quality grade 1–5, null = not assessed. */
  quality: number | null;
  /** The owning organisation, which receives the purchase request. */
  provider: { label: string; contactEmail: string | null } | null;
  description: string | null;
  /** Specs of this unit (RAM, keyboard layout, …). */
  facts: CustomerSpec[];
  /** Specs of the article. */
  specs: CustomerSpec[];
  media: string[];
  documents: { name: string; url: string }[];
  partGroups: CustomerPartGroup[];
}

export interface CustomerSpec {
  key: string;
  value: string;
}

export interface CustomerPartGroup {
  label: string;
  parts: CustomerPart[];
}

export interface CustomerPart {
  itemUUID: string;
  label: string;
  /** Answer to "Zustand des Teils?", null = recorded but not assessed. */
  condition: string | null;
  partNumber: string | null;
  /** 0 = directly in the device, 1+ = inside a sub-assembly (webcam in the display). */
  depth: number;
  /** Soldered/integrated parts are shown but can't be bought separately. */
  builtIn: boolean;
}
