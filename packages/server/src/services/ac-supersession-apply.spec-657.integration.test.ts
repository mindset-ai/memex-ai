// spec-657 dec-1 — `ac_supersession(verb: 'apply')`: a same-Spec rewording in one
// call and ONE transaction, under a decision the caller names.
//
// What apply must not cost: the record. It leaves exactly what propose then accept
// leave (ac-6), so every assertion here reads the rows BACK and, where it can,
// compares them field by field with a propose+accept made on a twin criterion.
// What apply must not open: a quiet path. Every refusal propose or accept would
// give still applies, before anything is written (ac-7, std-53).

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
} from "../db/schema.js";
import { createAc } from "./acs.js";
import { createDecision, deleteDecision, resolveDecision } from "./decisions.js";
import { createDocDraft, updateDocStatus } from "./documents.js";
import { makeTestMemex } from "./test-helpers.js";
import { parseAcSupersessionBody } from "./ac-supersession-body.js";
import {
  acceptAcSupersession,
  applyAcSupersession,
  proposeAcSupersession,
} from "./ac-supersession.js";
import { bus, type ChangeEvent } from "./bus.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-657/acs/ac-${n}`;

const ORIGINAL = "The exporter writes one row per invoice.";
const REPLACEMENT = "The exporter writes one row per invoice LINE ITEM.";

let memexId: string;
const createdDocIds: string[] = [];

async function seedSpec(title = "apply fixture") {
  const doc = await createDocDraft(memexId, title, "purpose", "spec");
  createdDocIds.push(doc.id);
  const ac = await createAc({ memexId, briefId: doc.id, kind: "implementation", statement: ORIGINAL });
  // Deliberately left OPEN: a same-Spec decision only has to exist (spec-657 F-3).
  const decision = await createDecision(memexId, doc.id, "Export per line item");
  return { briefId: doc.id, acId: ac.id, decisionId: decision.id, decisionSeq: decision.seq };
}

async function commentsOn(acId: string) {
  return db.select().from(docComments).where(and(eq(docComments.memexId, memexId), eq(docComments.acId, acId)));
}

async function acRow(acId: string) {
  const [row] = await db.select().from(acs).where(eq(acs.id, acId));
  return row!;
}

async function journalFor(acId: string) {
  return db.select().from(specLifecycleEvents).where(eq(specLifecycleEvents.acId, acId));
}

async function linksFor(acId: string) {
  return db
    .select()
    .from(acParentLinks)
    .where(and(eq(acParentLinks.acId, acId), eq(acParentLinks.parentKind, "decision")));
}

const CTX = { channel: "mcp" as const, actorName: "apply-tester" };

beforeAll(async () => {
  memexId = await makeTestMemex("ap657");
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

describe("spec-657 dec-1 — apply rewords a criterion in one call (ac-6)", () => {
  it("revises in place under an OPEN same-Spec decision and leaves the full record", async () => {
    tagAc(AC(6));
    tagAc(AC(4));
    const f = await seedSpec();

    const result = await applyAcSupersession(
      { memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT, rationale: "Line items." },
      CTX,
    );
    expect(result.outcome).toBe("revised");

    // Same handle, new text.
    const row = await acRow(f.acId);
    expect(row.statement).toBe(REPLACEMENT);
    expect(row.status).toBe("active");
    expect(row.statementChangedAt).not.toBeNull();

    // The proposal exists, resolved accepted, carrying the before and after.
    const comments = await commentsOn(f.acId);
    expect(comments).toHaveLength(1);
    const c = comments[0]!;
    expect(c.commentType).toBe("plan_revision");
    expect(c.source).toBe("agent");
    expect(c.supersessionDecisionId).toBe(f.decisionId);
    expect(c.resolution).toBe("accepted");
    expect(c.resolvedAt).not.toBeNull();
    expect(c.docId).toBe(f.briefId);
    const body = parseAcSupersessionBody(c.content);
    expect(body).toMatchObject({ before: ORIGINAL, after: REPLACEMENT, decisionId: f.decisionId });

    // Reachable from the decision, and journalled with who did it.
    expect((await linksFor(f.acId)).map((l) => l.parentId)).toContain(f.decisionId);
    const journal = await journalFor(f.acId);
    expect(journal).toHaveLength(1);
    expect(journal[0]!.kind).toBe("ac_statement_revised");
    expect(journal[0]!.actorName).toBe("apply-tester");
    expect(journal[0]!.channel).toBe("mcp");
    expect(journal[0]!.reason).toContain(`dec-${f.decisionSeq}`);
    expect(journal[0]!.reason).toContain(`c-${c.seq}`);
  });

  it("retires with no replacement, statement preserved", async () => {
    tagAc(AC(6));
    const f = await seedSpec();
    const result = await applyAcSupersession({ memexId, acId: f.acId, decisionId: f.decisionId }, CTX);
    expect(result.outcome).toBe("superseded");
    const row = await acRow(f.acId);
    expect(row.status).toBe("superseded");
    expect(row.statement).toBe(ORIGINAL);
    const journal = await journalFor(f.acId);
    expect(journal.map((j) => j.kind)).toEqual(["ac_status_changed"]);
    expect((await commentsOn(f.acId))[0]!.resolution).toBe("accepted");
  });

  it("leaves the same records as propose then accept on a twin criterion", async () => {
    tagAc(AC(6));
    const applied = await seedSpec("apply twin A");
    const twin = await seedSpec("apply twin B");

    await applyAcSupersession(
      { memexId, acId: applied.acId, decisionId: applied.decisionId, proposedStatement: REPLACEMENT, rationale: "Why." },
      CTX,
    );
    const proposed = await proposeAcSupersession(
      { memexId, acId: twin.acId, decisionId: twin.decisionId, proposedStatement: REPLACEMENT, rationale: "Why." },
      CTX,
    );
    await acceptAcSupersession(memexId, proposed.comment.id, CTX);

    const [a] = await commentsOn(applied.acId);
    const [b] = await commentsOn(twin.acId);
    const shape = (c: typeof a) => ({
      commentType: c!.commentType,
      source: c!.source,
      authorName: c!.authorName,
      resolution: c!.resolution,
      resolved: c!.resolvedAt !== null,
      audience: c!.audience,
      seq: c!.seq,
      body: { ...parseAcSupersessionBody(c!.content), decisionId: "<decision>" },
    });
    expect(shape(a)).toEqual(shape(b));

    const ja = (await journalFor(applied.acId)).map((j) => ({ kind: j.kind, channel: j.channel, actorName: j.actorName }));
    const jb = (await journalFor(twin.acId)).map((j) => ({ kind: j.kind, channel: j.channel, actorName: j.actorName }));
    expect(ja).toEqual(jb);
    expect((await acRow(applied.acId)).statement).toBe((await acRow(twin.acId)).statement);
    expect((await linksFor(applied.acId)).length).toBe((await linksFor(twin.acId)).length);
  });

  it("emits from one mutate(): the criterion and the comment, once each", async () => {
    tagAc(AC(6));
    const f = await seedSpec();
    const seen: ChangeEvent[] = [];
    const unsubscribe = bus.subscribe({ memexId, docId: f.briefId }, (e) => seen.push(e));
    try {
      await applyAcSupersession({ memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT }, CTX);
      await new Promise((r) => setTimeout(r, 20));
    } finally {
      unsubscribe();
    }
    const keys = seen.map((e) => `${e.entity}/${e.action}`).sort();
    expect(keys).toEqual(["ac/updated", "comment/created"]);
  });
});

describe("spec-657 dec-1 — apply refuses, and writes nothing, where propose or accept would (ac-7)", () => {
  async function expectRefusedUntouched(
    f: { acId: string },
    call: () => Promise<unknown>,
    message: RegExp,
    before: { statement: string; comments: number } = { statement: ORIGINAL, comments: 0 },
  ) {
    tagAc(AC(7));
    tagAc(AC(4));
    await expect(call()).rejects.toThrow(message);
    expect((await acRow(f.acId)).statement).toBe(before.statement);
    expect(await commentsOn(f.acId)).toHaveLength(before.comments);
    expect(await journalFor(f.acId)).toHaveLength(0);
  }

  it("refuses without a decision", async () => {
    const f = await seedSpec();
    await expectRefusedUntouched(
      f,
      () => applyAcSupersession({ memexId, acId: f.acId, decisionId: "", proposedStatement: REPLACEMENT }, CTX),
      /must name the decision/,
    );
  });

  it("refuses a decision on another Spec, pointing to propose then accept", async () => {
    const f = await seedSpec();
    const other = await createDocDraft(memexId, "other spec", "purpose", "spec");
    createdDocIds.push(other.id);
    const foreign = await createDecision(memexId, other.id, "Elsewhere");
    await resolveDecision(memexId, foreign.id, "Settled.");
    await expectRefusedUntouched(
      f,
      () => applyAcSupersession({ memexId, acId: f.acId, decisionId: foreign.id, proposedStatement: REPLACEMENT }, CTX),
      /same Spec[\s\S]*propose[\s\S]*accept/,
    );
  });

  it("refuses a deleted decision", async () => {
    const f = await seedSpec();
    await deleteDecision(memexId, f.decisionId);
    await expectRefusedUntouched(
      f,
      () => applyAcSupersession({ memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT }, CTX),
      /deleted/,
    );
  });

  it("refuses a superseded criterion", async () => {
    const f = await seedSpec();
    await applyAcSupersession({ memexId, acId: f.acId, decisionId: f.decisionId }, CTX);
    tagAc(AC(7));
    await expect(
      applyAcSupersession({ memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT }, CTX),
    ).rejects.toThrow(/already superseded/);
    expect(await commentsOn(f.acId)).toHaveLength(1);
    expect((await journalFor(f.acId)).length).toBe(1);
  });

  it("refuses while the criterion holds an open proposal", async () => {
    const f = await seedSpec();
    await proposeAcSupersession({ memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: "Other." }, CTX);
    await expectRefusedUntouched(
      f,
      () => applyAcSupersession({ memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT }, CTX),
      /already holds an unaccepted supersession proposal/,
      { statement: ORIGINAL, comments: 1 },
    );
  });

  it("refuses on a closed Spec", async () => {
    const f = await seedSpec();
    await updateDocStatus(memexId, f.briefId, "verify");
    await updateDocStatus(memexId, f.briefId, "done");
    await expectRefusedUntouched(
      f,
      () => applyAcSupersession({ memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT }, CTX),
      /closed/,
    );
  });

  it("refuses a blank replacement", async () => {
    const f = await seedSpec();
    await expectRefusedUntouched(
      f,
      () => applyAcSupersession({ memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: "   " }, CTX),
      /cannot be blank/,
    );
  });

  it("refuses a caller-supplied current text", async () => {
    const f = await seedSpec();
    await expectRefusedUntouched(
      f,
      () =>
        applyAcSupersession(
          { memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT, before: ORIGINAL } as never,
          CTX,
        ),
      /must not carry the criterion's current text/,
    );
  });
});
