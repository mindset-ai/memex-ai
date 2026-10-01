// spec-578 t-3 — the Spec view model: everything the new Spec page shows, assembled
// once, with every link between items.
//
// Links are read from data, never from prose (ac-16, ac-40):
//   decision → AC      an AC's `parents` (kind 'decision')
//   AC → AC            a superseded AC's `supersession.successorAcId` (dec-13)
//   task → task        a task's `dependsOnTaskIds` — every dependency, finished or not
//                      (`blockedByTasks` drops finished blockers; c-8). Drawn from the
//                      task depended on → the dependent.
//   task → issue       an issue's `satisfyingTaskId`
//   AC → task          the ACs a task records serving (`servesAcIds`, spec-579 /
//                      dec-14). "Verifies: ac-N" in a description is never read.
// A link whose other end is not on this Spec is dropped, not drawn to nowhere.
//
// Loading costs four reads whatever the Spec's size (std-39): the doc (sections,
// decisions, tasks), then its ACs, issues and comments in parallel — the same four
// DocDocument already makes.
import { useCallback, useEffect, useState } from 'react';
import { isQaReportSectionType } from '@memex/shared';
import { fetchDoc } from '../api/docs';
import { fetchAcsForBrief, type AcWithVerification } from '../api/acs';
import { fetchIssues } from '../api/issues';
import { fetchDocComments } from '../api/comments';
import type { Comment, Decision, DocCommentsResult, DocSection, DocWithGraph, Issue, Task } from '../api/types';

export type SpecLinkKind = 'decision-ac' | 'ac-task' | 'ac-supersession' | 'task-dependency' | 'task-issue';

export interface SpecLink {
  kind: SpecLinkKind;
  /** Item id the link starts from. */
  from: string;
  /** Item id the link points to. */
  to: string;
}

export interface SpecViewModel {
  doc: DocWithGraph;
  /** Narrative sections in reading order, QA reports excluded. */
  sections: DocSection[];
  /** QA report sections, in the order the Spec stores them. */
  qaReports: DocSection[];
  decisions: Decision[];
  acs: AcWithVerification[];
  tasks: Task[];
  issues: Issue[];
  /** Comments keyed by the section, decision or task they are on. */
  commentsByItemId: Map<string, Comment[]>;
  links: SpecLink[];
}

export interface SpecViewInput {
  doc: DocWithGraph;
  acs: AcWithVerification[];
  issues: Issue[];
  comments: DocCommentsResult;
}

export function buildSpecViewModel({ doc, acs, issues, comments }: SpecViewInput): SpecViewModel {
  const sorted = [...doc.sections].sort((a, b) => a.seq - b.seq);
  return {
    doc,
    sections: sorted.filter((s) => !isQaReportSectionType(s.sectionType)),
    qaReports: sorted.filter((s) => isQaReportSectionType(s.sectionType)),
    decisions: doc.decisions,
    acs,
    tasks: doc.tasks,
    issues,
    commentsByItemId: indexComments(comments),
    links: deriveLinks(doc, acs, issues),
  };
}

function indexComments(comments: DocCommentsResult): Map<string, Comment[]> {
  const out = new Map<string, Comment[]>();
  const add = (id: string, list: Comment[]) => {
    if (list.length > 0) out.set(id, list);
  };
  for (const g of comments.sections) add(g.section.id, g.comments);
  for (const g of comments.decisions) add(g.decision.id, g.comments);
  for (const g of comments.tasks) add(g.task.id, g.comments);
  return out;
}

function deriveLinks(doc: DocWithGraph, acs: AcWithVerification[], issues: Issue[]): SpecLink[] {
  const onSpec = new Set<string>([
    ...doc.decisions.map((d) => d.id),
    ...doc.tasks.map((t) => t.id),
    ...acs.map((a) => a.ac.id),
    ...issues.map((i) => i.id),
  ]);
  const links: SpecLink[] = [];
  for (const a of acs) {
    for (const p of a.parents) {
      if (p.kind === 'decision') links.push({ kind: 'decision-ac', from: p.id, to: a.ac.id });
    }
  }
  for (const a of acs) {
    const successor = a.supersession?.successorAcId;
    if (successor) links.push({ kind: 'ac-supersession', from: a.ac.id, to: successor });
  }
  for (const t of doc.tasks) {
    for (const acId of t.servesAcIds ?? []) links.push({ kind: 'ac-task', from: acId, to: t.id });
  }
  for (const t of doc.tasks) {
    for (const dep of t.dependsOnTaskIds ?? []) {
      links.push({ kind: 'task-dependency', from: dep, to: t.id });
    }
  }
  for (const i of issues) {
    if (i.satisfyingTaskId) links.push({ kind: 'task-issue', from: i.satisfyingTaskId, to: i.id });
  }
  return links.filter((l) => onSpec.has(l.from) && onSpec.has(l.to));
}

export type SpecViewState =
  | { status: 'loading' }
  | { status: 'error'; error: Error }
  | { status: 'ready'; model: SpecViewModel };

/** Load and assemble the view model for the Spec at `handle` (the URL's spec-N). `reload`
 *  re-reads it after a write the page made itself (live updates from elsewhere are t-11's). */
export function useSpecViewModel(handle: string): SpecViewState & { reload: () => void } {
  const [state, setState] = useState<SpecViewState>({ status: 'loading' });
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => setGeneration((g) => g + 1), []);
  // A different Spec starts from "loading"; a reload of the same one keeps showing it.
  useEffect(() => setState({ status: 'loading' }), [handle]);
  useEffect(() => {
    let live = true;
    (async () => {
      const doc = await fetchDoc(handle);
      const [acs, issues, comments] = await Promise.all([
        fetchAcsForBrief(doc.id),
        fetchIssues(doc.id),
        fetchDocComments(doc.id),
      ]);
      return buildSpecViewModel({ doc, acs, issues, comments });
    })().then(
      (model) => live && setState({ status: 'ready', model }),
      (err: unknown) => {
        console.error('[spec-map] could not load the Spec', err);
        if (live) setState({ status: 'error', error: err instanceof Error ? err : new Error(String(err)) });
      },
    );
    return () => {
      live = false;
    };
  }, [handle, generation]);
  return { ...state, reload };
}
