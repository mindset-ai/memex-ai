// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DriftInboxItem } from '../api/drift';
import type { DocChange } from '../hooks/useDocChangeStream';
import { batchAltersInbox, changeAltersDriftCount, changeAltersInbox } from './driftInboxChanges';

// spec-605 ac-29: which live changes can alter the Drift Inbox, for the page (which
// holds rows to compare against) and for the nav badge (which holds only a number).
const AC_29 = 'mindset-prod/memex-building-itself/specs/spec-605/acs/ac-29';

const onPage = [
  {
    doc: { id: 'd-spec', handle: 'spec-9', title: 'Exporter', docType: 'spec', status: 'build' },
    ac: { handle: 'ac-3', kind: 'implementation', statement: 'One row per invoice.', tests: [] },
  },
] as unknown as DriftInboxItem[];

describe('changeAltersInbox (spec-605 ac-29)', () => {
  it('a new comment alters the inbox unless the event names a type the inbox never holds', () => {
    tagAc(AC_29);
    const created = (payload?: Record<string, unknown>): DocChange => ({ entity: 'comment', action: 'created', payload });
    expect(changeAltersInbox(created({ commentType: 'drift' }), [])).toBe(true);
    expect(changeAltersInbox(created({ commentType: 'plan_revision' }), [])).toBe(true);
    expect(changeAltersInbox(created(), [])).toBe(true);
    expect(changeAltersInbox(created({ commentType: 'progress' }), [])).toBe(false);
    expect(changeAltersInbox(created({ commentType: 'discussion' }), [])).toBe(false);
    // A resolve or edit can close or change an item whatever its type.
    expect(changeAltersInbox({ entity: 'comment', action: 'updated', payload: { commentType: 'progress' } }, [])).toBe(true);
  });

  it('an edit to a section, clause or criterion alters the inbox only when its document has a row on the page', () => {
    tagAc(AC_29);
    for (const entity of ['section', 'clause', 'ac']) {
      expect(changeAltersInbox({ entity, action: 'updated', docId: 'd-spec' }, onPage), entity).toBe(true);
      expect(changeAltersInbox({ entity, action: 'updated', docId: 'd-other' }, onPage), entity).toBe(false);
      expect(changeAltersInbox({ entity, action: 'updated' }, onPage), entity).toBe(true);
    }
  });

  it('a test result alters the inbox only for a criterion with a row on the page', () => {
    tagAc(AC_29);
    const result = (subjectRef?: string): DocChange => ({ entity: 'test_event', action: 'created', payload: subjectRef ? { subjectRef } : undefined });
    expect(changeAltersInbox(result('ns/mx/specs/spec-9/acs/ac-3'), onPage)).toBe(true);
    expect(changeAltersInbox(result('ns/mx/specs/spec-9/acs/ac-4'), onPage)).toBe(false);
    expect(changeAltersInbox(result('ns/mx/specs/spec-19/acs/ac-3'), onPage)).toBe(false);
    expect(changeAltersInbox(result(), onPage)).toBe(true);
    expect(changeAltersInbox(result(), [])).toBe(false);
  });

  it('any document change alters it, since one can bring a document\'s items into the inbox', () => {
    tagAc(AC_29);
    // Restoring an archived Standard, or moving one into this Memex, adds its open
    // items although no row on the page names that document yet.
    for (const action of ['updated', 'created', 'deleted']) {
      expect(changeAltersInbox({ entity: 'document', action, docId: 'd-other' }, onPage), action).toBe(true);
      expect(changeAltersInbox({ entity: 'document', action, docId: 'd-other' }, []), action).toBe(true);
    }
  });

  it('assignments and drift flags always alter it; tasks and decision edits never do; an unknown batch always does', () => {
    tagAc(AC_29);
    expect(changeAltersInbox({ entity: 'comment_assignee', action: 'created' }, [])).toBe(true);
    expect(changeAltersInbox({ entity: 'standard_drift', action: 'created' }, [])).toBe(true);
    expect(changeAltersInbox({ entity: 'task', action: 'updated', docId: 'd-spec' }, onPage)).toBe(false);
    expect(changeAltersInbox({ entity: 'decision', action: 'updated', docId: 'd-spec' }, onPage)).toBe(false);
    // Deleting a decision can close a criterion-rewrite row filed under it.
    expect(changeAltersInbox({ entity: 'decision', action: 'deleted', docId: 'd-other' }, onPage)).toBe(true);
    expect(batchAltersInbox(null, [])).toBe(true);
    expect(batchAltersInbox([{ entity: 'task' }, { entity: 'standard_drift' }], [])).toBe(true);
    expect(batchAltersInbox([{ entity: 'task' }], [])).toBe(false);
  });
});

describe('changeAltersDriftCount (spec-605 ac-29)', () => {
  it('only a change that can open or close an item can move the count', () => {
    tagAc(AC_29);
    const moves: DocChange[] = [
      { entity: 'comment', action: 'created', payload: { commentType: 'drift' } },
      { entity: 'comment', action: 'updated' },
      { entity: 'standard_drift', action: 'created' },
      { entity: 'document', action: 'deleted' },
      { entity: 'ac', action: 'updated' },
      { entity: 'section', action: 'deleted' },
      { entity: 'clause', action: 'created' },
      { entity: 'decision', action: 'deleted' },
    ];
    const still: DocChange[] = [
      { entity: 'comment', action: 'created', payload: { commentType: 'progress' } },
      { entity: 'section', action: 'updated' },
      { entity: 'clause', action: 'updated' },
      { entity: 'task', action: 'updated' },
      { entity: 'decision', action: 'resolved' },
      { entity: 'decision', action: 'updated' },
      { entity: 'test_event', action: 'created' },
      { entity: 'comment_assignee', action: 'created' },
    ];
    for (const change of moves) expect(changeAltersDriftCount(change), JSON.stringify(change)).toBe(true);
    for (const change of still) expect(changeAltersDriftCount(change), JSON.stringify(change)).toBe(false);
  });
});
