// spec-591 t-8 — the sign-off and Done client. Each call hits the route the server mounts
// (routes/milestones.ts), with the method and body that route takes, and a refusal comes
// back as an ApiError carrying the shared code, so a dialog maps it by code and shows the
// server's words through messageOf.
//
// AC tags here claim only what the CLIENT makes true: ac-25 (the Done tab's stage-filtered
// read). The acts' tests are untagged: who may take them (ac-13) is the server's rule,
// proven against it in routes/milestones.spec-591.integration.test.ts.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  AC_ALREADY_ACCEPTED_CODE,
  EVIDENCE_NOT_AUTHOR_CODE,
  MILESTONE_DONE_CODE,
  MILESTONE_NOT_READY_CODE,
  MilestonesDisabledError,
  REOPEN_NEEDS_REASON_CODE,
  acceptMilestoneAc,
  addMilestoneAcEvidence,
  changeMilestoneStage,
  fetchMarkDoneCheck,
  fetchMilestoneList,
  removeMilestoneAcEvidence,
  setMilestoneAcCovers,
  settleMilestoneIssue,
  settleLeftoverSpec,
  withdrawMilestoneAcAcceptance,
} from './milestones';
import { ApiError, NotFoundError } from './errors';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function lastCall(fetchMock: ReturnType<typeof mockFetch>): { url: string; method: string; body: unknown } {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, method: init.method ?? 'GET', body: init.body === undefined ? undefined : JSON.parse(init.body as string) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the stage-filtered list', () => {
  it('reads one stage with the Done count, and Priorities with no stage', async () => {
    tagAc(AC(25));
    let f = mockFetch(200, { milestones: [{ handle: 'ms-3', stage: 'done' }], stage: 'done', doneCount: 1 });
    expect(await fetchMilestoneList('done')).toEqual({ stage: 'done', items: [{ handle: 'ms-3', stage: 'done' }], doneCount: 1 });
    expect(lastCall(f)).toMatchObject({ method: 'GET' });
    expect(lastCall(f).url).toMatch(/\/milestones\?stage=done$/);

    f = mockFetch(200, { milestones: [], stage: null, doneCount: 4 });
    expect(await fetchMilestoneList()).toEqual({ stage: null, items: [], doneCount: 4 });
    expect(lastCall(f).url).toMatch(/\/milestones$/);
  });
});

describe('stage moves and the confirm read', () => {
  it('posts the move with its reason, and reads the confirm step', async () => {
    let f = mockFetch(200, { handle: 'ms-2', from: 'done', to: 'sign_off', reason: 'A gap', doneAt: null, doneRecord: null });
    await changeMilestoneStage('ms-2', 'sign_off', 'A gap');
    expect(lastCall(f)).toMatchObject({ method: 'POST', body: { to: 'sign_off', reason: 'A gap' } });
    expect(lastCall(f).url).toMatch(/\/milestones\/ms-2\/stage$/);

    await changeMilestoneStage('ms-2', 'done');
    expect(lastCall(f).body).toEqual({ to: 'done' });

    f = mockFetch(200, { handle: 'ms-2', ready: true, warnings: { openIssues: [], noAcs: true } });
    expect((await fetchMarkDoneCheck('ms-2')).warnings.noAcs).toBe(true);
    expect(lastCall(f)).toMatchObject({ method: 'GET' });
    expect(lastCall(f).url).toMatch(/\/milestones\/ms-2\/mark-done-check$/);
  });

  it('a refusal is an ApiError with the shared code and the server words; the switch is MilestonesDisabledError', async () => {
    mockFetch(400, { error: 'Reopening ms-2 needs a reason: say why.', code: REOPEN_NEEDS_REASON_CODE });
    const refused = await changeMilestoneStage('ms-2', 'sign_off').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ status: 400, code: REOPEN_NEEDS_REASON_CODE, message: 'Reopening ms-2 needs a reason: say why.' });

    mockFetch(400, { error: "ms-2 can't be marked done yet", code: MILESTONE_NOT_READY_CODE });
    await expect(changeMilestoneStage('ms-2', 'done')).rejects.toMatchObject({ code: MILESTONE_NOT_READY_CODE });

    mockFetch(404, { error: 'Milestones is not enabled for this Memex.', code: 'milestones_disabled' });
    await expect(fetchMarkDoneCheck('ms-2')).rejects.toBeInstanceOf(MilestonesDisabledError);
    mockFetch(404, { error: 'Not found' });
    await expect(fetchMarkDoneCheck('ms-2')).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('acceptance, covering Specs and evidence', () => {
  it('accepts (exception and note only when given), withdraws, and maps the refusal codes', async () => {
    let f = mockFetch(200, { handle: 'ac-1', acceptance: { by: 'Ada Quill' } });
    await acceptMilestoneAc('ms-2', 'ac-1', { exception: 'Invoices only', note: 'Checked' });
    expect(lastCall(f)).toMatchObject({ method: 'POST', body: { exception: 'Invoices only', note: 'Checked' } });
    expect(lastCall(f).url).toMatch(/\/milestones\/ms-2\/acs\/ac-1\/acceptance$/);
    await acceptMilestoneAc('ms-2', 'ac-1');
    expect(lastCall(f).body).toEqual({});

    f = mockFetch(200, { handle: 'ac-1', acceptance: null });
    await withdrawMilestoneAcAcceptance('ms-2', 'ac-1');
    expect(lastCall(f)).toMatchObject({ method: 'DELETE', body: undefined });
    expect(lastCall(f).url).toMatch(/\/acs\/ac-1\/acceptance$/);

    mockFetch(409, { error: 'ac-1 is already accepted', code: AC_ALREADY_ACCEPTED_CODE });
    await expect(acceptMilestoneAc('ms-2', 'ac-1')).rejects.toMatchObject({ status: 409, code: AC_ALREADY_ACCEPTED_CODE });
    mockFetch(409, { error: 'ms-2 is Done. Reopen the milestone to change this.', code: MILESTONE_DONE_CODE });
    await expect(withdrawMilestoneAcAcceptance('ms-2', 'ac-1')).rejects.toMatchObject({ code: MILESTONE_DONE_CODE });
  });

  it('replaces the covering Specs, adds a note and removes one by id', async () => {
    const f = mockFetch(200, { handle: 'ac-1', covers: { specs: [], added: [], removed: [] }, added: null, removed: null });
    await setMilestoneAcCovers('ms-2', 'ac-1', ['spec-4', 'spec-5']);
    expect(lastCall(f)).toMatchObject({ method: 'PUT', body: { specs: ['spec-4', 'spec-5'] } });
    expect(lastCall(f).url).toMatch(/\/acs\/ac-1\/covers$/);

    await addMilestoneAcEvidence('ms-2', 'ac-1', 'Demo: https://example.com');
    expect(lastCall(f)).toMatchObject({ method: 'POST', body: { body: 'Demo: https://example.com' } });
    expect(lastCall(f).url).toMatch(/\/acs\/ac-1\/evidence$/);

    await removeMilestoneAcEvidence('ms-2', 'ac-1', '6f1c2b8e-0000-4000-8000-000000000001');
    expect(lastCall(f)).toMatchObject({ method: 'DELETE', body: undefined });
    expect(lastCall(f).url).toMatch(/\/acs\/ac-1\/evidence\/6f1c2b8e-0000-4000-8000-000000000001$/);

    mockFetch(403, { error: 'Only the note’s author can remove it', code: EVIDENCE_NOT_AUTHOR_CODE });
    await expect(removeMilestoneAcEvidence('ms-2', 'ac-1', 'x')).rejects.toMatchObject({ status: 403, code: EVIDENCE_NOT_AUTHOR_CODE });
  });
});

describe('the sign-off writes are sent once', () => {
  it('a 503 on any write is not retried: one request, and the failure surfaces to the dialog', async () => {
    const writes: Array<[string, () => Promise<unknown>]> = [
      ['stage', () => changeMilestoneStage('ms-2', 'sign_off')],
      ['accept', () => acceptMilestoneAc('ms-2', 'ac-1')],
      ['withdraw', () => withdrawMilestoneAcAcceptance('ms-2', 'ac-1')],
      ['covers', () => setMilestoneAcCovers('ms-2', 'ac-1', ['spec-4'])],
      ['add evidence', () => addMilestoneAcEvidence('ms-2', 'ac-1', 'A note')],
      ['remove evidence', () => removeMilestoneAcEvidence('ms-2', 'ac-1', 'note-id')],
      ['leftover', () => settleLeftoverSpec('ms-2', 'spec-4', { wontDo: { reason: 'Superseded' } })],
      ['issue', () => settleMilestoneIssue('ms-2', { spec: 'spec-4', issue: 'issue-2' }, { wontFix: { reason: 'No' } })],
    ];
    for (const [name, write] of writes) {
      const f = mockFetch(503, { error: 'Service unavailable' });
      await expect(write(), name).rejects.toMatchObject({ status: 503 });
      expect(f, name).toHaveBeenCalledTimes(1);
    }
  });
});

describe('settling leftovers and issues', () => {
  it('posts a leftover act by the Spec, and an issue act by its Spec and handle, returning warnings and notes as sent', async () => {
    let f = mockFetch(200, { outcome: 'move', movedTo: 'ms-3', warnings: ['spec-4 moved; placing it failed'] });
    const moved = await settleLeftoverSpec('ms-2', 'spec-4', { moveTo: { milestone: 'ms-3', reason: 'Next quarter' } });
    expect(moved.warnings).toEqual(['spec-4 moved; placing it failed']);
    expect(lastCall(f)).toMatchObject({ method: 'POST', body: { moveTo: { milestone: 'ms-3', reason: 'Next quarter' } } });
    expect(lastCall(f).url).toMatch(/\/milestones\/ms-2\/leftovers\/spec-4$/);

    await settleLeftoverSpec('ms-2', 'spec-5', { wontDo: { reason: 'Superseded' } });
    expect(lastCall(f).body).toEqual({ wontDo: { reason: 'Superseded' } });

    f = mockFetch(200, { outcome: 'task', task: 't-3', notes: ['spec-4 stays in Verify.'] });
    const settled = await settleMilestoneIssue('ms-2', { spec: 'spec-4', issue: 'issue-2' }, { task: { reopen: { reason: 'Regression' } } });
    expect(settled.notes).toEqual(['spec-4 stays in Verify.']);
    expect(lastCall(f)).toMatchObject({ method: 'POST', body: { task: { reopen: { reason: 'Regression' } } } });
    expect(lastCall(f).url).toMatch(/\/milestones\/ms-2\/issues\/spec-4\/issue-2$/);
  });
});
