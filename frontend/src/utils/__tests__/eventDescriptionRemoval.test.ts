import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { formatEventDescription } from '../eventDescription';
import type { EventLog } from '../../../../models';

function render(event: string, meta: Record<string, unknown>): string {
  const node = formatEventDescription({ Id: 1, CreatedAt: '', Actor: 'x', EntityType: 'Item', EntityId: 'I1', Event: event, Meta: JSON.stringify(meta) } as EventLog);
  return renderToStaticMarkup(React.createElement(React.Fragment, null, node));
}

test('Removed shows the reason label and note', () => {
  expect(render('Removed', { fromBox: 'B-1', reason: 'sold', note: 'Ricardo' }))
    .toBe('Entnommen aus <code>B-1</code> — Verkauft: Ricardo');
});

test('Removed without a reason renders as before', () => {
  expect(render('Removed', { fromBox: 'B-1' })).toBe('Entnommen aus <code>B-1</code>');
});

test('Deleted via "Falsch erfasst" names the reason', () => {
  expect(render('Deleted', { reason: 'wrong-entry' })).toBe('Gelöscht — Falsch erfasst');
});
