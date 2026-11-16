// spec-599 t-3 review (dec-6; ac-6) — the one place an archived document's CONTENT is served
// to an agent: resolveMilestoneRead, for an archived MILESTONE only.
//
// The canonical ref resolver answers every archived doc ref with ArchivedDocError (spec-521,
// no opt-in), carrying the row it read (archivedDoc). resolveMilestoneRead branches on that
// row's docType, never on the ref's path: so an archived Spec, Standard or doc re-throws the
// resolver's own error untouched, whatever path named it, a Spec handle under `/milestones/`
// included. A static check pins that no other read handler catches ArchivedDocError to read
// content. Offline: the ToolCtx is a stand-in whose resolver throws the error under test.

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tagAc } from "@memex-ai-ac/vitest";
import { ArchivedDocError, type ArchivedDocIdentity } from "../../types/errors.js";
import { resolveMilestoneRead } from "./milestone-reads.js";
import type { ToolCtx } from "./tool-contract.js";

const AC_6 = "mindset-prod/memex-building-itself/specs/spec-599/acs/ac-6";
const MEMEX = "acme/main";
const ARCHIVED_AT = new Date("2026-10-14T09:00:00Z");

function archivedError(docType: string, handle: string): ArchivedDocError {
  const doc: ArchivedDocIdentity = {
    memexId: "11111111-1111-4111-8111-111111111111",
    docId: "22222222-2222-4222-8222-222222222222",
    docType,
    handle,
    archivedAt: ARCHIVED_AT,
    archivedByName: "Owner One",
    archiveReason: "Shelved",
  };
  return new ArchivedDocError(`stub for ${handle}`, undefined, doc);
}

/** A ToolCtx whose resolver throws `err`; the Memex lookup refuses (as an unreadable one would). */
function ctxThrowing(err: Error): ToolCtx {
  return {
    resolveRef: async () => {
      throw err;
    },
    resolveMemex: async () => {
      throw new Error("not reached for a decision");
    },
  } as unknown as ToolCtx;
}

describe("resolveMilestoneRead serves an archived milestone only (spec-599 t-3)", () => {
  it("re-throws the resolver's error for an archived Spec, Standard and doc, whatever path named it", async () => {
    tagAc(AC_6);
    const cases: Array<[string, string, string]> = [
      ["spec", "spec-5", `${MEMEX}/specs/spec-5`],
      ["standard", "std-2", `${MEMEX}/standards/std-2`],
      ["document", "doc-3", `${MEMEX}/docs/doc-3`],
      // A Spec's handle under a milestones path: the row decides, not the path.
      ["spec", "spec-5", `${MEMEX}/milestones/spec-5`],
      ["spec", "ms-1", `${MEMEX}/milestones/ms-1`],
    ];
    for (const [docType, handle, ref] of cases) {
      const err = archivedError(docType, handle);
      await expect(resolveMilestoneRead(ctxThrowing(err), ref), `${docType} at ${ref}`).rejects.toBe(err);
    }
  });

  it("re-throws an ArchivedDocError that names no document, and any other error, untouched", async () => {
    tagAc(AC_6);
    const bare = new ArchivedDocError("stub");
    await expect(resolveMilestoneRead(ctxThrowing(bare), `${MEMEX}/milestones/ms-1`)).rejects.toBe(bare);
  });

  it("serves an archived milestone from the error's own row: its Memex, id, handle and archive", async () => {
    tagAc(AC_6);
    const err = archivedError("milestone", "ms-4");
    const read = await resolveMilestoneRead(ctxThrowing(err), `${MEMEX}/milestones/ms-4`);
    expect(read).toEqual({
      memexId: err.archivedDoc!.memexId,
      slugs: { namespace: "acme", memex: "main" },
      doc: { id: err.archivedDoc!.docId, handle: "ms-4" },
      archive: { at: ARCHIVED_AT, byName: "Owner One", reason: "Shelved" },
    });
  });
});

describe("no other read handler serves an archived document (spec-521, spec-599 t-3)", () => {
  it("ArchivedDocError is caught to read content in resolveMilestoneRead only", () => {
    tagAc(AC_6);
    const dir = dirname(fileURLToPath(import.meta.url));
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.includes(".test."));
    const catching = files.filter((f) => /instanceof ArchivedDocError/.test(readFileSync(join(dir, f), "utf8")));
    // tool-contract.ts re-throws (it only narrows a hidden milestone to not-found); milestones.ts
    // swallows it to tell an archived Spec from an absent one in a refusal, reading nothing.
    expect(catching.sort()).toEqual(["milestone-reads.ts", "milestones.ts", "tool-contract.ts"]);
    const reads = readFileSync(join(dir, "milestone-reads.ts"), "utf8");
    expect(reads.match(/instanceof ArchivedDocError/g)).toHaveLength(1);
    expect(reads).toMatch(/archived\.docType !== "milestone"/);
  });
});
