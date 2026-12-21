# docs/plans/

Designs for features that aren't built yet. When a plan ships, move what is still true into the domain
runbook in [`../detailed/`](../detailed/README.md) and delete the plan — git keeps the history.
Day-to-day tasks are in [`todo.md`](../../todo.md).

| Plan | Status |
|---|---|
| [agentic-pricing.md](agentic-pricing.md) | Design for discussion — price contracts per subcategory + pricing-only re-run with dry-run, peer check and proposals (todo 0z5) |
| [instance-flow.md](instance-flow.md) | Design — reconcile intake evidence on compute devices against their reference, operator-gated (todo 53) |
| [transport-boxes.md](transport-boxes.md) | Draft, not started — `T-` transports between locations (todo 18) |
| [statistics.md](statistics.md) | Phases 0–2 shipped (API + `/stats` page), next: more metrics — tenant-scoped stats JSON API (internal + public, shop consumes it) + internal `/stats` page (todo 27b) |
| [inventory.md](inventory.md) | Partly started — `LastInventoryDate`, Einscannen checklist, "Inventur fällig" list and scan prompt shipped (storage #1103–1105); `MissingAt` / missing-items view open (todo 19b) |

Shipped or folded elsewhere (see git history): instance pricing + Mietware shop tag
(→ [detailed/items.md](../detailed/items.md), [detailed/shopware.md](../detailed/shopware.md)), AI-runs optimization (remaining phase → todo 0z4),
Shopware integration (→ [detailed/shopware.md](../detailed/shopware.md), todo 54), multi-instance
(→ [ARCHITECTURE.md](../ARCHITECTURE.md)), stub boxes, placement actions, UI architecture, v2.3.
