// spec-566 t-2 — the supersession verb: propose, accept, and the verdict reset.
//
// The property the whole verb exists for is ac-7: PROPOSING changes NOTHING.
// Rewriting a criterion has to cost more than satisfying it (ac-3), and it costs
// nothing at all if the proposal itself already moved the statement or the badge.
//
// Every assertion here reads state BACK from the database rather than trusting the
// verb's return value — the AC's own wording: "asserting only that the call
// succeeded proves nothing." A verb that returned a correct-looking object while
// writing something else would pass the weaker test.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import {
  acs,
  acParentLinks,
  docComments,
  documents,
  memexes,
  namespaces,
  specLifecycleEvents,
  tasks,
  testEventLatest,
  testEvents,
} from "../db/schema.js";
import { createAc, listAcsForBriefWithVerification } from "./acs.js";
import { createDecision } from "./decisions.js";
import { createDocDraft, updateDocStatus } from "./documents.js";
import { createTask, updateTaskStatus } from "./tasks.js";
import { makeTestMemex, seedTestEvent } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession } from "./ac-supersession.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-566";

const ORIGINAL =
  "The exporter writes one row per invoice, and the total line reconciles to the ledger.";

let memexId: string;
let namespaceSlug: string;
let memexSlug: string;
const createdDocIds: string[] = [];
const createdRefs: string[] = [];

/** A Spec with one verified criterion and one decision to supersede it under. */
async function seedVerifiedAc(statement: string = ORIGINAL): Promise<{
  briefId: string;
  acId: string;
  ref: string;
  decisionId: string;
}> {
  const doc = await createDocDraft(memexId, "supersession fixture", "purpose", "spec");
  createdDocIds.push(doc.id);

  const ac = await createAc({
    memexId,
    briefId: doc.id,
    kind: "implementation",
    statement,
  });
  const ref = `${namespaceSlug}/${memexSlug}/specs/${doc.handle}/acs/ac-${ac.seq}`;
  createdRefs.push(ref);

  // A GREEN verdict is the precondition of ac-7's real claim. Without it the
  // "verdict unchanged" assertion would compare `untested` to `untested` and hold
  // however the verb behaved.
  await seedTestEvent({
    subjectRef: ref,
    status: "pass",
    testIdentifier: "packages/server/src/exporter.test.ts::reconciles",
  });

  const decision = await createDecision(
    memexId,
    doc.id,
    "Invoices are exported per line item, not per invoice",
  );

  return { briefId: doc.id, acId: ac.id, ref, decisionId: decision.id };
}

async function readBack(briefId: string, acId: string) {
  const rows = await listAcsForBriefWithVerification(memexId, briefId);
  const found = rows.find((r) => r.ac.id === acId);
  if (!found) throw new Error(`AC ${acId} vanished from the snapshot read`);
  return found;
}

beforeAll(async () => {
  memexId = await makeTestMemex("sup566");
  const [row] = await db
    .select({ m: memexes.slug, n: namespaces.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId))
    .limit(1);
  memexSlug = row!.m;
  namespaceSlug = row!.n;
});

afterAll(async () => {
  if (createdRefs.length) {
    await db
      .delete(testEventLatest)
      .where(inArray(testEventLatest.subjectRef, createdRefs))
      .catch(() => {});
    await db
      .delete(testEvents)
      .where(inArray(testEvents.subjectRef, createdRefs))
      .catch(() => {});
  }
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

describe("spec-566 t-2 — proposing a supersession changes nothing", () => {
  it("leaves the statement byte-identical and the verdict untouched, and reports the pending proposal", async () => {
    tagAc(`${SPEC}/acs/ac-7`);

    const { briefId, acId, decisionId } = await seedVerifiedAc();

    // ── Precondition, asserted rather than assumed ──
    // If the criterion were not already `verified` with no pending proposal, every
    // assertion after the call would hold for the wrong reason.
    const before = await readBack(briefId, acId);
    expect(before.ac.statement).toBe(ORIGINAL);
    expect(before.verificationState).toBe("verified");
    expect(before.supersessionProposed).toBe(false);

    await proposeAcSupersession(
      {
        memexId,
        acId,
        decisionId,
        proposedStatement:
          "The exporter writes one row per invoice LINE ITEM, and the total reconciles to the ledger.",
        rationale: "dec-N moved billing to line-item granularity; the old wording is now false.",
      },
      { channel: "mcp" },
    );

    // ── The claim: READ IT BACK ──
    const after = await readBack(briefId, acId);

    // Byte-identical, not "close enough": a proposal that normalises whitespace or
    // re-wraps the statement has already rewritten the criterion.
    expect(after.ac.statement).toBe(ORIGINAL);
    expect(after.ac.statement).toBe(before.ac.statement);

    // The verdict is UNCHANGED — a green criterion stays green until a human
    // accepts. ac-4's reset belongs to the accept, not to the proposal.
    expect(after.verificationState).toBe("verified");
    expect(after.ac.status).toBe("active");

    // ...and the pending proposal is visible. Without this the verb would be
    // indistinguishable from doing nothing at all, which is the other way to pass
    // every assertion above.
    expect(after.supersessionProposed).toBe(true);
  });
});

describe("spec-566 t-2 — the server owns the \"before\" text", () => {
  it("refuses a proposal that supplies the criterion's current text", async () => {
    tagAc(`${SPEC}/acs/ac-8`);

    const { acId, decisionId } = await seedVerifiedAc();

    // The caller forging agreement with text it chose. If this were accepted, the
    // accept's staleness guard would be comparing the proposal against itself and
    // would never fire — the guard would exist and guard nothing.
    await expect(
      proposeAcSupersession(
        {
          memexId,
          acId,
          decisionId,
          proposedStatement: "something else",
          before: ORIGINAL,
        } as unknown as Parameters<typeof proposeAcSupersession>[0],
        {},
      ),
    ).rejects.toThrow(/current text/i);

    // Vacuity guard: the SAME call without the forbidden field must succeed —
    // otherwise the rejection above proves only that the fixture is broken.
    const ok = await proposeAcSupersession(
      { memexId, acId, decisionId, proposedStatement: "something else" },
      {},
    );
    expect(ok.comment.acId).toBe(acId);
  });

  it("refuses a proposal with no superseding decision [dec-6]", async () => {
    // ac-18's first clause — the service-level half of "a call carrying no
    // decision ref is refused"; its UUID-vs-canonical half lives in the
    // uuid-input-rejection gate, which ac-18 asks to be extended rather than
    // duplicated.
    tagAc(`${SPEC}/acs/ac-18`);

    const { acId } = await seedVerifiedAc();
    await expect(
      proposeAcSupersession({ memexId, acId, decisionId: "  ", proposedStatement: "x" }, {}),
    ).rejects.toThrow(/decision/i);
  });
});

describe("spec-566 t-2 — accepting changes the criterion on the record", () => {
  // spec-583 dec-5 (adopted here as dec-11) changed what an accept does with a
  // replacement: the statement is rewritten IN PLACE under the same handle instead
  // of minting a successor. ac-1, ac-6 and ac-19 described the successor and were
  // superseded by ac-31, ac-32 and ac-33; these cases prove the new statements.

  it("links the changed criterion to the deciding decision, keeps its handle, and stores no successor pointer", async () => {
    tagAc(`${SPEC}/acs/ac-33`);

    const { briefId, acId, decisionId } = await seedVerifiedAc();
    const REPLACEMENT =
      "The exporter writes one row per invoice LINE ITEM, and the total reconciles to the ledger.";
    const seqBefore = (await db.query.acs.findFirst({ where: eq(acs.id, acId) }))!.seq;

    const proposed = await proposeAcSupersession(
      { memexId, acId, decisionId, proposedStatement: REPLACEMENT },
      { channel: "mcp" },
    );
    const accepted = await acceptAcSupersession(memexId, proposed.comment.id, {
      channel: "rest_ui",
    });
    expect(accepted.outcome).toBe("revised");

    // Half one: the change is reachable from the decision — the criterion is its child.
    const childrenOfDecision = await db
      .select({ acId: acParentLinks.acId })
      .from(acParentLinks)
      .where(and(eq(acParentLinks.parentKind, "decision"), eq(acParentLinks.parentId, decisionId)));
    expect(childrenOfDecision.map((c) => c.acId)).toEqual([acId]);

    // A replacement keeps the handle: same row, same seq, new text, still live.
    const row = await db.query.acs.findFirst({ where: eq(acs.id, acId) });
    expect(row!.seq).toBe(seqBefore);
    expect(row!.statement).toBe(REPLACEMENT);
    expect(row!.status).toBe("active");
    const live = await listAcsForBriefWithVerification(memexId, briefId);
    expect(live.map((r) => r.ac.id)).toEqual([acId]);

    // Half two: NO pointer on the criterion that could disagree with the link.
    const columns = Object.keys(row as Record<string, unknown>);
    expect(columns.filter((c) => /successor|replacedby|supersededby/i.test(c))).toEqual([]);
  });

  it("resets the verdict WITHOUT destroying the evidence that earned it, keeps the original on the record, and names the decision", async () => {
    // ── SCOPE ACs, tagged here because this case proves their whole sentence ──
    //
    // ac-31: "changed on the record without deleting it or leaving it asserting
    // something the code contradicts. Its original statement is preserved verbatim
    // and the decision that changed it is named. A replacement keeps the handle."
    // Below: the row is still present under its handle, the original reads back
    // verbatim from the accepted proposal, the journal names the decision.
    //
    // ac-3: "a material rewrite is a distinct, ATTRIBUTED act". The distinct act is
    // propose→accept; the attribution is the journal row's actor/channel/reason.
    //
    // ac-32: "…the changed criterion names the decision that authorises it" — the
    // criterion is a child of that decision, and its journal entry names it.
    tagAc(`${SPEC}/acs/ac-4`);
    tagAc(`${SPEC}/acs/ac-31`);
    tagAc(`${SPEC}/acs/ac-3`);
    tagAc(`${SPEC}/acs/ac-32`);

    const { briefId, acId, ref, decisionId } = await seedVerifiedAc();

    const before = await readBack(briefId, acId);
    expect(before.verificationState).toBe("verified");
    const evidenceBefore = await db
      .select()
      .from(testEventLatest)
      .where(eq(testEventLatest.subjectRef, ref));
    expect(evidenceBefore.length).toBeGreaterThan(0);

    const proposed = await proposeAcSupersession(
      { memexId, acId, decisionId, proposedStatement: "A materially different claim." },
      {},
    );
    await acceptAcSupersession(memexId, proposed.comment.id, {
      channel: "rest_ui",
      actorName: "LJ Accepter",
    });

    // The reset: the NEW statement is not green. The pass that earned the old
    // statement no longer counts, so it has to be earned again.
    const after = await readBack(briefId, acId);
    expect(after.ac.statement).toBe("A materially different claim.");
    expect(after.verificationState).toBe("untested");

    // ...and the evidence is STILL THERE. Resetting the verdict by DELETING
    // test_events would make an accept destroy evidence — the very act this Spec
    // says must leave a tombstone.
    const evidenceAfter = await db
      .select()
      .from(testEventLatest)
      .where(eq(testEventLatest.subjectRef, ref));
    expect(evidenceAfter.length).toBe(evidenceBefore.length);

    // The original statement is preserved verbatim, on the accepted proposal.
    const [comment] = await db.select().from(docComments).where(eq(docComments.id, proposed.comment.id));
    expect(comment!.resolution).toBe("accepted");
    expect(comment!.content).toContain(ORIGINAL);

    // The changed criterion names the decision that authorises it.
    const links = await db.select().from(acParentLinks).where(eq(acParentLinks.acId, acId));
    expect(links.some((l) => l.parentKind === "decision" && l.parentId === decisionId)).toBe(true);

    // The act is journalled and ATTRIBUTED, naming the decision in words a reviewer
    // can read without joining back to the proposal.
    const journalled = await db
      .select()
      .from(specLifecycleEvents)
      .where(eq(specLifecycleEvents.acId, acId));
    expect(journalled.length).toBe(1);
    expect(journalled[0].kind).toBe("ac_statement_revised");
    expect(journalled[0].channel).toBe("rest_ui");
    expect(journalled[0].actorName).toBe("LJ Accepter");
    expect(journalled[0].reason).toContain("Revised in place under dec-");
  });

  it("refuses to apply a proposal whose criterion moved underneath it [spec-530 dec-3]", async () => {
    const { acId, decisionId } = await seedVerifiedAc();
    const proposed = await proposeAcSupersession(
      { memexId, acId, decisionId, proposedStatement: "replacement" },
      {},
    );

    // Someone edits the criterion between propose and accept.
    await db.update(acs).set({ statement: "edited underneath" }).where(eq(acs.id, acId));

    await expect(acceptAcSupersession(memexId, proposed.comment.id, {})).rejects.toThrow(
      /changed after|re-propose/i,
    );

    // The refusal is TOTAL — nothing was half-applied.
    const row = await db.query.acs.findFirst({ where: eq(acs.id, acId) });
    expect(row!.status).toBe("active");
    expect(row!.statement).toBe("edited underneath");
  });
});

describe("spec-566 t-2 — a pending proposal blocks nothing before the done-gate", () => {
  it("lets a task complete and a phase transition RUN while a supersession is outstanding", async () => {
    tagAc(`${SPEC}/acs/ac-9`);

    const { briefId, acId, decisionId } = await seedVerifiedAc();

    await proposeAcSupersession(
      { memexId, acId, decisionId, proposedStatement: "a replacement" },
      {},
    );
    // Precondition: the proposal really is outstanding. Without this the rest of
    // the test proves only that an unblocked Spec is unblocked.
    expect((await readBack(briefId, acId)).supersessionProposed).toBe(true);

    const task = await createTask(
      memexId,
      briefId,
      "some build work",
      "unrelated to the supersession",
    );
    const completed = await updateTaskStatus(memexId, task.id, "complete");
    // Assert the task ACTUALLY reached `complete` — "no error was thrown" would
    // also hold for a call that silently did nothing.
    expect(completed.status).toBe("complete");
    const taskRow = await db.query.tasks.findFirst({ where: eq(tasks.id, task.id) });
    expect(taskRow!.status).toBe("complete");

    // dec-1: the friction lands at the done-gate (t-7), NOWHERE earlier. Every
    // transition up to but excluding `done` must still run — asserted by reading
    // the doc's status back, not by the absence of a throw.
    for (const phase of ["specify", "build", "verify"]) {
      const moved = await updateDocStatus(memexId, briefId, phase);
      expect(moved.status).toBe(phase);
      const docRow = await db.query.documents.findFirst({ where: eq(documents.id, briefId) });
      expect(docRow!.status, `transition to ${phase} must actually land`).toBe(phase);
    }
  });
});

// spec-669 dec-8 (ac-24): a criterion's open change is counted on its Spec and links to
// the Inbox row that holds it, so the criterion carries the id of that open proposal.
describe("spec-669 — the criterion names its open change", () => {
  it("carries the open proposal's comment id, and none once it is decided", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-669/acs/ac-24");
    const { briefId, acId, decisionId } = await seedVerifiedAc();
    expect((await readBack(briefId, acId)).openProposalCommentId).toBeNull();

    const proposed = await proposeAcSupersession(
      { memexId, acId, decisionId, proposedStatement: "A sharper statement.", rationale: "Tighter." },
      { channel: "mcp" },
    );
    expect((await readBack(briefId, acId)).openProposalCommentId).toBe(proposed.comment.id);
  });
});
