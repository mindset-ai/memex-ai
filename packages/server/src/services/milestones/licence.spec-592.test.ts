// spec-592 dec-2 (std-25): fair-code throughout. Walks every directory this Spec's work lives
// in — the milestone services, its MCP handlers and REST routes, the milestone UI, and the
// 0175 migration with its revert — and asserts no path carries the `.ee.` marker and no file
// there imports an Enterprise-licensed module. A new EE file or gate in these places goes red.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

const AC_8 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-8";

const REPO = resolve(__dirname, "../../../../..");
const EE_PATH = /(^|[/.])ee([/.]|$)/;
const EE_IMPORT = /from\s+["'][^"']*(^|[/.])ee([/.][^"']*)?["']/m;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const rel = (path: string) => relative(REPO, path).replaceAll("\\", "/");

function filesOfThisWork(): string[] {
  const server = join(REPO, "packages/server");
  const handlers = join(server, "src/agent/handlers");
  const routes = join(server, "src/routes");
  const drizzle = join(server, "drizzle");
  return [
    ...walk(join(server, "src/services/milestones")),
    ...walk(join(REPO, "packages/ui/src/components/milestones")),
    ...readdirSync(handlers).filter((f) => f.startsWith("milestone")).map((f) => join(handlers, f)),
    ...readdirSync(routes).filter((f) => f.startsWith("milestones")).map((f) => join(routes, f)),
    ...readdirSync(drizzle).filter((f) => f.startsWith("0175_")).map((f) => join(drizzle, f)),
    ...readdirSync(join(drizzle, "reverts")).filter((f) => f.startsWith("0175_")).map((f) => join(drizzle, "reverts", f)),
  ];
}

describe("spec-592: fair-code, no Enterprise path or gate (dec-2, std-25)", () => {
  it("no file of this work carries the .ee. marker or imports an EE module", () => {
    tagAc(AC_8);
    const files = filesOfThisWork();
    // The walk reaches the Spec's own files, so an empty or mis-rooted walk can't pass.
    expect(files.map(rel)).toEqual(expect.arrayContaining([
      "packages/server/src/services/milestones/pause.ts",
      "packages/server/src/services/milestones/burnup.ts",
      "packages/server/drizzle/0175_spec592_milestone_pause_phase.sql",
      "packages/ui/src/components/milestones/page/progress/burnup/BurnupChart.tsx",
    ]));
    for (const file of files) {
      expect(rel(file), rel(file)).not.toMatch(EE_PATH);
      if (/\.(ts|tsx)$/.test(file)) expect(readFileSync(file, "utf8"), rel(file)).not.toMatch(EE_IMPORT);
    }
  });
});
