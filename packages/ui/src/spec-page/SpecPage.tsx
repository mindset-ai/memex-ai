// spec-page redesign — the Spec page as one document, and the place you hand each step
// to your coding agent.
//
// Memex's main interface is the coding agent, over MCP. This page reads the Spec, lets
// people comment on it together, and says plainly what this phase needs: the job in one
// sentence, the steps that make it up, and one Copy prompt per step and per item. It
// does not change the Spec itself and has no phase controls: the agent moves the phase,
// after asking you.
//
// Layout rules that hold in every phase:
//   1. One layout. The phase changes the words, never where things are.
//   2. It reads top to bottom: the narrative sections, Decisions, Acceptance criteria,
//      Tasks, the QA report when there is one, Activity. Nothing truncated, no tabs.
//   3. The left column is only Contents: anchor links with a count or a dot.
//   4. Comments sit in a margin beside what they are about (under it on a phone).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { claudeCodeAddCommand } from '@memex/shared';
import { NotFoundError } from '../api/errors';
import { tenantPath } from '../utils/tenantUrl';
import { mcpUrl } from '../utils/mcpUrl';
import { useSpecViewModel, type SpecViewModel } from '../spec-map/specViewModel';
import { TagDialogShell } from '../components/TagDialogShell';
import { MemoizedMarkdown, withRenderedMarkers } from '../components/SectionCard';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { useMcpToolCalled } from '../hooks/useMcpToolCalled';
import { useChat } from '../components/ChatContext';
import { useLeftColumn } from '../components/LeftColumn';
import { useAuth } from '../components/AuthContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { SpecPageCtx, useSpecPage, type SpecPageContext } from './pageContext';
import { scrollToId } from './scroll';
import { SheetHeading, SpecActionsMenu, useVersioning } from './SpecChrome';
import { useCommentMentions } from './mentions';
import { COMMENT_PARAM, parseCommentParam } from '../utils/commentDeepLink';
import { phaseGate, phaseGateFacts } from '../components/PhaseDirective';
import { CriterionRow, DecisionCard, Fold, IssueRow, ProseSection, Row, SectionHead, TaskProgress, TaskRow, sectionTitle } from './SpecBlocks';
import { Margin } from './Margin';
import { AssetsList } from './Assets';
import { CopyPrompt, ItemPrompt } from './CopyPrompt';
import { CheckIcon, ChevronIcon, CopyIcon, ShareIcon } from './icons';
import { phasePrompt, quote } from './prompts';
import { isAgentChannel, liveStatus, timeAgo, useNow, useSpecActivity } from './live';
import { specHandoffContext } from '../components/PhaseHandoffLines';
import { useOrgScaffoldBlocks } from '../hooks/useOrgScaffoldBlocks';
import { JOB_PHASES, PHASE_NAMES, attentionFor, criterionResult, discussionComments, openIssues, isOpenDecision, isWaiting, jobFor, liveCriteria, type Job, type JobStep } from './job';

export function SpecPage() {
  const { id = '' } = useParams<{ id: string }>();
  const location = useLocation();
  const view = useSpecViewModel(id);
  if (view.status === 'loading') return <div className="px-6 py-4 text-sm text-muted">Loading…</div>;
  if (view.status === 'error' && view.error instanceof NotFoundError) {
    // std-7: an unknown Spec and one the reader may not see read the same.
    return (
      <div className="px-6 py-4">
        <Link to={tenantPath('/specs')} className="text-sm text-secondary hover:text-primary">
          &larr; Back to specs
        </Link>
        <div className="mt-4 rounded-lg border border-edge bg-panel py-16 text-center text-secondary">Spec not found</div>
      </div>
    );
  }
  if (view.status === 'error') {
    return (
      <div role="alert" className="px-6 py-4 text-sm text-status-danger-text">
        Could not load this Spec. Reload the page to try again.
      </div>
    );
  }
  if (view.model.doc.docType !== 'spec') {
    const pathname = location.pathname.replace(/\/specs\/[^/]+.*$/, `/docs/${view.model.doc.handle}`);
    return <Navigate to={{ pathname, search: location.search }} replace />;
  }
  return <LoadedSpecPage model={view.model} reload={view.reload} reloadDoc={view.reloadDoc} reloadAssets={view.reloadAssets} />;
}

function LoadedSpecPage({ model, reload, reloadDoc, reloadAssets }: { model: SpecViewModel; reload: () => void; reloadDoc: () => void; reloadAssets: () => void }) {
  const { doc } = model;
  const location = useLocation();
  const params = useParams<{ decId?: string; issueId?: string }>();
  const { canWrite } = useMemexAccess(location.pathname);
  const { user, isAuthenticated } = useAuth();
  const agentConnected = useMcpToolCalled(isAuthenticated);
  const orgBlocks = useOrgScaffoldBlocks();
  const [composingOn, setComposingOn] = useState<string | null>(null);
  const [manualPrompt, setManualPrompt] = useState<string | null>(null);
  const [toastText, setToastText] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const toast = useCallback((message: string) => {
    setToastText(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastText(''), 3000);
  }, []);
  useDocumentTitle({ kind: 'spec', handle: doc.handle, name: doc.title });

  // The assistant column starts closed and works on THIS Spec.
  const leftColumn = useLeftColumn();
  const chat = useChat();
  // The one exception: the landing right after creating the Spec (spec-482), where the
  // assistant opens on its recap.
  const creationLanding = (location.state as { creationLanding?: boolean } | null)?.creationLanding === true;
  useLayoutEffect(() => {
    if (creationLanding) leftColumn.showTab('assistant');
    else leftColumn.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);
  useEffect(() => {
    chat.setDocId(doc.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);
  useEffect(() => {
    chat.setDoc(doc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);
  useEffect(
    () => () => {
      chat.setDocId(null);
      chat.setDoc(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [searchParams, setSearchParams] = useSearchParams();
  const versioning = useVersioning(model);
  const mentions = useCommentMentions(model);

  // Items' handles by id, for links between items (a blocker, an origin decision).
  const handles = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of model.decisions) m.set(d.id, `dec-${d.seq}`);
    for (const a of model.acs) m.set(a.ac.id, `ac-${a.ac.seq}`);
    for (const t of model.tasks) m.set(t.id, `t-${t.seq}`);
    for (const i of model.issues) m.set(i.id, `issue-${i.seq}`);
    return m;
  }, [model.decisions, model.acs, model.tasks, model.issues]);
  const [openDetails, setOpenDetails] = useState<ReadonlySet<string>>(new Set());
  const toggleDetails = useCallback((handle: string) => {
    setOpenDetails((prev) => {
      const next = new Set(prev);
      if (next.has(handle)) next.delete(handle);
      else next.add(handle);
      return next;
    });
  }, []);
  /** Go to an item: open its details when it has some, then scroll to it. */
  const goToHandle = useCallback((handle: string) => {
    if (/^(t|ac)-\d+$/.test(handle)) setOpenDetails((prev) => new Set(prev).add(handle));
    requestAnimationFrame(() => scrollToId(handle));
  }, []);
  // Links into the page land on their item (spec-64 i-3):
  //   /decisions/dec-N, /issues/issue-N      the route's own sub-path
  //   ?decision=dec-N, ?task=t-N, ?issue=…    links inside comments (DecisionLink,
  //                                           TaskLink), forwarded from /docs/<id>
  // Each distinct target is followed once — the page stays mounted when only the
  // sub-path changes, so the follow is keyed on the target, not on the mount. The
  // query links are then dropped from the URL (with the old page's `tab`), so a reload
  // does not follow them again.
  const pathTarget = params.decId ?? params.issueId ?? null;
  const queryTarget = searchParams.get('decision') ?? searchParams.get('task') ?? searchParams.get('issue');
  const followedTarget = useRef<string | null>(null);
  useEffect(() => {
    const target = queryTarget ?? pathTarget;
    if (!target || target === followedTarget.current) return;
    followedTarget.current = target;
    const handle = handleForRef(model, target);
    if (handle) goToHandle(handle);
    if (queryTarget || searchParams.has('tab')) {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const k of ['decision', 'task', 'issue', 'tab']) next.delete(k);
          return next;
        },
        { replace: true },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathTarget, queryTarget]);

  const openItem = useCallback((id: string) => {
    const handle = handles.get(id);
    if (handle) goToHandle(handle);
  }, [handles, goToHandle]);

  // ?comment=c-N (mention emails, copied comment links): land on that comment, mark it
  // current, then drop the parameter so a remount does not follow it again.
  const [linkedCommentSeq] = useState(() => parseCommentParam(searchParams.get(COMMENT_PARAM)));
  const linkedComment = linkedCommentSeq == null ? null : [...model.commentsByItemId.values()].flat().find((c) => c.seq === linkedCommentSeq) ?? null;
  const followedComment = useRef(false);
  useEffect(() => {
    if (followedComment.current || !linkedComment) return;
    followedComment.current = true;
    requestAnimationFrame(() => requestAnimationFrame(() => scrollToId(`comment-${linkedComment.id}`)));
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(COMMENT_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [linkedComment, setSearchParams]);

  // The assistant works on this Spec: it knows how many comments are open and what
  // blocks the next phase, and it can bring an item forward (std-38 render_navigate).
  const openCommentCount = discussionComments(model).filter((c) => !c.resolvedAt).length;
  useEffect(() => {
    chat.setOpenCommentCount(openCommentCount);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openCommentCount]);
  const gate = phaseGate(
    phaseGateFacts({ phase: doc.status, narrativeLastConsolidatedAt: doc.narrativeLastConsolidatedAt ?? null, decisions: model.decisions, acs: model.acs, tasks: model.tasks }),
  );
  const gateKey = JSON.stringify(gate);
  useEffect(() => {
    chat.setNextStep(gate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gateKey]);
  useEffect(() => {
    chat.setSpecMapNavigation(true);
    return () => {
      chat.setNextStep(null);
      chat.setSpecMapNavigation(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const nav = chat.scaffoldNav;
  const consumedNavSeq = useRef(chat.scaffoldNav?.seq ?? null);
  useEffect(() => {
    if (!nav || nav.seq === consumedNavSeq.current) return;
    consumedNavSeq.current = nav.seq;
    if (nav.target.surface !== 'spec' || !nav.target.ref) return;
    const handle = handleForRef(model, nav.target.ref);
    if (handle) goToHandle(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav?.seq]);

  const activity = useSpecActivity(model);
  const now = useNow();
  useFlashChanges(model);

  const ctx: SpecPageContext = {
    model,
    activity,
    now,
    canWrite,
    authorName: user?.name?.trim() || user?.email || 'You',
    orgBlocks,
    agentConnected,
    composingOn,
    setComposingOn,
    reload,
    toast,
    showPrompt: setManualPrompt,
    openDetails,
    toggleDetails,
    openItem,
    handleOf: (id: string) => handles.get(id),
    linkedCommentId: linkedComment?.id ?? null,
    mentions,
  };
  const job = jobFor(model);
  const criteria = liveCriteria(model);
  const decisions = model.decisions.filter((d) => d.status !== 'rejected');
  const sectionPrompts = sectionPromptsFor(model, job, canWrite);
  const issuesOpen = openIssues(model);
  const issuesClosed = model.issues.filter((i) => i.status !== 'open');
  const rejectedDecisions = model.decisions.filter((d) => d.status === 'rejected');
  const retiredCriteria = model.acs.filter((a) => a.ac.status !== 'active');
  const acSeqById = useMemo(() => new Map(model.acs.map((a) => [a.ac.id, a.ac.seq])), [model.acs]);

  // In-page links scroll the page's own area; a comment marker in the text jumps to
  // its comment in the margin.
  const onPageClick = (e: MouseEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    const marker = el.closest<HTMLElement>('[data-marker-seq]');
    if (marker) {
      const seq = Number(marker.dataset.markerSeq);
      const hit = [...model.commentsByItemId.values()].flat().find((c) => c.seq === seq);
      if (hit) {
        e.preventDefault();
        scrollToId(`comment-${hit.id}`);
      }
      return;
    }
    const a = el.closest('a[href^="#"]');
    if (!a) return;
    const target = a.getAttribute('href')!.slice(1);
    if (!target || !document.getElementById(target)) return;
    e.preventDefault();
    scrollToId(target);
  };

  return (
    <SpecPageCtx.Provider value={ctx}>
      {/* `relative` matters: it is the containing block for the page's sr-only labels
          (position: absolute). Without it they resolve against the document, sit far
          below the app frame's overflow-hidden box, and let the whole page scroll past
          the frame. */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- delegates real <a> and marker clicks */}
      <div data-testid="spec-page" className="spec-page spec-desk relative min-h-full" onClick={onPageClick}>
        <ControlBar job={job} menu={<SpecActionsMenu model={model} canWrite={canWrite} reload={reload} reloadDoc={reloadDoc} />} />
        <div className="mx-auto max-w-[1440px] px-4 pb-24 pt-6 sm:px-6">
          <div className="grid items-start gap-6 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-10">
            <Contents model={model} job={job} />
            <div className="min-w-0">
              <JobPanel job={job} />
              <article aria-label="Spec" className="spec-sheet">
                <Row>
                  <SheetHeading model={model} canWrite={canWrite} reload={reload} reloadDoc={reloadDoc} versions={versioning.versions} onCompare={versioning.onCompare} />
                </Row>

                {versioning.compare ? (
                  <div className="mt-10">{versioning.compare}</div>
                ) : (
                  <>
                {/* spec-660: the connected assets, part of the document, beneath the title
                    and before the first section. Renders nothing when there are none. */}
                <AssetsList assets={model.assets} canWrite={canWrite} onExpired={reloadAssets} />
                {model.sections.map((s) => (
                  <ProseSection key={s.id} section={s} />
                ))}

                {/* The working record: decisions, criteria, tasks, the QA report and activity
                    sit in their own band at the foot of the sheet, so they read as the Spec's
                    machinery rather than more of its prose. */}
                <div className="spec-ledger">
                <section id="decisions" aria-label="Decisions" className="mt-14 scroll-mt-24">
                  <Row>
                    <SectionHead title="Decisions" info="decisions" count={decisionSummary(decisions)}>
                      {sectionPrompts.decisions}
                    </SectionHead>
                    {decisions.length === 0 && <p className="m-0 mb-3 text-[15px] text-muted">No decisions yet. Your agent adds them as it finds choices the Spec leaves open.</p>}
                  </Row>
                  {decisions.map((d) => (
                    <DecisionCard key={d.id} decision={d} />
                  ))}
                  {rejectedDecisions.length > 0 && (
                    <Row>
                      <Fold label={`${rejectedDecisions.length} rejected`}>
                        {rejectedDecisions.map((d) => (
                          <DecisionCard key={d.id} decision={d} />
                        ))}
                      </Fold>
                    </Row>
                  )}
                </section>

                <section id="criteria" aria-label="Acceptance criteria" className="mt-14 scroll-mt-24">
                  <Row>
                    <SectionHead
                      title="Acceptance criteria"
                      info="criteria"
                      count={`${criteria.filter((a) => criterionResult(a) === 'Passing').length} of ${criteria.length} passing`}
                    >
                      {sectionPrompts.criteria}
                    </SectionHead>
                  </Row>
                  {criteria.map((a) => (
                    <CriterionRow key={a.ac.id} criterion={a} />
                  ))}
                  {retiredCriteria.length > 0 && (
                    <Row>
                      <Fold label={`${retiredCriteria.length} no longer active`}>
                        {retiredCriteria.map((a) => (
                          <CriterionRow key={a.ac.id} criterion={a} />
                        ))}
                      </Fold>
                    </Row>
                  )}
                </section>

                <section id="tasks" aria-label="Tasks" className="mt-14 scroll-mt-24">
                  <Row>
                    <SectionHead
                      title="Tasks"
                      info="tasks"
                      count={
                        model.tasks.length ? (
                          <>
                            <TaskProgress tasks={model.tasks} />
                            {`${model.tasks.filter((t) => t.status === 'complete').length} of ${model.tasks.length} done`}
                          </>
                        ) : (
                          'None yet'
                        )
                      }
                    >
                      {sectionPrompts.tasks}
                    </SectionHead>
                    {model.tasks.length === 0 && (
                      <p className="m-0 mt-3 text-[15px] leading-relaxed text-muted">No tasks yet. Your agent breaks the work into tasks when the Spec moves to Build.</p>
                    )}
                  </Row>
                  {model.tasks.map((t) => (
                    <TaskRow key={t.id} task={t} acSeqById={acSeqById} />
                  ))}
                </section>

                {model.issues.length > 0 && (
                  <section id="issues" aria-label="Issues" className="mt-14 scroll-mt-24">
                    <Row>
                      <SectionHead
                        title="Issues"
                        info="issues"
                        count={issuesOpen.length ? `${plural(issuesOpen.length, 'open issue', 'open issues')}` : 'None open'}
                      >
                        {canWrite && issuesOpen.length > 0 && <ItemPrompt k="spec-fix-issues" waiting />}
                      </SectionHead>
                    </Row>
                    {issuesOpen.map((i) => (
                      <IssueRow key={i.id} issue={i} />
                    ))}
                    {issuesClosed.length > 0 && (
                      <Row>
                        <Fold label={`${issuesClosed.length} closed`}>
                          {issuesClosed.map((i) => (
                            <IssueRow key={i.id} issue={i} />
                          ))}
                        </Fold>
                      </Row>
                    )}
                  </section>
                )}

                {model.qaReports.length > 0 && (
                  <section id="qa-report" aria-label="QA report" className="mt-14 scroll-mt-24">
                    <Row>
                      <SectionHead title="QA report" />
                    </Row>
                    {[...model.qaReports].reverse().map((r) => (
                      <Row key={r.id} margin={<Margin itemId={r.id} kind="section" label={sectionTitle(r)} />}>
                        {model.qaReports.length > 1 && <h3 className="m-0 mb-2 text-base font-semibold text-heading">{sectionTitle(r)}</h3>}
                        <div className="spec-prose mb-6">
                          <MemoizedMarkdown content={withRenderedMarkers(r.content, new Set())} />
                        </div>
                      </Row>
                    ))}
                  </section>
                )}

                <Activity />
                </div>
                  </>
                )}
              </article>
              {versioning.catchUp}
            </div>
          </div>
        </div>
        <div
          role="status"
          aria-live="polite"
          className={`pointer-events-none fixed bottom-6 left-1/2 z-50 max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-[10px] bg-heading px-4 py-2.5 text-center text-sm font-medium text-page shadow-lg transition-opacity ${toastText ? 'opacity-100' : 'opacity-0'}`}
        >
          {toastText}
        </div>
        {manualPrompt && (
          // Shown only when the browser refuses the clipboard: the prompt, to copy by hand.
          <TagDialogShell
            title="Copy this prompt"
            testId="spec-prompt-manual"
            onClose={() => setManualPrompt(null)}
            footer={
              <button type="button" className="spec-btn" onClick={() => setManualPrompt(null)}>
                Close
              </button>
            }
          >
            <pre className="m-0 select-all whitespace-pre-wrap rounded-lg border border-edge bg-surface px-4 py-3.5 font-mono text-[13px] leading-relaxed text-heading">{manualPrompt}</pre>
            <p className="mt-2 mb-0 text-[13px] text-muted">Copying is blocked here. Select the text and paste it into your coding agent.</p>
          </TagDialogShell>
        )}
      </div>
    </SpecPageCtx.Provider>
  );
}

/** When a change arrives while the page is open, the item it changed (a task, a
 *  criterion, a decision) briefly highlights, so a build can be seen moving. The first
 *  read sets the baseline; nothing flashes on load. */
function useFlashChanges(model: SpecViewModel) {
  const prev = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    const next = new Map<string, string>();
    for (const t of model.tasks) next.set(`t-${t.seq}`, t.status);
    for (const a of model.acs) next.set(`ac-${a.ac.seq}`, a.verificationState);
    for (const d of model.decisions) next.set(`dec-${d.seq}`, d.status);
    const before = prev.current;
    prev.current = next;
    if (!before) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return;
    for (const [id, state] of next) {
      if (before.get(id) === state) continue;
      const el = document.getElementById(id);
      if (!el) continue;
      el.classList.remove('spec-flash');
      void el.offsetWidth;
      el.classList.add('spec-flash');
    }
  }, [model]);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;


/** The prompt beside each working-record heading: the same Scaffold prompts the job
 *  panel offers, solid while that section has work waiting (as in the job panel) and
 *  outline once it has none. */
function sectionPromptsFor(model: SpecViewModel, job: Job, canWrite: boolean): { decisions?: ReactNode; criteria?: ReactNode; tasks?: ReactNode } {
  if (!canWrite || job.phase === 'done') return {};
  const decisions = model.decisions.filter((d) => d.status !== 'rejected');
  const open = decisions.some((d) => isOpenDecision(d.status)) || discussionComments(model).some((c) => !c.resolvedAt);
  const criteria = liveCriteria(model);
  const failing = criteria.find((a) => criterionResult(a) === 'Failing');
  const build = phasePrompt(model.doc, 'build');
  const tasksLeft = model.tasks.length === 0 || model.tasks.some((t) => t.status !== 'complete');
  return {
    decisions:
      job.phase === 'verify' ? undefined : open ? (
        <ItemPrompt k="spec-settle-open" waiting />
      ) : (
        <ItemPrompt k="spec-find-decisions" waiting={job.phase === 'specify' && decisions.length === 0} />
      ),
    criteria: failing ? (
      <ItemPrompt k="spec-fix-criterion" waiting vars={{ itemHandle: `ac-${failing.ac.seq}`, itemText: quote(failing.ac.statement), itemPath: `acs/ac-${failing.ac.seq}` }} />
    ) : job.phase === 'verify' ? undefined : (
      <ItemPrompt k="spec-check-criteria" waiting={criteria.length === 0} />
    ),
    tasks: job.phase === 'build' && build ? <CopyPrompt label={build.label} text={build.text} waiting={tasksLeft} /> : undefined,
  };
}

/** The handle on this page for a ref the assistant names: s-N, dec-N (or D-N), ac-N,
 *  t-N, issue-N (i-N accepted), possibly qualified by its document (`spec-7:D-2`). */
function handleForRef(model: SpecViewModel, ref: string): string | null {
  const bare = ref.trim().toLowerCase().replace(/^.*\//, '').replace(/^[a-z]+-\d+:/, '').replace(/^d-(\d+)$/, 'dec-$1').replace(/^i-(\d+)$/, 'issue-$1');
  const m = /^(s|dec|ac|t|issue)-(\d+)$/.exec(bare);
  if (!m) return null;
  const seq = Number(m[2]);
  const has =
    m[1] === 's'
      ? model.sections.some((x) => x.seq === seq)
      : m[1] === 'dec'
        ? model.decisions.some((x) => x.seq === seq)
        : m[1] === 'ac'
          ? model.acs.some((x) => x.ac.seq === seq)
          : m[1] === 't'
            ? model.tasks.some((x) => x.seq === seq)
            : model.issues.some((x) => x.seq === seq);
  return has ? `${m[1]}-${seq}` : null;
}

function decisionSummary(decisions: SpecViewModel['decisions']): string {
  const open = decisions.filter((d) => isOpenDecision(d.status)).length;
  if (decisions.length === 0) return 'None yet';
  return open > 0 ? `${open} open · ${decisions.length - open} decided` : `${decisions.length} decided`;
}

// ── The one thing to do next ─────────────────────────────────────────────────────
//
// A step's Copy prompt is filled while that step has work waiting (no decisions yet,
// something unresolved, no criteria yet) and outline once it is done. The bar's prompt
// is filled when nothing in the panel is waiting and the phase prompt is the next thing
// to do (in Build, while the agent is still building); in Specify, once all three steps
// are done, the bar offers "Get ready to build" instead.

type Primary = { kind: 'step'; index: number } | { kind: 'next' } | { kind: 'phase' } | null;

function primaryOf(job: Job): Primary {
  const index = job.steps.findIndex((s) => isWaiting(s.state) && s.prompt);
  if (index >= 0) return { kind: 'step', index };
  if (job.next.prompt?.waiting) return { kind: 'next' };
  if (job.phasePromptWaiting) return { kind: 'phase' };
  return null;
}

// ── The fixed bar: where the Spec is, your agent, the phase prompt ───────────────

function ControlBar({ job, menu }: { job: Job; menu: ReactNode }) {
  const page = useSpecPage();
  const idx = JOB_PHASES.indexOf(job.phase);
  const phase = phasePrompt(page.model.doc, job.phase);
  const primary = primaryOf(job);
  return (
    <div data-testid="spec-control-bar" role="region" aria-label="Spec controls" className="spec-bar sticky top-0 z-30">
      {/* 48px, the height of the assistant panel's header beside it, so the two read as
          one header across the screen. */}
      <div className="mx-auto flex min-h-12 max-w-[1440px] flex-wrap items-center gap-x-5 gap-y-1.5 px-4 py-1.5 sm:px-6">
        <ol aria-label="Phase" className="m-0 flex list-none items-center gap-2 p-0">
          {JOB_PHASES.map((p, i) => {
            const cur = i === idx;
            const past = i < idx;
            return (
              <li key={p} aria-current={cur ? 'step' : undefined} className={`items-center gap-2 ${cur ? 'flex' : 'hidden md:flex'}`}>
                {i > 0 && <span aria-hidden="true" className="hidden h-px w-5 bg-edge md:inline-block" />}
                <span className={`inline-flex items-center gap-1.5 text-[13px] ${cur ? 'font-semibold text-heading' : past ? 'text-secondary' : 'text-muted'}`}>
                  <span aria-hidden="true" className={`h-2 w-2 rounded-full ${cur ? 'bg-accent' : past ? 'bg-muted' : 'border-[1.5px] border-muted'}`} />
                  {PHASE_NAMES[p]}
                </span>
              </li>
            );
          })}
        </ol>
        <AgentStatus />
        <span className="ml-auto flex items-center gap-2">
          {page.canWrite &&
            (job.readyToMove ? (
              <ItemPrompt k="spec-ready-for-build" large waiting />
            ) : (
              phase && <CopyPrompt large waiting={primary?.kind === 'phase'} label={phase.label} text={phase.text} />
            ))}
          <ShareButton />
          {menu}
        </span>
      </div>
    </div>
  );
}

/** Copies this Spec's link, for pasting to whoever should see it. */
function ShareButton() {
  const page = useSpecPage();
  const url = specHandoffContext(page.model.doc).url;
  const share = async () => {
    try {
      await navigator.clipboard.writeText(url);
      page.toast('Link copied — paste it to share this Spec');
    } catch {
      page.showPrompt(url);
    }
  };
  return (
    <button type="button" className="spec-btn spec-btn-sm spec-btn-solid" onClick={() => void share()} aria-label="Share: copy a link to this Spec">
      <ShareIcon />
      Share
    </button>
  );
}

/** Connected: a quiet line. Not connected: one small link that opens the command. */
function AgentStatus() {
  const page = useSpecPage();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const command = claudeCodeAddCommand(mcpUrl);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  // In Build and Verify the bar says what the agent is doing on this Spec right now.
  const live = liveStatus(page.model, page.activity, page.now);
  if (live && (page.agentConnected || live.kind !== 'not-started')) {
    if (live.kind === 'building') {
      return (
        <span role="status" className="inline-flex items-center gap-2 text-xs font-medium text-agent">
          <span aria-hidden="true" className="spec-live-dot" />
          {live.task ? `Your agent is building ${live.task}` : 'Your agent is working'}
          <span className="font-normal text-muted">· last change {timeAgo(live.lastAt, page.now)}</span>
        </span>
      );
    }
    return (
      <span role="status" className="inline-flex items-center gap-1.5 text-xs text-muted">
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-muted" />
        {live.kind === 'quiet' ? `Last agent activity ${timeAgo(live.lastAt, page.now)}` : 'Your agent hasn’t started yet'}
      </span>
    );
  }
  if (page.agentConnected) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted">
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-status-success-text" />
        Agent connected
      </span>
    );
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      page.toast('Command copied — run it in your terminal');
    } catch {
      page.showPrompt(command);
    }
  };
  return (
    <div ref={ref} className="relative">
      <button type="button" className="spec-ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-status-warning-text" />
        Connect your agent
      </button>
      {open && (
        <div role="dialog" aria-label="Connect your coding agent" className="absolute left-0 top-full z-40 mt-2 w-[min(440px,calc(100vw-32px))] rounded-xl border border-edge bg-page p-4 shadow-lg">
          <p className="m-0 text-sm font-semibold text-heading">Connect your coding agent</p>
          <p className="m-0 mt-1 text-[13px] text-secondary">Your agent does the work in each step over MCP. Run this once in your terminal.</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md border border-edge bg-surface px-2.5 py-1.5 font-mono text-[12px] text-heading">{command}</code>
            <button type="button" className="spec-btn spec-btn-sm" onClick={() => void copy()}>
              <CopyIcon />
              Copy
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── The job panel: what this phase needs of you ──────────────────────────────────

const HOW: { phase: (typeof JOB_PHASES)[number]; text: string; who: string }[] = [
  { phase: 'specify', text: 'You and your agent agree what to build: decisions settled, comments answered, criteria written.', who: 'You decide' },
  { phase: 'build', text: 'Your agent plans tasks, builds them and proves each criterion with a tagged test.', who: 'Your agent builds' },
  { phase: 'verify', text: 'Your agent checks it against the running system and writes the QA report.', who: 'Your agent checks, you sign off' },
  { phase: 'done', text: 'The page stays as the record of what was built and why.', who: 'The record' },
];

/** Whether the job panel is closed — one choice for every Spec, kept in this browser
 *  (a per-viewer convenience, like the Specs list's board or list view). */
const JOB_COLLAPSED_KEY = 'memex:spec-page:job-collapsed';

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(JOB_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function JobPanel({ job }: { job: Job }) {
  const page = useSpecPage();
  const [howOpen, setHowOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const idx = JOB_PHASES.indexOf(job.phase);
  const primary = primaryOf(job);
  const attention = attentionFor(page.model);
  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      window.localStorage.setItem(JOB_COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      /* storage unavailable: the choice lasts for this page only */
    }
  };
  if (collapsed) {
    return (
      <section id="your-job" aria-labelledby="your-job-h" className="spec-jobpanel mb-6 scroll-mt-24 !py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h2 id="your-job-h" className="m-0 text-[15px] font-semibold text-heading">
            {job.head}
          </h2>
          {job.phase === 'build' && page.model.tasks.length > 0 && (
            <span className="inline-flex items-center gap-2 text-[13px] tabular-nums text-muted">
              <TaskProgress tasks={page.model.tasks} />
              {page.model.tasks.filter((t) => t.status === 'complete').length}/{page.model.tasks.length} tasks
            </span>
          )}
          <ul className="m-0 flex min-w-0 flex-1 list-none flex-wrap items-center gap-x-4 gap-y-1.5 p-0" aria-label="Waiting on you">
            {attention.length === 0 ? (
              <li className="inline-flex items-center gap-1.5 text-[13px] text-muted">
                <span className="text-status-success-text">
                  <CheckIcon />
                </span>
                Nothing waiting on you
              </li>
            ) : (
              attention.map((a) => (
                <li key={a.text}>
                  <a href={a.target ? `#${a.target}` : '#your-job'} className="inline-flex items-center gap-1.5 text-[13px] text-secondary hover:text-heading hover:underline">
                    <span aria-hidden="true" className={`h-2 w-2 rounded-full ${a.tone === 'bad' ? 'bg-status-danger-text' : 'bg-status-warning-text'}`} />
                    {a.text}
                  </a>
                </li>
              ))
            )}
          </ul>
          <button type="button" className="spec-ghost" aria-expanded={false} aria-controls="your-job" onClick={toggle}>
            <ChevronIcon down />
            Show steps
          </button>
        </div>
      </section>
    );
  }
  return (
    <section id="your-job" aria-labelledby="your-job-h" className="spec-jobpanel mb-6 scroll-mt-24">
      <div className="flex items-start justify-between gap-3">
        <h2 id="your-job-h" className="m-0 text-lg font-semibold tracking-[-0.01em] text-heading">
          {job.head}
        </h2>
        <button type="button" className="spec-ghost -mt-1 shrink-0" aria-expanded aria-controls="your-job" onClick={toggle}>
          <ChevronIcon />
          Hide steps
        </button>
      </div>
      <p className="m-0 mt-1 max-w-[70ch] text-sm text-secondary">
        {job.why}{' '}
        <button type="button" className="text-accent hover:underline" aria-expanded={howOpen} onClick={() => setHowOpen((v) => !v)}>
          {howOpen ? 'Hide how a Spec moves' : 'How a Spec moves'}
        </button>
      </p>
      {howOpen && (
        <ol className="m-0 mt-3 grid list-none grid-cols-2 gap-x-6 gap-y-3 p-0 md:grid-cols-4">
          {HOW.map((h, i) => (
            <li key={h.phase} className="text-[13px] text-secondary">
              <b className={`block text-sm ${i === idx ? 'text-accent' : 'text-heading'}`}>
                {PHASE_NAMES[h.phase]}
                {i === idx ? ' · you are here' : ''}
              </b>
              <span className="block text-xs text-muted">{h.who}</span>
              {h.text}
            </li>
          ))}
        </ol>
      )}
      <ul className="m-0 mt-3 list-none divide-y divide-edge/60 p-0">
        {job.steps.map((s) => (
          <StepRow key={s.title} step={s} />
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-edge/60 py-3 text-[13px] text-muted">
        <span className="min-w-0 flex-[1_1_240px]">{job.next.text}</span>
        {job.next.prompt && page.canWrite && <ItemPrompt k={job.next.prompt.key} waiting={primary?.kind === 'next'} fixed />}
      </div>
    </section>
  );
}

function StepRow({ step: s }: { step: JobStep }) {
  const page = useSpecPage();
  const title = <b className="font-semibold text-heading">{s.title}</b>;
  return (
    <li className="grid grid-cols-[20px_minmax(0,1fr)] items-center gap-x-3 gap-y-2 py-3 sm:grid-cols-[20px_minmax(0,1fr)_auto]">
      <StepIcon state={s.state} />
      <span className="min-w-0 text-sm">
        {s.target ? (
          <a href={`#${s.target}`} className="hover:underline">
            {title}
          </a>
        ) : (
          title
        )}
        <span className="block text-[13px] text-muted">{s.detail}</span>
      </span>
      {s.prompt && page.canWrite && (
        <span className="col-start-2 sm:col-start-auto">
          <ItemPrompt k={s.prompt.key} vars={s.prompt.vars} waiting={isWaiting(s.state)} fixed />
        </span>
      )}
    </li>
  );
}

/** The state of a step, by its mark alone: amber for waiting on you, red for failing,
 *  green when done, a hollow ring otherwise. No coloured rows. */
function StepIcon({ state }: { state: JobStep['state'] }) {
  const base = 'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full';
  if (state === 'done') {
    return (
      <span aria-hidden="true" className={`${base} text-status-success-text`}>
        <CheckIcon />
      </span>
    );
  }
  if (state === 'bad') {
    return (
      <span aria-hidden="true" className={`${base} bg-status-danger-text text-[11px] font-bold text-page`}>
        !
      </span>
    );
  }
  if (state === 'todo' || state === 'you') {
    return (
      <span aria-hidden="true" className={base}>
        <span className="h-2.5 w-2.5 rounded-full bg-status-warning-text" />
      </span>
    );
  }
  return <span aria-hidden="true" className={`${base} border-[1.5px] border-edge-strong`} />;
}

// ── Contents ────────────────────────────────────────────────────────────────────

function Contents({ model, job }: { model: SpecViewModel; job: Job }) {
  const decisions = model.decisions.filter((d) => d.status !== 'rejected');
  const open = decisions.filter((d) => isOpenDecision(d.status)).length;
  const criteria = liveCriteria(model);
  const results = criteria.map(criterionResult);
  const failing = results.includes('Failing');
  const done = model.tasks.filter((t) => t.status === 'complete').length;
  const needs = job.steps.some((s) => isWaiting(s.state));
  const allComments = discussionComments(model);
  const issuesOpenC = openIssues(model);
  const unresolvedComments = allComments.filter((c) => !c.resolvedAt);
  const rows: { label: string; id: string; count?: string; dot?: 'warn' | 'bad'; live?: boolean; sr?: string }[] = [
    { label: 'Your job', id: 'your-job', dot: needs ? 'warn' : undefined, sr: needs ? ' (needs you)' : '' },
    // spec-660: where the Assets list sits — after the title, before the first section.
    ...(model.assets.length ? [{ label: 'Assets', id: 'assets', count: String(model.assets.length) }] : []),
    ...model.sections.map((s) => ({ label: sectionTitle(s), id: `s-${s.seq}` })),
    // Every count reads done out of total; the dot shows only while something is open.
    {
      label: 'Decisions',
      id: 'decisions',
      count: `${decisions.length - open}/${decisions.length}`,
      dot: open ? 'warn' : undefined,
      sr: open ? ` (${open} open)` : '',
    },
    // Comments: resolved of all, with the amber dot while any is unresolved. The link
    // lands on the first unresolved comment in the margin (else the first comment).
    ...(allComments.length
      ? [
          {
            label: 'Comments',
            id: `comment-${(unresolvedComments[0] ?? allComments[0]).id}`,
            count: `${allComments.length - unresolvedComments.length}/${allComments.length}`,
            dot: unresolvedComments.length ? ('warn' as const) : undefined,
            sr: unresolvedComments.length ? ` (${unresolvedComments.length} unresolved)` : '',
          },
        ]
      : [{ label: 'Comments', id: 'your-job', count: '0/0' }]),
    {
      label: 'Acceptance criteria',
      id: 'criteria',
      count: `${results.filter((r) => r === 'Passing').length}/${criteria.length}`,
      dot: failing ? 'bad' : undefined,
      sr: failing ? ' (failing)' : '',
    },
    // A task in progress turns a small ring in the agent's colour: the build is live.
    {
      label: 'Tasks',
      id: 'tasks',
      count: model.tasks.length ? `${done}/${model.tasks.length}` : '–',
      live: model.tasks.some((t) => t.status === 'in_progress'),
      sr: model.tasks.some((t) => t.status === 'in_progress') ? ' (in progress)' : '',
    },
    ...(issuesOpenC.length
      ? [
          {
            label: 'Issues',
            id: 'issues',
            count: `${issuesOpenC.length} open`,
            dot: issuesOpenC.some((i) => i.type === 'bug') ? ('bad' as const) : ('warn' as const),
            sr: ` (${issuesOpenC.length} open)`,
          },
        ]
      : []),
    ...(model.qaReports.length ? [{ label: 'QA report', id: 'qa-report' }] : []),
    { label: 'Activity', id: 'activity' },
  ];
  return (
    <nav aria-label="Contents" className="flex flex-col gap-0.5 rounded-xl border border-edge p-1.5 lg:sticky lg:top-[76px] lg:rounded-none lg:border-0 lg:p-0">
      <div className="px-2.5 pb-2 pt-1.5 text-xs font-semibold uppercase tracking-[0.06em] text-muted lg:pt-0">Contents</div>
      {rows.map((r) => (
        <a key={`${r.label}:${r.id}`} href={`#${r.id}`} className="flex items-center justify-between gap-2 rounded-md px-2.5 py-[7px] text-sm text-secondary hover:bg-surface hover:text-heading">
          <span className="flex min-w-0 items-center gap-2">
            {r.live ? (
              <span aria-hidden="true" className="spec-spin h-2.5 w-2.5 shrink-0 rounded-full border-[1.5px] border-agent/25 border-t-agent" />
            ) : (
              <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${r.dot === 'warn' ? 'bg-status-warning-text' : r.dot === 'bad' ? 'bg-status-danger-text' : 'bg-transparent'}`} />
            )}
            <span className="truncate">{r.label}</span>
            {r.sr && <span className="sr-only">{r.sr}</span>}
          </span>
          {r.count && <span className="whitespace-nowrap text-xs tabular-nums text-muted">{r.count}</span>}
        </a>
      ))}
    </nav>
  );
}

// ── Activity ────────────────────────────────────────────────────────────────────

type ActivityFilter = 'all' | 'agent' | 'people';

/** The Spec's activity, newest first. An agent's change (over MCP, or the in-app
 *  assistant) is marked in the agent colour and named as that person's agent; a
 *  person's own change in the accent. A row that arrives while the page is open fades in. */
function Activity() {
  const page = useSpecPage();
  const rows = page.activity;
  const [filter, setFilter] = useState<ActivityFilter>('all');
  // Rows newer than the first read fade in as they arrive.
  const firstSeen = useRef<string | null>(null);
  if (rows && rows.length && firstSeen.current === null) firstSeen.current = rows[0].at;
  const shown = (rows ?? []).filter((r) => (filter === 'all' ? true : filter === 'agent' ? isAgentChannel(r.channel) : !isAgentChannel(r.channel)));
  return (
    <section id="activity" aria-label="Activity" className="mt-14 scroll-mt-24">
      <Row>
        <SectionHead title="Activity" info="activity">
          <span role="group" aria-label="Show activity from" className="inline-flex rounded-lg border border-edge p-0.5 text-xs">
            {(['all', 'agent', 'people'] as const).map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                className={`rounded-md px-2.5 py-1 font-medium ${filter === f ? 'bg-surface text-heading' : 'text-muted hover:text-heading'}`}
              >
                {f === 'all' ? 'All' : f === 'agent' ? 'Agent' : 'People'}
              </button>
            ))}
          </span>
        </SectionHead>
        {rows === null ? (
          <p className="m-0 text-sm text-muted">Loading…</p>
        ) : shown.length === 0 ? (
          <p className="m-0 text-sm text-muted">{filter === 'all' ? 'Nothing yet.' : filter === 'agent' ? 'Nothing from an agent yet.' : 'Nothing from people yet.'}</p>
        ) : (
          <ol className="m-0 list-none p-0">
            {shown.map((r, i) => {
              const agent = isAgentChannel(r.channel);
              const fresh = firstSeen.current !== null && r.at > firstSeen.current;
              const who = r.actorName ? (agent ? `${r.actorName}’s agent` : r.actorName) : agent ? 'An agent' : 'Someone';
              return (
                <li key={`${r.at}-${i}`} className={`flex gap-3.5 border-b border-edge-subtle py-2.5 text-sm text-secondary ${fresh ? 'spec-fade-in' : ''}`}>
                  <span className="min-w-[80px] tabular-nums text-muted">{activityWhen(r.at)}</span>
                  <span aria-hidden="true" className={`mt-[7px] h-2 w-2 shrink-0 rounded-full ${agent ? 'bg-agent' : 'bg-accent'}`} />
                  <span className="min-w-0">
                    <span className={`font-medium ${agent ? 'text-agent' : 'text-accent'}`}>{who} </span>
                    {r.narrative ?? [r.action, r.kind].filter(Boolean).join(' ')}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </Row>
    </section>
  );
}

function activityWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (now.getTime() - d.getTime() < 60_000) return 'Just now';
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
