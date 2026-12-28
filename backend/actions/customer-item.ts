import type { IncomingMessage, ServerResponse } from 'http';
import { defineHttpAction } from './index';
import { collectMediaAssets } from './save-item';
import { query } from '../db-client';
import { ALSO_KNOWN_AS_KEY, customerPartGroups, customerPrice, specEntries } from '../lib/customer-item';
import { isFeatureEnabled } from '../lib/features';
import { ownerOf } from '../lib/ownership';
import { buildPartsTree } from '../lib/parts-tree';
import { instancePriceFields } from '../lib/pricing';
import { tenantDisplayName } from '../lib/redaction';
import { getItemCategories } from '../lib/taxonomy';
import { getTenantRows } from '../lib/tenants';
import { normalizeQuality } from '../../models/quality';
import type { CustomerItemDetail } from '../../models/customer-item';

// GET /api/customer/items/:id — the customer detail view (role `viewer`). The only item detail
// customers can reach (lib/viewer-access.ts); it names every field it returns, see models/customer-item.ts.
const CUSTOMER_ITEM_ROUTE = /^\/api\/customer\/items\/([^/]+)$/;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

function providerOf(rowTenant: string | null | undefined): CustomerItemDetail['provider'] {
  const owner = ownerOf(rowTenant);
  if (!owner) return null;
  const row = getTenantRows().find((t) => t.Id === owner);
  return { label: text(row?.Label) ?? tenantDisplayName(owner), contactEmail: text(row?.ContactEmail) };
}

const action = defineHttpAction({
  key: 'customer-item',
  label: 'Customer item detail',
  appliesTo: () => false,
  matches: (path, method) => CUSTOMER_ITEM_ROUTE.test(path) && method === 'GET',
  async handle(req: IncomingMessage, res: ServerResponse, ctx: any) {
    try {
      const id = decodeURIComponent((req.url || '').split('?')[0].match(CUSTOMER_ITEM_ROUTE)![1]);
      // Like the staff detail, an Artikelnummer opens its latest unit in stock.
      const item = (await ctx.getItem(id)) ?? (await ctx.findByMaterial(id))?.[0] ?? null;
      if (!item) return sendJson(res, 404, { error: 'Not found' });

      const artikelNummer = text(item.Artikel_Nummer);
      const tree = await buildPartsTree(item.ItemUUID);
      // A removed part without an article has no name of its own, only its category ("Arbeitsspeicher").
      const category = getItemCategories().flatMap((c) => c.subcategories).find((s) => s.code === tree?.subCategory);
      const specs = specEntries(item.Langtext);
      const documents = isFeatureEnabled('item-attachments')
        ? await query<{ FileName: string; FilePath: string; Label: string | null }>(
          `SELECT "FileName", "FilePath", "Label" FROM item_attachments
            WHERE "ItemUUID" = $1 OR ("Scope" = 'product' AND "Artikel_Nummer" = $2)
            ORDER BY "CreatedAt" DESC`,
          [item.ItemUUID, artikelNummer]
        )
        : [];

      const body: CustomerItemDetail = {
        itemUUID: item.ItemUUID,
        artikelNummer,
        title: text(item.Artikelbeschreibung) ?? text(category?.labelExternal ?? category?.label) ?? 'Artikel',
        alsoKnownAs: specs.find((s) => s.key === ALSO_KNOWN_AS_KEY)?.value ?? null,
        manufacturer: text(item.Hersteller),
        price: customerPrice({ ...instancePriceFields(item), Quality: item.Quality }),
        quality: item.Quality === null || item.Quality === undefined ? null : normalizeQuality(item.Quality),
        provider: providerOf(item.TenantId),
        description: text(item.Kurzbeschreibung),
        facts: specEntries(item.InstanceSpecs),
        specs: specs.filter((s) => s.key !== ALSO_KNOWN_AS_KEY),
        media: isFeatureEnabled('item-images')
          ? collectMediaAssets(item.ItemUUID, item.Grafikname, artikelNummer, { includeReadOnlyRoots: true })
          : [],
        documents: documents.map((d) => ({ name: text(d.Label) ?? d.FileName, url: `/media/${d.FilePath}` })),
        partGroups: customerPartGroups(tree)
      };
      return sendJson(res, 200, body);
    } catch (err) {
      console.error('[customer-item] Failed to load item', err);
      return sendJson(res, 500, { error: 'Artikel konnte nicht geladen werden.' });
    }
  },
  view: () => '<div class="card"><p class="muted">Customer item API</p></div>'
});

export default action;
