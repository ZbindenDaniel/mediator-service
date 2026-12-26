// Stubs are now unkatalogisiert boxes (U- prefix in `boxes`, storage #1125). The old table was never used
// in production, so it is dropped instead of migrated. Not additive on purpose: an image rollback only
// loses the old Fundsachen page/tab (its API then returns 500); nothing else reads this table.
import type { Migration } from './types';

const migration: Migration = {
  id: '0004_drop_box_stubs',
  up: `
DROP TABLE IF EXISTS box_stubs;
`
};
export default migration;
