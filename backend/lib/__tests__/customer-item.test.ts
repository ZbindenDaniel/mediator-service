import { customerListRow, customerPartGroups, customerPrice, specEntries } from '../customer-item';
import type { PartsTreeNode, PartsTreeSlot } from '../../../models/parts-tree';

const node = (itemUUID: string, extra: Partial<PartsTreeNode> = {}): PartsTreeNode => ({
  itemUUID, artikelNummer: null, label: itemUUID, subCategory: null, boxId: null, inStock: true,
  condition: 'Gut', partNumber: null, assessed: true, scoreMin: null, scoreMax: null, quality: null, assembly: null, ...extra
});
const slot = (key: string, step: string | undefined, answer: string | null, items: PartsTreeNode[]): PartsTreeSlot => ({
  part: { key, label: key, targetSubcategory: 1, step }, answer, specAnswer: null, items
} as PartsTreeSlot);

describe('customerPrice', () => {
  it('is on request until somebody assessed the unit, unless the price was fixed by hand', () => {
    expect(customerPrice({ InstancePrice: 50, InstancePriceSource: 'formula', Quality: null })).toBeNull();
    expect(customerPrice({ InstancePrice: 200, InstancePriceSource: 'formula', Quality: 4 })).toBe(200);
    expect(customerPrice({ InstancePrice: 99, InstancePriceSource: 'override', Quality: null })).toBe(99);
    expect(customerPrice({ InstancePrice: 0, InstancePriceSource: 'override', Quality: 4 })).toBeNull();
  });
});

describe('customerListRow', () => {
  it('drops unit identifiers and the as-new base price, keeps what the list shows', () => {
    const row = customerListRow({
      ItemUUID: 'I-1', Artikelbeschreibung: 'T480', Quality: null, InstancePrice: 50, InstancePriceSource: 'formula',
      Verkaufspreis: 250, SerialNumber: 'SN', MacAddress: 'MAC', ShopOrderNumber: 'O-1'
    });
    expect(row).toEqual({ ItemUUID: 'I-1', Artikelbeschreibung: 'T480', Quality: null, InstancePrice: null });
  });
});

describe('customerPartGroups', () => {
  it('lists recorded parts by step, sub-assembly parts right after their assembly', () => {
    const display = node('D', {
      partNumber: '01YN145',
      assembly: { steps: [], slots: [slot('Webcam', undefined, null, [node('W', { condition: null })])] }
    });
    const tree = node('L', {
      assembly: {
        steps: [{ key: 'a', label: 'Akku' }, { key: 'b', label: 'Display' }, { key: 'c', label: 'Leer' }],
        slots: [
          slot('Display', 'b', 'Vorhanden', [display]),
          slot('Akku', 'a', 'Vorhanden', [node('B1'), node('B2')]),
          slot('CPU', 'a', 'Fest verbaut', [node('C')])
        ]
      }
    });
    const groups = customerPartGroups(tree);
    expect(groups.map((g) => [g.label, g.parts.map((p) => `${p.depth}:${p.label}`)])).toEqual([
      ['Akku', ['0:Akku', '0:Akku 2', '0:CPU']],
      ['Display', ['0:Display', '1:Webcam']]
    ]);
    expect(groups[0].parts[2].builtIn).toBe(true);
    expect(groups[1].parts[0]).toMatchObject({ partNumber: '01YN145', condition: 'Gut', builtIn: false });
  });

  it('leaves out unchecked, missing, not applicable, removed and sold parts', () => {
    const tree = node('L', {
      assembly: {
        steps: [],
        slots: [
          slot('unchecked', undefined, null, []),
          slot('n.v.', undefined, 'Nicht vorgesehen', []),
          slot('missing', undefined, 'Nicht vorhanden', [node('M')]),
          slot('removed', undefined, 'Vorhanden', [node('R', { boxId: 'zhr' })]),
          slot('sold', undefined, 'Vorhanden', [node('S', { inStock: false })])
        ]
      }
    });
    expect(customerPartGroups(tree)).toEqual([]);
    expect(customerPartGroups(null)).toEqual([]);
  });
});

describe('specEntries', () => {
  it('joins lists, drops empty values and keeps legacy text', () => {
    expect(specEntries({ RAM: '8 GB', Ports: ['HDMI', 'USB'], Leer: ' ' })).toEqual([
      { key: 'RAM', value: '8 GB' }, { key: 'Ports', value: 'HDMI, USB' }
    ]);
    expect(specEntries('alter Text')).toEqual([{ key: 'Spezifikationen', value: 'alter Text' }]);
    expect(specEntries(null)).toEqual([]);
  });
});
