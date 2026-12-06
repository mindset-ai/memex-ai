// spec-669 t-11 (dec-8 point 5, ac-26): every drift item carries one plain sentence saying
// why it exists, and the Inbox row shows it.
//
// Driven through the real tool dispatch, because the claim is about what an agent must
// send when it files an item: a missing reason is refused before anything is written,
// and a given one comes back on the drift queue's row. The fallback for older items is
// asserted on the queue read too, not on the helper alone.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { docComments, memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "./test-helpers.js";
import { getUserByEmail } from "./users.js";
import { createDocDraft, updateDocStatus } from "./documents.js";
import { createStandard, flagDrift, scanForDecisionDrift } from "./standards.js";
import { createClause } from "./clauses.js";
import { listDriftInbox } from "./drift-inbox.js";
import { checkDriftReason, driftRowReason, DRIFT_REASON_MAX } from "./drift-reason.js";
import { executeServerTool } from "../agent/tools.js";

const AC26 = "mindset-prod/memex-building-itself/specs/spec-669/acs/ac-26";

let memexId: string;
let slug: string;
let userId: string;

const run = (tool: string, input: Record<string, unknown>): Promise<string> =>
  executeServerTool(memexId, tool, input, userId);

async function openCommentCount(): Promise<number> {
  const rows = await db
    .select({ id: docComments.id })
    .from(docComments)
    .where(and(eq(docComments.memexId, memexId), isNull(docComments.resolvedAt)));
  return rows.length;
}

async function rowFor(handle: string, commentSeq: number) {
  const page = await listDriftInbox(memexId, { docHandle: handle, limit: 200 });
  return page.items.find((r) => r.commentHandle === `c-${commentSeq}`);
}

let std: Awaited<ReturnType<typeof createStandard>>;
let sectionRef: string;
let clauseRef: string;

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("r669");
  memexId = seeded.memexId;
  slug = seeded.slug;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
  std = await createStandard(memexId, {
    title: "Unauthorized access returns 404",
    sections: [{ sectionType: "rule", content: "Return 404, not 403." }],
  });
  const section = std.sections.find((s) => s.sectionType === "rule")!;
  sectionRef = `${slug}/main/standards/${std.handle}/sections/s-${section.seq}`;
  const clause = await createClause(memexId, section.id, "Return 404, not 403.");
  clauseRef = `${slug}/main/standards/${std.handle}/clauses/cl-${clause.seq}`;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

describe("spec-669 ac-26: filing a drift item needs a one-line reason", () => {
  it("standard flag-drift refuses a missing reason and writes nothing", async () => {
    tagAc(AC26);
    const before = await openCommentCount();
    await expect(
      run("standard", { verb: "flag-drift", ref: sectionRef, observation: "upload.ts returns 403." }),
    ).rejects.toThrow(/needs `reason`/);
    expect(await openCommentCount()).toBe(before);
  });

  it("standard flag-drift stores the reason and the queue row shows it", async () => {
    tagAc(AC26);
    const out = await run("standard", {
      verb: "flag-drift",
      ref: sectionRef,
      observation: "upload.ts returns 403 for a file the caller cannot see.\n\nSee the handler.",
      reason: "  The upload handler returns 403 where the rule says 404.  ",
    });
    const seq = Number(out.match(/comments\/c-(\d+)/)![1]);
    const row = await rowFor(std.handle, seq);
    expect(row?.reason).toBe("The upload handler returns 403 where the rule says 404.");
  });

  it("standard propose-change refuses a missing reason and stores a given one", async () => {
    tagAc(AC26);
    const before = await openCommentCount();
    await expect(
      run("standard", {
        verb: "propose-change",
        operations: [{ op: "edit", ref: clauseRef, body: "Return 404." }],
        rationale: "Shorter.",
      }),
    ).rejects.toThrow(/needs `reason`/);
    expect(await openCommentCount()).toBe(before);

    const out = await run("standard", {
      verb: "propose-change",
      operations: [{ op: "edit", ref: clauseRef, body: "Return 404." }],
      rationale: "Shorter.",
      reason: "The rule says the same thing in fewer words.",
    });
    const seq = Number(out.match(/comments\/c-(\d+)/)![1]);
    expect((await rowFor(std.handle, seq))?.reason).toBe("The rule says the same thing in fewer words.");
  });

  it("ac_supersession propose refuses a missing reason and stores a given one", async () => {
    tagAc(AC26);
    const doc = await createDocDraft(memexId, "Reasons", "purpose", "spec");
    await updateDocStatus(memexId, doc.id, "specify");
    const spec = `${slug}/main/specs/${doc.handle}`;
    await run("decision", { verb: "create", ref: spec, title: "Which cache?" });
    await run("ac", { verb: "create", ref: spec, kind: "scope", statement: "Rows are cached." });
    const args = {
      verb: "propose",
      ref: `${spec}/acs/ac-1`,
      decision_ref: `${spec}/decisions/dec-1`,
      proposed_statement: "Rows are not cached.",
    };
    const before = await openCommentCount();
    await expect(run("ac_supersession", args)).rejects.toThrow(/needs `reason`/);
    expect(await openCommentCount()).toBe(before);

    const out = await run("ac_supersession", { ...args, reason: "Caching was dropped for freshness." });
    const seq = Number(out.match(/comments\/c-(\d+)/)![1]);
    expect((await rowFor(doc.handle, seq))?.reason).toBe("Caching was dropped for freshness.");
  });

  it("refuses a reason that is more than one line, or too long", () => {
    tagAc(AC26);
    expect(() => checkDriftReason("One.\nTwo.", "call")).toThrow(/one line/);
    expect(() => checkDriftReason("x".repeat(DRIFT_REASON_MAX + 1), "call")).toThrow(/at most/);
    expect(checkDriftReason("  Fine.  ", "call")).toBe("Fine.");
  });

  it("drift the server files itself carries its own reason", async () => {
    tagAc(AC26);
    const seq = (await flagDrift(memexId, std.sections[0]!.id, "body", { reason: "Server reason." })).seq;
    expect((await rowFor(std.handle, seq))?.reason).toBe("Server reason.");

    // The scan a resolved decision triggers writes one without being told.
    const cited = await createStandard(memexId, {
      title: "Cites a decision",
      sections: [{ sectionType: "rule", content: "Cache rows for an hour [per dec-77]." }],
    });
    await scanForDecisionDrift(memexId, "dec-77", "Which cache?");
    const scanned = (await listDriftInbox(memexId, { docHandle: cited.handle })).items;
    expect(scanned).toHaveLength(1);
    expect(scanned[0]!.reason).toBe("This rule cites dec-77, which has since been decided, so it may no longer match.");
  });

  it("an item with no stored reason shows the first sentence of its body", async () => {
    tagAc(AC26);
    const seq = (await flagDrift(memexId, std.sections[0]!.id, "**The handler** leaks existence. More detail follows.")).seq;
    expect((await rowFor(std.handle, seq))?.reason).toBe("The handler leaks existence.");
  });
});

describe("spec-669 ac-26: the first-sentence fallback", () => {
  it("skips a proposal's headline and payload, and reads the rationale", () => {
    tagAc(AC26);
    const body = "**Proposed change to section [rule]** — 1 edit\n\nThe rule is too long. Shorten it.\n\n~~~proposed-clauses\n{}\n~~~";
    expect(driftRowReason(null, body, "rule_change")).toBe("The rule is too long.");
  });

  it("says what the item is when the body has no rationale", () => {
    tagAc(AC26);
    const body = "**Proposed supersession** — retire\n\n(no rationale provided)\n\n```json\n{}\n```";
    expect(driftRowReason(null, body, "criterion_rewrite")).toBe("A change to this criterion is proposed.");
  });

  it("prefers the stored reason", () => {
    tagAc(AC26);
    expect(driftRowReason("Stored.", "Body sentence.", "drift")).toBe("Stored.");
  });
});
