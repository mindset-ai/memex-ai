// spec-604 (ac-1): the server has no path that moves an AC's lifecycle status
// without journalling it. acceptAc / rejectAc / transitionStatus did exactly that
// — a context-less mutate() and no ac_status_changed row, so alignment-over-time
// would have replayed a history the change never wrote — and nothing called them.
// They were deleted rather than fixed; this pins them gone, so a revival has to
// come back through the setAcAcceptance pattern (one tx, FOR UPDATE,
// recordLifecycleEvent, a mandatory RequestCtx) and delete this test on purpose.
//
// A source scan, not an import, so it runs in test:unit (the suite's globalSetup
// still provisions a test DB first; this test itself never touches it).

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { tagAc } from "@memex-ai-ac/vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const DELETED = /\b(acceptAc|rejectAc|transitionStatus)\b/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return e.name.endsWith(".ts") && p !== SELF ? [p] : [];
  });
}

describe("spec-604: the unjournalled AC status transitions stay deleted", () => {
  it("no file under packages/server/src names acceptAc, rejectAc or transitionStatus", () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-604/acs/ac-1");
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter((f) => DELETED.test(readFileSync(f, "utf8"))).map((f) => relative(SRC, f));
    expect(offenders).toEqual([]);
  });
});
