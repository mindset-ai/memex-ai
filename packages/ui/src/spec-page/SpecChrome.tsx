// spec-page redesign — what the old Spec page's header carried, on the new page.
//
//   SpecActionsMenu  the ⋯ menu (SpecManageMenu): share with a guest link, download as
//                    Markdown, archive, and the rest of the Spec actions; plus this
//                    page's own items: flag as sensitive, mark as draft (spec-664),
//                    pause, move back a phase, stats.
//   SheetHeading     above the title, only the paused banner (its reason, and Unpause:
//                    without it a reader is stuck). Under the title one quiet line when
//                    the Spec is superseded, linking to its successor, so nobody takes
//                    it as current (spec-521 ac-14); the successor says "Replaces …" in
//                    its byline. A sensitive Spec says so in one line under the title,
//                    naming who to contact (spec-535). Beside
//                    the title the version badge and history; in the byline the tags.
//   useVersioning    a version compare shown in place of the Spec, and the catch-up
//                    dialog read once from the first load (spec-448).
//
// These are the same components the previous Spec page used, so the Spec actions keep
// one implementation.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { countStaleAcs } from '@memex/shared';
import type { SpecStatus, Tag } from '../api/types';
import { clearDocSensitive, markDocDraft, setDocSensitive } from '../api/client';
import { DraftControl } from './DraftControl';
import { listVersions, type SnapshotToken, type VersionSummary } from '../api/docs';
import { SpecManageMenu } from '../components/SpecManageMenu';
import type { SpecMenuItem } from '../components/SpecMenu';
import { Link } from 'react-router-dom';
import { tenantPath } from '../utils/tenantUrl';
import { PausedBanner } from '../components/PausedBanner';
import { PauseReasonDialog } from '../components/PauseReasonDialog';
import { PauseAnnouncer, notePauseAct, usePauseFocusOnMount } from '../components/pauseHandoff';
import { VersionSwitcher } from '../components/VersionSwitcher';
import { DiffOverlay } from '../components/DiffOverlay';
import { CatchUpDialog } from '../components/CatchUpDialog';
import { TagPicker } from '../components/TagPicker';
import { BylineAssignees } from '../components/BylineAssignees';
import { TagDialogShell } from '../components/TagDialogShell';
import { StatsView } from '../components/insights/StatsView';
import { phaseGateFacts } from '../components/PhaseDirective';
import { ConfirmPhaseMove, previousPhase, type PhaseMoveFacts } from '../spec-map/PhaseMoves';
import { phaseDisplayName } from '../utils/phaseDisplay';
import type { SpecViewModel } from '../spec-map/specViewModel';
import { discussionComments } from './job';

/** The ⋯ menu, in the bar. Its wrapper keeps the `spec-byline` id the actions menu has
 *  always been found by. */
export function SpecActionsMenu({ model, canWrite, reload, reloadDoc }: { model: SpecViewModel; canWrite: boolean; reload: () => void; reloadDoc: () => void }) {
  const { doc } = model;
  const phase = doc.status as SpecStatus;
  const [pausing, setPausing] = useState(false);
  const [movingBack, setMovingBack] = useState<{ from: SpecStatus; to: SpecStatus } | null>(null);
  const [stats, setStats] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  usePauseFocusOnMount(doc.id, 'unpaused', trigger);
  const back = previousPhase(phase);
  const byId = Object.fromEntries(model.commentsByItemId);
  const comments = { bySection: byId, byDecision: byId, byTask: byId };
  const openCommentCount = discussionComments(model).filter((c) => !c.resolvedAt).length;
  const statsItem: SpecMenuItem = { label: 'Stats', onClick: () => setStats(true), separatorBefore: true };
  const pageItems: SpecMenuItem[] = [
    {
      label: doc.sensitive ? 'Clear sensitive flag' : 'Flag as sensitive',
      separatorBefore: true,
      onClick: () => {
        (doc.sensitive ? clearDocSensitive(doc.id) : setDocSensitive(doc.id))
          .then(reloadDoc)
          .catch((err) => console.error('[spec-page] could not change the sensitive flag', err));
      },
    },
    // spec-664 (ac-2): Draft is a label beside the phase, set from any phase. Marking it
    // ready is the Draft pill's own action, by the title, so the menu offers only this.
    ...(!doc.draftAt && !doc.archivedAt
      ? [
          {
            label: 'Mark as draft',
            onClick: () => {
              markDocDraft(doc.id)
                .then(reloadDoc)
                .catch((err) => console.error('[spec-page] could not mark the Spec as draft', err));
            },
          },
        ]
      : []),
    ...(!doc.pausedAt && !doc.archivedAt ? [{ label: 'Pause…', onClick: () => setPausing(true) }] : []),
    ...(back ? [{ label: `Move back to ${phaseDisplayName(back)}`, onClick: () => setMovingBack({ from: phase, to: back }) }] : []),
    statsItem,
  ];
  const facts: PhaseMoveFacts = {
    gate: phaseGateFacts({
      phase,
      narrativeLastConsolidatedAt: doc.narrativeLastConsolidatedAt ?? null,
      decisions: model.decisions,
      acs: model.acs,
      tasks: model.tasks,
    }),
    staleCriterionCount: countStaleAcs(
      doc.narrativeLastConsolidatedAt ?? null,
      model.acs.map((a) => ({ id: a.ac.id, status: a.ac.status, updatedAt: a.ac.updatedAt, statementChangedAt: a.ac.statementChangedAt })),
    ),
  };
  return (
    <span data-testid="spec-byline" className="inline-flex items-center">
      <SpecManageMenu
        key={doc.pausedAt ? 'paused' : 'unpaused'}
        doc={doc}
        canWrite={canWrite}
        comments={comments}
        openCommentCount={openCommentCount}
        onChanged={reload}
        pageItems={pageItems}
        readerItems={[statsItem]}
        triggerRef={trigger}
      />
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
          facts={facts}
          onClose={() => setMovingBack(null)}
          onMoved={() => {
            setMovingBack(null);
            reload();
          }}
        />
      )}
      {stats && (
        <TagDialogShell
          title={`Stats for ${doc.handle}`}
          testId="spec-stats-dialog"
          width="wide"
          onClose={() => setStats(false)}
          footer={
            <button type="button" className="spec-btn" onClick={() => setStats(false)}>
              Close
            </button>
          }
        >
          <StatsView specRef={doc.handle} />
        </TagDialogShell>
      )}
    </span>
  );
}

/** A version compare in place of the Spec, and the catch-up dialog (spec-448). */
export function useVersioning(model: SpecViewModel) {
  const { doc } = model;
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
  const compare: ReactNode = diffPair ? <DiffOverlay docId={doc.id} from={diffPair.from} to={diffPair.to} onClose={() => setDiffPair(null)} /> : null;
  const catchUp: ReactNode =
    catchUpFrom !== null ? (
      <CatchUpDialog docId={doc.id} fromVersion={catchUpFrom} currentVersion={doc.version ?? 1} versions={versions} onDismiss={() => setCatchUpFrom(null)} />
    ) : null;
  return { versions, compare, catchUp, onCompare: (from: SnapshotToken, to: SnapshotToken) => setDiffPair({ from, to }) };
}

/** The banners, the title with its version, and the byline with the Spec's tags. */
export function SheetHeading({
  model,
  canWrite,
  reload,
  reloadDoc,
  versions,
  onCompare,
}: {
  model: SpecViewModel;
  canWrite: boolean;
  reload: () => void;
  reloadDoc: () => void;
  versions: VersionSummary[];
  onCompare: (from: SnapshotToken, to: SnapshotToken) => void;
}) {
  const { doc } = model;
  const [tags, setTags] = useState<Tag[]>(doc.tags ?? []);
  useEffect(() => setTags(doc.tags ?? []), [doc.tags]);
  const version = doc.version ?? 1;
  const lastCutName = versions.find((v) => v.versionNumber === version - 1)?.name;
  return (
    <>
      <div className="mb-4 flex flex-col gap-2 empty:hidden">
        {doc.pausedAt && (
          <PausedBanner
            docId={doc.id}
            title={doc.title}
            pausedByName={doc.pausedByName ?? null}
            pausedLatestAt={doc.pausedLatestAt ?? null}
            pausedAt={doc.pausedAt ?? null}
            pauseReason={doc.pauseReason ?? null}
            onChange={reloadDoc}
          />
        )}
      </div>
      {/* spec-589 t-9: always mounted, so a pause or unpause is read out. */}
      <PauseAnnouncer docId={doc.id} />
      <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-2 text-[13px] text-muted">
        <span className="font-mono text-secondary">{doc.handle}</span>
        {doc.creator?.name && (
          <>
            <span aria-hidden="true">·</span>
            <span>
              Owner <strong className="font-medium text-secondary">{doc.creator.name}</strong>
            </span>
          </>
        )}
        <span aria-hidden="true">·</span>
        <span>Created {new Date(doc.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
        {(doc.replacesHandles?.length ?? 0) > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span data-testid="replaces-banner">
              Replaces{' '}
              {(doc.replacesHandles ?? []).map((h, i) => (
                <span key={h}>
                  {i > 0 && ', '}
                  <Link to={tenantPath(`/specs/${h}`)} className="font-mono text-accent hover:underline">
                    {h}
                  </Link>
                </span>
              ))}
            </span>
          </>
        )}
        <span aria-hidden="true">·</span>
        <BylineAssignees docId={doc.id} />
        <span aria-hidden="true">·</span>
        <TagPicker docId={doc.id} tags={tags} onTagsChange={setTags} canWrite={canWrite} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="m-0 text-[clamp(30px,5vw,40px)] font-bold leading-tight tracking-[-0.02em] text-heading [text-wrap:balance]">{doc.title}</h1>
        {/* spec-664 (ac-3): one quiet pill by the title; for a writer it offers Mark as ready. */}
        <DraftControl doc={doc} canWrite={canWrite} onChange={reloadDoc} />
        {version >= 2 && (
          <>
            <span data-testid="version-badge" className="rounded-md border border-edge bg-surface px-1.5 py-0.5 text-xs font-medium text-secondary">
              V{version}
              {lastCutName ? ` · ${lastCutName}` : ''}
            </span>
            <VersionSwitcher docId={doc.id} currentVersion={version} onRestored={reload} canRestore={canWrite} onCompare={onCompare} />
          </>
        )}
      </div>
      {doc.sensitive && (
        // spec-535: names who to contact (a bare "sensitive" tells a reader nothing they
        // can do), and sits apart from the byline whose menu sets it (dec-4).
        <p data-testid="sensitive-banner" role="status" className="m-0 mt-2 text-[15px] text-status-warning-text">
          Sensitive
          <span className="text-secondary">
            {doc.sensitiveByName ? ` · contact ${doc.sensitiveByName} before changing it` : ' · check with whoever flagged it before changing it'}
          </span>
        </p>
      )}
      {doc.supersededByHandle && (
        <p data-testid="superseded-by-banner" role="status" className="m-0 mt-2 text-[15px] text-status-warning-text">
          Superseded by{' '}
          <Link to={tenantPath(`/specs/${doc.supersededByHandle}`)} className="font-mono font-medium text-accent hover:underline">
            {doc.supersededByHandle}
          </Link>
          {doc.supersessionNote ? <span className="text-secondary"> · {doc.supersessionNote}</span> : null}
          <span className="text-muted"> · kept as the record; the newer Spec carries current intent.</span>
        </p>
      )}
    </>
  );
}
