// spec-578 t-4 — the new Spec page (behind the new-design switch): a level bar that
// says where the Spec is, the gate line that says what blocks the next level, the Spec
// bar with today's Spec-level actions, and one lens per phase (dec-6).
//
// The level bar changes the VIEW only (ac-23). "You are here" is the Spec's real phase;
// the pressed level is the lens being read. Nothing on this bar moves the Spec — phase
// moves stay where they are today (the board, the header, the agent).
//
// The build lens is the map (t-5); specify (and draft) reads the narrative (t-7); verify
// reads the QA reports and stats (t-8); done reads the Spec's record (t-9).
import { isValidElement, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useParams, useSearchParams } from 'react-router-dom';
import { SPEC_STATUSES } from '../api/types';
import type { DocStatus, SpecStatus, Tag } from '../api/types';
import { countStaleAcs } from '@memex/shared';
import { useSpecViewModel, type SpecViewModel } from './specViewModel';
import { BuildMap } from './BuildMap';
import { SpecifyLens } from './SpecifyLens';
import { VerifyLens } from './VerifyLens';
import { DoneLens } from './DoneLens';
import { PhaseDirective, phaseGate, phaseGateFacts } from '../components/PhaseDirective';
import { PhaseSelect } from './PhaseSelect';
import { PhaseHandoffLines, specHandoffContext } from '../components/PhaseHandoffLines';
import { useOrgScaffoldBlocks } from '../hooks/useOrgScaffoldBlocks';
import { BylineAssignees } from '../components/BylineAssignees';
import { TagPicker } from '../components/TagPicker';
import { BylineSensitive } from '../components/BylineSensitive';
import { CodeGroundedBadge } from '../components/CodeGroundedBadge';
import { SpecTitleBanners } from '../components/SpecTitleBanners';
import { BylinePause } from '../components/BylinePause';
import { PauseAnnouncer } from '../components/pauseHandoff';
import { SpecPresenceIndicator } from '../components/pulse/SpecPresenceIndicator';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { useDocRole } from '../hooks/useDocRole';
import { useSwitchPosture } from '../hooks/useSwitchPosture';
import { PostureDropdown, POSTURE_TRIGGER_CLASS } from '../components/PostureDropdown';
import { SpecManageMenu } from '../components/SpecManageMenu';
import { usePresence } from '../hooks/usePresence';
import { useChat } from '../components/ChatContext';
import { COMMENT_PARAM, parseCommentParam } from '../utils/commentDeepLink';
import { usePresenceHeartbeat } from '../hooks/usePresenceHeartbeat';
import { phaseDisplayName } from '../utils/phaseDisplay';
import { formatDate, docSeq } from '../utils/format';
import { StatsView } from '../components/insights/StatsView';

/** A phase's lens, or Stats — a view of the Spec's figures that is never a phase (t-14). */
type Lens = 'specify' | 'build' | 'verify' | 'done' | 'stats';

/** The prototype's titles for its reading lenses (t-14). */
const READING_TITLE: Partial<Record<Lens, string>> = {
  specify: 'Specify · reading the Spec',
  verify: 'Verify · reading the QA reports',
};

/** The lens a phase opens at: draft has no lens of its own and reads as specify. */
function lensFor(phase: DocStatus): Lens {
  return phase === 'build' || phase === 'verify' || phase === 'done' ? phase : 'specify';
}

export function SpecMapPage() {
  const { id = '' } = useParams<{ id: string }>();
  const view = useSpecViewModel(id);
  if (view.status === 'loading') {
    return <div className="px-6 py-4 text-sm text-muted">Loading…</div>;
  }
  if (view.status === 'error') {
    return (
      <div role="alert" className="px-6 py-4 text-sm text-status-danger-text">
        Could not load this spec. Reload the page to try again.
      </div>
    );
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
  const phase = doc.status;
  const [lens, setLens] = useState<Lens>(() => lensFor(phase));
  // The item the map opens on when another lens sends the reader there (the specify and
  // verify callouts today; the assistant's navigation with t-10).
  const [mapFocusId, setMapFocusId] = useState<string | null>(null);
  const openOnMap = (itemId?: string) => {
    setMapFocusId(itemId ?? null);
    setLens('build');
  };
  // issue-4 (spec-325 on the new page): a ?comment=c-N link opens the comment where it
  // lives — a section's in the specify lens, pinned by its SectionCard as on the tabbed
  // page; a decision's or task's on the map, whose detail reads its comments. Followed
  // once, on load; an unknown comment changes nothing.
  // The link is read once, at mount, and then dropped from the URL (replace), so a
  // remount (collapse/expand, a return) cannot follow it again (#764 review Q3).
  const [searchParams, setSearchParams] = useSearchParams();
  const [linkedCommentSeq] = useState(() => parseCommentParam(searchParams.get(COMMENT_PARAM)));
  const sectionIds = new Set(model.sections.map((x) => x.id));
  const linkedOwner =
    linkedCommentSeq == null
      ? null
      : ([...model.commentsByItemId.entries()].find(([, list]) => list.some((c) => c.seq === linkedCommentSeq))?.[0] ?? null);
  const followedLink = useRef<number | null>(null);
  useEffect(() => {
    if (linkedCommentSeq == null || !linkedOwner || followedLink.current === linkedCommentSeq) return;
    followedLink.current = linkedCommentSeq;
    if (sectionIds.has(linkedOwner)) setLens('specify');
    else openOnMap(linkedOwner);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(COMMENT_PARAM);
        return next;
      },
      { replace: true },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedCommentSeq, linkedOwner]);
  // When the Spec's phase moves — by this page (Reopen) or elsewhere, live (t-11) — a
  // reader who was on the phase's own lens follows it to the new one; a reader browsing
  // another level stays where they are (ac-9: an update never resets the lens).
  const prevPhase = useRef(phase);
  useEffect(() => {
    if (prevPhase.current === phase) return;
    const wasHere = lensFor(prevPhase.current);
    prevPhase.current = phase;
    setLens((l) => (l === wasHere ? lensFor(phase) : l));
    setMapFocusId(null);
  }, [phase]);

  // spec-182 dec-4 / spec-578 ac-41: item actions are editor calls, exactly as on the
  // tabbed page (DocDocument's canEdit).
  const location = useLocation();
  const { canWrite } = useMemexAccess(location.pathname);
  const { myRole, loading: roleLoading } = useDocRole(doc.id);
  const canEdit = canWrite && myRole === 'editor';
  // The posture switch (spec-118 / spec-182), as on the tabbed page: without it a
  // reviewer could never become the editor the item actions are offered to.
  const switchPosture = useSwitchPosture(doc.id);

  const gateFacts = phaseGateFacts({
    phase,
    narrativeLastConsolidatedAt: doc.narrativeLastConsolidatedAt ?? null,
    decisions: model.decisions,
    acs: model.acs,
    tasks: model.tasks,
  });
  const gate = phaseGate(gateFacts);
  // The state select warns with the tabbed page's rubric, so it reads the same counts.
  const staleCriterionCount = countStaleAcs(
    doc.narrativeLastConsolidatedAt ?? null,
    model.acs.map((a) => ({
      id: a.ac.id,
      status: a.ac.status,
      updatedAt: a.ac.updatedAt,
      statementChangedAt: a.ac.statementChangedAt,
    })),
  );
  const handoffContext = specHandoffContext(doc);
  const orgBlocks = useOrgScaffoldBlocks();

  // spec-578 t-10a (ac-28): the Spec assistant works on THIS Spec — bound exactly as
  // DocDocument binds it (setDocId / setDoc, unbound on leave). Without it the shell's
  // panel would sit on "Open a Spec to start chatting".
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
  // ac-29: the assistant opens on the gate line's own PhaseGate — one function, so a
  // change in what blocks the phase changes both identically.
  const gateKey = JSON.stringify(gate);
  useEffect(() => {
    chat.setNextStep(gate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gateKey]);
  // Unbinding on leave clears the thread (setDocId goes id → null → id), which is fine
  // today: switching designs happens on My profile, away from the Spec. An in-place
  // toggle would need to keep the binding instead (#761 review).
  // ac-30: this surface can bring a named item forward — the assistant is told so
  // (and only here: the tabbed page ignores render_navigate for Spec items).
  useEffect(() => {
    chat.setSpecMapNavigation(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // std-38 render_navigate (dec-7): the assistant navigates to an item — the map comes
  // forward with that node selected (a section opens the specify lens). Read once per
  // navigation (its seq); an unknown handle or another surface's target is ignored.
  const nav = chat.scaffoldNav;
  // The navigation already in context when the page mounts was made before it (on
  // this Spec before a remount, or on another one): follow only newer ones (#763 M1).
  const consumedNavSeq = useRef(chat.scaffoldNav?.seq ?? null);
  useEffect(() => {
    if (!nav || nav.seq === consumedNavSeq.current) return;
    consumedNavSeq.current = nav.seq;
    if (nav.target.surface !== 'spec' || !nav.target.ref) return;
    const target = resolveSpecRef(model, nav.target.ref);
    if (target?.kind === 'section') {
      setLens('specify');
      requestAnimationFrame(() =>
        document.querySelector(`[data-section-id="${target.id}"]`)?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }),
      );
    } else if (target) {
      openOnMap(target.id);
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

  return (
    <div className="px-6 py-4" data-testid="spec-map-page">
      <SpecBar
        model={model}
        reload={reload}
        reloadDoc={reloadDoc}
        end={
          <span className="inline-flex items-center gap-2">
            {canWrite && !roleLoading && (
              <>
              {/* dec-18 (ac-54): the one control that writes the phase — an editor's,
                  confirmed with the tabbed page's warnings. A done Spec is reopened
                  from its record instead. */}
              {canEdit && phase !== 'done' && (
                <PhaseSelect
                  docId={doc.id}
                  phase={phase as SpecStatus}
                  facts={{
                    totalDecisionCount: gateFacts.decisionCount,
                    openDecisionCount: gateFacts.openDecisionCount,
                    hasAcceptanceCriteria: gateFacts.activeAcCount > 0,
                    totalTaskCount: gateFacts.taskCount,
                    openTaskCount: gateFacts.openTaskCount,
                    unverifiedAcCount: gateFacts.unverifiedAcCount,
                    narrativeStale: gateFacts.narrativeStaleFromDecisions,
                    staleCriterionCount,
                  }}
                  onMoved={reload}
                />
              )}
              <PostureDropdown myRole={myRole} onSelect={(target) => switchPosture(target)} />
              </>
            )}
            {/* The tabbed page's Spec actions (rename, share, versions, move, archive…),
                right of the phase and posture switches. */}
            <SpecManageMenu
              doc={doc}
              canWrite={canWrite}
              comments={commentMaps}
              openCommentCount={openComments}
              onChanged={reload}
              label="Manage spec"
              buttonClassName={POSTURE_TRIGGER_CLASS}
            />
          </span>
        }
      />
      {/* t-14: the gate line on the left, the levels at the right, on one line. */}
      <div data-testid="level-row" className="mt-4 flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 [&>p]:mb-0">
          <PhaseDirective gate={gate} />
        </div>
        <LevelBar phase={phase} lens={lens} onChoose={(l) => { setMapFocusId(null); setLens(l); }} />
      </div>
      {/* Hidden when empty (draft, done, or a non-editor outside Specify): no stray gap. */}
      <div className="mt-2 space-y-1 text-sm empty:hidden">
        <PhaseHandoffLines phase={phase as SpecStatus} canEdit={canEdit} context={handoffContext} orgBlocks={orgBlocks} />
      </div>
      <section data-testid={`lens-${lens}`} aria-labelledby="lens-title" className="mt-4">
        {/* t-14: the reading lenses are titled as the prototype titles them. */}
        <h2 id="lens-title" className={READING_TITLE[lens] ? 'map-colhead font-game' : 'font-game text-lg text-heading'}>
          {READING_TITLE[lens] ?? (lens === 'stats' ? 'Stats' : phaseDisplayName(lens))}
        </h2>
        {lens === 'build' ? (
          <BuildMap model={model} canEdit={canEdit} canWrite={canWrite} focusId={mapFocusId} onChanged={reload} />
        ) : lens === 'specify' ? (
          <SpecifyLens
            model={model}
            canWrite={canWrite}
            canEdit={canEdit}
            onCommentsChange={reload}
            onOpenOnMap={openOnMap}
            deepLinkCommentSeq={linkedOwner && sectionIds.has(linkedOwner) ? linkedCommentSeq : null}
          />
        ) : lens === 'verify' ? (
          <VerifyLens model={model} onOpenOnMap={openOnMap} />
        ) : lens === 'stats' ? (
          <div className="mt-3">
            <StatsView specRef={model.doc.handle} />
          </div>
        ) : (
          <DoneLens
            model={model}
            canWrite={canWrite}
            onChanged={reload}
            onOpenLens={(l) => {
              setMapFocusId(null);
              setLens(l);
            }}
          />
        )}
      </section>
    </div>
  );
}

/** The levels a reader can view. Draft is not one (t-14): a draft Spec sits on Specify. */
const LEVELS = SPEC_STATUSES.filter((l) => l !== 'draft');

function LevelBar({ phase, lens, onChoose }: { phase: DocStatus; lens: Lens; onChoose: (l: Lens) => void }) {
  return (
    <nav aria-label="Phase levels" className="ml-auto">
      <ol className="flex items-center gap-[3px]">
        {LEVELS.map((level) => {
          // A draft Spec is marked on Specify as "draft", never "you are here" — it is
          // not in specify yet (ac-23, ac-52).
          const draftHere = phase === 'draft' && level === 'specify';
          const here = level === phase || draftHere;
          const viewed = lensFor(level) === lens;
          return (
            <li key={level}>
              <button
                type="button"
                data-level={level}
                aria-current={here ? 'step' : undefined}
                aria-pressed={viewed}
                title={here ? 'The Spec is in this phase' : `View the ${phaseDisplayName(level)} lens (does not move the Spec)`}
                onClick={() => onChoose(lensFor(level))}
                className={`map-level font-game ${here ? 'map-level-now' : ''}`}
              >
                {phaseDisplayName(level)}
                {here && <span className="map-level-here">{draftHere ? 'draft' : 'you are here'}</span>}
              </button>
            </li>
          );
        })}
        <li>
          <button
            type="button"
            data-level="stats"
            aria-pressed={lens === 'stats'}
            title="View the Spec's stats (a view, not a phase)"
            onClick={() => onChoose('stats')}
            className="map-level font-game"
          >
            Stats
          </button>
        </li>
      </ol>
    </nav>
  );
}

/** `end` sits at the right end of the byline line (t-14: the posture switch). */
function SpecBar({
  model,
  reload,
  reloadDoc,
  end,
}: {
  model: SpecViewModel;
  reload: () => void;
  reloadDoc: () => void;
  end?: ReactNode;
}) {
  const { doc } = model;
  const location = useLocation();
  const { canWrite } = useMemexAccess(location.pathname);
  usePresenceHeartbeat(doc.handle);
  const { rows: presentRows } = usePresence(doc.handle);
  const [tags, setTags] = useState<Tag[]>(doc.tags ?? []);
  useEffect(() => setTags(doc.tags ?? []), [doc.tags]);

  const items: ReactNode[] = [
    <span key="created">{formatDate(doc.createdAt)}</span>,
    <BylineAssignees key="assign" docId={doc.id} />,
    <TagPicker key="tags" docId={doc.id} tags={tags} onTagsChange={setTags} canWrite={canWrite} />,
  ];
  if (canWrite) {
    items.push(<BylineSensitive key="sensitive" docId={doc.id} sensitive={doc.sensitive ?? false} onChange={reload} />);
  }
  // spec-589 dec-2: Pause… on an unpaused, unarchived Spec, the same component the
  // tabbed page uses. A paused Spec's Unpause… sits on its banner instead. A pause
  // changes the doc row only, so only the doc part is re-read (std-39).
  if (canWrite && !doc.pausedAt && !doc.archivedAt) {
    items.push(<BylinePause key="pause" docId={doc.id} title={doc.title} onChange={reloadDoc} />);
  }
  if (doc.groundedInCode) {
    items.push(
      <CodeGroundedBadge
        key="grounded"
        groundedInCode={doc.groundedInCode}
        groundedStale={doc.groundedStale ?? false}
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
      <h1 className="font-game text-2xl text-heading">
        {docSeq(doc.handle) && <span className="text-muted font-normal mr-2">{docSeq(doc.handle)}.</span>}
        {doc.title}
      </h1>
      {/* empty:hidden — no stray spacing when the Spec carries no warning. */}
      <div className="mt-3 empty:hidden">
        <SpecTitleBanners doc={doc} onChange={reloadDoc} />
      </div>
      {/* spec-589 t-9: outside the empty:hidden wrapper, and always mounted, so the
          act is read out when the banner and the byline control swap. */}
      <PauseAnnouncer docId={doc.id} />
      <div data-testid="spec-byline" className="flex flex-wrap items-center gap-3 mt-2 text-sm text-muted">
        {items.map((item, i) => (
          // Keyed by the item's own key, so a control appearing or leaving mid-row
          // (Pause… after an unpause) does not remount its neighbours.
          <span key={isValidElement(item) && item.key !== null ? item.key : i} className="flex items-center gap-3">
            {i > 0 && <span className="opacity-40">&middot;</span>}
            {item}
          </span>
        ))}
        {end && (
          <span data-byline-end className="ml-auto">
            {end}
          </span>
        )}
      </div>
    </header>
  );
}

/** The Spec item a render_navigate `ref` names — s-N, dec-N, ac-N, t-N or issue-N (i-N
 *  accepted, as the issue surface writes it) — or null when this Spec has none. */
function resolveSpecRef(model: SpecViewModel, ref: string): { kind: 'section' | 'item'; id: string } | null {
  const m = /^(s|dec|ac|t|issue|i)-(\d+)$/.exec(ref.trim().toLowerCase());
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

