// Which live changes can alter what the Drift page holds or shows (spec-605).
//
// A reload reads every page of the inbox, so it must run only for a change that can
// add, remove or alter a row, and never for the traffic a build produces: progress
// comments, edits to Spec sections, task updates, test results on other criteria.
// Anything this cannot classify reloads, so a change it does not recognise can never
// leave the page stale.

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
      return true;
    case 'ac':
    case 'clause':
    case 'section':
    case 'document':
      // A row shows its document, section, clause and criterion, so an edit to one
      // matters only on a document that already has a row. Filing a new item is a
      // comment event, classified above.
      return change.docId === undefined || items.some((item) => item.doc.id === change.docId);
    case 'test_event': {
      // A criterion-rewrite row shows its criterion's tagged-test results.
      const ref = change.payload?.subjectRef;
      if (typeof ref !== 'string') return items.some((item) => item.ac);
      return items.some((item) => item.ac && ref.endsWith(`/specs/${item.doc.handle}/acs/${item.ac.handle}`));
    }
    default:
      // Tasks, decisions, reads and the chat transcript change no row. A decision
      // retitled elsewhere shows on a drift row from the next reload.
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
