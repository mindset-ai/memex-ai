// Regression guard (spec-670): memex-ai stays safe and ready to be a public
// repository with full history.
//
// Pins the tree-level outcomes of the public-readiness work so a later change
// can't quietly undo them:
//   - the gitleaks CI job + config exist and stay narrow (ac-7, ac-2),
//   - gitleaks over the full history and the tree finds nothing, and the
//     allowlist still catches synthetic secrets (ac-6, ac-1). This part runs
//     only where a `gitleaks` binary is on PATH; in CI the dedicated `gitleaks`
//     job in security.yml is the enforcement,
//   - internal-only material stays out of the tree (ac-8, ac-3),
//   - public-facing docs point at the right places (ac-9, ac-4).

import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-670/acs/ac-${n}`;

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf-8");

const hasGitleaks = spawnSync("gitleaks", ["version"], { encoding: "utf-8" }).status === 0;
const isFullClone = (() => {
  try {
    return (
      execFileSync("git", ["rev-parse", "--is-shallow-repository"], {
        cwd: REPO_ROOT,
        encoding: "utf-8",
      }).trim() === "false"
    );
  } catch {
    return false;
  }
})();

describe("spec-670: gitleaks secret scanning in CI", () => {
  it("security.yml runs a pinned, checksum-verified gitleaks over the PR's commits", () => {
    tagAc(AC(7));
    tagAc(AC(2));
    const wf = read(".github/workflows/security.yml");
    expect(wf).toMatch(/^ {2}gitleaks:\n/m);
    expect(wf).toMatch(/GITLEAKS_VERSION: "\d+\.\d+\.\d+"/);
    expect(wf).toMatch(/GITLEAKS_SHA256: "[0-9a-f]{64}"/);
    expect(wf).toContain("sha256sum -c -");
    expect(wf).toContain("--config .gitleaks.toml");
    expect(wf).toContain('LOG_OPTS="${BASE_SHA}..${HEAD_SHA}"');
    // PR SHAs reach the shell through env vars, never inline expressions in run:.
    expect(wf).toContain("BASE_SHA: ${{ github.event.pull_request.base.sha }}");
    expect(wf).not.toMatch(/run: .*\$\{\{ *github\.event\.pull_request/);
    // Pushes to develop/main also run gitleaks (full history); semgrep stays PR-only.
    expect(wf).toMatch(/^ {2}push:\n {4}branches: \[develop, main\]/m);
    expect(wf).toContain("if: github.event_name != 'push'");
  });

  it(".gitleaks.toml extends the default rules and allowlists only the known fakes", () => {
    tagAc(AC(7));
    tagAc(AC(2));
    const cfg = read(".gitleaks.toml");
    expect(cfg).toMatch(/\[extend\]\s*\nuseDefault = true/);
    expect((cfg.match(/^\[\[allowlists\]\]$/gm) ?? []).length).toBe(4);
    expect(cfg).toContain("'''correct-horse-battery-staple'''");
    expect(cfg).toContain('targetRules = ["jwt"]');
    // spec-693/695: the fake `mxt_` token in the two command-builder tests, pinned to that one value
    // and those two files (it is in history, so the full-history scan needs it).
    expect(cfg).toContain("regexes = ['''mxt_AbC-123_xyz''']");
    expect(cfg).toContain("paths = ['''packages/shared/src/mcp-install\\.spec-69[35]\\.test\\.ts''']");
    // spec-692: the fake `mxk_` key prefix in the Outcome events schema test, pinned to that
    // one value and that one file (it is in history, so the full-history scan needs it).
    expect(cfg).toContain("regexes = ['''mxk_abcd1234''']");
    expect(cfg).toContain(
      "paths = ['''packages/server/src/db/\\.ee/outcomes/outcome-events-schema\\.spec-692\\.integration\\.test\\.ts''']",
    );
    // No blanket path allowlists (e.g. whole test directories).
    expect(cfg).not.toMatch(/paths = \[[^\]]*(e2e|__tests__|\.test)[^\]]*\*/);
  });
});

describe.skipIf(!hasGitleaks)("spec-670: gitleaks finds nothing in history or tree", () => {
  it.skipIf(!isFullClone)("full history of every ref is clean", () => {
    tagAc(AC(6));
    tagAc(AC(1));
    const r = spawnSync(
      "gitleaks",
      ["git", "--config", ".gitleaks.toml", "--redact", "--no-banner", "--log-opts=--all", "."],
      { cwd: REPO_ROOT, encoding: "utf-8" },
    );
    expect(r.status, r.stderr).toBe(0);
  }, 120_000);

  it("the allowlist still reports synthetic secrets", () => {
    tagAc(AC(6));
    tagAc(AC(1));
    const dir = mkdtempSync(join(tmpdir(), "spec-670-gitleaks-"));
    try {
      const alnum = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
      let seed = 670;
      const rand = (n: number) =>
        Array.from({ length: n }, () => {
          seed = (seed * 1103515245 + 12345) % 2 ** 31;
          return alnum[seed % alnum.length];
        }).join("");
      writeFileSync(
        join(dir, "fixture.ts"),
        [
          'const PASSWORD = "correct-horse-battery-staple-spec-670";',
          `const token = "ghp_${rand(36)}";`,
          `const apiKey = "${rand(32)}";`,
          "",
        ].join("\n"),
      );
      const r = spawnSync(
        "gitleaks",
        [
          "dir",
          "--config",
          join(REPO_ROOT, ".gitleaks.toml"),
          "--redact",
          "--no-banner",
          "--report-format",
          "json",
          "--report-path",
          join(dir, "report.json"),
          join(dir, "fixture.ts"),
        ],
        { encoding: "utf-8" },
      );
      expect(r.status).toBe(1);
      const findings = JSON.parse(readFileSync(join(dir, "report.json"), "utf-8")) as Array<{
        RuleID: string;
        StartLine: number;
      }>;
      const lines = findings.map((f) => f.StartLine).sort();
      // Line 1 (the known fake password) is allowlisted; lines 2 and 3 are not.
      expect(lines).toEqual([2, 3]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("spec-670: internal-only material stays out of the tree", () => {
  it("compliance drafts and the directory submission bundle are gone", () => {
    tagAc(AC(8));
    tagAc(AC(3));
    expect(existsSync(join(REPO_ROOT, "compliance"))).toBe(false);
    expect(existsSync(join(REPO_ROOT, "docs", "mcp-directory-submission-bundle.md"))).toBe(false);
  });

  it("the Rakefile has no waitlist tasks and queries no waitlist PII", () => {
    tagAc(AC(8));
    tagAc(AC(3));
    const rake = read("Rakefile");
    expect(rake).not.toMatch(/namespace :waitlist/);
    expect(rake).not.toMatch(/FROM waitlist_entries/);
    // The shared prod-DB helper is still there for db:list_orgs / db:clone_prod_org.
    expect(rake).toContain("def with_prod_db");
  });

  it("seed scripts take their target from an argument or env var, with no personal default", () => {
    tagAc(AC(8));
    tagAc(AC(3));
    for (const rel of [
      "packages/server/scripts/seed-standards-graph-sample.ts",
      "packages/server/scripts/fake-standards-embeddings.ts",
    ]) {
      const src = read(rel);
      expect(src, rel).not.toMatch(/barrie/i);
      expect(src, rel).toMatch(/process\.argv\[2\] \?\? process\.env\.[A-Z_]+/);
      expect(src, rel).toContain("process.exit(1)");
    }
  });
});

describe("spec-670: public-facing docs point to the right places", () => {
  const files = ["README.md", "SECURITY.md", "CONTRIBUTING.md", "CODE_OF_CONDUCT.md"];

  it("no Discord links; README sends people to GitHub Discussions and Issues", () => {
    tagAc(AC(9));
    tagAc(AC(4));
    for (const f of files) expect(read(f), f).not.toMatch(/discord\.(gg|com)/i);
    const readme = read("README.md");
    expect(readme).toContain("https://github.com/mindset-ai/memex-ai/discussions");
    expect(readme).toContain("https://github.com/mindset-ai/memex-ai/issues");
  });

  it("SECURITY.md uses support@memex.ai, keeps private vulnerability reporting, and states one response time", () => {
    tagAc(AC(9));
    tagAc(AC(4));
    const sec = read("SECURITY.md");
    expect(sec).toContain("support@memex.ai");
    expect(sec).not.toContain("support@mindset.ai");
    expect(sec).toContain("/security/advisories/new");
    const contributing = read("CONTRIBUTING.md");
    const days = new Set(
      [...`${sec}\n${contributing}`.matchAll(/(\d+) business days?/g)].map((m) => m[1]),
    );
    expect([...days]).toEqual(["3"]);
  });

  it("every in-repo anchor CONTRIBUTING links to exists", () => {
    tagAc(AC(9));
    tagAc(AC(4));
    const slug = (h: string) =>
      h
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .replace(/\s/g, "-");
    const anchorsOf = (rel: string) =>
      new Set(
        read(rel)
          .split("\n")
          .filter((l) => /^#{1,6} /.test(l))
          .map((l) => slug(l.replace(/^#+ /, ""))),
      );
    const contributing = read("CONTRIBUTING.md");
    const links = [...contributing.matchAll(/\]\(((?:README|DEVELOPMENT)\.md)#([^)]+)\)/g)];
    expect(links.length).toBeGreaterThan(0);
    for (const [, file, anchor] of links) {
      expect(anchorsOf(file), `${file}#${anchor}`).toContain(anchor);
    }
  });

  it("package metadata names the memex-ai repo, and issue and PR templates exist", () => {
    tagAc(AC(9));
    tagAc(AC(4));
    const root = JSON.parse(read("package.json"));
    expect(root.name).not.toBe("memex-app");
    // `memex-ai` is the CLI package; CI runs `pnpm --filter memex-ai`.
    expect(root.name).not.toBe("memex-ai");
    expect(root.repository.url).toBe("https://github.com/mindset-ai/memex-ai");
    const ac = JSON.parse(read("packages/ac-emit-vitest/package.json"));
    // Either URL form npm accepts is fine; it must name the public memex-ai repo.
    expect(ac.repository.url).toMatch(/^(git\+)?https:\/\/github\.com\/mindset-ai\/memex-ai(\.git)?$/);
    for (const rel of [
      ".github/ISSUE_TEMPLATE/config.yml",
      ".github/ISSUE_TEMPLATE/bug_report.yml",
      ".github/ISSUE_TEMPLATE/feature_request.yml",
    ]) {
      expect(existsSync(join(REPO_ROOT, rel)), rel).toBe(true);
    }
    const pr = read(".github/PULL_REQUEST_TEMPLATE.md");
    expect(pr).toMatch(/signed off/i);
    expect(pr).toContain(".ee.");
  });
});
