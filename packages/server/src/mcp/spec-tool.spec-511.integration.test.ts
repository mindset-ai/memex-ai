// spec-511 t-12 (dec-8): supersede_spec and override_done_gate fold into one `spec`
// tool, verbs supersede and override. Both carry lifecycle intent, so each stays a
// named verb [per std-54]. update_doc and publish_spec then fold in together as
// `spec(verb: update)`; `from` keeps publish's meaning — out of draft only, a
// re-publish a no-op — without a verb of its own (dec-9). Each verb refuses the
// others' arguments instead of dropping them, and the in-app path does not run the
// zod schema (spec-511 issue-5), so the handler checks what each verb needs itself.
// Exercised through executeServerTool, and every refusal is checked against the
// stored rows.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { resolveRetiredCall, retiredToolNames, toolManifest } from "@memex/shared";
import { db } from "../db/connection.js";
import { documents, memexes, specLifecycleEvents } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createAc } from "../services/acs.js";
import { proposeAcSupersession } from "../services/ac-supersession.js";
import { createDecision } from "../services/decisions.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { listDoneGateBlockers } from "../services/done-gate.js";
import { executeServerTool } from "../agent/tools.js";
import { toolSpecs } from "../agent/tool-specs.js";

const AC_21 = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-21";
// ac-23 superseded ac-6 under dec-9 (c-31): a re-publish at the target is quiet, one
// past draft is refused unchanged, a standard fails plainly.
const AC_REPUBLISH = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-23";
const AC_FROM = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-22";

let memexId: string;
let slug: string;
let userId: string;

const call = (input: Record<string, unknown>): Promise<string> =>
  executeServerTool(memexId, "spec", input, userId);

async function makeSpec(title: string): Promise<{ id: string; ref: string; handle: string }> {
  const doc = await createDocDraft(memexId, title, "purpose", "spec");
  return { id: doc.id, handle: doc.handle, ref: `${slug}/main/specs/${doc.handle}` };
}

/** A Spec in verify holding one unaccepted supersession proposal: the done-gate blocks it. */
async function makeBlockedSpec(title: string): Promise<{ id: string; ref: string }> {
  const spec = await makeSpec(title);
  const ac = await createAc({ memexId, briefId: spec.id, kind: "implementation", statement: "Totals are per invoice." });
  const decision = await createDecision(memexId, spec.id, "Billing moved to line items");
  await proposeAcSupersession({ memexId, acId: ac.id, decisionId: decision.id }, { channel: "mcp" });
  await updateDocStatus(memexId, spec.id, "verify");
  return spec;
}

const stored = async (id: string) => {
  const row = await db.query.documents.findFirst({ where: eq(documents.id, id) });
  return { status: row!.status, title: row!.title, changedAt: row!.statusChangedAt?.getTime() ?? null };
};

/** What a publish_spec call now dispatches, exactly as the alias layer rewrites it. */
function publishCall(args: Record<string, unknown>): Record<string, unknown> {
  const resolved = resolveRetiredCall("publish_spec", args);
  if (resolved?.kind !== "dispatch" || resolved.tool !== "spec") throw new Error("publish_spec does not dispatch to spec");
  return resolved.arguments;
}

const supersession = async (id: string) => {
  const row = await db.query.documents.findFirst({ where: eq(documents.id, id) });
  return { by: row!.supersededByDocId, note: row!.supersessionNote };
};

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("spt");
  memexId = seeded.memexId;
  slug = seeded.slug;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
});

afterAll(async () => {
  await db.delete(specLifecycleEvents).where(eq(specLifecycleEvents.memexId, memexId)).catch(() => {});
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

describe("the spec tool's surface (ac-21)", () => {
  it("one `spec` tool with exactly update, supersede, override, place, pause, unpause and proceed; the four old names alias to it", () => {
    tagAc(AC_21);
    const entry = toolManifest.find((e) => e.name === "spec");
    // spec-455 t-5 added `place` as a fourth verb (std-54: verbs, not tools).
    // spec-589 t-3 added pause, unpause and proceed. spec-651 moved assign, unassign,
    // claim and unclaim here from the removed role tool.
    expect(Object.keys(entry!.verbs).sort()).toEqual(["assign", "claim", "override", "pause", "place", "proceed", "supersede", "unassign", "unclaim", "unpause", "update"]);
    expect(toolSpecs.find((s) => s.name === "spec")).toBeDefined();

    expect(retiredToolNames.supersede_spec).toMatchObject({ tool: "spec", verb: "supersede" });
    expect(retiredToolNames.override_done_gate).toMatchObject({ tool: "spec", verb: "override" });
    expect(retiredToolNames.update_doc).toMatchObject({ tool: "spec", verb: "update" });
    expect(retiredToolNames.publish_spec).toMatchObject({ tool: "spec", verb: "update" });
    for (const gone of ["supersede_spec", "override_done_gate", "update_doc", "publish_spec"]) {
      expect(toolManifest.some((e) => e.name === gone), `${gone} is still a live tool`).toBe(false);
    }
  });

  it("refuses an unknown verb, prototype keys included", async () => {
    const a = await makeSpec("Unknown verb");
    for (const verb of ["publish", "constructor", "__proto__", undefined]) {
      await expect(call({ verb, ref: a.ref })).rejects.toThrow(/^Invalid arguments for tool spec: /);
    }
  });
});

describe("spec(verb: supersede)", () => {
  it("records the successor and the note, and answers with the Spec's ref", async () => {
    tagAc(AC_21);
    const a = await makeSpec("Superseded");
    const b = await makeSpec("Successor");
    const out = await call({ verb: "supersede", ref: a.ref, supersededBy: b.ref, note: "Absorbed." });
    expect(out).toContain(`ref: ${a.ref}`);
    expect(out).toContain(`superseded by ${b.handle}`);
    expect(await supersession(a.id)).toEqual({ by: b.id, note: "Absorbed." });
  });

  it("clears with supersededBy: null", async () => {
    const a = await makeSpec("Cleared");
    const b = await makeSpec("Cleared successor");
    await call({ verb: "supersede", ref: a.ref, supersededBy: b.ref });
    const out = await call({ verb: "supersede", ref: a.ref, supersededBy: null });
    expect(out).toContain("is no longer marked superseded");
    expect(await supersession(a.id)).toEqual({ by: null, note: null });
  });

  it("needs supersededBy, and writes nothing without it", async () => {
    const a = await makeSpec("No successor");
    await expect(call({ verb: "supersede", ref: a.ref })).rejects.toThrow(
      /`spec\(verb: "supersede"\)` needs `supersededBy`/,
    );
    expect(await supersession(a.id)).toEqual({ by: null, note: null });
  });

  it("refuses override's reason instead of dropping it, and writes nothing", async () => {
    const a = await makeSpec("Stray reason");
    const b = await makeSpec("Stray reason successor");
    await expect(
      call({ verb: "supersede", ref: a.ref, supersededBy: b.ref, reason: "x" }),
    ).rejects.toThrow(/`spec\(verb: "supersede"\)` does not take `reason`/);
    expect(await supersession(a.id)).toEqual({ by: null, note: null });
  });
});

describe("spec(verb: override)", () => {
  it("clears the done-gate on the record, so the Spec can close", async () => {
    tagAc(AC_21);
    const s = await makeBlockedSpec("Blocked");
    expect(await listDoneGateBlockers(memexId, s.id)).toHaveLength(1);
    const out = await call({ verb: "override", ref: s.ref, reason: "Agreed out of band." });
    expect(out).toMatch(/^Overrode ref: .+\/specs\/spec-\d+ — the done-gate is clear over 1 unaccepted supersession proposal\./);
    expect(await listDoneGateBlockers(memexId, s.id)).toHaveLength(0);
    await updateDocStatus(memexId, s.id, "done");
    const [row] = await db.select().from(documents).where(eq(documents.id, s.id));
    expect(row.status).toBe("done");
  });

  it("needs reason, and leaves the gate armed without it", async () => {
    const s = await makeBlockedSpec("No reason");
    await expect(call({ verb: "override", ref: s.ref })).rejects.toThrow(
      /`spec\(verb: "override"\)` needs `reason`/,
    );
    expect(await listDoneGateBlockers(memexId, s.id)).toHaveLength(1);
  });

  it("refuses supersede's arguments instead of dropping them, and leaves the gate armed", async () => {
    const s = await makeBlockedSpec("Stray successor");
    const b = await makeSpec("Stray successor target");
    for (const extra of [{ supersededBy: b.ref }, { supersededBy: null }, { note: "x" }]) {
      await expect(call({ verb: "override", ref: s.ref, reason: "r", ...extra })).rejects.toThrow(
        /`spec\(verb: "override"\)` does not take `(supersededBy|note)`/,
      );
    }
    expect(await listDoneGateBlockers(memexId, s.id)).toHaveLength(1);
    expect(await supersession(s.id)).toEqual({ by: null, note: null });
  });
});

describe("spec(verb: update)", () => {
  it("moves the status, renames, and answers with the document's ref", async () => {
    tagAc(AC_21);
    const a = await makeSpec("Plain update");
    const out = await call({ verb: "update", ref: a.ref, status: "specify", title: "Plain update, renamed" });
    expect(out).toContain(`ref: ${a.ref} updated.`);
    expect(await stored(a.id)).toMatchObject({ status: "specify", title: "Plain update, renamed" });
  });

  it("from: moves a document that is in that status", async () => {
    tagAc(AC_FROM);
    tagAc(AC_21);
    const a = await makeSpec("From draft");
    const out = await call({ verb: "update", ref: a.ref, status: "build", from: "draft" });
    expect(out).toContain(`ref: ${a.ref} updated.`);
    expect((await stored(a.id)).status).toBe("build");
  });

  it("from: a document already at the target is left alone, and the call succeeds", async () => {
    tagAc(AC_FROM);
    tagAc(AC_21);
    tagAc(AC_REPUBLISH);
    const a = await makeSpec("Already there");
    await call({ verb: "update", ref: a.ref, status: "specify" });
    const before = await stored(a.id);
    const out = await call({ verb: "update", ref: a.ref, status: "specify", from: "draft" });
    expect(out).toMatch(/is already "specify" — nothing changed/);
    expect(await stored(a.id)).toEqual(before);
  });

  it("from: a document anywhere else is refused, and nothing is written — not even the title", async () => {
    tagAc(AC_FROM);
    tagAc(AC_21);
    tagAc(AC_REPUBLISH);
    const a = await makeSpec("Elsewhere");
    await call({ verb: "update", ref: a.ref, status: "build" });
    const before = await stored(a.id);
    await expect(
      call({ verb: "update", ref: a.ref, status: "specify", from: "draft", title: "Must not land" }),
    ).rejects.toThrow(/is in "build", not "draft", so nothing was changed/);
    expect(await stored(a.id)).toEqual(before);
  });

  it("from: two moves racing out of the same status — exactly one lands", async () => {
    tagAc(AC_FROM);
    tagAc(AC_21);
    const a = await makeSpec("Race");
    const results = await Promise.allSettled([
      call({ verb: "update", ref: a.ref, status: "build", from: "draft" }),
      call({ verb: "update", ref: a.ref, status: "verify", from: "draft" }),
    ]);
    const landed = results.flatMap((r, i) => (r.status === "fulfilled" ? [["build", "verify"][i]] : []));
    expect(landed).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(refused.reason)).toMatch(/so nothing was changed/);
    expect((await stored(a.id)).status).toBe(landed[0]);
  });

  it("from: a move whose document left `from` between the read and the write is refused, writing nothing", async () => {
    tagAc(AC_FROM);
    const a = await makeSpec("Raced");
    await updateDocStatus(memexId, a.id, "verify");
    // The read sees the status the racing move found; the row already holds the
    // racer's result. Only the write's WHERE clause can catch this.
    const findFirst = db.query.documents.findFirst.bind(db.query.documents);
    const spy = vi
      .spyOn(db.query.documents, "findFirst")
      .mockImplementationOnce((async (args: Parameters<typeof findFirst>[0]) => {
        const row = await findFirst(args);
        return row ? { ...row, status: "draft" } : row;
      }) as typeof findFirst);
    try {
      await expect(updateDocStatus(memexId, a.id, "build", { expectedStatus: "draft" })).rejects.toThrow(
        /moved out of "draft" while this call ran, so nothing was changed/,
      );
    } finally {
      spy.mockRestore();
    }
    expect((await stored(a.id)).status).toBe("verify");
  });

  it("from: at the target, a title sent alongside still lands", async () => {
    tagAc(AC_FROM);
    const a = await makeSpec("Settled with title");
    await call({ verb: "update", ref: a.ref, status: "specify" });
    const before = await stored(a.id);
    const out = await call({ verb: "update", ref: a.ref, status: "specify", from: "draft", title: "Retitled while settled" });
    expect(out).toContain(`ref: ${a.ref} updated.`);
    expect(out).not.toMatch(/nothing changed/);
    expect(await stored(a.id)).toEqual({ ...before, title: "Retitled while settled" });
  });

  it("from without a status is refused before any lookup", async () => {
    tagAc(AC_FROM);
    await expect(call({ verb: "update", ref: "no/such/specs/spec-0", from: "draft", title: "x" })).rejects.toThrow(
      /takes `from` only with a `status`/,
    );
  });

  it("refuses supersede's and override's own arguments, and writes nothing", async () => {
    const a = await makeSpec("Stray update args");
    for (const extra of [{ supersededBy: null }, { note: "x" }]) {
      await expect(call({ verb: "update", ref: a.ref, status: "build", ...extra })).rejects.toThrow(
        /`spec\(verb: "update"\)` does not take `(supersededBy|note)`/,
      );
    }
    for (const extra of [{ status: "build" }, { from: "draft" }, { title: "x" }, { tags: ["x"] }, { removeTags: ["x"] }]) {
      await expect(call({ verb: "supersede", ref: a.ref, supersededBy: null, ...extra })).rejects.toThrow(
        /`spec\(verb: "supersede"\)` does not take/,
      );
    }
    expect((await stored(a.id)).status).toBe("draft");
  });
});

describe("the publish_spec alias keeps what it meant (dec-9)", () => {
  it("publishes a draft to specify by default, and a re-publish changes nothing", async () => {
    tagAc(AC_FROM);
    tagAc(AC_21);
    tagAc(AC_REPUBLISH);
    const a = await makeSpec("Alias publish");
    expect(await call(publishCall({ ref: a.ref }))).toContain(`ref: ${a.ref} updated.`);
    const before = await stored(a.id);
    expect(before.status).toBe("specify");
    expect(await call(publishCall({ ref: a.ref }))).toMatch(/nothing changed/);
    expect(await stored(a.id)).toEqual(before);
  });

  it("an explicit status overrides the default: a draft publishes straight to build", async () => {
    tagAc(AC_FROM);
    const a = await makeSpec("Alias explicit status");
    await call(publishCall({ ref: a.ref, status: "build" }));
    expect((await stored(a.id)).status).toBe("build");
  });

  it("never walks a published Spec back", async () => {
    // Refused, not a quiet no-op: the owner's call on dec-9 (#824 review M1), now
    // ac-23's own wording for a Spec past draft.
    tagAc(AC_FROM);
    tagAc(AC_REPUBLISH);
    const a = await makeSpec("Alias no walk-back");
    await call({ verb: "update", ref: a.ref, status: "build" });
    await expect(call(publishCall({ ref: a.ref }))).rejects.toThrow(/is in "build", not "draft"/);
    expect((await stored(a.id)).status).toBe("build");
  });

  it("refuses a Standard plainly, and leaves it as it was", async () => {
    tagAc(AC_FROM);
    tagAc(AC_REPUBLISH);
    const std = await createDocDraft(memexId, "Alias on a standard", "purpose", "standard");
    const ref = `${slug}/main/standards/${std.handle}`;
    const before = await stored(std.id);
    await expect(call(publishCall({ ref }))).rejects.toThrow(/Standards have no status lifecycle/);
    expect(await stored(std.id)).toEqual(before);
  });
});
