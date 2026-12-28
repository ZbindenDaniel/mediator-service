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

1133. ✅ Einzelteile: da/fehlt/n. v./fest stay on recorded parts ("fehlt" keeps the record), Zustand shown instead of grade, n. v. can be hidden, Zustand required → [item-lifecycle]
1132. ✅ Searching a part number finds the device the part is in (list and header search) and names the part → [item-lifecycle]
1131. ✅ Customers get their own item page (photos, price, provider, single parts to ask for) instead of the staff tabs, from its own trimmed endpoint → [ui]
1130. ✅ Being only in an org's admin group makes you a member of that org (was: silently the default org, items stamped with the wrong owner) → [docs-infra]
1129. ✅ Zubehör no longer lists the device's own parts as bare IDs; the parts tree hides other orgs' box IDs → [item-lifecycle]
1128. ✅ Assessment notes ("Anmerkungen") are shown again and no longer erased by the next save → [item-lifecycle]
1127. ✅ `npm run docker:publish` builds the image and pushes it to the Gitea registry, tagged with the package version → [docs-infra]
1126. ✅ Unkatalogisiert: photo from a live webcam (laptop + USB webcam, phones), camera picker remembered per browser → [storage]
1125. ✅ Stubs are now unkatalogisiert boxes (U- prefix): text + photo + label in one step, shelve via scan-in, search by contents, resolve = delete; move-box no longer wipes box notes → [storage]
1124. ✅ Unkatalogisiert (ex-Fundsachen) nav icon: truck instead of gift (header + help pages) → [ui]
