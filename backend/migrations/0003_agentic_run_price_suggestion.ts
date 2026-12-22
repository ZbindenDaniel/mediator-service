// Ladder pricing (agentic #1111): the AI's price suggestion lives on the run, separate from the confirmed
// price in item_refs."Verkaufspreis". Additive columns only, so an image rollback still runs.
import type { Migration } from './types';

const migration: Migration = {
  id: '0003_agentic_run_price_suggestion',
  up: `
ALTER TABLE agentic_runs ADD COLUMN IF NOT EXISTS "PriceSuggestion" REAL;
ALTER TABLE agentic_runs ADD COLUMN IF NOT EXISTS "PriceState" TEXT;
ALTER TABLE agentic_runs ADD COLUMN IF NOT EXISTS "PriceTraceJson" TEXT;
`
};
export default migration;
