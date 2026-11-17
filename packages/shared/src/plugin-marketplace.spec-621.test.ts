// spec-621: the two scripts behind the public mindset-ai/memex-plugins marketplace.
//
// - scripts/build-plugin-marketplace.sh builds the public tree from an explicit file
//   list and refuses symlinks (ac-8). Whatever it writes is pushed to a PUBLIC repo,
//   so the file set is asserted exactly, not "contains".
// - scripts/ci/check-plugin-version-bump.mjs fails a PR that changes the plugin
//   without raising its version (ac-9); Claude Code only updates on a version change.
// - No file spec-621 added carries the EE licence marker (ac-11).
//
// Each script runs as CI runs it: a real process, against a throwaway git repo for
// the cases the real tree can't show (a symlink, a missing bump).
import { tagAc } from '@memex-ai-ac/vitest';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-621/acs/ac-${n}`;
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BUILD_SCRIPT = join(REPO_ROOT, 'scripts', 'build-plugin-marketplace.sh');
const BUMP_SCRIPT = join(REPO_ROOT, 'scripts', 'ci', 'check-plugin-version-bump.mjs');
const MANIFEST = 'packages/cli/plugin/.claude-plugin/plugin.json';
const DIR_MANIFEST = 'packages/cli/directory-plugin/.claude-plugin/plugin.json';

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' && dir === root) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else out.push(relative(root, path));
    }
  };
  walk(root);
  return out.sort();
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
}

function git(cwd: string, ...args: string[]): string {
  const res = spawnSync(
    'git',
    ['-c', 'user.name=spec-621', '-c', 'user.email=spec-621@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8' },
  );
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout;
}

function run(cmd: string, args: string[], cwd: string) {
  return spawnSync(cmd, args, { cwd, encoding: 'utf8' });
}

/** A minimal repo with every path the build script reads, plus private files it must not copy. */
function fixtureRepo(): string {
  const root = tempDir('plugin-src-');
  write(root, {
    [MANIFEST]: JSON.stringify({ name: 'memex-checkout', version: '1.0.0' }),
    'packages/cli/plugin/hooks/hooks.json': '{}',
    'packages/cli/plugin/.mcp.json': '{"mcpServers":{}}',
    'packages/cli/plugin/skills/a-skill/SKILL.md': 'skill',
    [DIR_MANIFEST]: JSON.stringify({ name: 'memex', version: '1.0.0' }),
    'packages/cli/directory-plugin/README.md': 'directory readme',
    'packages/cli/LICENSE.md': 'licence',
    'packages/cli/LICENSE_EE.md': 'ee licence',
    'packages/cli/bin/cli.mjs': '// private to the npm package, not the marketplace',
    '.github/memex-plugins/.claude-plugin/marketplace.json': '{"name":"memex"}',
    '.github/memex-plugins/README.md': 'readme',
    'packages/server/secret.ts': '// private',
  });
  git(root, 'init', '-q', '-b', 'develop');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}

describe('spec-621 ac-8: build-plugin-marketplace.sh publishes an explicit file set', () => {
  it('builds exactly the marketplace files and the plugin folder from the real tree', () => {
    tagAc(AC(8));
    const dest = tempDir('plugin-dest-');
    const res = run('bash', [BUILD_SCRIPT, dest], REPO_ROOT);
    expect(res.status, res.stderr).toBe(0);

    const pluginFiles = listFiles(join(REPO_ROOT, 'packages', 'cli', 'plugin')).map((f) =>
      join('plugins', 'memex-checkout', f),
    );
    expect(pluginFiles).toContain('plugins/memex-checkout/.claude-plugin/plugin.json');
    // The directory plugin: its own folder, plus memex-checkout's .mcp.json and skills.
    const directoryFiles = [
      ...listFiles(join(REPO_ROOT, 'packages', 'cli', 'directory-plugin')),
      '.mcp.json',
      ...listFiles(join(REPO_ROOT, 'packages', 'cli', 'plugin', 'skills')).map((f) => join('skills', f)),
      'LICENSE.md',
    ].map((f) => join('plugins', 'memex', f));
    expect(listFiles(dest)).toEqual(
      [
        '.claude-plugin/marketplace.json',
        'README.md',
        'LICENSE.md',
        'LICENSE_EE.md',
        'plugins/memex-checkout/LICENSE.md',
        ...pluginFiles,
        ...directoryFiles,
      ].sort(),
    );
    // No hooks or scripts in the directory plugin.
    expect(directoryFiles.filter((f) => /\/(hooks|lib)\/|\.(m?js|cjs|sh|py)$/.test(f))).toEqual([]);
  });

  it('replaces everything in the destination except .git, so a deleted file is deleted there', () => {
    tagAc(AC(8));
    const src = fixtureRepo();
    const dest = tempDir('plugin-dest-');
    write(dest, { '.git/HEAD': 'ref: refs/heads/main', 'stale.txt': 'from an earlier sync' });

    const res = run('bash', [BUILD_SCRIPT, dest], src);
    expect(res.status, res.stderr).toBe(0);
    expect(existsSync(join(dest, '.git', 'HEAD'))).toBe(true);
    expect(listFiles(dest)).toEqual([
      '.claude-plugin/marketplace.json',
      'LICENSE.md',
      'LICENSE_EE.md',
      'README.md',
      'plugins/memex-checkout/.claude-plugin/plugin.json',
      'plugins/memex-checkout/.mcp.json',
      'plugins/memex-checkout/LICENSE.md',
      'plugins/memex-checkout/hooks/hooks.json',
      'plugins/memex-checkout/skills/a-skill/SKILL.md',
      'plugins/memex/.claude-plugin/plugin.json',
      'plugins/memex/.mcp.json',
      'plugins/memex/LICENSE.md',
      'plugins/memex/README.md',
      'plugins/memex/skills/a-skill/SKILL.md',
    ]);
  });

  it.each([
    ['packages/cli/plugin', 'packages/cli/plugin/leak.ts'],
    ['packages/cli/directory-plugin', 'packages/cli/directory-plugin/leak.ts'],
    ['.github/memex-plugins', '.github/memex-plugins/leak.ts'],
  ])('refuses a symlink under %s and leaves the destination untouched', (_dir, link) => {
    tagAc(AC(8));
    const src = fixtureRepo();
    symlinkSync(join(src, 'packages/server/secret.ts'), join(src, link));
    const dest = tempDir('plugin-dest-');
    write(dest, { 'previous.txt': 'last good sync' });

    const res = run('bash', [BUILD_SCRIPT, dest], src);
    expect(res.status).not.toBe(0);
    expect(res.stdout).toContain('symlink found');
    expect(listFiles(dest)).toEqual(['previous.txt']);
  });
});

describe('spec-621 ac-9: check-plugin-version-bump.mjs gates plugin changes on a version bump', () => {
  /** A repo on `develop`, with a feature branch checked out for the test to change. */
  function branchRepo(): string {
    const root = fixtureRepo();
    git(root, 'checkout', '-q', '-b', 'feature');
    return root;
  }

  function commit(root: string, files: Record<string, string>): void {
    write(root, files);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'change');
  }

  const manifest = (version: string) => ({ [MANIFEST]: JSON.stringify({ name: 'memex-checkout', version }) });

  it('passes when the plugin is unchanged', () => {
    tagAc(AC(9));
    const root = branchRepo();
    commit(root, { 'packages/server/secret.ts': '// changed elsewhere' });
    const res = run('node', [BUMP_SCRIPT, 'develop'], root);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('unchanged');
  });

  it('fails when the plugin changes and the version does not', () => {
    tagAc(AC(9));
    const root = branchRepo();
    commit(root, { 'packages/cli/plugin/hooks/hooks.json': '{"changed":true}' });
    const res = run('node', [BUMP_SCRIPT, 'develop'], root);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('version is still 1.0.0');
    expect(res.stderr).toContain('packages/cli/plugin/hooks/hooks.json');
  });

  it('fails when the version goes down', () => {
    tagAc(AC(9));
    const root = branchRepo();
    commit(root, { 'packages/cli/plugin/hooks/hooks.json': '{"changed":true}', ...manifest('0.9.9') });
    expect(run('node', [BUMP_SCRIPT, 'develop'], root).status).toBe(1);
  });

  it.each(['1.0.1', '1.1.0', '2.0.0'])('passes when the plugin changes and the version is raised to %s', (version) => {
    tagAc(AC(9));
    const root = branchRepo();
    commit(root, { 'packages/cli/plugin/hooks/hooks.json': '{"changed":true}', ...manifest(version) });
    const res = run('node', [BUMP_SCRIPT, 'develop'], root);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain(`1.0.0 -> ${version}`);
  });

  const dirManifest = (version: string) => ({ [DIR_MANIFEST]: JSON.stringify({ name: 'memex', version }) });

  it('a change to the shared skills needs BOTH plugin versions raised', () => {
    tagAc(AC(9));
    const root = branchRepo();
    commit(root, { 'packages/cli/plugin/skills/a-skill/SKILL.md': 'changed', ...manifest('1.0.1') });
    const res = run('node', [BUMP_SCRIPT, 'develop'], root);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('changes the memex plugin but its version is still 1.0.0');
    commit(root, dirManifest('1.0.1'));
    expect(run('node', [BUMP_SCRIPT, 'develop'], root).status).toBe(0);
  });

  it('a change to the directory plugin alone needs only its own version raised', () => {
    tagAc(AC(9));
    const root = branchRepo();
    commit(root, { 'packages/cli/directory-plugin/README.md': 'changed' });
    const res = run('node', [BUMP_SCRIPT, 'develop'], root);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('memex plugin but its version is still 1.0.0');
    expect(res.stderr).not.toContain('memex-checkout plugin');
    commit(root, dirManifest('1.0.1'));
    const ok = run('node', [BUMP_SCRIPT, 'develop'], root);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('memex-checkout plugin unchanged');
  });

  it('compares against the merge base, not the moving tip of the base branch', () => {
    tagAc(AC(9));
    const root = branchRepo();
    commit(root, { 'packages/cli/plugin/hooks/hooks.json': '{"changed":true}', ...manifest('1.0.1') });
    // develop moves on to the same version after the branch point: the branch's bump still counts.
    git(root, 'checkout', '-q', 'develop');
    commit(root, manifest('1.0.1'));
    git(root, 'checkout', '-q', 'feature');
    expect(run('node', [BUMP_SCRIPT, 'develop'], root).status).toBe(0);
  });
});

describe('spec-621 ac-11: the public marketplace work stays fair-code', () => {
  it('no file spec-621 added or changed carries the EE marker', () => {
    tagAc(AC(11));
    const files = [
      '.github/memex-plugins/.claude-plugin/marketplace.json',
      '.github/memex-plugins/README.md',
      '.github/workflows/plugin-marketplace-sync.yml',
      '.github/workflows/plugin-version.yml',
      'scripts/build-plugin-marketplace.sh',
      'scripts/ci/check-plugin-version-bump.mjs',
      'packages/shared/src/plugin-marketplace.spec-621.test.ts',
    ];
    for (const file of files) expect(existsSync(join(REPO_ROOT, file)), file).toBe(true);
    const marked = files.filter((f) => /(^|\/)[^/]*\.ee(\.|\/|$)/.test(f));
    expect(marked).toEqual([]);
  });

  it('the marker pattern catches both EE forms', () => {
    tagAc(AC(11));
    const isEe = (f: string) => /(^|\/)[^/]*\.ee(\.|\/|$)/.test(f);
    expect(isEe('packages/server/src/slack.ee.ts')).toBe(true);
    expect(isEe('packages/server/src/.ee/slack/oauth.ts')).toBe(true);
    expect(isEe('scripts/build-plugin-marketplace.sh')).toBe(false);
  });
});
