// spec-590 t-15 — a milestone's people as avatars: the owner, then the assignees.
//
// Every avatar is the one spec-574 <Avatar>, labelled with the person's name, so a
// milestone's people look as they do everywhere else. The owner is accountable for the
// milestone and its ACs; the assignees build it. Assignees stack, three at most, then
// "+N". Reusable by t-16's header.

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
    <span className="inline-flex items-center gap-2" data-testid="milestone-people">
      {owner && (
        <span className="inline-flex items-center" data-testid="milestone-owner">
          <span className="sr-only">Owner</span>
          <Avatar person={owner} size="sm" />
        </span>
      )}
      {assignees.length > 0 && (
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
