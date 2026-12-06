// spec-511 t-13: the eight AC write tools fold into four.
//   ac(verb: create | update | link)            — every verb home to specify
//   ac_supersession(verb: propose | accept | reject) — home null
//   ac_delete, ac_discontinue_events            — hard deletes, tools of their own (std-54)
// The supersession verbs are NOT verbs of `ac`: the in-app creation surface admits a
// tool only when every verb is a specify verb, so one off-phase verb would have taken
// create/update/link off it. Each tool's verbs share one schema, so what each old tool
// required, and what it never took, is the handler's job, before any lookup or write.
// Exercised through executeServerTool, and every refusal is checked against the rows.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { resolveRetiredCall, retiredToolNames, toolManifest } from "@memex/shared";
import { db } from "../db/connection.js";
import { acParentLinks, acs, memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { executeServerTool, getCreationToolDefinitions, isOperationAllowedInMode } from "../agent/tools.js";
import { toolSpecs } from "../agent/tool-specs.js";

const AC_DESTRUCTIVE = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-8";
const AC_ALIAS = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-11";

const OLD_NAMES: Record<string, { tool: string; verb: string }> = {
  create_ac: { tool: "ac", verb: "create" },
  update_ac: { tool: "ac", verb: "update" },
  link_ac_to_decision: { tool: "ac", verb: "link" },
  propose_ac_supersession: { tool: "ac_supersession", verb: "propose" },
  accept_ac_supersession: { tool: "ac_supersession", verb: "accept" },
  reject_ac_supersession: { tool: "ac_supersession", verb: "reject" },
  delete_ac: { tool: "ac_delete", verb: "delete" },
  discontinue_test_events: { tool: "ac_discontinue_events", verb: "discontinue-events" },
};

let memexId: string;
let slug: string;
let userId: string;

/** The handler's own line leads the response; a guidance footer may follow it. */
const leads = (line: string) => expect.stringMatching(new RegExp(`^${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

const run = (tool: string, input: Record<string, unknown>): Promise<string> =>
  executeServerTool(memexId, tool, input, userId);

/** Run an OLD name exactly as the alias layer rewrites it. */
function runRetired(name: string, args: Record<string, unknown>): Promise<string> {
  const resolved = resolveRetiredCall(name, args);
  if (resolved?.kind !== "dispatch") throw new Error(`${name} does not dispatch`);
  return run(resolved.tool, resolved.arguments);
}

async function makeSpec(title: string) {
  const doc = await createDocDraft(memexId, title, "purpose", "spec");
  await updateDocStatus(memexId, doc.id, "specify");
  return { id: doc.id, ref: `${slug}/main/specs/${doc.handle}` };
}

const rows = (docId: string) =>
  db.select().from(acs).where(eq(acs.briefId, docId)).orderBy(asc(acs.seq));

const decisionLinks = (acId: string) =>
  db
    .select()
    .from(acParentLinks)
    .where(and(eq(acParentLinks.acId, acId), eq(acParentLinks.parentKind, "decision")));

async function withDecision(spec: { ref: string }): Promise<string> {
  await run("decision", { verb: "create", ref: spec.ref, title: "Which cache?" });
  return `${spec.ref}/decisions/dec-1`;
}

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("act");
  memexId = seeded.memexId;
  slug = seeded.slug;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

describe("the AC tools' surface", () => {
  it("ac and ac_supersession carry the additive verbs; the two hard deletes have tools of their own", () => {
    tagAc(AC_DESTRUCTIVE);
    const entry = (name: string) => toolManifest.find((e) => e.name === name)!;
    expect(Object.keys(entry("ac").verbs).sort()).toEqual(["create", "link", "update"]);
    for (const v of Object.values(entry("ac").verbs)) expect(v).toMatchObject({ homePhase: "specify", destructive: false });
    // spec-657 dec-1 added apply: a same-Spec propose and accept in one call.
    expect(Object.keys(entry("ac_supersession").verbs).sort()).toEqual(["accept", "apply", "propose", "reject"]);
    for (const v of Object.values(entry("ac_supersession").verbs)) expect(v).toMatchObject({ homePhase: null, destructive: false });
    expect(entry("ac_delete").verbs).toEqual({ delete: { homePhase: "specify", readOnly: false, destructive: true } });
    expect(entry("ac_discontinue_events").verbs).toEqual({
      "discontinue-events": { homePhase: null, readOnly: false, destructive: true },
    });
    const hint = (name: string) => toolSpecs.find((s) => s.name === name)!.annotations?.destructiveHint;
    expect([hint("ac"), hint("ac_supersession"), hint("ac_delete"), hint("ac_discontinue_events")]).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });

  it("the eight old names alias to their verbs and are gone from the surface", () => {
    tagAc(AC_ALIAS);
    for (const [old, target] of Object.entries(OLD_NAMES)) {
      expect(retiredToolNames[old as keyof typeof retiredToolNames], old).toMatchObject(target);
      expect(toolManifest.some((e) => e.name === old), `${old} is still a live tool`).toBe(false);
      expect(toolSpecs.some((s) => s.name === old), `${old} still has a server spec`).toBe(false);
    }
  });

  it("the creation surface keeps ac and ac_delete, and leaves the supersession verbs off it", () => {
    const names = getCreationToolDefinitions().map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["ac", "ac_delete"]));
    expect(names).not.toContain("ac_supersession");
    expect(names).not.toContain("ac_discontinue_events");
  });

  it("the drift agent may accept or reject a supersession, and still not propose one", () => {
    expect(isOperationAllowedInMode("drift", "ac_supersession", { verb: "accept" })).toBe(true);
    expect(isOperationAllowedInMode("drift", "ac_supersession", { verb: "reject" })).toBe(true);
    expect(isOperationAllowedInMode("drift", "ac_supersession", { verb: "propose" })).toBe(false);
    expect(isOperationAllowedInMode("drift", "ac", { verb: "create" })).toBe(false);
  });

  it("refuses an unknown verb, prototype keys included, on both verb tools, and writes nothing", async () => {
    const spec = await makeSpec("Unknown verb");
    for (const verb of ["delete", "constructor", "__proto__", undefined]) {
      await expect(run("ac", { verb, ref: spec.ref, kind: "scope", statement: "s" })).rejects.toThrow(
        /^Invalid arguments for tool ac: /,
      );
      await expect(run("ac_supersession", { verb, ref: spec.ref })).rejects.toThrow(
        /^Invalid arguments for tool ac_supersession: /,
      );
    }
    expect(await rows(spec.id)).toHaveLength(0);
  });
});

describe("ac(verb: create | update | link)", () => {
  it("creates, updates the statement, links a decision, and ac_delete removes it", async () => {
    const spec = await makeSpec("Lifecycle");
    const dec = await withDecision(spec);
    expect(await run("ac", { verb: "create", ref: spec.ref, kind: "scope", statement: "Before." })).toEqual(leads(`ref: ${spec.ref}/acs/ac-1 [scope, active]`));
    const ac = `${spec.ref}/acs/ac-1`;
    expect(await run("ac", { verb: "update", ref: ac, statement: "After." })).toEqual(leads(`Updated ref: ${ac} [scope, active]`));
    expect(await run("ac", { verb: "link", ref: ac, decision_ref: dec })).toEqual(leads(`Linked ref: ${ac} to ref: ${dec}`));
    const [row] = await rows(spec.id);
    expect(row.statement).toBe("After.");
    expect(await decisionLinks(row.id)).toHaveLength(1);

    expect(await run("ac_delete", { ref: ac })).toEqual(leads(`Deleted ref: ${ac}`));
    expect(await rows(spec.id)).toHaveLength(0);
  });

  it("each verb needs what its old tool required, and writes nothing without it", async () => {
    const spec = await makeSpec("Needs");
    for (const [input, missing] of [
      [{ verb: "create", ref: spec.ref, statement: "s" }, "kind"],
      [{ verb: "create", ref: spec.ref, kind: "scope" }, "statement"],
      [{ verb: "update", ref: `${spec.ref}/acs/ac-1` }, "statement"],
      [{ verb: "link", ref: `${spec.ref}/acs/ac-1` }, "decision_ref"],
    ] as const) {
      await expect(run("ac", input), JSON.stringify(input)).rejects.toThrow(
        new RegExp(`\`ac\\(verb: "${input.verb}"\\)\` needs \`${missing}\``),
      );
    }
    expect(await rows(spec.id)).toHaveLength(0);
  });

  it("each verb refuses an argument another verb owns instead of dropping it, before any write", async () => {
    const spec = await makeSpec("Forbids");
    const dec = await withDecision(spec);
    await run("ac", { verb: "create", ref: spec.ref, kind: "scope", statement: "Kept." });
    const ac = `${spec.ref}/acs/ac-1`;
    const before = await rows(spec.id);
    for (const [verb, extra] of [
      ["create", { ref: spec.ref, kind: "scope", statement: "s", decision_ref: dec }],
      ["update", { ref: ac, statement: "Changed.", kind: "implementation" }],
      ["update", { ref: ac, statement: "Changed.", status: "proposed" }],
      ["update", { ref: ac, statement: "Changed.", parent_decision_ref: dec }],
      ["link", { ref: ac, decision_ref: dec, statement: "Changed." }],
      ["link", { ref: ac, decision_ref: dec, parent_decision_ref: dec }],
    ] as const) {
      await expect(run("ac", { verb, ...extra }), `${verb} ${Object.keys(extra)}`).rejects.toThrow(
        new RegExp(`\`ac\\(verb: "${verb}"\\)\` does not take`),
      );
    }
    expect(await rows(spec.id)).toEqual(before);
    expect(await decisionLinks(before[0].id)).toHaveLength(0);
  });

  it("names the verb when a ref has the wrong kind", async () => {
    const spec = await makeSpec("Wrong kind");
    await expect(run("ac", { verb: "update", ref: spec.ref, statement: "s" })).rejects.toThrow(
      /`ac\(verb: "update"\)` expects an ac ref; got/,
    );
  });
});

describe("ac_supersession(verb: propose | accept | reject)", () => {
  // spec-583 dec-5: an accept carrying a replacement rewrites the criterion IN PLACE
  // under the same handle — no retirement, no successor.
  it("propose changes nothing; accept rewrites the criterion in place under the same handle", async () => {
    const spec = await makeSpec("Supersede");
    const dec = await withDecision(spec);
    await run("ac", { verb: "create", ref: spec.ref, kind: "scope", statement: "Rows are cached." });
    const out = await run("ac_supersession", {
      verb: "propose",
      reason: "A one-line reason for the Inbox.",
      ref: `${spec.ref}/acs/ac-1`,
      decision_ref: dec,
      proposed_statement: "Rows are not cached.",
    });
    const proposal = out.match(/ref: (\S+\/comments\/c-\d+)\)/)![1];
    // The way through names the live call, with the proposal's own ref.
    expect(out).toContain(`ac_supersession({ verb: 'accept', ref: '${proposal}' })`);
    expect((await rows(spec.id)).map((r) => [r.statement, r.status])).toEqual([["Rows are cached.", "active"]]);

    // accept takes the proposal's ref and nothing else.
    await expect(
      run("ac_supersession", { verb: "accept", ref: proposal, proposed_statement: "Something else." }),
    ).rejects.toThrow(/`ac_supersession\(verb: "accept"\)` does not take `proposed_statement`/);
    await expect(run("ac_supersession", { verb: "accept", ref: `${spec.ref}/acs/ac-1` })).rejects.toThrow(
      /`ac_supersession\(verb: "accept"\)` takes a proposal comment ref/,
    );

    const accepted = await run("ac_supersession", { verb: "accept", ref: proposal });
    expect(accepted).toMatch(/^Revised ref: .*\/acs\/ac-1 in place/);
    expect(accepted).toMatch(/no retag is needed/);
    // spec-583 dec-5 point 4: a PASS after the change proves it and an earlier FAILURE
    // still counts — never "reads untested", which a red tagged test contradicts.
    tagAc("mindset-prod/memex-building-itself/specs/spec-583/acs/ac-22");
    expect(accepted).not.toMatch(/reads UNTESTED/i);
    expect(accepted).toMatch(/passes after this change/i);
    expect(accepted).toMatch(/earlier failure still counts/i);
    expect((await rows(spec.id)).map((r) => [r.statement, r.status])).toEqual([["Rows are not cached.", "active"]]);
  });

  it("reject closes the proposal and leaves the criterion as it was", async () => {
    const spec = await makeSpec("Reject");
    const dec = await withDecision(spec);
    await run("ac", { verb: "create", ref: spec.ref, kind: "scope", statement: "Stays." });
    const out = await run("ac_supersession", { verb: "propose", reason: "A one-line reason for the Inbox.", ref: `${spec.ref}/acs/ac-1`, decision_ref: dec });
    const proposal = out.match(/ref: (\S+\/comments\/c-\d+)\)/)![1];
    // reject, like accept, takes the proposal's ref and nothing else.
    await expect(run("ac_supersession", { verb: "reject", ref: proposal, rationale: "No." })).rejects.toThrow(
      /`ac_supersession\(verb: "reject"\)` does not take `rationale`/,
    );
    expect(await run("ac_supersession", { verb: "reject", ref: proposal })).toEqual(leads(`Rejected ref: ${proposal}. The criterion is unchanged.`));
    expect((await rows(spec.id)).map((r) => [r.statement, r.status])).toEqual([["Stays.", "active"]]);
  });

  it("propose needs the superseding decision", async () => {
    const spec = await makeSpec("Propose needs");
    await expect(run("ac_supersession", { verb: "propose", reason: "A one-line reason for the Inbox.", ref: `${spec.ref}/acs/ac-1` })).rejects.toThrow(
      /`ac_supersession\(verb: "propose"\)` needs `decision_ref`/,
    );
  });
});

describe("the old names keep working through the alias layer (ac-11)", () => {
  it("create_ac, update_ac, link_ac_to_decision (ac_ref renamed to ref) and delete_ac reach the same rows", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-511/acs/ac-24"); // old names dispatch to their replacement (scope)
    tagAc(AC_ALIAS);
    const spec = await makeSpec("Aliases");
    const dec = await withDecision(spec);
    const ac = `${spec.ref}/acs/ac-1`;
    await runRetired("create_ac", { ref: spec.ref, kind: "scope", statement: "Old create." });
    await runRetired("update_ac", { ref: ac, statement: "Old update." });
    await runRetired("link_ac_to_decision", { ac_ref: ac, decision_ref: dec });
    const [row] = await rows(spec.id);
    expect(row.statement).toBe("Old update.");
    expect(await decisionLinks(row.id)).toHaveLength(1);
    expect(await runRetired("delete_ac", { ref: ac })).toEqual(leads(`Deleted ref: ${ac}`));
    expect(await rows(spec.id)).toHaveLength(0);
  });

  it("the three supersession names reach the same proposal flow", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-511/acs/ac-24"); // old names dispatch to their replacement (scope)
    tagAc(AC_ALIAS);
    const spec = await makeSpec("Supersession aliases");
    const dec = await withDecision(spec);
    await runRetired("create_ac", { ref: spec.ref, kind: "scope", statement: "One." });
    await runRetired("create_ac", { ref: spec.ref, kind: "scope", statement: "Two." });
    const first = await runRetired("propose_ac_supersession", { reason: "A one-line reason for the Inbox.", ref: `${spec.ref}/acs/ac-1`, decision_ref: dec });
    const second = await runRetired("propose_ac_supersession", { reason: "A one-line reason for the Inbox.", ref: `${spec.ref}/acs/ac-2`, decision_ref: dec });
    const refOf = (out: string) => out.match(/ref: (\S+\/comments\/c-\d+)\)/)![1];
    await runRetired("accept_ac_supersession", { ref: refOf(first) });
    await runRetired("reject_ac_supersession", { ref: refOf(second) });
    expect((await rows(spec.id)).map((r) => [r.statement, r.status])).toEqual([
      ["One.", "superseded"],
      ["Two.", "active"],
    ]);
  });
});
