// spec-590 t-15, t-28 — a milestone's people on its list row: "owner" and the owner's
// avatar, then the assignee avatars, or "no assignees".
//
// The words "owner" and "no assignees" are visible text, not sr-only (t-28 item 4,
// Will's visual review 2026-10-22), so a sighted reader can tell the owner, who is
// accountable for the milestone and its ACs, from the assignees, who build it. Every
// avatar is the one spec-574 <Avatar>, labelled with the person's name. Assignees
// stack, three at most, then "+N".

import { Avatar } from '../../ui/Avatar';
import type { MilestonePerson } from '../../../api/milestones';

const SHOWN = 3;

export function MilestonePeople({
  owner,
  assignees,
}: {
  owner: MilestonePerson | null;
  assignees: readonly MilestonePerson[];
}) {
  const shown = assignees.slice(0, SHOWN);
  const overflow = assignees.length - shown.length;
  return (
    <span className="inline-flex flex-wrap items-center gap-1" data-testid="milestone-people">
      <span className="inline-flex items-center gap-1" data-testid="milestone-owner">
        {owner ? (
          <>
            <span>owner</span>
            <Avatar person={owner} size="sm" />
          </>
        ) : (
          <span>no owner</span>
        )}
      </span>
      <span aria-hidden="true">·</span>
      {assignees.length === 0 ? (
        <span>no assignees</span>
      ) : (
        <span className="inline-flex items-center" data-testid="milestone-assignees">
          <span className="sr-only">Assignees</span>
          <span className="flex -space-x-1.5">
            {shown.map((p) => (
              <Avatar key={p.userId} person={p} size="sm" className="ring-1 ring-panel" />
            ))}
          </span>
          {overflow > 0 && (
            <span className="ml-1 text-[10px] font-medium text-muted" aria-label={`and ${overflow} more`}>
              +{overflow}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
