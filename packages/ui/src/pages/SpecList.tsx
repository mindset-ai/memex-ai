import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Link, useSearchParams, useLocation, useNavigate } from 'react-router-dom';
import { fetchDocs } from '../api/client';
import { type DocSummary } from '../api/types';
import { statusTextClass } from '../utils/statusStyles';
import { useBoardChangeStream } from '../hooks/useListChangeStream';
import { useReloadBackoff } from '../hooks/useReloadBackoff';
import { Spinner } from '../components/Spinner';
import { Button } from '../components/ui';
import { Alert } from '../components/ui/Alert';
import { NewSpecModal } from '../components/NewSpecModal';
import { SpecMenu, type SpecMenuItem } from '../components/SpecMenu';
import { TagFilter } from '../components/TagFilter';
import { ShareModal } from '../components/ShareModal';
import { RenameSpecDialog } from '../components/RenameSpecDialog';
import { ArchiveSpecDialog } from '../components/ArchiveSpecDialog';
import { MoveSpecDialog } from '../components/MoveSpecDialog';
import { PauseReasonDialog, type PauseReasonDialogMode } from '../components/PauseReasonDialog';
import { parseTenantFromPathname, tenantPath } from '../utils/tenantUrl';
import { useAuth } from '../components/AuthContext';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { useFirstRun } from '../components/features/useFirstRun';
import { CreateOrgBanner } from '../components/CreateOrgBanner';
import { PageHeader } from '../components/PageHeader';
import { SearchTrigger } from '../components/SearchTrigger';
import { phaseDisplayName } from '../utils/phaseDisplay';
import { KanbanColumn } from '../components/spec-board/KanbanColumn';
// spec-566 t-7 (ac-29) — the path forward when the done-gate refuses a drop.
import { DoneGateOverrideDialog } from '../components/spec-board/DoneGateOverrideDialog';
import { type SpecKanbanStatus, type ActiveStatus } from '../components/spec-board/types';
import { useSpecBoard } from '../hooks/useSpecBoard';
import { columnOf, orderColumn } from '../components/spec-board/boardOrder';
// spec-647: the list (the default view), its rules, and the remembered List / Board choice.
import { SpecListView } from '../components/spec-board/SpecListView';
import { isMine, isPhaseTab, type PhaseTab, type SpecsSort } from '../components/spec-board/specListModel';
import {
  readSpecsSort,
  readSpecsView,
  writeSpecsSort,
  writeSpecsView,
  type SpecsView,
} from '../components/spec-board/viewPreference';

// spec-181: column labels come from the shared phase display-name layer (now a
// plain capitaliser); the `specify` column reads "Specify" straight from the
// enum value, and the ids stay the enum values.
// spec-589 t-8: how long the "refresh to see the latest board" notice stays up,
// matching useSpecBoard's placement notice.
const PAUSE_NOTICE_MS = 5000;

// spec-665 t-6 (ac-6): a board load that has not settled in this long is abandoned —
// the request is aborted and the page says it is having trouble, with a Retry,
// instead of spinning for as long as the server takes to give up.
const BOARD_LOAD_TIMEOUT_MS = 10_000;

// spec-664 dec-1: no Draft column — draft is a flag beside the phase, shown as a pill on
// the card, so a draft Spec sits in the column of the phase it is in.
const ACTIVE_COLUMNS: { id: ActiveStatus; label: string }[] = [
  { id: 'specify', label: phaseDisplayName('specify') },
  { id: 'build', label: phaseDisplayName('build') },
  { id: 'verify', label: phaseDisplayName('verify') },
];

/**
 * The Specs page. spec-647: a list sorted by activity is the default, with phase
 * tabs and one filter row; the kanban board (per dec-25, with drag-and-drop and the
 * team's shared order, spec-455) is a toggle, remembered per person in the browser.
 */
export function SpecList() {
  const { session, user } = useAuth();
  // spec-118 ac-19: the assignee filter lives in the URL (?assignee=all|me|<userId>)
  // so a filtered board is shareable, matching the board's existing URL conventions.
  const [searchParams, setSearchParams] = useSearchParams();
  const assigneeFilter = searchParams.get('assignee') ?? 'all';
  // spec-447: remember the assignee filter per-tenant so it survives the
  // round-trip into a spec and back. The filter lives in the URL (spec-118
  // ac-19), but the "← All specs" header link (AppShell) navigates to a BARE
  // /specs — resolveNavTo drops the query string — so returning that way lost
  // the filter. We mirror the active value into a per-tenant sessionStorage key
  // and restore it on mount when the URL carries no ?assignee. Router-aware
  // tenant (useLocation, not window.location) so the key resolves in tests too.
  const location = useLocation();
  const filterTenant = parseTenantFromPathname(location.pathname);
  const assigneeStorageKey = filterTenant
    ? `specboard:assignee:${filterTenant.namespace}/${filterTenant.memex}`
    : null;
  const setAssigneeFilter = useCallback(
    (value: string) => {
      // Persist the selection (including a deliberate "all", which clears the
      // remembered value so a clear is honoured, never re-applied — ac-3).
      if (assigneeStorageKey) {
        try {
          if (value === 'all') sessionStorage.removeItem(assigneeStorageKey);
          else sessionStorage.setItem(assigneeStorageKey, value);
        } catch {
          // sessionStorage unavailable (private mode / disabled) — persistence
          // is best-effort; the URL still reflects the filter this session.
        }
      }
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value === 'all') next.delete('assignee');
          else next.set('assignee', value);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams, assigneeStorageKey],
  );
  // spec-447: restore the remembered assignee filter when the board is opened
  // with no ?assignee in the URL (the "← All specs" round-trip, the logo link,
  // a fresh visit). The URL is the source of truth: if it already carries
  // ?assignee (a shared link or the browser-back path) we honour it as-is and
  // do NOT touch storage — only a filter the user actively selects
  // (setAssigneeFilter) becomes the remembered default. Mirroring a URL-supplied
  // value here would let someone else's shared ?assignee=<uuid> link silently
  // become your sticky default for the rest of the session (and, if that user
  // has no assignments, strand you on a blank-dropdown empty board). Otherwise
  // we write the remembered value back into the URL so the restored filter stays
  // shareable (spec-118 ac-19). Keyed per-tenant, so a filter set on one Memex's
  // board never leaks onto another (ac-4).
  useEffect(() => {
    if (!assigneeStorageKey) return;
    // URL wins: an explicit ?assignee (shared link / browser-back) is honoured
    // for this view without being promoted to the remembered default.
    if (searchParams.get('assignee')) return;
    let remembered: string | null = null;
    try {
      remembered = sessionStorage.getItem(assigneeStorageKey);
    } catch {
      return;
    }
    if (remembered && remembered !== 'all') {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('assignee', remembered as string);
          return next;
        },
        { replace: true },
      );
    }
    // Runs on mount and when the tenant key changes; intentionally not on every
    // searchParams change so a user's clear is not immediately re-applied.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assigneeStorageKey]);
  // spec-136 t-7 (ac-3): the board tag filter lives in the URL (?tags=scope::value
  // &tags=bug) so a filtered board is shareable, matching the assignee filter's
  // URL convention. Multi-valued: each selected tag is its own repeated param,
  // exactly the shape fetchDocs({ tags }) sends to the server.
  const tagFilter = useMemo(() => searchParams.getAll('tags'), [searchParams]);
  const setTagFilter = useCallback(
    (next: string[]) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          params.delete('tags');
          for (const t of next) params.append('tags', t);
          return params;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  // spec-111 t-8: gate every create/edit affordance on write access to the
  // current Memex. A non-member on a public Memex reads the full board but sees
  // no "+ New Spec", no add-card, no per-card menu, and no drag-to-restatus.
  const { canWrite } = useMemexAccess();
  // spec-631 dec-4: until the agent's first result, the new experience leads to the coding
  // agent, so the board offers no way to write a Spec here. A person who is not in that first
  // run keeps every action, with no wait on this read.
  const firstRun = useFirstRun();
  const canCreate = canWrite && !firstRun.pending && !firstRun.active;
  // spec-409: the board can be narrowed to only code-grounded Specs. URL-reflected
  // (?grounded=1) so a filtered board is shareable, matching the assignee/tag
  // filter conventions.
  const groundedOnly = searchParams.get('grounded') === '1';
  const setGroundedOnly = useCallback(
    (on: boolean) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (on) next.set('grounded', '1');
          else next.delete('grounded');
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  // spec-647 (ac-11): "Has QA report", URL-reflected as ?qa=1 so the retired QA Reports
  // page can redirect here with the filter on.
  const qaOnly = searchParams.get('qa') === '1';
  const setQaOnly = useCallback(
    (on: boolean) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (on) next.set('qa', '1');
          else next.delete('qa');
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  // spec-647: the phase tab (list view), URL-reflected as ?phase=; Active by default.
  const phaseParam = searchParams.get('phase');
  const phaseTab: PhaseTab = isPhaseTab(phaseParam) ? phaseParam : 'active';
  const setPhaseTab = useCallback(
    (tab: PhaseTab) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (tab === 'active') next.delete('phase');
          else next.set('phase', tab);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  // spec-647 dec-3: List or Board, per person, in this browser; List by default.
  const [view, setViewState] = useState<SpecsView>(() => readSpecsView());
  const setView = useCallback((next: SpecsView) => {
    setViewState(next);
    writeSpecsView(next);
  }, []);
  // spec-664 (ac-12): the list's order — Priority (the board's one order) by default, or
  // Most recent — per person, in this browser, like List / Board.
  const [sort, setSortState] = useState<SpecsSort>(() => readSpecsSort());
  const setSort = useCallback((next: SpecsSort) => {
    setSortState(next);
    writeSpecsSort(next);
  }, []);
  const navigate = useNavigate();
  // spec-447: with the assignee filter now persisting across the round-trip, a
  // filtered board must never look unfiltered — the active state has to be
  // visible in the UI, not just in the URL, and clearable in one action. This
  // covers all three URL-reflected board filters (assignee / tags / grounded) so
  // "Clear filters" always returns the board to its full, unfiltered view.
  const hasActiveFilters =
    assigneeFilter !== 'all' || tagFilter.length > 0 || groundedOnly || qaOnly;
  const clearAllFilters = useCallback(() => {
    // Clearing the assignee also drops its remembered value, so a deliberate
    // clear is honoured and never re-applied on the next mount (ac-3 semantics).
    if (assigneeStorageKey) {
      try {
        sessionStorage.removeItem(assigneeStorageKey);
      } catch {
        // best-effort — see setAssigneeFilter.
      }
    }
    // ONE setSearchParams that drops all three params. Three separate setters
    // would NOT compose: react-router's functional updater reads the same params
    // snapshot within a batch and the last navigate wins, so only one filter
    // would actually clear. Delete them together in a single navigate.
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('assignee');
        next.delete('tags');
        next.delete('grounded');
        next.delete('qa');
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams, assigneeStorageKey]);
  // doc-19 dec-8: surface the Create-an-Org banner only when the user is
  // looking at their personal Memex's Specs page. The CreateOrgBanner
  // component handles the dismissal + has-org-membership suppression itself.
  const currentMembership = session?.memberships.find(
    (m) => m.memexId === session?.currentMemexId,
  );
  const showPersonalBanner = currentMembership?.kind === 'personal';
  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  // spec-482 (dec-4, ac-24): only the ?new=1 ONBOARDING entry lands the user
  // directly on the created Spec. The board's own "+ New Spec" button keeps
  // spec-230's manual "Open Spec" completion footer — this flag scopes the
  // land-on-create behaviour to onboarding and leaves spec-230's flow untouched.
  const [landOnCreate, setLandOnCreate] = useState(false);
  const [shareDocId, setShareDocId] = useState<string | null>(null);
  const [renameDoc, setRenameDoc] = useState<DocSummary | null>(null);
  // spec-521 t-4 (ac-4): the Spec awaiting an archive confirm, so the dialog can ask
  // for a reason instead of a bare yes/no.
  const [archiveDoc, setArchiveDoc] = useState<DocSummary | null>(null);
  const [moveDoc_, setMoveDoc] = useState<DocSummary | null>(null);
  // spec-589 t-8 (dec-2): the Spec awaiting a pause or unpause reason, and which act.
  const [pauseTarget, setPauseTarget] = useState<{ doc: DocSummary; mode: PauseReasonDialogMode } | null>(null);
  // spec-589 t-8: a pause or unpause that landed but whose board refetch failed. The
  // act is done, so the board stays up and says so in the board's notice spot rather
  // than silently showing a stale card. Cleared after the same 5s the board's own
  // notice uses.
  const [pauseNotice, setPauseNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!pauseNotice) return;
    const t = setTimeout(() => setPauseNotice(null), PAUSE_NOTICE_MS);
    return () => clearTimeout(t);
  }, [pauseNotice]);

  // spec-303: the Home Canvas "Create your first spec" CTA deep-links here with
  // ?new=1 to open the SAME NewSpecModal the board's "+ New Spec" button uses —
  // no second create path. The param is cleared so a refresh doesn't re-open it.
  // spec-596 t-5: only a writer may create. The param is consumed only when the
  // modal opens — canWrite is false while the session is still loading, so
  // clearing it eagerly would cost a writer the onboarding modal.
  useEffect(() => {
    if (searchParams.get('new') !== '1') return;
    if (!canCreate && !firstRun.active) return;
    if (canCreate) {
      setModalOpen(true);
      setLandOnCreate(true); // spec-482: onboarding entry lands on the Spec
    }
    const next = new URLSearchParams(searchParams);
    next.delete('new');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, canCreate, firstRun.active]);

  // The one board fetch. A success also clears an earlier load error, so a board
  // a failed live refetch took down comes back on the next good one.
  const fetchBoard = useCallback(
    (signal?: AbortSignal, noRetry = false) =>
      fetchDocs('spec', {
        // spec-647: lastActivity sorts the list; openDecisions and acHealth feed the one
        // status; qaReport feeds the "Has QA report" filter.
        include: ['acHealth', 'assignees', 'lastActivity', 'openDecisions', 'qaReport'],
        ...(tagFilter.length > 0 ? { tags: tagFilter } : {}),
        ...(signal ? { signal } : {}),
        ...(noRetry ? { noRetry } : {}),
      })
        // spec-455: no sort here. Each column orders itself at render
        // (orderColumn): board order, or completion date for Done.
        .then((data) => {
          setDocs(data);
          setError(null);
        }),
    [tagFilter],
  );

  // spec-665 t-6: the load in flight (so a newer one can abort it), and whether a
  // board is on screen (so only a load with nothing to show yet is timed out).
  const inFlightLoad = useRef<AbortController | null>(null);
  const boardShown = useRef(false);
  useEffect(() => () => inFlightLoad.current?.abort(), []);

  // spec-676 dec-3 (ac-6, ac-19): while loads keep failing, a reload the live stream
  // asks for waits 5 s, then 10, 20, 40, then 60 s. See useReloadBackoff.
  const loadDocsRef = useRef<() => void>(() => {});
  const backoff = useReloadBackoff(() => loadDocsRef.current());

  const loadDocs = useCallback(() => {
    // b-66 t-3: ask the server for the per-Spec AC-health roll-up. The
    // `useBoardChangeStream` subscription below refetches `loadDocs` from the live
    // stream. Test emissions DO reach it (spec-156 ac-16 routes ingestion through
    // mutate()), but each one rebuilds the whole board, so spec-610 dec-1 bounds them:
    // a batch of only test events refetches at most once per 30 s window (+ jitter);
    // any other change, and a reconnect, refetches at once.
    // spec-136 t-4/t-7: always request `include: ['tags']` so cards can render
    // chips (develop attaches tags only under `include=tags` — differs from the
    // pre-develop unconditional attach). The tag facet is additive to the
    // docType filter; the server ANDs across scopes / ORs within a scope. Omit
    // the `tags` opt when no filter is selected so an empty facet never 400s.
    //
    // spec-665 t-6 (ac-6): each load owns an AbortController. A newer load aborts the
    // one it supersedes (a stale response can no longer land over a fresh one), and
    // while no board is on screen yet a load that outlives BOARD_LOAD_TIMEOUT_MS is
    // aborted and reported as trouble, so the page offers a Retry instead of spinning.
    // A slow LIVE refetch under a board already showing is left alone: the board the
    // person is reading stays up.
    //
    // spec-676 dec-3: every load reports to the backoff. Starting one (Retry, a filter
    // change, or the backoff's own reload) cancels a reload that was waiting. A load
    // made while the board is already failing skips fetchWithRetry's two quick 503
    // retries: they turn one backed-off reload into three reads in three seconds. The
    // first load of a failing run keeps them, so a deploy blip is still absorbed.
    inFlightLoad.current?.abort();
    backoff.started();
    const controller = new AbortController();
    inFlightLoad.current = controller;
    let timedOut = false;
    const timer = boardShown.current
      ? null
      : setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, BOARD_LOAD_TIMEOUT_MS);
    fetchBoard(controller.signal, backoff.failing())
      .then(() => {
        boardShown.current = true;
        if (inFlightLoad.current === controller) backoff.settled(true);
      })
      .catch((err: Error) => {
        // Superseded by a newer load: that one reports, not this one.
        if (inFlightLoad.current !== controller) return;
        setError(
          timedOut
            ? 'The server did not respond in time.'
            : err.message || 'The request failed.',
        );
        boardShown.current = false;
        // A failed live refetch of a board on screen counts too: it takes the same
        // path, and it is the crash loop's own shape.
        backoff.settled(false);
      })
      .finally(() => {
        if (timer) clearTimeout(timer);
        if (inFlightLoad.current !== controller) return;
        inFlightLoad.current = null;
        setLoading(false);
      });
  }, [fetchBoard, backoff]);
  loadDocsRef.current = loadDocs;

  // spec-665 t-6 (ac-6): Retry re-runs the same load from the loading state. It never
  // waits for the backoff (spec-676 ac-19): a person asked.
  const retryLoad = useCallback(() => {
    setError(null);
    setLoading(true);
    loadDocs();
  }, [loadDocs]);

  // spec-455: the refetch after a failed placement reports whether it landed and
  // never sets the page error — a transient failure must not replace the board
  // with an error screen; the hook restores the card's key instead.
  const reloadAfterPlacement = useCallback(
    () =>
      fetchBoard().then(
        () => true,
        () => false,
      ),
    [fetchBoard],
  );

  // Default-collapsed Done column (dec-5). Drop targets stay live in the rail.
  // Resets on every mount — leaving Done open across navigations made the board
  // feel cluttered, so we trade persistence for a clean default each visit.
  const [doneExpanded, setDoneExpanded] = useState(false);
  // spec-365 sol-6: the board's drag-and-drop state machine lives in
  // useSpecBoard — drag/hover state plus the start/end/over/drop handlers,
  // including the optimistic updateDocStatus with rollback, the
  // board.phase_drag telemetry, the read-only guard, and the Done auto-expand.
  const {
    draggingId,
    dragOverColumn,
    hoverSlot,
    handleDragStart,
    handleDragEnd,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    // spec-455: the card menu's non-drag reorder, its live announcement, and
    // the notice a failed placement raises.
    moveCard,
    announcement,
    notice,
    // spec-566 ac-29: a drop the done-gate refused. Non-null means the card has
    // been rolled back AND the user is owed the override — rolling back alone
    // is the spec-391 behaviour dec-10 chose this seam on condition of avoiding.
    gateBlocked,
    clearGateBlocked,
    completeAfterOverride,
  } = useSpecBoard({ docs, setDocs, canWrite, setDoneExpanded, reload: reloadAfterPlacement });

  useEffect(() => { loadDocs(); }, [loadDocs]);

  useBoardChangeStream(backoff.request);

  const matchesAssigneeFilter = useCallback(
    (d: DocSummary): boolean => {
      if (assigneeFilter === 'all') return true;
      const assignees = d.assignees ?? [];
      // spec-647: "Mine" — assigned to me, or created by me.
      if (assigneeFilter === 'me') return isMine(d, user?.email);
      return assignees.some((a) => a.userId === assigneeFilter);
    },
    [assigneeFilter, user?.email],
  );

  // spec-521 t-4 (ac-4): archiving now goes through a real confirm that ASKS WHY and
  // states the actual consequence — Claude stops reading the Spec entirely, not just
  // "it'll be hidden from the board". The old bare window.confirm carried neither.
  // The optimistic removal moved into onArchived, which only fires once the request
  // succeeded, so a failure no longer needs a rollback (the dialog reports it inline
  // instead of a window.alert).
  const handleArchived = useCallback((docId: string) => {
    setDocs((prev) => prev.filter((d) => d.id !== docId));
  }, []);

  const buildMenuItems = useCallback(
    (doc: DocSummary): SpecMenuItem[] => {
      const items: SpecMenuItem[] = [
        { label: 'Rename', onClick: () => setRenameDoc(doc) },
        { label: 'Share', onClick: () => setShareDocId(doc.id) },
        // spec-589 t-8 (dec-2): Pause… or Unpause…, whichever fits the Spec's state.
        // Both ask for a reason (dec-4). Writers only [spec-596]: the menu itself
        // renders only for writers, and the item is withheld here too so the rule
        // does not rest on where the menu happens to be mounted.
        ...(canWrite
          ? [
              doc.pausedAt
                ? { label: 'Unpause…', onClick: () => setPauseTarget({ doc, mode: 'unpause' }) }
                : { label: 'Pause…', onClick: () => setPauseTarget({ doc, mode: 'pause' }) },
            ]
          : []),
        { label: 'Move to another memex', onClick: () => setMoveDoc(doc), separatorBefore: true },
        { label: 'Archive', onClick: () => setArchiveDoc(doc), danger: true, separatorBefore: true },
      ];
      return items;
    },
    [canWrite],
  );

  // spec-482 (dec-4, ac-24): the create modal — shared by the ?new=1 onboarding
  // deep-link and the board's "+ New Spec" button. Only the onboarding entry sets
  // landOnCreate, so it auto-lands the user on the created Spec (matching the hero
  // path); the "+ New Spec" button keeps spec-230's manual "Open Spec" footer.
  const newSpecModal = (
    <NewSpecModal
      open={modalOpen}
      onClose={() => {
        setModalOpen(false);
        setLandOnCreate(false);
      }}
      openOnCreate={landOnCreate}
    />
  );

  // spec-482 follow-up: the ?new=1 onboarding entry auto-opens the create modal to LAND
  // the user directly on the new Spec. Render it over a PLAIN page — never the board
  // (spinner + Kanban) behind it — so the create→land hop doesn't flash the specs board
  // on the way to the Spec. The board's own "+ New Spec" button never sets landOnCreate,
  // so it's unaffected (its modal still opens over the already-rendered board). On create,
  // the modal navigates straight to /specs/<handle>; on cancel, landOnCreate clears and the
  // board renders below as usual.
  if (landOnCreate && modalOpen) {
    return <div className="min-h-screen bg-page">{newSpecModal}</div>;
  }

  if (loading) {
    return (
      <div role="status" aria-live="polite" className="flex justify-center items-center min-h-[50vh]">
        <Spinner />
      </div>
    );
  }

  // spec-665 t-6 (ac-6): a failed or timed-out load says so plainly and offers a
  // Retry that re-runs the load. The Alert is role="alert" (announced on arrival).
  if (error) {
    return (
      <div className="px-6 py-8" data-testid="board-load-trouble">
        <Alert variant="danger" size="md" className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-medium">We're having trouble loading your Specs.</p>
            <p className="mt-0.5">Check your connection, then retry.</p>
            <p className="mt-0.5 text-xs opacity-80">Details: {error}</p>
          </div>
          <Button variant="secondary" onClick={retryLoad}>
            Retry
          </Button>
        </Alert>
      </div>
    );
  }

  // spec-647: one filtered set feeds both views, so List and Board never disagree on
  // what the filters let through.
  const visibleDocs = docs.filter(
    (d) =>
      // doc-12 t-13: archived Specs are always hidden (the server already filters them
      // out by default; defending here keeps the contract local).
      !d.archivedAt &&
      // spec-409 (ac-15): "Code-grounded only".
      (!groundedOnly || d.groundedInCode) &&
      // spec-647 (ac-11): "Has QA report".
      (!qaOnly || d.hasQaReport === true) &&
      // spec-118 ac-19 / spec-647: Mine / Everyone.
      matchesAssigneeFilter(d),
  );
  const docsByColumn: Record<SpecKanbanStatus, DocSummary[]> = {
    specify: [],
    build: [],
    verify: [],
    done: [],
  };
  for (const d of visibleDocs) {
    // Specs should never carry `approved` (execution-plan terminal state, t-20 W-B);
    // the legacy `review`/`implementation` are migrated to `specify`/`build` by the doc-10
    // backfill. Defensive remap covers any racing rows that slipped past the migration.
    // spec-455: columnOf is the one mapping, shared with the drop handler so a
    // legacy-status card dropped in its own column is not read as a phase move.
    const remapped = columnOf(d.status);
    if (!remapped) continue;
    docsByColumn[remapped].push(d);
  }
  // spec-455: one board order for every phase column (key, then id), and Done by
  // completion date, most recent first (dec-2). Ordering after filtering is what
  // makes a filtered board the same order with cards removed (ac-3).
  for (const status of Object.keys(docsByColumn) as SpecKanbanStatus[]) {
    docsByColumn[status] = orderColumn(status, docsByColumn[status]);
  }
  // The board's one notice spot: a failed placement (useSpecBoard) or a pause whose
  // refetch failed (spec-589 t-8).
  const boardNotice = notice ?? pauseNotice;
  const slotIn = (column: SpecKanbanStatus) => (hoverSlot?.column === column ? hoverSlot.index : null);

  // spec-631: before the first result an empty board has nothing to show, so it says what
  // will arrive here and leads back to the next step.
  if (firstRun.active && docs.every((d) => d.archivedAt)) {
    return (
      <div className="h-full flex flex-col px-6 py-6">
        <PageHeader title="Specs" info="specs" />
        <div
          data-testid="specs-first-run-empty"
          className="mt-2 max-w-xl rounded-lg border border-edge-subtle bg-surface/40 p-6"
        >
          <p className="text-sm font-medium text-primary">Your coding agent will write your first Spec here.</p>
          <p className="mt-1 text-sm text-secondary">
            Connect your agent and give it a goal from Getting Started. What it creates appears here by itself.
          </p>
          <Link
            to={tenantPath('/home')}
            className="mt-3 inline-block text-sm font-medium text-accent hover:underline"
          >
            Go to Getting Started
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col px-6 py-6">
      {gateBlocked && (
        <DoneGateOverrideDialog
          docId={gateBlocked.docId}
          message={gateBlocked.message}
          onOverridden={completeAfterOverride}
          onCancel={clearGateBlocked}
        />
      )}
      {/* spec-455: menu moves are announced politely; the region is always
          mounted so a screen reader hears the change, not just a new node. */}
      <div role="status" aria-live="polite" className="sr-only" data-testid="board-announcer">
        {announcement}
      </div>
      {boardNotice && (
        <div
          role="alert"
          data-testid="board-notice"
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 rounded-lg border border-edge bg-panel px-4 py-2 text-sm text-primary shadow-2xl"
        >
          {boardNotice}
        </div>
      )}
      {showPersonalBanner && <CreateOrgBanner />}
      <PageHeader
        title="Specs"
        info="specs"
        actions={
          <>
            {/* spec-647 dec-3: List or Board, remembered per person in this browser. */}
            <div
              role="group"
              aria-label="View"
              className="inline-flex rounded-md border border-edge-subtle p-0.5"
              data-testid="specs-view-toggle"
            >
              {(['list', 'board'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  data-testid={`specs-view-${v}`}
                  onClick={() => setView(v)}
                  className={`rounded-sm px-2 py-0.5 text-xs transition-colors ${
                    view === v ? 'bg-overlay text-primary font-medium' : 'text-secondary hover:text-primary'
                  }`}
                >
                  {v === 'list' ? 'List' : 'Board'}
                </button>
              ))}
            </div>
            {canCreate && (
              <Button onClick={() => setModalOpen(true)}>
                + New Spec
              </Button>
            )}
          </>
        }
      />

      {/* spec-647 (ac-5): one filter row — search, Mine / Everyone and Tag — with the
          rarer narrowings and destinations behind a ⋯ menu. Every filter is
          URL-reflected. spec-447: "Clear filters" appears only
          when something is narrowing the Specs, and resets all of it in one action. */}
      <div className="flex-none mb-3 flex flex-wrap items-start gap-2" data-testid="specs-filter-row">
        {/* spec-192 t-4 (dec-1): the Specs page is the ONLY list page that carries the
            search trigger (the same palette ⌘K opens). Shown to everyone — search is a
            read action, so it is NOT gated on canWrite. */}
        <SearchTrigger variant="spec-board" />
        <div role="group" aria-label="Whose specs" className="inline-flex rounded-md border border-edge-subtle p-0.5">
          {(
            [
              { id: 'all', label: 'Everyone' },
              { id: 'me', label: 'Mine' },
            ] as const
          ).map((o) => {
            const on = o.id === 'me' ? assigneeFilter === 'me' : assigneeFilter !== 'me';
            return (
              <button
                key={o.id}
                type="button"
                aria-pressed={on}
                data-testid={`specs-filter-${o.id === 'me' ? 'mine' : 'everyone'}`}
                onClick={() => setAssigneeFilter(o.id)}
                className={`rounded-sm px-2 py-0.5 text-xs transition-colors ${
                  on ? 'bg-overlay text-primary font-medium' : 'text-secondary hover:text-primary'
                }`}
              >
                {o.label}
              </button>
            );
          })}
        </div>
        <TagFilter selected={tagFilter} onChange={setTagFilter} />
        {/* spec-664 (ac-12): the list's order, a visible switch like Everyone | Mine.
            The board always shows the team's order, so the switch is list-only. */}
        {view === 'list' && (
          <div role="group" aria-label="Order" className="inline-flex rounded-md border border-edge-subtle p-0.5" data-testid="specs-sort-toggle">
            {(
              [
                { id: 'priority', label: 'Priority' },
                { id: 'recent', label: 'Most recent' },
              ] as const
            ).map((o) => (
              <button
                key={o.id}
                type="button"
                aria-pressed={sort === o.id}
                data-testid={`specs-sort-${o.id}`}
                onClick={() => setSort(o.id)}
                className={`rounded-sm px-2 py-0.5 text-xs transition-colors ${
                  sort === o.id ? 'bg-overlay text-primary font-medium' : 'text-secondary hover:text-primary'
                }`}
              >
                {o.label}
              </button>
            ))}
          </div>
        )}
        {hasActiveFilters && (
          <button
            type="button"
            onClick={clearAllFilters}
            data-testid="clear-all-filters"
            className="inline-flex items-center gap-1 rounded-md border border-accent/40 px-2 py-1 text-xs text-accent hover:bg-accent/10 hover:border-accent transition-colors"
          >
            <svg
              className="w-3.5 h-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
            <span>Clear filters</span>
          </button>
        )}
        <div className="ml-auto" data-testid="specs-more-menu">
          <SpecMenu
            ariaLabel="More filters and views"
            items={[
              // spec-409 (ac-15): narrow to Specs whose decisions were checked against the code.
              {
                label: `${groundedOnly ? '✓ ' : ''}Code-grounded only`,
                onClick: () => setGroundedOnly(!groundedOnly),
              },
              { label: `${qaOnly ? '✓ ' : ''}Has QA report`, onClick: () => setQaOnly(!qaOnly) },
              // spec-521 (ac-5): the way to the archive — out of the way, not a column.
              {
                label: 'Archived specs',
                onClick: () => navigate(tenantPath('/specs/archive')),
                separatorBefore: true,
              },
              // spec-418: the Manage-tags surface.
              { label: 'Manage tags', onClick: () => navigate(tenantPath('/specs/tags')) },
            ]}
          />
        </div>
      </div>

      {view === 'list' ? (
        <SpecListView
          docs={visibleDocs}
          tab={phaseTab}
          onTabChange={setPhaseTab}
          sort={sort}
          resetKey={[assigneeFilter, tagFilter.join(','), groundedOnly, qaOnly].join('|')}
        />
      ) : (
      <>
      {/* Board row. overflow-x-auto + a per-column min width: flex children
          default to min-width:auto, so without these the columns can't shrink
          below their card content and an expanded Done column pushes the row
          past the viewport with no way to scroll right (user-reported). On wide
          screens flex-1 still distributes evenly; on narrow ones the board
          scrolls horizontally instead of clipping. */}
      <div className="flex-1 min-h-0 flex gap-4 overflow-x-auto" data-testid="kanban-board">
        {ACTIVE_COLUMNS.map((col) => (
          <KanbanColumn
            key={col.id}
            id={col.id}
            label={col.label}
            docs={docsByColumn[col.id]}
            isOver={dragOverColumn === col.id}
            draggingId={draggingId}
            buildMenuItems={buildMenuItems}
            canWrite={canWrite}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onDragOver={handleDragOver}
            onDragLeave={() => handleDragLeave(col.id)}
            onDrop={handleDrop}
            onMove={moveCard}
            orderable
            hoverSlot={slotIn(col.id)}
            className="flex-1 min-w-56"
            onAddSpec={col.id === 'specify' && canCreate ? () => setModalOpen(true) : undefined}
          />
        ))}
        {/* Done rail (dec-5): collapsed by default, click to expand. While a
            drag is hovering the rail, auto-expand so the user can see what
            they're dropping into; reverts to collapsed when the drag ends or
            leaves (handleDrop / handleDragEnd / dragLeave clear dragOverColumn).
            Drop targets stay live in the collapsed state too. */}
        {(doneExpanded || (draggingId !== null && dragOverColumn === 'done')) ? (
          <div className="flex-1 min-w-56 flex flex-col min-h-0">
            <KanbanColumn
              id="done"
              label="Done"
              docs={docsByColumn.done}
              isOver={dragOverColumn === 'done'}
              draggingId={draggingId}
              buildMenuItems={buildMenuItems}
              canWrite={canWrite}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
              onDragOver={handleDragOver}
              onDragLeave={() => handleDragLeave('done')}
              onDrop={handleDrop}
              className="flex-1"
              headerExtra={
                <button
                  type="button"
                  onClick={() => setDoneExpanded(false)}
                  className="text-xs text-muted hover:text-secondary px-1"
                  aria-label="Collapse Done column"
                >
                  ×
                </button>
              }
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setDoneExpanded(true)}
            onDragOver={(e) => handleDragOver(e, 'done')}
            onDragLeave={() => handleDragLeave('done')}
            onDrop={(e) => handleDrop(e, 'done')}
            className={`w-12 flex-none flex flex-col items-center justify-start gap-3 py-3 rounded-lg border transition-colors ${
              dragOverColumn === 'done'
                ? 'border-edge-strong bg-overlay'
                : 'border-edge-subtle bg-surface/40 hover:bg-surface/60'
            }`}
            aria-label={`Expand Done column (${docsByColumn.done.length} spec${docsByColumn.done.length === 1 ? '' : 's'})`}
          >
            <span
              className={`text-xs font-medium uppercase tracking-wider ${statusTextClass('done')} [writing-mode:vertical-rl] rotate-180`}
            >
              Done
            </span>
            <span className="text-xs text-muted tabular-nums">{docsByColumn.done.length}</span>
          </button>
        )}
      </div>
      </>
      )}

      {/* The create modal (defined above). Rendered here over the board for the
          "+ New Spec" flow; the ?new=1 onboarding entry short-circuits above and
          renders it over a plain page instead (no board flash). SpecList renders under
          a tenant route, so openSpec's tenantPath('/specs/<handle>') fallback resolves. */}
      {newSpecModal}
      {shareDocId && <ShareModal docId={shareDocId} onClose={() => setShareDocId(null)} />}
      {archiveDoc && (
        <ArchiveSpecDialog
          docId={archiveDoc.id}
          title={archiveDoc.title}
          onClose={() => setArchiveDoc(null)}
          onArchived={() => handleArchived(archiveDoc.id)}
        />
      )}
      {/* spec-589 t-8: on success, refetch so the pill appears or goes at once (the
          live stream refetches too, std-8); the board order is server-held, so the
          card keeps its place (spec-455). The act has already landed, so a failed
          refetch must not replace the board with an error screen: the same
          non-erroring refetch a placement uses. */}
      {pauseTarget && (
        <PauseReasonDialog
          mode={pauseTarget.mode}
          docId={pauseTarget.doc.id}
          title={pauseTarget.doc.title}
          onClose={() => setPauseTarget(null)}
          onDone={() => {
            const act = pauseTarget.mode === 'pause' ? 'Paused' : 'Unpaused';
            void reloadAfterPlacement().then((landed) => {
              if (!landed) setPauseNotice(`${act} — refresh to see the latest board.`);
            });
          }}
        />
      )}
      {renameDoc && (
        <RenameSpecDialog
          docId={renameDoc.id}
          currentTitle={renameDoc.title}
          onClose={() => setRenameDoc(null)}
          onRenamed={loadDocs}
        />
      )}
      {moveDoc_ && (
        <MoveSpecDialog
          docId={moveDoc_.id}
          title={moveDoc_.title}
          onClose={() => setMoveDoc(null)}
          onMoved={() => {
            setDocs((prev) => prev.filter((d) => d.id !== moveDoc_.id));
            setMoveDoc(null);
          }}
        />
      )}
    </div>
  );
}
