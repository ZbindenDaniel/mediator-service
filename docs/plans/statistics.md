# Statistics & data visualizations

Status: **Draft, not started** (todo 27b). Supersedes the "improve pie chart" item (todo 27): the AI-status
pie becomes one chart of the new page.

## Goal

One set of tenant-scoped statistics, shown to three audiences in three places:

| Audience | Where | Sees |
|---|---|---|
| Internal (staff, admins) | new `/stats` page in the app (behind the `statistics` feature flag) | everything below |
| Customers | Shopware storefront (CMS page/element) | a public allowlist: impact + what is in stock |
| Stakeholders (funders, partners) | the tenant's website, reports | a public allowlist: impact over time, throughput |

The numbers are computed once in the backend. The internal page and the public embed are two views of
the same data.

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

Each metric gets a key, a query, and an **audience level**: `internal` or `public`. Public metrics
are only served if the tenant has switched them on (see Phase 3). The `public` column below marks
what is *eligible* to be made public, not what is public by default.

### Stock & value
| Key | Chart | Source | Public-eligible |
|---|---|---|---|
| `stock.byCategory` | bar / treemap, count per main → subcategory | `items` ⋈ `item_refs.Hauptkategorien_A/Unterkategorien_A` | ✅ |
| `stock.valueByCategory` | bar, CHF | `Verkaufspreis` × quality factor (`models/pricing.ts`), `PreisOverride` wins | ❌ internal |
| `stock.weightByCategory` | bar, kg | `Gewicht_kg` × instance count | ✅ |
| `stock.qualityMix` | stacked bar per category (Ersatzteil … Neuwertig) | `items.Quality`, `quality_assessments.tag` | ✅ |
| `stock.age` | histogram, days since intake | `items.Datum_erfasst` | ❌ internal |
| `stock.topManufacturers` | bar | `item_refs.Hersteller` | ✅ |
| `shop.coverage` | stat tiles: published / eligible / not yet | `Shopartikel`, `Veröffentlicht_Status`, `ShopwareProductId` | ❌ internal |

### Throughput over time (from `events`)
| Key | Chart | Source | Public-eligible |
|---|---|---|---|
| `flow.inOut` | weekly bars: items added vs leaving, plus stock line | `Created`/`Added` vs `Removed`/`Deleted` | ✅ (counts only) |
| `flow.qualityChecks` | weekly bars | `QualityAssessed` | ✅ |
| `flow.byActor` | table / bars per person | `events.Actor` | ❌ internal, never public (people) |
| `flow.heatmap` | weekday × hour | `events.CreatedAt` | ❌ internal |

### Impact (the stakeholder story)
| Key | Chart | Source | Public-eligible |
|---|---|---|---|
| `impact.co2` | stat tile + cumulative line over intake date | `calculateCo2Impact` per item | ✅ with methodology note |
| `impact.weight` | stat tile + cumulative line: kg kept in use | `Gewicht_kg` per item, by `Datum_erfasst` | ✅ |
| `impact.itemsProcessed` | stat tile: items processed (all time / this year) | `items` + `Removed` events | ✅ |

### AI pipeline (internal; the cockpit already has part of this)
| Key | Chart | Source |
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
- **Revenue / sales**: no sale price or sale event exists; `Removed` doesn't say sold vs scrapped vs
  donated. Blocked on the Shopware order sync (reverse stock sync) or a removal-reason field.

## Architecture

### Backend
- `models/stats.ts`: metric keys, audience levels, response shapes (shared by backend and frontend).
- `backend/lib/stats/`: one module per group, each metric a pure-ish function
  `(scope, range) → rows`. Queries use `writeScopeParams()`; no metric reads another tenant's rows.
- `GET /api/stats?metrics=a,b&from=&to=&bucket=week|month`: internal, logged-in, tenant-scoped.
  Kept separate from `/api/overview` so the dashboard stays cheap.
- Time series: `events."CreatedAt"` / `items."Datum_erfasst"` are TEXT ISO strings; bucket with
  `date_trunc('week', "CreatedAt"::timestamptz)`. Check event retention first (does anything prune
  `events`?). It limits how far back the charts reach.

### Frontend (internal page)
- `/stats` route, gated by the `statistics` feature. KPI tiles in plain HTML; charts via the lib below.
- Date-range + bucket picker; each chart has a "CSV" download (data, not image).
- Follow the dataviz skill's palette and rules when building charts (light/dark, accessible colours).

### Chart library: **Chart.js** (recommended)
- MIT, mature (since 2013), widely used, no runtime dependencies besides its own `@kurkle/color`.
- Tree-shakable: register only bar/line/doughnut controllers → roughly 50–70 kB gzipped.
- **Framework-agnostic**, which is why it fits: the React page and the public embed (no React needed)
  can use the same chart code. Use it directly through a small `useChart(canvasRef, config)` hook.
  Skip `react-chartjs-2`, one fewer dependency.
- Canvas rendering → `toBase64Image()` gives a PNG export for reports for free.
- Rejected: Recharts (React-only, pulls in a big d3 subset; useless for a non-React embed), Vega-Lite
  (powerful but ~400 kB), uPlot (tiny but time-series only), hand-rolled SVG (fine for 2 charts,
  not for ~15).

### Public export (Phase 3)
- **Tenant settings → "Öffentliche Statistiken"**: per-metric on/off (only public-eligible ones),
  plus a revocable random **embed token** per tenant. Default: everything off.
- `GET /api/public/stats/:token`: JSON for the enabled metrics only, aggregated, no actor names, no
  per-item rows, no money. Server-side cache (e.g. 1 h). CORS open (read-only, token-gated).
- `GET /embed/stats/:token?metrics=…&theme=light|dark`: small standalone HTML page (own esbuild
  entry, Chart.js, no React, no app shell) to drop in an `<iframe>`.
  - **Shopware**: CMS "HTML" element with the iframe (check the theme's CSP `frame-src`).
  - **Website**: the same iframe, or fetch the JSON and render it yourself.
- Small-number rule: hide or round a public bucket under N items (e.g. 5) so tiny tenants don't
  give away individual items.

## Phases

0. **Fix scoping**: tenant-scope the overview aggregates (+ tests asserting a second tenant's rows
   don't count); pass the missing props in `DashboardPanel`.
1. **Stats API + internal page, first slice**: `stock.byCategory`, `stock.qualityMix`, `flow.inOut`,
   `impact.co2`/`impact.weight` tiles + cumulative line, `ai.statusMix` replacing the pie. Chart.js
   added. CSV export.
2. **Internal breadth**: remaining internal metrics (value, age, AI, storage, actors, heatmap).
3. **Public**: tenant settings, token, public JSON, `/embed` page, Shopware + website snippets, help page.
4. **Later**: hardware specs, grade distribution, revenue (see blockers).

## Open questions

- **What may be public?** Proposed: no money, no people, no per-item detail. Confirm with the orgs,
  especially whether stock counts per category are fine to show (competitors can read them too).
- **CO₂ wording in public**: the current number is a *potential* from a subcategory lookup, not a
  measured saving. A public figure needs "Potenzial"/"geschätzt" wording and a methodology link.
  Who signs off on the claim?
- **What does `Removed` mean?** Sold, scrapped, donated? Needed for a meaningful "out" series and
  any impact claim ("kept in use" ≠ "removed").
- **Event retention**: is `events` ever pruned? Decides whether history starts at install or at a cut-off.
- **Shopware CSP**: does the storefront theme allow iframes from the mediator host? If not, a
  server-rendered SVG endpoint is the fallback (Chart.js can't render server-side without native canvas).
