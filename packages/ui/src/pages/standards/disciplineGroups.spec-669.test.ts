// spec-669 (dec-5, dec-4): how the Standards page groups Standards under disciplines,
// and how it says what is waiting on them.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DocSummary } from '../../api/types';
import type { Discipline } from '../../api/standards';
import { groupByDiscipline, NO_DISCIPLINE, waitingSummary, waitingWords } from './disciplineGroups';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-669/acs/ac-${n}`;

let n = 0;
function standard(handle: string, disciplines: Array<[key: string, clauses: number]>, extra: Partial<DocSummary> = {}): DocSummary {
  n += 1;
  return {
    id: `doc-${n}`,
    handle,
    title: `Title of ${handle}`,
    docType: 'standard',
    status: 'approved',
    parentDocId: null,
    createdAt: '2026-01-01T00:00:00Z',
    statusChangedAt: '2026-01-01T00:00:00Z',
    sectionCount: 1,
    archivedAt: null,
    disciplines: disciplines.map(([key, clauseCount]) => ({ key, name: key.toUpperCase(), clauseCount })),
    ...extra,
  };
}

const VOCABULARY: Discipline[] = [
  { key: 'security', name: 'Security', description: 'Who may see and change what. Governs a clause that protects data.' },
  { key: 'api-design', name: 'API design', description: 'The contract others call.' },
  { key: 'accessibility', name: 'Accessibility', description: 'Usable by everyone.' },
];

describe('spec-669 ac-16: a Standard is listed under every discipline it has a clause in', () => {
  it('appears under each of its disciplines', () => {
    tagAc(AC(16));
    const both = standard('std-5', [['api-design', 3], ['security', 1]]);
    const { tiles } = groupByDiscipline([both], VOCABULARY);
    expect(tiles.map((t) => t.key)).toEqual(['security', 'api-design']);
    for (const tile of tiles) expect(tile.standards.map((s) => s.handle)).toEqual(['std-5']);
  });

  it('orders a discipline by the number of clauses tagged to THAT discipline, most first', () => {
    tagAc(AC(16));
    const docs = [
      standard('std-1', [['security', 1], ['api-design', 9]]),
      standard('std-2', [['security', 6]]),
      standard('std-3', [['security', 3]]),
    ];
    const security = groupByDiscipline(docs, VOCABULARY).tiles.find((t) => t.key === 'security')!;
    // std-1 has nine API clauses, but only one about security: it comes last here.
    expect(security.standards.map((s) => s.handle)).toEqual(['std-2', 'std-3', 'std-1']);
  });

  it('breaks a tie by handle number, so the order is stable', () => {
    tagAc(AC(16));
    const docs = [standard('std-10', [['security', 2]]), standard('std-9', [['security', 2]])];
    const [tile] = groupByDiscipline(docs, VOCABULARY).tiles;
    expect(tile.standards.map((s) => s.handle)).toEqual(['std-9', 'std-10']);
  });

  it('puts the discipline with the most Standards first, then the vocabulary order', () => {
    tagAc(AC(16));
    const docs = [
      standard('std-1', [['api-design', 1]]),
      standard('std-2', [['api-design', 1]]),
      standard('std-3', [['security', 1]]),
    ];
    expect(groupByDiscipline(docs, VOCABULARY).tiles.map((t) => [t.name, t.standards.length])).toEqual([
      ['API design', 2],
      ['Security', 1],
    ]);
  });

  it('takes a tile’s name and its few words from the vocabulary', () => {
    tagAc(AC(16));
    const [tile] = groupByDiscipline([standard('std-1', [['security', 1]])], VOCABULARY).tiles;
    expect(tile.name).toBe('Security');
    // The first sentence only: the rest of a description is guidance for classifying.
    expect(tile.about).toBe('Who may see and change what.');
  });

  it('still makes a tile for a discipline the vocabulary read did not return', () => {
    tagAc(AC(16));
    const { tiles } = groupByDiscipline([standard('std-1', [['observability', 2]])], []);
    expect(tiles).toMatchObject([{ key: 'observability', name: 'OBSERVABILITY', about: '' }]);
  });

  it('names the disciplines no Standard covers, without making them tiles', () => {
    tagAc(AC(2));
    const { tiles, uncovered } = groupByDiscipline([standard('std-1', [['security', 1]])], VOCABULARY);
    expect(tiles.map((t) => t.key)).toEqual(['security']);
    expect(uncovered.map((d) => d.name)).toEqual(['API design', 'Accessibility']);
  });
});

describe('spec-669 ac-17: Standards with no discipline get a last tile of their own', () => {
  it('lists them under a last tile', () => {
    tagAc(AC(17));
    const docs = [standard('std-1', [['security', 1]]), standard('std-2', []), standard('std-3', [])];
    const { tiles } = groupByDiscipline(docs, VOCABULARY);
    expect(tiles.map((t) => t.key)).toEqual(['security', NO_DISCIPLINE]);
    expect(tiles[1].standards.map((s) => s.handle)).toEqual(['std-2', 'std-3']);
    expect(tiles[1].name).toBe('No discipline yet');
  });

  it('has no such tile when every Standard has a discipline', () => {
    tagAc(AC(17));
    const { tiles } = groupByDiscipline([standard('std-1', [['security', 1]])], VOCABULARY);
    expect(tiles.some((t) => t.key === NO_DISCIPLINE)).toBe(false);
  });

  it('makes no tiles at all when no Standard has a discipline: the page shows one list', () => {
    tagAc(AC(17));
    const { tiles } = groupByDiscipline([standard('std-1', []), standard('std-2', [])], VOCABULARY);
    expect(tiles).toEqual([]);
  });

  it('treats a Standard whose disciplines were not sent as having none', () => {
    tagAc(AC(17));
    const bare = standard('std-2', [], { disciplines: undefined });
    const { tiles } = groupByDiscipline([standard('std-1', [['security', 1]]), bare], VOCABULARY);
    expect(tiles[1]).toMatchObject({ key: NO_DISCIPLINE });
    expect(tiles[1].standards.map((s) => s.handle)).toEqual(['std-2']);
  });
});

describe('spec-669 ac-15 / ac-4: what is waiting, in words', () => {
  it('says drift, a rule change, or both (the words the Inbox uses, spec-669 ac-24)', () => {
    tagAc(AC(15));
    tagAc(AC(24));
    expect(waitingWords(2, 0)).toBe('2 drift');
    expect(waitingWords(0, 1)).toBe('1 rule change');
    expect(waitingWords(0, 3)).toBe('3 rule changes');
    expect(waitingWords(1, 2)).toBe('1 drift · 2 rule changes');
    expect(waitingWords(0, 0)).toBe('');
  });

  it('counts each Standard once, however many disciplines it sits under', () => {
    tagAc(AC(4));
    const docs = [
      standard('std-1', [['security', 1], ['api-design', 1]], { driftCount: 3, proposedChangeCount: 1 }),
      standard('std-2', [['security', 1]], { driftCount: 0, proposedChangeCount: 2 }),
      standard('std-3', [['security', 1]], { driftCount: 0, proposedChangeCount: 0 }),
    ];
    expect(waitingSummary(docs)).toEqual({ standards: 2, drift: 3, proposed: 3 });
  });
});
