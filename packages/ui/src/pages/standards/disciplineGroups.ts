// spec-669 (dec-5, dec-4): the Standards page's grouping, as data.
//
// A Standard sits under EVERY discipline it has a tagged clause in, so a tile's count
// is per discipline and the counts do not add up to the number of Standards. Inside a
// discipline, the Standards most about it come first: ordered by the number of their
// clauses tagged to that discipline.

import type { DocSummary } from '../../api/types';
import type { Discipline } from '../../api/standards';

/** The key of the last tile, for Standards with no tagged clause. Not a real discipline. */
export const NO_DISCIPLINE = '__none__';

export interface DisciplineTile {
  key: string;
  name: string;
  /** A few words on what the discipline covers; '' when unknown. */
  about: string;
  standards: DocSummary[];
}

const handleNumber = (handle: string): number => Number(handle.slice(handle.lastIndexOf('-') + 1)) || 0;

/** The first sentence of a discipline's description. The rest is guidance written for
 *  whoever classifies clauses, not for a person browsing. */
function firstSentence(description: string): string {
  const end = description.search(/[.!?](\s|$)/);
  return end < 0 ? description.trim() : description.slice(0, end + 1).trim();
}

export function groupByDiscipline(
  docs: readonly DocSummary[],
  vocabulary: readonly Discipline[],
): { tiles: DisciplineTile[]; uncovered: Discipline[] } {
  const vocabularyOrder = new Map(vocabulary.map((d, i) => [d.key, i]));
  const byKey = new Map<string, { name: string; members: Array<{ doc: DocSummary; clauses: number }> }>();
  const untagged: DocSummary[] = [];

  for (const doc of docs) {
    const disciplines = doc.disciplines ?? [];
    if (disciplines.length === 0) {
      untagged.push(doc);
      continue;
    }
    for (const d of disciplines) {
      const group = byKey.get(d.key) ?? { name: d.name, members: [] };
      group.members.push({ doc, clauses: d.clauseCount });
      byKey.set(d.key, group);
    }
  }

  const tiles: DisciplineTile[] = [...byKey.entries()]
    .map(([key, group]) => {
      const known = vocabulary.find((d) => d.key === key);
      return {
        key,
        name: known?.name ?? group.name,
        about: known ? firstSentence(known.description) : '',
        standards: group.members
          .sort((a, b) => b.clauses - a.clauses || handleNumber(a.doc.handle) - handleNumber(b.doc.handle))
          .map((m) => m.doc),
      };
    })
    .sort(
      (a, b) =>
        b.standards.length - a.standards.length ||
        (vocabularyOrder.get(a.key) ?? Number.MAX_SAFE_INTEGER) - (vocabularyOrder.get(b.key) ?? Number.MAX_SAFE_INTEGER) ||
        a.key.localeCompare(b.key),
    );

  // With no discipline on any Standard there is nothing to browse by: no tiles, and
  // the page shows the Standards as one list.
  if (tiles.length > 0 && untagged.length > 0) {
    tiles.push({
      key: NO_DISCIPLINE,
      name: 'No discipline yet',
      about: 'Standards whose rules have not been sorted into a discipline.',
      standards: [...untagged].sort((a, b) => handleNumber(a.handle) - handleNumber(b.handle)),
    });
  }

  return { tiles, uncovered: vocabulary.filter((d) => !byKey.has(d.key)) };
}

/** True when a Standard has drift or a proposed change open against it. */
export function isWaiting(doc: Pick<DocSummary, 'driftCount' | 'proposedChangeCount'>): boolean {
  return (doc.driftCount ?? 0) > 0 || (doc.proposedChangeCount ?? 0) > 0;
}

/** What is waiting on one Standard, in words: drift, a rule change, or both. The
 *  Standards page, a Standard's page and the Drift map all say it this way, and the
 *  Inbox's kind filter uses the same nouns (spec-669 dec-8, ac-24). */
export function waitingWords(drift: number, ruleChanges: number): string {
  const parts: string[] = [];
  if (drift > 0) parts.push(`${drift} drift`);
  if (ruleChanges > 0) parts.push(`${ruleChanges} ${ruleChanges === 1 ? 'rule change' : 'rule changes'}`);
  return parts.join(' · ');
}

/** Across all Standards (each counted once): how many have something waiting, and the
 *  totals of each kind. */
export function waitingSummary(docs: readonly DocSummary[]): { standards: number; drift: number; proposed: number } {
  let standards = 0;
  let drift = 0;
  let proposed = 0;
  for (const doc of docs) {
    if (isWaiting(doc)) standards += 1;
    drift += doc.driftCount ?? 0;
    proposed += doc.proposedChangeCount ?? 0;
  }
  return { standards, drift, proposed };
}

/** "A, B and C". */
export function listInWords(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
