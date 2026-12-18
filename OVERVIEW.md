# Project Overview

Runbooks: [docs/detailed/](docs/detailed/README.md) · Changelogs: [docs/changelogs/](docs/changelogs/README.md)

## Current focus
- Agentic quality: AI-runs optimization phase 2 and the operator-gated instance flow — see [docs/plans/](docs/plans/README.md).
- Shopware follow-ups: live-verify the shop-order sync (#1102), backfill of pre-existing products.

## System map

| Area | README | Primary changelog |
|---|---|---|
| Backend server | [backend/](backend/README.md) | — |
| Agentic pipeline | [backend/agentic/](backend/agentic/README.md) | [agentic](docs/changelogs/agentic.md) |
| API action handlers | [backend/actions/](backend/actions/README.md) | — |
| Frontend SPA | [frontend/](frontend/README.md) | [ui](docs/changelogs/ui.md) |
| Shared models | [models/](models/README.md) | — |
| Runtime contracts | [contracts/](contracts/README.md) | [item-lifecycle](docs/changelogs/item-lifecycle.md) |
| Print server | [cups/](cups/README.md) | [printing](docs/changelogs/printing.md) |
| Reference docs | [docs/detailed/](docs/detailed/README.md) | — |

## Topic changelogs

| Topic | File | Covers |
|---|---|---|
| Item lifecycle | [item-lifecycle.md](docs/changelogs/item-lifecycle.md) | Item CRUD, quality, specs, accessories, spare parts, CO₂ |
| Agentic pipeline | [agentic.md](docs/changelogs/agentic.md) | AI enrichment, extraction, review flow, dispatch queue |
| ERP sync | [erp-sync.md](docs/changelogs/erp-sync.md) | ERP import/export, CSV, Langtext, nightly sync, Shopware |
| Printing | [printing.md](docs/changelogs/printing.md) | Labels, CUPS, printer queues, drivers |
| Media & files | [media.md](docs/changelogs/media.md) | Photos, attachments, external docs, WebDAV |
| Storage & boxes | [storage.md](docs/changelogs/storage.md) | Boxes, locations, relocation, stubs, placement |
| Device intake | [intake.md](docs/changelogs/intake.md) | Intake station, netboot, cataloguing flow |
| Scanning & QR | [scanning.md](docs/changelogs/scanning.md) | QR generation, scanner workflows, audit |
| UI/UX | [ui.md](docs/changelogs/ui.md) | Frontend layout, navigation, help pages |
| Testing | [testing.md](docs/changelogs/testing.md) | Test coverage, test rewrites, test infrastructure |
| Docs & infra | [docs-infra.md](docs/changelogs/docs-infra.md) | Documentation, config, Docker, DB migrations |

## Recent changes (last 10)

1106. ✅ Repo cleanup: dropped committed `data/archive` (88 MB zip, backup CSVs), duplicate scripts, root `config.js`; `PLANNING_*` docs moved to `docs/plans/` → [docs-infra]
1105. ✅ Scanning a due box prompts "Inventur fällig — Jetzt prüfen / Später" (Später = quiet for that box until tomorrow) → [storage]
1104. ✅ Box list "Inventur fällig" filter + oldest-check sort, rule from `INVENTORY_CYCLE_DAYS` (default 180) → [storage]
1103. ✅ Einscannen: typed Artikelnummer fallback in the scanner + closing checklist (vorhanden/offen/fehlt) that stamps `LastInventoryDate` → [storage]
1102. ✅ Shop orders sync back: placed → unit reserved (`ShopOrderNumber`, shop stock 0), shipped/completed → Entnehmen *Verkauft*, cancelled → released; "bestellt" list filter → [erp-sync]
1101. ✅ Stats split removals by Entnahme reason (`flow.removalReasons` + per-bucket `removedByReason`), new "Ausgänge nach Grund" chart → [ui]
1100. ✅ `/stats` page: KPI tiles + Chart.js charts (stock, quality, flow, CO₂/weight, AI status), validated palette; dashboard pie → segmented bar → [ui]
1099. ✅ Stats JSON API: `/api/stats` (own org) + `/api/public/stats?tenant=` (no login, opt-in per org); dashboard aggregates now tenant-scoped → [ui]
1098. ✅ Statistics plan decisions: public stats opt-in (default off), `?tenant=<id>`, rollup table before any events pruning → [ui]
1097. ✅ Statistics plan revised: JSON-only stats API (public by default, people stay internal) + internal `/stats` page; no embeds → [ui]
