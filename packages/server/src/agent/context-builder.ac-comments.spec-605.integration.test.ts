// spec-605 t-9, ac-30 — the in-app agent's Spec context lists the open comments
// attached to the Spec's acceptance criteria, under the criterion, with their c-N.
//
// A criterion-rewrite proposal is the comment that lives there. Before this, the
// agent working on a Spec was told its comments were the section, decision and task
// ones only, so an open proposal on one of its criteria was invisible to it.

import { afterAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { buildDocumentContext } from "./context-builder.js";
import { createAc } from "../services/acs.js";
import { proposeAcSupersession } from "../services/ac-supersession.js";
import { createDecision } from "../services/decisions.js";
import { createDocDraft } from "../services/documents.js";
import { makeTestMemex } from "../services/test-helpers.js";

const AC_30 = "mindset-prod/memex-building-itself/specs/spec-605/acs/ac-30";
const createdDocIds: string[] = [];

afterAll(async () => {
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
});

describe("buildDocumentContext: comments on a Spec's criteria (spec-605 t-9)", () => {
  it("lists an open criterion-rewrite proposal under its criterion, with its c-N", async () => {
    tagAc(AC_30);
    const memexId = await makeTestMemex("ctx-605-ac");
    const spec = await createDocDraft(memexId, "Invoice export", "purpose", "spec");
    createdDocIds.push(spec.id);
    const criterion = await createAc({
      memexId,
      briefId: spec.id,
      kind: "implementation",
      statement: "The exporter writes one row per invoice.",
    });
    const decision = await createDecision(memexId, spec.id, "Export moved to line items");
    await proposeAcSupersession(
      { memexId, acId: criterion.id, decisionId: decision.id, proposedStatement: "One row per line item.", rationale: "moved" },
      { channel: "mcp" },
    );

    const { context } = await buildDocumentContext(memexId, spec.id);
    const open = context.slice(context.indexOf("## Open Comments"));
    expect(context).toContain("## Open Comments");
    expect(open).toMatch(new RegExp(`### On ac-${criterion.seq}: The exporter writes one row per invoice\\.`));
    expect(open).toMatch(/\n- \[[^\]]+\] c-\d+: \*\*Proposed supersession\*\*/);
  });
});
