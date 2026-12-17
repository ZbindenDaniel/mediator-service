import { randomBytes, createHash } from 'crypto';
import type { ShopwareConfig } from '../config';
import { summarizeShopwareErrorBody } from './client';

// Admin-API write client (distinct from the store-api read client in client.ts). Admin writes
// authenticate with a bearer token — an integration's client-credentials grant, or a static token —
// NOT the sales-channel access key. Handles product resolve / create-if-missing / absolute-stock set.

export interface ShopwareAdminClientOptions {
  fetchImpl?: typeof fetch;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
  now?: () => number;
}

// One item-reference's current state, mapped to what a Shopware product needs.
export interface ShopwareProductSnapshot {
  productNumber: string;
  name: string;
  description?: string | null;
  stock: number;
  grossPrice: number | null;
  // Physical dimensions → Shopware length/width/height (mm) + weight (kg).
  lengthMm?: number | null;
  widthMm?: number | null;
  heightMm?: number | null;
  weightKg?: number | null;
  // Shopware product.active (from the published flag). Undefined ⇒ treated as false (not live).
  active?: boolean;
  // Shopartikel=1 AND approved. When explicitly false the product is never published — deactivated
  // if it already exists, skipped otherwise. Undefined is treated as eligible (back-compat for callers
  // that don't compute it).
  shopEligible?: boolean;
  shopwareProductId?: string | null;
  // Parsed Langtext/Spezifikationen → Shopware properties (group name → option value(s)). All are pushed;
  // only keys in `filterablePropertyKeys` are made storefront-filterable.
  properties?: Record<string, string | string[]> | null;
  // Property keys that should be filterable (spec-contract fields). Omitted/undefined ⇒ all filterable
  // (back-compat). An empty array ⇒ none filterable.
  filterablePropertyKeys?: string[];
  // Product images (cover first), uploaded as binary and associated to the product.
  images?: ShopwareImageInput[];
  // Variant groups (instances grouped by distinct InstanceSpecs). When ≥2, the product becomes a
  // variant parent and one child is synced per group.
  variants?: ShopwareVariantInput[];
  // Category display names to link the product to. Only EXISTING Shopware categories of these names are
  // linked (never created); an unmatched name is skipped. Additive — existing links are not removed.
  categories?: string[];
  // Tags the product should carry, and every tag the mediator manages (models/shop-tags.ts). Only managed
  // tags are ever added or removed, so tags set by hand in the shop admin survive. Omitted ⇒ tags untouched.
  tags?: string[];
  managedTags?: string[];
}

// One product image: uploadable bytes + a deterministic Shopware media file name (extension separate).
export interface ShopwareImageInput {
  mediaFileName: string;
  extension: string;
  contentType: string;
  load: () => Promise<Buffer>;
}

// One variant to sync: its defining spec options, stock, and the mediator instances it represents.
export interface ShopwareVariantInput {
  key: string;
  options: Record<string, string>;
  stock: number;
  instanceIds: string[];
  // The variant's own gross price (instance price). null/undefined ⇒ inherit the parent's price.
  grossPrice?: number | null;
}

export interface ShopwareUpsertResult {
  action: 'created' | 'updated' | 'deactivated' | 'skipped';
  productId: string | null;
  // Instance→variant(child) id assignments, so callers can persist ShopwareVariantId per instance.
  variantAssignments?: Array<{ instanceIds: string[]; variantId: string }>;
}

function uuid32(): string {
  return randomBytes(16).toString('hex');
}

// Shopware's hard-coded system default currency id (EUR), seeded in every install (Defaults::CURRENCY).
const SYSTEM_DEFAULT_CURRENCY_ID = 'b7d2554b0ce847cd82f3ac9bd1c0dfca';

// A shop order reduced to what the mediator needs to book stock: no customer, address or price data.
export interface ShopwareOrderSummary {
  id: string;
  orderNumber: string;
  // Order state machine technicalName: open | in_progress | completed | cancelled.
  orderState: string | null;
  // One technicalName per delivery: open | shipped | shipped_partially | returned | cancelled | ...
  deliveryStates: string[];
  lineItems: Array<{ productId: string; quantity: number }>;
  // Latest change across the order and its deliveries; the poll cursor advances to this.
  changedAt: string;
}

export class ShopwareAdminClient {
  private readonly fetchImpl: typeof fetch;
  private readonly logger: Pick<Console, 'info' | 'warn' | 'error'>;
  private readonly now: () => number;
  private readonly baseUrl: string;
  private readonly accessToken: string | null;
  private readonly clientId: string | null;
  private readonly clientSecret: string | null;
  private readonly salesChannelAccessKey: string | null;
  private readonly requestTimeoutMs: number;
  private token: string | null = null;
  private tokenExpiry = 0;
  private cachedTaxId: string | null;
  private cachedTaxRate: number | null = null;
  private cachedCurrencyId: string | null;
  private cachedSalesChannel: { id: string | null; currencyId: string | null } | null = null;
  // Product-media default folder id (resolved once). null = resolved-but-absent; undefined = not yet tried.
  private cachedProductMediaFolderId: string | null | undefined = undefined;
  // Property group/option ids are stable once created, so cache across jobs to avoid re-resolving.
  private readonly groupCache = new Map<string, string>();
  private readonly optionCache = new Map<string, string>();
  // Category-name → id (or null when no such category exists). Cached across jobs; the tree is user-owned.
  private readonly categoryCache = new Map<string, string | null>();
  // Tag name → id; tags are global in Shopware, so one lookup per name per client lifetime.
  private readonly tagCache = new Map<string, string>();

  constructor(private readonly config: ShopwareConfig, options: ShopwareAdminClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    if (typeof this.fetchImpl !== 'function') {
      throw new Error('fetch implementation required for ShopwareAdminClient');
    }
    this.logger = options.logger ?? console;
    this.now = options.now ?? Date.now;

    if (!config.baseUrl) {
      throw new Error('Shopware baseUrl must be configured for admin writes');
    }
    const creds = config.credentials ?? {};
    const hasClientCredentials = Boolean(creds.clientId && creds.clientSecret);
    if (!hasClientCredentials && !creds.accessToken) {
      throw new Error('Shopware admin writes need client credentials or an access token');
    }
    this.baseUrl = config.baseUrl;
    this.accessToken = creds.accessToken ?? null;
    this.clientId = creds.clientId ?? null;
    this.clientSecret = creds.clientSecret ?? null;
    this.salesChannelAccessKey = config.salesChannelAccessKey ?? null;
    this.requestTimeoutMs = Math.max(1, config.requestTimeoutMs);
    this.cachedTaxId = config.defaultTaxId ?? null;
    this.cachedCurrencyId = config.defaultCurrencyId ?? null;
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), this.requestTimeoutMs) : null;
    try {
      return await this.fetchImpl(url, controller ? { ...init, signal: controller.signal } : init);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async getToken(): Promise<string> {
    // Prefer a client-credentials grant (integration) since admin tokens expire; fall back to a
    // static access token when that is all that is configured.
    if (this.clientId && this.clientSecret) {
      const now = this.now();
      if (this.token && now < this.tokenExpiry) {
        return this.token;
      }
      const res = await this.fetchWithTimeout(new URL('/api/oauth/token', this.baseUrl).toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_type: 'client_credentials', client_id: this.clientId, client_secret: this.clientSecret })
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Shopware admin token request failed with status ${res.status}: ${summarizeShopwareErrorBody(text)}`);
      }
      const data = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!data.access_token) {
        throw new Error('Shopware admin token response missing access_token');
      }
      this.token = data.access_token;
      const ttl = Number.isFinite(data.expires_in) && (data.expires_in as number) > 0 ? (data.expires_in as number) * 1000 : 5 * 60 * 1000;
      // Refresh a minute early to avoid using a token that expires mid-request.
      this.tokenExpiry = this.now() + Math.max(0, ttl - 60_000);
      return this.token;
    }
    return this.accessToken as string;
  }

  private async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T | null> {
    const token = await this.getToken();
    const res = await this.fetchWithTimeout(new URL(path, this.baseUrl).toString(), {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = new Error(`Shopware admin ${method} ${path} failed with status ${res.status}: ${summarizeShopwareErrorBody(text)}`);
      (err as { status?: number }).status = res.status;
      throw err;
    }
    if (res.status === 204) {
      return null;
    }
    return (await res.json().catch(() => null)) as T | null;
  }

  private async resolveTaxId(): Promise<{ id: string; rate: number }> {
    // Only short-circuit once we also know the rate. A pinned SHOPWARE_DEFAULT_TAX_ID sets cachedTaxId
    // but not the rate, so we must still fetch to learn it — otherwise net would be computed as == gross.
    if (this.cachedTaxId && this.cachedTaxRate != null) {
      return { id: this.cachedTaxId, rate: this.cachedTaxRate };
    }
    const data = await this.request<{ data?: Array<{ id: string; taxRate?: number; attributes?: { taxRate?: number } }> }>(
      'POST',
      '/api/search/tax',
      { limit: 50 }
    );
    const taxes = (data?.data ?? []).map((t) => ({ id: t.id, rate: Number(t.taxRate ?? t.attributes?.taxRate ?? 0) }));
    if (!taxes.length) {
      throw new Error('Shopware has no tax rates configured; set SHOPWARE_DEFAULT_TAX_ID');
    }
    // Use the pinned tax's own rate when SHOPWARE_DEFAULT_TAX_ID is set and found; otherwise pick the
    // highest rate as the "standard" rate (heuristic when no explicit default is configured).
    const best =
      (this.cachedTaxId && taxes.find((t) => t.id === this.cachedTaxId)) ||
      [...taxes].sort((a, b) => b.rate - a.rate)[0];
    this.cachedTaxId = best.id;
    this.cachedTaxRate = best.rate;
    return best;
  }

  // Resolve the configured sales channel (its entity id + currency) by accessKey — a real, filterable
  // field. Used for the create-time price currency AND the storefront visibility. `isSystemDefault` is a
  // runtime field and cannot be filtered, so this is the correct way to get the channel's own currency.
  private async resolveSalesChannel(): Promise<{ id: string | null; currencyId: string | null }> {
    if (this.cachedSalesChannel) {
      return this.cachedSalesChannel;
    }
    let resolved: { id: string | null; currencyId: string | null } = { id: null, currencyId: null };
    if (this.salesChannelAccessKey) {
      try {
        const sc = await this.request<{ data?: Array<{ id?: string; currencyId?: string }> }>('POST', '/api/search/sales-channel', {
          filter: [{ type: 'equals', field: 'accessKey', value: this.salesChannelAccessKey }],
          includes: { sales_channel: ['id', 'currencyId'] },
          limit: 1
        });
        const row = sc?.data?.[0];
        if (row) resolved = { id: row.id ?? null, currencyId: row.currencyId ?? null };
      } catch (err) {
        this.logger.warn?.('[shopware-admin-client] Failed to resolve sales channel; using defaults', err);
      }
    }
    // Cache only a real answer (channel id present), so a transient failure doesn't pin defaults.
    if (resolved.id) this.cachedSalesChannel = resolved;
    return resolved;
  }

  // Resolve the "Product Media" default folder id. Media created outside a folder has no thumbnail
  // configuration, so Shopware never generates thumbnails for it and admin/storefront previews render
  // blank — placing product images in this folder is what makes the preview work.
  private async resolveProductMediaFolderId(): Promise<string | null> {
    if (this.cachedProductMediaFolderId !== undefined) return this.cachedProductMediaFolderId;
    let folderId: string | null = null;
    try {
      const res = await this.request<{ data?: Array<{ id?: string }> }>('POST', '/api/search/media-folder', {
        filter: [{ type: 'equals', field: 'defaultFolder.entity', value: 'product' }],
        includes: { media_folder: ['id'] },
        limit: 1
      });
      folderId = res?.data?.[0]?.id ?? null;
    } catch (err) {
      this.logger.warn?.('[shopware-admin-client] Failed to resolve product media folder; uploading unassigned', err);
    }
    this.cachedProductMediaFolderId = folderId;
    return folderId;
  }

  private async resolveCurrencyId(): Promise<string> {
    if (this.cachedCurrencyId) {
      return this.cachedCurrencyId;
    }
    const channel = await this.resolveSalesChannel();
    if (channel.currencyId) {
      this.cachedCurrencyId = channel.currencyId;
      return channel.currencyId;
    }
    // Fall back to Shopware's well-known system default currency id (EUR, always seeded), uncached.
    return SYSTEM_DEFAULT_CURRENCY_ID;
  }

  // A persisted ShopwareProductId can go stale (the shop DB gets reset/re-imported while the mediator
  // keeps its mapping) — a blind PATCH on it fails with WRITE_TYPE_INTEND_ERROR. Verify the cached id
  // still exists, else fall back to the productNumber lookup so the product is re-created.
  async resolveExistingProductId(snapshot: ShopwareProductSnapshot): Promise<string | null> {
    if (snapshot.shopwareProductId) {
      if (await this.productExists(snapshot.shopwareProductId)) {
        return snapshot.shopwareProductId;
      }
      this.logger.warn?.('[shopware-admin] Cached ShopwareProductId no longer exists; resolving by productNumber', {
        productNumber: snapshot.productNumber,
        shopwareProductId: snapshot.shopwareProductId
      });
    }
    return this.findProductIdByNumber(snapshot.productNumber);
  }

  private async productExists(id: string): Promise<boolean> {
    const data = await this.request<{ data?: string[] }>('POST', '/api/search-ids/product', {
      filter: [{ type: 'equals', field: 'id', value: id }],
      limit: 1
    });
    return (data?.data?.length ?? 0) > 0;
  }

  // Orders created or changed (order or delivery state) strictly after `sinceIso`, oldest change first.
  // Read-only; the line items' productId is the variant (child) id or the plain product id.
  async listOrdersChangedSince(sinceIso: string, limit = 100, page = 1): Promise<ShopwareOrderSummary[]> {
    const after = { type: 'range', parameters: { gt: sinceIso } };
    const data = await this.request<{ data?: Array<Record<string, any>> }>('POST', '/api/search/order', {
      page,
      limit,
      filter: [{
        type: 'multi',
        operator: 'or',
        // A delivery state change (e.g. → shipped) touches order_delivery, not necessarily the order row.
        queries: [
          { ...after, field: 'createdAt' },
          { ...after, field: 'updatedAt' },
          { ...after, field: 'deliveries.updatedAt' }
        ]
      }],
      sort: [{ field: 'createdAt', order: 'ASC' }],
      associations: {
        stateMachineState: {},
        lineItems: {},
        deliveries: { associations: { stateMachineState: {} } }
      },
      includes: {
        order: ['id', 'orderNumber', 'createdAt', 'updatedAt', 'stateMachineState', 'lineItems', 'deliveries'],
        order_line_item: ['productId', 'referencedId', 'quantity', 'type'],
        order_delivery: ['updatedAt', 'createdAt', 'stateMachineState'],
        state_machine_state: ['technicalName']
      }
    });
    return (data?.data ?? []).map(normalizeShopwareOrder).filter((o): o is ShopwareOrderSummary => o !== null);
  }

  async findProductIdByNumber(productNumber: string): Promise<string | null> {
    const data = await this.request<{ data?: Array<{ id: string }> }>('POST', '/api/search/product', {
      filter: [{ type: 'equals', field: 'productNumber', value: productNumber }],
      includes: { product: ['id'] },
      limit: 1
    });
    return data?.data?.[0]?.id ?? null;
  }

  // The mediator-authoritative product fields (everything but stock's identity), shared by create+update
  // so an existing product is refreshed with the same data a new one is created with — not just stock.
  // Shopware price entry (gross is mediator-authoritative; net derived from the resolved tax rate).
  private async buildPriceEntry(gross: number): Promise<Array<Record<string, unknown>>> {
    const [{ rate }, currencyId] = await Promise.all([this.resolveTaxId(), this.resolveCurrencyId()]);
    const net = rate > 0 ? Number((gross / (1 + rate / 100)).toFixed(4)) : gross;
    return [{ currencyId, gross, net, linked: true }];
  }

  private async buildProductFields(snapshot: ShopwareProductSnapshot): Promise<Record<string, unknown>> {
    const fields: Record<string, unknown> = {
      name: snapshot.name || snapshot.productNumber,
      stock: Math.max(0, Math.trunc(snapshot.stock)),
      active: snapshot.active ?? false,
      price: await this.buildPriceEntry(snapshot.grossPrice ?? 0)
    };
    // Only send description when we have one, so an empty mediator value doesn't clobber the product.
    if (snapshot.description) {
      fields.description = snapshot.description;
    }
    // Dimensions: send each only when set (Shopware expects mm for length/width/height, kg for weight).
    if (snapshot.lengthMm != null) fields.length = snapshot.lengthMm;
    if (snapshot.widthMm != null) fields.width = snapshot.widthMm;
    if (snapshot.heightMm != null) fields.height = snapshot.heightMm;
    if (snapshot.weightKg != null) fields.weight = snapshot.weightKg;
    return fields;
  }

  // Ensure a property group exists for `name` with the requested `filterable` flag; returns its id
  // (cached). An existing group whose flag differs is PATCHed to `filterable` so a changed spec-contract
  // whitelist heals over-/under-filtered groups on the next sync.
  private async ensurePropertyGroup(name: string, filterable: boolean): Promise<string> {
    const key = name.trim();
    const cached = this.groupCache.get(key);
    if (cached) return cached;
    const found = await this.request<{ data?: Array<{ id: string; filterable?: boolean }> }>('POST', '/api/search/property-group', {
      filter: [{ type: 'equals', field: 'name', value: key }],
      includes: { property_group: ['id', 'filterable'] },
      limit: 1
    });
    const existing = found?.data?.[0];
    let id = existing?.id ?? null;
    if (!id) {
      id = uuid32();
      await this.request('POST', '/api/property-group', {
        id,
        name: key,
        displayType: 'text',
        sortingType: 'alphanumeric',
        filterable
      });
    } else if (existing && existing.filterable !== filterable) {
      await this.request('PATCH', `/api/property-group/${id}`, { id, filterable });
    }
    this.groupCache.set(key, id);
    return id;
  }

  // Ensure an option `value` exists within a group; returns its id (cached per group+value).
  private async ensurePropertyOption(groupId: string, value: string): Promise<string> {
    const v = value.trim();
    const cacheKey = `${groupId} ${v}`;
    const cached = this.optionCache.get(cacheKey);
    if (cached) return cached;
    const found = await this.request<{ data?: Array<{ id: string }> }>('POST', '/api/search/property-group-option', {
      filter: [
        { type: 'equals', field: 'groupId', value: groupId },
        { type: 'equals', field: 'name', value: v }
      ],
      includes: { property_group_option: ['id'] },
      limit: 1
    });
    let id = found?.data?.[0]?.id ?? null;
    if (!id) {
      id = uuid32();
      await this.request('POST', '/api/property-group-option', { id, groupId, name: v });
    }
    this.optionCache.set(cacheKey, id);
    return id;
  }

  // A property key is filterable when it's a recognized spec-contract field. `filterableKeys` undefined
  // ⇒ everything filterable (back-compat / no contract info); a set (even empty) restricts it.
  private isFilterableKey(name: string, filterableKeys?: Set<string>): boolean {
    return filterableKeys ? filterableKeys.has(name.trim()) : true;
  }

  // Set the product's property associations to exactly the options implied by `payload` (group name →
  // value(s)). All keys are pushed as properties; only those in `filterableKeys` are made filterable.
  async syncProductProperties(
    productId: string,
    payload: Record<string, string | string[]>,
    filterableKeys?: string[] | Set<string>
  ): Promise<void> {
    const filterSet = filterableKeys ? new Set(filterableKeys) : undefined;
    const desired = new Set<string>();
    for (const [group, raw] of Object.entries(payload)) {
      const groupName = group.trim();
      if (!groupName) continue;
      const values = Array.isArray(raw) ? raw : [raw];
      let groupId: string | null = null;
      for (const value of values) {
        const v = String(value ?? '').trim();
        if (!v) continue;
        groupId = groupId ?? (await this.ensurePropertyGroup(groupName, this.isFilterableKey(groupName, filterSet)));
        desired.add(await this.ensurePropertyOption(groupId, v));
      }
    }

    const current = await this.request<{ data?: Array<{ id: string }> }>('GET', `/api/product/${productId}/properties?limit=500`);
    const currentIds = new Set((current?.data ?? []).map((o) => o.id));
    const toRemove = [...currentIds].filter((id) => !desired.has(id));

    // Robust to either Shopware association-write semantic: PATCH the full desired list (a "replace"
    // build lands exactly this; an "upsert" build just adds), then explicitly delete anything stale
    // (a no-op 404 if the replace already removed it).
    const desiredIds = [...desired];
    if (desiredIds.length) {
      await this.request('PATCH', `/api/product/${productId}`, { id: productId, properties: desiredIds.map((id) => ({ id })) });
    }
    for (const id of toRemove) {
      try {
        await this.request('DELETE', `/api/product/${productId}/properties/${id}`);
      } catch (err) {
        if ((err as { status?: number }).status !== 404) throw err;
      }
    }
  }

  // Resolve a category id by its name (default language). Returns null (cached) when no such category
  // exists — categories are user-owned, so we link to existing ones and never create.
  private async resolveCategoryIdByName(name: string): Promise<string | null> {
    const key = name.trim();
    if (!key) return null;
    if (this.categoryCache.has(key)) return this.categoryCache.get(key) ?? null;
    const res = await this.request<{ data?: Array<{ id: string }> }>('POST', '/api/search/category', {
      filter: [{ type: 'equals', field: 'name', value: key }],
      includes: { category: ['id'] },
      limit: 2
    });
    const rows = res?.data ?? [];
    if (!rows.length) {
      this.logger.warn?.('[shopware-admin-client] No Shopware category named "%s"; skipping link', key);
      this.categoryCache.set(key, null);
      return null;
    }
    if (rows.length > 1) {
      // Name isn't unique across the tree; take the first and note the ambiguity so it can be mapped.
      this.logger.warn?.('[shopware-admin-client] Multiple Shopware categories named "%s"; linking the first', key);
    }
    const id = rows[0].id;
    this.categoryCache.set(key, id);
    return id;
  }

  // Link the product to existing Shopware categories matching `names`. Additive: we PATCH the desired
  // links but never remove existing ones (the category tree is user-owned — a manual assignment must
  // survive). Unmatched names are skipped (self-heals on re-sync once the category exists).
  async syncProductCategories(productId: string, names: string[]): Promise<void> {
    const ids = new Set<string>();
    for (const name of names) {
      const id = await this.resolveCategoryIdByName(name);
      if (id) ids.add(id);
    }
    if (!ids.size) return;
    await this.request('PATCH', `/api/product/${productId}`, {
      id: productId,
      categories: [...ids].map((id) => ({ id }))
    });
  }

  // Tag id for `name`, created when missing (tags are plain global labels, unlike categories).
  private async ensureTag(name: string): Promise<string> {
    const key = name.trim();
    const cached = this.tagCache.get(key);
    if (cached) return cached;
    const found = await this.request<{ data?: Array<{ id: string }> }>('POST', '/api/search/tag', {
      filter: [{ type: 'equals', field: 'name', value: key }],
      includes: { tag: ['id'] },
      limit: 1
    });
    let id = found?.data?.[0]?.id ?? null;
    if (!id) {
      id = uuid32();
      await this.request('POST', '/api/tag', { id, name: key });
    }
    this.tagCache.set(key, id);
    return id;
  }

  // Bring the mediator-managed tags of a product in line with `desired`. Tags outside `managed` are never
  // touched, so a tag set by hand in the shop admin survives every sync.
  async syncProductTags(productId: string, desired: string[], managed: string[]): Promise<void> {
    const managedSet = new Set(managed.map((t) => t.trim()).filter(Boolean));
    const desiredNames = new Set(desired.map((t) => t.trim()).filter((t) => t && managedSet.has(t)));
    const current = await this.request<{ data?: Array<{ id: string; name?: string }> }>('GET', `/api/product/${productId}/tags?limit=500`);
    const currentRows = current?.data ?? [];
    const currentNames = new Set(currentRows.map((t) => (t.name ?? '').trim()));

    const toAdd: string[] = [];
    for (const name of desiredNames) {
      if (!currentNames.has(name)) toAdd.push(await this.ensureTag(name));
    }
    if (toAdd.length) {
      await this.request('PATCH', `/api/product/${productId}`, { id: productId, tags: toAdd.map((id) => ({ id })) });
    }
    for (const tag of currentRows) {
      const name = (tag.name ?? '').trim();
      if (!managedSet.has(name) || desiredNames.has(name)) continue;
      try {
        await this.request('DELETE', `/api/product/${productId}/tags/${tag.id}`);
      } catch (err) {
        if ((err as { status?: number }).status !== 404) throw err;
      }
    }
  }

  // Ensure a Shopware media entity exists for the image (search by fileName; create + upload the binary
  // if missing), returning its media id. Idempotent: a re-sync reuses the existing media.
  private async ensureMedia(image: ShopwareImageInput): Promise<string | null> {
    const found = await this.request<{ data?: Array<{ id: string }> }>('POST', '/api/search/media', {
      filter: [{ type: 'equals', field: 'fileName', value: image.mediaFileName }],
      includes: { media: ['id'] },
      limit: 1
    });
    const existing = found?.data?.[0]?.id;
    if (existing) return existing;

    const mediaId = uuid32();
    // Assign the product-media folder so Shopware generates thumbnails (else the preview is blank).
    const mediaFolderId = await this.resolveProductMediaFolderId();
    await this.request('POST', '/api/media', mediaFolderId ? { id: mediaId, mediaFolderId } : { id: mediaId });
    let bytes: Buffer;
    try {
      bytes = await image.load();
    } catch (err) {
      this.logger.warn?.('[shopware-admin-client] Failed to read image bytes; skipping', { fileName: image.mediaFileName, err });
      return null;
    }
    // Binary upload: raw bytes with the image content type; Shopware names it via query params.
    const url = new URL(`/api/_action/media/${mediaId}/upload`, this.baseUrl);
    url.searchParams.set('extension', image.extension);
    url.searchParams.set('fileName', image.mediaFileName);
    const token = await this.getToken();
    const res = await this.fetchWithTimeout(url.toString(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': image.contentType },
      body: bytes as BodyInit
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      this.logger.warn?.('[shopware-admin-client] Media upload failed; skipping image', {
        fileName: image.mediaFileName,
        status: res.status,
        detail: summarizeShopwareErrorBody(text)
      });
      return null;
    }
    return mediaId;
  }

  // Upload each image and set the product's media list (cover = first). Deterministic product_media ids
  // keep it idempotent. A failed image is skipped, never fatal to the rest of the sync.
  async syncProductImages(productId: string, images: ShopwareImageInput[]): Promise<void> {
    const media: Array<{ id: string; mediaId: string; position: number }> = [];
    let position = 0;
    for (const image of images) {
      const mediaId = await this.ensureMedia(image);
      if (!mediaId) continue;
      const productMediaId = createHash('sha1').update(`${productId}:${mediaId}`).digest('hex').slice(0, 32);
      media.push({ id: productMediaId, mediaId, position: position++ });
    }
    if (!media.length) return;
    await this.request('PATCH', `/api/product/${productId}`, {
      id: productId,
      media,
      coverId: media[0].id
    });
  }

  // Idempotent product sync. When the item is NOT shop-eligible (not a shop article, or unapproved) it
  // is never published: deactivated if it already exists in Shopware, skipped otherwise. When eligible,
  // full mediator-authoritative data (name, description, price, active, stock) is written on both create
  // and update, then its filterable properties are reconciled.
  async upsertProduct(snapshot: ShopwareProductSnapshot): Promise<ShopwareUpsertResult> {
    const existingId = await this.resolveExistingProductId(snapshot);

    if (snapshot.shopEligible === false) {
      if (existingId) {
        // Was in the shop, now must not be — unpublish rather than delete. Cascade to variant children
        // so a deactivated product never leaves a sellable variant live.
        await this.request('PATCH', `/api/product/${existingId}`, { id: existingId, active: false });
        await this.deactivateVariantChildren(existingId);
        return { action: 'deactivated', productId: existingId };
      }
      return { action: 'skipped', productId: null };
    }

    const fields = await this.buildProductFields(snapshot);
    let result: ShopwareUpsertResult;
    if (existingId) {
      await this.request('PATCH', `/api/product/${existingId}`, { id: existingId, ...fields });
      result = { action: 'updated', productId: existingId };
    } else {
      const { id: taxId } = await this.resolveTaxId();
      const id = uuid32();
      const createBody: Record<string, unknown> = { id, productNumber: snapshot.productNumber, taxId, ...fields };
      // Assign storefront visibility for the configured sales channel so a published (active) product
      // actually appears — without a visibility entry, active alone keeps it out of the storefront.
      const channel = await this.resolveSalesChannel();
      if (channel.id) {
        createBody.visibilities = [{ salesChannelId: channel.id, visibility: 30 }];
      }
      await this.request('POST', '/api/product', createBody);
      result = { action: 'created', productId: id };
    }

    if (result.productId && snapshot.properties && Object.keys(snapshot.properties).length > 0) {
      await this.syncProductProperties(result.productId, snapshot.properties, snapshot.filterablePropertyKeys);
    }
    if (result.productId && snapshot.categories && snapshot.categories.length > 0) {
      await this.syncProductCategories(result.productId, snapshot.categories);
    }
    if (result.productId && snapshot.managedTags && snapshot.managedTags.length > 0) {
      await this.syncProductTags(result.productId, snapshot.tags ?? [], snapshot.managedTags);
    }
    if (result.productId && snapshot.images && snapshot.images.length > 0) {
      await this.syncProductImages(result.productId, snapshot.images);
    }
    if (result.productId && snapshot.variants && snapshot.variants.length >= 2) {
      result.variantAssignments = await this.syncVariants(
        result.productId,
        snapshot.productNumber,
        snapshot.variants,
        snapshot.active ?? false,
        snapshot.filterablePropertyKeys ? new Set(snapshot.filterablePropertyKeys) : undefined
      );
    } else if (result.productId) {
      // No longer a variant parent (dropped below 2 instances): retire any children a previous
      // variant sync left behind, so they don't linger as sellable variants under a plain product.
      await this.deactivateVariantChildren(result.productId);
    }
    return result;
  }

  // Turn the product into a variant parent: declare the InstanceSpecs axes on the parent's configurator,
  // then upsert one child product per variant group (parentId + options + stock + its own instance price,
  // inheriting tax/visibility — and the price when it has none — from the parent). Stale children (a spec combo that no longer exists) are deactivated +
  // zeroed. Returns instance→child-id assignments for ShopwareVariantId persistence.
  private async syncVariants(
    parentId: string,
    parentNumber: string,
    variants: ShopwareVariantInput[],
    active: boolean,
    filterableKeys?: Set<string>
  ): Promise<Array<{ instanceIds: string[]; variantId: string }>> {
    const allOptionIds = new Set<string>();
    const desired: Array<{ productNumber: string; optionIds: string[]; stock: number; instanceIds: string[]; price: Array<Record<string, unknown>> | null }> = [];
    for (const v of variants) {
      const optionIds: string[] = [];
      for (const [group, value] of Object.entries(v.options)) {
        const g = group.trim();
        const val = String(value ?? '').trim();
        if (!g || !val) continue;
        // Variant-axis groups follow the same rule: only spec-contract fields are filterable (itemUUID
        // and Zustand are variant axes, not storefront filters).
        const groupId = await this.ensurePropertyGroup(g, this.isFilterableKey(g, filterableKeys));
        const optId = await this.ensurePropertyOption(groupId, val);
        optionIds.push(optId);
        allOptionIds.add(optId);
      }
      // Deterministic child productNumber so a re-sync finds the same variant.
      const suffix = createHash('sha1').update(v.key).digest('hex').slice(0, 10);
      // Each instance has its own price (grade/override); null makes the child inherit the parent's price.
      const price = v.grossPrice != null && v.grossPrice > 0 ? await this.buildPriceEntry(v.grossPrice) : null;
      desired.push({ productNumber: `${parentNumber}.${suffix}`, optionIds, stock: v.stock, instanceIds: v.instanceIds, price });
    }

    // Declare which options participate as variant axes. uniq.product_configurator_setting is on
    // (product, version, option), so a PATCH entry must reuse the EXISTING row's id for an option that
    // already has one — sending a fresh id makes Shopware INSERT and hit 1062. Reusing existing ids also
    // heals rows created before ids were deterministic and absorbs the added itemUUID axis. New options
    // get a deterministic id (idempotent within a run); stale axes are removed (404-tolerant).
    if (allOptionIds.size) {
      const current = await this.request<{ data?: Array<{ id: string; optionId?: string }> }>('POST', '/api/search/product-configurator-setting', {
        filter: [{ type: 'equals', field: 'productId', value: parentId }],
        includes: { product_configurator_setting: ['id', 'optionId'] },
        limit: 500
      });
      const settingIdByOption = new Map<string, string>();
      for (const s of current?.data ?? []) {
        if (s.optionId) settingIdByOption.set(s.optionId, s.id);
      }
      await this.request('PATCH', `/api/product/${parentId}`, {
        id: parentId,
        configuratorSettings: [...allOptionIds].map((optionId) => ({
          id: settingIdByOption.get(optionId) ?? createHash('sha1').update(`${parentId}:${optionId}`).digest('hex').slice(0, 32),
          optionId
        }))
      });
      for (const [optionId, settingId] of settingIdByOption) {
        if (allOptionIds.has(optionId)) continue;
        try {
          await this.request('DELETE', `/api/product-configurator-setting/${settingId}`);
        } catch (err) {
          if ((err as { status?: number }).status !== 404) throw err;
        }
      }
    }

    const assignments: Array<{ instanceIds: string[]; variantId: string }> = [];
    const desiredNumbers = new Set(desired.map((d) => d.productNumber));
    for (const d of desired) {
      const existingId = await this.findProductIdByNumber(d.productNumber);
      if (existingId) {
        // A variant's identity (its options) is fixed by its key; only stock/active/price change on update.
        await this.request('PATCH', `/api/product/${existingId}`, { id: existingId, stock: Math.max(0, Math.trunc(d.stock)), active, price: d.price });
        assignments.push({ instanceIds: d.instanceIds, variantId: existingId });
      } else {
        const id = uuid32();
        await this.request('POST', '/api/product', {
          id,
          productNumber: d.productNumber,
          parentId,
          stock: Math.max(0, Math.trunc(d.stock)),
          active,
          ...(d.price ? { price: d.price } : {}),
          options: d.optionIds.map((oid) => ({ id: oid }))
        });
        assignments.push({ instanceIds: d.instanceIds, variantId: id });
      }
    }

    // Retire children whose spec combo no longer exists (deactivate + zero stock rather than delete).
    const existingChildren = await this.request<{ data?: Array<{ id: string; productNumber?: string }> }>('POST', '/api/search/product', {
      filter: [{ type: 'equals', field: 'parentId', value: parentId }],
      includes: { product: ['id', 'productNumber'] },
      limit: 500
    });
    for (const child of existingChildren?.data ?? []) {
      if (child.productNumber && !desiredNumbers.has(child.productNumber)) {
        await this.request('PATCH', `/api/product/${child.id}`, { id: child.id, active: false, stock: 0 });
      }
    }

    return assignments;
  }

  // Deactivate + zero every variant child of a parent. Used when the parent is unpublished (a
  // deactivated product must not leave sellable variants live) or when a ref drops back below 2
  // instances (the single-product path no longer calls syncVariants, so leftover children must be retired).
  private async deactivateVariantChildren(parentId: string): Promise<void> {
    const children = await this.request<{ data?: Array<{ id: string }> }>('POST', '/api/search/product', {
      filter: [{ type: 'equals', field: 'parentId', value: parentId }],
      includes: { product: ['id'] },
      limit: 500
    });
    for (const child of children?.data ?? []) {
      await this.request('PATCH', `/api/product/${child.id}`, { id: child.id, active: false, stock: 0 });
    }
  }
}

function latestIso(values: unknown[]): string | null {
  let best: string | null = null;
  for (const v of values) {
    if (typeof v === 'string' && v && (!best || Date.parse(v) > Date.parse(best))) best = v;
  }
  return best;
}

export function normalizeShopwareOrder(raw: Record<string, any>): ShopwareOrderSummary | null {
  const id = typeof raw?.id === 'string' ? raw.id : null;
  const orderNumber = typeof raw?.orderNumber === 'string' ? raw.orderNumber.trim() : '';
  if (!id || !orderNumber) return null;
  const deliveries: Array<Record<string, any>> = Array.isArray(raw.deliveries) ? raw.deliveries : [];
  const quantities = new Map<string, number>();
  for (const li of Array.isArray(raw.lineItems) ? raw.lineItems : []) {
    // Only real products carry stock; promotions/credits/custom lines are ignored.
    if (li?.type && li.type !== 'product') continue;
    const productId = typeof li?.productId === 'string' && li.productId ? li.productId
      : typeof li?.referencedId === 'string' && li.referencedId ? li.referencedId : null;
    const quantity = Math.trunc(Number(li?.quantity) || 0);
    if (!productId || quantity <= 0) continue;
    quantities.set(productId, (quantities.get(productId) ?? 0) + quantity);
  }
  const changedAt = latestIso([raw.createdAt, raw.updatedAt, ...deliveries.flatMap((d) => [d?.createdAt, d?.updatedAt])]);
  if (!changedAt) return null;
  return {
    id,
    orderNumber,
    orderState: typeof raw.stateMachineState?.technicalName === 'string' ? raw.stateMachineState.technicalName : null,
    deliveryStates: deliveries
      .map((d) => d?.stateMachineState?.technicalName)
      .filter((t): t is string => typeof t === 'string' && t.length > 0),
    lineItems: [...quantities.entries()].map(([productId, quantity]) => ({ productId, quantity })),
    changedAt
  };
}

export function createShopwareAdminClient(
  config: ShopwareConfig,
  options: ShopwareAdminClientOptions = {}
): ShopwareAdminClient {
  return new ShopwareAdminClient(config, options);
}
