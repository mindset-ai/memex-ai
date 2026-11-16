// spec-583 t-6 (dec-3 points 1–2) — a criterion on a CLOSED Spec cannot be changed
// on that Spec's own authority without a reopen on the record.
//
// spec-566 dec-9 already makes `update_ac` refuse on a done Spec. The supersession
// verb had no such guard, so it was a side door around dec-9: propose on a closed
// Spec, accept, and the criterion changed without anyone reopening anything. Since
// spec-583 dec-5 the accept rewrites the criterion IN PLACE, so the side door now
// rewrites a closed Spec's record directly.
//
// Two doors, both closed:
//   • propose on a done Spec (ac-24);
//   • accept of a proposal filed while the Spec was open, after the Spec closed
//     through the done-gate override (ac-25) — the override clears the gate WITH the
//     proposal still open, so a propose-time check alone would not hold.
//
// Every proposal here is same-Spec. A decision from ANOTHER Spec is not the closed
// Spec changing itself, so this door does not apply to it (dec-6, issue-2) — see
// spec-583-cross-spec-propose.integration.test.ts.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acs, docComments, documents, memexes, namespaces, specLifecycleEvents } from "../db/schema.js";
import { createAc } from "./acs.js";
import { createDecision } from "./decisions.js";
import { createDocDraft, updateDocStatus } from "./documents.js";
import { overrideDoneGate } from "./done-gate.js";
import { makeTestMemex } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession } from "./ac-supersession.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-583/acs";
const ORIGINAL = "The exporter writes one row per invoice.";
const REPLACEMENT = "The exporter writes one row per invoice LINE ITEM.";

let memexId: string;
const createdDocIds: string[] = [];

async function seedSpec() {
  const doc = await createDocDraft(memexId, "closed-spec fixture", "purpose", "spec");
  createdDocIds.push(doc.id);
  const ac = await createAc({ memexId, briefId: doc.id, kind: "implementation", statement: ORIGINAL });
  const decision = await createDecision(memexId, doc.id, "Export per line item");
  return { briefId: doc.id, acId: ac.id, decisionId: decision.id };
}

async function closeSpec(briefId: string) {
  await updateDocStatus(memexId, briefId, "verify");
  await updateDocStatus(memexId, briefId, "done");
}

beforeAll(async () => {
  memexId = await makeTestMemex("cs583");
});

afterAll(async () => {
  await db.delete(specLifecycleEvents).where(eq(specLifecycleEvents.memexId, memexId)).catch(() => {});
  if (createdDocIds.length) {
    await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  }
  const [row] = await db
    .select({ namespaceId: memexes.namespaceId })
    .from(memexes)
    .where(eq(memexes.id, memexId))
    .limit(1);
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId)).catch(() => {});
});

describe("spec-583 t-6 — propose on a closed Spec", () => {
  it("is refused with the reopen-first two-step message, and writes no proposal", async () => {
    tagAc(`${SPEC}/ac-24`);
    tagAc(`${SPEC}/ac-3`);

    const f = await seedSpec();
    await closeSpec(f.briefId);
    // Precondition, asserted: the Spec really is closed.
    const [doc] = await db.select().from(documents).where(eq(documents.id, f.briefId));
    expect(doc!.status).toBe("done");

    const err = await proposeAcSupersession(
      { memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT },
      { channel: "mcp" },
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    const message = String((err as Error).message);
    // Two steps, in order: reopen on the record, then propose.
    expect(message).toMatch(/closed/i);
    expect(message).toMatch(/reopen/i);
    expect(message).toMatch(/ac_supersession\(verb: 'propose'\)/);

    const proposals = await db.select().from(docComments).where(eq(docComments.acId, f.acId));
    expect(proposals).toHaveLength(0);
  });

  it("is allowed again once the Spec is reopened on the record", async () => {
    tagAc(`${SPEC}/ac-3`);

    const f = await seedSpec();
    await closeSpec(f.briefId);
    await updateDocStatus(memexId, f.briefId, "build", { reason: "the exporter changed granularity" });

    const proposed = await proposeAcSupersession(
      { memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT },
      { channel: "mcp" },
    );
    expect(proposed.comment.acId).toBe(f.acId);
  });
});

describe("spec-583 t-6 — accept after the Spec closed through the override", () => {
  it("refuses the accept with the reopen-first message, and writes nothing", async () => {
    tagAc(`${SPEC}/ac-25`);
    tagAc(`${SPEC}/ac-3`);

    const f = await seedSpec();
    // Filed while the Spec is open — the propose-time check cannot see the close.
    const proposed = await proposeAcSupersession(
      { memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT },
      { channel: "mcp" },
    );
    await updateDocStatus(memexId, f.briefId, "verify");
    await overrideDoneGate(memexId, f.briefId, "closing over the open proposal on purpose", {
      channel: "rest_ui",
    });
    await updateDocStatus(memexId, f.briefId, "done");
    // Precondition, asserted: closed, with the proposal still open.
    const [doc] = await db.select().from(documents).where(eq(documents.id, f.briefId));
    expect(doc!.status).toBe("done");
    const [before] = await db.select().from(docComments).where(eq(docComments.id, proposed.comment.id));
    expect(before!.resolvedAt).toBeNull();

    const err = await acceptAcSupersession(memexId, proposed.comment.id, { channel: "rest_ui" }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    const message = String((err as Error).message);
    expect(message).toMatch(/closed/i);
    expect(message).toMatch(/reopen/i);

    // Nothing written: statement, stamp, proposal and journal all untouched.
    const [row] = await db.select().from(acs).where(eq(acs.id, f.acId));
    expect(row!.statement).toBe(ORIGINAL);
    expect(row!.statementChangedAt).toBeNull();
    const [after] = await db.select().from(docComments).where(eq(docComments.id, proposed.comment.id));
    expect(after!.resolvedAt).toBeNull();
    const revisions = await db
      .select()
      .from(specLifecycleEvents)
      .where(eq(specLifecycleEvents.acId, f.acId));
    expect(revisions).toHaveLength(0);
  });

  it("refuses a retire-only accept on a closed Spec the same way", async () => {
    tagAc(`${SPEC}/ac-25`);

    const f = await seedSpec();
    const proposed = await proposeAcSupersession(
      { memexId, acId: f.acId, decisionId: f.decisionId },
      { channel: "mcp" },
    );
    await updateDocStatus(memexId, f.briefId, "verify");
    await overrideDoneGate(memexId, f.briefId, "closing over the open retirement", { channel: "rest_ui" });
    await updateDocStatus(memexId, f.briefId, "done");

    await expect(acceptAcSupersession(memexId, proposed.comment.id, {})).rejects.toThrow(/reopen/i);
    const [row] = await db.select().from(acs).where(eq(acs.id, f.acId));
    expect(row!.status).toBe("active");
  });
});
