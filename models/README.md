# models/

## Purpose
Shared TypeScript type definitions — the single source of truth for data shapes used by both backend and frontend.

## Contents
- `item.ts` — Item, ItemRef, ItemInstance, field definitions
- `header-logo.ts` — shape of the installation's header logo in `/api/app-config` (file `BRANDING_DIR/header-logo.svg`, read by `backend/lib/branding.ts`)
- `features.ts` — the list of deployment feature keys (shared by backend gate and frontend hiding)
- `item-detail.ts` — ItemDetail view shape (joined query result)
- `item-relation.ts` — accessory / spare-part relationships between items
- `item-categories.ts` / `item-category-lookups.ts` — category taxonomy
- `box.ts` / `box-detail.ts` / `box-colors.ts` — Box, Shelf, Location types
- `agentic-run.ts` — AgenticRun record, input/output types
- `agentic-statuses.ts` — run status constants and terminal-status set
- `removal-reason.ts` — fixed list of Entnahme reasons (keys stored in event Meta, German labels) + note normalizer
- `agentic-orchestrator.ts` — orchestration input/output contracts
- `agentic-request-log.ts` / `agentic-run-review-history.ts` — audit log types
- `quality.ts` / `quality-contract.ts` / `spec-contract.ts` — quality assessment and spec contract shapes
- `quality-score.ts` — percentage quality range (weights, uncertainty, roll-up of part ranges); shared by backend store and frontend preview
- `pricing.ts` — instance price (base price × quality-grade factor, or the instance override); config from `pricing` in `contracts/quality/general.json`
- `artikel-nummer.ts` — canonical Artikelnummer form (`normalizeArtikelNummer`: numeric numbers zero-padded to 6 digits); applied on every ref/instance write and lookup in `backend/db.ts` and by the CSV importer
- `measurements.ts` — measurement completeness rule (`getMissingMeasurements`: Länge/Breite/Höhe/Gewicht empty or 0); drives the item list "Maße" filter
- `shop-tags.ts` — rules deriving the Shopware tags the mediator manages (`Mietware` → `rental`)
- `assembly-contract.ts` — assembly (Zerlegen) contract shape + canonical slot presence values
- `co2.ts` — CO₂ impact scoring types
- `stats.ts` — stats API contract: metric keys + audience (`public`/`internal`), response shapes, `STATS_API_VERSION` (external consumers code against it); `STATS_REMOVAL_REASONS` = removal reasons minus `wrong-entry` plus `unspecified`
- `event-log.ts` / `event-labels.ts` / `event-resources.json` — event log display metadata; every logged event key must be registered (unknown keys default to level `error`; guarded by `test/event-resources-coverage.test.ts`). Levels: `debug` (per-item bulk noise, hidden from global feeds) < `info` < `important` < `error`
- `intake.ts` — intake station state and step types
- `external-doc.ts` / `item-attachment.ts` — file attachment types
- `label-job.ts` / `print-label.ts` — print job types
- `entity.ts` — generic entity reference (item | box | stub)
- `shelf-locations.ts` / `default-shelf-locations.ts` — location lookup types
- `create-box.ts` — box creation input type
- `index.ts` — re-exports everything

## Relations
- Depended on by: all of `backend/`, all of `frontend/`
- No runtime dependencies — types only

## Scope
Type definitions and constants only. No business logic, no DB queries, no HTTP calls.

## Rules
- All new types go here (not inline in backend or frontend files)
- Constants that must match between backend and frontend (status codes, enum values) belong here
- No imports from `backend/` or `frontend/`

## Decisions
- **Event levels are resolved from `event-resources.json` at query time for the activities feed**, not from the stored `events.Level` column: reclassifying an event (e.g. demoting to `debug`) then applies to historic rows without a migration
- **`quality-score.ts` is logic in `models/`** (exception to "types only"): the server stores the range and the quality form previews it live; one pure function on both sides guarantees the preview equals what gets saved
- **`measurements.ts` is logic in `models/`** (same exception as `quality-score.ts`/`inventory.ts`): one definition of "needs measuring" for the list filter now and a shop gate or stats tile later
- **Box kind is the ID prefix, with the check in `box.ts`** (`B-` box, `S-` shelf, `U-` unkatalogisiert; storage #1122): a U- box needs no extra column because the label and QR code already show what it is, and backend guards and frontend tabs both call the same `isUnkatalogisiertBoxId()`. A flag column would only pay off if U- boxes turned into normal boxes in place; resolving them is deletion instead
- **Single shared models package**: avoids type drift between backend API responses and frontend consumption; a type change in one place breaks both sides at compile time
