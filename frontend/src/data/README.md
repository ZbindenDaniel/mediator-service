# frontend/src/data/

Static lookup data used by the frontend — category trees, metadata key lists, shelf location constants.

## Files
- `printProxyCa.ts` — checks public print-proxy CA availability with HEAD; shared relative download URL
- `itemCategories.ts` — hierarchical category/subcategory tree (Hauptkategorie → Unterkategorie codes and labels)
- `headerLogo.ts` — which customer logo the header shows, set at boot from `GET /api/app-config`
- `metaDataKeys.ts` — canonical field keys for item metadata display
- `shelfLocations.ts` — warehouse site registry (`getShelfLocations()`): filled at boot from `GET /api/app-config` (org directory in the DB); the built-in list from `models/shelf-locations.ts` only bridges until then

## Relations
- Used by: `frontend/src/components/` (forms, filters, display)
- Source of truth: these mirror the category/location data in the DB; keep in sync when categories change

## Scope
Read-only lookup data and API clients used by frontend components. HTTP requests live here following the frontend folder rule.
