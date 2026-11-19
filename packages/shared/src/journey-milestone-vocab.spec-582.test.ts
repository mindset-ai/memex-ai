// spec-582 t-3 (ac-8): the fixture test for `check-journey-milestone-vocab`.
//
// "milestone" now means a delivery Milestone; the onboarding journey says
// journeyMilestone. The guard is proven against inline fixtures FIRST: a scan
// proven only against the real tree is indistinguishable from a scan that searches
// nothing. Every failing form below must fail it, every named exception must pass,
// and so must code that is about delivery milestones.
//
// The repo-scan twin (spec-582 t-6, ac-1 / ac-4, at the end of this file) runs the
// same scan over `git ls-files packages` and must find zero violations. It is the
// lane CI runs: `make check` runs in no CI job.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';
import {
  JOURNEY_KEYS,
  isJourneyPath,
  readRepoFiles,
  scan,
  summarize,
} from '../../../scripts/ci/check-journey-milestone-vocab.mjs';

const AC_1 = 'mindset-prod/memex-building-itself/specs/spec-582/acs/ac-1';
const AC_4 = 'mindset-prod/memex-building-itself/specs/spec-582/acs/ac-4';
const AC_8 = 'mindset-prod/memex-building-itself/specs/spec-582/acs/ac-8';
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** A path outside every journey path: only the repo-wide rule applies here. */
const ELSEWHERE = 'packages/ui/src/components/GettingStartedCard.tsx';
/** A path inside the journey paths: the bare word itself is banned here. */
const JOURNEY = 'packages/ui/src/journeys/landing.ts';

const one = (path: string, text: string) => scan([{ path, text }]);

describe('journey-specific forms fail anywhere in the repo (spec-582 ac-4 rule 1)', () => {
  it.each([
    ['dotted', 'const done = s.milestones.hasSpec;', 'journeyMilestones.hasSpec'],
    ['optional chain', 'const on = s.milestones?.mcpConnected;', 'journeyMilestones?.mcpConnected'],
    ['non-null', 'const ac = s.milestones!.hasAc;', 'journeyMilestones!.hasAc'],
    ['single-quoted bracket', "const done = s.milestones['hasSpec'];", "journeyMilestones['hasSpec']"],
    ['double-quoted bracket', 'const ok = s.milestones["acVerified"];', 'journeyMilestones["acVerified"]'],
    ['optional bracket', "const ok = s.milestones?.['planGrounded'];", "journeyMilestones?.['planGrounded']"],
  ])('%s access outside the journey paths', (_form, code, suggestion) => {
    tagAc(AC_8);
    const violations = one(ELSEWHERE, `import x from 'y';\n${code}\n`);
    expect(violations).toEqual([
      expect.objectContaining({ path: ELSEWHERE, line: 2, rule: 'journey-key', suggestion }),
    ]);
  });

  it.each(JOURNEY_KEYS.map((key) => [key]))('every journey key is guarded: milestones.%s', (key) => {
    tagAc(AC_8);
    expect(one(ELSEWHERE, `if (state.milestones.${key}) go();`)).toEqual([
      expect.objectContaining({ line: 1, rule: 'journey-key', suggestion: `journeyMilestones.${key}` }),
    ]);
  });

  it('the eight journey keys are exactly the spec-305 signals', () => {
    tagAc(AC_8);
    expect([...JOURNEY_KEYS].sort()).toEqual(
      [
        'acVerified',
        'hasAc',
        'hasResolvedDecision',
        'hasSpec',
        'identityConfirmed',
        'mcpConnected',
        'mcpToolCalled',
        'planGrounded',
      ].sort(),
    );
  });

  it('a multi-line chain is one violation, on the line `milestones` starts', () => {
    tagAc(AC_8);
    const violations = one(ELSEWHERE, ['const a = 1;', 'const done = state.milestones', '  .hasSpec;'].join('\n'));
    expect(violations).toEqual([
      expect.objectContaining({ line: 2, found: 'milestones.hasSpec', suggestion: 'journeyMilestones.hasSpec' }),
    ]);
  });

  it('a delivery-style `milestones.hasSpec` in a non-journey path still fails: the journey keys are journey-only', () => {
    tagAc(AC_8);
    const path = 'packages/server/src/services/milestones/x.ts';
    expect(isJourneyPath(path)).toBe(false);
    expect(one(path, 'return memex.milestones.hasSpec;')).toEqual([
      expect.objectContaining({ path, rule: 'journey-key' }),
    ]);
  });

  it.each([
    [
      'a mock key nesting a journey key',
      'packages/ui/src/App.spec-146.test.tsx',
      'getCachedJourneyState.mockReturnValue({ milestones: { identityConfirmed: true, hasSpec: true } });',
    ],
    [
      'a mock key across lines',
      'packages/ui/src/App.spec-146.test.tsx',
      'const s = {\n  milestones:\n    {\n      mcpConnected: true,\n    },\n};',
    ],
    ['a quoted JSON fixture key', 'packages/ui/e2e/helpers/fixtures.ts', 'const body = { "milestones": { "hasSpec": true } };'],
    [
      'a Record<string, boolean> key',
      'packages/ui/src/components/GettingStartedCard.test.tsx',
      'value: null as null | { milestones: Record<string, boolean> },',
    ],
    [
      'a Record<string, boolean> parameter',
      'packages/ui/src/components/GettingStartedCard.test.tsx',
      'function seedCache(milestones: Record<string, boolean>) {}',
    ],
  ])('%s fails outside the journey paths', (_form, path, code) => {
    tagAc(AC_8);
    expect(isJourneyPath(path)).toBe(false);
    const text = `import x from 'y';\n${code}\n`;
    const violations = one(path, text);
    // Reported on the line the `milestones` key starts.
    const line = text.slice(0, text.search(/["']?milestones/)).split('\n').length;
    expect(violations).toEqual([expect.objectContaining({ path, line, rule: 'journey-key' })]);
    expect(violations[0].suggestion).toMatch(/^["']?journeyMilestones/);
  });

  it.each([
    ['a list of delivery milestones', 'const memex = { milestones: [ms1, ms2] };'],
    ['a delivery milestone object', "const m = { milestones: { title: 'Q4 launch', progress: 0.4 } };"],
    ['a delivery count map', 'const counts: { milestones: Record<string, number> } = { milestones: {} };'],
  ])('%s in a key passes', (_form, code) => {
    tagAc(AC_8);
    expect(one('packages/ui/src/App.spec-146.test.tsx', code)).toEqual([]);
  });

  it.each([
    ['getUserMilestones', 'const m = await getUserMilestones(userId);', 'getUserJourneyMilestones'],
    ['collectUserMilestones', 'return collectUserMilestones(conn, userId);', 'collectUserJourneyMilestones'],
    ['milestoneStepIds', 'const ids = journey.milestoneStepIds;', 'journeyMilestoneStepIds'],
    ['ONBOARDING_MILESTONE_STEP_IDS', 'export const ONBOARDING_MILESTONE_STEP_IDS = [];', 'ONBOARDING_JOURNEY_MILESTONE_STEP_IDS'],
    ['X_MILESTONE_STEP_IDS', 'const X_MILESTONE_STEP_IDS = new Set();', 'X_JOURNEY_MILESTONE_STEP_IDS'],
  ])('the identifier %s is banned outside the journey paths too', (found, code, suggestion) => {
    tagAc(AC_8);
    expect(one('packages/server/src/services/activation-cohort.ts', code)).toEqual([
      expect.objectContaining({ found, suggestion, rule: 'identifier' }),
    ]);
  });
});

describe('any bare milestone fails under the journey paths (spec-582 ac-4 rule 2)', () => {
  it.each([
    ['plain destructuring', 'const { milestones } = state;', 'journeyMilestones'],
    ['renamed destructuring', 'const { milestones: m } = state;', 'journeyMilestones'],
    ['a parameter', 'export function stepFor(milestones: JourneyMilestones) {}', 'journeyMilestones'],
    ['a line comment', '// the identity milestone is the one captured signal', 'journeyMilestone'],
    ['a block comment', '/* every Milestone here is derived */', 'JourneyMilestone'],
    ['upper case', 'const MILESTONE = 1;', 'JOURNEY_MILESTONE'],
  ])('%s', (_form, code, suggestion) => {
    tagAc(AC_8);
    expect(one(JOURNEY, `const a = 1;\n${code}\n`)).toEqual([
      expect.objectContaining({ path: JOURNEY, line: 2, rule: 'journey-path', suggestion }),
    ]);
  });

  it('a mock object key in a journey-path test fails, once', () => {
    tagAc(AC_8);
    const path = 'packages/ui/src/pages/HomeCanvas.spec-999.test.tsx';
    const mock = "vi.mocked(fetchJourneyStateApi).mockResolvedValue({ milestones: { hasSpec: true } });";
    expect(one(path, mock)).toEqual([expect.objectContaining({ path, line: 1 })]);
    // Any other journey-path mock key is still the bare word.
    expect(one(path, 'const s = { milestones: base };')).toEqual([
      expect.objectContaining({ rule: 'journey-path', found: 'milestones' }),
    ]);
  });

  it.each([
    'packages/ui/src/journeys/onboarding/steps.tsx',
    'packages/ui/src/onboarding/ExploreCompanionMount.tsx',
    'packages/ui/src/components/home/SeeGreenStep.tsx',
    'packages/ui/src/hooks/useMcpToolCalled.ts',
    'packages/ui/src/pages/HomeCanvas.tsx',
    'packages/ui/src/pages/HomeCanvas.spec-372.test.tsx',
    'packages/server/src/journeys/onboarding.ts',
    'packages/server/src/services/journey-state.ts',
    'packages/server/src/services/journey-state.spec-337.test.ts',
    'packages/server/src/routes/journey.ts',
    'packages/server/src/routes/journey.api.test.ts',
  ])('a bare milestone in a comment fails in %s', (path) => {
    tagAc(AC_8);
    expect(isJourneyPath(path)).toBe(true);
    expect(one(path, '// flips the hasSpec milestone')).toEqual([
      expect.objectContaining({ path, line: 1, rule: 'journey-path' }),
    ]);
  });

  it('a journey-key access in a journey path is reported once, not once per rule', () => {
    tagAc(AC_8);
    expect(one(JOURNEY, 'if (s.milestones.hasSpec) go();')).toEqual([
      expect.objectContaining({ rule: 'journey-key' }),
    ]);
  });

  it('the report names path:line and the suggested spelling', () => {
    tagAc(AC_8);
    const report = summarize(one(JOURNEY, 'a();\nconst { milestones } = state;'));
    expect(report).toContain(`${JOURNEY}:2: \`milestones\` → \`journeyMilestones\``);
    expect(summarize([])).toContain('✓');
  });
});

describe('the named exceptions pass (spec-582 ac-8)', () => {
  it('the two dec-1 wire-field literals in routes/journey.ts, with their boundary comments', () => {
    tagAc(AC_8);
    const route = [
      "router.get('/me/journey-state', async (c) => {",
      '  if (preview) {',
      '    return c.json({',
      '      // Wire field name kept for open tabs on the old bundle (spec-582 dec-1).',
      '      milestones: state.journeyMilestones,',
      '      currentStepId,',
      '    });',
      '  }',
      '  return c.json({',
      '    milestones: state.journeyMilestones, // wire name stays (spec-582 dec-1)',
      '    canPreview,',
      '  });',
      '});',
    ].join('\n');
    expect(one('packages/server/src/routes/journey.ts', route)).toEqual([]);
  });

  it('the wire-field exception is that pattern in that file, nothing wider', () => {
    tagAc(AC_8);
    // The old literal is not the exception: it still reads the renamed-away field.
    expect(one('packages/server/src/routes/journey.ts', '    milestones: state.milestones,')).toHaveLength(2);
    // The same boundary line in another journey-path file is not exempt.
    expect(one('packages/server/src/routes/journey-extra.ts', '    milestones: state.journeyMilestones,')).toHaveLength(1);
    // A boundary comment that cites no decision is not exempt.
    expect(one('packages/server/src/routes/journey.ts', '// the wire milestones')).toHaveLength(1);
  });

  it('the JourneyStateWire field and its mapping in ui/src/api/journey.ts', () => {
    tagAc(AC_8);
    const client = [
      '/** The exact server response. The wire field stays `milestones` (spec-582 dec-1). */',
      'interface JourneyStateWire {',
      '  milestones: JourneyMilestones;',
      '  currentStepId: string | null;',
      '}',
      'function toJourneyState({ milestones, ...rest }: JourneyStateWire): JourneyState {',
      '  return { ...rest, journeyMilestones: milestones };',
      '}',
      'const viaField = { journeyMilestones: wire.milestones };',
    ].join('\n');
    expect(one('packages/ui/src/api/journey.ts', client)).toEqual([]);
  });

  it('the wire-contract assertions in routes/journey.api.test.ts', () => {
    tagAc(AC_8);
    const api = [
      '    const { body } = await state(user.id);',
      '    expect(body.milestones).toEqual({',
      '      identityConfirmed: false,',
      '    });',
      '    expect((await state(user.id)).body.milestones.identityConfirmed).toBe(false);',
      '    expect(body.milestones.hasSpec).toBe(true);',
      '    expect(res.body?.milestones["planGrounded"]).toBe(true); // the wire milestones',
    ].join('\n');
    expect(one('packages/server/src/routes/journey.api.test.ts', api)).toEqual([]);
  });

  it('journey.api.test.ts comments and test titles stay under the bare-word rule', () => {
    tagAc(AC_8);
    const path = 'packages/server/src/routes/journey.api.test.ts';
    expect(one(path, "// ac-3 — the step is derived from the user's real milestones")).toEqual([
      expect.objectContaining({ path, line: 1, rule: 'journey-path' }),
    ]);
    expect(one(path, 'it("starts at the identity step, all milestones false", async () => {});')).toEqual([
      expect.objectContaining({ path, line: 1, rule: 'journey-path' }),
    ]);
    // The exemption is that file only: the same read elsewhere is the old field.
    expect(one('packages/server/src/services/journey-state.spec-337.test.ts', 'expect(body.milestones.hasSpec);')).toHaveLength(1);
  });

  it('the wire fixtures in ui/src/api/journey.spec-582.test.ts', () => {
    tagAc(AC_8);
    const wire = [
      'const WIRE = { milestones: { hasSpec: true, mcpConnected: false }, currentStepId: null };',
      'const QUOTED = { "milestones": { "acVerified": true } };',
      "expect(state).not.toHaveProperty('milestones');",
      'expect(body).toHaveProperty("milestones");',
    ].join('\n');
    expect(one('packages/ui/src/api/journey.spec-582.test.ts', wire)).toEqual([]);
  });

  it('the UI wire-fixture exception is narrow: that file, and only the wire forms', () => {
    tagAc(AC_8);
    const fixture = 'const WIRE = { milestones: { hasSpec: true } };';
    // A journey-key READ in the same file still fails.
    expect(one('packages/ui/src/api/journey.spec-582.test.ts', 'if (s.milestones.hasSpec) go();')).toHaveLength(1);
    // The same fixture in another test file still fails.
    expect(one('packages/ui/src/api/journey.spec-337.test.ts', fixture)).toHaveLength(1);
  });

  it.each([
    ['the comms key',"const KEY = 'activation.verified_milestone';"],
    ['the previewer template id', "{ id: 'activation-verified-milestone' }"],
    ['the send function', 'void fireVerifiedMilestoneForUser(userId);'],
    ['the builder and its input', 'buildVerifiedMilestoneEmail(input as VerifiedMilestoneEmailInput);'],
    ['the file name', "import { x } from './email/verified-milestone-send.js';"],
    ['prose', '// sends the verified milestone email once'],
  ])('the spec-453 email family: %s, even under a journey path', (_what, code) => {
    tagAc(AC_8);
    expect(one('packages/server/src/services/journey-state.ts', code)).toEqual([]);
  });

  it('every file under services/email/ is excluded', () => {
    tagAc(AC_8);
    const path = 'packages/server/src/services/email/send-conditions.ts';
    expect(one(path, '// the milestone email reads milestones.acVerified')).toEqual([]);
  });

  it.each([
    ['the seed (camelCase)', 'packages/server/src/db/seed-experiments.ts', 'outcomeRule: { milestone: "hasSpec", window_days: 7, winner: "B" },'],
    ['stored JSON (snake_case)', 'packages/server/src/services/journey-state.ts', 'const rule = { outcome_rule: { "milestone": "hasSpec" } };'],
    ['a typed rule under a journey path', 'packages/server/src/journeys/onboarding.ts', "type R = { outcomeRule: { milestone: 'hasSpec' } };"],
  ])('the experiments.outcome_rule JSON: %s', (_what, path, code) => {
    tagAc(AC_8);
    expect(one(path, code)).toEqual([]);
  });

  it.each([
    ['a migration, comments included', 'packages/server/drizzle/0125_spec453_first_ac_verified.sql', '-- reads milestones.hasSpec; the milestone email'],
    ['the usage-events registry', 'packages/shared/src/usage-events-registry.ts', "description: 'the dec-5 milestone, milestones.mcpToolCalled'"],
    ['EVENT-STANDARD', 'packages/shared/EVENT-STANDARD.md', '`milestones.mcpToolCalled` at landing'],
    ['the guard itself', 'scripts/ci/check-journey-milestone-vocab.mjs', 'const x = s.milestones.hasSpec; getUserMilestones();'],
    ['the guard types', 'scripts/ci/check-journey-milestone-vocab.d.mts', '// milestones.hasSpec'],
    ['this test', 'packages/shared/src/journey-milestone-vocab.spec-582.test.ts', "one(JOURNEY, 'const { milestones } = s; s.milestones.hasSpec;')"],
  ])('excluded by path: %s', (_what, path, code) => {
    tagAc(AC_8);
    expect(one(path, code)).toEqual([]);
  });
});

describe('delivery-milestone code and the renamed spelling pass (spec-582 ac-4)', () => {
  it('a plausible delivery-milestone service', () => {
    tagAc(AC_8);
    const delivery = [
      "import { getMilestone } from './repository.js';",
      'export async function load(ref: string) {',
      '  const milestone = await getMilestone(ref);',
      '  const milestones = await listMilestones(milestone.memexId);',
      '  return { milestone, milestones: milestones.map((m) => m.title), progress: milestone.progress };',
      '}',
    ].join('\n');
    expect(one('packages/server/src/services/milestones/x.ts', delivery)).toEqual([]);
  });

  it('a delivery-milestone UI page outside the journey paths', () => {
    tagAc(AC_8);
    const page = 'export function MilestonesPage() {\n  const { milestones } = useMilestones();\n  return milestones.length;\n}';
    expect(one('packages/ui/src/pages/MilestonesPage.tsx', page)).toEqual([]);
  });

  it('the journeyMilestone spelling passes under every rule', () => {
    tagAc(AC_8);
    const renamed = [
      '// the identity journeyMilestone is the one captured signal',
      'const { journeyMilestones } = state;',
      'if (state.journeyMilestones?.hasSpec && s.journeyMilestones["acVerified"]) go();',
      'const m = await getUserJourneyMilestones(userId);',
      'collectUserJourneyMilestones(conn, userId);',
      'const ids = journey.journeyMilestoneStepIds;',
      'export const ONBOARDING_JOURNEY_MILESTONE_STEP_IDS = [];',
      'type T = JourneyMilestone | JourneyMilestones;',
    ].join('\n');
    expect(one(JOURNEY, renamed)).toEqual([]);
    expect(one('packages/server/src/services/journey-state.ts', renamed)).toEqual([]);
  });
});

describe('the real tree (spec-582 t-6): the twin of `make check-journey-milestone-vocab`', () => {
  it('`git ls-files packages` carries no journey-sense bare milestone', () => {
    tagAc(AC_1);
    tagAc(AC_4);
    const files = readRepoFiles(REPO_ROOT);
    // Non-vacuous: the scan read the tree, and the renamed journey code is in it.
    expect(files.length).toBeGreaterThan(1000);
    const journeyState = files.find((f) => f.path === 'packages/server/src/services/journey-state.ts');
    expect(journeyState?.text).toContain('journeyMilestones');

    const violations = scan(files);
    expect(violations, summarize(violations)).toEqual([]);
  }, 60_000);

  it('the real journey code goes red if the rename is undone (the twin is not blind)', () => {
    tagAc(AC_4);
    const files = readRepoFiles(REPO_ROOT).filter((f) =>
      [
        'packages/server/src/services/journey-state.ts',
        'packages/ui/src/journeys/landing.ts',
        // spec-634 issue-6 took the journey read out of the Getting started card,
        // which spec-634 issue-9 then removed.
        'packages/ui/src/desktop/mcpStatus.ts',
      ].includes(f.path),
    );
    expect(files).toHaveLength(3);
    const reverted = files.map((f) => ({
      path: f.path,
      text: f.text.replace(/journeyMilestones/g, 'milestones').replace(/getUserJourneyMilestones/g, 'getUserMilestones'),
    }));
    const flagged = new Set(scan(reverted).map((v) => v.path));
    expect([...flagged].sort()).toEqual(files.map((f) => f.path).sort());
  }, 60_000);

  it('`make check` runs the guard', () => {
    tagAc(AC_4);
    const makefile = readFileSync(join(REPO_ROOT, 'Makefile'), 'utf8');
    expect(makefile).toMatch(/^check:.*\bcheck-journey-milestone-vocab\b/m);
    expect(makefile).toMatch(/^check-journey-milestone-vocab:\r?\n\tnode scripts\/ci\/check-journey-milestone-vocab\.mjs\r?$/m);
  });
});
