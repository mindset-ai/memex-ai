// spec-590 t-13 — the milestone REST client. Each call hits the route the server mounts,
// with the method and body that route takes, and the server's refusals come back as the
// typed errors a page can act on: the switched-off 404 as MilestonesDisabledError (so the
// page shows the sentence, not a bare not-found), "Move here" without a reason as an
// ApiError carrying its code.
//
// AC tags here claim only what the CLIENT makes true: ac-38 (the disabled 404 becomes the
// sentence a page can show) and ac-3 (Move here always sends the reason). The routes' own
// behaviour is proven against the server in routes/milestones.spec-590.integration.test.ts.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  MILESTONES_DISABLED_CODE,
  MILESTONE_SETTINGS_CLASH_CODE,
  MOVE_NEEDS_REASON_CODE,
  MilestoneSettingsClashError,
  MilestonesDisabledError,
  type MilestoneSettingsCheck,
  isMilestoneSettingsClash,
  addMilestoneAc,
  addMilestoneSection,
  addSpecToMilestone,
  applyMilestoneSettings,
  archiveMilestone,
  checkMilestoneSettings,
  fetchArchivedMilestones,
  restoreMilestone,
  createMilestone,
  editMilestoneAc,
  fetchMilestone,
  fetchMilestoneHistory,
  fetchMilestoneList,
  isMilestonesDisabled,
  moveSpecToMilestone,
  orderMilestoneSpecs,
  rankMilestone,
  searchSpecsForMilestone,
  startMilestone,
  updateMilestone,
} from './milestones';
import { ApiError, NotFoundError } from './errors';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;
const DISABLED = 'Milestones is not enabled for this Memex. An org admin can turn it on in Memex settings.';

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

describe('milestone reads', () => {
  it('lists, reads one, pages history and searches Specs on the milestone routes', async () => {
    let f = mockFetch(200, { milestones: [{ handle: 'ms-1' }], stage: null, doneCount: 0 });
    expect(await fetchMilestoneList()).toEqual({ stage: null, items: [{ handle: 'ms-1' }], doneCount: 0 });
    expect(lastCall(f)).toMatchObject({ method: 'GET' });
    expect(lastCall(f).url).toMatch(/\/milestones$/);

    f = mockFetch(200, { handle: 'ms-2' });
    await fetchMilestone('ms-2');
    expect(lastCall(f).url).toMatch(/\/milestones\/ms-2$/);

    f = mockFetch(200, { events: [] });
    await fetchMilestoneHistory('ms-2', { page: 3, pageSize: 20 });
    expect(lastCall(f).url).toMatch(/\/milestones\/ms-2\/history\?page=3&pageSize=20$/);
    await fetchMilestoneHistory('ms-2');
    expect(lastCall(f).url).toMatch(/\/milestones\/ms-2\/history$/);

    f = mockFetch(200, { results: [{ handle: 'spec-4', action: 'move', milestone: { handle: 'ms-1', title: 'A', archived: true } }] });
    const results = await searchSpecsForMilestone('ms-2', 'billing export', 10);
    expect(results[0]).toMatchObject({ handle: 'spec-4', action: 'move', milestone: { archived: true } });
    expect(lastCall(f).url).toMatch(/\/milestones\/ms-2\/specs\/search\?q=billing\+export&limit=10$/);
  });
});

describe('milestone writes', () => {
  it('sends each write to its route with the body the route takes', async () => {
    const f = mockFetch(200, {});
    const cases: Array<[() => Promise<unknown>, string, RegExp, unknown]> = [
      [
        () => createMilestone({ title: 'Q3', ownerUserId: 'u1', tag: { kind: 'new', value: 'q3' } }),
        'POST',
        /\/milestones$/,
        { title: 'Q3', ownerUserId: 'u1', tag: { kind: 'new', value: 'q3' } },
      ],
      [
        () => updateMilestone('ms-1', { references: [{ kind: 'link', label: 'Design notes', url: 'https://example.com' }] }),
        'PATCH',
        /\/milestones\/ms-1$/,
        { references: [{ kind: 'link', label: 'Design notes', url: 'https://example.com' }] },
      ],
      [() => updateMilestone('ms-1', { targetDate: null }), 'PATCH', /\/milestones\/ms-1$/, { targetDate: null }],
      [() => addMilestoneAc('ms-1', 'Ships'), 'POST', /\/milestones\/ms-1\/acs$/, { statement: 'Ships' }],
      [() => editMilestoneAc('ms-1', 'ac-2', 'Ships CSV'), 'PATCH', /\/milestones\/ms-1\/acs\/ac-2$/, { statement: 'Ships CSV' }],
      [() => startMilestone('ms-1'), 'POST', /\/milestones\/ms-1\/start$/, undefined],
      [() => orderMilestoneSpecs('ms-1', ['spec-3', 'spec-1']), 'POST', /\/milestones\/ms-1\/order$/, { specs: ['spec-3', 'spec-1'] }],
      [() => rankMilestone('ms-1', { before: 'ms-4' }), 'POST', /\/milestones\/ms-1\/rank$/, { before: 'ms-4' }],
      [() => rankMilestone('ms-1', { top: true }), 'POST', /\/milestones\/ms-1\/rank$/, { top: true }],
      [() => archiveMilestone('ms-1', 'Folded in'), 'POST', /\/milestones\/ms-1\/archive$/, { reason: 'Folded in' }],
      // spec-599 t-3: the reason is required now; restore takes one too, and the Archived tab reads.
      [() => restoreMilestone('ms-1', 'Back on the plan'), 'POST', /\/milestones\/ms-1\/restore$/, { reason: 'Back on the plan' }],
      [() => fetchArchivedMilestones(), 'GET', /\/milestones\/archived$/, undefined],
      [() => addSpecToMilestone('ms-1', 'spec-7'), 'POST', /\/milestones\/ms-1\/specs$/, { spec: 'spec-7' }],
    ];
    for (const [run, method, url, body] of cases) {
      await run();
      const call = lastCall(f);
      expect(call.method).toBe(method);
      expect(call.url).toMatch(url);
      expect(call.body).toEqual(body);
    }
  });

  it('Move here always sends the reason with the Spec (ac-3)', async () => {
    tagAc(AC(3));
    const f = mockFetch(200, { joined: true, movedFrom: 'ms-2', milestone: 'ms-1', spec: { handle: 'spec-7', title: 'T' } });
    const out = await moveSpecToMilestone('ms-1', 'spec-7', 'Belongs with billing');
    expect(out.movedFrom).toBe('ms-2');
    expect(lastCall(f)).toMatchObject({ method: 'POST', body: { spec: 'spec-7', reason: 'Belongs with billing' } });
    expect(lastCall(f).url).toMatch(/\/milestones\/ms-1\/specs$/);
  });
});

describe('errors', () => {
  it('turns the switched-off 404 into MilestonesDisabledError carrying the sentence (ac-38)', async () => {
    tagAc(AC(38));
    mockFetch(404, { error: DISABLED, code: MILESTONES_DISABLED_CODE });
    const err = await fetchMilestoneList().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MilestonesDisabledError);
    expect(err).toBeInstanceOf(NotFoundError);
    expect(isMilestonesDisabled(err)).toBe(true);
    expect((err as Error).message).toBe(DISABLED);
    expect((err as ApiError).status).toBe(404);
  });

  it('keeps a plain not-found plain (std-7), and a 400 carries its message and code', async () => {
    mockFetch(404, { error: 'Milestone ms-9 not found' });
    const missing = await fetchMilestone('ms-9').catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(NotFoundError);
    expect(isMilestonesDisabled(missing)).toBe(false);
    expect((missing as Error).message).toBe('Milestone ms-9 not found');

    mockFetch(400, { error: 'spec-7 is in ms-2. Moving it to ms-1 needs a reason', code: MOVE_NEEDS_REASON_CODE });
    const refused = await addSpecToMilestone('ms-1', 'spec-7').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).not.toBeInstanceOf(NotFoundError);
    expect((refused as ApiError).status).toBe(400);
    expect((refused as ApiError).code).toBe(MOVE_NEEDS_REASON_CODE);
    expect((refused as Error).message).toMatch(/needs a reason/);
  });
});

describe('Memex settings calls (t-10)', () => {
  // t-10's wire shapes (routes/memexes.ts): snake_case request fields, one per call; the
  // check is the service's MilestoneSettingsCheck verbatim.
  const READY: MilestoneSettingsCheck = {
    kind: 'switch_on',
    ok: true,
    summary: 'Ready',
    group: 'milestone',
    renames: { tags: 0, specs: 0 },
    clashes: [],
    clashCount: 0,
  };
  const CLASH: MilestoneSettingsCheck = {
    kind: 'group_change',
    ok: false,
    summary: 'Update these first',
    group: 'release',
    renames: { tags: 2, specs: 5 },
    clashes: [
      {
        kind: 'name_taken',
        message: 'release::q3 already exists',
        tags: [
          { id: 't-1', label: 'milestone::q3', milestone: 'ms-1' },
          { id: 't-2', label: 'release::q3', milestone: null },
        ],
        specs: [{ id: 's-1', handle: 'spec-4', title: 'Export', docType: 'spec', archived: false }],
        specCount: 1,
      },
      {
        // two_tags also names archived and non-Spec documents, after the live Specs.
        kind: 'two_tags',
        message: 'doc-9 would carry release::q3 and release::q4',
        tags: [
          { id: 't-2', label: 'release::q3', milestone: null },
          { id: 't-3', label: 'release::q4', milestone: null },
        ],
        specs: [{ id: 'd-9', handle: 'doc-9', title: 'Old notes', docType: 'document', archived: true }],
        specCount: 1,
      },
    ],
    clashCount: 2,
  };
  const MEMEX = {
    id: 'm-1',
    namespaceId: 'n-1',
    slug: 'main',
    name: 'Main',
    visibility: 'private',
    milestonesEnabled: true,
    milestoneTagGroup: 'milestone',
  };

  it('the dry run posts the snake_case field to the check route and returns the check', async () => {
    let f = mockFetch(200, { check: READY });
    expect(await checkMilestoneSettings('m-1', { milestonesEnabled: true })).toEqual(READY);
    expect(lastCall(f)).toMatchObject({ method: 'POST', body: { milestones_enabled: true } });
    expect(lastCall(f).url).toMatch(/\/memexes\/m-1\/milestone-settings\/check$/);

    // A clash is still a 200 on the dry run: check.ok says so, and the clashes come back whole.
    f = mockFetch(200, { check: CLASH });
    const check = await checkMilestoneSettings('m-1', { milestoneTagGroup: 'release' });
    expect(check).toEqual(CLASH);
    expect(lastCall(f).body).toEqual({ milestone_tag_group: 'release' });
  });

  it('apply PATCHes the Memex with the snake_case field and returns the Memex and the check', async () => {
    const applied = { memex: { ...MEMEX, milestoneTagGroup: 'release' }, check: { ...READY, kind: 'group_change' } };
    let f = mockFetch(200, applied);
    expect(await applyMilestoneSettings('m-1', { milestoneTagGroup: 'release' })).toEqual(applied);
    expect(lastCall(f)).toMatchObject({ method: 'PATCH', body: { milestone_tag_group: 'release' } });
    expect(lastCall(f).url).toMatch(/\/memexes\/m-1$/);

    f = mockFetch(200, { memex: { ...MEMEX, milestonesEnabled: false }, check: { ...READY, kind: 'switch_off' } });
    await applyMilestoneSettings('m-1', { milestonesEnabled: false });
    expect(lastCall(f).body).toEqual({ milestones_enabled: false });
  });

  it('a 409 clash refusal surfaces the check on MilestoneSettingsClashError', async () => {
    mockFetch(409, { error: 'Update these first', code: MILESTONE_SETTINGS_CLASH_CODE, check: CLASH });
    const err = await applyMilestoneSettings('m-1', { milestoneTagGroup: 'release' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MilestoneSettingsClashError);
    expect(err).toBeInstanceOf(ApiError);
    expect(isMilestoneSettingsClash(err)).toBe(true);
    expect((err as MilestoneSettingsClashError).status).toBe(409);
    expect((err as MilestoneSettingsClashError).code).toBe(MILESTONE_SETTINGS_CLASH_CODE);
    expect((err as MilestoneSettingsClashError).check).toEqual(CLASH);
    expect((err as Error).message).toBe('Update these first');

    // A concurrent tag change is a plain 409 conflict, not a clash: no check to show.
    mockFetch(409, { error: 'A tag changed while this was applied. Try again.', code: 'conflict' });
    const conflict = await applyMilestoneSettings('m-1', { milestoneTagGroup: 'release' }).catch((e: unknown) => e);
    expect(conflict).toBeInstanceOf(ApiError);
    expect(isMilestoneSettingsClash(conflict)).toBe(false);
    expect((conflict as ApiError).code).toBe('conflict');

    mockFetch(400, { error: 'Group cannot contain ::', code: 'validation_error' });
    const invalid = await checkMilestoneSettings('m-1', { milestoneTagGroup: 'a::b' }).catch((e: unknown) => e);
    expect(invalid).toBeInstanceOf(ApiError);
    expect((invalid as ApiError).status).toBe(400);
    expect((invalid as Error).message).toBe('Group cannot contain ::');
  });
});

describe('need sections (t-16)', () => {
  it('posts a chip or own section to the milestone sections route, and surfaces the refusal', async () => {
    tagAc(AC(15));
    let f = mockFetch(201, { id: 'sec-1', sectionType: 'problem', title: 'Problem space', content: 'x', seq: 1 });
    const created = await addMilestoneSection('ms-4', { sectionType: 'problem', title: 'Problem space', content: 'x' });
    expect(created).toMatchObject({ sectionType: 'problem' });
    expect(lastCall(f)).toMatchObject({
      method: 'POST',
      body: { sectionType: 'problem', title: 'Problem space', content: 'x' },
    });
    expect(lastCall(f).url).toMatch(/\/milestones\/ms-4\/sections$/);

    f = mockFetch(400, { error: 'ms-4 already has a "Problem space" section' });
    await expect(addMilestoneSection('ms-4', { sectionType: 'problem', title: 'Problem space', content: 'y' })).rejects.toThrow(
      'ms-4 already has a "Problem space" section',
    );
    f = mockFetch(404, { error: DISABLED, code: MILESTONES_DISABLED_CODE });
    await expect(addMilestoneSection('ms-4', { sectionType: 'custom', title: 'T', content: 'z' })).rejects.toBeInstanceOf(
      MilestonesDisabledError,
    );
    expect(f).toHaveBeenCalled();
  });
});
