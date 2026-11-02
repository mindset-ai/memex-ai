// spec-590 t-16 — Milestone acceptance (Design & UX § Plan): the milestone's own ACs,
// business acceptance signed off by the owner. Added with "+ Add milestone AC" and
// edited in place, through the milestone's own AC routes (addMilestoneAc /
// editMilestoneAc) — never a Spec's `acs`. Statements are plain text. A blank statement,
// or one over the server's cap (MILESTONE_AC_STATEMENT_MAX, read from @memex/shared,
// std-50), is stopped here; anything else the server refuses is shown as it says it.
// Every refusal is announced (role alert) and tied to the field.
//
// t-30 item 20: each AC is a row, not a card (AcRow): the circle glyph, the statement, a
// status pill, and a muted sub-line "ac-N · The owner accepts it at sign-off". Edit stays,
// a quiet text action.
//
// spec-591 t-12 — acceptance and evidence, switched on by `stage` (additive props; with no
// stage the rows are spec-590's Plan rows, unchanged: no evidence lines, no new actions):
//   stage          the milestone's stage. Before Done a writer gets "Covered by · Edit",
//                  "+ Add evidence" and Remove on their own notes; in In progress and
//                  Sign off also Accept / Withdraw acceptance on each row's ⋯ menu
//                  (spec-608 t-1), and in Sign off, with more than one AC open,
//                  "Review and accept n ACs". Done is read-only (no add or edit either).
//   specs          the milestone's Specs, which the covering-Spec picker offers.
//   currentUserId  the signed-in person (useAuth().user.id), so Remove shows only on
//                  their own notes; null or omitted, no Remove.
// spec-591 t-19 (dec-14): saving new words on an accepted AC withdraws its acceptance on
// the server; a warning note (never danger) under that row says so, and the refetch
// shows the pill as Open. The note stands only while the AC is open.
//
// Callers: Plan and In progress pass `stage={milestone.stage} specs={milestone.specs}
// currentUserId={user?.id ?? null}`; Sign off (t-11) the same; Done (t-13) `stage="done"`.

import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  MILESTONE_AC_STATEMENT_MAX,
  addMilestoneAc,
  editMilestoneAc,
  type MilestoneAcView,
  type MilestoneStage,
} from '../../../../../api/milestones';
import { Button } from '../../../../ui/Button';
import { SIGN_OFF_HELPER, acceptanceWithdrawnByEditText } from '../../acceptance/acceptanceText';
import type { CoverableSpec } from '../../acceptance/CoversDialog';
import { ReviewAllDialog } from '../../acceptance/ReviewAllDialog';
import { messageOf } from '../../messageOf';
import { SectionHeading } from '../../SectionHeading';
import { AcRow, type AcRowEvidence } from './AcRow';

export interface MilestoneAcsProps {
  handle: string;
  acs: readonly MilestoneAcView[];
  canWrite: boolean;
  onChanged: () => void;
  /** spec-591: the milestone's stage; omitted, the rows are spec-590's Plan rows. */
  stage?: MilestoneStage;
  /** spec-591: the milestone's Specs (handle and title), for the covering-Spec picker. */
  specs?: readonly CoverableSpec[];
  /** spec-591: the signed-in person's user id, for Remove on their own notes. */
  currentUserId?: string | null;
}

const HELPER = 'Business acceptance, signed off by the owner.';
const NONE_YET = 'No acceptance criteria yet. These are business acceptance, signed off by the owner.';
const BLANK = 'Write the AC first.';
const TOO_LONG = `An AC must be at most ${MILESTONE_AC_STATEMENT_MAX.toLocaleString('en-GB')} characters.`;
const INPUT =
  'w-full rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent min-h-16';

export function MilestoneAcs({
  handle,
  acs,
  canWrite,
  onChanged,
  stage,
  specs = [],
  currentUserId = null,
}: MilestoneAcsProps) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  // The AC whose last saved edit withdrew its acceptance (dec-14), for the note under it,
  // and the acceptance it withdrew (the row shows that one until the refetch lands).
  const [withdrawn, setWithdrawn] = useState<{ handle: string; acceptedAt: string | null } | null>(null);
  // The note stands while the AC is open, or still shows the withdrawn acceptance before
  // the refetch. Accepted again (a new acceptedAt), it would be stale, so it goes.
  const showWithdrawn = (ac: MilestoneAcView) =>
    withdrawn?.handle === ac.handle && (ac.acceptedAt === null || ac.acceptedAt === withdrawn.acceptedAt);
  const done = stage === 'done';
  const editStatements = canWrite && !done;
  const evidence: AcRowEvidence | undefined =
    stage !== undefined && !done && canWrite ? { specs, currentUserId } : undefined;
  // spec-608 t-1 (issue-1, dec-1): accepting is offered in In progress as well as Sign off,
  // from each row's ⋯ menu. Never in Plan; Done is read-only.
  const accept = canWrite && (stage === 'in_progress' || stage === 'sign_off');
  const openCount = acs.filter((ac) => ac.acceptedAt === null).length;
  const helper = stage === 'sign_off' || done ? SIGN_OFF_HELPER : HELPER;
  // "Review and accept n ACs" stays a Sign off act (the prototype draws no bulk accept in
  // In progress); each AC is still acceptable on its own there.
  const reviewAll = canWrite && stage === 'sign_off' && openCount > 1;
  const sectionRef = useRef<HTMLElement>(null);
  const [refocus, setRefocus] = useState(false);
  // Closing "Review and accept n ACs" after it accepted all but one takes its button
  // away; focus then goes to the section rather than dropping to the page.
  useEffect(() => {
    if (!refocus) return;
    setRefocus(false);
    if (!sectionRef.current?.contains(document.activeElement)) sectionRef.current?.focus();
  }, [refocus]);

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      className="space-y-2 focus:outline-hidden"
      aria-labelledby="milestone-acs-heading"
      data-testid="milestone-acs"
    >
      <SectionHeading id="milestone-acs-heading" helper={acs.length > 0 ? helper : undefined}>
        Milestone acceptance
      </SectionHeading>
      {acs.length === 0 && <p className="text-sm text-secondary">{NONE_YET}</p>}
      {reviewAll && (
        <Button type="button" variant="secondary" onClick={() => setReviewing(true)} aria-haspopup="dialog">
          {`Review and accept ${openCount} ACs`}
        </Button>
      )}
      <ul>
        {acs.map((ac) =>
          editing === ac.handle ? (
            <li key={ac.id} className="border-b border-edge-subtle py-2.5">
              <StatementForm
                label={`Edit ${ac.handle}`}
                initial={ac.statement}
                submitText="Save"
                onCancel={() => setEditing(null)}
                onSubmit={async (statement) => {
                  const edited = await editMilestoneAc(handle, ac.handle, statement);
                  setWithdrawn(edited.acceptanceWithdrawn ? { handle: ac.handle, acceptedAt: ac.acceptedAt } : null);
                  setEditing(null);
                  onChanged();
                }}
              />
            </li>
          ) : (
            <Fragment key={ac.id}>
              <AcRow
                milestoneHandle={handle}
                ac={ac}
                onChanged={onChanged}
                onEdit={
                  editStatements
                    ? () => {
                        setWithdrawn(null);
                        setEditing(ac.handle);
                      }
                    : undefined
                }
                showEvidence={stage !== undefined}
                evidence={evidence}
                accept={accept}
              />
              {showWithdrawn(ac) && (
                <li className="py-1.5">
                  <p
                    role="status"
                    className="rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-text"
                  >
                    {acceptanceWithdrawnByEditText(ac.handle)}
                  </p>
                </li>
              )}
            </Fragment>
          ),
        )}
      </ul>
      {editStatements &&
        (adding ? (
          <StatementForm
            label="New milestone AC"
            initial=""
            submitText="Add AC"
            onCancel={() => setAdding(false)}
            onSubmit={async (statement) => {
              await addMilestoneAc(handle, statement);
              setAdding(false);
              onChanged();
            }}
          />
        ) : (
          <Button type="button" variant="secondary" onClick={() => setAdding(true)}>
            + Add milestone AC
          </Button>
        ))}
      {reviewing && (
        <ReviewAllDialog
          milestoneHandle={handle}
          acs={acs}
          onClose={() => {
            setReviewing(false);
            setRefocus(true);
          }}
          onChanged={onChanged}
        />
      )}
    </section>
  );
}

function StatementForm({
  label,
  initial,
  submitText,
  onCancel,
  onSubmit,
}: {
  label: string;
  initial: string;
  submitText: string;
  onCancel: () => void;
  onSubmit: (statement: string) => Promise<void>;
}) {
  const [statement, setStatement] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const id = `milestone-ac-${label.replace(/\W+/g, '-').toLowerCase()}`;
  const errorId = `${id}-error`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = statement.trim();
    if (trimmed.length === 0 || trimmed.length > MILESTONE_AC_STATEMENT_MAX) {
      setError(trimmed.length === 0 ? BLANK : TOO_LONG);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit(statement.trim());
    } catch (err) {
      setError(messageOf(err, 'Could not save the AC.'));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-2">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <textarea
        id={id}
        className={INPUT}
        value={statement}
        onChange={(e) => setStatement(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        autoFocus
      />
      {error && (
        <p id={errorId} role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving}>
          {submitText}
        </Button>
      </div>
    </form>
  );
}
