# docs/plans/

Designs for features that aren't built yet. When a plan ships, move what is still true into the domain
runbook in [`../detailed/`](../detailed/README.md) and delete the plan — git keeps the history.
Day-to-day tasks are in [`todo.md`](../../todo.md).

| Plan | Status |
|---|---|
| [instance-flow.md](instance-flow.md) | Design — reconcile intake evidence on compute devices against their reference, operator-gated (todo 53) |
| [transport-boxes.md](transport-boxes.md) | Draft, not started — `T-` transports between locations (todo 18) |
| [statistics.md](statistics.md) | Phases 0–2 shipped (API + `/stats` page), next: more metrics — tenant-scoped stats JSON API (internal + public, shop consumes it) + internal `/stats` page (todo 27b) |
| [ai-data-quality.md](ai-data-quality.md) | North-star for the agentic pipeline; working plan is [agentic-levers.md](agentic-levers.md), the end-to-end story [agentic-information-model.md](agentic-information-model.md) |
| [parts-catalogue.md](parts-catalogue.md) | Phases 1–4 built, Phase 6 (device-first creation, work-step Einzelteile) planned; how-to in [detailed/spare-parts-catalog.md](../detailed/spare-parts-catalog.md) |
| [tenancy.md](tenancy.md) | Phased, partly built; runbook [detailed/tenancy.md](../detailed/tenancy.md) |
| [new-use-case.md](new-use-case.md) | Discovery: everything coupled to the revamp-it use case (parent of tenancy, feature flags, taxonomy) |
| [spec-contracts/](spec-contracts/README.md) | Draft main-category spec contracts (JSON), not live |
| [inventory.md](inventory.md) | Partly started — `LastInventoryDate`, Einscannen checklist, "Inventur fällig" list and scan prompt shipped (storage #1103–1105); `MissingAt` / missing-items view open (todo 19b) |

Shipped or folded elsewhere (see git history): taxonomy externalization (→ [detailed/taxonomy-and-contracts.md §9](../detailed/taxonomy-and-contracts.md)), rework feature (→ ai-data-quality.md), instance pricing + Mietware shop tag
(→ [detailed/items.md](../detailed/items.md), [detailed/shopware.md](../detailed/shopware.md)), AI-runs optimization (remaining phase → todo 0z4),
Shopware integration (→ [detailed/shopware.md](../detailed/shopware.md), todo 54), multi-instance
(→ [ARCHITECTURE.md](../ARCHITECTURE.md)), stub boxes, placement actions, UI architecture, v2.3.
