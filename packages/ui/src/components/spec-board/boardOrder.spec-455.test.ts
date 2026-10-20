// spec-455 t-6 — the board's ordering rules and the drop-target rule, through
// the module's interface (std-51). Three questions, one each:
//
//   orderColumn     what order does a column show?            ac-2 / ac-6
//   dropTarget      where does a drop on slot i place a card?  ac-1 / ac-3
//   provisionalKey  what key does the card hold until the server answers?
//
// dropTarget is the one that carries the product rule, so most cases are here:
// after the visible card above; otherwise before the visible card below; a drop
// that would leave the card where it already is (or that has no visible card to
// be relative to) is not a placement at all.

import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { compareBoardOrder, keyBetween } from '@memex/shared';

import { dropTarget, orderColumn, provisionalKey } from './boardOrder';
import type { DocSummary } from '../../api/types';

const AC = 'mindset-prod/memex-building-itself/specs/spec-455/acs';

function card(id: string, over: Partial<DocSummary> = {}): DocSummary {
  return {
    id,
    handle: `spec-${id}`,
    title: `Spec ${id}`,
    docType: 'spec',
    status: 'build',
    parentDocId: null,
    createdAt: '2026-01-01T00:00:00Z',
    statusChangedAt: '2026-01-01T00:00:00Z',
    sectionCount: 0,
    archivedAt: null,
    ...over,
  };
}

describe('orderColumn — the order a column shows', () => {
  it('an active column lists by board key, not by creation date', () => {
    tagAc(`${AC}/ac-2`);
    // Created newest-first in the opposite order to their keys: the old sort
    // would have shown c, b, a.
    const docs = [
      card('a', { boardKey: 'V002V', createdAt: '2026-01-01T00:00:00Z' }),
      card('c', { boardKey: 'V000V', createdAt: '2026-03-01T00:00:00Z' }),
      card('b', { boardKey: 'V001V', createdAt: '2026-02-01T00:00:00Z' }),
    ];
    expect(orderColumn('build', docs).map((d) => d.id)).toEqual(['c', 'b', 'a']);
    expect(orderColumn('build', [...docs].reverse()).map((d) => d.id)).toEqual(['c', 'b', 'a']);
  });

  it('breaks a key tie by id, exactly as the shared board order does', () => {
    tagAc(`${AC}/ac-2`);
    const docs = [card('z', { boardKey: 'V001V' }), card('m', { boardKey: 'V001V' }), card('q', { boardKey: 'V000V' })];
    const expected = [...docs]
      .map((d) => ({ ...d, boardKey: d.boardKey as string }))
      .sort(compareBoardOrder)
      .map((d) => d.id);
    expect(orderColumn('draft', docs).map((d) => d.id)).toEqual(expected);
    expect(expected).toEqual(['q', 'm', 'z']);
  });

  it('puts a key-less card after every keyed one rather than throwing', () => {
    tagAc(`${AC}/ac-2`);
    const docs = [card('x', { boardKey: null }), card('y', { boardKey: 'V009V' })];
    expect(orderColumn('verify', docs).map((d) => d.id)).toEqual(['y', 'x']);
  });

  it('Done lists by completion date, most recent first, whatever the key', () => {
    tagAc(`${AC}/ac-6`);
    const docs = [
      card('early', { status: 'done', boardKey: 'V000V', statusChangedAt: '2026-05-01T00:00:00Z' }),
      card('late', { status: 'done', boardKey: 'V009V', statusChangedAt: '2026-07-01T00:00:00Z' }),
      card('mid', { status: 'done', boardKey: 'V001V', statusChangedAt: '2026-06-01T00:00:00Z' }),
    ];
    expect(orderColumn('done', docs).map((d) => d.id)).toEqual(['late', 'mid', 'early']);
  });

  it('does not reorder the array it was given', () => {
    tagAc(`${AC}/ac-2`);
    const docs = [card('b', { boardKey: 'V001V' }), card('a', { boardKey: 'V000V' })];
    orderColumn('build', docs);
    expect(docs.map((d) => d.id)).toEqual(['b', 'a']);
  });
});

describe('dropTarget — where a drop on a slot places the card', () => {
  // Slot i is the gap before cards[i]; slot cards.length is below the last.
  const column = [card('1'), card('2'), card('3')];

  it('between two cards: after the card above', () => {
    tagAc(`${AC}/ac-1`);
    expect(dropTarget(column, 'x', 1)).toEqual({ after: 'spec-1' });
    expect(dropTarget(column, 'x', 2)).toEqual({ after: 'spec-2' });
  });

  it('below the last card: after the last card', () => {
    tagAc(`${AC}/ac-1`);
    expect(dropTarget(column, 'x', 3)).toEqual({ after: 'spec-3' });
  });

  it('above the first card: before the first card (the top of the column)', () => {
    tagAc(`${AC}/ac-1`);
    expect(dropTarget(column, 'x', 0)).toEqual({ before: 'spec-1' });
  });

  it('within its own column, the anchor skips the dragged card itself', () => {
    tagAc(`${AC}/ac-1`);
    // Drag spec-3 to the top.
    expect(dropTarget(column, '3', 0)).toEqual({ before: 'spec-1' });
    // Drag spec-1 to between 2 and 3: the card above the slot is 2, not 1.
    expect(dropTarget(column, '1', 2)).toEqual({ after: 'spec-2' });
    // Drag spec-1 to the bottom.
    expect(dropTarget(column, '1', 3)).toEqual({ after: 'spec-3' });
    // Drag spec-2 to the top.
    expect(dropTarget(column, '2', 0)).toEqual({ before: 'spec-1' });
  });

  it('a drop on either edge of the dragged card is a no-op, not a write', () => {
    tagAc(`${AC}/ac-1`);
    expect(dropTarget(column, '2', 1)).toBeNull();
    expect(dropTarget(column, '2', 2)).toBeNull();
    expect(dropTarget(column, '1', 0)).toBeNull();
    expect(dropTarget(column, '3', 3)).toBeNull();
  });

  it('with no other visible card in the column there is nothing to place against', () => {
    tagAc(`${AC}/ac-1`);
    expect(dropTarget([card('only')], 'only', 0)).toBeNull();
    expect(dropTarget([card('only')], 'only', 1)).toBeNull();
    expect(dropTarget([], 'x', 0)).toBeNull();
  });

  it('a slot outside the column is refused rather than guessed', () => {
    tagAc(`${AC}/ac-1`);
    expect(dropTarget(column, 'x', -1)).toBeNull();
    expect(dropTarget(column, 'x', 4)).toBeNull();
    expect(dropTarget(column, 'x', 1.5)).toBeNull();
  });

  it('reads only the VISIBLE neighbours, so a filtered column anchors as the full one would', () => {
    tagAc(`${AC}/ac-3`);
    // Full column: 1, h, 2 (h is hidden by a tag filter). Filtered: 1, 2.
    const full = [card('1'), card('h'), card('2')];
    const filtered = [card('1'), card('2')];
    // Dropping directly below spec-1 on the full board and between 1 and 2 on
    // the filtered board both have spec-1 as the visible card above.
    expect(dropTarget(filtered, 'x', 1)).toEqual(dropTarget(full, 'x', 1));
    expect(dropTarget(filtered, 'x', 0)).toEqual(dropTarget(full, 'x', 0));
  });
});

describe('provisionalKey — the key a card holds until the server answers', () => {
  const board = [
    card('a', { boardKey: 'V000V' }),
    card('b', { boardKey: 'V001V' }),
    card('c', { boardKey: 'V002V' }),
  ];

  it('after an anchor: between it and its board successor', () => {
    tagAc(`${AC}/ac-1`);
    const k = provisionalKey(board, 'c', { after: 'spec-a' });
    expect(k).toBe(keyBetween('V000V', 'V001V'));
  });

  it('before an anchor: between its board predecessor and it', () => {
    tagAc(`${AC}/ac-1`);
    expect(provisionalKey(board, 'a', { before: 'spec-c' })).toBe(keyBetween('V001V', 'V002V'));
    expect(provisionalKey(board, 'c', { before: 'spec-a' })).toBe(keyBetween(null, 'V000V'));
  });

  it('after the last card: past the end', () => {
    tagAc(`${AC}/ac-1`);
    expect(provisionalKey(board, 'a', { after: 'spec-c' })).toBe(keyBetween('V002V', null));
  });

  it('top: before the first key on the board', () => {
    tagAc(`${AC}/ac-1`);
    expect(provisionalKey(board, 'b', { top: true })).toBe(keyBetween(null, 'V000V'));
  });

  it('an unknown anchor yields no provisional key (the server key arrives instead)', () => {
    tagAc(`${AC}/ac-1`);
    expect(provisionalKey(board, 'a', { after: 'spec-nope' })).toBeNull();
  });
});
