import { resolveGroupPrice, resolveGroupPriceRange, type GroupedItemDisplay } from '../frontend/src/lib/itemGrouping';

const group = (...items: Record<string, unknown>[]) => ({ items } as unknown as GroupedItemDisplay);

describe('item list price', () => {
  it('shows the price by condition, not the as-new base price', () => {
    expect(resolveGroupPrice(group({ Verkaufspreis: 250, InstancePrice: 150 }))).toBe(150);
  });

  it('spans the units when one has its own fixed price', () => {
    const range = resolveGroupPriceRange(group({ Verkaufspreis: 250, InstancePrice: 150 }, { Verkaufspreis: 250, InstancePrice: 99 }));
    expect(range).toEqual({ min: 99, max: 150 });
  });

  it('falls back to the base price for references, which are not a unit', () => {
    expect(resolveGroupPrice(group({ Verkaufspreis: 250 }))).toBe(250);
  });

  it('has no price without a base price', () => {
    expect(resolveGroupPrice(group({ Verkaufspreis: null, InstancePrice: null }))).toBeNull();
    expect(resolveGroupPrice(group({ Verkaufspreis: 0 }))).toBeNull();
  });
});
