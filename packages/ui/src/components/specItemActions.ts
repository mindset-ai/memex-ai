// What a reader can do with a Spec item, shared by the tabbed panels and the new Spec
// map (spec-578 t-6) so the two cannot drift:
//   - the focus-chat context chips (same label everywhere — ac-21);
//   - the AC manual-acceptance toggle's write (spec-188).
// The decision and issue writes are already single API calls (resolveDecisionApi,
// updateIssueStatusApi, convertIssueToTaskApi) that both surfaces call directly.
// Through the api/client barrel, as AcPanel imports them (its tests mock that module).
import { acceptAc, unacceptAc, type AcWithVerification } from '../api/client';
import type { ContextChip, Decision, Issue, Task } from '../api/types';

export function decisionChip(dec: Pick<Decision, 'id' | 'seq'>): ContextChip {
  return { type: 'decision', id: dec.id, label: `Decision D-${dec.seq}` };
}

export function taskChip(task: Pick<Task, 'id' | 'seq'>): ContextChip {
  return { type: 'task', id: task.id, label: `Task T-${task.seq}` };
}

/** `issue-N — title` is the chip label per spec-112 c-1. Kept short; the agent calls
 *  get_issue for the body. */
export function issueChip(issue: Pick<Issue, 'id' | 'seq' | 'title'>): ContextChip {
  return { type: 'issue', id: issue.id, label: `issue-${issue.seq} — ${issue.title}` };
}

/** spec-188: record or revoke the manual acceptance of an AC. */
export async function toggleAcAcceptance(row: Pick<AcWithVerification, 'ac'>): Promise<void> {
  if (row.ac.acceptedAt != null) await unacceptAc(row.ac.id);
  else await acceptAc(row.ac.id);
}
