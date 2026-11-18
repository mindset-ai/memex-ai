// spec-582 t-6: what the journeyMilestone rename deliberately did NOT touch (ac-3),
// and that it stays fair-code core (ac-7).
//
// Two kinds of test live here:
// - PERMANENT assertions over the tree (the persisted names are still spelled the
//   old way; no migration carries the new spelling; the files this Spec added carry
//   no `.ee` marker). These hold on every branch, for good.
// - BRANCH assertions over `git diff` against origin/develop. They only mean
//   something on spec-582's own branch, so they run only when the diff IS that
//   branch's (it adds the vocabulary guard) and git can resolve the base ref.
//   Anywhere else (a shallow CI checkout with no origin/develop, no git, or any
//   later branch) they skip at runtime rather than pass: a skipped test emits no
//   AC evidence, so nothing here can report green without having looked. Running
//   them on a later branch would be wrong, not just vacuous: a future Spec may
//   rightly add a migration or an `.ee` file.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';

const AC_3 = 'mindset-prod/memex-building-itself/specs/spec-582/acs/ac-3';
const AC_7 = 'mindset-prod/memex-building-itself/specs/spec-582/acs/ac-7';
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BASE = 'origin/develop';
const GUARD = 'scripts/ci/check-journey-milestone-vocab.mjs';

/** Every file spec-582 added (it renamed none). Checked to exist, so the list cannot rot silently. */
const SPEC_582_ADDED = [
  GUARD,
  'scripts/ci/check-journey-milestone-vocab.d.mts',
  'packages/shared/src/journey-milestone-vocab.spec-582.test.ts',
  'packages/shared/src/journey-milestone-rename.spec-582.test.ts',
  'packages/ui/src/api/journey.spec-582.test.ts',
];

/** The licence marker: `.ee.` in a filename, or `.ee` as a directory name. */
const EE_MARKER = /(^|\/)[^/]*\.ee(\.[^/]*)?(\/|$)/;

const read = (path: string) => readFileSync(join(REPO_ROOT, path), 'utf8');

function git(args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

/** The merge base with origin/develop, or why the branch assertions cannot run here. */
function spec582Base(): { base: string } | { skip: string } {
  const base = git(['merge-base', BASE, 'HEAD'])?.trim();
  if (!base) return { skip: `git or ${BASE} unavailable (e.g. a shallow CI checkout)` };
  const added = git(['diff', '--name-only', '--diff-filter=A', `${base}...HEAD`]) ?? '';
  if (!added.split('\n').includes(GUARD)) {
    return { skip: `this branch's diff against ${BASE} is not spec-582's (it does not add ${GUARD})` };
  }
  return { base };
}

describe('persisted and external names are untouched (spec-582 ac-3)', () => {
  it.each([
    ['the comms key, which keys rows already in comms_log', 'packages/server/src/services/email/templates.ts', 'activation.verified_milestone'],
    ['the experiments outcome_rule JSON, read by the verdict sweep', 'packages/server/src/db/seed-experiments.ts', 'outcomeRule: { milestone:'],
    ['the /api/me/journey-state wire field (dec-1)', 'packages/server/src/routes/journey.ts', 'milestones: state.journeyMilestones'],
  ])('%s', (_what, path, verbatim) => {
    tagAc(AC_3);
    expect(read(path)).toContain(verbatim);
  });

  it('the wire field is kept on BOTH response branches (preview and plain)', () => {
    tagAc(AC_3);
    expect(read('packages/server/src/routes/journey.ts').split('milestones: state.journeyMilestones')).toHaveLength(3);
  });

  it('no migration carries the journeyMilestone spelling: the rename never reached the database', () => {
    tagAc(AC_3);
    const migrations = (git(['ls-files', 'packages/server/drizzle']) ?? '').split('\n').filter(Boolean);
    expect(migrations.length).toBeGreaterThan(100);
    // spec-632's user_journey_milestones table is new and records activation rungs. It is not
    // the renamed onboarding field, so its name alone does not count.
    const renamed = migrations.filter((path) =>
      /journey_?milestone/i.test(read(path).replaceAll('user_journey_milestones', '')),
    );
    expect(renamed).toEqual([]);
  });

  it('no file under packages/server/drizzle differs from origin/develop on this branch', (ctx) => {
    const found = spec582Base();
    if ('skip' in found) return ctx.skip(found.skip);
    tagAc(AC_3);
    // Against the merge base, working tree included: committed and uncommitted changes alike.
    const changed = git(['diff', '--name-only', found.base, '--', 'packages/server/drizzle']);
    expect(changed).not.toBeNull();
    expect(changed!.trim()).toBe('');
  });
});

describe('the rename stays fair-code core (spec-582 ac-7, dec-2)', () => {
  it('the marker pattern recognises both forms and nothing else', () => {
    tagAc(AC_7);
    expect(EE_MARKER.test('packages/server/src/services/.ee/billing.ts')).toBe(true);
    expect(EE_MARKER.test('packages/ui/src/components/Seats.ee.tsx')).toBe(true);
    expect(EE_MARKER.test('packages/server/src/services/journey-state.ts')).toBe(false);
    expect(EE_MARKER.test('packages/server/src/services/fee.ts')).toBe(false);
    expect(EE_MARKER.test('scripts/ci/check-journey-milestone-vocab.mjs')).toBe(false);
  });

  it('every file this Spec added exists and carries no .ee marker, the guard included', () => {
    tagAc(AC_7);
    for (const path of SPEC_582_ADDED) {
      expect(existsSync(join(REPO_ROOT, path)), path).toBe(true);
      expect(EE_MARKER.test(path), path).toBe(false);
    }
  });

  it('no path this branch adds or renames (git diff --name-status origin/develop...HEAD) carries a .ee marker', (ctx) => {
    const found = spec582Base();
    if ('skip' in found) return ctx.skip(found.skip);
    tagAc(AC_7);
    const status = git(['diff', '--name-status', `${BASE}...HEAD`]);
    expect(status).not.toBeNull();
    // `A\tpath` for an addition; `R<score>\told\tnew` for a rename (the new path is last).
    const introduced = status!
      .split('\n')
      .map((line) => line.split('\t'))
      .filter(([code]) => code?.startsWith('A') || code?.startsWith('R'))
      .map((cols) => cols[cols.length - 1]!.replace(/\\/g, '/'));
    expect(introduced).toContain(GUARD);
    expect(introduced.filter((path) => EE_MARKER.test(path))).toEqual([]);
  });
});
