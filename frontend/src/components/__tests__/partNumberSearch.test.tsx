import { buildSearchHaystack, matchesSearchTokens, matchingPartNumbers, tokenizeSearch } from '../../lib/itemSearch';
import type { Item } from '../../../../models';

const laptop = { ItemUUID: 'I-1', Artikelbeschreibung: 'Lenovo ThinkPad T480', PartNumbers: ['00HN375', '01AV431'] } as unknown as Item;
const finds = (term: string) => matchesSearchTokens(buildSearchHaystack([laptop]), tokenizeSearch(term));

describe('list search by part number', () => {
  it('finds the device by the number of a part inside it, also partly and with other words', () => {
    expect(finds('01av431')).toBe(true);
    expect(finds('t480 1av43')).toBe(true);
    expect(finds('01AV999')).toBe(false);
  });

  it('names the part that matched, but not for words too short to mean one', () => {
    expect(matchingPartNumbers(laptop, tokenizeSearch('T480 01av'))).toEqual(['01AV431']);
    expect(matchingPartNumbers(laptop, tokenizeSearch('01'))).toEqual([]);
    expect(matchingPartNumbers({}, tokenizeSearch('01av431'))).toEqual([]);
  });
});
