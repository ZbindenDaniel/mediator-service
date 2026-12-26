# docs/detailed/

Per-domain runbooks: how a feature works, which code owns it, and how to troubleshoot it. Change
history lives in [`../changelogs/`](../changelogs/README.md); terminology in [`glossary.md`](glossary.md).
New runbooks can start from [`_template.md`](_template.md).

| Doc | Domain |
|---|---|
| [items.md](items.md) | References vs instances, fields, item actions |
| [boxes.md](boxes.md) | Box/shelf hierarchy, relocation, box labels |
| [unkatalogisiert.md](unkatalogisiert.md) | Unkatalogisiert (U-) boxes: packed boxes described by free text, resolved by deletion |
| [qr_codes.md](qr_codes.md) | QR payloads, scan routing, search-scan and placement modes |
| [printing.md](printing.md) | Label rendering, preview, dispatch to CUPS queues |
| [printer-server-setup.md](printer-server-setup.md) | Raspberry Pi CUPS server install and connection |
| [media-storage.md](media-storage.md) | Photos, attachments, identifier-keyed external docs |
| [webdav-mounts.md](webdav-mounts.md) | Host davfs2 mounts of the kivitendo WebDAV shares: server migration guide |
| [import_export.md](import_export.md) | CSV/ZIP import, export regimes (backup vs ERP), column aliases |
| [nightly-erp-sync.md](nightly-erp-sync.md) | Nightly kivitendo sync: opt-in model, toggle, troubleshooting |
| [shopware.md](shopware.md) | Shopware search and the queued product/stock sync |
| [agentic-basics.md](agentic-basics.md) | Agentic run lifecycle, queue, guardrails |
| [item-flow.md](item-flow.md) | Search → categorize → extract → price stage contracts |
| [review-flow.md](review-flow.md) | Review wizard, decisions, restart semantics |
| [agentic-search-events.md](agentic-search-events.md) | Inspecting stored agentic search events |
| [stats-api.md](stats-api.md) | Stats JSON API: internal + public endpoint, metrics, definitions, opt-in per org |
| [stats-integration.md](stats-integration.md) | Using the public stats API from external apps: fetching, caching, errors, wording, recipes |
| [co2-impact.md](co2-impact.md) | CO₂ recovery label: formula, thresholds, contract |
| [spare-parts-catalog.md](spare-parts-catalog.md) | Assembly contracts and the Zerlegen UI |
| [component-lifecycle.md](component-lifecycle.md) | In-device components (disks) from intake to standalone item |
| [intake.md](intake.md) | Device intake station: flow, endpoints, phases |
| [intake-image-guide.md](intake-image-guide.md) | Writing the netboot intake script ([`intake-image.http`](intake-image.http) is the runnable contract) |
| [item-detail-layout.md](item-detail-layout.md) | Item detail page: tabs and information hierarchy |
| [taxonomy-and-contracts.md](taxonomy-and-contracts.md) | Categories + quality/spec/assembly contracts: how quality % and grade are calculated, recipes, rules |
| [identity-provider.md](identity-provider.md) | Authentik/forward-auth crash course: request flow, groups→tenant/role, ordered setup, troubleshooting |
| [feature-flags.md](feature-flags.md) | Deployment feature flags: switching features off per deployment, blocked vs. hidden, adding a flag |
| [tenancy.md](tenancy.md) | Multi-tenancy: identity/stamping/scoping state, roles, why `tenant` is null, how to drive it |
| [glossary.md](glossary.md) | Canonical terms (Use/Avoid pairs) |
