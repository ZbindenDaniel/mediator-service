import { parsePlacement, runPricingStage, selectPriceLadder, type PriceLadderCandidate } from '../flow/item-flow-pricing';
import { describePriceTrace, resolvePlacementPrice, roundSuggestedPrice } from '../../../models/price-suggestion';

function candidate(id: string, price: number, name = id): PriceLadderCandidate {
  return { Artikel_Nummer: id, Artikelbeschreibung: name, Hersteller: 'Acme', Kurzbeschreibung: '', Langtext: {}, Verkaufspreis: price };
}

const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

describe('selectPriceLadder', () => {
  it('keeps one item per price level (the first seen = most recently reviewed), cheapest first', () => {
    const ladder = selectPriceLadder([candidate('new-30', 30), candidate('a', 10), candidate('old-30', 30), candidate('b', 60)]);
    expect(ladder.map((c) => c.Artikel_Nummer)).toEqual(['a', 'new-30', 'b']);
  });

  it('spreads over the whole range and always keeps cheapest and most expensive', () => {
    const many = Array.from({ length: 25 }, (_, i) => candidate(`c${i}`, (i + 1) * 10));
    const ladder = selectPriceLadder(many, 10);
    expect(ladder).toHaveLength(10);
    expect(ladder[0].Verkaufspreis).toBe(10);
    expect(ladder[9].Verkaufspreis).toBe(250);
    const prices = ladder.map((c) => c.Verkaufspreis);
    expect([...prices].sort((a, b) => a - b)).toEqual(prices);
  });

  it('ignores items without a usable price', () => {
    const ladder = selectPriceLadder([candidate('zero', 0), candidate('ok', 20), { ...candidate('nan', 5), Verkaufspreis: Number.NaN }]);
    expect(ladder.map((c) => c.Artikel_Nummer)).toEqual(['ok']);
  });
});

describe('resolvePlacementPrice', () => {
  const ladder = [
    { pos: 1, Artikel_Nummer: 'a', Artikelbeschreibung: 'A', price: 15 },
    { pos: 2, Artikel_Nummer: 'b', Artikelbeschreibung: 'B', price: 30 },
    { pos: 3, Artikel_Nummer: 'c', Artikelbeschreibung: 'C', price: 60 }
  ];

  it('takes the midpoint between neighbours, rounded to CHF 5', () => {
    expect(resolvePlacementPrice(ladder, { below: 1, above: 2, sameAs: null })).toMatchObject({ price: 25, rule: 'Mitte 15–30 → 25' });
    expect(roundSuggestedPrice(22.5)).toBe(25);
  });

  it('uses the price of an equal item', () => {
    expect(resolvePlacementPrice(ladder, { below: null, above: null, sameAs: 3 }).price).toBe(60);
  });

  it('gives no price outside the ladder, so a person decides', () => {
    const above = resolvePlacementPrice(ladder, { below: 3, above: null, sameAs: null });
    expect(above.price).toBeNull();
    expect(above.note).toContain('teurer');
    expect(resolvePlacementPrice(ladder, { below: null, above: 1, sameAs: null }).price).toBeNull();
  });

  it('describes the placement for operators', () => {
    const text = describePriceTrace({
      ladder,
      placement: { below: 1, above: 2, sameAs: null },
      reason: null,
      rule: null,
      note: null,
      promptVersion: 1,
      at: ''
    });
    expect(text).toBe('zwischen A (15) und B (30)');
  });
});

describe('parsePlacement', () => {
  it('rejects positions outside the ladder and empty answers', () => {
    expect(parsePlacement({ below: 9, above: null, sameAs: null }, 3)).toBeNull();
    expect(parsePlacement({ reason: 'x' }, 3)).toBeNull();
    expect(parsePlacement({ below: '2', above: 3, reason: ' r ' }, 3)).toEqual({
      placement: { below: 2, above: 3, sameAs: null },
      reason: 'r'
    });
  });
});

describe('runPricingStage', () => {
  const ladderCandidates = [candidate('a', 10, 'Small'), candidate('b', 30, 'Mid'), candidate('c', 60, 'Large')];
  const item = { Artikelbeschreibung: 'Target', Hersteller: 'Acme', Kurzbeschreibung: '', Langtext: { Speicher: '1 TB' } };

  it('skips the AI call when the ladder is too small', async () => {
    const llm = { invoke: jest.fn() };
    const result = await runPricingStage({
      llm, logger, itemId: 'x', pricingPrompt: 'p', candidate: item, ladderCandidates: ladderCandidates.slice(0, 2)
    });
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(result.state).toBe('no_ladder');
    expect(result.price).toBeNull();
  });

  it('sends the ladder without prices and turns the placement into a price', async () => {
    const llm = { invoke: jest.fn(async () => ({ content: '{"below": 2, "above": 3, "sameAs": null, "reason": "bigger than Mid"}' })) };
    const result = await runPricingStage({ llm, logger, itemId: 'x', pricingPrompt: 'p', candidate: item, ladderCandidates });
    const userMessage = (llm.invoke.mock.calls[0] as unknown as [Array<{ content: string }>])[0][1].content;
    expect(userMessage).not.toContain('Verkaufspreis');
    expect(userMessage).toContain('"pos": 3');
    expect(result).toMatchObject({ state: 'suggested', price: 45 });
    expect(result.trace.reason).toBe('bigger than Mid');
    expect(result.trace.ladder.map((e) => e.price)).toEqual([10, 30, 60]);
  });

  it('never puts the item itself on its own ladder', async () => {
    const llm = { invoke: jest.fn(async () => ({ content: '{"sameAs": 1}' })) };
    const result = await runPricingStage({
      llm, logger, itemId: 'a', pricingPrompt: 'p', candidate: item, ladderCandidates: [...ladderCandidates, candidate('d', 90)]
    });
    expect(result.trace.ladder.map((e) => e.Artikel_Nummer)).toEqual(['b', 'c', 'd']);
  });

  it('marks unusable answers as failed without a price', async () => {
    const llm = { invoke: jest.fn(async () => ({ content: 'I think about 40 CHF' })) };
    const result = await runPricingStage({ llm, logger, itemId: 'x', pricingPrompt: 'p', candidate: item, ladderCandidates });
    expect(result).toMatchObject({ state: 'failed', price: null });
  });
});
