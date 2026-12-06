// spec-623 dec-2 (ac-3, ac-8) — an AC holding an open supersession proposal says so on
// the AC itself, and points to where it waits: the Inbox's Drift tab, with that row open
// (spec-669 dec-8). It is decided with a coding agent from the row's copied prompt; there
// is no control here. Beside "Mark as accepted" it also says what
// that button is NOT, because a person told to "accept it" finds that button first, and
// it verifies the criterion by hand while the proposal stays open.
//
// Shown to readers too: a pending proposal is information, not an action. No MCP tool
// name appears on screen [per std-34].
import { Link } from 'react-router-dom';
import type { AcWithVerification } from '../api/acs';

/** `<ns>/<mx>/specs/<spec-N>/acs/<ac-N>` → the Inbox's Drift tab with this criterion's
 *  change open, or filtered to the Spec when the change's id is unknown [per std-2]. */
function inboxPathFor(canonicalRef: string | undefined, commentId: string | null | undefined): string | null {
  const parts = canonicalRef?.split('/') ?? [];
  if (parts.length !== 6 || parts[2] !== 'specs' || parts[4] !== 'acs') return null;
  const [namespace, memex, , spec] = parts;
  const query = commentId ? `drift=${encodeURIComponent(commentId)}` : `doc=${encodeURIComponent(spec)}`;
  return `/${namespace}/${memex}/inbox?tab=drift&${query}`;
}

export function AcProposalMarker({ row }: { row: AcWithVerification }) {
  if (!row.supersessionProposed || row.ac.status !== 'active') return null;
  const path = inboxPathFor(row.canonicalRef, row.openProposalCommentId);
  return (
    <p
      data-testid="ac-proposal-marker"
      className="mt-2 rounded-xs border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
    >
      {/* spec-669 dec-8 (ac-24): counted in the words the Inbox uses for it. */}
      1 criterion change proposed.{' '}
      {path ? (
        <Link to={path} className="font-medium underline">
          Open it in the Inbox
        </Link>
      ) : (
        'Open it in the Inbox'
      )}
      . &ldquo;Mark as accepted&rdquo; verifies the criterion by hand; it does not decide the proposal.
    </p>
  );
}
