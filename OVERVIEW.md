# Project Overview

Runbooks: [docs/detailed/](docs/detailed/README.md) · Changelogs: [docs/changelogs/](docs/changelogs/README.md)

## Current focus
- Agentic quality: AI-runs optimization phase 2 and the operator-gated instance flow — see [docs/plans/](docs/plans/README.md).
- Shopware follow-ups: reverse stock sync from orders, backfill of pre-existing products.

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

1095. ✅ Landing page per installation: `LANDING_PAGE` picks `frontend/public/landing/<name>.html` (`revamp` default, `catalogue` for et.zuerich.repair) → [docs-infra]
1094. ✅ "Abmelden" ends on the landing page: own `mediator-logout` invalidation flow (logout + redirect to the app) in the dev blueprint → [docs-infra]
1092. ✅ Public landing page for visitors not logged in (`/landing`, swapped in on a failed login by nginx `error_page` / Traefik `errors`), placeholder content → [docs-infra]
1093. ✅ Branded Authentik login as the landing page (`branding.yaml` blueprint: logo, title, background, own login flow), shipped to prod by deploy → [docs-infra]
1092. ✅ Admin page shows a banner when the LLM provider rejects the API key (401/expired); LastError names the real cause → [agentic]
1091. ✅ KI-Cockpit "Offene Befunde" table stacks into card rows on phones so the Überarbeiten button isn't cropped → [ui]
1090. ✅ Made the user-settings certificate download a compact text link matching the admin page → [printing]
1089. ✅ Added the configured print-proxy CA download to user settings beside the colour-scheme selector → [printing]
1088. ✅ Browser printing verified end-to-end on the Raspi; nginx reference now routes every queue via `^/printers/[A-Za-z0-9_.-]+$` → [printing]
1087. ✅ Print proxy CA downloadable: paste `ca.crt` in Drucker-Einstellungen → `GET /api/print/proxy-ca.crt`, link on "Druckserver nicht erreichbar" → [printing]
