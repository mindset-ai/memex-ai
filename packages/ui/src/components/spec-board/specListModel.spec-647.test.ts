// spec-647 t-3 — the list's pure rules.
//
//   ac-9   the list orders by last activity, most recent first, independent of boardKey.
//   ac-10  the List / Board choice lives in localStorage, guarded, defaulting to List.
//   ac-2   phase tab counts equal the rows each tab shows.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DocSummary } from '../../api/types';
import {
  inTab,
  isMine,
  lastActiveAt,
  ownerOf,
  PHASE_TABS,
  sortByActivity,
  tabCounts,
} from './specListModel';
import { readSpecsView, writeSpecsView, SPECS_VIEW_KEY } from './viewPreference';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-647';
const ac = (n: number) => `${SPEC}/acs/ac-${n}`;

function summary(over: Partial<DocSummary> & Pick<DocSummary, 'id' | 'handle'>): DocSummary {
  return {
    title: over.handle,
    docType: 'spec',
    status: 'build',
    parentDocId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    statusChangedAt: '2026-01-01T00:00:00.000Z',
    sectionCount: 0,
    archivedAt: null,
    ...over,
  } as DocSummary;
}

describe('sortByActivity (spec-647 dec-2, ac-9)', () => {
  it('orders by last logged activity, most recent first, ignoring the board order', () => {
    tagAc(ac(9));
    const docs = [
      summary({ id: 'a', handle: 'spec-1', boardKey: 'a0', lastActivity: { at: '2026-03-01T00:00:00.000Z', narrative: '' } }),
      summary({ id: 'b', handle: 'spec-2', boardKey: 'a1', lastActivity: { at: '2026-05-01T00:00:00.000Z', narrative: '' } }),
      summary({ id: 'c', handle: 'spec-3', boardKey: 'a2', lastActivity: { at: '2026-04-01T00:00:00.000Z', narrative: '' } }),
    ];
    expect(sortByActivity(docs).map((d) => d.handle)).toEqual(['spec-2', 'spec-3', 'spec-1']);
  });

  it('falls back to the last phase move, then creation, when nothing was logged', () => {
    tagAc(ac(9));
    const moved = summary({ id: 'm', handle: 'spec-4', statusChangedAt: '2026-06-01T00:00:00.000Z' });
    expect(lastActiveAt(moved)).toBe('2026-06-01T00:00:00.000Z');
    const logged = summary({ id: 'l', handle: 'spec-5', lastActivity: { at: '2026-02-01T00:00:00.000Z', narrative: '' } });
    expect(sortByActivity([logged, moved]).map((d) => d.handle)).toEqual(['spec-4', 'spec-5']);
  });

  it('does not mutate its input', () => {
    tagAc(ac(9));
    const docs = [summary({ id: 'x', handle: 'spec-1' }), summary({ id: 'y', handle: 'spec-2', statusChangedAt: '2026-09-01T00:00:00.000Z' })];
    sortByActivity(docs);
    expect(docs.map((d) => d.handle)).toEqual(['spec-1', 'spec-2']);
  });
});

describe('phase tabs (spec-647 ac-2)', () => {
  const docs = [
    // spec-664: Draft is a flag, not a phase — the Draft tab lists flagged Specs in any phase.
    summary({ id: '1', handle: 'spec-1', status: 'specify', draftAt: '2026-09-01T00:00:00.000Z' }),
    summary({ id: '2', handle: 'spec-2', status: 'specify' }),
    summary({ id: '3', handle: 'spec-3', status: 'build' }),
    summary({ id: '4', handle: 'spec-4', status: 'build' }),
    summary({ id: '5', handle: 'spec-5', status: 'verify' }),
    summary({ id: '6', handle: 'spec-6', status: 'done' }),
    // A legacy status maps through the board's one mapping.
    summary({ id: '7', handle: 'spec-7', status: 'implementation' as DocSummary['status'] }),
  ];

  it('Active is every phase but Done, and each count equals the rows in that tab', () => {
    tagAc(ac(2));
    const counts = tabCounts(docs);
    expect(counts).toEqual({ active: 6, draft: 1, specify: 2, build: 3, verify: 1, done: 1 });
    for (const t of PHASE_TABS) expect(docs.filter((d) => inTab(d, t.id))).toHaveLength(counts[t.id]);
  });
});

describe('filters', () => {
  it('Mine means assigned to me or created by me', () => {
    tagAc(ac(5));
    const me = 'me@example.test';
    expect(isMine(summary({ id: 'a', handle: 'spec-1', assignees: [{ userId: 'u', name: null, email: me }] }), me)).toBe(true);
    expect(isMine(summary({ id: 'b', handle: 'spec-2', creator: { name: null, email: me } }), me)).toBe(true);
    expect(isMine(summary({ id: 'c', handle: 'spec-3', creator: { name: null, email: 'other@example.test' } }), me)).toBe(false);
    expect(isMine(summary({ id: 'd', handle: 'spec-4' }), null)).toBe(false);
  });

  it('the owner is the first assignee, else the creator', () => {
    tagAc(ac(1));
    const creator = { name: 'Creator', email: 'c@example.test' };
    expect(ownerOf({ creator, assignees: [{ userId: 'u', name: 'Assignee', email: null }] })?.name).toBe('Assignee');
    expect(ownerOf({ creator })?.name).toBe('Creator');
    expect(ownerOf({ creator: null })).toBeNull();
  });
});

describe('the List / Board choice (spec-647 dec-3, ac-10)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    try {
      window.localStorage.removeItem(SPECS_VIEW_KEY);
    } catch {
      /* jsdom always has storage */
    }
  });

  it('defaults to List when nothing is remembered', () => {
    tagAc(ac(10));
    expect(readSpecsView()).toBe('list');
  });

  it('remembers Board, and reads an unknown value as List', () => {
    tagAc(ac(10));
    writeSpecsView('board');
    expect(window.localStorage.getItem(SPECS_VIEW_KEY)).toBe('board');
    expect(readSpecsView()).toBe('board');
    window.localStorage.setItem(SPECS_VIEW_KEY, 'kanban');
    expect(readSpecsView()).toBe('list');
  });

  it('a throwing storage reads as List and a write never throws', () => {
    tagAc(ac(10));
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readSpecsView()).toBe('list');
    expect(() => writeSpecsView('board')).not.toThrow();
  });
});
