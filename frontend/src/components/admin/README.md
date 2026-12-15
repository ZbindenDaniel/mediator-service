# frontend/src/components/admin/

Admin panel cards — each file is a self-contained card shown on `AdminPage.tsx`.

## Files
- `AdminGate.tsx` — auth wrapper that hides admin UI from non-admin users
- `AgenticDispatchCard.tsx` — kill switch for the agentic keep-busy auto-feeder (`/api/admin/agentic-dispatch`)
- `AgenticProviderAlert.tsx` — banner at the top of the admin page while the LLM provider rejects the API key (`providerAuthError` from `/api/agentic/health`); renders nothing otherwise
- `AgenticOverviewCard.tsx` — agentic queue stats and bulk controls
- `ExportCard.tsx` — manual CSV/ZIP export trigger
- `OrganisationsAdminPage.tsx` — page (`/admin/organisationen`): orgs, contact email, linked Authentik groups, warehouse sites with floors (`/api/admin/tenants`, `/api/admin/sites`)
- `NightlyErpSyncCard.tsx` — nightly ERP sync toggle and last-run status
- `PrintQueueCard.tsx` — label print queue management
- `PrinterQueuesCard.tsx` — CUPS printer queue list, sync, diagnostics
- `PrinterSettingsCard.tsx` — printer server configuration (host, port, mode)
- `SystemStatusCard.tsx` — health check overview

## Relations
- Mounted by: `frontend/src/components/AdminPage.tsx`
- See also: [`docs/changelogs/printing.md`](../../../../docs/changelogs/printing.md)
