# Project Overview

Runbooks: [docs/detailed/](docs/detailed/README.md) · Changelogs: [docs/changelogs/](docs/changelogs/README.md)

## Current focus
- Agentic quality: AI-runs optimization phase 2 and the operator-gated instance flow — see [docs/plans/](docs/plans/README.md).
- Shopware follow-ups: live-verify the shop-order sync (#1096), backfill of pre-existing products.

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

1096. ✅ Shop orders sync back: placed → unit reserved (`ShopOrderNumber`, shop stock 0), shipped/completed → Entnehmen *Verkauft*, cancelled → released; "bestellt" list filter → [erp-sync]
1095. ✅ Bulk "Bestand entfernen" asks the optional Entnahme reason; fixed missing await on bulk-unit removal → [item-lifecycle]
1094. ✅ Bulk KI dialog: "Starten" (never run) vs "Wiederholen" (settled, shows approved count) vs "Stoppen" → [agentic]
1093. ✅ Entnehmen asks an optional reason (fixed list) + note, stored in the event; "Falsch erfasst" deletes the instance → [item-lifecycle]
1092. ✅ Item list Markierung filter tri-state (alle/markiert/nicht markiert), find-by-scan button labelled "Suchen", QR icon buttons centred → [ui]
1091. ✅ Bulk "KI starten" restarts settled runs via the restart endpoint (was a silent no-op), skips active, one call per ref → [agentic]
1090. ✅ Made the user-settings certificate download a compact text link matching the admin page → [printing]
1089. ✅ Added the configured print-proxy CA download to user settings beside the colour-scheme selector → [printing]
1088. ✅ Browser printing verified end-to-end on the Raspi; nginx reference now routes every queue via `^/printers/[A-Za-z0-9_.-]+$` → [printing]
1087. ✅ Print proxy CA downloadable: paste `ca.crt` in Drucker-Einstellungen → `GET /api/print/proxy-ca.crt`, link on "Druckserver nicht erreichbar" → [printing]
