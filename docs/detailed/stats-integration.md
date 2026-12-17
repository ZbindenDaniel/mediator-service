# Stats API: integration guide for external apps

How to use the organisation's numbers (stock, impact, flow) in an app outside the mediator: a shop,
a website, a report, a partner dashboard. This guide is about **using** the API.
The contract (every field, every definition) is in [`stats-api.md`](stats-api.md); the TypeScript types
are in [`models/stats.ts`](../../models/stats.ts). When the two disagree, the types win.

External apps use the **public endpoint only**: `GET /api/public/stats`. The internal `/api/stats`
needs a logged-in user and is not meant for other apps (there are no app tokens).

## 1. Before you start

| You need | Where it comes from |
|---|---|
| Base URL | The mediator instance, e.g. `https://erfassung.example.org` |
| Org id (`tenant`) | A platform admin: Administration → Organisationen (the id column) |
| Public stats switched on | Same page, *Statistiken öffentlich*. **Default off.** Until it's on, every request answers `404` |
| `statistics` feature on | Instance setting ([feature-flags.md](feature-flags.md)). Off = `404` as well |

Smoke test:

```bash
curl -s 'https://erfassung.example.org/api/public/stats?tenant=<id>&metrics=impact.itemsProcessed'
# {"version":1,"tenant":"<id>","generatedAt":"…","range":{…},"metrics":{"impact.itemsProcessed":{"total":…,"inStock":…,"gone":…}}}
```

A `404` here means one of the four rows above, never "try later". The endpoint deliberately can't tell
you which one (so org ids can't be probed): check them with the admin.

## 2. Request

```
GET /api/public/stats?tenant=<id>[&metrics=a,b][&bucket=week|month][&from=YYYY-MM-DD][&to=YYYY-MM-DD]
```

| Param | Default | Advice |
|---|---|---|
| `tenant` | required | — |
| `metrics` | all public metrics | **Always name the ones you show.** Smaller response, faster, and new metrics don't change your payload |
| `bucket` | `month` | `week` starts Monday (UTC) |
| `from` | 12 buckets back | snapped to the start of its bucket (`2026-03-15` + `month` → `2026-03-01`) |
| `to` | today, UTC | inclusive |

- Max 520 buckets per request (10 years of weeks).
- `from`/`to` only change **time series** (`flow.*`, `impact.*.series`). Stock numbers and the
  `impact.*` totals are always "as of now", whatever the range.
- No body, no auth header, no cookies. CORS is open (`*`) for `GET`, so a browser can call it directly.

### Public metrics

| Key | Good for | Shape (short) |
|---|---|---|
| `impact.itemsProcessed` | headline tile "X Geräte bearbeitet" | `total`, `inStock`, `gone` |
| `impact.co2` | headline tile + growth line | `totalCo2eKg`, `series[]`, `method` |
| `impact.weight` | "X kg im Kreislauf" + growth line | `totalWeightKg`, `series[]` |
| `stock.byCategory` | "what's in stock" list / bar | `rows[]` per subcategory: `quantity` |
| `stock.weightByCategory` | bar per main category, kg | `rows[]`, `totalWeightKg` |
| `stock.valueByCategory` | bar per main category, CHF | `rows[]`, `totalValueChf`, `currency` |
| `stock.qualityMix` | stacked bar by grade | `rows[].grades {1..5, unrated}`, `gradeLabels` |
| `flow.inOut` | in vs out over time | `buckets[]`: `catalogued`, `restocked`, `removed`, `removedByReason` |
| `flow.removalReasons` | "sold vs recycled" split | `rows[]`: `reason`, `label`, `units`; `total` |

People data (who did what) is never public, and neither are AI or storage internals.

## 3. Response handling

| Status | Meaning | What your app does |
|---|---|---|
| `200` | OK | Render. **Check `errors` first** (next section) |
| `200` + `errors` | Some metrics failed, the rest is valid | Render what's there, hide the failed blocks; retry later (partial answers aren't cached server-side) |
| `400` | Bad parameter; body `{ "error": "…" }`, for unknown metrics also `valid: [...]` | A bug in your app: log it, don't retry |
| `404` | Org unknown / not public / feature off | Hide the stats block. Don't retry in a loop |
| `429` | Rate limit at the proxy (per IP, burst 20) | Back off; you're fetching too often (see §4) |
| `5xx` | Server trouble | Show the last good copy if you have one; retry with backoff |

Rules that keep your integration from breaking:

1. **Check `version === 1`.** It only changes on a breaking change. On any other value, keep showing
   your last good copy and alert yourself.
2. **Ignore unknown fields and metrics.** They're added without a version bump.
3. **Key by codes, not labels.** Category `code` and removal `reason` keys are stable; labels can be
   reworded. Pin colours per key (e.g. `sold` is always green), not per rank.
4. **`code: null` = uncategorised**, `label: null` = code unknown to the taxonomy. Show "Sonstige"
   or similar, don't drop the row (the totals include it).
5. **Labels are German** (customer-facing taxonomy labels; removal reasons; grade labels). If you
   need another language, map the keys yourself.
6. **Numbers come unformatted**, rounded to 2 decimals (kg, CHF, kg CO₂e). Format them yourself (`Intl.NumberFormat('de-CH')`); CHF sums are not rounded to 0.05.
7. **Dates are UTC** `YYYY-MM-DD`, the first day of the bucket. Don't parse them as local time
   (`new Date('2026-03-01')` is UTC midnight, which is fine; `new Date(2026, 2, 1)` is not the same).

### Wording you must keep

- **CO₂ is an estimate.** It's a potential from a per-subcategory lookup × quality grade, not a
  measured saving. Display it as "geschätzt" / "Potenzial" (e.g. "≈ 12 t CO₂e Einsparpotenzial,
  geschätzt"), and link or show `method` somewhere (tooltip, footnote). This is a condition of using
  the number, not a style hint. Background: [co2-impact.md](co2-impact.md).
- **"Bearbeitet" counts item rows**, one row = one unit; a bulk row (many identical cables) counts once.
  Say "Geräte/Artikel erfasst", not "Stück".
- `unitsWithout…` / `quantityWithout…` say how much is **not** in a sum (no weight, no price, no CO₂
  factor). If you show a total, it's "at least" that much. A footnote like "ohne 40 Artikel ohne
  Gewichtsangabe" is honest; hiding it is not.

## 4. Fetching: server-side or browser

The API is cached for 15 min server-side and sends `Cache-Control: public, max-age=900`.
The numbers don't move faster than that, so neither should you.

| Setup | When | How |
|---|---|---|
| **Server-side, cached (recommended)** | Shops, CMS, anything with a backend; high traffic | Fetch on a schedule or on first request, keep the JSON 15 min – 1 h, render from your copy. Visitors never hit the mediator. Survives mediator downtime with the last good copy |
| **Browser fetch** | Static sites, low traffic | Fetch from the page. Use **one fixed parameter set** (same URL for everybody) so the browser/CDN caches and the server cache hit. Don't put `Date.now()` or per-user values in the URL |
| **Build time** | Annual report, static site generator | Fetch once in the build, bake the numbers in, note the `generatedAt` date |

Fixed URL matters: every distinct parameter set is its own cache entry. `to` defaults to *today*, so
a URL without `to` is stable for a day; with `to=<today>` computed client-side it is too. Avoid
`from` values that change every page view.

## 5. Recipes

### 5.1 Browser: impact tiles (no build step)

```html
<div id="impact" hidden>
  <p><strong data-k="items">–</strong> Geräte erfasst</p>
  <p><strong data-k="kg">–</strong> kg im Kreislauf</p>
  <p><strong data-k="co2">–</strong> t CO₂e Einsparpotenzial <small>(geschätzt)</small></p>
</div>
<script>
(async () => {
  const url = 'https://erfassung.example.org/api/public/stats'
    + '?tenant=<id>&metrics=impact.itemsProcessed,impact.weight,impact.co2';
  const el = document.getElementById('impact');
  try {
    const res = await fetch(url);
    if (!res.ok) return;                       // 404/429/5xx: leave the block hidden
    const data = await res.json();
    if (data.version !== 1) return;            // breaking change: don't guess
    const m = data.metrics, n = new Intl.NumberFormat('de-CH', { maximumFractionDigits: 0 });
    const set = (k, v) => { el.querySelector(`[data-k="${k}"]`).textContent = v; };
    if (m['impact.itemsProcessed']) set('items', n.format(m['impact.itemsProcessed'].total));
    if (m['impact.weight']) set('kg', n.format(m['impact.weight'].totalWeightKg));
    if (m['impact.co2']) {
      set('co2', new Intl.NumberFormat('de-CH', { maximumFractionDigits: 1 }).format(m['impact.co2'].totalCo2eKg / 1000));
      el.querySelector('small').title = m['impact.co2'].method;
    }
    el.hidden = false;
  } catch { /* network error: stay hidden */ }
})();
</script>
```

### 5.2 Server-side: caching proxy (Node, any framework)

```js
// Keep the last good copy; serve it while the mediator is slow, down or rate-limiting.
const URL_ = 'https://erfassung.example.org/api/public/stats?tenant=<id>&metrics=impact.co2,flow.removalReasons';
const TTL = 30 * 60 * 1000;
let cached = null, fetchedAt = 0;

async function getStats() {
  if (cached && Date.now() - fetchedAt < TTL) return cached;
  try {
    const res = await fetch(URL_, { signal: AbortSignal.timeout(10_000) });
    if (res.ok) {
      const body = await res.json();
      if (body.version === 1 && !body.errors) { cached = body; fetchedAt = Date.now(); }
      else if (body.version === 1 && !cached) { cached = body; fetchedAt = Date.now() - TTL + 60_000; } // partial: retry in 1 min
    }
  } catch (err) { console.warn('stats fetch failed, serving last copy', err); }
  return cached; // may be null on a cold start with the mediator down: render without stats
}
```

The same pattern in PHP (Shopware plugin, WordPress) is a transient/cache item with the same TTL
and "keep the old value on failure" rule.

### 5.3 Time series chart (any chart library)

```js
const { buckets } = data.metrics['flow.inOut'];
const labels = buckets.map(b => b.start);                          // x axis, UTC bucket starts
const incoming = buckets.map(b => b.catalogued + b.restocked);
const outgoing = buckets.map(b => b.removed);
// Sold vs recycled per bucket: b.removedByReason.sold, b.removedByReason.disposed, …
```

- Buckets come back **complete and zero-filled**, in order; you don't need to fill gaps.
- The last bucket is usually partial (it ends at `to`). Mark it ("laufender Monat") or drop it.
- For `impact.*.series`, `cumulative` already includes everything before `from`, so a line chart of
  `cumulative` starts at the real level, not at zero.

### 5.4 Category list

```js
const rows = data.metrics['stock.byCategory'].rows
  .filter(r => r.quantity > 0)
  .sort((a, b) => b.quantity - a.quantity);
// group by r.category.code for main categories; r.subcategory for the detail
// label: (r.subcategory.label ?? 'Sonstige').replaceAll('_', ' ')
```

Some taxonomy labels contain underscores; replace them with spaces for display, as the internal page does.

### 5.5 Types

TypeScript consumers can copy [`models/stats.ts`](../../models/stats.ts) (it only imports
`models/removal-reason.ts`) or generate their own types from it. Treat every metric in
`metrics` as optional: you only get what you asked for, and a failed one is missing.

## 6. Go-live checklist

- [ ] Org has *Statistiken öffentlich* on; smoke test returns `200`
- [ ] `metrics=` names exactly what you display
- [ ] One stable URL (or server-side cache); no per-visitor parameters
- [ ] `version` checked; unknown fields ignored; `errors` handled per block
- [ ] `404` / network error hides the block instead of showing zeros
- [ ] CO₂ shown as estimate, `method` reachable
- [ ] Totals with `…Without…` counts > 0 say "mindestens" or footnote the gap
- [ ] Colours keyed by `reason` / category `code`, not by position
- [ ] `generatedAt` shown or kept somewhere (people will ask "as of when?")

## 7. Limits and what's not there

| Not available | Why / status |
|---|---|
| App tokens / internal metrics for partners | Not built. Partners use the public metrics; ask if a real need comes up |
| Revenue amounts | No sale price stored yet; `flow.removalReasons.sold` gives counts |
| Hardware specs (RAM, CPU…) of stock | Planned, blocked on a per-scan-format mapping ([plan](../plans/statistics.md)) |
| Per-item data | Out of scope here; the shop gets items through the Shopware sync ([shopware.md](shopware.md)) |
| Push / webhooks on change | None; poll, at most every 15 min |
| Fresher than 15 min | Public cache; by design |

## Troubleshooting

| Symptom | Cause |
|---|---|
| `404` for a correct id | switch off, org inactive or `statistics` feature off (see §1) |
| HTML login page instead of JSON | the instance's proxy lacks the `/api/public/stats` route ([stats-api.md](stats-api.md#public-endpoint-behaviour)) |
| `429` | too many requests from one IP; cache on your side |
| CORS error in the browser | usually a `404`/`5xx` page from a proxy without CORS headers in front of the app; check the status in the network tab |
| Numbers differ from the internal `/stats` page | page and API read the same code: compare the range, and allow 15 min of cache |
| Totals look low | check the `…Without…` counts: references without weight, price or CO₂ subcategory |
