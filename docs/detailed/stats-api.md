# Stats API

JSON statistics per organisation, for the internal stats page, the Shopware storefront and websites.
The API returns data only; each consumer draws its own charts. Plan and roadmap:
[`docs/plans/statistics.md`](../plans/statistics.md). Contract types: [`models/stats.ts`](../../models/stats.ts). Building an external app on it? Start with
[`stats-integration.md`](stats-integration.md).

## Endpoints

| Endpoint | Who | Metrics | Scope |
|---|---|---|---|
| `GET /api/stats` | logged-in users | all | the caller's org. Platform admins / no-login deployments: all orgs, or one with `?tenant=<id>`. An org member asking for another org gets 403 |
| `GET /api/public/stats?tenant=<id>` | anyone, no login | `public` only | the given org, **only if it switched public stats on** |

Both are part of the `statistics` feature (404 while it's off) and run the same code; the public one
applies the audience filter and never uses the caller's identity.

### Query parameters

| Param | Default | Notes |
|---|---|---|
| `tenant` | — | public: required. Internal: see above |
| `metrics` | all allowed | comma-separated keys. An unknown key → 400 with `valid` (on the public endpoint, internal keys count as unknown) |
| `bucket` | `month` | `week` (weeks start Monday) or `month` |
| `from` | 12 buckets back | `YYYY-MM-DD`, snapped to the start of its bucket |
| `to` | today (UTC) | `YYYY-MM-DD`, inclusive |

At most 520 buckets per request. `from`/`to` only affect time series (`flow.inOut`, the `series` of
`impact.*`); stock and totals are always "as of now".

### Public endpoint behaviour

- **Opt-in:** Administration → Organisationen → *Statistiken öffentlich* (platform admins). Default off.
- Missing, unknown, inactive or switched-off org → the same `404`, so ids can't be probed.
- `Access-Control-Allow-Origin: *`, `Cache-Control: public, max-age=900`. Responses are cached in
  the app for 15 min per parameter set (per app process); toggling the switch clears that org's cache.
- Responses with a failed metric are not cached.
- Proxies: the route is the exact path `/api/public/stats`, without login, identity headers blanked
  (`config/nginx/mediator*.conf`, Traefik `erfassung-machine` router), small rate-limit burst.

## Response

```json
{
  "version": 1,
  "tenant": "a",
  "generatedAt": "2026-12-17T09:06:10.473Z",
  "range": { "from": "2026-01-01", "to": "2026-12-17", "bucket": "month" },
  "metrics": { "<key>": { } },
  "errors": { "<key>": "failed to compute" }
}
```

`errors` is only present when a metric failed; the other metrics are still valid. `version` changes
only on a breaking change; new metrics and fields can appear at any time, so ignore what you don't know.

Conventions: units are in the field names (`weightKg`, `valueChf`, `co2eKg`); categories come as
`{ "code": 20, "label": "Computer" }` with the **external** taxonomy label (`code: null` =
uncategorised); bucket `start` is the bucket's first day, `YYYY-MM-DD`, UTC.

## Metrics

| Key | Audience | Content |
|---|---|---|
| `stock.byCategory` | public | `rows[]`: `category`, `subcategory`, `instances` (item rows in stock), `quantity` (sum of stock) |
| `stock.weightByCategory` | public | `rows[]` per main category: `weightKg`, `quantity`, `quantityWithoutWeight`; `totalWeightKg` |
| `stock.valueByCategory` | public | `rows[]`: `valueChf` (instance prices: base × grade factor, or override), `quantity`, `quantityWithoutPrice`; `totalValueChf`, `currency` |
| `stock.qualityMix` | public | `rows[]`: `grades` `{1..5, unrated}` in units (instance grade); `gradeLabels` (1 Ersatzteil … 5 Neuwertig) |
| `flow.inOut` | public | `buckets[]`: `catalogued` (new item rows by intake date), `restocked` (`Added` events), `removed` (`Removed` events), in units; `removedByReason` splits `removed` per reason (all keys present, sums to `removed`) |
| `flow.removalReasons` | public | `rows[]` in fixed order: `reason`, `label` (German), `units` for the range, zeros included; `total` |
| `impact.co2` | public | `totalCo2eKg`, `unitsCounted`, `unitsWithoutFactor`, `series[]` (`value`, `cumulative` by intake date), `method`, `contractVersion` |
| `impact.weight` | public | `totalWeightKg`, `unitsCounted`, `unitsWithoutWeight`, `series[]` |
| `impact.itemsProcessed` | public | `total`, `inStock`, `gone` (item rows) |
| `ai.statusMix` | internal | `counts` per AI run status, `total`, for references the org holds units of or contributed |

Definitions to know before displaying:

- **Stock** = item rows with `Auf_Lager > 0`. A bulk row counts its whole quantity.
- **Impact** counts every catalogued item row of the org, in stock or gone, one row = one unit.
  Bulk rows count once here.
- **CO₂ is an estimate, not a measurement:** embodied CO₂e of a new device of that subcategory
  × (grade / 5), from [`contracts/impact/co2.json`](../../contracts/impact/co2.json)
  ([co2-impact.md](co2-impact.md)). Show it as "geschätzt" / "Potenzial"; `method` says how.
- **Intake date** is `Datum_erfasst`. Rows whose value doesn't start with an ISO date are in the
  totals but not in any `series` bucket. `cumulative` includes everything before `from`.
- **Removals** come from `Removed` events (units = `|after − before|`, from `before`/`after` or
  `quantityBefore`/`quantityAfter`; one unit when neither is there). Reason keys are
  `sold`, `disposed`, `used-internally`, `lost`, `other` (from `models/removal-reason.ts`) plus
  `unspecified` for removals without a reason, including every one before the reason existed.
  Key order is fixed: pin colours per key, not per rank.
- **"Falsch erfasst" (`wrong-entry`) is not a removal.** It deletes the item and logs `Deleted`,
  so it's in no count: not in `removed`, not in `catalogued`, not in impact. The free-text removal
  `note` is never exposed.
- **Events are the history source.** They aren't pruned today. If pruning comes, a monthly rollup
  must be in place first (see the plan), or the series silently shrink.

## Example

```bash
curl 'https://erfassung.example.org/api/public/stats?tenant=revamp&metrics=impact.co2,impact.itemsProcessed&bucket=month&from=2026-01-01'
```

## Code

| Part | File |
|---|---|
| Contract types, metric list + audience | `models/stats.ts` |
| Queries + aggregation | `backend/lib/stats/metrics.ts` |
| Range/bucket parsing | `backend/lib/stats/range.ts` |
| Metric selection, `computeStats`, public cache | `backend/lib/stats/index.ts` |
| Endpoints | `backend/actions/stats.ts`, `backend/actions/public-stats.ts` |
| Org switch | `tenants."PublicStats"`, `db.isPublicStatsEnabled`, `admin-tenants.ts` |
| Login exemption | `backend/utils/require-identity.ts` (`PUBLIC_STATS_PATH`) |
| Tests | `test/stats-api.test.ts` (SQL part needs `TEST_DATABASE_URL`, a throwaway DB) |

## Troubleshooting

| Symptom | Cause |
|---|---|
| Public endpoint 404 for an org | switch off, org inactive, wrong id, or `statistics` feature off |
| Public endpoint redirects to the login | the proxy route for `/api/public/stats` is missing (nginx `location =` block / Traefik rule) |
| Numbers lag up to 15 min | public cache; the internal endpoint is never cached |
| Many `unitsWithout…` / `quantityWithout…` | references without weight, price or a CO₂ subcategory: a data-quality signal, not a bug |
