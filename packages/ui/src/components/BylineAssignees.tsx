// spec-159 — Spec assignment, on the byline.
//
// Assignment moved off the old SpecRoleControls row (whose posture switching is
// handled elsewhere) and onto the Spec header's byline: the live assignee chips
// (avatars + remove ✕) followed by a single "+ Assign" pill. The pill opens ONE
// dropdown that folds the former "Assign me" + "Assign someone" into a single
// list — "Assign me" first, then the org roster minus already-assigned members.
//
// Assignment is independent of role (assigning never changes posture, dec-3).
// Only an org member with write access sees the mutating affordances; read-only
// visitors see the chips (or nothing when unassigned). Behaviour is ported from
// the original SpecRoleControls assignment block — identical API calls, identical
// live-refresh + lazy-roster + outside-click-to-close patterns.
//
// spec-590 t-28: the chips, pill and dropdown are the shared PeoplePicker, which
// adds a type-to-filter field and shows names (the email only where none exists).
// This component keeps what is the byline's own: its API calls, the live refresh
// over the change stream, and the lazy roster (the loader runs on first open, so a
// reviewer's read of the chips never fires it).

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  fetchDocAssignees,
  assignUser,
  unassignUser,
  listTeamMembersApi,
  type DocAssigneeView,
} from '../api/client';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { useDocChangeStream } from '../hooks/useDocChangeStream';
import { useAuth } from './AuthContext';
import { PeoplePicker, type PeopleChange } from './PeoplePicker';

export function BylineAssignees({ docId }: { docId: string }) {
  const { canWrite } = useMemexAccess();
  const { token, user } = useAuth();
  const [assignees, setAssignees] = useState<DocAssigneeView[]>([]);
  const [busy, setBusy] = useState(false);

  const loadAssignees = useCallback(() => {
    fetchDocAssignees(docId)
      .then(setAssignees)
      .catch(() => setAssignees([]));
  }, [docId]);

  useEffect(() => {
    loadAssignees();
  }, [loadAssignees]);
  // Live: assignment changes (a 'doc_assignee' event) refresh the chips.
  useDocChangeStream(docId, loadAssignees);

  // The org roster powers the picker, loaded by the picker the first time it opens.
  const loadRoster = useCallback(() => listTeamMembersApi(token), [token]);

  const write = useCallback(
    async (call: () => Promise<unknown>) => {
      setBusy(true);
      try {
        await call();
        loadAssignees();
      } finally {
        setBusy(false);
      }
    },
    [loadAssignees],
  );

  const onChange = useCallback(
    (_next: unknown, change: PeopleChange) => {
      const { userId } = change.person;
      if (change.kind === 'removed') return void write(() => unassignUser(docId, userId));
      // "Assign me" sends no userId: the server uses the session user.
      return void write(() => (change.viaAssignMe ? assignUser(docId) : assignUser(docId, userId)));
    },
    [docId, write],
  );

  // Is the session user already an assignee? AuthContext exposes the user's id
  // (and email as a fallback), so we can hide the "Assign me" row once they're on
  // the list. assignUser is idempotent server-side, so a redundant self-assign is harmless.
  const alreadyAssignedToMe = useMemo(() => {
    if (!user) return false;
    return assignees.some(
      (a) =>
        (user.id && a.userId === user.id) ||
        (user.email && a.email?.toLowerCase() === user.email.toLowerCase()),
    );
  }, [assignees, user]);

  // Read-only visitor with no assignees: render nothing (no placeholder).
  if (!canWrite && assignees.length === 0) return null;

  return (
    <span className="inline-flex items-center gap-1.5" data-testid="byline-assignees">
      <PeoplePicker
        mode="multi"
        value={assignees}
        onChange={onChange}
        roster={loadRoster}
        assignMe={
          user && !alreadyAssignedToMe
            ? { person: { userId: user.id, name: user.name, email: user.email }, testId: 'byline-assign-me' }
            : undefined
        }
        readOnly={!canWrite}
        disabled={busy}
        removeLabel={(name) => `Unassign ${name}`}
        testId={canWrite ? 'byline-assign-picker' : undefined}
      />
    </span>
  );
}
