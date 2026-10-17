// spec-583 t-5 (ac-19, dec-5 point 6) — the Drift Inbox row for an AC supersession
// lists the tests currently tagged to the criterion, with their latest status.
//
// Why it exists: before dec-5, accepting a supersession minted a successor and forced
// a retag, so someone had to open the test file — and could notice a test still
// asserting the old statement. Keeping the handle removes that moment. Showing the
// tagged tests next to "before / after" gives it back at the point of decision, with
// no code change and no PR: "after: PDF" beside "test: writes a CSV" is the mismatch a
// reviewer should see. Read from test_event_latest, one query per page [std-39].

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, memexes, namespaces, testEventLatest, testEvents, testRunDaily } from "../db/schema.js";
import { createAc } from "./acs.js";
import { proposeAcSupersession } from "./ac-supersession.js";
import { createDecision } from "./decisions.js";
import { createDocDraft } from "./documents.js";
import { listDriftInbox } from "./drift-inbox.js";
import { makeTestMemex, seedTestEvent } from "./test-helpers.js";

const AC_19 = "mindset-prod/memex-building-itself/specs/spec-583/acs/ac-19";

let memexId: string;
let prefix: string;
const createdDocIds: string[] = [];
const createdRefs: string[] = [];

async function seedProposal() {
  const doc = await createDocDraft(memexId, "tagged tests fixture", "purpose", "spec");
  createdDocIds.push(doc.id);
  const ac = await createAc({ memexId, briefId: doc.id, kind: "implementation", statement: "writes a CSV" });
  const decision = await createDecision(memexId, doc.id, "Export PDF instead");
  const { comment } = await proposeAcSupersession(
    { memexId, acId: ac.id, decisionId: decision.id, proposedStatement: "writes a PDF" },
    { channel: "mcp" },
  );
  const ref = `${prefix}/specs/${doc.handle}/acs/ac-${ac.seq}`;
  createdRefs.push(ref);
  return { ref, commentId: comment.id };
}

async function rowFor(commentId: string) {
  const page = await listDriftInbox(memexId, { limit: 50 });
  const row = page.items.find((i) => i.commentId === commentId);
  if (!row) throw new Error("proposal row missing from the inbox");
  return row;
}

beforeAll(async () => {
  memexId = await makeTestMemex("dt583");
  const [row] = await db
    .select({ m: memexes.slug, n: namespaces.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId))
    .limit(1);
  prefix = `${row!.n}/${row!.m}`;
});

afterAll(async () => {
  if (createdRefs.length) {
    await db.delete(testEventLatest).where(inArray(testEventLatest.subjectRef, createdRefs)).catch(() => {});
    await db.delete(testEvents).where(inArray(testEvents.subjectRef, createdRefs)).catch(() => {});
    await db.delete(testRunDaily).where(inArray(testRunDaily.subjectRef, createdRefs)).catch(() => {});
  }
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  const [row] = await db.select({ namespaceId: memexes.namespaceId }).from(memexes).where(eq(memexes.id, memexId)).limit(1);
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId)).catch(() => {});
});

describe("spec-583 t-5 — the Drift Inbox row lists the criterion's tagged tests (ac-19)", () => {
  it("names every test tagged to the criterion with its latest status", async () => {
    tagAc(AC_19);
    const p = await seedProposal();
    await seedTestEvent({ subjectRef: p.ref, status: "pass", testIdentifier: "export.test.ts › writes a CSV" });
    await seedTestEvent({ subjectRef: p.ref, status: "fail", testIdentifier: "export.e2e.ts › downloads the file" });

    const row = await rowFor(p.commentId);
    const tests = [...(row.ac?.tests ?? [])].sort((a, b) => String(a.testIdentifier).localeCompare(String(b.testIdentifier)));
    expect(tests.map((t) => [t.testIdentifier, t.latestStatus])).toEqual([
      ["export.e2e.ts › downloads the file", "fail"],
      ["export.test.ts › writes a CSV", "pass"],
    ]);
    expect(tests.every((t) => t.latestRunAt instanceof Date)).toBe(true);
  });

  it("lists failures first, then by identifier — stable across reads", async () => {
    tagAc(AC_19);
    const p = await seedProposal();
    await seedTestEvent({ subjectRef: p.ref, status: "pass", testIdentifier: "a › passes" });
    await seedTestEvent({ subjectRef: p.ref, status: "fail", testIdentifier: "z › fails" });
    await seedTestEvent({ subjectRef: p.ref, status: "pass", testIdentifier: "b › passes" });
    await seedTestEvent({ subjectRef: p.ref, status: "error", testIdentifier: "m › errors" });

    const order = (await rowFor(p.commentId)).ac?.tests.map((t) => t.testIdentifier);
    // A red test still tagged is the one most likely to assert the OLD statement —
    // the mismatch this row exists to surface — so it reads first.
    expect(order).toEqual(["m › errors", "z › fails", "a › passes", "b › passes"]);
    expect((await rowFor(p.commentId)).ac?.tests.map((t) => t.testIdentifier)).toEqual(order);
  });

  it("carries an empty list, not a missing one, when no test is tagged yet", async () => {
    tagAc(AC_19);
    const p = await seedProposal();
    const row = await rowFor(p.commentId);
    expect(row.ac?.tests).toEqual([]);
  });

  it("does not mix tests across criteria on the same page", async () => {
    tagAc(AC_19);
    const a = await seedProposal();
    const b = await seedProposal();
    await seedTestEvent({ subjectRef: a.ref, status: "pass", testIdentifier: "only on A" });
    expect((await rowFor(a.commentId)).ac?.tests.map((t) => t.testIdentifier)).toEqual(["only on A"]);
    expect((await rowFor(b.commentId)).ac?.tests).toEqual([]);
  });
});
