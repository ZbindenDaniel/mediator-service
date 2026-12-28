// TODO(agent): add action tests.
// TODO(search-hersteller): Validate Hersteller/Suchbegriff exact-match warnings once deployed.
// TODO(search-suchbegriff): Confirm Suchbegriff search performance and add DB indexes if needed.
// TODO(search-suchbegriff): Re-evaluate Suchbegriff fallback logging volume after monitoring search traffic.
// TODO(agent): Review Langtext search tokenization once structured payload telemetry is available.
// TODO(deep-search): Confirm default deep search behavior once product guidance is finalized.
// TODO(search-deep-fields): Validate Kurzbeschreibung/Langtext weighting after ranking feedback.
// TODO(search-helper): Verify helper scoring parity after rollout.
import type { IncomingMessage, ServerResponse } from 'http';
import { query } from '../db-client';
import { compareTwoStrings } from 'string-similarity';
import { PUBLIC_ORIGIN } from '../config';
import { defineHttpAction } from './index';
import { ItemEinheit, normalizeItemEinheit } from '../../models';
import { writeScopeParams } from '../lib/ownership';
import { PART_NUMBERS_CTE } from '../lib/part-numbers';
import { redactItemRows } from '../lib/redaction';

function normalize(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function resolveSearchSuchbegriff(
  value: unknown,
  fallback: { artikelbeschreibung?: unknown; artikelNummer?: unknown; context: string; itemUUID?: string | null }
): string {
  try {
    const primary = asNonEmptyString(value);
    if (primary) {
      return primary;
    }
    const fallbackArtikelbeschreibung = asNonEmptyString(fallback.artikelbeschreibung);
    if (fallbackArtikelbeschreibung) {
      console.info('[search] Using Artikelbeschreibung fallback for Suchbegriff search normalization', {
        context: fallback.context,
        artikelNummer: fallback.artikelNummer ?? null,
        itemUUID: fallback.itemUUID ?? null
      });
      return fallbackArtikelbeschreibung;
    }
    const fallbackArtikelNummer = asNonEmptyString(fallback.artikelNummer);
    if (fallbackArtikelNummer) {
      console.info('[search] Using Artikel_Nummer fallback for Suchbegriff search normalization', {
        context: fallback.context,
        artikelNummer: fallback.artikelNummer ?? null,
        itemUUID: fallback.itemUUID ?? null
      });
      return fallbackArtikelNummer;
    }
    return '';
  } catch (error) {
    console.error('[search] Failed to resolve Suchbegriff fallback', {
      context: fallback.context,
      artikelNummer: fallback.artikelNummer ?? null,
      itemUUID: fallback.itemUUID ?? null,
      error
    });
    return '';
  }
}

function computeTokenScore(tokens: string[], candidateTokens: string[]): number {
  if (!tokens.length || !candidateTokens.length) {
    return 0;
  }

  let aggregate = 0;
  for (const token of tokens) {
    let best = 0;
    for (const candidate of candidateTokens) {
      const score = compareTwoStrings(token, candidate);
      if (score > best) {
        best = score;
        if (best >= 1) {
          break;
        }
      }
    }
    aggregate += best;
  }

  return aggregate / tokens.length;
}

const DEFAULT_SEARCH_EINHEIT: ItemEinheit = ItemEinheit.Stk;
const DEFAULT_ITEM_LIMIT = 3;

function parseSearchLimit(value: string | null, context: string, fallback: number): number {
  if (!value) {
    return fallback;
  }
  try {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
    console.warn('[search] Invalid limit parameter; using default.', {
      context,
      provided: value,
      fallback
    });
  } catch (error) {
    console.error('[search] Failed to parse limit parameter; using default.', {
      context,
      provided: value,
      fallback,
      error
    });
  }
  return fallback;
}

// TODO(agent): Consider centralizing Auf_Lager parsing once search response normalization is shared across actions.
function parseAufLagerValue(value: unknown, context: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = Number.parseFloat(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    } catch (error) {
      console.error('[search] Failed to parse Auf_Lager value', { context, value, error });
      return 0;
    }
  }
  return 0;
}

function normalizeSearchEinheit(value: unknown, context: string): ItemEinheit {
  try {
    const normalized = normalizeItemEinheit(value);
    if (normalized) {
      return normalized;
    }
    if (typeof value === 'string' && value.trim().length > 0) {
      console.warn('[search] Invalid Einheit encountered while preparing response; falling back to default.', {
        context,
        provided: value
      });
    } else if (value !== null && value !== undefined) {
      console.warn('[search] Unexpected Einheit type encountered while preparing response; falling back to default.', {
        context,
        providedType: typeof value
      });
    }
  } catch (error) {
    console.error('[search] Failed to normalize Einheit for response; using default.', {
      context,
      error
    });
  }
  return DEFAULT_SEARCH_EINHEIT;
}

function computeSimilarityScore(term: string, tokens: string[], candidate: unknown): number {
  const normalizedCandidate = normalize(candidate);
  if (!normalizedCandidate) return 0;

  const normalizedTerm = normalize(term);
  if (normalizedCandidate === normalizedTerm) return 1; // exact only

  // Whole-string similarity (never reaches 1 unless exact)
  const baseScore = Math.min(compareTwoStrings(normalizedTerm, normalizedCandidate), 0.99);

  const candidateTokens = normalizedCandidate.split(/\s+/).filter(Boolean);
  const queryTokens = (tokens && tokens.length ? tokens : normalizedTerm.split(/\s+/)).filter(Boolean);

  // For each query token, find its best fuzzy match in candidate tokens
  const perTokenBest: number[] = queryTokens.map(qt => {
    let best = 0;
    for (const ct of candidateTokens) best = Math.max(best, compareTwoStrings(qt, ct));
    // ignore tiny accidental similarities (noise/extra words)
    return best >= 0.35 ? best : 0;
  });

  // Soft-OR aggregation: 1 - Π(1 - s_i)
  // Extra tokens with 0 similarity do not reduce the score.
  const softRecall = 1 - perTokenBest.reduce((prod, s) => prod * (1 - s), 1);

  // Combine conservatively
  return Math.max(baseScore, softRecall);
}

type FieldScoreEntry<FieldName extends string> = {
  fieldName: FieldName;
  value: unknown;
  exactMatchValue?: unknown;
};

type FieldScoreSummary<FieldName extends string> = {
  fieldScores: Record<FieldName, number>;
  bestField: FieldName;
  bestScore: number;
};

function scoreFieldEntries<FieldName extends string>(
  term: string,
  tokens: string[],
  fields: Array<FieldScoreEntry<FieldName>>
): FieldScoreSummary<FieldName> {
  const fieldScores = {} as Record<FieldName, number>;
  if (!fields.length) {
    console.error('[search] No fields provided for scoring', { term });
    return {
      fieldScores,
      bestField: '' as FieldName,
      bestScore: 0
    };
  }

  let bestField = fields[0].fieldName;
  let bestScore = 0;
  const normalizedTerm = normalize(term);

  for (const field of fields) {
    try {
      let score = computeSimilarityScore(term, tokens, field.value);
      if (field.exactMatchValue !== undefined) {
        const normalizedExact = normalize(field.exactMatchValue);
        if (normalizedExact && normalizedExact === normalizedTerm) {
          score = 1;
        }
      }
      fieldScores[field.fieldName] = score;
      if (score > bestScore) {
        bestScore = score;
        bestField = field.fieldName;
      }
    } catch (error) {
      console.error('[search] Failed to score field entry', {
        fieldName: field.fieldName,
        error
      });
      fieldScores[field.fieldName] = 0;
    }
  }

  return { fieldScores, bestField, bestScore };
}

// TODO(search-field-scores): Review field score weighting after observing ranking feedback.
function hasExactMatchFieldValue(values: unknown[]): boolean {
  return values.some(value => {
    if (typeof value === 'string') {
      return value.trim().length > 0;
    }
    if (typeof value === 'number') {
      return Number.isFinite(value);
    }
    return false;
  });
}

function parseDeepSearchParam(value: string | null): boolean {
  if (!value) {
    return true;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return true;
  }
  if (['true', '1', 'yes', 'y', 'on'].includes(normalized)) {
    return true;
  }
  if (['false', '0', 'no', 'n', 'off'].includes(normalized)) {
    return false;
  }
  console.warn('[search] Invalid deep search parameter; defaulting to false.', {
    provided: value
  });
  return false;
}

type ItemFieldScores = {
  scoreSuchbegriff: number;
  scoreHersteller: number;
  scoreArtikelbeschreibung: number;
  scoreKurzbeschreibung: number;
  scoreLangtext: number;
  scoreArtikelNummer: number;
  scoreItemUUID: number;
  scoreBoxID: number;
  scoreSerialNumber: number;
  scoreMacAddress: number;
  scoreEAN: number;
  bestScore: number;
  bestField:
    | 'Suchbegriff'
    | 'Hersteller'
    | 'Artikelbeschreibung'
    | 'Kurzbeschreibung'
    | 'Langtext'
    | 'ArtikelNummer'
    | 'ItemUUID'
    | 'BoxID'
    | 'SerialNumber'
    | 'MacAddress'
    | 'EAN'
    | 'PartNumbers';
};

// TODO(search-typing): Revisit search score input types if new search fields are introduced.
type SearchScoreField = string | number | null | undefined;

interface SearchScoreItem {
  Artikel_Nummer?: SearchScoreField;
  Artikelbeschreibung?: SearchScoreField;
  Suchbegriff?: SearchScoreField;
  Hersteller?: SearchScoreField;
  Kurzbeschreibung?: SearchScoreField;
  Langtext?: SearchScoreField;
  ItemUUID?: SearchScoreField;
  BoxID?: SearchScoreField;
  SerialNumber?: SearchScoreField;
  MacAddress?: SearchScoreField;
  EAN?: SearchScoreField;
  PartNumbers?: string[] | null;
}

interface SearchScoreReference {
  Artikel_Nummer?: SearchScoreField;
  Artikelbeschreibung?: SearchScoreField;
  Suchbegriff?: SearchScoreField;
  Hersteller?: SearchScoreField;
  Kurzbeschreibung?: SearchScoreField;
  Langtext?: SearchScoreField;
  EAN?: SearchScoreField;
}

type ReferenceFieldScores = {
  scoreSuchbegriff: number;
  scoreHersteller: number;
  scoreArtikelbeschreibung: number;
  scoreKurzbeschreibung: number;
  scoreLangtext: number;
  scoreArtikelNummer: number;
  scoreEAN: number;
  bestScore: number;
  bestField: 'Suchbegriff' | 'Hersteller' | 'Artikelbeschreibung' | 'Kurzbeschreibung' | 'Langtext' | 'ArtikelNummer' | 'EAN';
};

function scoreItem(
  term: string,
  tokens: string[],
  item: SearchScoreItem,
  includeDeepFields: boolean
): ItemFieldScores {
  const suchbegriffCandidate = resolveSearchSuchbegriff(item?.Suchbegriff, {
    artikelbeschreibung: item?.Artikelbeschreibung,
    artikelNummer: item?.Artikel_Nummer,
    context: `item-score-${item?.ItemUUID ?? 'unknown'}`,
    itemUUID: typeof item?.ItemUUID === 'string' ? item.ItemUUID : undefined
  });
  const normalizedTerm = normalize(term);
  const normalizedSuchbegriff = normalize(suchbegriffCandidate);
  const isSuchbegriffExact = normalizedSuchbegriff && normalizedSuchbegriff === normalizedTerm;
  if (isSuchbegriffExact) {
    console.info('[search] Suchbegriff exact match detected in item score', {
      itemId: item?.ItemUUID ?? null,
      artikelNummer: item?.Artikel_Nummer ?? null
    });
  }
  const normalizedHersteller = normalize(item?.Hersteller);
  const isHerstellerExact = normalizedHersteller && normalizedHersteller === normalizedTerm;
  if (isHerstellerExact) {
    console.info('[search] Hersteller exact match detected in item score', {
      itemId: item?.ItemUUID ?? null,
      artikelNummer: item?.Artikel_Nummer ?? null
    });
  }

  const { fieldScores, bestField, bestScore } = scoreFieldEntries<ItemFieldScores['bestField']>(
    term,
    tokens,
    [
      {
        fieldName: 'Suchbegriff',
        value: suchbegriffCandidate,
        exactMatchValue: isSuchbegriffExact ? suchbegriffCandidate : undefined
      },
      {
        fieldName: 'Hersteller',
        value: item?.Hersteller,
        exactMatchValue: isHerstellerExact ? item?.Hersteller : undefined
      },
      { fieldName: 'Artikelbeschreibung', value: item?.Artikelbeschreibung },
      { fieldName: 'Kurzbeschreibung', value: includeDeepFields ? item?.Kurzbeschreibung : null },
      { fieldName: 'Langtext', value: includeDeepFields ? item?.Langtext : null },
      { fieldName: 'ArtikelNummer', value: item?.Artikel_Nummer },
      { fieldName: 'ItemUUID', value: item?.ItemUUID },
      { fieldName: 'BoxID', value: item?.BoxID },
      { fieldName: 'SerialNumber', value: item?.SerialNumber },
      { fieldName: 'MacAddress', value: item?.MacAddress },
      { fieldName: 'EAN', value: item?.EAN },
      {
        fieldName: 'PartNumbers',
        value: item?.PartNumbers?.join(' '),
        exactMatchValue: item?.PartNumbers?.find((number) => normalize(number) === normalizedTerm)
      }
    ]
  );

  return {
    scoreSuchbegriff: fieldScores.Suchbegriff,
    scoreHersteller: fieldScores.Hersteller,
    scoreArtikelbeschreibung: fieldScores.Artikelbeschreibung,
    scoreKurzbeschreibung: fieldScores.Kurzbeschreibung,
    scoreLangtext: fieldScores.Langtext,
    scoreArtikelNummer: fieldScores.ArtikelNummer,
    scoreItemUUID: fieldScores.ItemUUID,
    scoreBoxID: fieldScores.BoxID,
    scoreSerialNumber: fieldScores.SerialNumber,
    scoreMacAddress: fieldScores.MacAddress,
    scoreEAN: fieldScores.EAN,
    bestScore,
    bestField
  };
}

function scoreBox(term: string, tokens: string[], box: any): number {
  // Notes count so unkatalogisiert (U-) boxes are found by their free-text contents.
  const fields = [box?.BoxID, box?.LocationId, box?.Label, box?.Notes];
  let best = 0;
  for (const field of fields) {
    const similarity = computeSimilarityScore(term, tokens, field);
    if (similarity > best) {
      best = similarity;
      if (best >= 1) {
        break;
      }
    }
  }

  return best;
}

function scoreReference(
  term: string,
  tokens: string[],
  reference: SearchScoreReference,
  includeDeepFields: boolean
): ReferenceFieldScores {
  const suchbegriffCandidate = resolveSearchSuchbegriff(reference?.Suchbegriff, {
    artikelbeschreibung: reference?.Artikelbeschreibung,
    artikelNummer: reference?.Artikel_Nummer,
    context: `ref-score-${reference?.Artikel_Nummer ?? 'unknown'}`
  });
  const normalizedTerm = normalize(term);
  const normalizedSuchbegriff = normalize(suchbegriffCandidate);
  const isSuchbegriffExact = normalizedSuchbegriff && normalizedSuchbegriff === normalizedTerm;
  if (isSuchbegriffExact) {
    console.info('[search] Suchbegriff exact match detected in reference score', {
      artikelNummer: reference?.Artikel_Nummer ?? null
    });
  }
  const normalizedHersteller = normalize(reference?.Hersteller);
  const isHerstellerExact = normalizedHersteller && normalizedHersteller === normalizedTerm;
  if (isHerstellerExact) {
    console.info('[search] Hersteller exact match detected in reference score', {
      artikelNummer: reference?.Artikel_Nummer ?? null
    });
  }

  const { fieldScores, bestField, bestScore } = scoreFieldEntries<ReferenceFieldScores['bestField']>(
    term,
    tokens,
    [
      {
        fieldName: 'Suchbegriff',
        value: suchbegriffCandidate,
        exactMatchValue: isSuchbegriffExact ? suchbegriffCandidate : undefined
      },
      {
        fieldName: 'Hersteller',
        value: reference?.Hersteller,
        exactMatchValue: isHerstellerExact ? reference?.Hersteller : undefined
      },
      { fieldName: 'Artikelbeschreibung', value: reference?.Artikelbeschreibung },
      { fieldName: 'Kurzbeschreibung', value: includeDeepFields ? reference?.Kurzbeschreibung : null },
      { fieldName: 'Langtext', value: includeDeepFields ? reference?.Langtext : null },
      { fieldName: 'ArtikelNummer', value: reference?.Artikel_Nummer },
      { fieldName: 'EAN', value: reference?.EAN }
    ]
  );

  return {
    scoreSuchbegriff: fieldScores.Suchbegriff,
    scoreHersteller: fieldScores.Hersteller,
    scoreArtikelbeschreibung: fieldScores.Artikelbeschreibung,
    scoreKurzbeschreibung: fieldScores.Kurzbeschreibung,
    scoreLangtext: fieldScores.Langtext,
    scoreArtikelNummer: fieldScores.ArtikelNummer,
    scoreEAN: fieldScores.EAN,
    bestScore,
    bestField
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// Owner-check params in the `? OR COALESCE(<owner>, ?) = ?` order used by the queries here.
function scopeForPositional(): [boolean, string | null, string | null] {
  const [unrestricted, tenant, defaultTenant] = writeScopeParams();
  return [unrestricted, defaultTenant, tenant];
}

// Convert SQLite-style ? placeholders to Postgres-style $1, $2, ... positional params
function toPositional(sql: string): string {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
}

export interface ReferenceSearchOptions {
  deepSearch?: boolean;
  limit?: number;
}

export interface ReferenceSearchResult {
  refs: Array<Record<string, unknown>>;
  /** True when no row reached the 50 % token threshold and the best weaker matches were returned instead. */
  relaxed: boolean;
  topScore: number;
}

// The SQL only requires a single token hit; the 50 % rule is applied here so that when nothing
// clears it we still hand back the best weaker matches (ranked) instead of an empty list. The
// SQL orders by score, so whenever any row clears the threshold the strict set is exactly what
// the old `WHERE token_hits >= minTokenHits` produced — the relaxation only ever kicks in on
// what used to be zero results.
const RELAXED_MIN_TOKEN_HITS = 1;

function applyTokenThreshold<T extends { tokenHits: number }>(
  rows: T[],
  minTokenHits: number
): { rows: T[]; relaxed: boolean } {
  const strict = rows.filter((row) => row.tokenHits >= minTokenHits);
  if (strict.length || !rows.length) return { rows: strict, relaxed: false };
  return { rows, relaxed: true };
}

/**
 * Token-based fuzzy reference (item_refs) search — the single matcher used for
 * "similar/existing reference" lookups (manual item creation via
 * `/api/search?scope=refs`, and device intake). Returns the deduped, ranked
 * item_refs rows (each with exemplar item/box/location fields). Kept as the one
 * shared implementation so every entry point matches identically.
 */
export async function searchItemReferences(
  rawTerm: string,
  opts: ReferenceSearchOptions = {}
): Promise<Array<Record<string, unknown>>> {
  return (await searchItemReferencesDetailed(rawTerm, opts)).refs;
}

export async function searchItemReferencesDetailed(
  rawTerm: string,
  opts: ReferenceSearchOptions = {}
): Promise<ReferenceSearchResult> {
  const empty: ReferenceSearchResult = { refs: [], relaxed: false, topScore: 0 };
  const trimmed = (rawTerm ?? '').trim();
  if (!trimmed) return empty;
  const ownerScope = scopeForPositional();
  const normalized = trimmed.toLowerCase();
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (!tokens.length) return empty;

  const deepSearch = opts.deepSearch ?? true;
  const limit = opts.limit ?? 10;
  const minTokenHits = Math.max(1, Math.ceil(tokens.length * 0.5));
  const suchbegriffFallbackExpr =
    `COALESCE(NULLIF(r."Suchbegriff", ''), r."Artikelbeschreibung", r."Artikel_Nummer", '')`;

  let refTokenPresenceTerms = '';
  let refExactMatchExpr = '';
  let refSql = '';
  let refParams: Array<string | number | boolean | null> = [];
  try {
    const like7 = (t: string) => {
      const p = `%${t}%`;
      return [p, p, p, p, p, p, p] as [string, string, string, string, string, string, string];
    };

    refTokenPresenceTerms = tokens
      .map(
        () => `
    CASE WHEN (
      lower(r."Artikel_Nummer") LIKE ?
      OR lower(COALESCE(r."Artikelbeschreibung", '')) LIKE ?
      OR lower(COALESCE(r."Kurzbeschreibung", '')) LIKE ?
      OR lower(${suchbegriffFallbackExpr}) LIKE ?
      OR lower(COALESCE(r."Langtext", '')) LIKE ?
      OR lower(COALESCE(r."Hersteller", '')) LIKE ?
      OR lower(COALESCE(r."EAN", '')) LIKE ?
    ) THEN 1 ELSE 0 END
  `
      )
      .join(" + ");

    refExactMatchExpr = `
    CASE WHEN (
      lower(r."Artikel_Nummer") = ?
      OR lower(COALESCE(r."Artikelbeschreibung", '')) = ?
      OR lower(${suchbegriffFallbackExpr}) = ?
      OR lower(COALESCE(r."Hersteller", '')) = ?
      OR lower(COALESCE(r."EAN", '')) = ?
    ) THEN 1 ELSE 0 END
  `;

    refSql = `
    SELECT *
    FROM (
      SELECT
        r.*,
        (${refTokenPresenceTerms}) AS token_hits,
        ${refExactMatchExpr} AS exact_match,
        CASE
          WHEN ${refExactMatchExpr} = 1 THEN 1.0
          ELSE (CAST((${refTokenPresenceTerms}) AS REAL) / ?) * 0.99
        END AS sql_score,
        (
          SELECT i."ItemUUID"
          FROM items i
          WHERE i."Artikel_Nummer" = r."Artikel_Nummer"
          ORDER BY i."UpdatedAt" DESC
          LIMIT 1
        ) AS exemplar_item_uuid,
        (
          SELECT i."BoxID"
          FROM items i
          WHERE i."Artikel_Nummer" = r."Artikel_Nummer"
          AND i."BoxID" IS NOT NULL
          AND (? OR COALESCE(i."TenantId", ?) = ?)
          ORDER BY i."UpdatedAt" DESC
          LIMIT 1
        ) AS exemplar_box_id,
        (
          SELECT COALESCE(i."Location", b."Label")
          FROM items i
          LEFT JOIN boxes b ON i."BoxID" = b."BoxID"
          WHERE i."Artikel_Nummer" = r."Artikel_Nummer"
          AND (? OR COALESCE(i."TenantId", ?) = ?)
          ORDER BY i."UpdatedAt" DESC
          LIMIT 1
        ) AS exemplar_location
      FROM item_refs r
    )
    WHERE token_hits >= ?
    ORDER BY exact_match DESC, sql_score DESC
    LIMIT 25
  `;

    refParams = [
      // token_hits params (7 per token: Artikel_Nummer, Artikelbeschreibung, Kurzbeschreibung, Suchbegriff, Langtext, Hersteller, EAN)
      ...tokens.flatMap(like7),
      // exact_match params (equality: Artikel_Nummer, Artikelbeschreibung, Suchbegriff, Hersteller, EAN)
      normalized,
      normalized,
      normalized,
      normalized,
      normalized,
      // sql_score CASE exact_match params (repeat equality)
      normalized,
      normalized,
      normalized,
      normalized,
      normalized,
      // sql_score token_hits terms again (used in ELSE)
      ...tokens.flatMap(like7),
      // divisor = tokens.length
      tokens.length,
      // exemplar box + location subqueries: only the requester's own items (tenancy §2a)
      ...ownerScope,
      ...ownerScope,
      // WHERE threshold — any hit; the 50 % rule is applied in JS (see applyTokenThreshold)
      RELAXED_MIN_TOKEN_HITS
    ];
  } catch (error) {
    console.error('[search] Failed to build reference search query', { term: trimmed, error });
    throw error;
  }

  let rawRefs: any[] = [];
  try {
    rawRefs = await query(toPositional(refSql), refParams);
  } catch (error) {
    console.error('[search] Failed to execute reference search query', { term: trimmed, error });
    throw error;
  }

  const deduped = new Map<
    string,
    { ref: Record<string, unknown>; score: number; exact: number; tokenHits: number; scoreBreakdown: ReferenceFieldScores }
  >();

  for (const row of rawRefs) {
    const {
      token_hits,
      exact_match,
      sql_score,
      exemplar_item_uuid,
      exemplar_box_id,
      exemplar_location,
      ...rest
    } = row as Record<string, any>;
    const reference = {
      ...rest,
      exemplarItemUUID: exemplar_item_uuid ?? null,
      exemplarBoxID: exemplar_box_id ?? null,
      exemplarLocation: exemplar_location ?? null
    } as Record<string, unknown> & { Artikel_Nummer?: string };
    const suchbegriffCheck = resolveSearchSuchbegriff(reference.Suchbegriff, {
      artikelbeschreibung: reference.Artikelbeschreibung,
      artikelNummer: reference.Artikel_Nummer,
      context: `ref-exact-match-${reference.Artikel_Nummer ?? 'unknown'}`
    });
    if (
      typeof token_hits === 'number' &&
      token_hits > 0 &&
      !hasExactMatchFieldValue([
        reference.Artikel_Nummer,
        reference.Artikelbeschreibung,
        suchbegriffCheck,
        reference.Hersteller,
        reference.EAN
      ])
    ) {
      console.warn('[search] Reference token hits without exact-match fields populated', {
        artikelNummer: reference.Artikel_Nummer ?? null,
        tokenHits: token_hits
      });
    }
    const key = reference.Artikel_Nummer;
    if (!key) {
      continue;
    }
    const scoreBreakdown = scoreReference(normalized, tokens, reference, deepSearch);
    const score = scoreBreakdown.bestScore;
    const exactValue = typeof exact_match === "number" ? exact_match : 0;
    const tokenHits = typeof token_hits === 'number' ? token_hits : 0;
    const existing = deduped.get(key);
    if (!existing || score > existing.score || (score === existing.score && exactValue > existing.exact)) {
      deduped.set(key, { ref: reference, score, exact: exactValue, tokenHits, scoreBreakdown });
    }
  }

  const { rows: kept, relaxed } = applyTokenThreshold(Array.from(deduped.values()), minTokenHits);
  const sorted = kept.sort((a, b) => {
    if (b.exact !== a.exact) {
      return b.exact - a.exact;
    }
    return b.score - a.score;
  });

  const topRefScore = sorted.length ? sorted[0].score : 0;
  const refs = sorted.slice(0, limit).map((entry) => entry.ref);

  console.log("[search]", trimmed, "(refs) →", refs.length, "references", "top score", topRefScore.toFixed(3), relaxed ? "(relaxed: below 50% token threshold)" : "");

  return { refs, relaxed, topScore: topRefScore };
}

const action = defineHttpAction({
  key: 'search',
  label: 'Search',
  appliesTo: () => false,
  matches: (path, method) => path === '/api/search' && method === 'GET',
  async handle(req: IncomingMessage, res: ServerResponse, ctx: any) {
    try {
      console.log("[search] request");
      const url = new URL(req.url || '', PUBLIC_ORIGIN);
      const term =
        url.searchParams.get("term") ||
        url.searchParams.get("q") ||
        url.searchParams.get("material") ||
        "";
      if (!term) return sendJson(res, 400, { error: "query term is required" });

      const trimmed = term.trim();
      if (!trimmed) {
        return sendJson(res, 400, { error: "query term is required" });
      }

      const normalized = trimmed.toLowerCase();
      const tokens = normalized.split(/\s+/).filter(Boolean);
      if (!tokens.length) {
        return sendJson(res, 400, { error: "query term is required" });
      }

      // require at least 50% of tokens (min 1)
      const minTokenHits = Math.max(1, Math.ceil(tokens.length * 0.5));
      const suchbegriffFallbackExpr =
        `COALESCE(NULLIF(r."Suchbegriff", ''), r."Artikelbeschreibung", r."Artikel_Nummer", '')`;
      const ownerScope = scopeForPositional();

      const scopeParam = url.searchParams.get("scope");
      const dedupeParam = url.searchParams.get("dedupe");
      const deepSearchParam = url.searchParams.get("deepSearch") || url.searchParams.get("DeepSearch");
      const normalizedScope = scopeParam ? scopeParam.trim().toLowerCase() : null;
      const normalizedDedupe = dedupeParam ? dedupeParam.trim().toLowerCase() : null;
      const deepSearch = parseDeepSearchParam(deepSearchParam);
      const wantsInstances =
        normalizedScope === "instances" ||
        normalizedScope === "instance" ||
        normalizedScope === "items";
      const wantsRefs =
        !wantsInstances &&
        (normalizedScope === "refs" ||
          normalizedScope === "references" ||
          normalizedDedupe === "true" ||
          normalizedDedupe === "1" ||
          normalizedDedupe === "yes");

      const itemLimit = parseSearchLimit(url.searchParams.get("limit"), "items", DEFAULT_ITEM_LIMIT);
      console.info('[search] Deep search', {
        term: trimmed,
        deepSearch,
        source: deepSearchParam ? 'param' : 'default'
      });

      if (wantsRefs) {
        const { refs, relaxed } = await searchItemReferencesDetailed(trimmed, { deepSearch });
        sendJson(res, 200, {
          items: refs,
          scope: "refs",
          relaxed
        });
        return;
      }

      const likeItem = (t: string): string[] => {
        const p = `%${t}%`;
        // 6 base fields + 2 deep-only (Kurzbeschreibung, Langtext) + 4 identifier fields (SerialNumber, MacAddress, EAN, PartNumbers)
        return new Array<string>(deepSearch ? 12 : 10).fill(p);
      };
      const likeBox = (t: string) => {
        const p = `%${t}%`;
        return [p, p, p] as const;
      };

      // ---------------- ITEMS ----------------
      // token_hits: per-token presence (0/1), not per-field sum
      let itemTokenPresenceTerms = '';
      let itemExactMatchExpr = '';
      let itemSql = '';
      let itemExactParams: string[] = [];
      let itemParams: Array<string | number | boolean | null> = [];
      try {
        itemTokenPresenceTerms = tokens.map(() => `
    CASE WHEN (
      lower(i."ItemUUID")            LIKE ?
      OR lower(i."Artikel_Nummer")   LIKE ?
      OR lower(COALESCE(r."Artikelbeschreibung", '')) LIKE ?
      OR lower(${suchbegriffFallbackExpr}) LIKE ?
      ${deepSearch ? `OR lower(COALESCE(r."Kurzbeschreibung", '')) LIKE ?\n      OR lower(COALESCE(r."Langtext", '')) LIKE ?` : ''}
      OR lower(COALESCE(r."Hersteller", '')) LIKE ?
      OR lower(vis."VisibleBoxID")   LIKE ?
      OR lower(COALESCE(i."SerialNumber", '')) LIKE ?
      OR lower(COALESCE(i."MacAddress", ''))   LIKE ?
      OR lower(COALESCE(r."EAN", ''))          LIKE ?
      OR lower(array_to_string(pn."PartNumbers", ' ')) LIKE ?
    ) THEN 1 ELSE 0 END
  `).join(" + ");

        // exact match if ANY field equals the normalized query
        itemExactMatchExpr = `
    CASE WHEN (
      lower(i."ItemUUID")            = ?
      OR lower(i."Artikel_Nummer")   = ?
      OR lower(COALESCE(r."Artikelbeschreibung", '')) = ?
      OR lower(${suchbegriffFallbackExpr}) = ?
      ${deepSearch ? `OR lower(COALESCE(r."Kurzbeschreibung", '')) = ?\n      OR lower(COALESCE(r."Langtext", '')) = ?` : ''}
      OR lower(COALESCE(r."Hersteller", '')) = ?
      OR lower(vis."VisibleBoxID")   = ?
      OR lower(COALESCE(i."SerialNumber", '')) = ?
      OR lower(COALESCE(i."MacAddress", ''))   = ?
      OR lower(COALESCE(r."EAN", ''))          = ?
      OR ? = ANY(lower(pn."PartNumbers"::text)::text[])
    ) THEN 1 ELSE 0 END
  `;

        itemSql = `
    WITH RECURSIVE ${PART_NUMBERS_CTE}
    SELECT *
    FROM (
      SELECT
        i."ItemUUID",
        i."Artikel_Nummer",
        i."BoxID",
        COALESCE(i."Location", b."Label") AS "Location",
        i."UpdatedAt",
        i."Datum_erfasst",
        i."Auf_Lager",
        r."Grafikname",
        r."Artikelbeschreibung",
        r."Verkaufspreis",
        r."Kurzbeschreibung",
        r."Suchbegriff",
        r."Langtext",
        r."Hersteller",
        r."Länge_mm",
        r."Breite_mm",
        r."Höhe_mm",
        r."Gewicht_kg",
        r."Hauptkategorien_A",
        r."Unterkategorien_A",
        r."Hauptkategorien_B",
        r."Unterkategorien_B",
        r."Veröffentlicht_Status",
        r."Shopartikel",
        r."Artikeltyp",
        r."Einheit",
        r."EntityType",
        i."SerialNumber",
        i."MacAddress",
        r."EAN",
        i."TenantId",
        pn."PartNumbers",
        (${itemTokenPresenceTerms}) AS token_hits,
        ${itemExactMatchExpr} AS exact_match,
        CASE
          WHEN ${itemExactMatchExpr} = 1 THEN 1.0
          ELSE (CAST((${itemTokenPresenceTerms}) AS REAL) / ?) * 0.99
        END AS sql_score
      FROM items i
      LEFT JOIN boxes b ON i."BoxID" = b."BoxID"
      LEFT JOIN item_refs r ON i."Artikel_Nummer" = r."Artikel_Nummer"
      LEFT JOIN part_numbers pn ON pn."ItemUUID" = i."ItemUUID"
      -- Another org's box id must not find its contents (tenancy §2a).
      CROSS JOIN LATERAL (
        SELECT CASE WHEN ? OR COALESCE(i."TenantId", ?) = ? THEN i."BoxID" END AS "VisibleBoxID"
      ) vis
    )
    WHERE token_hits >= ?
    ORDER BY exact_match DESC, sql_score DESC
    LIMIT ?
  `;

        // One per field, same count as likeItem.
        itemExactParams = new Array<string>(deepSearch ? 12 : 10).fill(normalized);

        itemParams = [
          // token_hits params
          ...tokens.flatMap(likeItem),
          // exact_match params (equality fields)
          ...itemExactParams,
          // sql_score CASE exact_match params (repeat the equality)
          ...itemExactParams,
          // sql_score token_hits terms again (used in ELSE)
          ...tokens.flatMap(likeItem),
          // divisor = tokens.length
          tokens.length,
          // visible-box lateral join
          ...ownerScope,
          // WHERE threshold — any hit; the 50 % rule is applied in JS (see applyTokenThreshold)
          RELAXED_MIN_TOKEN_HITS,
          // LIMIT
          itemLimit
        ];
      } catch (error) {
        console.error('[search] Failed to build item search query', { term: trimmed, error });
        throw error;
      }

      let rawItems: any[] = [];
      try {
        rawItems = await query(toPositional(itemSql), itemParams);
      } catch (error) {
        console.error('[search] Failed to execute item search query', { term: trimmed, error });
        throw error;
      }
      if (rawItems.length >= itemLimit) {
        console.info('[search] Item results reached limit; results may be truncated.', {
          term: trimmed,
          limit: itemLimit,
          returned: rawItems.length
        });
      }
      for (const item of rawItems) {
        if (typeof item?.token_hits !== 'number' || item.token_hits <= 0) {
          continue;
        }
        const suchbegriffCheck = resolveSearchSuchbegriff(item?.Suchbegriff, {
          artikelbeschreibung: item?.Artikelbeschreibung,
          artikelNummer: item?.Artikel_Nummer,
          context: `item-exact-match-${item?.ItemUUID ?? 'unknown'}`,
          itemUUID: typeof item?.ItemUUID === 'string' ? item.ItemUUID : null
        });
        const exactMatchFields = [
          item?.ItemUUID,
          item?.Artikel_Nummer,
          item?.Artikelbeschreibung,
          suchbegriffCheck,
          item?.Hersteller,
          item?.BoxID
        ];
        if (deepSearch) {
          exactMatchFields.push(item?.Kurzbeschreibung, item?.Langtext);
        }
        if (!hasExactMatchFieldValue(exactMatchFields)) {
          console.warn('[search] Item token hits without exact-match fields populated', {
            itemId: item?.ItemUUID ?? null,
            artikelNummer: item?.Artikel_Nummer ?? null,
            tokenHits: item?.token_hits ?? null
          });
        }
      }

      // ---------------- BOXES ----------------
      const boxTokenPresenceTerms = tokens.map(() => `
    CASE WHEN (
      lower(b."BoxID")    LIKE ?
      OR lower(b."Label") LIKE ?
      OR lower(COALESCE(b."Notes", '')) LIKE ?
    ) THEN 1 ELSE 0 END
  `).join(" + ");

      const boxExactMatchExpr = `
    CASE WHEN (
      lower(b."BoxID")    = ?
      OR lower(b."Label") = ?
      OR lower(COALESCE(b."Label", '')) = ?
    ) THEN 1 ELSE 0 END
  `;

      const boxSql = `
    SELECT *
    FROM (
      SELECT
        b."BoxID", b."Label", b."LocationId", b."Notes",
        (${boxTokenPresenceTerms}) AS token_hits,
        ${boxExactMatchExpr} AS exact_match,
        CASE
          WHEN ${boxExactMatchExpr} = 1 THEN 1.0
          ELSE (CAST((${boxTokenPresenceTerms}) AS REAL) / ?) * 0.99
        END AS sql_score
      FROM boxes b
      WHERE ? OR COALESCE(b."TenantId", ?) = ?
    )
    WHERE token_hits >= ?
    ORDER BY exact_match DESC, sql_score DESC
    LIMIT 5
  `;

      const boxParams = [
        // token_hits params
        ...tokens.flatMap(likeBox),
        // exact_match params
        normalized, normalized, normalized,
        // sql_score CASE exact_match params (repeat)
        normalized, normalized, normalized,
        // sql_score token_hits terms again
        ...tokens.flatMap(likeBox),
        // divisor = tokens.length
        tokens.length,
        // other orgs' boxes
        ...ownerScope,
        // WHERE threshold — any hit; the 50 % rule is applied in JS (see applyTokenThreshold)
        RELAXED_MIN_TOKEN_HITS,
      ];

      const rawBoxes = await query(toPositional(boxSql), boxParams);

      // ----- same JS scoring + response -----
      const itemThreshold = applyTokenThreshold(
        rawItems.map((item: any) => ({ item, tokenHits: typeof item.token_hits === 'number' ? item.token_hits : 0 })),
        minTokenHits
      );
      const boxThreshold = applyTokenThreshold(
        rawBoxes.map((box: any) => ({ box, tokenHits: typeof box.token_hits === 'number' ? box.token_hits : 0 })),
        minTokenHits
      );
      const relaxed = itemThreshold.relaxed || boxThreshold.relaxed;
      const scoredItems = itemThreshold.rows
        .map(({ item }: { item: any }, index: number) => {
          const sanitizedItem = {
            ...item,
            Einheit: normalizeSearchEinheit(item.Einheit, `item-${index}`)
          };
          const parsedAufLager = parseAufLagerValue(item.Auf_Lager, `item-${index}`);
          if (sanitizedItem.Einheit !== ItemEinheit.Menge && parsedAufLager > 1) {
            console.warn('[search] Instance item has Auf_Lager > 1', {
              itemId: sanitizedItem.ItemUUID ?? null,
              artikelNumber: sanitizedItem.Artikel_Nummer ?? null,
              aufLager: parsedAufLager
            });
          }
          const scoreBreakdown = scoreItem(normalized, tokens, sanitizedItem, deepSearch);
          return { item: sanitizedItem, score: scoreBreakdown.bestScore, scoreBreakdown };
        })
        .sort((a: { score: number }, b: { score: number }) => b.score - a.score);

      const scoredBoxes = boxThreshold.rows
        .map(({ box }: { box: any }) => ({ box, score: scoreBox(normalized, tokens, box) }))
        .sort((a: { score: number }, b: { score: number }) => b.score - a.score);

      const topItemScore = scoredItems.length ? scoredItems[0].score : 0;
      console.log(
        "[search]",
        term,
        "→",
        scoredItems.length,
        "items",
        scoredBoxes.length,
        "boxes",
        "top score",
        topItemScore.toFixed(3),
        relaxed ? "(relaxed: below 50% token threshold)" : ""
      );

      scoredItems.slice(0, 3).forEach((entry, index) => {
        try {
          console.info('[search] Top item field score', {
            index,
            itemId: entry.item.ItemUUID ?? null,
            artikelNummer: entry.item.Artikel_Nummer ?? null,
            bestField: entry.scoreBreakdown.bestField,
            bestScore: entry.scoreBreakdown.bestScore
          });
        } catch (error) {
          console.error('[search] Failed to log item field scores', {
            index,
            itemId: entry.item?.ItemUUID ?? null,
            error
          });
        }
      });

      sendJson(res, 200, {
        items: redactItemRows(scoredItems.map((entry: { item: any }) => entry.item)),
        boxes: scoredBoxes.map((entry: { box: any }) => entry.box),
        relaxed,
      });
    } catch (err) {
      console.error("Search failed", err);
      sendJson(res, 500, { error: (err as Error).message });
    }
  },
  view: () => '<div class="card"><p class="muted">Search API</p></div>'
});

export default action;
