// items."Location" caches the item's box shelf (boxes."LocationId"). Before storage #1106, bulk moves
// stored NULL and box moves never updated items, so rows drifted. Re-sync every item in a placed box.
// Only that safe direction: items in unplaced boxes, on shelves directly (BoxID S-…) or in devices
// (BoxID NULL, Location = device name, see todo) are left alone. UpdatedAt is not bumped, so this
// doesn't flood the incremental ERP export; the corrected Standort goes out on the next full export.
import type { Migration } from './types';

const migration: Migration = {
  id: '0002_backfill_item_location',
  up: `
UPDATE items i
   SET "Location" = b."LocationId"
  FROM boxes b
 WHERE i."BoxID" = b."BoxID"
   AND NULLIF(b."LocationId", '') IS NOT NULL
   AND i."Location" IS DISTINCT FROM b."LocationId";
`
};
export default migration;
