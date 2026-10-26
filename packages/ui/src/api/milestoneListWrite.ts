// spec-603 dec-1 (spec-590 issue-13): write a milestone's whole-list field (references,
// assignees) without erasing anyone else's change. A module of its own so the write and
// the re-read go through api/milestones' exports (which component tests mock).

import { fetchMilestone, isStaleRevision, updateMilestone, type MilestoneDetail, type MilestoneUpdate, type MilestoneUpdated } from './milestones';

/**
 * `base.value` was read at `base.revision`; `edit.apply` is THIS edit (add one, remove
 * one), never a whole list. When someone changed the milestone since (a 409), re-read it,
 * re-apply the same edit to the fresh value, and write once more on the fresh revision.
 * A second conflict is the server's refusal, shown as is. Returns the value written and
 * the server's reply.
 */
export async function updateMilestoneList<T>(
  handle: string,
  base: { revision: number; value: T },
  edit: { apply: (value: T) => T; read: (m: MilestoneDetail) => T; patch: (value: T) => MilestoneUpdate },
): Promise<{ updated: MilestoneUpdated; value: T }> {
  const attempt = async (revision: number, from: T) => {
    const value = edit.apply(from);
    const updated = await updateMilestone(handle, { ...edit.patch(value), expectedRevision: revision });
    return { updated, value };
  };
  try {
    return await attempt(base.revision, base.value);
  } catch (err) {
    if (!isStaleRevision(err)) throw err;
    const fresh = await fetchMilestone(handle);
    return attempt(fresh.revision, edit.read(fresh));
  }
}
