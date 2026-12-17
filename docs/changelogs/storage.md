# Changelog: Storage & Locations

Covers: boxes, shelves, locations, relocation, stubs, inventory cycles, box hierarchy, placement.

---

## 1105. ✅ Scanning a due box asks "Inventur fällig — Jetzt prüfen / Später" before opening it
**Why:** Plan Phase 3 (Flow A, passive trigger). The scanner already POSTs every scan to `/api/qr-scan/log`, so that response now carries `inventoryPending`, `lastInventoryDate` and the direct item count for `B-`/`S-` codes (same `isInventoryPending` rule and direct-items scope as the box list/detail) — no extra request from the phone. The lookup is best-effort: any failure falls back to the plain `{ ok: true }` so a DB hiccup never blocks a scan. The prompt only fires where a scan *opens* the box (plain scanner and the header button's `NavigateToEntity` callback), never inside flows that scan a box as a target (placement, relocate, add-item, search), where an interstitial would break the task. "Jetzt prüfen" goes straight into Einscannen (`/placement/:id?mode=items`), which ends in the checklist that clears the due state. "Später" is remembered per box per device until the day ends (`localStorage`), not server-side — deferral is a personal "not now", and a box opened ten times a day shouldn't ask ten times.
**Deferred:** a server-side deferral/assignment ("who checks what"); a distinct audio cue for the prompt; `MissingAt` + missing-items view (Phase 4) — not needed for the cycle to work.

## 1104. ✅ "Inventur fällig" box-list filter + "Letzte Inventur" sort/column, driven by `INVENTORY_CYCLE_DAYS`
**Why:** With `LastInventoryDate` stamped (#1103) the plan's Phase 1 work queue was a small step. `InventoryPending` is derived on read by one shared pure rule (`models/inventory.ts` `isInventoryPending`) in `GET /api/boxes` and `GET /api/boxes/:id`, never stored, so changing `INVENTORY_CYCLE_DAYS` (default 180, `0` = always due per plan decision 7) applies on the next load. Empty boxes/shelves are never due — a check with nothing to count would only bury real work; box detail counts only *direct* items so a shelf isn't due because of boxes standing on it (same scope as the Einscannen checklist). The list filters client-side like its other filters (whole list already loaded); `?inventoryPending=true` exists on the API for other callers. Choosing **Fällig** switches the default sort to "Letzte Inventur (älteste zuerst)", never-checked first — the work order. `/boxes?inventur=faellig` deep-links the queue.
**Deferred:** passive prompt when scanning a due box (plan Phase 3); a nav/overview tile with the due count; `MissingAt` + missing-items view (Phase 4); per-location cycles.

## 1103. ✅ Einscannen closes with a full checklist (vorhanden / offen / fehlt) and stamps `LastInventoryDate`; scanner accepts a typed Artikelnummer
**Why:** The exit route (#885) only listed *unscanned* items and only offered removal, so an item that was there but had an unreadable label could only be removed, and there was no "this box is checked" end state. The checklist now shows every item recorded directly in the box (shelf detail also returns items of boxes on the shelf — those are filtered out), with scanned/moved-in rows pre-marked present; open rows are ticked **Vorhanden** or resolved as missing with the existing remove/clear-location endpoints (per-item, bulk shortcut kept — the operator's choice, no new missing flag). "Fehlt – Bestand entfernen" sends Entnahme reason `lost` (item-lifecycle #1093) with an `Inventur <box>` note, so removal stats attribute inventory losses correctly. "Inventur abschliessen" is blocked while rows are open and calls the new `POST /api/boxes/:id/inventory-complete`, which stamps `boxes."LastInventoryDate"` (additive column, written by its own `markBoxInventoried` so the box upsert can't reset it) and logs one `InventoryCompleted` event with the counts — no `inventory_sessions` table: per-item outcomes are already events, the session lives in `sessionStorage` (scanned/moved/resolved sets) so it survives the scanner round-trips. Manual entry lives in the scanner (all flows): `I-/B-/S-` codes go through the camera path unchanged; an Artikelnummer is only accepted where it can be resolved (placement items loop, or plain scanner → opens the item). Placement resolves it via the existing `GET /api/items/:artikelNummer` instance list: unconfirmed instance in this box → confirmed; one elsewhere → move prompt; several → pick list. A `nonce` on manual returns keeps two identical typed numbers (two instances in one box) from being deduped. Exits now navigate to `/boxes/:id` instead of `navigate(-1)`, which landed on `/scan` after a scan loop.
**Deferred:** inventory plan (todo 19b) phases beyond the stamp — `INVENTORY_CYCLE_DAYS`, `inventoryPending` list filter, passive scan prompt, `MissingAt`, missing-items view; Menge items still decrement by 1 on "Bestand entfernen" (count input still future work); "Behälter einlagern" (boxes on a shelf) keeps the plain loop without checklist/stamp; no undo for a resolved missing row (rescan moves it back in).

## 960. ✅ Shelf colour picker drives the box-list shelf marker
**Why:** Shelves only had one hard-coded accent (`.box-list-row--shelf` left border), so they were indistinguishable at a glance. Added a nullable `boxes."Color"` column (additive `ALTER TABLE … ADD COLUMN IF NOT EXISTS`) instead of overloading `Label`/`Notes`. The picker lives in the shelf "Regal-Details" form on the Notizen tab and rides the existing `POST /api/boxes/:id/move` shelf save (`color` field: absent = keep, `''` = reset, otherwise strict `#rrggbb` → 400 on anything else, since the value lands in an inline style). Native `<input type="color">` was chosen over a fixed swatch grid so any colour works; the existing `BOX_COLORS` Standort palette is offered as datalist swatches for consistency. The list sets a `--shelf-color` CSS var on the row so styling stays in `styles.scss`; the value is re-validated client-side because legacy/imported rows never went through `move-box`.
**Deferred:** `Color` is not part of the box CSV export/import column lists (`export-items.ts` `boxColumns`, `importer.ts`) — re-importing into the same DB keeps colours (upsert `COALESCE`s), but a restore into a fresh DB drops them (todo #34). Regular boxes (`B-`) can't pick a colour; not requested.

## 885. ✅ Inventory scan exit route: reconcile unscanned box items (remove stock or clear location)
   - **Why:** The scan-items-into-a-box flow (`PlacementScanView`, `BoxDetail` → "Einscannen") was add-only per `PLANNING_INVENTORY_ACTIONS.md` decision #1 — it moved scanned items *in* but never touched items recorded in the box that weren't scanned, so phantom stock (sold/relocated/lost items) lingered on the box forever. Added an **exit route**: on "Fertig" the view fetches the box's current instances, diffs them against the UUIDs confirmed present this session (moved in *or* already there), and surfaces the unscanned ones for resolution. Each offers two choices (per-item, with an "apply to all" shortcut): **Bestand entfernen** reuses the existing `POST /api/items/:uuid/remove` (`zeroItemStock` for Stk / decrement for Menge); **Standort entfernen** clears only the box assignment via a new `clearItemLocation` helper + `POST /api/items/:uuid/clear-location` action, keeping the item in stock. New `LocationCleared` event key. Chose to extend the existing placement flow rather than build the full `PLANNING_INVENTORY.md` verification feature (sessions table, MissingAt, passive triggers) — this is the focused change the request asked for and reuses existing endpoints/helpers.
   - **Deferred:** (1) `Menge` (bulk) items: "remove stock" decrements by 1 via the existing remove endpoint rather than zeroing a bulk quantity — v1 targets the common `Stk` instance case; a count-adjust UI is future work. (2) Not building `inventory_sessions`, `LastInventoryDate`, `MissingAt`, passive scan triggers, or a missing-items view (larger `PLANNING_INVENTORY.md` scope, still todo 19b). (3) No undo after resolution — a location-cleared item is re-placed by scanning it into a box again.

## 862. ✅ Fix stub deletion (id parsing + dialog pattern) and add BoxCount column for shelves
   - **Why:** (1) `close-stub.ts` extracted the stub id via `split('/').pop()` which included the query string (e.g. `abc123?closedBy=user`), causing every DELETE to fail silently. Fixed by parsing id from `url.pathname` instead. (2) `StubListPage` used `window.confirm()` instead of the app-standard `dialogService.confirm()`; also missing `res.ok` check left the stub visible after a failed delete. (3) Box list query joined only direct items for each box; shelves always showed 0. Added `LEFT JOIN boxes child ON child."LocationId" = b."BoxID"` and `COUNT(DISTINCT child."BoxID") AS "BoxCount"` so the BoxList can show the number of child boxes for shelf rows instead of a misleading 0 item count.
   - **Deferred:** Nothing.

## 809. ✅ Fix nginx 429s on item detail: split rate-limit zones for API vs browser-facing routes
   - **Why:** The `auth_limit` zone (5r/s burst=10) was applied globally to all requests. Loading one item's instances fires one `/api/boxes/:id` request per distinct box simultaneously — easily 10–15 concurrent requests — which exceeded the burst. The limit was meant for brute-force protection on the basic-auth login prompt, not for SPA API traffic. Fixed by: (1) adding a permissive `api_limit` zone (100r/s burst=300) applied to `/api/` and `/api/admin/` locations; (2) restricting the strict `auth_limit` (5r/s burst=20) to the `location /` block only.
   - **Deferred:** Per-instance box fetches in LocationTag are still N individual requests; batching them would be a further improvement but isn't blocking.

## 808. ✅ Intermittent box/item "not found": add keep-alive pool config + BoxDetail key + logging
   - **Why:** Pool had no `connectionTimeoutMillis` or `keepAlive`; stale/idle connections after the default 10s idle timeout may produce silent failures. Added `keepAlive: true`, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 5000`. Added diagnostic logging in `getBox` and `save-item` 404 path to surface the real cause if it recurs. Added `key={entityId-loadRevision}` to `BoxDetail` in Layout so it remounts cleanly on each navigation like `ItemDetail`.
   - **Deferred:** True root cause still unconfirmed — logging will surface it on next occurrence.

## 807. ✅ Fix item_ref_relations and item_relations CreatedAt/UpdatedAt NOT NULL constraint violations
   - **Why:** `item-relations.ts` INSERT statements omitted `"CreatedAt"` (both tables) and `"UpdatedAt"` (item_relations), both defined as TEXT NOT NULL. Fixed by adding `NOW()` for both.
   - **Deferred:** Nothing.

## 806. ✅ Fix item_attachments CreatedAt NOT NULL constraint violation
   - **Why:** INSERT in `item-attachments.ts` omitted `"CreatedAt"` column which is TEXT NOT NULL. Fixed by adding `"CreatedAt", NOW()` to the INSERT.
   - **Deferred:** Nothing.

## 804. ✅ Fix box list ItemCount always 0 on initial load (was missing await on queryHelper calls)
   - **Why:** same as entry 801 — the await fix was already applied; this entry documents the COUNT cast fix.

## 802. ✅ Fix box list ItemCount always 0: cast COUNT() to integer in listBoxes queries
   - **Why:** PostgreSQL `COUNT()` returns bigint; the `pg` driver returns it as a JavaScript string (e.g. `"5"`). The frontend's `Number.isFinite(box.ItemCount)` guard is `false` for strings, so the display always fell back to `0`. Fixed by adding `::int` cast to both the `LIST_BOXES_SQL` constant and the `byType` inline query.
   - **Deferred:** Nothing.

## 801. ✅ Fix box list showing no entries: add missing await to listBoxes helper calls
   - **Why:** `list-boxes.ts` called `queryHelper.all()` and `queryHelper.byType()` without `await`. Both return Promises; `JSON.stringify(Promise)` serializes as `{}`, so the frontend received `{ boxes: {} }` instead of an array.
   - **Deferred:** Nothing.

## 795. ✅ Migrate box-detail.ts from SQLite .get()/.all() to async Postgres helpers
   - **Why:** `box-detail.ts` was the last action still using the old SQLite prepared-statement pattern — checking `typeof ctx.getBox.get === 'function'` and calling `.get(id)` / `.all(id)` synchronously. All four helpers (`getBox`, `itemsByBox`, `listEventsForBox`, `boxesByLocation`) are plain `async function(arg)` after the Postgres migration. Also changed shelf-contained-items loading from a synchronous `.flatMap(itemsHelper.all(id))` loop to `Promise.all(ids.map(ctx.itemsByBox))`.
   - **Deferred:** Nothing.

## 792. ✅ Fix post-migration bugs: box-detail 500, create-stub missing await, logEvent not awaited
   - **Why:** `box-detail.ts` was still guarding with `typeof ctx.getBox.get !== 'function'` — an SQLite statement check that always fires on async functions, returning 500 for every box/shelf request. This broke the box/crate tab, relocation UI, and item list after moves (stale frontend state). `create-stub.ts` called `ctx.createStub()` without await, silently losing DB errors. All `ctx.logEvent()` call sites across 12 action files lacked `await`, causing move/delete events to be silently dropped or recorded late.
   - **Deferred:** Several tester-reported issues still need investigation at runtime: "KI lauf kann nicht geloescht werden", "ki erfassung indefinite", "bearbeiten fehler", "list button broken", item duplication after move (now more likely to self-resolve with box-detail fixed). All noted in todo.md.

## 774. ✅ Fix BoxDetail shelf LocationTag navigating into the main shell
   - **Why:** The "Standort" row in BoxDetail used `<Link to="/boxes/:shelfId">` which triggered React Router to render BoxDetail inside `panel-main` (via BoxRoute), causing shelf tabs to appear in the main shell and BoxDetail to render twice (main + right panel). Replaced with a `<button>` that calls `setEntity('box', normalizedLocationId)` — the same pattern already used in ItemList for shelf/box column buttons.
   - **Deferred:** Nothing deferred.

## 753. ✅ Box item list: add Standort column showing shelf location via LocationTag
   - **Why:** Backend already returned `Location`/`ShelfLabel` on each item; no column displayed it. Operators had to leave the items tab and check the info tab to know which shelf a box (and its items) was on. Reused the `<LocationTag item={} itemId={}>` pattern from ItemList. Column marked `optional-column` so it collapses on narrow screens.
   - **Deferred:** Nothing deferred.

## 744. ✅ Placement actions: scan items into boxes and boxes onto shelves via QR callback loop
   - **Why:** Operators needed a fast mobile flow to physically organise stock without a dedicated scanner device. Reused the existing `/scan` QrScannerPage callback pattern (returnTo + location.state.qrReturn) — no inline camera code, no new hooks. Each scan is one atomic round-trip; the URL carries the target, each `qrReturn` payload carries the scan result; all state is ephemeral React component state (no sessionStorage needed).
   - **Deferred:** No persistent scan-history list per session — each mount handles one scan result. Operators who need an audit trail can check the event log. No new backend endpoints were added.

## 36. ✅ Drop shelf-ID legacy compatibility: enforce only `S-<location>-<floor>-<index>` in print/import/relocation and remove shelf category filtering/selection from create/list flows.

## 35. ✅ Remove shelf category from minted/default shelf IDs (now `S-<location>-<floor>-<index>`), keep legacy parsing compatibility for print/import flows, and relax shelf-create payload category requirement while preserving logging/error handling.
