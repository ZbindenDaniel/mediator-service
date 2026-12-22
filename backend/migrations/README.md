# backend/migrations/

## Purpose
Ordered, forward-only schema and data migrations for Postgres, applied once each and recorded in the
`schema_migrations` table. Replaces the old "re-run the whole idempotent schema on every boot" `initDb()`.

## Contents
- `types.ts`: the `Migration` shape (`id` + `up`: SQL string or `(client) => Promise<void>`)
- `index.ts`: the ordered registry; **every migration must be listed here**
- `runner.ts`: `runMigrations()` (startup + CLI) and `getMigrationStatus()`
- `0001_baseline.ts`: the schema exactly as the pre-runner `initDb()` built it (idempotent)
- `0002_backfill_item_location.ts`: re-syncs `items."Location"` with the box's shelf (storage #1106)
- `0003_agentic_run_price_suggestion.ts`: price suggestion columns on `agentic_runs` (agentic #1111)
- `__tests__/runner.test.ts`: runner behaviour (fake client) + registry/checksum guards

## Relations
- Called by `db.ts` `initDb()` on server startup and by `backend/cli/migrate.ts`
- Uses `db-client.ts` `getPoolInstance()` (one dedicated connection for lock + transactions)

## How to add a migration
1. Create `NNNN_snake_name.ts` (next number) exporting `{ id: 'NNNN_snake_name', up }`. The id must
   equal the file name.
2. Append it to `index.ts`.
3. Run it against a local DB: `npm run db:migrate`, then `npm run db:status`.
4. Once it ships, add its checksum to `SHIPPED_CHECKSUMS` in `__tests__/runner.test.ts`
   (SQL migrations only; print it with `checksumOf`).

Running: the server applies pending migrations on boot. By hand: `npm run db:migrate` / `npm run db:status`
(dev), `node dist/backend/cli/migrate.js up|status` (inside the production container, no ts-node).

## Rules
- **Never edit a migration that has shipped.** Its checksum is stored; a mismatch stops startup.
  Fix mistakes with a new migration.
- Forward-only: no down migrations. Keep schema changes additive where possible, so an image rollback
  still runs against the newer schema.
- Each migration runs in its own transaction. Don't use statements that can't run in one
  (`CREATE INDEX CONCURRENTLY`, `VACUUM`); if one is ever needed, extend the runner deliberately.
- Data migrations don't bump `UpdatedAt` unless the change must reach the incremental ERP export.

## Decisions
- **Homegrown runner, not node-pg-migrate** (docs-infra #1107): we need "run these once, in order,
  under a lock", Postgres only. ~150 lines and no new dependency; the history table is the part that matters.
- **TS modules in an explicit registry, not `.sql` files from disk**: production runs tsc output from
  `dist/`, which wouldn't carry `.sql` files, and a directory scan there sees `.js`/`.map`/`.d.ts` too.
- **Baseline = frozen old `initDb()`**: it was already idempotent, so existing databases apply it as a
  no-op and get it recorded. No manual "mark as applied" step on deploy.
- **Edited applied migration → fail hard; unknown applied migration → warn**: drift means the DB's
  history no longer matches the code, but a newer DB with an older image is a normal rollback.
- **Advisory lock** (`pg_advisory_lock`) around the whole run: two containers booting at once don't
  both apply a migration.
