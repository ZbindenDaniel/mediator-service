/** @jest-environment jsdom */

import React from 'react';
import { render, screen } from '@testing-library/react';
import SegmentedBar from '../stats/SegmentedBar';
import { aiStatusSegments } from '../stats/aiStatusGroups';
import { removalReasonSegments } from '../stats/removalReasons';

describe('removalReasonSegments', () => {
  it('keeps every reason in a fixed slot, "Ohne Angabe" in neutral gray, and leaves out wrong-entry', () => {
    const segs = removalReasonSegments({ sold: 4, unspecified: 2 });
    expect(segs.map((s) => [s.key, s.value, s.color])).toEqual([
      ['sold', 4, 'var(--viz-1)'],
      ['disposed', 0, 'var(--viz-2)'],
      ['used-internally', 0, 'var(--viz-3)'],
      ['lost', 0, 'var(--viz-4)'],
      ['other', 0, 'var(--viz-5)'],
      ['unspecified', 2, 'var(--viz-neutral)']
    ]);
  });
});

describe('aiStatusSegments', () => {
  it('folds the nine run statuses into six fixed groups with fixed colours', () => {
    const segs = aiStatusSegments({ approved: 3, auto_approved: 2, review: 4, queued: 1, running: 1, failed: 2, rejected: 1, cancelled: 1 });
    expect(segs.map((s) => [s.key, s.value, s.color])).toEqual([
      ['approved', 5, 'var(--viz-1)'],
      ['review', 4, 'var(--viz-2)'],
      ['active', 2, 'var(--viz-3)'],
      ['failed', 2, 'var(--viz-4)'],
      ['stopped', 2, 'var(--viz-5)'],
      ['notStarted', 0, 'var(--viz-6)']
    ]);
  });

  it('keeps a group\'s colour when other groups are empty (colour follows the entity, not its rank)', () => {
    const segs = aiStatusSegments({ review: 7 });
    expect(segs.find((s) => s.key === 'review')?.color).toBe('var(--viz-2)');
  });
});

describe('SegmentedBar', () => {
  it('renders one labelled part per non-zero segment plus a legend', () => {
    render(<SegmentedBar ariaLabel="KI" segments={aiStatusSegments({ approved: 3, failed: 1 })} />);
    const parts = screen.getAllByRole('listitem').filter((el) => el.classList.contains('viz-segbar__part'));
    expect(parts.map((p) => p.getAttribute('aria-label'))).toEqual(['Freigegeben: 3 (75%)', 'Fehlgeschlagen: 1 (25%)']);
    expect(screen.getByText('Freigegeben 3')).toBeTruthy();
  });

  it('shows a placeholder instead of an empty bar', () => {
    render(<SegmentedBar ariaLabel="KI" segments={aiStatusSegments({})} />);
    expect(screen.getByText('Keine Daten')).toBeTruthy();
  });
});
