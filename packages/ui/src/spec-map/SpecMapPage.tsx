// spec-645 — the one Spec page (spec-578's phase-lens design, simplified; the tabbed
// page and the new-design switch are gone).
//
// Header: the title, the byline (owner, date, assignees, tags, presence; Code-grounded
// only when stale), and at its right an Ask button that opens the Spec assistant and
// ONE ⋯ menu that holds every Spec action. There is no posture control: everyone with
// write access has the same rights on every Spec (dec-2).
//
// Phase row: the gate box (what blocks the next phase, and the forward move — dec-1) and
// the stepper, Draft to Done, which only changes the view. Under it, one "Copy <phase>
// prompt" button. Then the view: the narrative (Draft, Specify), the four grouped lists
// (Build), the QA reports (Verify), the record with its Stats (Done).
import { isValidElement, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { HANDOFF_BUTTON_BY_PHASE, countStaleAcs } from '@memex/shared';
import { SPEC_STATUSES } from '../api/types';
import type { DocStatus, SpecStatus, Tag } from '../api/types';
import { clearDocSensitive, setDocSensitive } from '../api/client';
import { listVersions, type SnapshotToken, type VersionSummary } from '../api/docs';
import { NotFoundError } from '../api/errors';
import { tenantPath } from '../utils/tenantUrl';
import { useSpecViewModel, type SpecViewModel } from './specViewModel';
import { BuildMap } from './BuildMap';
import { SpecifyLens } from './SpecifyLens';
import { VerifyLens } from './VerifyLens';
import { DoneLens } from './DoneLens';
import { ConfirmPhaseMove, GateBox, previousPhase, type PhaseMoveFacts } from './PhaseMoves';
import { phaseGate, phaseGateFacts } from '../components/PhaseDirective';
import { specHandoffContext } from '../components/PhaseHandoffLines';
import { PromptButton } from '../components/PromptButton';
import { useOrgScaffoldBlocks } from '../hooks/useOrgScaffoldBlocks';
import { BylineAssignees } from '../components/BylineAssignees';
import { TagPicker } from '../components/TagPicker';
import { CodeGroundedBadge } from '../components/CodeGroundedBadge';
import { SpecTitleBanners } from '../components/SpecTitleBanners';
import { PauseReasonDialog } from '../components/PauseReasonDialog';
import { PauseAnnouncer, notePauseAct, usePauseFocusOnMount } from '../components/pauseHandoff';
import { SpecPresenceIndicator } from '../components/pulse/SpecPresenceIndicator';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { SpecManageMenu } from '../components/SpecManageMenu';
import type { SpecMenuItem } from '../components/SpecMenu';
import { usePresence } from '../hooks/usePresence';
import { useChat } from '../components/ChatContext';
import { useLeftColumn } from '../components/LeftColumn';
import { COMMENT_PARAM, parseCommentParam } from '../utils/commentDeepLink';
import { usePresenceHeartbeat } from '../hooks/usePresenceHeartbeat';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { phaseDisplayName } from '../utils/phaseDisplay';
import { formatDate, docSeq } from '../utils/format';
import { StatsView } from '../components/insights/StatsView';
import { VersionSwitcher } from '../components/VersionSwitcher';
import { DiffOverlay } from '../components/DiffOverlay';
import { CatchUpDialog } from '../components/CatchUpDialog';

/** A phase's view, or Stats — the Spec's figures, reached from ⋯ (never a phase). */
type Lens = DocStatus | 'stats';

export function SpecMapPage() {
  const { id = '' } = useParams<{ id: string }>();
  const location = useLocation();
  const view = useSpecViewModel(id);
  if (view.status === 'loading') {
    return <div className="px-6 py-4 text-sm text-muted">Loading…</div>;
  }
  if (view.status === 'error' && view.error instanceof NotFoundError) {
    // std-7: an unknown Spec and one the reader may not see read the same.
    return (
      <div className="px-6 py-4">
        <Link to={tenantPath('/specs')} className="text-sm text-secondary hover:text-primary">
          &larr; Back to specs
        </Link>
        <div className="mt-4 text-secondary text-center py-16 border border-edge rounded-lg bg-panel">Spec not found</div>
      </div>
    );
  }
  if (view.status === 'error') {
    return (
      <div role="alert" className="px-6 py-4 text-sm text-status-danger-text">
        Could not load this spec. Reload the page to try again.
      </div>
    );
  }
  // A free-form document reached through /specs/:id reads on its own page.
  if (view.model.doc.docType !== 'spec') {
    const pathname = location.pathname.replace(/\/specs\/[^/]+.*$/, `/docs/${view.model.doc.handle}`);
    return <Navigate to={{ pathname, search: location.search }} replace />;
  }
  return <LoadedSpec model={view.model} reload={view.reload} reloadDoc={view.reloadDoc} />;
}

function LoadedSpec({
  model,
  reload,
  reloadDoc,
}: {
  model: SpecViewModel;
  reload: () => void;
  /** Re-reads the doc part only — enough after a pause or unpause (std-39). */
  reloadDoc: () => void;
}) {
  const { doc } = model;
  const phase = doc.status as SpecStatus;
  const [lens, setLens] = useState<Lens>(phase);
  // The item the Build view opens on when another view, a deep link or the assistant
  // sends the reader there.
  const [focusId, setFocusId] = useState<string | null>(null);
  const openInBuild = (itemId?: string) => {
    setFocusId(itemId ?? null);
    setLens('build');
  };
  const view = (l: Lens) => {
    setFocusId(null);
    setLens(l);
  };

  // Links into the page, followed once on load and then dropped from the URL (replace),
  // so a remount cannot follow them again (#764 review Q3):
  //   ?comment=c-N           a section's comment opens in Specify (its SectionCard pins
  //                          it); a decision's or task's opens its item in Build.
  //   /decisions/:decId, /issues/:issueId, ?decision=dec-N, ?task=t-N
  //                          the item opens in Build (spec-64 i-3 deep links).
  const location = useLocation();
  const params = useParams<{ decId?: string; issueId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const [linkedCommentSeq] = useState(() => parseCommentParam(searchParams.get(COMMENT_PARAM)));
  const [linkedRef] = useState(
    () => params.decId ?? params.issueId ?? searchParams.get('decision') ?? searchParams.get('task') ?? searchParams.get('issue'),
  );
  const sectionIds = new Set(model.sections.map((x) => x.id));
  const linkedOwner =
    linkedCommentSeq == null
      ? null
      : ([...model.commentsByItemId.entries()].find(([, list]) => list.some((c) => c.seq === linkedCommentSeq))?.[0] ?? null);
  const followed = useRef(false);
  useEffect(() => {
    if (followed.current) return;
    const target = linkedRef ? resolveSpecRef(model, linkedRef) : null;
    if (!linkedOwner && !target) return;
    followed.current = true;
    if (linkedOwner) {
      if (sectionIds.has(linkedOwner)) setLens(phase === 'draft' ? 'draft' : 'specify');
      else openInBuild(linkedOwner);
    } else if (target?.kind === 'item') openInBuild(target.id);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const k of [COMMENT_PARAM, 'decision', 'task', 'issue', 'tab']) next.delete(k);
        return next;
      },
      { replace: true },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedCommentSeq, linkedOwner, linkedRef]);

  // When the phase moves — from this page or elsewhere, live (spec-578 t-11) — a reader
  // on the phase's own view follows it; a reader browsing another view stays put.
  const prevPhase = useRef(phase);
  useEffect(() => {
    if (prevPhase.current === phase) return;
    const was = prevPhase.current;
    prevPhase.current = phase;
    setLens((l) => (l === was ? phase : l));
    setFocusId(null);
  }, [phase]);

  // dec-2: one permission level — write access to the Memex is every right on a Spec.
  const { canWrite } = useMemexAccess(location.pathname);

  const gateFacts = phaseGateFacts({
    phase,
    narrativeLastConsolidatedAt: doc.narrativeLastConsolidatedAt ?? null,
    decisions: model.decisions,
    acs: model.acs,
    tasks: model.tasks,
  });
  const gate = phaseGate(gateFacts);
  const moveFacts: PhaseMoveFacts = {
    gate: gateFacts,
    staleCriterionCount: countStaleAcs(
      doc.narrativeLastConsolidatedAt ?? null,
      model.acs.map((a) => ({
        id: a.ac.id,
        status: a.ac.status,
        updatedAt: a.ac.updatedAt,
        statementChangedAt: a.ac.statementChangedAt,
      })),
    ),
  };
  const handoffContext = specHandoffContext(doc);
  const orgBlocks = useOrgScaffoldBlocks();
  useDocumentTitle({ kind: 'spec', handle: doc.handle, name: doc.title });

  // ac-4: the assistant column is closed when a Spec page opens; Ask opens it. A layout
  // effect, so it runs before a deep link's item asks the column for its Detail tab.
  // The one exception is the landing right after creating the Spec (spec-482): the
  // assistant opens on its recap, so it is shown.
  const leftColumn = useLeftColumn();
  const creationLanding = (location.state as { creationLanding?: boolean } | null)?.creationLanding === true;
  useLayoutEffect(() => {
    if (creationLanding) leftColumn.showTab('assistant');
    else leftColumn.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);

  // spec-578 t-10a (ac-28): the Spec assistant works on THIS Spec, unbound on leave.
  const chat = useChat();
  useEffect(() => {
    chat.setDocId(doc.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);
  useEffect(() => {
    chat.setDoc(doc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);
  // Section, decision and task ids never collide, so one map serves all three lookups.
  const commentMaps = useMemo(() => {
    const byId = Object.fromEntries(model.commentsByItemId);
    return { bySection: byId, byDecision: byId, byTask: byId };
  }, [model.commentsByItemId]);
  const openComments = [...model.commentsByItemId.values()].reduce((n, l) => n + l.filter((c) => !c.resolvedAt).length, 0);
  useEffect(() => {
    chat.setOpenCommentCount(openComments);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openComments]);
  // spec-578 ac-29: the assistant opens on the gate box's own PhaseGate.
  const gateKey = JSON.stringify(gate);
  useEffect(() => {
    chat.setNextStep(gate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gateKey]);
  // spec-578 ac-30: this page can bring a named item forward for the assistant.
  useEffect(() => {
    chat.setSpecMapNavigation(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // std-38 render_navigate: a section opens in Specify, any other item in Build. Only
  // navigations newer than the page are followed (#763 M1).
  const nav = chat.scaffoldNav;
  const consumedNavSeq = useRef(chat.scaffoldNav?.seq ?? null);
  useEffect(() => {
    if (!nav || nav.seq === consumedNavSeq.current) return;
    consumedNavSeq.current = nav.seq;
    if (nav.target.surface !== 'spec' || !nav.target.ref) return;
    const target = resolveSpecRef(model, nav.target.ref);
    if (target?.kind === 'section') {
      setLens(phase === 'draft' ? 'draft' : 'specify');
      requestAnimationFrame(() =>
        document.querySelector(`[data-section-id="${target.id}"]`)?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }),
      );
    } else if (target) {
      openInBuild(target.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav?.seq]);
  useEffect(
    () => () => {
      chat.setDocId(null);
      chat.setDoc(null);
      chat.setNextStep(null);
      chat.setSpecMapNavigation(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // spec-448: version history — the badge and History beside the title, a compare shown
  // in place of the view, and the catch-up dialog read once from the first load.
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  useEffect(() => {
    listVersions(doc.id)
      .then(setVersions)
      .catch(() => setVersions([]));
  }, [doc.id, doc.version]);
  const [diffPair, setDiffPair] = useState<{ from: SnapshotToken; to: SnapshotToken } | null>(null);
  const [catchUpFrom, setCatchUpFrom] = useState<number | null>(() =>
    doc.catchUp?.hasCatchUp && doc.catchUp.fromVersion != null ? doc.catchUp.fromVersion : null,
  );

  // The ⋯ menu's own items, beside the Spec actions SpecManageMenu lists.
  const [pausing, setPausing] = useState(false);
  const [movingBack, setMovingBack] = useState<{ from: SpecStatus; to: SpecStatus } | null>(null);
  const back = previousPhase(phase);
  const stats: SpecMenuItem = { label: 'Stats', onClick: () => view('stats'), separatorBefore: true };
  const pageItems: SpecMenuItem[] = [
    {
      label: doc.sensitive ? 'Clear sensitive flag' : 'Flag as sensitive',
      separatorBefore: true,
      onClick: () => {
        (doc.sensitive ? clearDocSensitive(doc.id) : setDocSensitive(doc.id))
          .then(reload)
          .catch((err) => console.error('[spec-page] could not change the sensitive flag', err));
      },
    },
    ...(!doc.pausedAt && !doc.archivedAt ? [{ label: 'Pause…', onClick: () => setPausing(true) }] : []),
    ...(back ? [{ label: `Move back to ${phaseDisplayName(back)}`, onClick: () => setMovingBack({ from: phase, to: back }) }] : []),
    stats,
  ];

  const handoffId = HANDOFF_BUTTON_BY_PHASE[phase];
  return (
    <div className="px-6 py-4" data-testid="spec-map-page">
      <SpecHeader
        model={model}
        canWrite={canWrite}
        reloadDoc={reloadDoc}
        versions={versions}
        title={
          <VersionSwitcher
            docId={doc.id}
            currentVersion={doc.version ?? 1}
            onRestored={reload}
            canRestore={canWrite}
            onCompare={(from, to) => setDiffPair({ from, to })}
          />
        }
        end={
          <span className="inline-flex items-center gap-2">
            {leftColumn.available && (
              <button
                type="button"
                data-testid="spec-ask"
                onClick={() => leftColumn.showTab('assistant')}
                className="verify-chip verify-chip-primary"
              >
                Ask
              </button>
            )}
            <PageActionsMenu
              key={doc.pausedAt ? 'paused' : 'unpaused'}
              model={model}
              canWrite={canWrite}
              comments={commentMaps}
              openCommentCount={openComments}
              onChanged={reload}
              pageItems={pageItems}
              readerItems={[stats]}
            />
          </span>
        }
      />
      <div data-testid="level-row" className="mt-4 flex flex-wrap items-center gap-3">
        <GateBox docId={doc.id} phase={phase} gate={gate} facts={moveFacts} canWrite={canWrite} onMoved={reload} />
        <Stepper phase={phase} lens={lens} onChoose={view} />
      </div>
      {canWrite && handoffId && (
        <div data-testid="phase-handoff-line" className="mt-2">
          <PromptButton
            buttonId={handoffId}
            context={handoffContext}
            orgBlocks={orgBlocks}
            stub
            linkText={`Copy ${phaseDisplayName(phase)} prompt`}
            sentence="for your coding agent"
            sentenceLabel={`Copy ${phaseDisplayName(phase)} prompt for your coding agent`}
          />
        </div>
      )}
      <section data-testid={`lens-${lens}`} aria-labelledby="lens-title" className="mt-4">
        <h2 id="lens-title" className="sr-only">
          {lens === 'stats' ? 'Stats' : phaseDisplayName(lens)}
        </h2>
        {diffPair ? (
          <DiffOverlay docId={doc.id} from={diffPair.from} to={diffPair.to} onClose={() => setDiffPair(null)} />
        ) : lens === 'build' ? (
          <BuildMap model={model} canWrite={canWrite} focusId={focusId} onChanged={reload} handoff={{ context: handoffContext, orgBlocks }} />
        ) : lens === 'draft' || lens === 'specify' ? (
          <SpecifyLens
            model={model}
            canWrite={canWrite}
            onCommentsChange={reload}
            onOpenOnMap={openInBuild}
            deepLinkCommentSeq={linkedOwner && sectionIds.has(linkedOwner) ? linkedCommentSeq : null}
          />
        ) : lens === 'verify' ? (
          <VerifyLens model={model} onOpenOnMap={openInBuild} />
        ) : lens === 'stats' ? (
          <div className="mt-3">
            <StatsView specRef={doc.handle} />
          </div>
        ) : (
          <>
            <DoneLens model={model} canWrite={canWrite} onChanged={reload} onOpenLens={view} />
            <div data-testid="done-stats" className="mt-6">
              <StatsView specRef={doc.handle} />
            </div>
          </>
        )}
      </section>
      {pausing && (
        <PauseReasonDialog
          mode="pause"
          docId={doc.id}
          title={doc.title}
          onDone={() => {
            notePauseAct(doc.id, 'paused');
            reloadDoc();
          }}
          onClose={() => setPausing(false)}
        />
      )}
      {movingBack && (
        <ConfirmPhaseMove
          docId={doc.id}
          from={movingBack.from}
          to={movingBack.to}
          facts={moveFacts}
          onClose={() => setMovingBack(null)}
          onMoved={() => {
            setMovingBack(null);
            reload();
          }}
        />
      )}
      {catchUpFrom !== null && (
        <CatchUpDialog
          docId={doc.id}
          fromVersion={catchUpFrom}
          currentVersion={doc.version ?? 1}
          versions={versions}
          onDismiss={() => setCatchUpFrom(null)}
        />
      )}
    </div>
  );
}

/** The ⋯ menu. Remounted when the pause state flips, so after an unpause made on this
 *  page its trigger takes focus from the banner's Unpause… (spec-589 t-9). */
function PageActionsMenu({
  model,
  canWrite,
  comments,
  openCommentCount,
  onChanged,
  pageItems,
  readerItems,
}: {
  model: SpecViewModel;
  canWrite: boolean;
  comments: Parameters<typeof SpecManageMenu>[0]['comments'];
  openCommentCount: number;
  onChanged: () => void;
  pageItems: SpecMenuItem[];
  readerItems: SpecMenuItem[];
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  usePauseFocusOnMount(model.doc.id, 'unpaused', trigger);
  return (
    <SpecManageMenu
      doc={model.doc}
      canWrite={canWrite}
      comments={comments}
      openCommentCount={openCommentCount}
      onChanged={onChanged}
      pageItems={pageItems}
      readerItems={readerItems}
      triggerRef={trigger}
    />
  );
}

/** The five phases. The Spec's phase is marked "you are here"; choosing one only views it. */
function Stepper({ phase, lens, onChoose }: { phase: SpecStatus; lens: Lens; onChoose: (l: Lens) => void }) {
  return (
    <nav aria-label="Phase levels" className="ml-auto">
      <ol className="flex items-center gap-[3px]">
        {SPEC_STATUSES.map((level) => {
          const here = level === phase;
          return (
            <li key={level}>
              <button
                type="button"
                data-level={level}
                aria-current={here ? 'step' : undefined}
                aria-pressed={lens === level}
                title={here ? 'The Spec is in this phase' : `View ${phaseDisplayName(level)} (does not move the Spec)`}
                onClick={() => onChoose(level)}
                className={`map-level font-game ${here ? 'map-level-now' : ''}`}
              >
                {phaseDisplayName(level)}
                {here && <span className="map-level-here">you are here</span>}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function SpecHeader({
  model,
  canWrite,
  reloadDoc,
  versions,
  title,
  end,
}: {
  model: SpecViewModel;
  canWrite: boolean;
  reloadDoc: () => void;
  versions: VersionSummary[];
  /** Beside the title: the version history (spec-448). */
  title: ReactNode;
  /** At the right of the byline: Ask and the ⋯ menu. */
  end: ReactNode;
}) {
  const { doc } = model;
  usePresenceHeartbeat(doc.handle);
  const { rows: presentRows } = usePresence(doc.handle);
  const [tags, setTags] = useState<Tag[]>(doc.tags ?? []);
  useEffect(() => setTags(doc.tags ?? []), [doc.tags]);
  const version = doc.version ?? 1;
  const lastCutName = versions.find((v) => v.versionNumber === version - 1)?.name;

  const owner = doc.creator?.name?.trim() || doc.creator?.email?.trim();
  const items: ReactNode[] = [
    ...(owner ? [<span key="owner">{owner}</span>] : []),
    <span key="created">{formatDate(doc.createdAt)}</span>,
    <BylineAssignees key="assign" docId={doc.id} />,
    <TagPicker key="tags" docId={doc.id} tags={tags} onTagsChange={setTags} canWrite={canWrite} />,
  ];
  // The code-grounded badge only speaks up when it has gone stale.
  if (doc.groundedInCode && doc.groundedStale) {
    items.push(
      <CodeGroundedBadge
        key="grounded"
        groundedInCode={doc.groundedInCode}
        groundedStale
        groundedBy={doc.groundedByName ?? null}
        groundedAt={doc.groundedAt ? new Date(doc.groundedAt).toLocaleDateString() : null}
      />,
    );
  }
  if (presentRows.length > 0) {
    items.push(<SpecPresenceIndicator key="presence" present={presentRows} variant="spec" />);
  }

  return (
    <header>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="font-game text-2xl text-heading">
          {docSeq(doc.handle) && <span className="text-muted font-normal mr-2">{docSeq(doc.handle)}.</span>}
          {doc.title}
          {version >= 2 && (
            <span
              data-testid="version-badge"
              className="ml-2 align-middle text-xs font-medium px-1.5 py-0.5 rounded-md border border-edge bg-overlay text-secondary"
            >
              V{version}
              {lastCutName ? ` · ${lastCutName}` : ''}
            </span>
          )}
        </h1>
        {version >= 2 && title}
      </div>
      <div className="mt-3 empty:hidden">
        <SpecTitleBanners doc={doc} onChange={reloadDoc} />
      </div>
      {/* spec-589 t-9: always mounted, so a pause or unpause is read out. */}
      <PauseAnnouncer docId={doc.id} />
      <div data-testid="spec-byline" className="flex flex-wrap items-center gap-3 mt-2 text-sm text-muted">
        {items.map((item, i) => (
          <span key={isValidElement(item) && item.key !== null ? item.key : i} className="flex items-center gap-3">
            {i > 0 && <span className="opacity-40">&middot;</span>}
            {item}
          </span>
        ))}
        <span data-byline-end className="ml-auto">
          {end}
        </span>
      </div>
    </header>
  );
}

/** The Spec item a ref names — s-N, dec-N (or D-N), ac-N, t-N or issue-N (i-N accepted,
 *  as the issue surface writes it) — or null when this Spec has none. A cited decision
 *  arrives as its citation wrote it, possibly qualified by its document (`spec-7:D-2`,
 *  `doc-7:dec-2`); the route already names that document, so the qualifier is dropped. */
function resolveSpecRef(model: SpecViewModel, ref: string): { kind: 'section' | 'item'; id: string } | null {
  const bare = ref.trim().toLowerCase().replace(/^[a-z]+-\d+:/, '').replace(/^d-(\d+)$/, 'dec-$1');
  const m = /^(s|dec|ac|t|issue|i)-(\d+)$/.exec(bare);
  if (!m) return null;
  const seq = Number(m[2]);
  const hit = (id: string | undefined, kind: 'section' | 'item' = 'item') => (id ? { kind, id } : null);
  switch (m[1]) {
    case 's':
      return hit(model.sections.find((x) => x.seq === seq)?.id, 'section');
    case 'dec':
      return hit(model.decisions.find((x) => x.seq === seq)?.id);
    case 'ac':
      return hit(model.acs.find((x) => x.ac.seq === seq)?.ac.id);
    case 't':
      return hit(model.tasks.find((x) => x.seq === seq)?.id);
    default:
      return hit(model.issues.find((x) => x.seq === seq)?.id);
  }
}
