import { SLOT_MISSING, SLOT_NOT_APPLICABLE } from '../../models/assembly-contract';
import { PART_NUMBER_QUESTION, PART_NUMBER_SPEC } from '../../models/quality-contract';
import { query } from '../db-client';

// Part numbers by the item a search should lead to: the device for parts inside it, the part itself
// once it was removed.
// Parts of a sub-assembly count for the device too (webcam → display → laptop); parts recorded as
// missing or sold count for nothing.

// Number read by regex, not ::jsonb: one malformed legacy row would otherwise fail every search.
const numberIn = (column: string, key: string): string =>
  `NULLIF(TRIM(substring(${column} from '"${key}"\\s*:\\s*"([^"]+)"')), '')`;

/** CTEs for a `WITH RECURSIVE`; read from `part_numbers` ("ItemUUID", "PartNumbers" text[]). */
export const PART_NUMBERS_CTE = `
  in_device AS (
    SELECT ir."ChildItemUUID" AS part, ir."ParentItemUUID" AS holder,
           -- Slot questions are named part_<slot>; if a contract breaks that, a missing part just stays findable.
           COALESCE(hq."responses" ~ ('"part_' || ir."SlotKey" || '"\\s*:\\s*"(${SLOT_MISSING}|${SLOT_NOT_APPLICABLE}|false)"'), false) AS gone
      FROM item_relations ir
      JOIN items p ON p."ItemUUID" = ir."ChildItemUUID"
      JOIN items h ON h."ItemUUID" = ir."ParentItemUUID"
      LEFT JOIN quality_assessments hq ON hq.id = h."QualityId"
     WHERE ir."RelationType" = 'Zerlegt_aus' AND NULLIF(p."BoxID", '') IS NULL AND COALESCE(p."Auf_Lager", 0) > 0
  ),
  numbered AS (
    -- The assessment's answer also lands in the unit's specs, but those can be edited by hand, and a
    -- part catalogued with an article has the number there. All three count.
    SELECT p."ItemUUID" AS part, n.number
      FROM items p
      LEFT JOIN quality_assessments qa ON qa.id = p."QualityId"
      LEFT JOIN item_refs r ON r."Artikel_Nummer" = NULLIF(p."Artikel_Nummer", '')
      CROSS JOIN LATERAL (VALUES
        (${numberIn('qa."responses"', PART_NUMBER_QUESTION)}),
        (${numberIn('p."InstanceSpecs"', PART_NUMBER_SPEC)}),
        (${numberIn('r."Langtext"', PART_NUMBER_SPEC)})
      ) AS n(number)
     WHERE COALESCE(p."Auf_Lager", 0) > 0 AND n.number IS NOT NULL
  ),
  held AS (
    SELECT COALESCE(d.holder, n.part) AS holder, n.number, 1 AS depth
      FROM numbered n LEFT JOIN in_device d ON d.part = n.part
     WHERE NOT COALESCE(d.gone, false)
    UNION ALL
    SELECT d.holder, h.number, h.depth + 1
      FROM held h JOIN in_device d ON d.part = h.holder
     WHERE h.depth < 5 AND NOT d.gone
  ),
  part_numbers AS (
    SELECT holder AS "ItemUUID", array_agg(DISTINCT number ORDER BY number) AS "PartNumbers"
      FROM held
     WHERE holder NOT IN (SELECT part FROM in_device) -- a sub-assembly in a device is found as the device
     GROUP BY holder
  )`;

export async function loadPartNumbers(): Promise<Map<string, string[]>> {
  const rows = await query<{ ItemUUID: string; PartNumbers: string[] }>(
    `WITH RECURSIVE ${PART_NUMBERS_CTE} SELECT "ItemUUID", "PartNumbers" FROM part_numbers`
  );
  return new Map(rows.map((row) => [row.ItemUUID, row.PartNumbers]));
}
