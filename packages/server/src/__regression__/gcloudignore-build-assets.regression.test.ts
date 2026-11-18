// Every markdown asset the server build copies must survive `.gcloudignore`.
//
// The repo's `.gcloudignore` drops `*.md` from the Cloud Build context and re-admits
// the runtime prompt folders one by one. The server's `build` script copies markdown
// out of `src/` into `dist/`, so a copied folder without its `!` exception fails the
// IMAGE build — on a deploy, after every PR check has passed, because no check builds
// through Cloud Build's context. It has happened twice: spec-190's voice guide, and
// spec-585's Mindset agent prompts (`cp: can't stat 'src/mindset/agents/*.md'`, int
// deploy run 44348616695, 2026-11-18).
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const serverDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repoRoot = join(serverDir, "..", "..");

/** The `src/...` directories the build script copies from, and whether they hold markdown. */
function copiedMarkdownDirs(): string[] {
  const pkg = JSON.parse(readFileSync(join(serverDir, "package.json"), "utf8")) as { scripts: { build: string } };
  const dirs = new Set<string>();
  for (const m of pkg.scripts.build.matchAll(/\bcp\s+(?:-R\s+)?(src\/[^\s*]+?)\/?(?:\*\.md|\.)?(?=\s)/g)) {
    const dir = m[1].replace(/\/$/, "");
    const abs = join(serverDir, dir);
    const hasMd = (d: string): boolean =>
      readdirSync(d).some((f) => (statSync(join(d, f)).isDirectory() ? hasMd(join(d, f)) : f.endsWith(".md")));
    if (statSync(abs).isDirectory() && hasMd(abs)) dirs.add(dir);
  }
  return [...dirs];
}

describe(".gcloudignore keeps the markdown the server build copies", () => {
  it("finds the copied prompt folders (the guard is not vacuous)", () => {
    expect(copiedMarkdownDirs()).toEqual(expect.arrayContaining(["src/agent/skills", "src/agent/phases", "src/mindset/agents"]));
  });

  it("re-admits every one of them after the *.md exclusion", () => {
    const rules = readFileSync(join(repoRoot, ".gcloudignore"), "utf8").split("\n").map((l) => l.trim());
    expect(rules).toContain("*.md");
    const negations = rules.filter((l) => l.startsWith("!"));
    const missing = copiedMarkdownDirs().filter(
      (dir) => !negations.some((n) => n.startsWith(`!packages/server/${dir}/`)),
    );
    expect(missing, `add "!packages/server/<dir>/*.md" to .gcloudignore for: ${missing.join(", ")}`).toEqual([]);
  });
});
