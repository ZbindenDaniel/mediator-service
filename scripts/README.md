# scripts/

## Purpose
One-off maintenance, migration, and debugging scripts — not part of the production server.

## Contents
- `migrate-sqlite-to-postgres.ts` / `.js` — data migration from the legacy SQLite database to Postgres. The `.js` copy is what the Docker image ships and `npm run migrate` runs (no ts-node in the runtime image); keep both in sync.
- `fix-integer-columns.ts` — DB column type repair (run after Postgres migration)
- `normalize-category-values.ts` — one-time in-place repair of float-formatted category strings (e.g. `"201.0"` → `"201"`) in the `item_refs` category TEXT columns
- `generate-taxonomy-seed.ts` — one-off that produced `config/taxonomy.seed.json` from the hardcoded `models/item-categories.ts`. Running it again **overwrites** the seed with that snapshot, so only do so if the hardcoded list is still the source you want.
- `media-migration.py` — migrates media files to the new directory layout
- `dump-agentic-search-events.ts` — debug: dumps agentic search event fixtures from DB for analysis
- `build-ui-preview.js` — builds an **offline UI preview** of the agentic review surfaces (data-quality badge, findings panel with "Beheben", review wizard) into `dist/ui-preview/index.html` from inline fixtures. Run `npm run preview:ui`, then open the printed file in a browser — no backend, DB, model or real item needed. Source: `frontend/dev/ui-preview.tsx`.
- `try-wording.ts` — dev harness for the agentic **wording stage**: runs it against your Ollama on a built-in messy fixture (or `npm run try:wording -- path/to/item.json`) and prints the rewrite + timing, so you can tune `prompts/wording.md` / `contracts/standards.json` without restarting full runs. Needs `MODEL_*` env pointing at Ollama.
- `smoke-server.ts` — production smoke test: starts server, checks key endpoints, exits
- `build.js` / `prebuild.js` — frontend asset build helpers (run via `npm run build`)
- `run-tests.js` — test runner wrapper
- `license-inventory.js` — audits third-party license usage

## Relations
- `migrate-sqlite-to-postgres.ts` depends on: `../backend/db-client.ts`, SQLite file
- Most scripts are standalone — run with `npx ts-node scripts/<name>.ts` (`npx ts-node --transpile-only scripts/<name>.ts` for the DB scripts)

## Scope
Operational tooling only. Not imported by backend or frontend code.

## Rules
- Scripts are one-shot or diagnostic — they should be safe to run multiple times (idempotent) or document clearly if they are not
- Completed migration scripts stay in the repo for reference (document when they were last needed)
