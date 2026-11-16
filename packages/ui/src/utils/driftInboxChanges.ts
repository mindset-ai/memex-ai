// Which live changes can alter what the Drift page holds or shows (spec-605).
//
// A reload reads every page of the inbox, so it must run only for a change that can
// add, remove or alter a row, and never for the traffic a build produces: progress
// comments, edits to Spec sections, task updates, test results on other criteria.
// Within an entity that can alter a row, what cannot be classified reloads: a comment
// event that does not name its type, a document edit that names no document. The
// entities listed as changing no row (tasks, reads, the chat transcript, a decision
// other than its deletion) never reload.

import type { DriftInboxItem } from '../api/drift';
import type { DocChange } from '../hooks/useDocChangeStream';

/** The comment types the inbox holds. */
const INBOX_COMMENT_TYPES: ReadonlySet<string> = new Set(['drift', 'plan_revision']);

/** True when `change` can alter the inbox, given the rows currently on the page. */
export function changeAltersInbox(change: DocChange, items: readonly DriftInboxItem[]): boolean {
  switch (change.entity) {
    case 'comment': {
      // A NEW comment of a type the inbox never holds cannot add a row. Every other
      // comment change (a resolve, an edit, a type the event does not name) can.
      const type = change.payload?.commentType;
      return !(change.action === 'created' && typeof type === 'string' && !INBOX_COMMENT_TYPES.has(type));
    }
    case 'comment_assignee':
    case 'standard_drift':
    // A document change can bring a document's items INTO the inbox (restoring an
    // archived Standard, moving one into this Memex) as well as alter its rows, and
    // such changes are rare, so every one reloads.
    case 'document':
      return true;
    case 'decision':
      // Deleting a decision can close a criterion-rewrite row filed under it. A
      // decision retitled elsewhere shows on a drift row from the next reload.
      return change.action === 'deleted';
    case 'ac':
    case 'clause':
    case 'section':
      // A row shows its section, clause and criterion, so an edit to one matters only
      // on a document that already has a row. Filing a new item is a comment event,
      // classified above.
      return change.docId === undefined || items.some((item) => item.doc.id === change.docId);
    case 'test_event': {
      // A criterion-rewrite row shows its criterion's tagged-test results.
      const ref = change.payload?.subjectRef;
      if (typeof ref !== 'string') return items.some((item) => item.ac);
      return items.some((item) => item.ac && ref.endsWith(`/specs/${item.doc.handle}/acs/${item.ac.handle}`));
    }
    default:
      // Tasks, reads and the chat transcript change no row.
      return false;
  }
}

/**
 * True when `change` can alter how many items the inbox holds, for the nav badge,
 * which holds no rows to compare against. A comment is classified as for the page; an
 * edit to a section or clause's text cannot open or close an item, so only their other
 * actions count; tasks, decisions and test results never do.
 */
export function changeAltersDriftCount(change: DocChange): boolean {
  switch (change.entity) {
    case 'comment':
      return changeAltersInbox(change, []);
    case 'standard_drift':
    case 'document':
    case 'ac':
      return true;
    case 'decision':
      return change.action === 'deleted';
    case 'section':
    case 'clause':
      return change.action !== 'updated';
    default:
      return false;
  }
}

/** True when any change in the batch can alter the inbox; an unknown batch always can. */
export function batchAltersInbox(changes: DocChange[] | null, items: readonly DriftInboxItem[]): boolean {
  return changes === null || changes.some((change) => changeAltersInbox(change, items));
}
