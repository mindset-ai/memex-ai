// spec-579 dec-1 / ac-5 — the task→AC link stays on the fair-code side of the licence
// boundary. The file path IS the licence marker here (`.ee.` in a filename or `.ee` as
// a directory name means the Enterprise License), so moving any of these files under an
// `.ee` path would silently paywall a link between two core primitives.
//
// Listed explicitly, like spec-544's guard: a diff-derived list stops meaning anything
// once the branch merges, whereas these paths keep being checked.
import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC5 = "mindset-prod/memex-building-itself/specs/spec-579/acs/ac-5";
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");

const SPEC_579_FILES = [
  "packages/server/src/services/task-ac-links.ts",
  "packages/server/src/services/tasks.ts",
  "packages/server/src/services/acs.ts",
  "packages/server/src/agent/handlers/tasks.ts",
  "packages/server/src/formatting/formatters.ts",
  "packages/server/src/routes/__test__.ts",
  "packages/server/src/services/task-serves-acs.spec-579.integration.test.ts",
  "packages/shared/src/tool-manifest.ts",
  "packages/shared/src/scaffold-data.ts",
  "packages/ui/src/api/types.ts",
  "packages/ui/src/api/acs.ts",
  "packages/ui/src/components/LinkChips.tsx",
  "packages/ui/src/components/LinkChips.test.tsx",
  "packages/ui/src/components/TaskPanel.tsx",
  "packages/ui/src/components/AcPanel.tsx",
  "packages/ui/e2e/journey-82-spec-579-task-ac-links.spec.ts",
];

const EE_MARKER = /(^|\/)\.ee(\/|$)|\.ee\./;

describe("spec-579 ac-5: no file of the task→AC link carries an .ee marker", () => {
  it("every listed file exists, so the list cannot silently go stale", () => {
    tagAc(AC5);
    const missing = SPEC_579_FILES.filter((p) => !existsSync(join(REPO_ROOT, p)));
    expect(missing).toEqual([]);
  });

  it("none of them sits under an .ee path or carries .ee. in its name", () => {
    tagAc(AC5);
    expect(SPEC_579_FILES.filter((p) => EE_MARKER.test(p))).toEqual([]);
  });

  it("the marker pattern recognises both shapes (guards a broken regex)", () => {
    expect(EE_MARKER.test("packages/server/src/.ee/slack/oauth.ts")).toBe(true);
    expect(EE_MARKER.test("packages/server/src/billing.ee.ts")).toBe(true);
    expect(EE_MARKER.test("packages/server/src/services/fee.ts")).toBe(false);
  });
});
