// The repo's CLI scripts decide whether they were run directly by comparing
// process.argv[1] with import.meta.url. Twice that comparison was wrong in a way
// that made the script print NOTHING and exit 0:
//
//   * `import.meta.url === \`file://${argv[1]}\`` never matches on Windows
//     (backslashes, drive letter, `file:///C:/`);
//   * a plain path compare misses a run through a symlink or junction, because
//     Node realpaths import.meta.url and leaves argv[1] as typed.
//
// For the workspace allocator that is the spec-512 false pass: the Makefile's
// $(shell ...) calls get empty ports and database names, Playwright falls back to
// its literal defaults, and a run can test another workspace's servers and still
// report green. Nothing failed, so nothing noticed. These run the real CLIs, the
// way the Makefile does, and assert they produce output — on every platform CI
// and developers use, and through a linked directory.

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dirname, "../../../..");
const SCRIPTS = join(REPO_ROOT, "scripts", "ci");

/** Run a script the way the Makefile does: `node <path> <args>` from the repo root. */
function run(scriptPath: string, args: string[]): string {
  return execFileSync("node", [scriptPath, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
}

// A linked copy of scripts/ci: a junction on Windows (no privilege needed), a
// directory symlink elsewhere.
const linkParent = mkdtempSync(join(tmpdir(), "ci-entry-points-"));
const LINKED = join(linkParent, "ci");

beforeAll(() => {
  symlinkSync(SCRIPTS, LINKED, process.platform === "win32" ? "junction" : "dir");
});

afterAll(() => {
  // Removes the link itself, never what it points at.
  rmSync(LINKED, { force: true });
  rmSync(linkParent, { recursive: true, force: true });
});

describe("the workspace allocator CLI never answers with silence", () => {
  for (const [label, dir] of [
    ["run directly", SCRIPTS],
    ["run through a linked directory", LINKED],
  ] as const) {
    it(`prints every field with --all (${label})`, () => {
      const out = run(join(dir, "workspace-alloc.mjs"), ["--all"]);
      for (const field of [
        "workspace-id",
        "e2e-api-port",
        "e2e-ui-port",
        "dev-api-port",
        "dev-ui-port",
        "e2e-database-url",
        "e2e-template-url",
        "e2e-database-name",
        "e2e-template-name",
      ]) {
        expect(out, `--all printed no ${field}`).toMatch(new RegExp(`^${field}=\\S+$`, "m"));
      }
    });

    it(`prints the single field the Makefile asks for (${label})`, () => {
      expect(run(join(dir, "workspace-alloc.mjs"), ["workspace-id"]).trim()).toMatch(/^[0-9a-f]{8}$/);
      expect(run(join(dir, "workspace-alloc.mjs"), ["e2e-api-port"]).trim()).toMatch(/^\d{4,5}$/);
    });
  }
});

describe("the other offline CI entry points run when invoked through a link", () => {
  // These need no database and no network, so they give the same answer on any
  // machine; each prints a verdict when it actually ran.
  it("package-test-coverage reports a verdict", () => {
    expect(run(join(LINKED, "package-test-coverage.mjs"), [])).toMatch(/workspace packages/);
  });

  it("check-pg-server-declaration reports a verdict", () => {
    expect(run(join(LINKED, "check-pg-server-declaration.mjs"), [])).toMatch(/Postgres server is read/);
  });
});
