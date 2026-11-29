// spec-623 dec-2 (ac-3, ac-8) — an AC holding an open supersession proposal says so on
// the AC itself, and points to where the proposal is decided: the Drift Inbox, filtered
// to this Spec. The inbox row has Accept and Reject for it (spec-657 dec-3), beside
// Discuss with Agent; there is no control here. Beside "Mark as accepted" it also says what
// that button is NOT, because a person told to "accept it" finds that button first, and
// it verifies the criterion by hand while the proposal stays open.
//
// Shown to readers too: a pending proposal is information, not an action. No MCP tool
// name appears on screen [per std-34].
import { Link } from 'react-router-dom';
import type { AcWithVerification } from '../api/acs';

/** `<ns>/<mx>/specs/<spec-N>/acs/<ac-N>` → the Spec-filtered Drift Inbox path [per std-2]. */
function driftInboxPathFor(canonicalRef: string | undefined): string | null {
  const parts = canonicalRef?.split('/') ?? [];
  if (parts.length !== 6 || parts[2] !== 'specs' || parts[4] !== 'acs') return null;
  const [namespace, memex, , spec] = parts;
  return `/${namespace}/${memex}/drift?doc=${encodeURIComponent(spec)}`;
}

export function AcProposalMarker({ row }: { row: AcWithVerification }) {
  if (!row.supersessionProposed || row.ac.status !== 'active') return null;
  const path = driftInboxPathFor(row.canonicalRef);
  return (
    <p
      data-testid="ac-proposal-marker"
      className="mt-2 rounded-xs border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
    >
      A change to this criterion has been proposed.{' '}
      {path ? (
        <Link to={path} className="font-medium underline">
          Decide it in the Drift Inbox
        </Link>
      ) : (
        'Decide it in the Drift Inbox'
      )}
      . &ldquo;Mark as accepted&rdquo; verifies the criterion by hand; it does not decide the proposal.
    </p>
  );
}
