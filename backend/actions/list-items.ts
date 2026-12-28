// TODO(agent): add action tests.
import type { IncomingMessage, ServerResponse } from 'http';
import { AGENTIC_RUN_STATUSES, type AgenticRunStatus } from '../../models/agentic-statuses';
import { groupItemsForResponse } from '../lib/itemGrouping';
import { currentIdentity } from '../lib/ownership';
import { isViewer } from '../lib/viewer-access';
import { customerListRow } from '../lib/customer-item';
import { loadPartNumbers } from '../lib/part-numbers';
import { getPricingConfig, instancePriceFields } from '../lib/pricing';
import { defineHttpAction } from './index';

// TODO(agent): Confirm zero-stock list filter logging remains aligned with DB query filtering.
// TODO(filters-api): Share filter parsing with other listing endpoints once navigation keeps filters in sync.
// TODO(item-entity-filter): Revisit reference union performance once catalogue browsing expands beyond the item list.
// TODO(subcategory-filter): Confirm whether Unterkategorien_B should be matched alongside Unterkategorien_A.
// TODO(grouped-items): Remove legacy flat items response once frontend consumes groupedItems.
// TODO(agentic-runs): Monitor list payloads for missing Artikel_Nummer values after agentic join alignment.

type ItemEntityFilter = 'all' | 'instances' | 'references';

type ItemListFilterParams = {
  searchTerm: string;
  subcategoryFilter: string;
  boxFilter: string;
  // null = no agentic-status filter (show all). Array = statuses to show (empty = show none).
  agenticStatuses: AgenticRunStatus[] | null;
  showUnplaced: boolean;
  entityFilter: ItemEntityFilter;
};

const DEFAULT_FILTERS: ItemListFilterParams = {
  searchTerm: '',
  subcategoryFilter: '',
  boxFilter: '',
  agenticStatuses: null,
  showUnplaced: false,
  entityFilter: 'instances'
};

function parseItemListFilters(req: IncomingMessage): ItemListFilterParams {
  try {
    const url = new URL(req.url || '/api/items', 'http://localhost');
    const searchParams = url.searchParams;

    const searchTerm = (searchParams.get('search') || searchParams.get('searchTerm') || '').trim();
    const rawSubcategory = searchParams.get('subcategory') || searchParams.get('subcategoryFilter');
    if (rawSubcategory !== null && rawSubcategory.trim() === '') {
      console.warn('Ignoring empty subcategory filter value');
    }
    const subcategoryFilter = (rawSubcategory || '').trim();
    const boxFilter = (searchParams.get('box') || searchParams.get('boxFilter') || '').trim();
    // Multi-select: repeated agenticStatus params. Absent param → null (no filter). Any present
    // value that isn't a known status (e.g. the '__none__' sentinel) drops out, so an explicit
    // empty selection yields [] → "match nothing".
    const rawAgenticStatuses = searchParams.getAll('agenticStatus');
    const agenticStatuses: AgenticRunStatus[] | null =
      rawAgenticStatuses.length === 0
        ? null
        : rawAgenticStatuses
            .map((value) => value.trim())
            .filter((value): value is AgenticRunStatus =>
              AGENTIC_RUN_STATUSES.includes(value as AgenticRunStatus));
    const showUnplacedRaw = (searchParams.get('showUnplaced') || '').toLowerCase();
    const showUnplaced = ['1', 'true', 'yes'].includes(showUnplacedRaw);
    const entityFilterRaw = (searchParams.get('entityFilter') || '').toLowerCase();
    const entityFilter: ItemEntityFilter = ['instances', 'references', 'all'].includes(entityFilterRaw)
      ? (entityFilterRaw as ItemEntityFilter)
      : DEFAULT_FILTERS.entityFilter;

    return {
      searchTerm,
      subcategoryFilter,
      boxFilter,
      agenticStatuses,
      showUnplaced,
      entityFilter
    };
  } catch (err) {
    console.warn('Falling back to default item list filters', err);
    return { ...DEFAULT_FILTERS };
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const action = defineHttpAction({
  key: 'list-items',
  label: 'List items',
  appliesTo: () => false,
  matches: (path, method) => path === '/api/items' && method === 'GET',
  async handle(_req: IncomingMessage, res: ServerResponse, ctx: any) {
    try {
      try {
        console.info('list-items zero-stock filter active');
      } catch (logError) {
        console.warn('Failed to log list-items zero-stock filter status', logError);
      }
      const filters = parseItemListFilters(_req);
      // References have no stock; customers only see what is there. (Instances are in-stock only anyway.)
      const forCustomer = isViewer(currentIdentity());
      if (forCustomer) filters.entityFilter = 'instances';
      const searchTerm = filters.searchTerm ? `%${filters.searchTerm.toLowerCase()}%` : null;
      const subcategoryFilter = filters.subcategoryFilter
        ? `%${filters.subcategoryFilter.toLowerCase()}%`
        : null;
      const boxFilter = filters.boxFilter ? `%${filters.boxFilter.toLowerCase()}%` : null;
      const bindings = {
        searchTerm,
        subcategoryFilter,
        boxFilter,
        agenticStatuses: filters.agenticStatuses,
        unplacedOnly: filters.showUnplaced ? 1 : 0
      };

      const instanceRows =
        filters.entityFilter === 'references' ? [] : await ctx.listItemsWithFilters(bindings);
      // The price of this unit (by condition), same as on the detail page; not the as-new base price.
      const pricing = getPricingConfig();
      // Only extends the search, so a failure here must not cost the list.
      const partNumbers = instanceRows.length === 0 ? new Map<string, string[]>() : await loadPartNumbers().catch((err) => {
        console.error('[list-items] Failed to load part numbers; searching without them', err);
        return new Map<string, string[]>();
      });
      const instanceItems = instanceRows
        .map((row: Record<string, unknown>) => {
          const numbers = partNumbers.get(String(row.ItemUUID));
          return { ...row, ...instancePriceFields(row, pricing), ...(numbers ? { PartNumbers: numbers } : {}) };
        })
        .map((row: Record<string, unknown>) => (forCustomer ? customerListRow(row) : row));
      const referenceItems =
        filters.entityFilter === 'instances' ? [] : await ctx.listItemReferencesWithFilters(bindings);
      const items = [...instanceItems, ...referenceItems];
      const groupedItems = groupItemsForResponse(instanceItems, { logger: console });

      try {
        const emptyArtikel = items.filter(
          (item: { Artikel_Nummer?: string | null }) => !item?.Artikel_Nummer || !item.Artikel_Nummer.trim()
        );
        if (emptyArtikel.length > 0) {
          console.warn('list-items response includes rows with empty Artikel_Nummer', {
            count: emptyArtikel.length
          });
        }
      } catch (logError) {
        console.warn('Failed to log empty Artikel_Nummer rows for list-items', logError);
      }

      console.log('list-items', {
        count: items.length,
        groupedCount: groupedItems.length,
        filters: {
          ...filters,
          agenticStatuses: filters.agenticStatuses ?? 'any'
        }
      });
      sendJson(res, 200, { items, groupedItems });
    } catch (err) {
      console.error('List items failed', err);
      sendJson(res, 500, { error: (err as Error).message });
    }
  },
  view: () => '<div class="card"><p class="muted">List items API</p></div>'
});

export default action;
