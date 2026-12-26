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

1126. ✅ Unkatalogisiert: photo from a live webcam (laptop + USB webcam, phones), camera picker remembered per browser → [storage]
1125. ✅ Stubs are now unkatalogisiert boxes (U- prefix): text + photo + label in one step, shelve via scan-in, search by contents, resolve = delete; move-box no longer wipes box notes → [storage]
1124. ✅ Unkatalogisiert (ex-Fundsachen) nav icon: truck instead of gift (header + help pages) → [ui]
1122. ✅ Stubs are now unkatalogisiert boxes (U- prefix): text + photo + label in one step, shelve via scan-in, search by contents, resolve = delete; move-box no longer wipes box notes → [storage]
1124. ✅ Fundsachen nav icon: truck instead of gift (header + help pages) → [ui]
1123. ✅ Customer "Kaufanfrage per E-Mail" button gets the panel's gutter (sat flush against the right edge) → [ui]
1122. ✅ Guest access without an account: drag-the-part mini-game + proof of work on the landing page logs customers in as shared viewer `gast` (opt-in `GUEST_ACCESS_SECRET`) → [ui]
1121. ✅ Customer view: "Kaufanfrage per E-Mail" on the item, header search, quality/images/price filters; "Vorschlag offen" only with AI → [ui]
1121. ✅ `npm run docker:publish` builds the image and pushes it to the Gitea registry, tagged with the package version → [docs-infra]
1120. ✅ Ladder pricing: a person's past approval counts even after self-heal re-ran the item to auto_approved (ladders were empty) → [agentic]
1119. ✅ Installation files out of the image: catalogue, feature manifest, landing page, logos now live per installation in erfassung-configs (`BRANDING_DIR`) → [docs-infra]
1118. ✅ Stats API integration guide for external apps: fetching, caching, errors, CO₂ wording, recipes → [ui]
1117. ✅ Artikelnummern canonical as 6-digit padded ("14002" → "014002") on every write/lookup; `artikelnummer:reconcile` merges existing duplicates → [item-lifecycle]
1116. ✅ Ladder pricing: AI places the item among confirmed-price items of its subcategory, suggestion lives on the run and is confirmed in review / KI tab / bulk "Preis"; parts price fallback removed → [agentic]
1115. ✅ Item list shows the unit's price by condition, same as the detail page (was the as-new price); "ab" when units differ → [item-lifecycle]
