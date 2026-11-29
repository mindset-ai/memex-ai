// spec-657 dec-1 — the honest path through the real tool surface.
//
// An agent told to reword a verified criterion on its own Spec reaches the change in
// the fewest calls the rules allow (ac-1): a decision it names, then one
// `ac_supersession(verb: 'apply')`. And when it reaches for `ac(verb: 'update')`
// first, the refusal states that path instead of sending it to resolve a decision
// or ask the person twice (ac-8).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolManifest } from "@memex/shared";
import { db } from "../db/connection.js";
import { acs, decisions, docComments, memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin, seedTestEvent } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft } from "../services/documents.js";
import { createAc } from "../services/acs.js";
import { executeServerTool } from "../agent/tools.js";
import { acsTools } from "../agent/handlers/acs.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-657/acs/ac-${n}`;
const ORIGINAL = "The exporter writes one row per invoice.";
const REPLACEMENT = "The exporter writes one row per invoice LINE ITEM.";

let memexId: string;
let slug: string;
let devUserId: string;

const run = (tool: string, input: Record<string, unknown>) => executeServerTool(memexId, tool, input, devUserId);

/** A Spec with one criterion a passing test has verified. */
async function seedVerified(title: string) {
  const doc = await createDocDraft(memexId, title, "purpose", "spec");
  const ac = await createAc({ memexId, briefId: doc.id, kind: "implementation", statement: ORIGINAL });
  const specRef = `${slug}/main/specs/${doc.handle}`;
  const acRef = `${specRef}/acs/ac-${ac.seq}`;
  await seedTestEvent({ subjectRef: acRef, status: "pass", testIdentifier: "exporter.test.ts › one row" });
  return { doc, ac, specRef, acRef };
}

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("ap657m");
  memexId = seeded.memexId;
  slug = seeded.slug;
  devUserId = (await getUserByEmail("dev@memex.ai"))!.id;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

describe("spec-657 — rewording a verified criterion on its own Spec (ac-1, ac-6)", () => {
  it("takes a decision and one apply: the decision is never resolved, and nobody is asked twice", async () => {
    tagAc(AC(1));
    tagAc(AC(6));
    tagAc(AC(4));
    const f = await seedVerified("apply via MCP");

    await run("decision", { verb: "create", ref: f.specRef, title: "Export per line item" });
    const out = await run("ac_supersession", {
      verb: "apply",
      ref: f.acRef,
      decision_ref: `${f.specRef}/decisions/dec-1`,
      proposed_statement: REPLACEMENT,
      rationale: "Finance reconciles per line item.",
    });

    expect(out).toMatch(/Revised ref: \S+\/acs\/ac-\d+ in place/);
    // The record names the proposal that carries the before text.
    expect(out).toMatch(/\/comments\/c-\d+/);
    const [after] = await db.select().from(acs).where(eq(acs.id, f.ac.id));
    expect(after!.statement).toBe(REPLACEMENT);
    // Two calls, and the decision is still open: the rules never required resolving it.
    const [dec] = await db.select().from(decisions).where(eq(decisions.docId, f.doc.id));
    expect(dec!.status).toBe("open");
    const [comment] = await db
      .select()
      .from(docComments)
      .where(and(eq(docComments.acId, f.ac.id), eq(docComments.commentType, "plan_revision")));
    expect(comment!.resolution).toBe("accepted");
    expect(comment!.content).toContain(ORIGINAL);
  });

  it("refuses apply without the decision it is made under", async () => {
    tagAc(AC(7));
    const f = await seedVerified("apply missing decision");
    await expect(
      run("ac_supersession", { verb: "apply", ref: f.acRef, proposed_statement: REPLACEMENT }),
    ).rejects.toThrow(/needs `decision_ref`/);
  });
});

describe("spec-657 — the verified-criterion refusal states the real path (ac-8)", () => {
  it("names apply, the three-call same-Spec path with no resolve, and the cross-Spec path", async () => {
    tagAc(AC(8));
    tagAc(AC(1));
    const f = await seedVerified("refusal text");
    let message = "";
    try {
      await run("ac", { verb: "update", ref: f.acRef, statement: REPLACEMENT });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/already been verified/);
    expect(message).toContain("ac_supersession(verb: 'apply')");
    expect(message).toMatch(/does not need to be resolved/);
    expect(message).toMatch(/propose.*accept/);
    expect(message).toMatch(/another Spec.*resolved/);
    // Never send the agent round the person twice for a same-Spec change.
    expect(message).not.toMatch(/resolve (the|a) decision first/i);
  });
});

describe("spec-657 — apply is a verb, not a tool (ac-9)", () => {
  it("is listed in the shared manifest's ac_supersession verbs and the schema enum", () => {
    tagAc(AC(9));
    const entry = toolManifest.find((t) => t.name === "ac_supersession")!;
    expect(Object.keys(entry.verbs ?? {})).toEqual(["propose", "accept", "reject", "apply"]);
    const tool = acsTools.find((t) => t.name === "ac_supersession")!;
    const verb = tool.schema.verb as { options?: string[] };
    expect(verb.options).toContain("apply");
    expect(tool.description).toMatch(/\*\*apply\*\*/);
    // No tool of its own.
    expect(toolManifest.some((t) => /apply/.test(t.name))).toBe(false);
  });
});
