// spec-583 t-2 — accepting a supersession rewrites the criterion IN PLACE.
//
// Before this Spec, an accept retired the criterion and minted a successor under a
// new handle, so every tagged test had to be retagged in code (98 retags on prod).
// dec-5 keeps the handle: the accepted statement replaces the text on the SAME row.
// What must not be lost in the process, each pinned below:
//
//   • the handle itself, and the link to the decision that changed it (ac-1, ac-8)
//   • the retire-only path, which still supersedes (ac-9)
//   • the record of the act — a revision is not a status change, so it has its own
//     journal kind (ac-10)
//   • the verdict reset: an old pass, or an old manual acceptance, never proves the
//     new statement (ac-11, and spec-566's ac-4 via its own suite)
//   • the lost-update guard, now the only thing standing between two writers on the
//     live row (ac-14)
//   • history: a version cut before the revision still reads the old text (ac-18)
//   • task links, which survive because the criterion never leaves the live set (ac-20)
//
// Every assertion reads state BACK from the database rather than trusting the
// verb's return value.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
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
  taskSatisfiesAc,
  testEventLatest,
  testEvents,
} from "../db/schema.js";
import {
  createAc,
  listAcsForBriefWithVerification,
  setAcAcceptance,
  setAcReviewedVerification,
} from "./acs.js";
import { createDecision } from "./decisions.js";
import { createDocDraft } from "./documents.js";
import { createTask } from "./tasks.js";
import { cutVersion, getVersionSnapshot } from "./versioning.js";
import { bus, type ChangeEvent } from "./bus.js";
import { makeTestMemex, seedTestEvent } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession, rejectAcSupersession } from "./ac-supersession.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-583/acs";

const ORIGINAL = "The exporter writes one row per invoice.";
const REPLACEMENT = "The exporter writes one row per invoice LINE ITEM.";

let memexId: string;
let namespaceSlug: string;
let memexSlug: string;
const createdDocIds: string[] = [];
const createdRefs: string[] = [];

/** A Spec with one VERIFIED criterion and a decision to change it under. */
async function seedVerifiedAc() {
  const doc = await createDocDraft(memexId, "in-place fixture", "purpose", "spec");
  createdDocIds.push(doc.id);
  const ac = await createAc({ memexId, briefId: doc.id, kind: "implementation", statement: ORIGINAL });
  const ref = `${namespaceSlug}/${memexSlug}/specs/${doc.handle}/acs/ac-${ac.seq}`;
  createdRefs.push(ref);
  await seedTestEvent({ subjectRef: ref, status: "pass", testIdentifier: "exporter.test.ts › one row" });
  const decision = await createDecision(memexId, doc.id, "Export per line item");
  return { briefId: doc.id, acId: ac.id, seq: ac.seq, ref, decisionId: decision.id, decisionSeq: decision.seq };
}

async function proposeAndAccept(
  f: { acId: string; decisionId: string },
  proposedStatement: string | null,
  ctx: Parameters<typeof acceptAcSupersession>[2] = {},
) {
  const proposed = await proposeAcSupersession(
    { memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement },
    { channel: "mcp" },
  );
  const accepted = await acceptAcSupersession(memexId, proposed.comment.id, ctx);
  return { proposed, accepted };
}

/**
 * Wait until a statement matching `fragment` is blocked on a row lock in THIS
 * database. Scoped by database and by a fragment unique to the write under test,
 * because pg_stat_activity is instance-wide and other workers' blocked UPDATEs are
 * visible in it [std-37]. Returns whether the wait was observed — callers assert it,
 * so a race test can never pass without the race having happened.
 */
async function sawBlockedOn(...fragments: string[]): Promise<boolean> {
  // Every fragment must appear, in any order: Drizzle does not emit SET columns in
  // the order the code lists them, and values are parameters ($n), never literals.
  const matches = sql.join(
    fragments.map((f) => sql`query ILIKE ${"%" + f + "%"}`),
    sql` AND `,
  );
  for (let i = 0; i < 150; i++) {
    const [w] = (await db.execute(sql`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND wait_event_type = 'Lock'
        AND ${matches}
    `)) as unknown as Array<{ n: number }>;
    if (w!.n > 0) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

async function settle<T>(p: Promise<T>): Promise<PromiseSettledResult<T>> {
  return p.then(
    (value) => ({ status: "fulfilled", value }) as const,
    (reason) => ({ status: "rejected", reason }) as const,
  );
}

async function stateOf(briefId: string, acId: string) {
  const rows = await listAcsForBriefWithVerification(memexId, briefId);
  const row = rows.find((r) => r.ac.id === acId);
  if (!row) throw new Error(`AC ${acId} vanished from the snapshot read`);
  return row;
}

beforeAll(async () => {
  memexId = await makeTestMemex("ip583");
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
    await db.delete(testEventLatest).where(inArray(testEventLatest.subjectRef, createdRefs)).catch(() => {});
    await db.delete(testEvents).where(inArray(testEvents.subjectRef, createdRefs)).catch(() => {});
  }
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

describe("spec-583 t-2 — an accept with a replacement rewrites the criterion in place", () => {
  it("keeps the handle, mints nothing, stays active, and stays linked to the deciding decision", async () => {
    tagAc(`${SPEC}/ac-1`);
    tagAc(`${SPEC}/ac-8`);

    const f = await seedVerifiedAc();
    const before = await db.select({ id: acs.id }).from(acs).where(eq(acs.briefId, f.briefId));

    const events: ChangeEvent[] = [];
    const unsub = bus.subscribe({}, (e) => events.push(e));
    try {
      await proposeAndAccept(f, REPLACEMENT, { channel: "rest_ui" });
    } finally {
      unsub();
    }

    const after = await db.select().from(acs).where(eq(acs.briefId, f.briefId));
    // No successor: the Spec holds exactly the criteria it held before.
    expect(after.map((r) => r.id).sort()).toEqual(before.map((r) => r.id).sort());
    const row = after.find((r) => r.id === f.acId)!;
    expect(row.seq).toBe(f.seq);
    expect(row.statement).toBe(REPLACEMENT);
    expect(row.status).toBe("active");
    expect(row.statementChangedAt).toBeInstanceOf(Date);

    // The change is reachable from the decision that made it.
    const links = await db
      .select()
      .from(acParentLinks)
      .where(and(eq(acParentLinks.acId, f.acId), eq(acParentLinks.parentKind, "decision")));
    expect(links.map((l) => l.parentId)).toContain(f.decisionId);

    // The bus says the criterion was UPDATED; nothing was created [std-8].
    const acEvents = events.filter((e) => e.memexId === memexId && e.entity === "ac");
    expect(acEvents.map((e) => e.action)).toContain("updated");
    expect(acEvents.map((e) => e.action)).not.toContain("created");
  });

  it("keeps the prior statement on the record, in the accepted proposal", async () => {
    tagAc(`${SPEC}/ac-1`);

    const f = await seedVerifiedAc();
    const { proposed } = await proposeAndAccept(f, REPLACEMENT);

    const [comment] = await db.select().from(docComments).where(eq(docComments.id, proposed.comment.id));
    expect(comment!.resolution).toBe("accepted");
    expect(comment!.content).toContain(ORIGINAL);
    expect(comment!.content).toContain(REPLACEMENT);
  });
});

describe("spec-583 t-2 — a retire-only accept still supersedes", () => {
  it("sets the criterion superseded, leaves its statement, and journals the status change", async () => {
    tagAc(`${SPEC}/ac-9`);

    const f = await seedVerifiedAc();
    await proposeAndAccept(f, null, { channel: "rest_ui" });

    const [row] = await db.select().from(acs).where(eq(acs.id, f.acId));
    expect(row!.status).toBe("superseded");
    expect(row!.statement).toBe(ORIGINAL);
    expect(row!.statementChangedAt).toBeNull();

    const journal = await db.select().from(specLifecycleEvents).where(eq(specLifecycleEvents.acId, f.acId));
    expect(journal).toHaveLength(1);
    expect(journal[0]!.kind).toBe("ac_status_changed");
    expect(journal[0]!.toStatus).toBe("superseded");
  });
});

describe("spec-583 t-2 — the revision is journalled as its own act", () => {
  it("writes exactly one ac_statement_revised row, attributed and naming the decision and proposal", async () => {
    tagAc(`${SPEC}/ac-10`);

    const f = await seedVerifiedAc();
    const { proposed } = await proposeAndAccept(f, REPLACEMENT, {
      channel: "rest_ui",
      actorName: "Revision Accepter",
    });

    const journal = await db.select().from(specLifecycleEvents).where(eq(specLifecycleEvents.acId, f.acId));
    expect(journal).toHaveLength(1);
    const [entry] = journal;
    expect(entry!.kind).toBe("ac_statement_revised");
    expect(entry!.channel).toBe("rest_ui");
    expect(entry!.actorName).toBe("Revision Accepter");
    expect(entry!.createdAt).toBeInstanceOf(Date);
    expect(entry!.reason).toContain(`dec-${f.decisionSeq}`);
    expect(entry!.reason).toContain(`c-${proposed.comment.seq}`);
  });
});

describe("spec-583 t-2 — the verdict resets on revision", () => {
  it("clears a manual acceptance and its reviewed reason, so the criterion reads untested", async () => {
    tagAc(`${SPEC}/ac-11`);

    const doc = await createDocDraft(memexId, "accepted fixture", "purpose", "spec");
    createdDocIds.push(doc.id);
    const ac = await createAc({ memexId, briefId: doc.id, kind: "implementation", statement: ORIGINAL });
    const decision = await createDecision(memexId, doc.id, "Change it");
    await setAcReviewedVerification(memexId, ac.id, "Reviewer", "Checked by hand in the Stripe dashboard.");

    // Precondition, asserted: the overlay is really in place before the revision.
    const pre = await stateOf(doc.id, ac.id);
    expect(pre.verificationState).toBe("accepted");
    expect(pre.ac.acceptedBy).toBe("Reviewer");

    await proposeAndAccept({ acId: ac.id, decisionId: decision.id }, REPLACEMENT);

    const post = await stateOf(doc.id, ac.id);
    expect(post.verificationState).toBe("untested");
    expect(post.ac.acceptedAt).toBeNull();
    expect(post.ac.acceptedBy).toBeNull();
    expect(post.ac.reviewedReason).toBeNull();
  });

  it("does not let a pass recorded before the revision prove the new statement — a later pass does", async () => {
    tagAc(`${SPEC}/ac-2`);

    const f = await seedVerifiedAc();
    expect((await stateOf(f.briefId, f.acId)).verificationState).toBe("verified");

    await proposeAndAccept(f, REPLACEMENT);
    const revised = await stateOf(f.briefId, f.acId);
    expect(revised.verificationState).toBe("untested");
    // The old evidence is still attached and still displayed — it just no longer counts.
    expect(revised.tests).toHaveLength(1);

    await seedTestEvent({ subjectRef: f.ref, status: "pass", testIdentifier: "exporter.test.ts › line items" });
    expect((await stateOf(f.briefId, f.acId)).verificationState).toBe("verified");
  });
});

describe("spec-583 t-2 — the lost-update guard", () => {
  it("refuses an accept whose criterion moved underneath it, and writes nothing", async () => {
    tagAc(`${SPEC}/ac-14`);

    const f = await seedVerifiedAc();
    const proposed = await proposeAcSupersession(
      { memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT },
      {},
    );
    await db.update(acs).set({ statement: "edited underneath" }).where(eq(acs.id, f.acId));

    await expect(acceptAcSupersession(memexId, proposed.comment.id, {})).rejects.toThrow(/changed after/i);

    const [row] = await db.select().from(acs).where(eq(acs.id, f.acId));
    expect(row!.statement).toBe("edited underneath");
    expect(row!.statementChangedAt).toBeNull();
    const [comment] = await db.select().from(docComments).where(eq(docComments.id, proposed.comment.id));
    expect(comment!.resolvedAt).toBeNull();
    const journal = await db.select().from(specLifecycleEvents).where(eq(specLifecycleEvents.acId, f.acId));
    expect(journal).toHaveLength(0);
  });
});

describe("spec-583 t-2 — the guard holds under concurrency", () => {
  // The staleness and "already resolved" checks are read BEFORE the transaction,
  // so on their own they cannot stop a writer that lands in between. The write
  // itself must carry the condition, or two accepts of one proposal both pass the
  // pre-checks and both rewrite the row.
  it("lets exactly one of two concurrent accepts of the same proposal land", async () => {
    tagAc(`${SPEC}/ac-14`);
    tagAc(`${SPEC}/ac-10`);

    const f = await seedVerifiedAc();
    const proposed = await proposeAcSupersession(
      { memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT },
      {},
    );

    const outcomes = await Promise.allSettled([
      acceptAcSupersession(memexId, proposed.comment.id, {}),
      acceptAcSupersession(memexId, proposed.comment.id, {}),
    ]);

    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    const refused = outcomes.filter((o): o is PromiseRejectedResult => o.status === "rejected");
    expect(refused).toHaveLength(1);
    expect(String(refused[0]!.reason)).toMatch(/changed after|already resolved/i);

    const journal = await db.select().from(specLifecycleEvents).where(eq(specLifecycleEvents.acId, f.acId));
    expect(journal).toHaveLength(1);
    const [row] = await db.select().from(acs).where(eq(acs.id, f.acId));
    expect(row!.statement).toBe(REPLACEMENT);
  });
});

describe("spec-583 t-2 — the accept's write condition, deterministically", () => {
  it("refuses an accept whose criterion was rewritten after its pre-check, by the write condition", async () => {
    tagAc(`${SPEC}/ac-14`);

    const f = await seedVerifiedAc();
    const proposed = await proposeAcSupersession(
      { memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT },
      {},
    );

    // A holder locks the criterion's row; the accept passes its pre-checks (the
    // statement still equals `before`) and blocks on its UPDATE. The holder then
    // rewrites the statement — an update_ac landing in the window — and commits.
    let accept!: Promise<PromiseSettledResult<unknown>>;
    let blocked = false;
    await db.transaction(async (holder) => {
      await holder.execute(sql`SELECT id FROM acs WHERE id = ${f.acId} FOR UPDATE`);
      accept = settle(acceptAcSupersession(memexId, proposed.comment.id, {}));
      blocked = await sawBlockedOn('update "acs" set', '"statement_changed_at"');
      await holder.update(acs).set({ statement: "edited in the window" }).where(eq(acs.id, f.acId));
    });
    const outcome = await accept;

    expect(blocked).toBe(true);
    expect(outcome.status).toBe("rejected");
    // The write-side message, distinct from the pre-check's "already resolved" /
    // pre-check staleness wording, which names the criterion's current text.
    const message = String((outcome as PromiseRejectedResult).reason);
    expect(message).toMatch(/just applied by someone else/);
    expect(message).not.toMatch(/It now reads:/);

    // Nothing written: the window's edit stands, no revision stamp, no journal row,
    // proposal still open.
    const [row] = await db.select().from(acs).where(eq(acs.id, f.acId));
    expect(row!.statement).toBe("edited in the window");
    expect(row!.statementChangedAt).toBeNull();
    const journal = await db.select().from(specLifecycleEvents).where(eq(specLifecycleEvents.acId, f.acId));
    expect(journal).toHaveLength(0);
    const [comment] = await db.select().from(docComments).where(eq(docComments.id, proposed.comment.id));
    expect(comment!.resolvedAt).toBeNull();
  });
});

describe("spec-583 t-2 — accept and reject cannot both land", () => {
  // Under dec-5 the accepted proposal is the ONLY record of the prior statement.
  // A reject that read the proposal before a concurrent accept committed must not
  // overwrite it to 'rejected', or the criterion reads revised while its record
  // says the revision was refused.
  it("refuses a reject whose write lands after an accept committed, leaving the accepted record intact", async () => {
    tagAc(`${SPEC}/ac-14`);

    const f = await seedVerifiedAc();
    const proposed = await proposeAcSupersession(
      { memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: REPLACEMENT },
      {},
    );

    // Deterministic interleaving. A transaction holds the proposal's row lock; the
    // reject runs its pre-check (still open → passes) and then BLOCKS on its UPDATE.
    // While it waits, the holder resolves the proposal 'accepted' — exactly the write
    // a real accept makes — and commits. Only then does the reject's UPDATE proceed.
    let reject!: Promise<PromiseSettledResult<unknown>>;
    let blocked = false;
    await db.transaction(async (holder) => {
      await holder.execute(sql`SELECT id FROM doc_comments WHERE id = ${proposed.comment.id} FOR UPDATE`);
      reject = settle(rejectAcSupersession(memexId, proposed.comment.id, {}));
      blocked = await sawBlockedOn('update "doc_comments" set', '"resolution"');
      await holder
        .update(docComments)
        .set({ resolvedAt: new Date(), resolution: "accepted" })
        .where(eq(docComments.id, proposed.comment.id));
    });
    const outcome = await reject;

    // The race really happened: the reject was parked on the lock, past its pre-check.
    expect(blocked).toBe(true);
    // ...and it was refused BY THE WRITE CONDITION, not by the pre-check.
    expect(outcome.status).toBe("rejected");
    const message = String((outcome as PromiseRejectedResult).reason);
    expect(message).toMatch(/while this reject was running/);
    expect(message).not.toMatch(/already resolved — nothing to reject/);

    const [comment] = await db.select().from(docComments).where(eq(docComments.id, proposed.comment.id));
    expect(comment!.resolution).toBe("accepted");
  });
});

describe("spec-583 t-2 — what survives a revision", () => {
  it("leaves a version cut before the revision reading the old statement", async () => {
    tagAc(`${SPEC}/ac-18`);

    const f = await seedVerifiedAc();
    const version = await cutVersion(memexId, f.briefId, "before revision", ["acs", "decisions"]);
    await proposeAndAccept(f, REPLACEMENT);

    const snap = await getVersionSnapshot(memexId, f.briefId, version.versionNumber);
    const frozen = (snap.snapshot as { acs: Array<{ id: string; statement: string }> }).acs;
    // Vacuity guard: the criterion is in the snapshot at all.
    const frozenAc = frozen.find((a) => a.id === f.acId);
    expect(frozenAc).toBeTruthy();
    expect(frozenAc!.statement).toBe(ORIGINAL);
  });

  it("keeps a task linked to the criterion it serves", async () => {
    tagAc(`${SPEC}/ac-20`);

    const f = await seedVerifiedAc();
    const task = await createTask(memexId, f.briefId, "Ship the exporter", "d", undefined, undefined, {}, {
      servesAcIds: [f.acId],
    });
    await proposeAndAccept(f, REPLACEMENT);

    const links = await db.select().from(taskSatisfiesAc).where(eq(taskSatisfiesAc.taskId, task.id));
    expect(links.map((l) => l.acId)).toEqual([f.acId]);
  });
});
