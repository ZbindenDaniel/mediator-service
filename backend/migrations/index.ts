// Ordered registry of all migrations. An explicit list (not a directory scan) because production runs
// tsc output from dist/ where .ts/.js/.map files coexist; append new migrations at the end.
import type { Migration } from './types';
import baseline from './0001_baseline';
import backfillItemLocation from './0002_backfill_item_location';
import agenticRunPriceSuggestion from './0003_agentic_run_price_suggestion';
import dropBoxStubs from './0004_drop_box_stubs';

export const migrations: Migration[] = [
  baseline,
  backfillItemLocation,
  agenticRunPriceSuggestion,
  dropBoxStubs,
];
