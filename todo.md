# Todo

## Confirmed Decisions
- **Unkatalogisiert boxes (storage #1125):** stubs are `boxes` rows with a `U-` prefix (no flag column); contents = `Notes` (a sentence or two); they only sit on shelves and never hold items; resolve = delete. Feature key stays `stubs`.
- **Entnahme reasons:** optional, fixed list (`models/removal-reason.ts`), "Falsch erfasst" deletes only that instance — linked items are never deleted. Reasons do **not** affect the ERP for now, but may later — keep the stable keys in event Meta so a future ERP mapping can use them.
- **Shopware:** direct-to-Shopware via the Admin API, create-if-missing, absolute stock. Only refs with `Shopartikel=1` **and** an approved run are published. Ref → parent product; each instance (`itemUUID` axis, plus `Zustand`) → variant. Langtext → properties, `filterable` only for spec-contract keys. Categories are linked to existing shop categories, never created. Runbook: `docs/detailed/shopware.md`; open work: item 54.
- **ERP export approval gate:** Only approved items may be exported/synced to the ERP — exporting unreviewed items is too dangerous. Enforced as a single choke point in `stageItemsExport` for `erp` mode (covers `/api/sync/erp`, `/api/export/items?mode=erp`, `/api/export/data?mode=erp`) plus an early filter in `sync-erp`. Configurable via `ERP_SYNC_REQUIRE_APPROVAL` (default `true`); backup-mode exports are unaffected.
- **Nightly ERP sync scope:** Syncs only `item_refs` where any instance `UpdatedAt > LastSyncedAt` (or never synced). `LastSyncedAt` lives on `item_refs` (Artikel_Nummer level). Relocation-only instance changes will trigger a sync in v1 — accepted trade-off.
- **Item list conditional column:** A single date column slot appears only when sorting by `entryDate`, `lastSynced`, or `agenticLastRun`, showing the relevant date. Other sort keys show no date column.
- **Database:** PostgreSQL via `pg` (node-postgres). `DATABASE_URL` is required — no SQLite fallback. Local dev: Docker Compose Postgres service. Production: existing Postgres server, add a `mediator` database.
- **Multi-instance safety:** every queue is claimed with `FOR UPDATE SKIP LOCKED` (caveats in `docs/ARCHITECTURE.md`).
- **CO₂ recovery potential:** Label-based scoring (`irrelevant / low / medium / high`) replaces the old ADEME kg estimate. Formula: `score = E_new × (quality / 5)`; thresholds in `contracts/impact/co2.json` (v2). Quality assessment will be refined with longevity questions to sharpen the signal.
- **Batch run conflicts:** when an agentic run is already in progress, new start requests should be ignored (no parallel start via repeated triggers).
- **Qty=0 item visibility:** items with zero quantity should remain accessible only through explicit navigation (e.g., direct/scan/detail path), not broad default lists. A clear distinction between removed and deleted items has yet to be made.
- **Shop export rule:** `shop=true` is part of review outcome and only valid for approved reviews. When accepting 'in den Shop stellen?' during review, both `shopartikel` and `veröffentlicht_status` must be set.
- **Transcripts** are stored as JSON (`agentic-transcript.json`); the viewer should be complete, separated by step/source, and collapsible.

---

## Priority 1 — Bugs & Active Work
0u2. **Correct wrongly owned items on zuerich.repair (docs-infra #1130).** Items recorded by revamp-it admins may carry Zürich.Repair as `TenantId`. Confirm with `/api/whoami` as that user, decide which items move, then fix `TenantId` on the devices **and** their parts, relations and articles (`ContributedByTenant`) once.

0u3. **zuerich.repair feedback (2026-12-28), still open (customer page done in ui #1131):** (Einzelteile tree done in item-lifecycle #1133) **Check** that the live `quality/group-210.json` uses the question ids `part_condition` and `part_fru`: part search, customer page and tree read them by id. Port counts per type; explain in the UI that a box goes on a shelf, not on a site. Catalogue content (erfassung-configs): "Abdeckung 1–3" + "Zugang zu …", "Display", "Anderes siehe Anmerkungen", step "6 Extras", "Weitere Bezeichnungen" on laptops.

0v. **Deploy the installation-files move (docs-infra #1119).** Both hosts need `./branding` from their erfassung-configs branch next to the compose files *before* the first deploy of this version, else they get the neutral landing page and no login images. zuerich.repair: pull the `zuerich-repair` branch (new catalogue, `catalogue/features.json` with `inventory: false`, branding, landing routing), then `docker compose up -d`. revamp: put `branding/` from the `revamp` branch into the deploy dir, then deploy; recreate `authentik-server authentik-worker` once if the login images are missing.

0w. **Auto "Prüfen" for the review backlog (follow-up to agentic #1110).** Validate-only now settles clear items and escalates unclear ones, but only when someone clicks "Prüfen". Letting the self-heal sweep (`AUTO_REVIEW`) do this for non-stale review items needs a **persisted** per-item attempt counter (e.g. `AutoFixAttempts`, max 1–2), since the in-memory cooldown resets on restart and an item whose sources lack the data would loop. Items at the cap = "really needs a person" and could be listed separately in the review UI.

0w. **Run the Artikelnummer reconcile in prod (item-lifecycle #1117).** After deploying, run `npm run artikelnummer:reconcile` (dry run; in the container `node dist/backend/cli/reconcile-artikelnummern.js`), check the ⚠ lines (field conflicts, a KI run kept from the unpadded ref, orphaned Shopware products), then `-- --apply`. Afterwards delete the reported orphaned Shopware products in the shop and re-check the flagged refs. Until it has run, editing a still-unpadded ref saves it under the padded number as a new ref, so don't wait long.
0v. **Clean up items wrongly approved by validate-only (agentic #1109).** Before the fix, "Prüfen" and the enrol triage set `approved` regardless of findings. Find them with `SELECT "Artikel_Nummer" FROM agentic_runs WHERE "Status"='approved' AND "ReviewedBy"='triage'` and run "Prüfen" again on them (after deploy) so the gate re-decides `auto_approved` vs `review`.

- **Cockpit counts include ref-only runs (agentic #1083 follow-up).** The feeder no longer auto-runs refs without an instance, but the cockpit's notStarted/waiting tiles still count them, and runs already `queued` before #1081 must be demoted once by SQL (`queued` + no `items` row → `notStarted`). Consider an "ohne Instanz" split in the cockpit so the backlog shows real work.
- **Item gallery: read-only shopbilder images (media #1080).** The detail gallery now lists WebDAV `shopbilder` files, but (a) they count toward the 3-slot upload limit, so ERP items with 3+ shop images can't get uploads, and (b) "remove" is offered on them and silently does nothing (the server deletes from staging only). Mark the assets read-only in the payload (e.g. `{src, readOnly}`), hide remove for them, and count only staging uploads toward the slots.

- ✅ **FIXED (agentic #1036): bulk "Prüfen" (validate-only) jobs silently stalled.** Root cause was neither hypothesis below but a third: validate-only needs **no search query**, yet `restartAgenticRun` and the dispatcher both guarded on `missing-search-query` before checking `validateOnly`, so a query-less item was declined/failed and never ran. Both guards now skip the requirement for validate-only (stored query preserved when present). Remaining, separate: (1) a validate-only re-check that legitimately stays `review` shows **no visible change** + no live refresh → the live-refresh UX (todo #137); add a "zuletzt geprüft" signal there. (2) the in-memory `pendingValidateOnly`/`pendingSkipSearch`/`pendingRework` markers (`backend/agentic/index.ts` ~line 124) are still lost on a worker restart between enqueue and dispatch → persist them on the run row (todo #49).

- ✅ **FIXED at the root (agentic #1037): spec lists render run-together.** Not a join bug — traced the whole path and our code never joins spec values with `''` (arrays preserved as JSON; serializers join with `\n`). The no-delimiter run-on is the *model* concatenating a multi-value spec into one string; the extract prompt only *allowed* arrays, now it *requires* them for multi-value fields (with the exact anti-pattern). **Remaining:** existing stored run-ons can't be auto-split (no delimiter to split on) → fix by re-extraction via the cockpit cohort-rework lever. If run-ons persist in *new* runs after the prompt change, revisit (may need a stronger schema signal or a list-typed field in the spec contract).

- **Contract download→upload round-trip bakes group questions into a subcategory.** `GET /api/contracts/quality/<code>` returns the *merged* contract (`group-<haupt>` + own, `registry.getQualityContract`), and the admin download in `TaxonomyAdminPage` uses it, so re-uploading writes the group's questions into the subcategory's own overlay file (later group edits stop applying there). `group-*` contracts can't be downloaded at all (`parseInt('group-20')` → NaN). No shipped `group-*` file exists yet, so it's latent. Fix with a raw-file admin read (also the base for the contract editor, P2).
- **Re-audit `docs/user/6_Artikel.md` against the current UI.** Written against the app before the Einzelteile page and tenancy. The merge corrected the known stale parts (tab overview, quality rule, section 8); field tables and edit boundaries in sections 3–4 and 6–7 were not rechecked.

- **In-device parts show a stale device name as Lagerort.** `catalog-spare-part.ts` (3 INSERTs) copies the parent's `Bezeichnung || Artikelbeschreibung` into `items."Location"`; `LocationTag` and `LOCATION_WITH_BOX_FALLBACK` prefer that string, so renaming the device leaves the old name on its parts (intake's `in-device-components.ts` already writes NULL). Plan: write NULL, derive `ParentItemUUID`/`ParentLabel` via the `Zerlegt_aus` join in the read queries, show "in ‹Gerät›" in `LocationTag`, clean up existing rows in a new migration (`backend/migrations/`). **Related:** shelf drift (bulk move, box move) was fixed in storage #1106 and backfilled by migration `0002`; deriving `Location` from `boxes."LocationId"` instead of caching it is still the cleaner end state, but ERP export, Shopware payload and `itemGrouping` read the column.

0z5. **Intake asks RAM / storage despite the scan — ROOT-CAUSED; backend done, image fix handed off.**
  Root cause (intake #915): the netboot image's `build_scan_payload` (in `common.sh`, separate repo) reads
  disk `sizeGb` from `smartctl` `.user_capacity.bytes` — an **ATA/SATA-only** field, **empty for NVMe** and
  on smartctl open-fail — so `sizeGb:0` on modern NVMe laptops → `storageSize` signal null → `storage_gb`
  asked. The backend resolver and `phase1.sh` are both correct for a well-formed scan (verified). RAM
  (`/proc/meminfo`) already resolved; storage was the visible offender.
  - ⏳ **Image repo (handed off):** patch `build_scan_payload` to source `sizeGb` from `lsblk -bdno SIZE`
    (bytes → GB); keep smartctl for identity only. This is the change that actually stops the storage prompt.
  - ⏳ **Optional image-side:** render the response's `detectedSpecs` as a read-only banner in `phase1.sh`.
  - **Follow-ups:** broaden `driveTypeLabel` tolerance for exotic `type` strings (`sata`/`""`); a per-run
    scan-quality metric off `unresolvedAutoFill`.

0z6. **Intake enrichment should key on `sku`, not the DMI product name.** `dmidecode -s system-product-name`
  returns generic junk on many HP/Lenovo laptops ("HP Notebook", "20XW"); the scan also captures `sku`
  (system-sku-number), which HP/Dell use as a full commercial identifier. When the agentic model-name
  enrichment runs, prefer `sku` as the lookup key over the product name. Separate from 0z5.

0z9. **Search: surface `relaxed: true` in the UI.** Since ui #958 `/api/search` returns weaker matches
  (below the 50 % token rule) instead of nothing and flags them `relaxed`. The ~8 frontend consumers
  (`Header`, `RefSearchInput`, `ItemMatchSelection`, `useSimilarItems`, `ArtikelNummerLookupStep`, …) ignore
  the flag; a small "keine genauen Treffer — ähnliche Ergebnisse" hint would tell the operator why the list
  looks loose.

0z8. **Intake: verify Phase-2 attachments reach the server.** Operator report (with intake #957): "attachments
  don't land on the server" for an Intel NUC. Not reproduced backend-side — the upload handler emits a
  `[media-audit]` line (start/success/error) for every `POST /api/items/SN:…/external-docs/<dir>`, and the
  device's server log showed none, so the request most likely never arrived (flow stalled at `select_ref`
  with 0 candidates — fixed in #957 — or a station-side upload failure). Next: re-run an intake on that
  device and grep the server log for `[media-audit]` + the serial; if absent, debug `phase2.sh` on the image.

0z7. **Add a CI JSON-lint over `contracts/`.** The invalid-JSON bug in `quality/201.json` (intake #914) was
  invisible because both contract loaders swallow parse errors and return `null`. A cheap `node -e JSON.parse`
  (or `jq empty`) sweep over `contracts/**/*.json` in CI would catch the next one at commit time.

0z4. **AI runs: failure-aware queue** (last open phase of the AI-runs optimization; phases 1a/1b/3/4 shipped as agentic #915–918).
  Goal: when runs start failing, the queue slows down and re-queues instead of failing terminally; unchanged while healthy.
  Draft mechanism: classify failures (`infra`/`transient`/`permanent`), a DB-computed health window, a CLOSED/HALF-OPEN/OPEN
  throttle, bounded re-queue (RetryCount ceiling + `NextRetryAt` backoff, already honoured by the claim query) and a global
  re-queue rate cap (what the #913 incident lacked). Today three queue paths fail runs with only a `LastError` code and no item
  event: `missing-search-query`, `stale-run-auto-cancelled`, `over-cap-cancelled` — infra decisions that look like real failures.
  **Decide first:** full breaker vs bounded-requeue-only vs keep-terminal with infra re-queue only; should over-cap runs re-queue
  instead of failing; where to keep a transition trail (events vs table vs transcript).
  Full design history: `docs/PLANNING_ai_runs_optimization.md` in git history (removed 2026-10-27).

0z5. **`npm test` harness is broken: `it.each is not a function`.** `scripts/run-tests.js` + `test/harness.js` run test files through a custom harness that lacks `it.each` (used by `forward-agentic-trigger.test.ts`, `prompt-template-composition.test.ts`), so `npm test` aborts; `npx jest -c jest.config.cjs` runs the full suite fine. Either add `each` to the harness or point `npm test` at Jest. (It was previously masked by a Sass prebuild failure, fixed in ui #1071.)

0z3. **Intake netboot image / station TUI emits a duplicated brand in `model`.** The scan reports `vendor="HP"` with the brand also embedded (sometimes doubled) inside `model` (e.g. `model="HP HP ProBook 470 G4"`), and the external station TUI further combines the echoed `vendor`+`model` when pre-filling the new-ref form. The backend deliberately no longer masks this (see 0z2) — fix it at the source: the netboot intake image should emit a clean `model` (brand once, or brand-free with `vendor` separate), and the TUI should stop concatenating `vendor` into the pre-filled `Kurzbeschreibung`. Contract: [`intake-image.http`](docs/detailed/intake-image.http).

0r. **Ersatzteile: "Hinzufügen" popup needs a close-on-backdrop-click escape for accessibility** — the new portal dialog closes on backdrop click already; verify with screen reader that `aria-modal` and focus-trap work correctly.

0u. **Assembly contract: multipleAllowed full UI.** The `multipleAllowed` flag on assembly parts (RAM, storage) is supported in the data model and ZubehoerCard shows a "+ weiteres" button when one is cataloged, but the multi-instance slot list (showing each linked instance separately) is not yet implemented. *Folds into Phase 6 (Einzelteile rows list each in-device instance).*
0v2. **Run `scripts/normalize-category-values.js` against production once (op step).** The read-side casts (agentic #906) now tolerate float-formatted category strings like `"201.0"`, but the legacy TEXT values are still non-canonical in the DB. Run the one-time cleanup on prod (`DATABASE_URL=… node scripts/normalize-category-values.js`) to canonicalize them; idempotent and safe to re-run.
0v3. **Seed category `guidance[]` for remaining subcategories.** The spec-contract `guidance[]` field (agentic #908) injects per-category prompt snippets into extraction + supervisor; only `201.json` (laptops) is seeded so far. Collect the recurring LLM mistakes per subcategory (e.g. HDD/monitor dimensions, server form factors) from operators/review history and add snippets to the other `contracts/specs/*.json`. No `version` bump needed (guidance is advisory). Consider promoting "do not mention X"-style suppression to a hard supervisor gate if prompt guidance proves leaky.
0w. **keyboard_layout specQuestion in keyboard slot.** Architecture supports `specQuestion` wiring for inline answers (e.g., keyboard layout in the keyboard slot), but the frontend ZubehoerCard does not yet render `specQuestion` inline — only the primary `question` is shown.

0m. **Ersatzteile Entnehmen: add "direkt verkaufen" path.** Currently Entnehmen always requires a Behälter-ID (storage location). When a spare part is sold immediately, no storage location is needed — instead the quantity should go to 0. UI change: show "Wird der Artikel eingelagert?" prompt in the Entnehmen flow; "Ja" → existing relocate flow; "Nein" → set Qty=0, no location required.
0n. **Ersatzteile: instance reference re-linking.** When a spare part instance is created via Hinzufügen but linked to the wrong item reference (wrong Artikelnummer), there's no way to re-link the instance to the correct reference without deleting it. Implement a "Referenz ändern" option in the Zerlegen slot (visible post-cataloging, before/after removal). *Folds into Phase 6 ("Artikel verknüpfen/ändern" on the Einzelteile right panel).*

0p. **Known test coverage gaps (from doc/test comparison):**
  - `restart-review-metadata.test.ts` covers 3 of 4 restart truth-table cases from `review-flow.md`; case 3 (`review` provided + `replaceReviewMetadata=true`) is not tested.
  - Categorizer `__locked` field behavior (`item-flow.md`: "Locked fields are preserved and not overwritten") is asserted nowhere in the test suite; only appears as fixture setup data.
  - `backend/actions/agentic-delete.ts` HTTP handler still has no direct test; the underlying `deleteAgenticRun` service is now covered by `test/agentic-delete-reset.test.ts` (reset clears SearchQuery; not-started decline).

0q. **Ladder pricing follow-ups (agentic #1116).** (a) Watch the first weeks: how often runs end `no_ladder` (subcategory has < 3 confirmed price levels) and how often operators override the suggestion (`PriceSuggestionAccepted` meta `overridden`). (b) PR 2: auto-apply a suggestion when the trust rule holds (equal item or tight neighbours, low override rate). (c) Optional second placement call with a shuffled ladder to catch position bias. (d) `item-flow.test.ts` integration suite is fully commented out, so `loadPriceLadder` wiring in `runItemFlow` is only covered by type-checking plus the stage unit tests. (e) The bulk "Preis vorschlagen" queue is in-process; a restart drops queued suggestions (just click again). (f) Self-heal / contract rework turns human `approved` runs into `auto_approved` (133 items on 2026-12-23), losing the "a person checked this" signal; ladder pricing now reads the `AgenticReviewApproved` event instead (agentic #1120). Check other readers of `Status = 'approved'` and decide whether re-runs should keep `approved`.

0j. **Set PRINTER_QUEUE_MARKETING env var for A4 marketing sheets.** Without it, marketing sheet print jobs fall back to `PRINTER_QUEUE`. Operators should configure this to target the A4 printer.

1c. **Investigate remaining tester-reported bugs (need runtime testing):**
   - "ki erfassung indefinite" — agentic capture stuck; stale-run recovery now reliably clears stuck RUNNING runs (fire-and-forget race fixed); auto-retry re-queues after backoff. If still stuck, check model service callback.
   - "bearbeiten fehler, KI-Status nicht angezeigt" — `save-item.ts` silently sets `agentic = null` on fetch error; check if `getAgenticRun` errors after migration
   - "list button broken" — unclear; may self-resolve now that box-detail is fixed
   - "artikel dupliziert nach umlagern" — likely stale frontend state; may self-resolve with box-detail fix (box item list can now reload after move)

2. **Fix agentic runs for references.** Agentic runs are broken for reference items. Runs can be started and run but immediately fall back to not started
   - **Investigation (needs runtime repro):** Traced start (`startAgenticRun` → `hasAgenticReference`), dispatch (`claimQueuedAgenticRuns` — no `items` JOIN, so reference-only rows *are* claimable), status read (`getAgenticStatus` → `getAgenticRun` by `Artikel_Nummer`), and list display (`listItemReferencesWithFilters`, `LEFT JOIN agentic_runs ... COALESCE(i."Artikel_Nummer", r."Artikel_Nummer")`). All handle a **numeric** `Artikel_Nummer` reference correctly on static reading — the "fall back to notStarted" is a display artifact of `COALESCE(ar."Status",'notStarted')` when the run-row JOIN misses. Suspected residual cases: (a) references with a **non-numeric / specially-formatted** `Artikel_Nummer` (e.g. created via `catalog-spare-part`/`remove-from-device`), or (b) already largely resolved by the #876 SearchQuery-reset / numeric-guard fixes and this entry is stale. Next step: reproduce against a real reference item and capture the exact id passed by the frontend + the `agentic_runs."Artikel_Nummer"` actually written.

<!-- Not clarified:
 5. **Refine QR relocation flow.** Relocation still has edge-case issues in scan handoff/navigation. Moving an item to a box should behave consistently from both the box and item perspectives. Multi-scan and scan-until will be added in future iterations. **Goal:** stabilize intent and return-flow boundaries with targeted fixes, strong validation, and meaningful try/catch + logging at transition points. 

6. **Fix multi-scan item relocation bug.** Scanning multiple items during relocation causes state conflicts or navigation problems. **Goal:** ensure reliable scan-based workflows with proper state management and error recovery.
 -->

7. **Transcript viewer UI.** Persistence is JSON now (`backend/agentic/flow/transcript.ts`); restructure the viewer to be collapsible and separated by step/source.

---

## Priority 2 — Intake station (deferred v2 items)

- **Components: manual "add unidentified" UI.** Backend deletion/graduation paths exist and
  intake auto-creates in-device components, but there is no explicit operator entry point in
  Zerlegen to add an unidentified (reference-less) component by hand. See
  [`docs/detailed/component-lifecycle.md`](docs/detailed/component-lifecycle.md).
- **Components: contract signal for parent→Ersatzteil.** `remove-from-device` honors
  `markParentAsSpare` but nothing yet supplies it from a contract/Auftrag — decide whether it is
  a parent field or an operator toggle at Zerlegung and wire it. The API never auto-marks without
  the flag.
- **Components: sever `Zerlegt_aus` link on sale/stock-removal.** The provenance link is kept
  after graduation; severing it when the extracted item is sold + stock-removed is deferred.
- **Components: verify intake image can read per-drive serials.** The serial (with `wwn`/`model`
  fallback) is the identity/report key; confirm the netboot image reads it for every drive type
  on the bench (some USB bridges hide it). Contract: [`intake-image.http`](docs/detailed/intake-image.http).
  Note: MAC-keyed uploads work as the serial-less fallback and now surface in the UI/serve too
  (media #915 upload, #916 fallback-chain listing) — a drive with no readable serial and
  machine-level/orphan wipe reports upload under `MAC:<mac>` and appear on the machine item.
- **Intake: scan.txt augmentation of agentic extraction.** When `/complete` fires, if `items.SerialNumber` is set, look for Phase 2 test result files in `{intake-scans mountPath}/{serial}/` and prepend a summarized block (≤2000 chars) to the extraction prompt. Requires modifying `backend/agentic/flow/item-flow-extraction.ts`.
- **Intake: operator notification on completion.** Notify the operator (push notification or TUI display) when a device finishes the full pipeline (quality done + agentic run queued).
- **Intake: InstanceSpecs sync.** When a quality answer drives a spec change on a ref-sharing instance, propagate to all instances sharing the same Artikelnummer (pre-existing open question for the quality review flow too). Note: operators can now manually correct/add/delete a single instance's specs via the "Instanz bearbeiten" card (`PATCH /api/items/:id/instance` `InstanceSpecs`, full-replace — item-lifecycle #911); this edit is per-instance only and does not propagate.
---

## Priority 2 — Feature Improvements

- **Try the webcam capture with the real packing-desk webcam (storage #1126).** Only tested with Chromium's fake camera; check the camera picker shows the USB webcam with a readable name, and the photo is sharp enough to read box contents.
- **Unkatalogisiert follow-ups (storage #1125).** (1) Print a U- label on the real Brother 62×100 roll before the move: the contents block (max. 5 lines, 10 pt) was only checked in headless Chromium. (2) Later: catalogue straight from a U- box (create a `B-` box, move the newly catalogued items in, delete the U- box).
- **Measurement completeness — follow-ups (item-lifecycle #1108).** The list "Maße" filter + `models/measurements.ts` rule shipped. Possible next steps, only if the filter+export routine proves insufficient: a "Maße fehlen — jetzt erfassen" prompt on item scan (like the Inventur prompt, storage #1105); a measured-vs-AI source marker (AI values are trusted for now); block Shopware publish without a weight (shipping needs it); a stats tile for % measured.
- **Entnehmen reasons — slices 2/3 (slice 1 shipped, item-lifecycle #1093).** Reasons (`models/removal-reason.ts`, optional, fixed list) are stored in `Removed`/`Deleted` event Meta; "Falsch erfasst" deletes an instance. **Slice 2 (~1 day, additive migration):** persist the latest `RemovalReason`/`RemovedAt` on `items` so the list can filter out-of-stock items by reason and stats can count sold vs. disposed (event Meta is TEXT; `Meta::jsonb` reporting is slow and fragile). **Slice 3 (behaviour):** `verkauft` → revenue/CO₂-saved stats, `verloren` → open a Fundsache. Also absorb todo 0m (Ersatzteile "direkt verkaufen").
- **A failed KI repeat drops an item's approval (agentic #1094).** On completion `result-handler.ts` maps `failed` → `ReviewState=not_required`, so an approved item whose repeat fails is no longer ERP/shop-eligible although its data didn't change. Consider keeping the previous approval when the repeat fails.
- **Menge reduzieren removes one unit per action** (and so one reason per unit). Must be resolved eventually: let the operator enter a quantity (single dialog + bulk), with one reason for the whole quantity; `remove-item` / `bulkRemoveItemStock` decrement by 1 today. The placement-scan "Bestand entfernen" reconciliation also doesn't ask for a reason yet.
- **Agentic: pause dispatch while the LLM provider rejects the API key** (found 2026-12-15, agentic #1092). `provider-health.ts` now detects 401/expired-key failures and the admin page shows a banner, but the dispatcher keeps claiming runs, and each fails to `FAILED`. Gate the dispatcher's claim on `getProviderAuthFailure()` (with a periodic probe call to clear it) so a dead key leaves runs `queued` instead of failing the whole backlog.

59. **Instance pricing / shop tags — live checks on the shop (built 2026-11-05, item-lifecycle #1075).** (a) A variant child PATCHed with `price: null` should fall back to the parent's price — verify in Shopware; (b) do variant children show the parent's `rental` tag in the storefront, or must tags be written to the children too? (c) after deploy, run an admin re-sync of all shop refs so existing products get variant prices + tags. (d) Agentic pricing stage: when reworked, target the base price (like-new refurb), see todo 0p.

- **Live refresh of the item tab when data changes (esp. after a KI run)** (also the item list: bulk KI groups starten/wiederholen/stoppen from the list's status, which goes stale once runs move) (researched 2026-11-02). Today `ItemDetail` loads once and only re-reads agentic status on user actions; there's no polling or push anywhere. Runs execute in the server process (no separate worker), and editing is its own `/edit` route, so a refresh can't overwrite a form. Two options: **(A) polling, ~2 h, frontend only:** while the run is `queued`/`running`, call `refreshAgenticStatus` every ~5 s; on the switch to a final state, run `load({ showSpinner: false })`. The list does the same with a silent `loadItems` while any visible row is active. **(B) push via SSE, ~1 day:** an in-process `EventEmitter` fired from `handleAgenticResult`, the dispatch status changes and `save-item`, carrying only `{ ItemUUID, Artikel_Nummer, kind }` (clients refetch through the normal tenant-guarded endpoints, so nothing leaks), plus `GET /api/events` with keep-alive pings and `X-Accel-Buffering: no` for the proxy, and a `useItemEvents` hook in `ItemDetail`/`ItemListPage`. B also catches edits by other users. Recommendation: A now, B when multi-user edits matter. Either way, don't refresh mid review-wizard; show a "Neue Daten — neu laden" hint instead.
- **Item list: data-quality column** (researched 2026-11-02, ~½ day). `computeReferenceFindings` + `computeReferenceDataQuality` are pure and only need `Artikelbeschreibung`/`Kurzbeschreibung`/`Langtext`/`Unterkategorien_A` (already in the list rows) + `agentic_runs."SpecContractVersion"` (add to both list SELECTs in `db.ts`). Compute in `list-items.ts`, memoized per `Artikel_Nummer` (a group shares one ref; contracts are cached), return `{grade,label}` only; add a column + `dataQuality` sort key in `ItemList`/`ItemListPage`. Nice extra: a grade histogram chip above the list for the overview. Stays on-read (L10 slice 2 = persisting is still open).
- **In-app contract editor** (researched 2026-11-02, ~1–2 days). Backend mostly exists (`admin-contracts.ts`: validated PUT to the overlay, DELETE = revert, cache clear; needs `CONTRACTS_OVERLAY_DIR`). Missing: (1) a raw-read admin endpoint (see the P1 bug on the merged quality GET) that also reports shipped-vs-overlay; (2) PUT/GET for `standards.json` (now operator-facing via `exclusions`, #1041) and `impact/co2.json`, which the type regex excludes; (3) a modal in `TaxonomyAdminPage` replacing download/upload: JSON textarea (or CodeMirror 6 if wanted — no editor lib bundled today) with server validation errors shown inline, "Auf Standard zurücksetzen" via DELETE, and a create-from-template for codes without a contract. Optional later: form editor per contract type, history/diff of overlay versions.

- **Spec *value* unification — L11 (operator report 2026-11-04).** ✅ **Slice 2 shipped (agentic #1038):** deterministic unit/number normalization `normalizeSpecValueFormat` (decimal comma→dot between digits; glued/hyphenated known-unit→space+canonical casing; whitespace collapse), field-agnostic, wired via `canonicalizeSpecValue`/`canonicalizeSpecValuesRecord`. `3.5 Zoll`/`3,5 Zoll`/`3.5-Zoll`/`3.5Zoll` → `3.5 Zoll`; model numbers untouched. **Remaining:** (a) grow the per-field controlled vocabulary (slice-1 style) beyond `Anschlüsse`/`Speichertyp`; (b) an off-vocabulary *finding* for values that aren't known variants (so the cockpit surfaces them); (c) apply normalization on manual item edits too (currently agentic-flow only); (d) existing stored values unify only on re-extraction. Part of #50 L11.
- ✅ **SHIPPED (agentic #1039): review notes → self-heal correction run.** Chosen shape: reuse review notes (no new field/UI) + self-heal consumes them. Rejecting in the review wizard with a note (which already folds in the before→after diff) leaves the item `rejected` with `LastReviewNotes`; `sweepCorrectionNotes` (gated AUTO_REWORK, prioritised, cooldown-guarded) re-runs it carrying the note as extraction guidance via `pendingReviewNotes` → dispatcher `review.notes`. Self-limiting (run leaves `rejected`). **Remaining:** `pendingReviewNotes` is in-memory (todo #49 persistence); a manual "correct now" button + surfacing the rejected-with-notes backlog in the cockpit preview; needs AUTO_REWORK + idle dispatcher to act.
- **AI tab sub-tab group is unclear — reconsider (operator feedback 2026-11-04).** The Status · Zu prüfen · Änderungen · Transkript sub-tabs (ui #1048) don't read as an obvious grouping — it's not clear what they're dividing or why. Options: clearer labels, flatten back to a single scroll with headings, or fold the run-detail into the cockpit's run-detail destination (the deferred KI-Runs run-detail view) and shrink the tab to a summary card that links there. Decide after the cockpit's run-detail destination exists so we don't design it twice.
- **Instances / reconciliation back into scope (operator 2026-11-04).** The reference-side quality loop now has a surface (the cockpit); time to bring the **instance** agentic flow + reconciliation object into active planning (`docs/plans/instance-flow.md` / `PLANNING_ai_data_quality.md` Pillar E, todo #53). Open: an instance lens in the cockpit (status/findings for `scope=instance` runs), instance-spec contracts + measured-signal binding, the reconcile step comparing measured intake evidence ↔ reference, operator-approved ref rework as an output. Big; needs its own planning pass — flag it as the next major track after the ref-side cockpit settles.

- **Item list: spec filters per subcategory** (deferred from ui #1002). Once one subcategory is chosen, offer selects for its filterable spec fields (`registry.getFilterableSpecKeys()` / spec contracts) with the values present in the loaded items. Needs its own filter state, persistence and neighbor-navigation support; keep it to "select per field", no ranges.

**Parts catalogue Phase 6 (planned 2026-10-20, [plan §11](docs/PLANNING_PARTS_CATALOGUE.md)):** steps 6a–6f — ✅ 6a stable part IDs `C-<root Art>-<sub>-<####>` (graduation without re-key, #991); ✅ 6b contract fields + validator + shared question selector + slot scoring (#993); ✅ 6c slot-answer PATCH + carry-over on full save (#994); ✅ 6d–6f Einzelteile page, specs at creation, catalogue content (#996) — **open: browser walkthrough with the testers**; `askOnCreate`/`steps`/`refinedBy` + validator + shared question selector, slot scoring change (unassessed slots excluded), answer-merge PATCH + slot carry-over on full save, article specs at creation (warning only), Einzelteile page + Zubehör split (retires Zerlegen card + modal level stack, refurbishment parity first), catalogue content drafts. Team: work steps (F1), `refinedBy` + weights (F2, part of C1).
- **Intake disks → assembly slot.** Intake keys scanned components by device name (`nvme0n1`, `sda`), which matches no assembly slot key, so those parts get the `0` subcategory segment in their ID (`C-104523-0-0001`) and resolve no effective subcategory (no contracts). Map scan kind/bus to a slot (e.g. NVMe → `m2_1`, SATA → `drive_25_1`, refurbishment `storage`) at sync time. (#991)

**Style update (975) — follow-ups:**
- Check the new palette on the screens that looked bad (intake station, warehouse monitors); if wide-gamut screens still look loud, add a `@media (color-gamut: p3)` block lowering chroma further.
- ✅ ~~Field density in item tabs~~ — `DetailRows` (977). Still old layout: ZubehoerCard tables, stock table, `AgenticSnapshotsPanel` diff (`.responsive-row` rules can go once that moves over).
- `LoadingPage` rainbow emoji colours are still saturated hardcoded hex (left as-is: playful loader).
- Inline `style={{}}` colours in `PrinterQueuesCard`, `ZubehoerCard`, `SparepartSlotPopup` etc. follow the theme via alias tokens (`--color-error`, `--border`, …); move them into classes when those files are touched.

**Per-user item marking (step 779) — deferred items:**
- Bulk mark action in `BulkItemActionBar` not yet added.
- Note text not shown as tooltip on the star icon in the list — keep as tab-only for now.

21. **Box images tab empty for shelves.** Shelf boxes (`S-*`) are not `isBoxRelocatable`, so the images tab renders nothing. Revisit when shelf photo support is defined.

8. **Ensure shelf weight and item count are calculated correctly.** Current totals are incomplete or inaccurate. Aggregation should cover both nested boxes and loose items. **Goal:** align aggregation logic across backend/frontend models while reusing existing summary helpers.

9. **Agentic run substatus tracking.** Show substatus within a run (search → categorization → extraction) so the user can see where a run currently is.

10. **Agentic run: don't discard partial data on field failure.** When one field fails, persist the remaining gathered information and the search state rather than ditching everything. **Goal:** reduce re-work on partial failures.

11. **Agentic: assure category then start extraction with review info.** Enforce category confirmation before starting extraction and pass review context into the flow.

13. **Filter and sort boxes/shelves.** Add filter options (boxes only / shelves only, location dropdown) and sorting to the box/shelf list.

15. **Support text search fallback for relocate item/box (label search).** QR-only flows are brittle when labels/scans fail. Reuse existing search endpoints and add a low-overhead fallback without building a parallel relocation system. **Item → box done:** the relocation dialog finds boxes by name (ui #963); box → shelf is still open.

16. **Enable item-list filtering by box.** Align with box-detail inventory presentation; consider reusing item-list views in box detail instead of maintaining separate inventory render logic. **Goal:** consolidate around reusable list components and reduce UI surface complexity.

17. **Add neighboring box navigation (prev/next).** Mirror existing item navigation patterns using existing sort order. **Goal:** reduce repeated return-to-list navigation during review flows.

18. **Implement transport boxes (T-).** Planning document at `docs/plans/transport-boxes.md`. Phase 1: DB schema (`transports` + `transport_items` tables), models, CRUD + complete/cancel actions, TransportListPage + TransportDetail. Phase 2: creation entry points in BoxDetail/ShelfDetail/BulkActionBar + "Transport ausstehend" badges; pending transport surfaced on item instance view (§8.6). Phase 3: ERP/shop API + reference search + audit export.

19b. **Implement inventory feature (passive cycle).** Planning document at `docs/plans/inventory.md`. **Shipped (storage #1103):** `boxes.LastInventoryDate` stamped by the Einscannen closing checklist (`POST /api/boxes/:id/inventory-complete`, `InventoryCompleted` event) — the checklist effectively is a lightweight `InventoryCheckView`. **Also shipped (storage #1104):** `INVENTORY_CYCLE_DAYS`, derived `InventoryPending` on box list/detail, "Inventur fällig" filter + oldest-check sort (`/boxes?inventur=faellig`). **Also shipped (storage #1105):** Phase 3 passive prompt on box scan (Jetzt prüfen / Später). Remaining Phase 1: `MissingAt` on items, `inventory_sessions` table (may be unnecessary — per-item outcomes are events, completion is one `InventoryCompleted` event). Phase 2 is covered by the Einscannen loop + checklist except **Menge count inputs** (bulk items still decrement by 1). Phase 4: missing items view, `InventoryFound` flow, session export. Active Inventory Day (UC-1) is deferred — not part of current scope.
   - **Note (storage #885):** A lightweight reconciliation *exit route* now exists on the placement scan flow (`PlacementScanView`): finishing a box scan surfaces unscanned recorded items and lets the operator remove their stock or clear their location. This is distinct from the full passive-cycle verification feature above (no sessions/`MissingAt`/passive triggers) but covers the "remove items that no longer exist" need for the scan-into-box workflow.

45. **Spec contracts: targeted enrich button in ItemKiTab.** When an item has missing required spec fields (visible as empty Langtext rows), add a "Gezielt anreichern" button in the KI tab that starts an agentic run pre-seeded with the missing field names as missingSpecFields. Requires fetching the spec contract client-side and computing the gap against the current Langtext.
47. **Spec pipeline: cpu persistence.** Intake `cpu` field is currently used only to pre-fill quality questions. Persisting it (e.g. to `items.InstanceSpecs`) would enable `Prozessor` coalescing from intake in `buildSpecContext`. Deferred from the contract-informed pipeline implementation. (Note: variant-key canonicalization now folds `CPU`→`Prozessor` in extraction/Langtext — agentic changelog #889 — but intake-value coalescing still needs the persisted field.)
48. **Review Step 3: ambiguous fields display.** The backend now computes `ambiguousFields` in `buildSpecContext` and threads them to the pipeline, but the review modal currently shows only the item's Langtext value as `currentValue` with `intakeValue` from `InstanceSpecs`. The conflict detection in the modal is client-side — verify it surfaces correctly once real intake conflict data is available.

49. **Persist skipSearch (and future rework mode) on `agentic_runs`.** The flag currently rides an in-memory `pendingSkipSearch` Set (`backend/agentic/index.ts`), lost on server restart and not restored by stale-resume/idle-fill. Add a `SkipSearch` column written at enqueue and read at dispatch so it survives restart; this column also becomes the backbone for the rework mechanism (#50). Deferred from agentic changelog #890 to keep that change reviewable.

50. **Rework mechanism / review-by-exception.** — Working plan is now [`docs/PLANNING_agentic_levers.md`](docs/PLANNING_agentic_levers.md) (levers on the *existing* pipeline). [`docs/PLANNING_ai_data_quality.md`](docs/PLANNING_ai_data_quality.md) is the retained **target/north-star** (+ the `review-by-exception` artifact). Concept ancestor `PLANNING_rework_feature.md` superseded (instance-flow lives on as the active design in [`docs/plans/instance-flow.md`](docs/plans/instance-flow.md), todo #53). **Shipped:** L2b — wording step (`flow/item-flow-wording.ts`, agentic #934, unflagged); L3 — auto-approve gated on findings-clean (`isAutoApprovable`, agentic #935); L10 slice 1 — catalogue data-quality grade on read (`backend/agentic/data-quality.ts`, `AgenticRun.CurrentDataQuality` + `DataQualityBadge`, agentic #1009; **weights `DATA_QUALITY_WEIGHTS` are v0 to tune on real items; nothing persisted**). Also shipped L5a — findings actionable: per-finding "Beheben" (field-scoped rework) + "KI Überarbeitung" demoted to a manual fallback (ui #1017). **Next (autonomy ladder):** tune L10 weights on real items, then **L10 slice 2** (persist grade + `recomputeDataQualityUpward` + `onGradeChange`→sweeper) → **L8** standards learn. **L4** slice 1 shipped — sweeper is legible (activity events + `previewContractSweep` dry run, agentic #1010). **Unified self-heal shipped (agentic #1019 stamp + #1020 router):** one sweep, a pure `decideSelfHealAction` entry-point router over BOTH axes — contract staleness (`SpecContractVersion`, needs extraction) and standards staleness (`StandardsVersion`, needs wording) — emitting `skip`/`restamp`/`rework` (targeted extraction)/`reword` (search-free run, wording re-applies house rules)/`rerun` (full search-free run when both stale). Acting path enqueues a `skipSearch` run (supervised — supervision runs on every extraction), stamping both versions so it self-limits; behind `AUTO_REWORK` (default off). **Run verdict shipped (agentic #1022):** `composeRunVerdict` → transient `CurrentVerdict`, a one-line "what happened" summary (status + findings + grade) shown atop the KI tab. **Pending-review self-heal shipped (agentic #1023, `AUTO_REVIEW` default off):** the sweep also re-judges version-stale `review` items through the supervised pipeline (clean → auto-approve, needs `AUTO_APPROVE`; else stay in review); never silently re-stamps a pending item; version-current ones left for the human. **Self-heal preview + admin card shipped (agentic #1024, ui #1045):** `GET /api/admin/agentic-self-heal` → `getSelfHealPreview()` + `AgenticSelfHealCard`. **Starvation fixed (agentic #1026):** the sweep no longer requires `autoFed === 0` (the keep-busy feeder starved it); `POST /api/admin/agentic-self-heal` + "Jetzt ausführen" forces a run. **Main-category spec-contract fallback (agentic #1027):** `getSpecContract` layers `specs/group-<maincat>.json`; draft group proposals in `docs/proposals/spec-contracts/` (activate by moving into `contracts/specs/` + reload). **Sync "run now" (agentic #1028):** `POST /api/admin/agentic-self-heal` runs the sweep synchronously and reports the outcome. **Enrol-time triage / validate-only (agentic #1030):** run-less refs whose existing data is already complete+clean skip the full run (no LLM) via `isValidateOnlyEligible` + the `validateOnly` flow branch; triage routes only, the auto-approve gate still decides. Persisting the `validateOnly` marker (survives restart) is a follow-up. **Manual bulk re-check shipped (ui #1049):** the "Prüfen" bulk action forces an on-demand validate-only re-check via the **restart** endpoint (`/api/item-refs/:nr/agentic/restart`, not create-only `/api/agentic/run`), so review/approved items can be re-judged now instead of waiting for staleness. Remaining L4b: author the group contracts (esp. the mixed categories 30/40/60/80 — need a domain pass); drive the sweep by the L10 grade (needs L10 slice 2); detect a manual content edit (not just a version bump) as a re-judge trigger for pending items; a reserved per-tick budget for self-heal vs new enrichment. **Deferred optimizations:** the lean **wording-only entry** (stored content → wording → standalone supervisor → persist, no re-extraction — needs the supervisor invocation extracted into a callable; avoids a standards-only change re-opening approved items for review), and standards re-word for **contract-less subcategories** (wording relies on the contract's `recognizedSpecFields` to avoid over-stripping, so v1 only touches items with a resolvable contract). Review-UI follow-ups: ✅ **L5b** shipped — wizard stepper + verified-spec collapse (ui #1018; `onFix` deliberately not wired in the wizard — would clobber unsaved edits). Remaining: **L5c** intake-conflict A/B + one-click drop (direct value-set path), then retire the manual button fully. Then **L6** supervisor findings, **L7** exemplar findings (needs `INTAKE_TO_SPEC` replacement). **L11** slice 1 shipped (agentic #1013): deterministic whole-value canonicalization (`canonicalizeSpecValue`, seed vocab for `Anschlüsse`/`Speichertyp`). Remaining L11: compound/multi-token tokenization, an operator-editable vocabulary home (runtime standards file), and an off-vocabulary finding for values that aren't known variants. Harness: `npm run try:wording`.
  - **Review-by-exception delivery (plan §6b), in progress:**
    - ✅ **Session A engine** — deterministic `buildFindings()` + `Finding`/`StandardsContract` model + `contracts/standards.json` (banned phrases) + tests (agentic #929).
    - ✅ **Session A wiring** — `FindingsJson` column on `agentic_runs`; findings computed in `item-flow` + persisted via result-handler + exposed on `getAgenticRun` (agentic #930). **Superseded for display by on-read (#933):** findings are now computed from the item's *current* content in `getAgenticStatus` (`computeReferenceFindings` → transient `CurrentFindings`), so manual edits show immediately and don't get wiped by a re-run; `FindingsJson` stays as a run-time snapshot. ⏳ intake-conflict findings still run-time-only on read.
    - ▶ **Session B** — ✅ shared `FindingsPanel`: "Zu prüfen" shown in the **KI tab** (persistent) + review wizard + per-field markers (ui #931/#932). ⏳ still: verified-collapse (hide unflagged fields), evidence from stored search sources, per-finding bounded-ask interactions (choose-A/B, one-click fix/drop). Note: findings only populate on runs completed after #957 (no backfill).
    - ⏳ **Session C** — supervisor emits judgment findings via `{{SUPERVISOR_REVIEW}}`.
    - ⏳ **Session D** — zero-findings ⇒ auto-approve + per-finding decision logging (dep: Phase 0 contract sanity).
  - ✅ **Phase 1 — manual targeted rework (shipped).** "KI Überarbeitung" reuses the main pipeline to regenerate only operator-selected fields; `applyReworkPartialUpdate` preserves all other fields deterministically; categorizer/pricing skipped; UI is a field-picker + instruction modal in `ItemKiTab`. See agentic changelog #893.
  - ✅ **Phase 2a — deterministic idle contract-audit sweeper (shipped).** `sweepContractRework` in `dispatchQueuedAgenticRuns` runs only while idle and only when `AUTO_REWORK` is on (default off): stale items (stored `SpecContractVersion < current`) are re-stamped if complete, else a targeted rework is enqueued for the missing required fields (decision in `decideContractAuditAction`, no LLM). Self-limiting via the version stamp. See agentic changelog #894.
  - **Phase 2b — LLM standards auditor (planned, not built).** Add the language/style/wording audit as a one-shot LLM call guided by a runtime-editable `contracts/guidelines/standards.json` (read fresh, no redeploy); add a `LastAuditedAt` cursor for periodic re-checks (oldest-first, stamp every audit), a per-window budget cap, and an anti-thrash cap on consecutive auto-reworks per item.
  - **Deferred behavior:** on a rework **failure**, discard the changes and keep the prior `approved` state (today a failed rework lands in `failed` like any run). Resolved policy: reworked items otherwise follow the normal review/auto_approve path, no special-casing.
  - Row-level click-select + right-click on spec rows (nicer selection than the modal checkboxes) remain a follow-up.

51. **Auto-approve follow-ups.** `AUTO_APPROVE` (default off) + `AUTO_APPROVE_MIN_CONFIDENCE` (default 0.8) added (agentic changelog #892). Follow-ups: per-subcategory confidence threshold instead of one global value; optional auto-reject counterpart; a bulk "promote auto_approved → approved" action (currently uses per-item Abschliessen); and extend the KI-queue state filter to select `auto_approved` (aligns with #12 multiselect agent states).

53. **Instance agentic flow (design in progress — `docs/plans/instance-flow.md`).** A per-`ItemUUID`
  flow that consumes intake evidence + `InstanceSpecs` and reconciles the device against its reference,
  emitting an operator-gated **reconciliation object** (never writes `item_refs`; ref changes only via
  operator-approved `rework`). **Re-validated after the "new pipeline" contract work (plan §17):** the
  `scope`-field idea is superseded — reference contracts were redefined around **capabilities**, so the
  revised plan uses a **separate instance-spec contract**; reconcile compares installed-value ↔
  capability; `INTAKE_TO_SPEC` is orphaned. Builds on shipped snapshots (#918)/search-sources (#916)/
  grounding (#917). Revised phasing: (0) stabilize/normalize the capability-oriented reference spec
  contracts; (1′) instance-spec contract + measured-signal binding; (2) instance-scope run history by
  extending `agentic_run_snapshots`; (3) reconcile step; (4) operator actions; (5) KI-Runs list; (6)
  automation. Open questions in the planning doc §13/§17.
  - **KI cockpit (step 5 / Pillar A) — REALIGNED to a control surface, not a list (agentic #1033).** The `/ki` item-list copy (ui #1050) was the wrong read of Pillar A: the cockpit's angle is *aggregate pipeline control*, not per-row browsing. Reverted the `ItemListPage` `variant`; `/ki` now renders `PipelineCockpit`. **Increment 1 shipped — levers strip:** global auto-flags (`AUTO_APPROVE/REWORK/REVIEW`) are runtime-toggleable + persisted (`system_settings`, hydrated at startup, env seeds first boot; `getPipelineCockpit`/`setAgenticFlag`/`hydrateAgenticFlagsFromSettings`, `GET /api/agentic/cockpit` + `POST /api/admin/agentic-flags`), plus auto-dispatch switch, sweep-now, and a queue/self-heal health readout. **Increment 2 shipped (agentic #1034):** pipeline-behaviour **status-distribution chart** + **findings aggregation** — open findings grouped by `type × field × subcategory` from stored `FindingsJson` (`aggregateRunFindings` pure/unit-tested, `getPipelineFindingsAggregate`, `GET /api/agentic/cockpit/findings`), worst-first, each class drillable + a bounded cohort-rework lever (max 25, targeted field rework via restart). **Next:** "systematic → draft a standards rule" (turn a recurring class into a rule proposal, Pillar C) on top of this aggregation; a grade-distribution view (needs L10 slice 2 persist-grade — the aggregate is currently last-run snapshot, not edits-since); "rework all N" with queue-budgeted batching; make thresholds (grade floor/queue cap/cooldown) live levers; a run-detail destination + the KI tab shrinking to a deep-link card.

55b. **Doc-debt: the spec-contract restructure shipped undocumented.** The reference spec contracts were
  redefined around model capabilities (`102.json` gained `RAM-Slots`/`RAM-Kapazität`/`RAM-Typ`;
  `201.json` stripped to Prozessor/Display/Anschlüsse) with no changelog Why (commits "new pipeline" /
  "cleanup and minor contract updates"). They are also **inconsistent** across compute subcategories
  (201 lacks storage/RAM-capability fields 102 has). Document the intent + normalize the shape; note
  that `INTAKE_TO_SPEC` (`ram_gb→RAM`/`storage_gb→Speicher`) is now orphaned for subcats whose contract
  dropped those keys (silent no-op in `buildSpecContext`).

42. **Quality search: `includeQuality` API param.** When set, search also matches against `derived_specs` in `quality_assessments` (Postgres JSON operators). Enables searching "16GB" to find matching Laptops.

44. **Quality assessment: link accessories (charger etc.) during assessment.** Feasibility confirmed — `item_relations` table (RelationType='Zubehör') and full CRUD API already exist. Chargers are separate items (cat 804/805). The assessment step could show an "Zubehör hinzufügen?" picker that creates `item_relations` records on save. No new table needed; add an optional `linked_accessories TEXT` JSON column to `quality_assessments` or just rely on `item_relations`. Effort: medium (new UI step + wiring to existing API).

20. **Enhance partial imports functionality.** Large imports currently fail completely on a single item error. Add granular error reporting and selective retry. **Goal:** make bulk import workflows resilient with clear per-item failure reporting.

22. **Add WebLinks field to ItemRef structure.** Extend ItemRef with structured WebLinks (Manual, Heise, Dell, etc.). **Goal:** standardize reference link storage with clear categorization and UI management.

23. **Normalize badly formatted search queries.** Enforce one canonical normalization boundary; emit concise telemetry. **Goal:** reduce result degradation and retries from malformed queries.

24. **Track total search queries per run.** Persist or compute a per-run count with minimal schema impact and clear log fields.

25. **Event log follow-ups** (core overhaul shipped as ui #1071: debug level, summary events, server-side filters, paging, grouping).
   - **Open:** error acknowledgement inbox (needs `AcknowledgedAt/By` on `events`), CSV export of filtered view, date-range filter, click-to-filter on actor/box cells, index on `events("CreatedAt","Id")` once the table grows.
   - **Still unlogged (deferred):** successful prints (only `PrintFailed` logs), ERP sync, a distinct reference-created event. No history backfill for pre-existing items/boxes.

26. **Inconsistent locationTag display.** Audit and fix locationTag rendering across views so it is displayed consistently. Note: box links in ItemDetail now navigate via the panel shell (Steps 8–9) rather than hard-navigating; other views may still use plain `<Link>` to `/boxes/:id`.

27b. **Stats: more metrics (phase 3) + page follow-ups.** Plan: [`docs/plans/statistics.md`](docs/plans/statistics.md); API (ui #1099) and `/stats` page (ui #1100) shipped. Removal reasons are in (ui #1101). Follow-ups: let tenant admins toggle their own org's public stats (today platform admins only); run the SQL part of `test/stats-api.test.ts` in CI (needs a Postgres service + `TEST_DATABASE_URL`); page: CSV download per chart, custom date range, org picker for platform admins, texture fills for print/forced-colors. External consumers: guide in `docs/detailed/stats-integration.md`; an OpenAPI spec and app tokens for internal metrics only if a real consumer asks.

29. **Declutter "Vorrat" area.** High information density increases user error and navigation time. **Goal:** simplify high-traffic screens incrementally by reusing existing components.

30. **Compact/collapsible flow cleanup for key views.** Target high-impact screens with reversible UI refinements to reduce visual weight on frequent operations.

30b. **Simple mode: make the kept set configurable / server-persisted.** A first cut shipped (ui #897): an "einfacher Modus" toggle in the user-settings dialog strips the UI to a curated essential set via a body CSS class stored in `localStorage`. It uses an opt-out model — new nav items/tabs are hidden by default unless marked `simple-keep`/`keepInSimple`. Follow-ups: let operators choose which surfaces to keep, and/or persist the preference server-side per username so it follows them across devices. Also optional: skip hidden tabs in `DetailTabBar` arrow-key navigation.

31. **Unified shelf view: combined box + loose items via one reusable list model (including Behälter context).** Fragmented shelf views force context switching and duplicate logic. **Goal:** unify rendering through shared list components with explicit aggregation rules.

32. **Add filtered activities view.** Unfiltered activity streams are hard to use for investigation. **Goal:** add focused filters using existing activity data paths.

34. **Round-trip shelf `Color` through box backup export/import.** Shelf colours (storage #960) live in `boxes."Color"` but aren't in `export-items.ts` `boxColumns` / `importer.ts` box field handling / `UPSERT_BOX_SQL`, so a restore into a fresh DB loses them (same-DB re-import keeps them via `COALESCE`).

35. **Revive commented-out item list tests.** `test/item-list-quality.test.ts` and `test/item-list-columns.test.ts` were disabled because jest couldn't resolve the bare `models` alias; the mapper now exists (ui #961), so they only need updating to the current `ItemListComputationOptions` shape.

54. **Shopware follow-ups.** (a) Shop-order sync is built (erp-sync #1102) — **live-verify** with `SHOPWARE_ORDER_SYNC_ENABLED=true`: the order search criteria (`deliveries.updatedAt` filter, includes), that a delivery → shipped shows up, and that the reserved variant drops to stock 0. Open edges: bulk `Menge` refs aren't reserved (unmatched event), returns after shipping need a manual restock, a manually re-stocked sold unit keeps its `ShopOrderNumber` (still counted as reserved). (b) Items without agentic approval never sync — decide whether manual shop items need a path. (c) Bulk re-sync to backfill pre-existing skeleton products. (d) Queue retention/trim and a max-retry ceiling. (e) Documents: product downloads vs. link list vs. none — undecided. (f) Accessory cross-selling. (g) Live-validate variant configurator, image `media`/`coverId` and thumbnail writes; prune stale itemUUID property options; stale category-link reconciliation. (h) Dedup the product normaliser in `shopware/client.ts`, `shopware/adminClient.ts`, `agentic/tools/shopware.ts`.

55. **Unverified UI notes (from a 2026-04-28 tester pass; check each, fix or drop).** Exclude the current instance from the Vorrat list; remove the Detail-Liste link and the Behälter column in the box item list; show "erfasst von"; print modal transparent (overridden by `.app-shell__right .card`) and "Label drucken" closes without showing the PDF; KI status above the button group in the AI tab; box info tab summary (count + weight); browser back doesn't restore the detail tab; first/last button in a group need border-radius; header search vs. the old search card; landing page should be `/items?entity=item&tab=create`.

---

## Priority 3 — Infrastructure & Platform

53. **New use case: spare-part cataloging (separate, multi-tenant deployment).**
   Feature-disposition plan + gap list in
   [`docs/PLANNING_NEW_USE_CASE.md`](docs/PLANNING_NEW_USE_CASE.md). Use case =
   thorough spare-part cataloging (catalogue every reusable part); disassembly/
   component lifecycle is the centerpiece to strengthen. **Laptop parts catalogue (#973 plan, #980 Phases 1–3 ✅):**
   [`docs/PLANNING_PARTS_CATALOGUE.md`](docs/PLANNING_PARTS_CATALOGUE.md) — percentage quality range,
   `multi` type, validator, effective subcategory built; **one quality system for all deployments (#982)**;
   catalogue taxonomy + part tree + specs drafted in `catalogue/` of erfassung-configs `zuerich-repair`; **nested assessment built (#984)** —
   browser walkthrough pending. **Before the live refurbishment system: calibrate grade bands (plan C1).**
   Two greenfield
   workstreams gate it:
   - **G‑T1 Multi-tenancy (largest lift).** No `tenant`/`mandant`/`org_id`
     concept exists anywhere. **Phased plan ready:**
     [`docs/PLANNING_TENANCY.md`](docs/PLANNING_TENANCY.md) — identity-first:
     (1) Authentik forward-auth → `ctx.{user,tenant,role}` **✅ code done** (#960:
     `identity.ts` resolver + `ctx` injection + `resolveActor` on lifecycle
     handlers; proxy config templated, needs on-host verification before dropping
     Basic Auth); (2) **✅ 2a schema done** (#964: `tenants` table + nullable
     `TenantId` on logistics tables + `ContributedByTenant` on `item_refs` +
     `listTenants`/`getTenant`/`upsertTenant`; neutral) — **✅ 2b done** (#965:
     `GET /api/whoami` for observable identity; `resolveTenant(ctx)` stamps
     `TenantId` on create in `create-box`/`add-item`/`import-item`; upserts
     `COALESCE`-preserve an already-set owner, never reassign; startup seeds the
     `tenants` registry from the config map via `configuredTenants()`; still
     neutral until forward-auth is live); (3) class-aware scoping in
     `db.ts` **← next enforcement step** (needs the default-tenant decision +
     host-verified forward-auth; best verified against Postgres;
     before that, verify forward-auth locally then on the host per
     `docs/detailed/identity-provider.md` Part A/B incl. the spoof test).
     **Phase 1b ✅ built (#968, opt-in overrides; verified locally 2026-10-13, host pending).
     Phase 1 audit + Phase 4 admin role gating ✅ (#969, browser check pending).
     Deployment feature flags ✅ (#970, browser check pending).
     Org admin page ✅ (#971, browser check pending).
     Phase 3a writes ✅ (#976). Phase 3b reads ✅ (#979). Phase 3c item-detail
     actions hidden for foreign items ✅ (#981/#983). Two-org matrix ✅ (#1011,
     `tenancy-two-org-matrix.test.ts` — read+write layers across A/B/admin/no-login/
     no-org). DL2 global stock total ✅ resolved without code (subsumed by §2a
     shared-reads: reads aren't tenant-filtered, so grouped quantities already sum
     across orgs; matrix pins the "no instance dropped" invariant). Bulk bar blocks
     cross-org mass writes ✅ (#1012). Next (defined FE polish):** KI-tab action gating +
     create buttons hidden for no-org users (backend already 403s both; deferred, touches
     several components); per-org export (`/api/export/data` is unrestricted-only for now);
     **host verification of the opt-in forward-auth proxy** (local ✅ 2026-10-13; on-host
     pending) before Basic Auth is dropped, per `docs/detailed/identity-provider.md`
     Part A/B incl. the spoof test. **Phase 4 role model resolved (2026-10-27, `PLANNING_TENANCY.md` §7):**
     three cumulative tiers operator (`normal`) < tenant-admin (`super`) < super-admin
     (`platform-admin`). Shelf creation gated to tenant-admin+ ✅ (#1013,
     `canManageShelves`). No-work confirms: within-org deletion ungated (operators remove
     own instances), onboarding manual, grey zone stays shared. Reference curation ✅ (#1014, §7 M2 resolved):
     operators edit own-org refs, tenant-admins edit/delete any; `POST /api/references/<nr>/delete`
     with 409 in-use guard. Admin-panel split ✅ (#1015, §7 M1):
     `requireSuperAdminAuth` gates the deployment-wide endpoints (config, contracts, taxonomy, orgs,
     nightly-erp, shopware, printer queues/settings); `requireAdminAuth` admits `super` for the
     operational ones; `GET /api/admin/access` drives the page tier split. **Phase 4 essentially
     done** (role model + shelf gate #1013, reference curation #1014, admin split #1015); `super`
     user-management + self-registration ruled out for now (manual onboarding). **FE polish ✅ (#1016):**
     "Referenz löschen" button on the reference tab (tenant-admin only, `canDeleteReference`, 409
     in-use handling); shelf-create already operator-invisible via the M1 panel split. **Phase 4
     complete.** Shop cleanup on ref-delete still deferred. **Operator action pending:** host-verify
     the forward-auth proxy before dropping Basic Auth. Open: intake station
     rows get `defaultTenant` (per-station tenant?); SPA has no graceful
     session-expiry handling; (4) tenant/user
     admin + self-registration. Auth mechanism decided
     (forward-auth + Authentik broker). **Proposed
     (plan §12.3) — two-tier visibility** on
     the reference↔instance seam: `item_refs` = shared catalogue (no `TenantId`,
     read by all, writes guarded by `ContributedByTenant`); `items`/`boxes`/
     shelves/instance-quality/logistics-events = **`TenantId`, hard-isolated**
     (reads+writes filtered by `ctx.tenant`). Tenants+groups (normal/super/
     platform-admin) from Authentik; resolved once at the chokepoint; class-aware
     scoping in `db.ts`; additive nullable migration on logistics tables only.
     Super users create their tenant's shelves; nobody sees another warehouse.
     Catalogue view = shared ref + **global aggregate quantity** + own-tenant
     instances only (locations private). DL1/2/3 **resolved:** keep global-unique
     minted IDs (`BoxID`/shelf) + `TenantId` as a visibility column (no composite
     key); real follow-on = **per-tenant shelf locations** (`shelfLocations` is a
     global hardcoded list today, folds into §6 config externalization). Self-
     registration via org token = Authentik enrollment only, no data-model impact.
     Own phased plan.
   - **G‑FF1 Feature-flag / capability system.** No unified toggle exists (ad-hoc
     `*_ENABLED` env vars + client-side "simple mode" CSS). **Proposed (plan
     §12.2):** one capability manifest → backend hard-gate at the dispatch
     chokepoint (`server.ts:971`, `feature?` tag on `Action`) + frontend soft-hide
     via a served `GET /api/app-config` and a `useFeature` hook reusing the
     `simpleMode` CSS-class pattern. Coarse (1 flag/subsystem); prerequisite for
     opting out AI / printing / shopware / intake / stubs / kivitendo.
   - **Opt out:** AI flow, printing, intake API, shopware, stubs (remove-by-config);
     kivitendo, transport boxes, inventory (out). **Strengthen:** stock handling,
     traceability/event log, media (videos/text/wiki links), search. **Decide:**
     D1 scanning/QR (recommend keep), D2 CO₂ scoring (recommend drop).
   Category/config gaps found:
   - **G‑C1** Taxonomy lives in 4 hand‑synced copies (`models/item-categories.ts`,
     `frontend/src/data/itemCategories.ts` re‑export, `docs/data_struct.md` LLM
     reference, `INTAKE_CATEGORIES`) — no generator enforces consistency.
     **Phased plan ready:** [`docs/PLANNING_TAXONOMY_EXTERNALIZATION.md`](docs/PLANNING_TAXONOMY_EXTERNALIZATION.md)
     — **runtime, DB-backed data object** (loaded at startup, served via
     `GET /api/taxonomy`, seeded into DB from a shipped default, editable via admin
     CRUD). Build-time codegen rejected: we ship one image, so it would force one
     image per taxonomy. Backend stays synchronous via a startup cache
     (`getItemCategories()`); frontend moves to a boot-fetch provider.
     **Phase 1 ✅** (#937): backend loader+cache+validation, `GET /api/taxonomy`,
     categorizer/intake/lookup consumers rerouted, seed shipped to dist; fixed
     All-in-One→302 (printer) bug via a new `109 All-in-One`. **Phase 2 ✅** (#938):
     `TaxonomyProvider` fetches `/api/taxonomy` at boot; all FE consumers use
     `useTaxonomy()`; static `frontend/src/data/itemCategories.ts` deleted — FE no
     longer imports the taxonomy at build time. **Phase 3 ✅** (#957): DB tables
     `taxonomy_categories`/`taxonomy_subcategories` + `initTaxonomy()` (seed-on-init
     from the file, then DB is authoritative; sync seed-file fallback; never
     throws); `reloadTaxonomyFromDb()` for edits. **Phase 4 ✅** (#958): `/admin/taxonomy`
     editor + `/api/admin/taxonomy` CRUD (live via `reloadTaxonomyFromDb`; codes
     immutable) + file-based **contract overlay** (`CONTRACTS_OVERLAY_DIR`,
     `admin-contracts` PUT/DELETE, download→edit→re-upload UI). **Taxonomy
     externalization workstream complete** (G‑C1 closed). Follow-ups: in-use count
     display, in-browser contract editor, reparenting, a dedicated 109 quality
     contract.
   - **G‑C2 / G‑K2** Taxonomy and contract files are a flat global namespace — no
     scoping, so two use cases cannot coexist on one instance without new design.
   - **G‑F1 / G‑F2** No use‑case/domain/tenant dimension exists in config at all;
     "change the config for a use case" is greenfield.
   - **G‑K3** ✅ resolved on main (the `disassembly/`→`assembly/` doc drift was
     fixed by the intake-image/contract-docs sync work).
   - Domain hardcodes to revisit for a new use case: `models/shelf-locations.ts`
     (revamp sites), ERP booking group `453` (`backend/config.ts:366`),
     `ERP_IMPORT_FORM_*`, `contracts/impact/co2.json`.
56. **Remove dead config.** `backend/config.ts` parses but nothing reads `ERP_IMPORT_FORM_*` (separator, charset, booking group, unit, part classification, date format, full preview), `ERP_IMPORT_PROFILE_ID`, `ERP_IMPORT_TMP_PROFILE_ID`, `ERP_IMPORT_REQUEST_CONTRACT`, `ERP_IMPORT_BROWSER_PARITY_MAPPINGS`, `ERP_IMPORT_AUTH_FIELD_PREFIX`, `ERP_IMPORT_POLL*`, `SHOPWARE_DEFAULT_TAX_ID`, `SHOPWARE_DEFAULT_CURRENCY_ID`. Delete them (already dropped from `.env.example` and `docs/ENVIRONMENT.md`).

58. **Upgrade the Docker base image from Node 20 (EOL Apr 2026) to Node 22/24 LTS.** Both stages in `Dockerfile` (`node:20-bookworm*`). Rebuild native modules and run the full test suite. Also bump `engines`/CI if they pin 20.
57. **Production compose follow-ups (`docker-compose.prod.yaml`).** (a) Postgres is published on all interfaces (`5432:5432`) with the default `mediator`/`mediator` credentials — bind to `127.0.0.1` or drop the port unless something external needs it. (b) Without `MEDIATOR_IMAGE` it still falls back to `ghcr.io/…:3.0`; point the default at the Gitea registry or make the variable required. (c) Unlike the dev stack it has no `alt-doc-dirs.json` / `mediator-scans` mounts, so external documents (wipe reports, intake scans) aren't available in prod — intended?

33c. **Wire Authentik forward-auth enforcement (follow-up to stack add, OVERVIEW 898).** Authentik now runs in the `docker-compose.yml` stack but nothing consumes it yet. Next: (1) proxy forward-auth — nginx `auth_request` against the Authentik outpost in `config/nginx/mediator.conf` (dev), Traefik `forwardAuth` middleware label in `docker-compose.prod.yaml` (prod), plus adding the Authentik services to the prod compose; drop nginx Basic Auth once it works. (2) Backend: a helper generalizing `backend/utils/admin-auth.ts` that resolves `{username, groups, role}` from `X-authentik-username`/`X-authentik-groups` into `ActionContext`; replace the `/api/admin/*` check with a `mediator-admin` group check (keep `ADMIN_SECRET` as break-glass fallback). Design the role check as a **config-driven group→capability map**, not a hardcoded binary, so extra roles (`intake`, `erp`, `readonly`, …) are a config line + an Authentik group. (3) Populate the free-text `Actor`/`Username` fields from the authenticated user. (4) In Authentik itself: create the Proxy Provider, the `mediator-admin` group (everyone-else authenticated = user), and the embedded outpost. Note the deploy workflow only rolls `mediator`, so bringing the Authentik services up on the host needs a manual `docker compose up -d` or a workflow change.

33d. **Login branding: verify + real logo (OVERVIEW 1091).** (a) ~~Local boot~~ verified 2026-12-16: "Mediator - login branding" applies on 2026.8.5. (b) Replace the placeholder `branding/authentik/logo.svg` (and `favicon.svg`) in each erfassung-configs branch with the real logo; light colours, it sits on the dark background. (c) Prod: after the first deploy that ships it, run `up -d authentik-server authentik-worker` once. (d) Optional: password-reset / enrollment link on the login (needs a recovery flow + email). (e) **Landing page content (OVERVIEW 1092):** replace every "Platzhalter" in `branding/landing.html` of the erfassung-configs branches (`zuerich-repair`, `revamp`) (colleague provides text; the catalogue page still says "revamp-IT Erfassung"); Impressum/Datenschutz need real targets, which means public pages like `/landing` (own nginx location + Traefik router, headers blanked). (f) Verify the landing swap on the host (private window → `/items` shows landing, Anmelden → back on `/items`). (h) **et.zuerich.repair: set `LANDING_PAGE: catalogue` (OVERVIEW 1095) and `HEADER_LOGO: zuerich-repair` (OVERVIEW 1113)** in the host's hand-made compose file before the deploy that ships the landing page. Otherwise it shows the revamp page. (g) **Prod logout flow (OVERVIEW 1094):** create `mediator-logout` by hand on the host and set it as the provider's invalidation flow (runbook: identity-provider.md, landing-page section). Otherwise Abmelden keeps users logged in at Authentik and never shows the landing page.

34. **Add WebDAV folder for temporary media, transcripts, and service-related data.** Support the new transcript persistence location and other temporary media storage needs.
34b. **Media health: periodic background check.** `/api/media/health` is currently on-demand (polled when admin page loads). A recurring server-side probe (e.g. every 5 min) that logs a warning when reachability drops would surface WebDAV failures without requiring an operator to open the admin page.

35. **Create boxes from scans.** When a box is deleted but is later physically scanned, it should be recreated.

36. **Automatic printer server handling after restart.** Manual restart recovery causes avoidable downtime. **Goal:** add startup/reconnect checks with actionable logging.

36b. **Browser print mode follow-ups (from #1084).** (a) Background `label_queue` jobs (importer auto-labels) stay Queued in `printer.mode=browser` — need a browser-side drain or a polling print agent. (b) Wire `probeBrowserPrinter` (IPP Get-Printer-Attributes) into the printer status card; `/api/printer/status` still runs `lpstat` from the cloud. (c) Admin Drucker-Queues (lpadmin, Scannen, Jobs abbrechen, Diagnose) cannot reach the LAN CUPS from the cloud — manage queues via the Raspi's CUPS web UI or hide the card in browser mode. (d) Every client must trust the print proxy's own CA (download via `/api/print/proxy-ca.crt`, available in user settings when configured, #1087/#1089). To drop the import step: give the proxy a DNS name (e.g. `print.<domain>` → 192.168.10.183) and a Let's Encrypt cert via DNS-01 on the Raspi (needs DNS-provider API token; check the router's DNS-rebind protection allows a public name with a private IP).

37. **Declutter QR/relocation logging.** Logs are cluttered with low-value entries. Demote noisy events to `debug` level or remove them; keep only operationally relevant fields. No compliance requirements mandate retaining these.

38. **Standardize relocation logs with explicit `from → to` semantics.** Ambiguous move logs hinder audits and incident reconstruction. **Goal:** unify event payload fields with minimal schema changes.

39. **Periodic backup automation.** Missing regular backups raises data-loss risk. **Goal:** implement a lightweight scheduled backup flow with success/failure reporting.

---

## Open Questions
- **Guest access: deep link and token reuse (2026-12-24, ui #1122):** guests always land on the app root after the game, not on the item link they opened; a guest token can be reused within its 2 minutes. Worth it? Deep link needs the target carried through the Authentik flow (static redirect stage today).
- **Which compose file runs revamp prod? (2026-12-23, docs-infra #1119):** the Gitea deploy workflow rolls this repo's `docker-compose.prod*.yaml` in `/opt/mediator`, but the `revamp` branch of erfassung-configs has its own `docker-compose.yaml` (image 4.4, infra Authentik). Both now mount `./branding`; one of them should go.

- **Ladder pricing: trust prices no person approved? (2026-12-23, agentic #1120):** of 370 priced items, ~150 were never approved by a person (mostly `auto_approved`, prices from ERP or old AI web pricing). Counting them would fill many more ladders, but old AI web prices can't be told apart without a price-source field. Decide: keep excluded, trust all (AI no longer writes the price since #1116), or add the price-source field.
- **Ladder pricing size and trust (2026-12-22, agentic #1116):** ladder is capped at 10 items (one per price level). Is 10 enough for wide subcategories, and when may a suggestion be applied without a click? Decide after watching the override rate.

- **Statistics (27b):** CO₂ is a lookup-based *potential*: consumers (shop, website) must keep that wording (API ships a `method` field). If `events` pruning is ever added, it needs the `stats_monthly` rollup first (see plan).

### Still Open

- **Entnehmen reasons, still open:** none for now (ERP impact deferred, see Confirmed Decisions).

- **Per-device print target (browser mode):** one `printer.browser_url` for all clients is enough while the Raspi is the only print server. With a second site, each device needs its own proxy URL (localStorage override + small UI). Decide when a second print server appears.
- **Unassessed items show the lowest price (found 2026-12-22).** Without a grade the price formula uses the 20 % floor, so a CHF 250 article shows CHF 50. Customers see "Preis auf Anfrage" since ui #1131; still to decide for Shopware and labels (same formula).
- **Removed parts without an article are nameless in the list (found 2026-12-28).** A part taken out into a box shows "—" as Artikel, for staff and customers. Show its category (`resolveEffectiveSubCategory`, resolved in the list query to avoid one lookup per row).
- **Two frontend tests never run (found 2026-12-28).** `testMatch` only takes `.tsx` in `frontend/src/components/__tests__`, so `boxListUtils.test.ts` and `viewerFeatures.test.ts` are skipped silently. Rename them or widen the pattern, and check that they pass.
- **Part identity (parked 2026-12-22):** same part from several models, article created per removal, FRU unused; problem in docs/PLANNING_PARTS_CATALOGUE.md §12.1. The lookup by manufacturer + part number was rejected; Daniel is thinking it through. Hersteller / externe Teilenummer fields in Einzelteile wait for that.
- **CSV import has no permission check (found 2026-12-22).** `POST /api/import` (`csv-import.ts`) has no write guard, and the inbox ingest runs unrestricted, so any staff login can overwrite any org's rows (customers, role `viewer`, are refused since #1114). A login without an org got past to archive parsing (400 on an empty body, not 403). Gate it to platform admins like `/api/export/data`.
- **`npm test` crashes before running anything (found 2026-12-22):** `test/harness.js` has no `it.each`, used by `forward-agentic-trigger.test.ts` and `shop-order-sync.test.ts`. `npx jest` is green. Add `it.each` or drop the harness.
- **Public item list without login (parked 2026-10-21):** customers browsing what's available. Unauthenticated requests are currently *unrestricted* (`ownership.ts` `isUnrestricted`), so a login exception on existing routes would expose box/shelf and actors. If picked up: dedicated `/api/public/*` with a column allowlist, proxy route that blanks the identity headers (like `/api/intake/`), opt-in flag, public media route, server-side paging. Open: which deployments, which items, which fields (price, org), ordering by mailto vs stored requests.

- **Startup path check (#989):** misconfigured `.env` paths surface one by one as stack traces (seed ENOENT is fatal, inbox EACCES isn't). A single startup summary of configured paths that are missing/unwritable would make container deploys easier to debug.
- **Production host gets an expired 2023 cert for `gitea.revamp-it.ch` (#988):** the public server's cert is valid, so the host resolves/routes to another endpoint (split DNS, `/etc/hosts`, NAT loopback). Check with the commands in `docs/detailed/deployment.md` §4 and fix DNS or the internal cert. Also: the CI workflows (`docker-publish.yaml`, `deploy.yaml`) and the `docker-compose.prod.yaml` default image still target the internal Gitea / ghcr, not `gitea.revamp-it.ch/revamp-it`.
- **Empty fields hidden by default (#977):** `DetailRows` folds empty fields behind a toggle. During cataloguing, seeing what's missing may matter more; should the toggle state be remembered, or default to "show" on some screens?
- **Tab-action order (#975):** should the primary action (e.g. Bearbeiten) always come first in `.tab-actions`? Currently Etikett leads in the instance tab. Up for discussion.
- **Admin cards don't validate API responses (#974 finding):** e.g. `SystemStatusCard` renders `/api/media/health` without checking `res.ok`/shape; an unexpected body (`imageProbe` missing) throws during render and, without an error boundary, blanks the whole page. Add response checks + an error boundary around admin cards.
- **Refurbishment grade bands set, testers to fine-tune (#1004):** `contracts/quality/general.json` now 5 ≥ 95 %, 4 ≥ 85 %, 3 ≥ 60 %, 2 ≥ 40 %; grade-2 knock-out caps moved 0.39 → 0.59. Over all 1,728 non-knock-out laptop answer combinations, 84 % keep their old grade and none drops; the rest rise one band. Testers calibrate further (bands or weights), then `npm run quality:recompute` on deploy. The catalogue overlay (`config/catalogue/`) still has the old bands. **Also check:** keyboard `Top` scores 0.75 like `Gut` (`contracts/quality/201.json`), so no laptop reaches 100 % — intended, or a migration artefact from `qualityImpact`?
- **Switch the test stack to the catalogue config (#985):** run the stack from the `zuerich-repair` branch of erfassung-configs (its compose file mounts `catalogue/`), then `taxonomy:apply` its `catalogue/taxonomy.seed.json` and restart the mediator (see that branch's `catalogue/README.md`).
- **Walk the nested assessment through in a browser (#984):** on a disposable DB with the catalogue overlay (erfassung-configs `zuerich-repair`) — Laptop → Displayassembly → Webcam, save/discard/reload mid-tree. Only component-tested so far.
- **Low-score nudge after a quality review keys on the pessimistic own grade (#984):** with many unanswered questions it shows "Qualität 1/5 — Einzelteile katalogisieren?" for items that are merely unassessed; base it on the derived item grade (or drop it in the catalogue deployment).
- **Item lists don't show the % range yet (#982/#983):** the instance tab does (#983); lists/badges still show only the grade. Show the range small next to it and sort by the lower bound (plan Q9).
- **Item views prefer article quality over instance quality (#973):** `COALESCE(r."Quality", i."Quality")` in `db.ts` item select. Matters again since #982 derives instance grades — an article-level grade hides them. Investigate why the article wins before flipping.
- **Feature-flag gaps (#970):** image upload in create/edit forms isn't covered by `item-images`; box notes stay editable in the box edit form with `box-notes` off; old `SHOPWARE_SYNC_ENABLED`/`ERP_SYNC_ENABLED` not folded into the manifest. Fine for the POC; decide if the catalogue deployment needs them.
- **Platform-admin model:** `PLANNING_NEW_USE_CASE.md` §12.3 says platform admins are the `super` users of a designated admin tenant; the implementation (`identity.ts`) uses a separate `platformAdminGroup` (`mediator-admin`). Settle when defining `super` powers.

- **Revive flag-based review metrics (deferred).** The review wizard makes one explicit approve/reject decision and, on reject, feeds a concrete before→after correction diff + notes into the next run (chosen over deriving flags — a diff is richer and unambiguous). Consequence: `bad_format` / `wrong_physical_dimensions` / `information_present` are sent at non-blocking defaults, so `AgenticReviewMetricsRows` (`% Schlecht formatiert / Falsche Dimensionen / Info unvollständig`) now reads all-positive. If those dashboards are still wanted, derive the flags **purely for metrics** (e.g. text edited ⇒ bad_format, dimension edited ⇒ wrong_physical_dimensions, required spec blanked ⇒ information_present=false), decoupled from the re-run path. Not needed for extraction quality.
- For the **laptop parts catalogue** (plan §10, updated #983): calibrate grade bands (C1, later); "Fest verbaut" counted or excluded; Displayassembly sold whole?; rework the drafted weights, taxonomy and part specs in `config/catalogue/`.
- For **spare parts `drive_type`**, should this question move to the disassembly contract storage slot (needs `qualityQuestion[]` array support on parts) or stay in quality/201.json as a follow-up spec question? Currently stays in quality/201.json (TBD).
- For **spare parts bidirectional suggestions**, when a device's quality check says "PS missing", should the system surface matching PS units in inventory for the operator? Deferred to phase 2 — needs structured spec matching.
- For **optional basic-form fields**, should contract changes be backend-first or can the frontend collect them before backend persistence is ready?
- For **text-search relocation fallback**, should label search be exact-first, fuzzy-first, or reuse current global search behavior as-is?
- For **search-query normalization**, where should canonical normalization live — frontend, backend, or both with backend as final authority?
- For **periodic backups**, what recovery targets (RPO/RTO) are required?
- For **PWA**, is offline capability required now or is installability enough for the first phase?
- For **embeddings**, which primary use case should the spike optimize for — search relevance, deduplication, or review assistance?
- For **loading page emojis**, which emojis / what style?

### Answered

- **Price formula (2026-11-05):** one shared pure resolver (`models/pricing.ts`) used by UI, labels, stats and Shopware; ERP keeps the base price for now — see `docs/detailed/items.md` (pricing) and `docs/detailed/shopware.md` (tags). Rental is a `Mietware` ref flag shown via shop tags, not a taxonomy category; rented-out units aren't tracked.
- **Shelf totals:** shelf weight is not interesting; item count is what matters.
- **QR relocation failure cases:** moving an item to a box should work the same from the perspective of a box and an item. Multi-scan and scan-until will be added in future iterations.
- **Dual-format field names:** `*_json` and `*_html`, e.g. `langtext_json`.
- **Relocation/QR logging:** it is about usability, not compliance. Noisy logs can be demoted to `debug` level or removed.
