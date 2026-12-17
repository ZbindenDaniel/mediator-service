import { defaultKiBulkAction, groupItemsForKi } from '../kiBulkSelection';
import type { Item } from '../../../../models';

const item = (ItemUUID: string, Artikel_Nummer: string | null, AgenticStatus: string | null) =>
  ({ ItemUUID, Artikel_Nummer, AgenticStatus } as unknown as Item);

test('splits a selection into start / repeat / stop, once per Artikel_Nummer', () => {
  const groups = groupItemsForKi([
    item('a', '100', null),
    item('a2', '100', null),
    item('b', '200', 'notStarted'),
    item('c', '300', 'review'),
    item('d', '400', 'approved'),
    item('e', '500', 'auto_approved'),
    item('f', '600', 'failed'),
    item('g', '700', 'running'),
    item('h', '800', 'queued'),
    item('i', null, 'review')
  ]);
  expect(groups.start.map((i) => i.ItemUUID)).toEqual(['a', 'b']);
  expect(groups.repeat.map((i) => i.ItemUUID)).toEqual(['c', 'd', 'e', 'f']);
  expect(groups.stop.map((i) => i.ItemUUID)).toEqual(['g', 'h']);
  expect(groups.approvedInRepeat).toBe(2);
  expect(groups.missingArtikelNummer.map((i) => i.ItemUUID)).toEqual(['i']);
});

test('default action prefers start, then repeat, then stop', () => {
  expect(defaultKiBulkAction(groupItemsForKi([item('c', '1', 'review'), item('g', '2', 'running')]))).toBe('repeat');
  expect(defaultKiBulkAction(groupItemsForKi([item('g', '2', 'running')]))).toBe('stop');
});
