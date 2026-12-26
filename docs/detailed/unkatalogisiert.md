# Unkatalogisiert (U- boxes)

## In short
- Business goal: pack large amounts of material fast (e.g. for a move) and find it again later, without cataloguing every item.
- User value: one person types what goes into a box, the label is printed, the box is shelved via scan-in, and the list's search finds it later.
- Replaces the old shelf-bound stubs (`box_stubs`, storage #1125). Stubs required a shelf, had no QR code, label or photo, and weren't searchable.

## Core concepts
- An **unkatalogisiert box** is a normal row in `boxes` whose `BoxID` starts with `U-` (`U-DDMMYY-####`, own sequence next to `B-`).
- The prefix *is* the type, like `S-` for shelves. There's no flag column. Helpers: `UNKATALOGISIERT_PREFIX` and `isUnkatalogisiertBoxId()` in `models/box.ts`.
- **Contents** = `boxes.Notes` (free text, a sentence or two). **Photo** = `boxes.PhotoPath`. **Location** = `boxes.LocationId` (null = "nicht eingelagert").
- **Resolve = delete the box** (existing `POST /api/boxes/:id/delete`, which logs `Deleted`). A "catalogue the contents straight from the U- box" workflow may come later. It would create a `B-` box and move the new items into it.

## Rules (enforced in the backend)
- `POST /api/boxes` with `{ type: 'unkatalogisiert', actor, notes }`: notes are required, and the box is created without a location. Returns 404 when the `stubs` feature is off.
- U- boxes may only be placed on shelves (`move-box`: target must start with `S-`).
- Nothing goes *into* a U- box: `move-box` (box into U-), `move-item`, `bulk-move-items` and `import-item` reject a U- target with 400. Otherwise catalogued stock would vanish silently when the box is resolved.
- `move-box` now keeps `Notes` when the request has no `notes` field. Relocate and scan-in send only the location, and used to blank the notes of every box they moved.

## API
- Create: `POST /api/boxes` `{ type: 'unkatalogisiert', actor, notes }` → `{ ok, id }`.
- List: `GET /api/boxes?type=U` (existing first-letter filter), including `Notes`, `PhotoPath`, `ShelfLabel`.
- Photo, notes, placement: `POST /api/boxes/:id/move` (as for any box).
- Label: the usual box print (`/api/print/box/:id`). The 62×100 template prints the notes below the QR code for U- boxes only (max. 5 lines).
- Search: the global search matches box `Notes`, so U- boxes are found by their contents.

## UI
- `/unkatalogisiert` (`UnkatalogisiertPage.tsx`, nav: gift icon): the quick-capture form (contents textarea, optional photo with `capture`, "Speichern & drucken", Ctrl+Enter) sits above a searchable list (contents, location, photo, date, resolve). A row click opens BoxDetail in the side panel.
- BoxDetail for U-: no "Artikel" tab, no "Inventur" button, "Umlagern" allowed, the delete button reads "Auflösen".
- Box list: type filter "Unkatalogisiert". "Behälter" now excludes U- boxes.
- QR scanner and header search accept `U-` IDs.

## Feature flag
- Key `stubs` (kept so installation configs in erfassung-configs keep working): gates the page, nav link and U- creation. Existing U- boxes stay reachable as boxes when it is off.

## Open questions / TODO
- Catalogue-from-U- workflow (see Core concepts).
