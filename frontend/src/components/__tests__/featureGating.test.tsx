import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Feature, FeaturesContext } from '../../context/FeaturesContext';
import type { FeatureSet } from '../../context/FeaturesContext';
import { FEATURE_KEYS } from '../../../../models/features';
import { ITEM_TAB_FEATURES, BOX_TAB_FEATURES, resolveTab } from '../../lib/tabFeatures';
import ShopBadge from '../ShopBadge';
import BulkItemActionBar from '../BulkItemActionBar';
import { MemoryRouter } from 'react-router-dom';
import BoxList from '../BoxList';
import { ItemDetailsFields } from '../forms/itemFormShared';

const allOn = Object.fromEntries(FEATURE_KEYS.map((k) => [k, true])) as FeatureSet;
const with_ = (overrides: Partial<FeatureSet>): FeatureSet => ({ ...allOn, ...overrides });

describe('resolveTab', () => {
  it('keeps an enabled tab', () => {
    expect(resolveTab('images', 'instance', ITEM_TAB_FEATURES, allOn)).toBe('images');
  });

  it('falls back to the default tab when the requested one is disabled (old ?tab= links)', () => {
    expect(resolveTab('ki', 'instance', ITEM_TAB_FEATURES, with_({ agentic: false }))).toBe('instance');
    expect(resolveTab('notizen', 'info', BOX_TAB_FEATURES, with_({ 'box-notes': false }))).toBe('info');
  });

  it('treats unlisted tabs as core and uses the default when none is requested', () => {
    expect(resolveTab('reference', 'instance', ITEM_TAB_FEATURES, with_({ agentic: false }))).toBe('reference');
    expect(resolveTab(null, 'info', BOX_TAB_FEATURES, allOn)).toBe('info');
  });
});

describe('Feature gating in components', () => {
  const render = (features: FeatureSet, node: React.ReactElement) =>
    renderToStaticMarkup(<FeaturesContext.Provider value={features}>{node}</FeaturesContext.Provider>);

  it('<Feature> renders children only while the feature is on', () => {
    expect(render(allOn, <Feature name="stubs"><span>Fundsachen</span></Feature>)).toContain('Fundsachen');
    expect(render(with_({ stubs: false }), <Feature name="stubs"><span>Fundsachen</span></Feature>)).toBe('');
  });

  it('self-gated widgets disappear with their feature', () => {
    expect(render(allOn, <ShopBadge compact shopartikel={1} publishedStatus="yes" />)).toContain('shop-badge');
    expect(render(with_({ shopware: false }), <ShopBadge compact shopartikel={1} publishedStatus="yes" />)).toBe('');
  });

  it('bulk bar hides Kivi Sync and Shop Sync with their features', () => {
    const bar = <BulkItemActionBar selectedIds={['I-1']} onClearSelection={() => undefined} />;
    expect(render(allOn, bar)).toContain('Kivi Sync');
    const off = render(with_({ 'erp-sync': false, shopware: false }), bar);
    expect(off).not.toContain('Kivi Sync');
    expect(off).not.toContain('Shop Sync');
    expect(off).not.toContain('Shopstatus');
  });

  it('item form hides the shop switches with shopware', () => {
    const form = <ItemDetailsFields form={{} as any} onUpdate={() => undefined} />;
    for (const label of ['Veröffentlich-Status', 'Shopartikel', 'Mietware']) {
      expect(render(allOn, form)).toContain(label);
      expect(render(with_({ shopware: false }), form)).not.toContain(label);
    }
  });

  it('box list hides the Inventur filter, sort and column with inventory', () => {
    const noop = () => undefined;
    const list = (
      <MemoryRouter>
        <BoxList
          boxes={[{ BoxID: 'B-1' } as any]} searchValue="" sortKey="updatedAt" typeFilter="all" locationFilter="all"
          inventoryFilter="all" pendingCount={0} onSearchChange={noop} onSortChange={noop} onTypeFilterChange={noop}
          onLocationFilterChange={noop} onInventoryFilterChange={noop}
        />
      </MemoryRouter>
    );
    expect(render(allOn, list)).toContain('Inventur');
    expect(render(with_({ inventory: false }), list)).not.toContain('Inventur');
  });
});
