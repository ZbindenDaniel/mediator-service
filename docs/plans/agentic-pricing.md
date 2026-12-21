# Price contracts + pricing re-run (design, not built)

Status: **design for discussion** (2026-12-21). Nothing here is implemented. Open questions at the end
need answers before Phase 1.

## Problem

Many approved / auto-approved references have no `Verkaufspreis` (= base price of a like-new unit,
see [detailed/items.md](../detailed/items.md)). Re-running the full pipeline to fix that is expensive,
re-touches fields that are already good, and doesn't explain *why* a price was (not) set.

What we want, per the operator:
- **Re-price only** — no search, no extraction, no wording.
- **Our own rules**, per subcategory ("SSD: base X + per GB Y", "laptop: 50 + 100 for i7, 70 for i5 …").
- Results we can **understand** (where every franc came from), **compare** (old vs new, vs similar items) and
  **control** (dry-run, accept/reject, undo).

## Why prices are missing today (findings)

`backend/agentic/flow/item-flow-pricing.ts`, called once per extraction attempt, only when no price exists:
- 15 s LLM timeout → `null`.
- Prompt rules (`prompts/pricing-rules.md`) allow only a *direct listing* or *trusted historical* price;
  anything else must be `null`. The model never sees a rule for *estimating* a used/refurb price.
- Hard gate `confidence ≥ 0.6 AND evidenceCount ≥ 2`; below it the price is dropped.
- The input is search snippets from the extraction search, which is aimed at specs, not prices.
- **No outcome is persisted** — a dropped price, a timeout and "no signal" all end as an `info` log line.
  The transcript has the raw response, but nothing queryable.

So the missing prices are mostly by design of the rules, not a bug. More LLM tries won't fix it without
changing the rules.

## Proposal in one paragraph

Add **price contracts**, `contracts/pricing/<subcategory>.json`, next to the spec contracts. A contract
names a few **variables** read from the reference's specs (capacity in GB, CPU tier, screen size …) and
an **additive formula** (base + per-unit terms + lookup adders, then clamp + round). A **pure evaluator**
(`models/price-rules.ts`) turns (contract, specs) into a price plus a line-by-line **trace**. A
**pricing re-run** in the KI cockpit applies it to a chosen scope (default: approved refs without a price),
compares each result against **similar already-priced items**, auto-applies the ones within a threshold
and queues the rest as **proposals**. No LLM is needed for the core path; that is the point: the same input
always gives the same price, and the trace says why.

## 1. Price contract (data)

Deliberately *not* an expression language: additive terms only, so the trace stays readable and an
operator can edit it without learning syntax.

```jsonc
// contracts/pricing/905.json — SSDs (illustrative numbers, not real prices)
{
  "version": 1,
  "subCategory": 905,
  "variables": {
    "capacityGb": { "from": "Speicher", "parse": "capacityGb" },
    "nvme":       { "from": "Schnittstelle", "parse": "match", "patterns": ["nvme", "m\\.2 pcie"] }
  },
  "base": 15,
  "terms": [
    { "label": "pro GB",  "var": "capacityGb", "perUnit": 0.04 },
    { "label": "NVMe",    "var": "nvme",       "ifTrue": 10 }
  ],
  "clamp":   { "min": 10, "max": 250 },
  "rounding": { "step": 5, "mode": "nearest" },
  "notes": "Preis neuwertig, refurbished. Kapazität dominiert; NVMe-Aufpreis klein."
}
```

```jsonc
// contracts/pricing/201.json — laptops
{
  "version": 1,
  "subCategory": 201,
  "variables": {
    "cpuTier": { "from": "Prozessor", "parse": "cpuTier" },     // i3|i5|i7|i9|r3|r5|r7|celeron|…
    "cpuGen":  { "from": "Prozessor", "parse": "cpuGeneration" } // 8 for i5-8250U, 12 for i7-1255U
  },
  "base": 50,
  "terms": [
    { "label": "CPU-Klasse", "var": "cpuTier", "lookup": { "i7": 100, "i5": 70, "i3": 30, "r7": 100, "r5": 70 } },
    { "label": "Generation", "var": "cpuGen",  "bands": [ { "min": 10, "add": 60 }, { "min": 8, "add": 30 } ] }
  ],
  "clamp": { "min": 50, "max": 900 },
  "rounding": { "step": 5, "mode": "nearest" }
}
```

Term kinds: `perUnit` (× numeric var), `lookup` (enum → amount), `ifTrue` (boolean), `bands` (first
matching `min` threshold wins). `rounding` reuses `PricingRounding` from `models/pricing.ts`.
Validated by `npm run contracts:check` like the other contracts; uploadable through the existing admin
contract upload.

**Required variables:** if a variable a term needs can't be read, the result is `missing_vars` (listed by
name), never a silently lower price. A wrong price is worse than no price.

## 2. Variable parsers (deterministic)

A small fixed set in `models/price-rules.ts`, each a pure function with tests:
`capacityGb` ("512 GB", "1TB", "1,5 TB"), `number`, `match` (regex list → boolean), `cpuTier`,
`cpuGeneration`, `enum` (normalised string → contract key). New parsers are code; contracts only
choose among them. Unparsed values show up in the trace with the raw text, so it's obvious which
spec needs fixing.

*Later, optional:* an LLM normalisation pass only for refs that ended `missing_vars` (it fills
variables, never the price). Not in Phase 1.

## 3. Evaluator output = the explanation

```ts
type PriceRuleResult =
  | { outcome: 'priced'; price: number; trace: TraceLine[]; contractVersion: number }
  | { outcome: 'missing_vars'; missing: string[]; trace: TraceLine[] }
  | { outcome: 'no_contract' };
// TraceLine: { label: 'CPU-Klasse', input: 'Intel Core i5-8250U → i5', amount: 70 }
```

Rendered as e.g. `50 Basis + 70 CPU-Klasse (i5) + 30 Generation (8) = 150 → gerundet 150`.

## 4. Similar-items check (the threshold)

> Interpretation of "threshold to close-by/similar items" — **confirm** (open question 1).

For each computed price, collect **peers**: same subcategory, reviewed/approved, with a price, and
the same values for the contract's lookup/band variables (e.g. same `cpuTier` + `cpuGen` band). Compare
with the peer median:

| Situation | Outcome |
|---|---|
| ≥ 3 peers and \|price − median\| / median ≤ threshold (default 20 %) | `auto_applied` |
| peers exist, deviation above threshold | `proposal` (flagged "weicht ab") |
| < 3 peers | `proposal` (flagged "keine Vergleichswerte") |
| `missing_vars` / `no_contract` | listed, nothing to apply |

This also works the other way round: a big deviation often means the **contract** is wrong, not the
item. The cockpit shows the deviation per subcategory, so you can tune the contract before applying.

## 5. Pricing re-run (mechanism)

- **Scope picker:** subcategory (one or all with a contract) × filter (default: approved/auto-approved,
  `Verkaufspreis` empty; option: also re-price existing prices, never default). Shows counts before start.
- **Dry-run first, always.** A run evaluates and stores results, **writes nothing** to `item_refs`.
  It's synchronous (no LLM): thousands of refs take seconds, so no queue/dispatcher needed.
- **Apply** is a separate action on a finished run: "apply all `auto_applied`" and per-row/bulk accept
  for proposals, with an optional manual override price.
- **Storage:** new tables via a migration (`backend/migrations/0003_…`):
  - `price_runs` — Id, CreatedAt, Actor, Scope JSON, contract versions used, counts per outcome.
  - `price_proposals` — RunId, Artikel_Nummer, OldPrice, ProposedPrice, Outcome, TraceJson,
    PeerMedian, PeerCount, Deviation, Decision (`pending|accepted|rejected|overridden`),
    AppliedPrice, DecidedBy, DecidedAt.
- **Undo / audit:** writing a price records an activity-log event (`price-rule-applied`, registered in
  `models/event-resources.json`) with old → new and the run id; a run can be **reverted** as a whole
  (restore `OldPrice` where the current price still equals `AppliedPrice`, so later manual edits win).
- **Compare runs:** because each run stores its contract versions + results, "run 12 vs run 13" after a
  contract change is a diff of two `price_proposals` sets (changed price, changed outcome).
- **Downstream:** an applied price is a normal `Verkaufspreis` change, so instance prices
  (`resolveInstancePrice`) and the Shopware sync pick it up through the existing paths.

## 6. Cockpit UI ("Preis-Neuberechnung")

1. Contracts overview: subcategories with/without price contract, version, # refs missing a price.
2. Start: scope picker → "Probelauf".
3. Result table: Artikel, Kurzbeschreibung, alt, neu, Rechenweg (trace, expandable), Vergleich (median /
   n / Abweichung), Ergebnis, Aktion. Filters by outcome and subcategory; CSV export.
4. Apply bar: "Alle automatisch übernehmbaren übernehmen (n)", bulk accept selected, revert run.

## 7. Relation to the agentic pipeline

Phase 1 doesn't touch the pipeline. Phase 3 makes the pipeline's pricing stage **contract-first**: if a
contract exists and yields `priced`, use it (with trace) and skip the LLM; otherwise fall back to the LLM
stage as today, but **persist its outcome** (price / rejected-by-gate / timeout / no-signal) so missing
prices are explainable there too.

## Phases

1. **Evaluator + contracts:** `models/price-rules.ts` (parsers, evaluator, trace), schema validation in
   `contracts:check`, 2 seed contracts (the two subcategories with the most missing prices), unit tests.
2. **Re-run + cockpit:** migration, dry-run/apply/revert endpoints (admin-gated), peer check, cockpit UI.
3. **Pipeline integration:** contract-first pricing stage, persisted LLM pricing outcome, optional LLM
   variable normalisation for `missing_vars`.

## Open questions

1. **Similar items:** is §4 what you meant, i.e. auto-apply when close to similar priced items, otherwise
   propose? Or should "similar items" be a *price source* in its own right (take the peer median when no
   contract exists)?
2. **Ref vs. unit variables:** the base price is per reference (like-new), but laptop RAM/SSD vary per unit
   and are deliberately *not* in `specs/201.json`. Should laptop contracts price only on ref-level
   properties (CPU, display), with per-unit extras later via the instance price, or do we assume a
   "standard configuration" per reference?
3. **Which subcategories first**, and who writes the first real numbers? (The numbers above are
   placeholders.) A per-subcategory count of approved refs without a price would settle the order.
4. **CPU tiers:** is tier + generation enough, or do we need a maintained CPU table (benchmark score →
   amount)? A table is more accurate but is a dataset someone has to maintain.
5. **Existing prices:** re-pricing items that already have a price: only on explicit opt-in, or also when
   the deviation from the contract is large (as a "check these" list, never auto)?
6. **Auto-apply at all?** Or should Phase 2 start with proposals only and enable auto-apply per
   subcategory once a contract has proven itself?
