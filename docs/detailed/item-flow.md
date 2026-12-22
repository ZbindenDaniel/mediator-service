# Item Flow

## In short
- Business goal: make the agentic item enrichment path predictable and safe by documenting explicit stage transitions and stage-owned mutations.
- User value: operators can trace why an item lands in `completed` vs `needs_review`, and developers can change prompts/validators without silently breaking contracts.

## Scope
- In scope:
  - Runtime flow in `runItemFlow` and `runExtractionAttempts` (search/extraction/categorization/pricing/supervisor/review handoff).
  - Existing policy gates and fallback behavior only (no new policy logic).
  - Field-level ownership for stage writes and validation boundaries.
  - Stage logging/error handling map for debugging malformed/partial outputs.
- Out of scope:
  - UI review checklist details (see `docs/detailed/review-flow.md`).
  - New approval policy logic or threshold tuning.
  - ERP import/export and non-agentic item mutation paths.

## Core concepts
- **Orchestrator**: `backend/agentic/flow/item-flow.ts` owns high-level transition sequencing and callback payload assembly.
- **Extraction loop**: `backend/agentic/flow/item-flow-extraction.ts` runs iterative extraction + supervisor outcomes (complete, retry, context advance, additional search, fail).
- **Specialized stages**:
  - Categorization: `item-flow-categorizer.ts`.
  - Pricing: `item-flow-pricing.ts`.
- **Result handoff**: `backend/agentic/flow/result-dispatch.ts` persists request payload, applies result handler, and marks notification success/failure.
- **Review transition surface**: `backend/actions/agentic-status.ts` persists manual decision outcomes and reviewer-driven reference adjustments.

## Stage-by-stage workflow (current implementation)
1. **Input normalization + early gate (`runItemFlow`)**
   - Coerces target payload, resolves item id/search term, trims reviewer notes, records review-note directive summary.
   - Gate: invalid/non-object target logs warning and yields flow error path.
2. **Search gating decision (`runItemFlow`)**
   - Computes missing schema fields (`identifyMissingSchemaFields`).
   - Optional planner call (`evaluateSearchPlanner`) decides `shouldSearch`; planner failures degrade to `shouldSearch=true`.
   - Final gate: `finalShouldSearch = !skipSearch && plannerShouldSearch`.
3. **Search collection (`collectSearchContexts`)**
   - Executes initial/follow-up search collection and source aggregation.
   - Produces `searchContexts`, aggregated sources, and text builders consumed by extraction loop.
4. **Extraction iteration loop (`runExtractionAttempts`)**
   - Sends prompt+context to model, parses JSON, validates against `AgentOutputSchema`/`TargetSchema`-aligned rules, tracks supervision guidance.
   - Handles iterative outcomes:
     - `complete` -> finalize.
     - `needs_more_search` -> invoke additional search, append context, continue.
     - context/pass retries -> continue until attempt/pass limits.
     - fatal parse/schema/provider errors -> throw `FlowError`.
5. **Categorization stage (`runCategorizerStage`)**
   - Enriches category codes (A/B main/sub categories) with taxonomy reference.
   - Locked fields (`__locked`) are preserved and not overwritten.
   - Invalid JSON/schema from categorizer throws explicit `FlowError` (`CATEGORIZER_INVALID_JSON`, `CATEGORIZER_SCHEMA_FAILED`).
6. **Pricing stage (`runPricingStage`, ladder pricing)**
   - Runs once after extraction/wording (in `runItemFlow`, not per extraction attempt), only when the ref has no price; skipped in rework mode.
   - Loads a ladder (`listPriceLadderCandidates`): same subcategory, price > 0, run `approved` by a person or price `confirmed`. One item per price level, max 10, spread over the range (`selectPriceLadder`). Fewer than 3 levels → `no_ladder`, no LLM call.
   - The model gets the item + ladder **without prices** and answers only a placement (`below`/`above`/`sameAs` positions + reason). Code turns it into a price: midpoint of the neighbours / equal item's price, rounded to CHF 5 (`resolvePlacementPrice`). Outside the ladder → no price.
   - Result `{ state, price, trace }` goes on the payload as `priceSuggestion` and is stored on the run (`PriceSuggestion`/`PriceState`/`PriceTraceJson`), never on the ref. `finalData.Verkaufspreis` is forced back to the stored value, and the result handler skips `Verkaufspreis` from any AI payload.
7. **Supervisor outcome + final payload assembly**
   - Extraction loop returns `success`, `data`, `supervisor`, `sources`.
   - Orchestrator merges target + stage outputs and builds callback payload:
     - success -> `status=completed`, `reviewDecision=approved`.
     - non-success -> `status=needs_review`, `reviewDecision=changes_requested`, reviewer notes populated.
8. **Dispatch + review handoff (`dispatchAgenticResult`)**
   - Persist request payload -> apply result handler -> mark notification success.
   - Any dispatch failure marks notification failure and surfaces error.
   - Downstream manual review endpoint (`agentic-status`) decides approve/reject/close and may update price/spec fields.


## Trigger-to-prompt injection matrix

| Trigger | Extraction prompt fragment | Supervisor prompt fragment | User/reviewer instruction note |
| --- | --- | --- | --- |
| `wrong_information_trigger` | Adds caution to cross-check factual claims against evidence. | — | Adds signal note to consolidate sources before final claims. |
| `wrong_physical_dimensions_trigger` | Adds caution to extract only physically plausible dimensions/units. | Adds explicit plausibility rejection instruction. | — |
| `missing_spec_trigger` | Adds top missing spec-key prioritization guidance. | — | — |
| `bad_format_trigger` | Adds strict JSON-only output contract reminder. | Adds strict schema-conformance rejection reminder. | Adds formatting-risk note (avoid markdown/comments/wrappers). |
| `information_present_low_trigger` | — | — | Adds coverage note (prefer explicit unknown/null over silent omissions). |

## No-search enforcement behavior (current state)
- Initial search collection is gated by `finalShouldSearch = !skipSearch && plannerShouldSearch`.
- Reviewer no-search instructions can therefore block planner-driven initial search collection.
- Follow-up `__searchQueries` emitted by extraction **are hard-blocked** when `skipSearch` is set: the guard in `item-flow-extraction.ts` converts a `needs_more_search` outcome into a retry (no new Tavily call) whenever `searchSkipped` is true.
- `skipSearch` is only honoured when a stored search actually exists. The invoker downgrades `skipSearch → false` when `LastSearchLinksJson` is empty/absent, so a skip never produces a zero-evidence extraction — it falls back to a normal live search instead.
- When a skip **is** honoured, the stored sources are still injected as the extraction's search context — a skip suppresses *new* searches, it does not withhold the *collected* results. `item-flow-search.ts` pushes one `SearchContext` whose `text` is the stored sources formatted via `formatSourcesForRetry` (numbered `Title`/`URL`/`Description` blocks, `Description: (none)` when a source has no snippet), so a description-less persisted source (`{url,title?,description?}` with no description) still contributes its title + URL rather than collapsing to an empty context. Extraction labels this block `Previously collected search results (search skipped — extract from these; do not assume no evidence):` (vs. the normal `Current search context:`).
- Operators can treat no-search as **fully enforced** (both the initial gate and follow-up expansion), with an automatic live-search fallback when there is nothing stored to reuse — and the reused evidence is always presented to the model, never replaced by a bare "search skipped" note.

## Rework mode (targeted partial updates)
- Triggered when `reworkSpecFields` is non-empty (from the "KI Überarbeitung" UI → `/agentic/restart`). `reworkInstructions` carries the operator's free-text directive.
- **Partial update is deterministic:** `applyReworkPartialUpdate` (`item-flow.ts`) builds the final item from the ORIGINAL target and overlays the model output ONLY for the selected keys (top-level field or `Langtext` sub-key). Unselected fields cannot be changed by the model — no reliance on prompt-level "locking", and `result-handler`'s whole-object Langtext overwrite stays correct because the payload Langtext is complete.
- **Skipped stages:** categorizer and pricing are skipped in rework mode (a text/spec fix must not re-categorize or re-price; also avoids the failure-prone categorizer aborting a simple rework). The supervisor still runs.
- **Instruction injection:** an imperative rework directive is prepended to the reviewer-notes injection path (`{{EXTRACTION_REVIEW}}` + per-attempt reviewer block) — no new placeholder.
- **Search:** rework defaults to `skipSearch:true` (reuse stored sources); if no stored search exists the invoker downgrades to a live search (same guard as skip-search).

## Troubleshooting
### Why did a rerun still search?
- Check search-gating logs first (`reviewerSkip`, `plannerShouldSearch`, `finalShouldSearch`) to verify initial gate behavior.
- If initial gate was false but search still happened, inspect extraction iteration logs for `__searchQueries` expansion (follow-up path).

### Why was a missing spec not enforced?
- Confirm review payload carried normalized `missing_spec` entries after dedupe/cap limits.
- Confirm injected prompt guidance logs show `missing_spec_trigger` and schema-format adjustments where expected.
- If absent, inspect restart payload normalization and invoker review normalization logs for dropped/trimmed entries.

## Policy gates and fallback behavior
- **Search gate**:
  - Inputs: `skipSearch`, planner outcome, missing fields.
  - Fallback: planner exception logs error and defaults to searching.
- **Extraction validity gate**:
  - JSON parse + schema validation gate candidate acceptance.
  - Fallback: iterative retry/context advance/additional search path until bounded limits.
- **Categorizer validity gate**:
  - Must parse and validate categorizer payload contract.
  - Fallback: explicit failure (`FlowError`) escalates to orchestrator-level failure path.
- **Pricing gate (ladder pricing)**:
  - Needs ≥ 3 price levels and a parseable placement that points at ladder positions.
  - Fallbacks: too few levels -> `no_ladder`; timeout (30 s), invalid JSON or unusable placement -> `failed`. Neither writes a price; a person prices the item or requests a new suggestion.
- **Dispatch gate**:
  - Requires `applyAgenticResult` handler.
  - Fallback: mark notification failure with error text, then rethrow.

## Field-level contract map (critical writes/updates)
### Canonical models/types
- Shared item fields: `models/item.ts` (`ItemRef` and related shapes).
- Agentic status enums/contracts: `models/agentic-statuses.ts`, `models/agentic-run.ts`, `models/agentic-request-log.ts`.
- Flow target/output schemas: `backend/agentic/flow/item-flow-schemas.ts` (`TargetSchema`, `AgentOutputSchema`).
- Result payload contract: `backend/agentic/result-handler.ts` (`AgenticResultPayload`).

### Stage ownership and mutations
- **Extraction** (primary structured content)
  - Writes candidate values for `Artikelbeschreibung`, `Kurzbeschreibung`, `Langtext`, dimensions/weight, and may propose category fields/pricing hints.
  - Handles `Spezifikationen` -> `Langtext` boundary normalization.
- **Categorization**
  - Owns category code patching: `Hauptkategorien_A/B`, `Unterkategorien_A/B`.
  - Respects `__locked` fields from candidate state.
- **Pricing**
  - Never writes `Verkaufspreis`. Produces a suggestion on the run; the price changes only when a person confirms it (review wizard, KI tab "Preisvorschlag", bulk "Preis").
- **Orchestrator/final assembly**
  - Ensures `Artikel_Nummer` continuity and merges stage patches into final item payload.
  - Sets status/review contract fields in callback payload (`status`, `needsReview`, `reviewDecision`, `reviewNotes`, `error`, `sources`).
- **Manual review endpoint**
  - Persists review state transitions and may apply reviewer-provided price/shop changes and spec-pruning on `Langtext`.

## Validation and malformed/partial output handling
- **Parse boundaries**
  - `parseJsonWithSanitizer` is used across extraction/categorizer/pricing stage boundaries.
- **Schema boundaries**
  - `TargetSchema` and `AgentOutputSchema` enforce required keys/types and numeric normalization behavior.
  - Categorizer and pricing stages validate with local zod schemas before patch application.
- **Malformed output behavior**
  - Extraction: invalid JSON/schema stays in retry/iteration workflow; final failure raises `FlowError` with context.
  - Categorizer: malformed JSON/schema is non-recoverable for that run and throws.
  - Pricing: malformed JSON or an unusable placement -> state `failed`, no suggestion price (flow continues).
- **Partial output behavior**
  - Stage patches are additive; absent fields remain from target/previous candidate.
  - Final success is determined by extraction/supervisor outcome, not by every optional field being present.

## Logging and error-handling map by stage
- **Orchestrator (`item-flow.ts`)**
  - Logs search gating resolution, planner failures, cancellation handling, persisted failure telemetry (`persistLastError`) and structured `FlowError` context.
  - try/catch wraps whole run to normalize unexpected failures to `INTERNAL_ERROR`.
- **Extraction loop (`item-flow-extraction.ts`)**
  - Logs iteration decisions, search expansion, schema telemetry (`logSchemaKeyTelemetry`), and parse/validation diagnostics.
  - Converts provider/search failures into typed `FlowError` (`RATE_LIMITED`, `SEARCH_FAILED`, etc.).
- **Categorizer (`item-flow-categorizer.ts`)**
  - Logs prompt payload setup, taxonomy load outcome, parsed response details.
  - Throws explicit typed failures for reference load/invoke/parse/schema steps.
- **Pricing (`item-flow-pricing.ts`)**
  - Logs ladder size, timeout, unusable answers and the final placement + price. The full prompt/response goes to the run transcript (`pricing` section); the trace (ladder with prices at that moment, placement, reason, rule) is stored on the run.
- **Dispatch (`result-dispatch.ts`)**
  - Logs persistence/dispatch/notification failure points and always attempts failure marking on dispatch exceptions.
- **Review transition (`actions/agentic-status.ts`)**
  - Logs attempted state transitions, spec-pruning side effects, and persistence errors for reviewer actions. A price set while approving marks the run's suggestion `confirmed`.
