# Statistics API & stats page

Status: **Phases 0–2 shipped** (API ui #1099, `/stats` page ui #1100, removal reasons ui #1101; contract in [`detailed/stats-api.md`](../detailed/stats-api.md), consumer guide in [`detailed/stats-integration.md`](../detailed/stats-integration.md)). Next: phase 3, more metrics (todo 27b). Covers todo 27 ("improve pie chart"): the AI-status pie becomes a bar.

## Goal

One tenant-scoped **stats API** that returns JSON. Nobody gets rendered charts; each consumer draws its own.

| Consumer | Uses |
|---|---|
| New `/stats` page in the app (behind the `statistics` feature flag) | internal endpoint; visualizes a subset, for now |
| Shopware storefront | public endpoint; shows what it wants |
| Tenant website, reports, partners | public endpoint |

We're a non-profit and transparent by default: stock, value and impact numbers are public.
Only data about **people** (who did what) stays internal; that's staff privacy, not secrecy.

## Precondition: tenant scoping (Phase 0)

`/api/overview` is **not tenant-scoped today**: `countItems`, `countBoxes`, `countItemsNoBox`,
`sumInventoryWeightKg`, `sumInventoryPriceValue`, `listItemsForCo2` in `backend/db.ts` aggregate over
all tenants, so every org's dashboard shows global numbers. Event feeds already scope correctly
(`eventScopeClause` + `writeScopeParams()`). Fix the overview queries with the same pattern before any
number leaves the app.

Rule for every stats query: **start from the tenant's own rows** (`items`, `boxes`, `box_stubs`,
`quality_assessments`, `events`), join `item_refs` only for attributes. `item_refs` is a shared catalogue
(`ContributedByTenant`), so counting refs directly would count other tenants' contributions.

Also: `DashboardPanel.tsx` doesn't pass `totalWeightKg` / `totalPriceValue` / `co2ScoreSums` to
`StatsCard` (`OverviewPanel.tsx` does). That gets fixed in the same pass, or goes away when `/stats` replaces it.

## Metric catalogue

Each metric gets a key, a query, and an **audience level**: `public` (served by both endpoints) or
`internal` (logged-in only). Internal is the exception: person-level data, and operational
details (AI pipeline, storage hygiene) that mean nothing outside the warehouse.

### Stock & value
| Key | Suggested chart | Source | Public |
|---|---|---|---|
| `stock.byCategory` | bar / treemap, count per main → subcategory | `items` ⋈ `item_refs.Hauptkategorien_A/Unterkategorien_A` | ✅ |
| `stock.valueByCategory` | bar, CHF | `Verkaufspreis` × quality factor (`models/pricing.ts`), `PreisOverride` wins | ✅ |
| `stock.weightByCategory` | bar, kg | `Gewicht_kg` × instance count | ✅ |
| `stock.qualityMix` | stacked bar per category (Ersatzteil … Neuwertig) | `items.Quality`, `quality_assessments.tag` | ✅ |
| `stock.age` | histogram, days since intake | `items.Datum_erfasst` | ✅ |
| `stock.topManufacturers` | bar | `item_refs.Hersteller` | ✅ |
| `shop.coverage` | stat tiles: published / eligible / not yet | `Shopartikel`, `Veröffentlicht_Status`, `ShopwareProductId` | ❌ internal (operational) |

### Throughput over time (from `events`)
| Key | Suggested chart | Source | Public |
|---|---|---|---|
| `flow.inOut` | weekly bars: items added vs leaving (split by removal reason), plus stock line | `Created`/`Added` vs `Removed` (+ reason) /`Deleted` | ✅ |
| `flow.qualityChecks` | weekly bars | `QualityAssessed` | ✅ |
| `flow.byActor` | table / bars per person | `events.Actor` | ❌ internal, never public (people) |
| `flow.heatmap` | weekday × hour | `events.CreatedAt` | ✅ |

### Impact (the stakeholder story)
| Key | Suggested chart | Source | Public |
|---|---|---|---|
| `impact.co2` | stat tile + cumulative line over intake date | `calculateCo2Impact` per item | ✅ with `method` field in the JSON |
| `impact.weight` | stat tile + cumulative line: kg kept in use | `Gewicht_kg` per item, by `Datum_erfasst` | ✅ |
| `impact.itemsProcessed` | stat tile: items processed (all time / this year) | `items` + `Removed` events | ✅ |

### AI pipeline (internal; the cockpit already has part of this)
| Key | Suggested chart | Source |
|---|---|---|
| `ai.statusMix` | horizontal stacked bar (replaces the pie) | `agentic_runs.Status` |
| `ai.runsPerDay` | stacked bars by outcome | `Agentic*` events |
| `ai.autoVsHuman` | line: auto-approved vs reviewed | `AgenticAutoApproved` vs `AgenticReviewApproved` |
| `ai.reviewWait` | histogram: queued → reviewed | `agentic_run_review_history.RecordedAt` |
| `ai.confidence` | histogram | `agentic_runs.Confidence` |
| `ai.staleness` | stat tiles: behind current contract / standards version | `SpecContractVersion`, `StandardsVersion` |

### Storage & hygiene (internal)
`storage.shelfFill` (items / kg per shelf), `storage.noLocation`, `storage.openStubs` + age
(`box_stubs.CreatedAt/ClosedAt`), `storage.untouchedBoxes` (`boxes.UpdatedAt` older than N months).

### Later / blocked
- **Hardware spec distribution** (RAM, CPU generation, SSD/HDD of stocked devices) from
  `items.IntakeScan` / `InstanceSpecs` JSON. Nice for the shop; needs a field-by-field mapping per scan format.
- **Data-quality grade distribution**: blocked on L10 slice 2 (the grade is computed on read, not stored).
- **Revenue / sales**: no sale price exists. The removal reason gives sold-vs-disposed-vs-internal
  counts (`flow.removalReasons`); amounts need the Shopware order sync (reverse stock sync).

## Architecture

### Backend
- `models/stats.ts`: metric keys, audience levels, response shapes. This is **the API contract**
  (the shop codes against it), so shapes are versioned: `{ version: 1, tenant, generatedAt, range, metrics: { <key>: … } }`.
- `backend/lib/stats/`: one module per group, each metric a function `(scope, range) → data`.
  Queries use the tenant scope params; no metric reads another tenant's rows.
- Every metric returns **data, not presentation**: raw counts/sums with units in the field name
  (`weightKg`, `valueChf`, `co2eKg`), category codes **and** labels, ISO bucket start dates.
  `impact.co2` carries a `method` string (`"category-lookup potential"`) so consumers can label it honestly.
- Time series: `events."CreatedAt"` / `items."Datum_erfasst"` are TEXT ISO strings; bucket with
  `date_trunc('week'|'month', …::timestamptz)`.
- **Event retention:** `events` is not pruned today, so v1 reads it directly. If pruning comes, add a
  monthly rollup table (`stats_monthly`: tenant × metric × month) filled *before* rows are deleted,
  and have the event-based metrics read the rollup for older months. Pruning must not ship without it.

### Endpoints
- `GET /api/stats?metrics=a,b&from=&to=&bucket=week|month`: **internal**, logged-in, scoped to the
  caller's tenant, all metrics.
- `GET /api/public/stats?tenant=<TenantId>&metrics=…&from=&to=&bucket=`: **public**, `public` metrics only,
  no login. CORS open (read-only), server-side cache (e.g. 15 min), simple rate limit.
  Same code path as the internal one with the audience filter applied, so the two can't drift.
- Tenant setting "Statistiken öffentlich" (on/off), **default off**. Off, unknown or missing `tenant` all answer
  the same 404, so the endpoint doesn't reveal which tenant ids exist.
- `metrics` omitted → all metrics the endpoint allows. Unknown key → 400 listing valid keys.
- A short `docs/detailed/stats-api.md` with the contract + example responses for the shop developers.

### Frontend (internal page)
- `/stats` route, gated by `statistics`. Calls `/api/stats`, visualizes a subset. KPI tiles in plain HTML.
- Chart library: **Chart.js** (MIT, mature since 2013, tree-shaken to bar/line ≈ 50–70 kB gzipped,
  only dependency `@kurkle/color`), used directly through a small `useChart` hook, no React wrapper
  package. Rejected: Recharts (pulls in a large d3 subset), Vega-Lite (~400 kB), uPlot (time series only).
- The AI-status pie on the dashboard becomes a horizontal stacked bar (todo 27).
- Follow the dataviz skill's palette and rules (light/dark, accessible colours).

## Phases

0. **Fix scoping**: tenant-scope the overview aggregates (+ tests asserting a second tenant's rows
   don't count); pass the missing props in `DashboardPanel`.
1. **Stats API v1**: `models/stats.ts`, `backend/lib/stats/`, both endpoints, tenant setting,
   first metrics: `stock.byCategory`, `stock.weightByCategory`, `stock.valueByCategory`,
   `stock.qualityMix`, `flow.inOut`, `impact.co2`, `impact.weight`, `impact.itemsProcessed`,
   `ai.statusMix`. Contract doc for the shop.
2. **`/stats` page**: Chart.js, KPI tiles, charts for the phase-1 metrics, pie → bar.
3. **More metrics**: the rest of the catalogue. (`flow.inOut` split by removal reason: done, ui #1101.)
4. **Later**: hardware specs, grade distribution, revenue amounts (see blockers).

## Decisions

- Public stats are **opt-in per tenant** (default off).
- The public endpoint takes the tenant id as a query param (`?tenant=`); no slug field.
- `events` is the time-series source while it isn't pruned; a rollup table comes before any pruning.

## Open questions

- **CO₂ figure**: the number is a *potential* from a subcategory lookup, not a measured saving. The
  API says so in `method`; consumers (shop, website) must keep that wording when they display it.
