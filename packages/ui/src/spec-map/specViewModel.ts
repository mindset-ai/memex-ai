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
// Loading costs five reads whatever the Spec's size (std-39) — the doc (sections,
// decisions, tasks), its ACs, issues, assets and comments — all sent at once, keyed by
// the Spec's handle, so the first paint waits one request round, not two.
//
// Live (t-11, ac-9): once loaded, the hook follows the Spec's own change stream
// (useDocChangeStream, std-8's bus) and re-reads only the parts a change feeds — an
// issue change re-reads the issues, not the page. A reconnect or an unknown change
// re-reads them all. The model is replaced in place, so the page keeps its lens,
// selection and scroll; a refresh that fails leaves the last model on screen.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDocChangeStream, type DocChange } from '../hooks/useDocChangeStream';
import { isQaReportSectionType } from '@memex/shared';
import { fetchDoc } from '../api/docs';
import { fetchAcsForBrief, type AcWithVerification } from '../api/acs';
import { fetchIssues } from '../api/issues';
import { fetchAssets, type Asset } from '../api/assets';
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
  /** spec-660: the assets attached to the Spec (links, diagrams, images), in handle order. */
  assets: Asset[];
  /** Comments keyed by the section, decision or task they are on. */
  commentsByItemId: Map<string, Comment[]>;
  links: SpecLink[];
}

export interface SpecViewInput {
  doc: DocWithGraph;
  acs: AcWithVerification[];
  issues: Issue[];
  /** spec-660: optional so a caller with none to give (a test, an older fixture) still builds. */
  assets?: Asset[];
  comments: DocCommentsResult;
}

export function buildSpecViewModel({ doc, acs, issues, assets, comments }: SpecViewInput): SpecViewModel {
  const sorted = [...doc.sections].sort((a, b) => a.seq - b.seq);
  return {
    doc,
    sections: sorted.filter((s) => !isQaReportSectionType(s.sectionType)),
    qaReports: sorted.filter((s) => isQaReportSectionType(s.sectionType)),
    decisions: doc.decisions,
    acs,
    tasks: doc.tasks,
    issues,
    assets: assets ?? [],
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
  // spec-605 t-9: a comment on a criterion (a criterion-rewrite proposal) is indexed
  // under the criterion, so it counts and links like any other open comment.
  for (const g of comments.acs ?? []) add(g.ac.id, g.comments);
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

type Part = 'doc' | 'acs' | 'issues' | 'assets' | 'comments';
const ALL_PARTS: readonly Part[] = ['doc', 'acs', 'issues', 'assets', 'comments'];

/** Which of the reads a bus entity feeds (server/src/services/bus.ts ChangeEntity).
 *  The AC→task link is read on BOTH sides — the AC read's servedByTaskIds and the doc
 *  read's task.servesAcIds (active ACs only) — so a task change re-reads the ACs and an
 *  AC change re-reads the doc: accepting a supersession emits only `ac` + `comment`
 *  (ac-supersession.ts), and the retired AC's link must go (#760 review M1). A
 *  supersession proposal is a comment on an AC, so comments feed the ACs as well. */
const PARTS_BY_ENTITY: Record<string, readonly Part[]> = {
  document: ['doc'],
  section: ['doc'],
  decision: ['doc'],
  dependency: ['doc'],
  tag: ['doc'],
  doc_member: ['doc'],
  doc_assignee: ['doc'],
  task: ['doc', 'acs'],
  ac: ['acs', 'doc'],
  ac_parent_link: ['acs'],
  test_event: ['acs'],
  issue: ['issues'],
  // spec-660: an asset attached, detached or confirmed.
  asset: ['assets'],
  comment: ['comments', 'acs'],
  comment_mention: ['comments'],
  comment_assignee: ['comments'],
};
/** Entities that change nothing this page shows (reads, the chat transcript). */
const IGNORED = new Set(['query', 'tool_call', 'conversation_message']);

function partsFor(changes: DocChange[] | null): Set<Part> {
  if (changes === null) return new Set(ALL_PARTS);
  const parts = new Set<Part>();
  for (const { entity } of changes) {
    if (IGNORED.has(entity)) continue;
    const fed = PARTS_BY_ENTITY[entity];
    if (!fed) return new Set(ALL_PARTS);
    for (const p of fed) parts.add(p);
  }
  return parts;
}

/** Load and assemble the view model for the Spec at `handle` (the URL's spec-N), and keep
 *  it current: `reload` re-reads it after a write the page made itself; changes made
 *  elsewhere arrive through the Spec's change stream. */
export function useSpecViewModel(handle: string): SpecViewState & { reload: () => void; reloadDoc: () => void; reloadAssets: () => void } {
  const [state, setState] = useState<SpecViewState>({ status: 'loading' });
  const input = useRef<SpecViewInput | null>(null);
  // Per-part request counter: a slower, older read never overwrites a newer one.
  const latest = useRef<Record<Part, number>>({ doc: 0, acs: 0, issues: 0, assets: 0, comments: 0 });
  // spec-448 catch-up: the FIRST read of a Spec is the one that says the reader is
  // behind (it also advances their last-seen marker, so every later read says they
  // are not). A discarded read — React StrictMode runs this effect twice — must not
  // lose it, so it is kept here, per Spec, and carried onto the read that is used.
  const firstCatchUp = useRef<Record<string, DocWithGraph['catchUp']>>({});

  useEffect(() => {
    let live = true;
    input.current = null;
    setState({ status: 'loading' });
    (async () => {
      // All five at once, by the handle in the URL: the per-Spec reads accept it, so the
      // page does not wait a whole request round for the doc's UUID first.
      const docRead = fetchDoc(handle);
      const parts = Promise.all([fetchAcsForBrief(handle), fetchIssues(handle), fetchAssetsOrNone(handle), fetchDocComments(handle)]);
      // An unknown Spec fails every read; the doc's own failure is the one that says
      // "not found" (NotFoundError, std-7), so it is the one reported, whichever lands first.
      const [docResult, partsResult] = await Promise.allSettled([docRead, parts]);
      if (docResult.status === 'rejected') throw docResult.reason;
      if (partsResult.status === 'rejected') throw partsResult.reason;
      let doc = docResult.value;
      const [acs, issues, assets, comments] = partsResult.value;
      if (doc.catchUp?.hasCatchUp && !firstCatchUp.current[handle]) firstCatchUp.current[handle] = doc.catchUp;
      const seen = firstCatchUp.current[handle];
      if (seen && !doc.catchUp?.hasCatchUp) doc = { ...doc, catchUp: seen };
      return { doc, acs, issues, assets, comments };
    })().then(
      (loaded) => {
        if (!live) return;
        input.current = loaded;
        setState({ status: 'ready', model: buildSpecViewModel(loaded) });
      },
      (err: unknown) => {
        console.error('[spec-map] could not load the Spec', err);
        if (live) setState({ status: 'error', error: err instanceof Error ? err : new Error(String(err)) });
      },
    );
    return () => {
      live = false;
    };
  }, [handle]);

  const refresh = useCallback(
    async (parts: Set<Part>) => {
      const current = input.current;
      if (!current || parts.size === 0) return;
      const docId = current.doc.id;
      const ticket = Object.fromEntries([...parts].map((p) => [p, ++latest.current[p]])) as Partial<Record<Part, number>>;
      const read = <T,>(part: Part, fetcher: () => Promise<T>) =>
        parts.has(part) ? fetcher().then((v) => [part, v] as const) : Promise.resolve(null);
      try {
        const results = await Promise.all([
          read('doc', () => fetchDoc(handle)),
          read('acs', () => fetchAcsForBrief(docId)),
          read('issues', () => fetchIssues(docId)),
          read('assets', () => fetchAssetsOrNone(docId)),
          read('comments', () => fetchDocComments(docId)),
        ]);
        const base = input.current;
        if (!base || base.doc.id !== docId) return;
        const next: SpecViewInput = { ...base };
        for (const r of results) {
          if (!r || ticket[r[0]] !== latest.current[r[0]]) continue;
          Object.assign(next, { [r[0]]: r[1] });
        }
        input.current = next;
        setState({ status: 'ready', model: buildSpecViewModel(next) });
      } catch (err) {
        // The Spec stays on screen as last read; the next change or reload tries again.
        console.error('[spec-map] could not refresh the Spec', err);
      }
    },
    [handle],
  );

  const reload = useCallback(() => void refresh(new Set(ALL_PARTS)), [refresh]);
  // spec-660: an image's signed URL expired — re-read only the assets.
  const reloadAssets = useCallback(() => void refresh(new Set<Part>(['assets'])), [refresh]);
  // spec-589 t-9: a write that changes only the doc row (pause, unpause) re-reads only
  // the doc part, not the ACs, issues and comments too (std-39).
  const reloadDoc = useCallback(() => void refresh(new Set<Part>(['doc'])), [refresh]);
  const docId = state.status === 'ready' ? state.model.doc.id : undefined;
  useDocChangeStream(docId, (changes) => void refresh(partsFor(changes)));
  return { ...state, reload, reloadDoc, reloadAssets };
}

/** The assets never stop the Spec from showing: a failed read logs and shows none (the
 *  next change or reload tries again). */
async function fetchAssetsOrNone(docId: string): Promise<Asset[]> {
  try {
    return await fetchAssets(docId);
  } catch (err) {
    console.error('[spec-map] could not load the Spec\'s assets', err);
    return [];
  }
}
