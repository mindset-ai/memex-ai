// spec-616 t-15 (dec-5, ac-14): `make affected` narrows to the test FILES a diff can
// reach, and every safety net widens. Each net has a test that goes red without it.
//
// The graph is a fixture: the IO half (vitest's static import walk) is exercised by
// running the tool, not here. What is pinned is the selection rule, because a rule
// that narrows one file too far is read by an agent as "nothing else to run".
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';
import { NARROWABLE, narrowPackage, readsUi, refinePlan } from '../../../scripts/ci/affected-files.mjs';
import { planFor } from '../../../scripts/ci/affected-tests.mjs';

// Today's commands come from the real directory rules, never a hand-written list: a
// fixture list planFor never produces once let a regression-guard gap pass here.
const todayFor = (file: string) => planFor([file]).commands;

const AC = 'mindset-prod/memex-building-itself/specs/spec-616/acs/ac-14';

const UI = NARROWABLE.find((p) => p.pkg === '@memex/ui')!;
const SERVER = NARROWABLE.find((p) => p.pkg === '@memex/server')!;

type Test = { file: string; deps: string[]; readsFs?: boolean };
const graph = (tests: Test[], setupReach: string[] = []) => ({
  tests: tests.map((t) => ({ readsFs: false, ...t })),
  setupReach,
});

// Ten ui tests: a.test reaches theme.ts, b.test reaches both, the rest reach neither.
const uiGraph = graph([
  { file: 'packages/ui/src/a.test.ts', deps: ['packages/ui/src/theme.ts'] },
  { file: 'packages/ui/src/b.test.ts', deps: ['packages/ui/src/theme.ts', 'packages/ui/src/util.ts'] },
  ...Array.from({ length: 8 }, (_, i) => ({ file: `packages/ui/src/other${i}.test.ts`, deps: ['packages/ui/src/other.ts'] })),
]);

describe('narrowPackage: per-file selection', () => {
  it('selects only the test files whose graph reaches the changed module', () => {
    tagAc(AC);
    const out = narrowPackage(UI, ['packages/ui/src/theme.ts'], uiGraph, ['make test-ui']);
    expect(out.mode).toBe('per-file');
    expect(out.files).toEqual(['packages/ui/src/a.test.ts', 'packages/ui/src/b.test.ts']);
  });

  it('a changed test file selects itself', () => {
    tagAc(AC);
    const out = narrowPackage(UI, ['packages/ui/src/other3.test.ts'], uiGraph, ['make test-ui']);
    expect(out.files).toEqual(['packages/ui/src/other3.test.ts']);
  });
});

describe('narrowPackage: every net widens', () => {
  it('net 1: a test that imports node:fs runs whatever its graph says', () => {
    tagAc(AC);
    const g = graph([
      ...uiGraph.tests,
      { file: 'packages/ui/src/reads-source.test.ts', deps: ['node:fs'], readsFs: true },
    ]);
    const out = narrowPackage(UI, ['packages/ui/src/theme.ts'], g, ['make test-ui']);
    expect(out.files).toContain('packages/ui/src/reads-source.test.ts');
  });

  // In both net-2 cases one test's graph DOES hold the path, so without the net the
  // tier would pick that one test instead of falling through to net 4.
  it('net 2: a changed non-module path runs the package whole', () => {
    tagAc(AC);
    const g = graph([...uiGraph.tests, { file: 'packages/ui/src/styled.test.ts', deps: ['packages/ui/src/styles/app.css'] }]);
    const out = narrowPackage(UI, ['packages/ui/src/styles/app.css'], g, ['make test-ui']);
    expect(out.mode).toBe('whole');
    expect(out.commands).toEqual(['make test-ui']);
  });

  it('net 2: a changed vitest config runs the package whole', () => {
    tagAc(AC);
    const g = graph([...uiGraph.tests, { file: 'packages/ui/src/config.test.ts', deps: ['packages/ui/vitest.config.ts'] }]);
    const out = narrowPackage(UI, ['packages/ui/vitest.config.ts'], g, ['make test-ui']);
    expect(out.mode).toBe('whole');
  });

  it('net 2: a module reached from setupFiles or globalSetup runs the package whole', () => {
    tagAc(AC);
    // The fixture's util module is reached by b.test's graph too, so per-file alone
    // would pick b.test and skip every test whose behaviour the setup file shapes.
    const g = graph(uiGraph.tests, ['packages/ui/src/test/setup.ts', 'packages/ui/src/util.ts']);
    const out = narrowPackage(UI, ['packages/ui/src/util.ts'], g, ['make test-ui']);
    expect(out.mode).toBe('whole');
    expect(out.reason).toMatch(/setup/);
  });

  it('net 4: a changed module no test reaches runs the package whole, never nothing', () => {
    tagAc(AC);
    const out = narrowPackage(UI, ['packages/ui/src/main.tsx'], uiGraph, ['make test-ui']);
    expect(out.mode).toBe('whole');
    expect(out.commands).toEqual(['make test-ui']);
  });
});

describe('narrowPackage: never slower than today', () => {
  const serverGraph = graph([
    { file: 'packages/server/src/services/x.integration.test.ts', deps: ['packages/server/src/services/x.ts'] },
    { file: 'packages/server/src/routes/x.api.test.ts', deps: ['packages/server/src/services/x.ts'] },
    { file: 'packages/server/src/lib/y.test.ts', deps: ['packages/server/src/lib/y.ts'] },
    { file: 'packages/server/src/lib/z.test.ts', deps: ['packages/server/src/lib/z.ts'] },
    { file: 'packages/server/src/__regression__/g.regression.test.ts', deps: [] },
  ]);

  it('keeps today\'s commands when the per-file set is not smaller', () => {
    tagAc(AC);
    // today: integration (1) + regression (1) = 2 files; per-file: 2 reached + regression = 3.
    const today = todayFor('packages/server/src/services/x.ts');
    expect(today).toEqual(['make test-integration', 'make test-regression']);
    const out = narrowPackage(SERVER, ['packages/server/src/services/x.ts'], serverGraph, today);
    expect(out.mode).toBe('today');
    expect(out.commands).toEqual(today);
  });

  it('a generic server edit narrows and still runs every regression guard', () => {
    tagAc(AC);
    // planFor answers `make test-server` alone here; the guards live inside that suite.
    const today = todayFor('packages/server/src/lib/y.ts');
    expect(today).toEqual(['make test-server']);
    const out = narrowPackage(SERVER, ['packages/server/src/lib/y.ts'], serverGraph, today);
    expect(out.mode).toBe('per-file');
    expect(out.files).toEqual([
      'packages/server/src/__regression__/g.regression.test.ts',
      'packages/server/src/lib/y.test.ts',
    ]);
  });

  it('keeps today\'s commands when one of them cannot be priced', () => {
    tagAc(AC);
    const out = narrowPackage(SERVER, ['packages/server/src/lib/y.ts'], serverGraph, [...todayFor('packages/server/src/lib/y.ts'), 'make something-new']);
    expect(out.mode).toBe('today');
  });
});

describe('readsUi: which server guards a ui edit can break', () => {
  it('recognises every spelling of a ui path this repo uses', () => {
    tagAc(AC);
    expect(readsUi("readFileSync('packages/ui/src/App.tsx')")).toBe(true);
    expect(readsUi("join(SRC, '..', '..', 'ui', 'src')")).toBe(true);
    expect(readsUi('join(REPO_ROOT, "packages", "ui", "deploy.sh")')).toBe(true);
    expect(readsUi("import x from '../ui/thing'")).toBe(true);
    expect(readsUi("const built = 'guide'")).toBe(false);
  });
});

describe('refinePlan', () => {
  const plan = { full: false, reason: 'narrowed', commands: ['make test-ui'], matched: [], unmatched: [] };

  it('always appends make check, and a ui-only edit runs the regression guards that read ui', () => {
    tagAc(AC);
    const out = refinePlan(plan, ['packages/ui/src/theme.ts'], {
      graphs: { '@memex/ui': uiGraph },
      uiGuards: ['packages/server/src/__regression__/reads-ui.regression.test.ts'],
    });
    expect(out.commands[0]).toBe('make check');
    expect(out.commands.some((c: string) => c.includes('reads-ui.regression.test.ts'))).toBe(true);
    expect(out.packages[0]).toMatchObject({ pkg: '@memex/ui', mode: 'per-file' });
  });

  it('a full plan, or --whole, is returned unchanged', () => {
    tagAc(AC);
    const full = { ...plan, full: true };
    expect(refinePlan(full, ['x'], { graphs: {}, uiGuards: [] })).toBe(full);
    expect(refinePlan(plan, ['packages/ui/src/theme.ts'], { graphs: { '@memex/ui': uiGraph }, uiGuards: [], whole: true })).toBe(plan);
  });

  it('a package whose graph could not be built keeps today\'s commands', () => {
    tagAc(AC);
    const out = refinePlan(plan, ['packages/ui/src/theme.ts'], { graphs: {}, uiGuards: [] });
    expect(out.commands).toContain('make test-ui');
    expect(out.packages[0].mode).toBe('today');
  });
});
