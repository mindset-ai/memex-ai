// spec-511 t-12 (dec-8): supersede_spec and override_done_gate fold into one `spec`
// tool, verbs supersede and override. Both carry lifecycle intent, so each stays a
// named verb [per std-54]. publish_spec and update_doc are NOT folded yet: update_doc
// is in the 0.2.x checkout plugin's ARMING_TOOLS, so both wait for that plugin to be
// gone and then fold in together as `spec(verb: update)`. Each verb refuses the other's
// arguments instead of dropping them, and the in-app path does not run the zod schema
// (spec-511 issue-5), so the handler checks what each verb needs itself. Exercised
// through executeServerTool, and every refusal is checked against the stored rows.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { retiredToolNames, toolManifest } from "@memex/shared";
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
  it("one `spec` tool with exactly supersede and override; the old names alias to it; publish_spec and update_doc stay", () => {
    tagAc(AC_21);
    const entry = toolManifest.find((e) => e.name === "spec");
    expect(Object.keys(entry!.verbs).sort()).toEqual(["override", "supersede"]);
    expect(toolSpecs.find((s) => s.name === "spec")).toBeDefined();

    expect(retiredToolNames.supersede_spec).toMatchObject({ tool: "spec", verb: "supersede" });
    expect(retiredToolNames.override_done_gate).toMatchObject({ tool: "spec", verb: "override" });
    for (const gone of ["supersede_spec", "override_done_gate"]) {
      expect(toolManifest.some((e) => e.name === gone), `${gone} is still a live tool`).toBe(false);
    }

    // dec-8: update_doc is in the 0.2.x plugin's ARMING_TOOLS, so it and publish_spec
    // fold later, together, and stay live tools until then.
    for (const live of ["publish_spec", "update_doc"]) {
      expect(toolManifest.some((e) => e.name === live), `${live} must stay a live tool`).toBe(true);
      expect(Object.hasOwn(retiredToolNames, live), `${live} must not be retired yet`).toBe(false);
    }
  });

  it("refuses an unknown verb, prototype keys included", async () => {
    const a = await makeSpec("Unknown verb");
    for (const verb of ["update", "publish", "constructor", "__proto__", undefined]) {
      await expect(call({ verb, ref: a.ref })).rejects.toThrow(/Unknown verb .* for `spec`/);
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
