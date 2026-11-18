// spec-585 t-9 (ac-37, dec-8): the Mindset integration is fair-code — no `.ee.` path —
// and a self-hoster is told what it takes to run the in-app agents.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC_37 = "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-37";
const REPO = join(import.meta.dirname, "..", "..", "..", "..");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? [p, ...walk(p)] : [p];
  });
}

describe("spec-585 is fair-code", () => {
  it("no file or directory of the Mindset integration carries the .ee marker", () => {
    tagAc(AC_37);
    const roots = ["packages/server/src/mindset", "packages/ui/src/mindset"].map((r) => join(REPO, r));
    const singles = [
      "packages/server/src/routes/mindset.ts",
      "packages/server/src/routes/agent-tools.ts",
      "packages/server/src/services/agent-conversations.ts",
      "packages/server/scripts/mindset-agents-sync.ts",
    ].map((r) => join(REPO, r));
    const paths = [...roots, ...roots.flatMap(walk), ...singles].map((p) => relative(REPO, p));
    expect(paths.length).toBeGreaterThan(10);
    for (const p of paths) expect(p, p).not.toMatch(/(^|\/)[^/]*\.ee(\.|\/|$)/);
  });

  it("the README tells a self-hoster to bring a Mindset org and names all four values", () => {
    tagAc(AC_37);
    const readme = readFileSync(join(REPO, "README.md"), "utf8");
    for (const v of ["MINDSET_HOST", "MINDSET_ORG", "MINDSET_ENV", "MINDSET_ORG_API_KEY"]) expect(readme).toContain(v);
    expect(readme).toMatch(/Mindset org/);
    expect(readme).toMatch(/make mindset-agents-sync/);
  });
});
