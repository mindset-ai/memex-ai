// spec-623 t-1 — after an agent files a proposal, the response hands the decision
// back to the conversation it came from.
//
// The incident (spec-623 Overview): an agent proposed two AC supersessions and told
// the user to "accept it in the interface". There is no Accept control anywhere in
// the web app (spec-143 dec-3), so the user went looking for a button that does not
// exist. What worked was the agent asking "shall I accept it?" and calling the verb
// on yes. dec-2 makes that the default: both propose verbs end with the same consent
// handoff, built once in @memex/shared [per std-15] so the two cannot drift apart.
//
// Asserted on the response text the agent actually receives, through the real
// dispatch, for both proposal kinds.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { renderProposalDecisionHandoff } from "@memex/shared";
import { db } from "../db/connection.js";
import { memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { createStandard } from "../services/standards.js";
import { createClause } from "../services/clauses.js";
import { executeServerTool } from "../agent/tools.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-623/acs";
const AC_1 = `${SPEC}/ac-1`;
const AC_2 = `${SPEC}/ac-2`;
const AC_5 = `${SPEC}/ac-5`;
const AC_6 = `${SPEC}/ac-6`;

let memexId: string;
let slug: string;
let userId: string;

const run = (tool: string, input: Record<string, unknown>): Promise<string> =>
  executeServerTool(memexId, tool, input, userId);

/** The proposal ref a propose response leads with. */
const proposalRefIn = (out: string): string => out.match(/ref: (\S+\/comments\/c-\d+)\)/)![1];

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("p623");
  memexId = seeded.memexId;
  slug = seeded.slug;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

describe("ac_supersession(verb: 'propose') hands the decision back to the conversation", () => {
  let out: string;
  let proposal: string;

  beforeAll(async () => {
    const doc = await createDocDraft(memexId, "Handoff", "purpose", "spec");
    await updateDocStatus(memexId, doc.id, "specify");
    const spec = `${slug}/main/specs/${doc.handle}`;
    await run("decision", { verb: "create", ref: spec, title: "Which cache?" });
    await run("ac", { verb: "create", ref: spec, kind: "scope", statement: "Rows are cached." });
    out = await run("ac_supersession", {
      verb: "propose",
      reason: "A one-line reason for the Inbox.",
      ref: `${spec}/acs/ac-1`,
      decision_ref: `${spec}/decisions/dec-1`,
      proposed_statement: "Rows are not cached.",
    });
    proposal = proposalRefIn(out);
  });

  it("asks the user here, and decides only on an explicit answer naming this proposal", () => {
    tagAc(AC_1);
    tagAc(AC_5);
    expect(out).toMatch(/ask the user/i);
    expect(out).toMatch(/explicit/i);
    expect(out).toContain(`ac_supersession({ verb: 'accept', ref: '${proposal}' })`);
    expect(out).toContain(`ac_supersession({ verb: 'reject', ref: '${proposal}' })`);
  });

  it("names the Drift Inbox only as the way to decide later, and never a control that does not exist", () => {
    tagAc(AC_1);
    // ac-5 still names "Discuss with Agent"; spec-669 dec-8 renamed the row's way out to
    // the copy button (spec-697: "Ask your agent to resolve this") and Discuss, and spec-623 c-3 proposes the matching wording. Tag ac-5
    // again once that proposal is accepted.
    expect(out).toMatch(/Drift Inbox/);
    // spec-697: the row's copy button is labelled by the Scaffold's drift-item node.
    expect(out).toMatch(/Ask your agent to resolve this/);
    expect(out).toMatch(/\bDiscuss\b/);
    expect(out).toMatch(/no Accept control/);
    expect(out).toMatch(/later/i);
    // The sentence the agent turned into "accept it in the interface".
    expect(out).not.toMatch(/a human accepts it/i);
  });

  it("carries exactly the shared handoff, not a copy of it", () => {
    tagAc(AC_6);
    expect(out).toContain(renderProposalDecisionHandoff({ proposalRef: proposal, subject: "criterion" }));
  });
});

describe("standard(verb: 'propose-change') carries the same handoff", () => {
  let out: string;
  let proposal: string;

  beforeAll(async () => {
    const std = await createStandard(memexId, {
      title: "Handoff rule",
      sections: [{ sectionType: "rule", content: "Original rule body." }],
    });
    const section = std.sections.find((s) => s.sectionType === "rule")!;
    const clause = await createClause(memexId, section.id, "Original rule body.");
    out = await run("standard", {
      verb: "propose-change",
      reason: "A one-line reason for the Inbox.",
      operations: [{ op: "edit", ref: `${slug}/main/standards/${std.handle}/clauses/cl-${clause.seq}`, body: "Corrected." }],
      rationale: "spec-623",
    });
    proposal = proposalRefIn(out);
  });

  it("no longer ends at 'Proposed change recorded': it asks the user and names the deciding calls", () => {
    tagAc(AC_2);
    expect(out).toMatch(/^Proposed change recorded/);
    expect(out).toMatch(/ask the user/i);
    expect(out).toContain(`standard({ verb: 'accept-change', ref: '${proposal}' })`);
    expect(out).toContain(`comment({ verb: 'resolve', ref: '${proposal}', resolution: 'rejected' })`);
    expect(out).toMatch(/Drift Inbox/);
  });

  it("is built from the same source as the criterion handoff", () => {
    tagAc(AC_2);
    tagAc(AC_6);
    expect(out).toContain(renderProposalDecisionHandoff({ proposalRef: proposal, subject: "standard" }));
  });
});
