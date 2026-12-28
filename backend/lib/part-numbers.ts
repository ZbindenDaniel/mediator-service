import { SLOT_MISSING } from '../../models/assembly-contract';
import { query } from '../db-client';

// Part numbers ("Teilenummer (FRU)", question `part_fru` in the catalogue's quality contracts) by the
// item a search should lead to: the device for parts inside it, the part itself once it was removed.
// Parts of a sub-assembly count for the device too (webcam → display → laptop); parts recorded as
// missing or sold count for nothing.

// Number read by regex, not ::jsonb: one malformed legacy row would otherwise fail every search.
const PART_NUMBER_SQL = `NULLIF(TRIM(substring(qa."responses" from '"part_fru"\\s*:\\s*"([^"]+)"')), '')`;

/** CTEs for a `WITH RECURSIVE`; read from `part_numbers` ("ItemUUID", "PartNumbers" text[]). */
export const PART_NUMBERS_CTE = `
  in_device AS (
    SELECT ir."ChildItemUUID" AS part, ir."ParentItemUUID" AS holder,
           -- Slot questions are named part_<slot>; if a contract breaks that, a missing part just stays findable.
           COALESCE(hq."responses" ~ ('"part_' || ir."SlotKey" || '"\\s*:\\s*"(${SLOT_MISSING}|false)"'), false) AS missing
      FROM item_relations ir
      JOIN items p ON p."ItemUUID" = ir."ChildItemUUID"
      JOIN items h ON h."ItemUUID" = ir."ParentItemUUID"
      LEFT JOIN quality_assessments hq ON hq.id = h."QualityId"
     WHERE ir."RelationType" = 'Zerlegt_aus' AND NULLIF(p."BoxID", '') IS NULL AND COALESCE(p."Auf_Lager", 0) > 0
  ),
  numbered AS (
    SELECT p."ItemUUID" AS part, ${PART_NUMBER_SQL} AS number
      FROM items p
      JOIN quality_assessments qa ON qa.id = p."QualityId"
     WHERE COALESCE(p."Auf_Lager", 0) > 0 AND qa."responses" LIKE '%"part_fru"%'
  ),
  held AS (
    SELECT COALESCE(d.holder, n.part) AS holder, n.number, 1 AS depth
      FROM numbered n LEFT JOIN in_device d ON d.part = n.part
     WHERE n.number IS NOT NULL AND NOT COALESCE(d.missing, false)
    UNION ALL
    SELECT d.holder, h.number, h.depth + 1
      FROM held h JOIN in_device d ON d.part = h.holder
     WHERE h.depth < 5 AND NOT d.missing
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
